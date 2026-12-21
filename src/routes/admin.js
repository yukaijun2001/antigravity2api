import express from 'express';
import fs from 'fs';
import path from 'path';
import { generateToken, verifyToken } from '../auth/jwt.js';
import tokenManager from '../auth/token_manager.js';
import oauthManager from '../auth/oauth_manager.js';
import config from '../config/config.js';
import logger from '../utils/logger.js';
import { generateAssistantResponse, getAvailableModelsForToken } from '../api/client.js';
import { createHeartbeat, writeStreamData } from '../server/stream.js';
import { generateRequestBody } from '../utils/utils.js';
import ipBlockManager from '../utils/ipBlockManager.js';
import {
  loginLinkStore,
  DEFAULT_AUTH_LINK_TTL_SECONDS,
  MIN_AUTH_LINK_TTL_SECONDS,
  MAX_AUTH_LINK_TTL_SECONDS
} from '../auth/login_link_store.js';
import adminAuthStore, { validateNewAdminPassword } from '../auth/admin_auth_store.js';
import oauthCallbackStore from '../auth/oauth_callback_store.js';
import { getOAuthExtensionDir } from '../utils/paths.js';
import { buildZipBuffer } from '../utils/zipBuilder.js';

const router = express.Router();

// 禁用缓存中间件，确保管理后台数据实时性
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// Cookie 配置
const COOKIE_OPTIONS = {
  httpOnly: true,
  // secure: process.env.NODE_ENV === 'production', // 移除静态配置，改为动态判断
  sameSite: 'strict',
  maxAge: 24 * 60 * 60 * 1000 // 24小时
};

function setAuthCookie(req, res, token) {
  res.cookie('authToken', token, {
    ...COOKIE_OPTIONS,
    secure: req.secure || process.env.NODE_ENV === 'production'
  });
}

function clearAuthCookie(req, res) {
  res.clearCookie('authToken', {
    ...COOKIE_OPTIONS,
    secure: req.secure || process.env.NODE_ENV === 'production'
  });
}

function extractAuthToken(req) {
  let token = req.cookies?.authToken;
  if (!token) {
    const authHeader = req.headers.authorization;
    token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  }
  return token || null;
}

function getPublicBaseUrl(req) {
  const configuredBaseUrl = process.env.PUBLIC_BASE_URL?.trim();
  if (configuredBaseUrl) return configuredBaseUrl.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

// 从 Cookie 或 Header 获取 JWT Token 的中间件
const cookieAuthMiddleware = (req, res, next) => {
  try {
    if (adminAuthStore.needsInitialSetup()) {
      if (req.cookies?.authToken) {
        clearAuthCookie(req, res);
      }
      return res.status(401).json({
        success: false,
        error: 'Admin password not initialized',
        message: '尚未设置登录密码，请先完成首次部署密码设置',
        needsSetup: true
      });
    }
  } catch (error) {
    logger.error('读取管理员认证状态失败:', error.message);
    return res.status(500).json({ success: false, message: '读取管理员认证状态失败' });
  }

  const token = extractAuthToken(req);

  if (!token) {
    return res.status(401).json({ error: 'Token required' });
  }

  try {
    const decoded = verifyToken(token);
    req.user = decoded;
    next();
  } catch (error) {
    // 清除无效的 Cookie
    clearAuthCookie(req, res);
    return res.status(401).json({ error: 'Invalid token' });
  }
};

// 查询管理后台初始化与登录状态
router.get('/auth-status', (req, res) => {
  try {
    const needsSetup = adminAuthStore.needsInitialSetup();
    if (needsSetup) {
      return res.json({ success: true, needsSetup: true, authenticated: false });
    }

    const token = extractAuthToken(req);
    if (!token) {
      return res.json({ success: true, needsSetup: false, authenticated: false });
    }

    try {
      verifyToken(token);
      return res.json({ success: true, needsSetup: false, authenticated: true });
    } catch {
      if (req.cookies?.authToken) {
        clearAuthCookie(req, res);
      }
      return res.json({ success: true, needsSetup: false, authenticated: false });
    }
  } catch (error) {
    logger.error('获取认证状态失败:', error.message);
    return res.status(500).json({ success: false, message: '读取管理员认证状态失败' });
  }
});

// 首次部署设置管理员登录密码（仅未配置密码时可用，完成后直接登录）
router.post('/setup-password', (req, res) => {
  const clientIP = getClientIP(req);
  const blockStatus = ipBlockManager.check(clientIP);
  if (blockStatus.blocked) {
    if (blockStatus.reason === 'permanent') {
      return res.status(403).json({ success: false, message: '您的IP已被永久封禁' });
    }
    const remainingMinutes = Math.ceil((blockStatus.expiresAt - Date.now()) / 60000);
    return res.status(429).json({
      success: false,
      message: `请求过于频繁，请 ${remainingMinutes} 分钟后重试`,
      retryAfter: remainingMinutes * 60
    });
  }

  try {
    if (!adminAuthStore.needsInitialSetup()) {
      return res.status(409).json({ success: false, message: '登录密码已设置，无法重复初始化' });
    }

    const { password, confirmPassword } = req.body || {};
    const validation = validateNewAdminPassword(password, confirmPassword);
    if (!validation.valid) {
      return res.status(400).json({ success: false, message: validation.message });
    }

    adminAuthStore.setupInitialPassword(password);
    const token = generateToken({ username: config.admin.username, role: 'admin' });
    setAuthCookie(req, res, token);

    logger.info(`管理员已完成首次登录密码设置 IP: ${clientIP}`);
    return res.json({ success: true, message: '登录密码设置成功', token });
  } catch (error) {
    if (error?.code === 'ALREADY_CONFIGURED') {
      return res.status(409).json({ success: false, message: '登录密码已设置，无法重复初始化' });
    }
    logger.error('设置初始登录密码失败:', error.message);
    return res.status(500).json({ success: false, message: '保存登录密码失败，请检查数据目录权限' });
  }
});

// 跨设备授权链接落地页。GET 阶段只展示页面，不消费链接，避免预览/扫描器提前使用。
router.get('/auth-link', (req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>管理员授权登录</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f1f5f9; color: #0f172a; }
    .card { width: min(92vw, 420px); box-sizing: border-box; padding: 2rem; border-radius: 1.25rem; background: rgba(255,255,255,.92); box-shadow: 0 18px 50px rgba(15,23,42,.16); text-align: center; }
    .icon { font-size: 2.5rem; margin-bottom: .75rem; }
    h1 { margin: 0 0 .75rem; font-size: 1.35rem; }
    p { margin: .5rem 0; color: #64748b; line-height: 1.6; }
    .status { margin-top: 1rem; font-weight: 600; color: #0e7490; }
    .status.error { color: #dc2626; }
    .back { display: inline-block; margin-top: 1rem; color: #0891b2; text-decoration: none; }
    @media (prefers-color-scheme: dark) {
      body { background: #0f172a; color: #e2e8f0; }
      .card { background: rgba(30,41,59,.94); box-shadow: 0 18px 50px rgba(0,0,0,.35); }
      p { color: #94a3b8; }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">◉</div>
    <h1>管理员授权登录</h1>
    <p id="message">正在验证授权链接，请稍候…</p>
    <div id="status" class="status" role="status"></div>
    <a class="back" href="/">返回管理后台</a>
  </main>
  <script>
    (() => {
      const message = document.getElementById('message');
      const status = document.getElementById('status');
      const token = new URLSearchParams(window.location.search).get('token');
      window.history.replaceState(null, '', window.location.pathname);

      if (!token) {
        message.textContent = '授权链接无效或缺少凭证。';
        status.textContent = '登录失败';
        status.classList.add('error');
        return;
      }

      fetch('/admin/auth-link/consume', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      })
        .then(async response => {
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.success) {
            throw new Error(result.message || '授权链接无效或已使用');
          }
          message.textContent = '授权成功，正在进入管理后台…';
          status.textContent = '登录成功';
          window.setTimeout(() => window.location.replace('/'), 350);
        })
        .catch(error => {
          message.textContent = error.message || '授权链接无效或已过期。';
          status.textContent = '登录失败';
          status.classList.add('error');
        });
    })();
  </script>
</body>
</html>`);
});

// 已登录管理员生成一次性跨设备授权链接。
router.post('/auth-link', cookieAuthMiddleware, (req, res) => {
  const { expiresIn: rawExpiresIn, expiresInMinutes, replaceToken } = req.body || {};
  let ttlSeconds = DEFAULT_AUTH_LINK_TTL_SECONDS;

  if (rawExpiresIn !== undefined && rawExpiresIn !== null && rawExpiresIn !== '') {
    const parsedSeconds = Number(rawExpiresIn);
    if (
      !Number.isFinite(parsedSeconds) ||
      !Number.isInteger(parsedSeconds) ||
      parsedSeconds < MIN_AUTH_LINK_TTL_SECONDS ||
      parsedSeconds > MAX_AUTH_LINK_TTL_SECONDS
    ) {
      return res.status(400).json({
        success: false,
        message: '有效期必须在 1 分钟到 30 天之间'
      });
    }
    ttlSeconds = parsedSeconds;
  } else if (expiresInMinutes !== undefined && expiresInMinutes !== null && expiresInMinutes !== '') {
    const parsedMinutes = Number(expiresInMinutes);
    const convertedSeconds = Math.round(parsedMinutes * 60);
    if (
      !Number.isFinite(parsedMinutes) ||
      parsedMinutes <= 0 ||
      convertedSeconds < MIN_AUTH_LINK_TTL_SECONDS ||
      convertedSeconds > MAX_AUTH_LINK_TTL_SECONDS
    ) {
      return res.status(400).json({
        success: false,
        message: '有效期必须在 1 分钟到 30 天之间'
      });
    }
    ttlSeconds = convertedSeconds;
  }

  if (typeof replaceToken === 'string' && replaceToken.trim()) {
    loginLinkStore.revoke(replaceToken.trim());
  }

  const { token, expiresAt, expiresIn } = loginLinkStore.create(
    {
      username: req.user?.username || config.admin.username,
      createdFrom: getClientIP(req)
    },
    { ttlMs: ttlSeconds * 1000 }
  );
  const url = `${getPublicBaseUrl(req)}/admin/auth-link?token=${encodeURIComponent(token)}`;
  res.json({
    success: true,
    url,
    expiresAt: new Date(expiresAt).toISOString(),
    expiresIn,
    limits: {
      minSeconds: MIN_AUTH_LINK_TTL_SECONDS,
      maxSeconds: MAX_AUTH_LINK_TTL_SECONDS
    }
  });
});

// 消费一次性授权链接并建立普通管理员 Cookie。
router.post('/auth-link/consume', (req, res) => {
  try {
    if (adminAuthStore.needsInitialSetup()) {
      return res.status(403).json({
        success: false,
        needsSetup: true,
        message: '尚未设置登录密码，请先完成首次部署密码设置'
      });
    }
  } catch (error) {
    logger.error('读取管理员认证状态失败:', error.message);
    return res.status(500).json({ success: false, message: '读取管理员认证状态失败' });
  }

  const token = req.body?.token;
  const entry = loginLinkStore.consume(token);
  if (!entry) {
    return res.status(401).json({ success: false, message: '授权链接无效或已过期' });
  }

  const authToken = generateToken({ username: config.admin.username, role: 'admin' });
  setAuthCookie(req, res, authToken);
  logger.info(`管理员通过授权链接登录成功 IP: ${getClientIP(req)}`);
  res.json({ success: true, message: '授权登录成功' });
});

// 获取客户端 IP
function getClientIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.headers['x-real-ip'] ||
    req.connection?.remoteAddress ||
    req.ip ||
    'unknown';
}

// 登录接口
router.post('/login', async (req, res) => {
  const clientIP = getClientIP(req);

  // 使用统一的 IP 封禁管理器检查
  const blockStatus = ipBlockManager.check(clientIP);
  if (blockStatus.blocked) {
    if (blockStatus.reason === 'permanent') {
      return res.status(403).json({ success: false, message: '您的IP已被永久封禁' });
    }
    const remainingMinutes = Math.ceil((blockStatus.expiresAt - Date.now()) / 60000);
    return res.status(429).json({
      success: false,
      message: `登录尝试过多，请 ${remainingMinutes} 分钟后重试`,
      retryAfter: remainingMinutes * 60
    });
  }

  try {
    if (adminAuthStore.needsInitialSetup()) {
      return res.status(403).json({
        success: false,
        needsSetup: true,
        message: '尚未设置登录密码，请先完成首次部署密码设置'
      });
    }
  } catch (error) {
    logger.error('读取管理员认证状态失败:', error.message);
    return res.status(500).json({ success: false, message: '读取管理员认证状态失败' });
  }

  const { username, password } = req.body || {};

  // 验证输入
  if (!password || typeof password !== 'string') {
    return res.status(400).json({ success: false, message: '密码必填' });
  }

  // 限制输入长度防止 DoS
  if ((typeof username === 'string' && username.length > 100) || password.length > 100) {
    return res.status(400).json({ success: false, message: '输入过长' });
  }

  // 管理后台采用密码登录；保留可选 username 校验以兼容旧版客户端请求。
  try {
    if ((!username || username === config.admin.username) && adminAuthStore.verifyPassword(password)) {
      const token = generateToken({ username: config.admin.username, role: 'admin' });

      // 设置 HttpOnly Cookie
      setAuthCookie(req, res, token);

      // 同时返回 token（兼容旧版本前端）
      logger.info(`管理员登录成功 IP: ${clientIP}`);
      res.json({ success: true, token });
    } else {
      // 使用统一的 IP 封禁管理器记录违规
      await ipBlockManager.recordViolation(clientIP, 'admin_login_fail');
      logger.warn(`管理员登录失败 IP: ${clientIP}`);
      res.status(401).json({ success: false, message: '密码错误' });
    }
  } catch (error) {
    logger.error('校验管理员密码失败:', error.message);
    res.status(500).json({ success: false, message: '密码校验失败，请检查服务端认证配置' });
  }
});

// 登出接口
router.post('/logout', (req, res) => {
  clearAuthCookie(req, res);
  res.json({ success: true, message: '已登出' });
});

// 验证密码（用于敏感操作）
function verifyPassword(password) {
  return adminAuthStore.verifyPassword(password);
}

// Token管理API - 需要JWT认证（使用 Cookie 优先）
router.get('/tokens', cookieAuthMiddleware, async (req, res) => {
  try {
    const tokens = await tokenManager.getTokenList();
    res.json({ success: true, data: tokens });
  } catch (error) {
    logger.error('获取Token列表失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/tokens/:tokenId/credentials', cookieAuthMiddleware, async (req, res) => {
  try {
    const token = await tokenManager.findTokenById(req.params.tokenId);
    if (!token) {
      return res.status(404).json({ success: false, message: 'Token不存在' });
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        access_token: token.access_token || '',
        refresh_token: token.refresh_token || ''
      }
    });
  } catch (error) {
    logger.error('读取Token凭证失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

function sendAccountTestError(res, error) {
  const status = error.statusCode || 500;
  const message = status === 401 ? '该账号授权失效，请重新授权后测试' : error.message;
  res.status(status === 401 ? 400 : status).json({ success: false, message: message || '测试请求失败' });
}

function registerAccountTestRoutes(path, { findAccount, listModels, streamReply }) {
  router.get(`${path}/test-models`, cookieAuthMiddleware, async (req, res) => {
    try {
      const token = await findAccount(req.params.tokenId);
      if (!token) return res.status(404).json({ success: false, message: 'Token不存在' });

      const models = await listModels(token);
      const displayNames = Object.fromEntries(
        models.filter(model => model.displayName).map(({ id, displayName }) => [id, displayName])
      );
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, data: models.map(model => model.id), displayNames });
    } catch (error) {
      logger.error('获取账号测试模型失败:', error.message);
      sendAccountTestError(res, error);
    }
  });

  router.post(`${path}/test`, cookieAuthMiddleware, async (req, res) => {
    const { model, prompt } = req.body || {};
    if (typeof model !== 'string' || !model.trim() || model.length > 200) {
      return res.status(400).json({ success: false, message: '请选择有效模型' });
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ success: false, message: '请输入测试提示词' });
    }
    if (prompt.length > 20000) {
      return res.status(413).json({ success: false, message: '提示词不能超过 20000 个字符' });
    }

    const controller = new AbortController();
    const { signal } = controller;
    res.once('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const send = data => {
      if (!signal.aborted && !res.writableEnded) writeStreamData(res, data);
    };
    const modelId = model.trim();
    let heartbeat;
    try {
      const token = await findAccount(req.params.tokenId);
      if (signal.aborted) return;
      if (!token) return res.status(404).json({ success: false, message: 'Token不存在' });

      const availableModels = await listModels(token);
      if (signal.aborted) return;
      if (!availableModels.some(availableModel => availableModel.id === modelId)) {
        return res.status(400).json({ success: false, message: '所选模型不属于该账号的可用模型' });
      }

      res.set({
        'Cache-Control': 'no-store, no-transform',
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.flushHeaders();
      heartbeat = createHeartbeat(res);
      send({ type: 'start', model: modelId });
      await streamReply({ token, model: modelId, prompt: prompt.trim(), send, signal });
      if (signal.aborted) return;
      send({ type: 'done' });
      res.end();
    } catch (error) {
      if (signal.aborted) return;
      logger.error(`账号测试失败 (${req.params.tokenId}):`, error.message || error);
      if (res.headersSent) {
        send({ type: 'error', message: error.message || '上游请求失败' });
        if (!res.writableEnded) res.end();
        return;
      }
      sendAccountTestError(res, error);
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }
  });
}

registerAccountTestRoutes('/tokens/:tokenId', {
  async findAccount(tokenId) {
    const token = await tokenManager.findTokenById(tokenId);
    if (token && tokenManager.isExpired(token)) {
      await tokenManager.refreshTokenById(tokenId);
      return tokenManager.findTokenById(tokenId);
    }
    return token;
  },
  listModels: getAvailableModelsForToken,
  streamReply({ token, model, prompt, send, signal }) {
    const requestBody = generateRequestBody([{ role: 'user', content: prompt }], model, {}, undefined, token);
    return generateAssistantResponse(requestBody, token, send, { sideEffects: false, signal });
  }
});

router.post('/tokens', cookieAuthMiddleware, async (req, res) => {
  const { access_token, refresh_token, expires_in, timestamp, enable, projectId, email, sub, credits } = req.body || {};
  if (!access_token || !refresh_token) {
    return res.status(400).json({ success: false, message: 'access_token和refresh_token必填' });
  }
  const tokenData = { access_token, refresh_token, expires_in, sub };
  if (timestamp) tokenData.timestamp = timestamp;
  if (enable !== undefined) tokenData.enable = enable;
  if (projectId) tokenData.projectId = projectId;
  if (email) tokenData.email = email;
  if (credits !== null && credits !== undefined) tokenData.credits = credits;

  try {
    const result = await tokenManager.addToken(tokenData);
    logger.info(`添加新Token: ${access_token.substring(0, 8)}...`);
    // 返回符合前端预期的格式
    res.json({ success: true, message: 'Token添加成功', data: result });
  } catch (error) {
    logger.error('添加Token失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 删除全部 Token（需要 JWT + 管理员密码二次确认）
router.post('/tokens/delete-all', cookieAuthMiddleware, async (req, res) => {
  const { password } = req.body || {};

  try {
    if (!password || !verifyPassword(password)) {
      return res.status(403).json({ success: false, message: '密码验证失败' });
    }

    const result = await tokenManager.deleteAllTokens();
    if (result.success) {
      logger.warn('管理员批量删除 Token 账号，共 ' + result.deletedCount + ' 个');
    }
    res.json(result);
  } catch (error) {
    logger.error('删除全部 Token 失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.delete('/tokens/:tokenId', cookieAuthMiddleware, async (req, res) => {
  const { tokenId } = req.params;
  try {
    const result = await tokenManager.deleteTokenById(tokenId);
    logger.info(`删除Token: ${tokenId}`);
    res.json(result);
  } catch (error) {
    logger.error('删除Token失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// 创建 OAuth 回调监听会话（用于 localhost 回调自动回填）
router.post('/oauth/session', cookieAuthMiddleware, (req, res) => {
  const rawPort = req.body?.port;
  const rawHost = req.body?.host;
  let port = Number(config.server.port);
  let host = 'localhost';

  if (rawPort !== undefined && rawPort !== null && rawPort !== '') {
    const parsedPort = Number(rawPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return res.status(400).json({ success: false, message: '回调端口无效' });
    }
    port = parsedPort;
  }

  if (rawHost !== undefined && rawHost !== null && rawHost !== '') {
    if (rawHost !== 'localhost' && rawHost !== '127.0.0.1') {
      return res.status(400).json({ success: false, message: '回调主机仅支持 localhost 或 127.0.0.1' });
    }
    host = rawHost;
  }

  const redirectUri = `http://${host}:${port}/oauth-callback`;
  const session = oauthCallbackStore.createSession({ host, port, redirectUri });
  const authUrl = oauthManager.generateAuthUrl(port, session.state, host);

  res.json({
    success: true,
    state: session.state,
    host,
    port,
    redirectUri,
    authUrl,
    publicBaseUrl: getPublicBaseUrl(req),
    expiresIn: session.expiresIn,
    expiresAt: new Date(session.expiresAt).toISOString()
  });
});

// 一键下载浏览器自动回填扩展压缩包（支持远程部署自动捕获地址栏 localhost 回调链接）
router.get('/oauth/extension.zip', cookieAuthMiddleware, (req, res) => {
  try {
    const extDir = getOAuthExtensionDir();
    const fileNames = ['manifest.json', 'background.js', 'content.js', 'README.md'];
    const entries = fileNames.map((fileName) => {
      const fullPath = path.join(extDir, fileName);
      const stat = fs.statSync(fullPath);
      return {
        name: `antigravity-oauth-autofill/${fileName}`,
        data: fs.readFileSync(fullPath),
        mtime: stat.mtime
      };
    });

    const zipBuffer = buildZipBuffer(entries);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="antigravity-oauth-autofill.zip"',
      'Content-Length': String(zipBuffer.length),
      'Cache-Control': 'no-store'
    });
    res.send(zipBuffer);
  } catch (error) {
    logger.error('打包 OAuth 自动回填浏览器插件失败:', error.message);
    res.status(500).json({ success: false, message: '生成浏览器插件压缩包失败' });
  }
});

// 查询 OAuth 回调状态并在捕获后返回完整 localhost 回调链接
router.get('/oauth/session/:state', cookieAuthMiddleware, (req, res) => {
  const { state } = req.params;
  const session = oauthCallbackStore.getSession(state, { consumeIfReceived: true });
  if (!session) {
    return res.status(404).json({
      success: false,
      status: 'expired',
      message: '授权会话已过期，请重新打开 OAuth 弹窗'
    });
  }

  if (session.status !== 'received') {
    return res.json({
      success: true,
      status: 'pending',
      host: session.host,
      port: session.port,
      redirectUri: session.redirectUri
    });
  }

  res.json({
    success: true,
    status: 'received',
    callbackUrl: session.callbackUrl,
    hasCode: Boolean(session.code),
    error: session.error,
    errorDescription: session.errorDescription
  });
});

// 取消/清理未使用的 OAuth 回调会话
router.delete('/oauth/session/:state', cookieAuthMiddleware, (req, res) => {
  oauthCallbackStore.deleteSession(req.params.state);
  res.json({ success: true });
});

router.post('/oauth/exchange', cookieAuthMiddleware, async (req, res) => {
  const { code, port, host, mode } = req.body || {};
  if (mode !== undefined && mode !== 'antigravity') {
    return res.status(400).json({ success: false, message: '仅支持 Antigravity OAuth 模式' });
  }
  if (typeof code !== 'string' || !code.trim() || !port) {
    return res.status(400).json({ success: false, message: 'code和port必填' });
  }
  const parsedPort = Number(port);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    return res.status(400).json({ success: false, message: 'port无效' });
  }
  let callbackHost = 'localhost';
  if (host !== undefined && host !== null && host !== '') {
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return res.status(400).json({ success: false, message: 'host仅支持 localhost 或 127.0.0.1' });
    }
    callbackHost = host;
  }

  try {
    const account = await oauthManager.authenticate(code.trim(), parsedPort, callbackHost);
    const message = account.hasQuota
      ? 'Token添加成功'
      : 'Token添加成功（该账号无资格，已自动使用随机ProjectId）';
    res.json({ success: true, data: account, message, fallbackMode: !account.hasQuota });
  } catch (error) {
    logger.error('[antigravity] 认证失败:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;

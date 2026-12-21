/**
 * 服务器主入口
 * Express 应用配置、中间件、路由挂载、服务器启动和关闭
 */

import express from 'express';
import http from 'http';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import requesterManager from '../utils/requesterManager.js';
import logger from '../utils/logger.js';
import logWsServer from '../utils/logWsServer.js';
import config, { checkAndUpdateVersion } from '../config/config.js';
import memoryManager from '../utils/memoryManager.js';
import { getPublicDir } from '../utils/paths.js';
import { errorHandler } from '../utils/errors.js';
import { clearChunkPool } from './stream.js';
import ipBlockManager from '../utils/ipBlockManager.js';
import oauthCallbackStore from '../auth/oauth_callback_store.js';
import { buildOAuthRelayScript, normalizeRelayOrigin } from '../auth/oauth_relay_script.js';

// 路由模块
import adminRouter from '../routes/admin.js';

const publicDir = getPublicDir();

const app = express();

// 信任反向代理，以便正确获取 HTTPS 协议状态 (req.secure) 和客户端 IP
app.set('trust proxy', true);

// 初始化 IP 封禁管理器
ipBlockManager.init();

// 全局 IP 封禁检查中间件
app.use((req, res, next) => {
  const ip = req.ip;
  const status = ipBlockManager.check(ip);
  if (status.blocked) {
    if (status.reason === 'permanent') {
      return res.status(403).json({ error: 'Access Denied: Your IP has been permanently blocked.' });
    }
    const remainingMinutes = Math.ceil((status.expiresAt - Date.now()) / 60000);
    return res.status(429).json({ error: `Access Denied: Temporarily blocked for ${remainingMinutes} minutes.` });
  }
  next();
});

// ==================== 内存管理 ====================
memoryManager.start(config.server.memoryCleanupInterval);

// ==================== 基础中间件 ====================
app.use(cors({
  origin: true,
  credentials: true
}));
app.use(cookieParser());
app.use(express.json({ limit: config.security.maxRequestSize }));

// 静态文件服务
app.use('/images', express.static(path.join(publicDir, 'images')));
app.use(express.static(publicDir, {
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));

// ==================== 请求日志中间件 ====================
app.use((req, res, next) => {
  const ignorePaths = [
    '/images', '/favicon.ico', '/.well-known'
  ];
  // 提前获取完整路径，避免在路由处理后 req.path 被修改为相对路径
  const fullPath = req.originalUrl.split('?')[0];
  if (!ignorePaths.some(p => fullPath.startsWith(p))) {
    const start = Date.now();
    res.on('finish', () => {
      logger.request(req.method, fullPath, res.statusCode, Date.now() - start);
    });
  }
  next();
});

// 管理路由（仅保留登录/授权、Refresh Token 管理与账号模型测试）
app.use('/admin', adminRouter);

function escapeHtmlText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOAuthCallbackPage({ ok, title, message, state = '' }) {
  const safeTitle = escapeHtmlText(title);
  const safeMessage = escapeHtmlText(message);
  const safeState = /^[A-Za-z0-9_-]+$/.test(state) ? state : '';
  const statusColor = ok ? '#0f9fb3' : '#dc2626';
  const badgeGlyph = ok ? '✓' : '×';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8fafc; color: #171717; }
    .card { width: min(92vw, 430px); box-sizing: border-box; padding: 2rem; border-radius: 1.15rem; background: rgba(255,255,255,.94); border: 1px solid rgba(15,23,42,.08); box-shadow: 0 18px 50px rgba(15,23,42,.12); text-align: center; }
    .badge { width: 46px; height: 46px; margin: 0 auto 1rem; border-radius: 999px; display: grid; place-items: center; font-size: 1.35rem; font-weight: 700; color: #fff; background: ${statusColor}; }
    h1 { margin: 0 0 .6rem; font-size: 1.25rem; }
    p { margin: 0 0 1.25rem; color: #64748b; font-size: .92rem; line-height: 1.6; }
    .actions { display: flex; justify-content: center; gap: .6rem; }
    button, a { appearance: none; border: 1px solid rgba(15,23,42,.14); border-radius: .65rem; padding: .55rem 1rem; font-size: .88rem; font-weight: 600; text-decoration: none; cursor: pointer; background: #171717; color: #fff; }
    a.secondary { background: transparent; color: inherit; }
    @media (prefers-color-scheme: dark) {
      body { background: #111113; color: #f4f4f5; }
      .card { background: rgba(29,29,32,.95); border-color: rgba(255,255,255,.12); box-shadow: 0 18px 50px rgba(0,0,0,.45); }
      p { color: #a1a1aa; }
      button { background: #f4f4f5; color: #111113; border-color: transparent; }
      a.secondary { border-color: rgba(255,255,255,.2); }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge" aria-hidden="true">${badgeGlyph}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    <div class="actions">
      <button type="button" id="closeBtn">关闭窗口</button>
      <a class="secondary" href="/">返回管理后台</a>
    </div>
  </main>
  <script>
    (() => {
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, '', '/oauth-callback');
      }
      const state = ${JSON.stringify(safeState)};
      if (state) {
        const payload = { type: 'antigravity-oauth-callback-ready', state };
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, '*');
          }
        } catch {}
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const channel = new BroadcastChannel('antigravity-oauth-callback');
            channel.postMessage(payload);
            channel.close();
          }
        } catch {}
      }
      const closeBtn = document.getElementById('closeBtn');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => window.close());
      }
      if (${ok ? 'true' : 'false'}) {
        window.setTimeout(() => {
          try { window.close(); } catch {}
        }, 1200);
      }
    })();
  </script>
</body>
</html>`;
}

function setRelayProbeHeaders(res) {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Cache-Control': 'no-store'
  });
}

// 本机直连 / SSH 端口转发可达性探测端点
app.options('/oauth-relay/ping', (req, res) => {
  setRelayProbeHeaders(res);
  res.status(204).end();
});

app.get('/oauth-relay/ping', (req, res) => {
  setRelayProbeHeaders(res);
  res.json({
    ok: true,
    mode: 'server',
    port: config.server.port
  });
});

// 提供零依赖本机回调中继脚本（供远程部署场景一键 curl | node 或 irm | node 启动）
app.get('/oauth-relay.js', (req, res) => {
  const configuredBase = process.env.PUBLIC_BASE_URL?.trim();
  const fallbackBase = `${req.protocol}://${req.get('host')}`;
  const targetOrigin = normalizeRelayOrigin(configuredBase || fallbackBase);

  if (!targetOrigin) {
    return res.status(400).type('text/plain').send('// Invalid target origin\n');
  }

  let port = Number(config.server.port);
  if (typeof req.query.port === 'string' && req.query.port.trim() !== '') {
    const parsedPort = Number(req.query.port.trim());
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return res.status(400).type('text/plain').send('// Invalid port\n');
    }
    port = parsedPort;
  }

  const script = buildOAuthRelayScript({ targetOrigin, port });
  res.set({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/javascript; charset=utf-8'
  });
  res.send(script);
});

// Google OAuth 本地回调接收端点：捕获 localhost 回调链接并通知管理页面自动回填
app.get('/oauth-callback', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    Pragma: 'no-cache',
    Expires: '0',
    'Referrer-Policy': 'no-referrer'
  });

  const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  const error = typeof req.query.error === 'string' ? req.query.error.trim() : '';
  const errorDescription = typeof req.query.error_description === 'string'
    ? req.query.error_description.trim()
    : '';

  const queryIndex = req.originalUrl.indexOf('?');
  const search = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';

  if (!state) {
    return res.status(400).type('html').send(renderOAuthCallbackPage({
      ok: false,
      title: '授权会话无效',
      message: '缺少有效的 OAuth state 参数，请返回管理后台重新打开 OAuth 弹窗。'
    }));
  }

  const completed = oauthCallbackStore.completeSession(state, {
    search,
    code: code || null,
    error: error || (!code ? 'missing_code' : null),
    errorDescription: errorDescription || null
  });

  if (!completed) {
    return res.status(400).type('html').send(renderOAuthCallbackPage({
      ok: false,
      title: '授权会话已过期',
      message: '未找到对应的 OAuth 会话或会话已超时，请返回管理后台重新发起授权。'
    }));
  }

  if (error || !code) {
    const reason = errorDescription || error || '未收到授权码';
    return res.status(200).type('html').send(renderOAuthCallbackPage({
      ok: false,
      title: '授权未完成',
      message: `Google 授权未完成（${reason}），请返回管理后台重试。`,
      state
    }));
  }

  logger.info(`已捕获本地 OAuth 回调 (${completed.host || 'localhost'}:${completed.port})，等待前端自动回填`);
  return res.status(200).type('html').send(renderOAuthCallbackPage({
    ok: true,
    title: '已自动回填回调链接',
    message: 'Google 授权回调已收到并自动回填到管理后台输入框，请返回管理页面点击“提交”完成添加。',
    state
  }));
});

// 健康检查端点
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// 404 处理 (未匹配到任何路由)
app.use((req, res, next) => {
  // 白名单路径：这些路径的 404 不触发 IP 封禁
  const whitelistPaths = [
    '/favicon.ico',
    '/robots.txt',
    '/.well-known'
  ];

  const reqPath = req.path;
  const isWhitelisted = whitelistPaths.some(p => reqPath === p || reqPath.startsWith(p + '/'));

  if (isWhitelisted) {
    return res.status(404).json({ error: 'Not Found' });
  }

  ipBlockManager.recordViolation(req.ip, '404');
  res.status(404).json({ error: 'Not Found' });
});

// 使用统一错误处理中间件
app.use(errorHandler);

// ==================== 服务器启动 ====================
let ipv6LoopbackServer = null;
const server = app.listen(config.server.port, config.server.host, () => {
  logger.info(`服务器已启动: ${config.server.host}:${config.server.port}`);

  // 当监听 IPv4（0.0.0.0 或 127.0.0.1）时，额外尽力监听 IPv6 ::1，避免 localhost 解析到 ::1 时回调连接被拒
  if (config.server.host === '0.0.0.0' || config.server.host === '127.0.0.1') {
    try {
      const companion = http.createServer(app);
      companion.on('error', () => {
        if (ipv6LoopbackServer === companion) {
          ipv6LoopbackServer = null;
        }
      });
      companion.listen({ host: '::1', port: config.server.port, ipv6Only: true }, () => {
        ipv6LoopbackServer = companion;
      });
    } catch {
      ipv6LoopbackServer = null;
    }
  }

  // 启动时检查版本更新
  checkAndUpdateVersion();

  // 仅保留本地文件日志配置，不对外暴露 /ws/logs
  logWsServer.updateConfig({
    logMaxSizeMB: config.log?.maxSizeMB,
    logMaxFiles: config.log?.maxFiles,
    logMaxMemory: config.log?.maxMemory
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    logger.error(`端口 ${config.server.port} 已被占用`);
    process.exit(1);
  } else if (error.code === 'EACCES') {
    logger.error(`端口 ${config.server.port} 无权限访问`);
    process.exit(1);
  } else {
    logger.error('服务器启动失败:', error.message);
    process.exit(1);
  }
});

// ==================== 优雅关闭 ====================
const shutdown = () => {
  logger.info('正在关闭服务器...');

  // 停止内存管理器
  memoryManager.stop();
  logger.info('已停止内存管理器');

  // 关闭子进程请求器
  requesterManager.close();
  logger.info('已关闭子进程请求器');

  // 清理对象池
  clearChunkPool();
  logger.info('已清理对象池');

  // 刷新本地日志缓冲
  logWsServer.close();
  logger.info('已刷新本地日志缓冲');

  if (ipv6LoopbackServer) {
    try {
      ipv6LoopbackServer.close();
    } catch {
      // ignore
    }
    ipv6LoopbackServer = null;
  }

  server.close(() => {
    logger.info('服务器已关闭');
    process.exit(0);
  });

  // 5秒超时强制退出
  setTimeout(() => {
    logger.warn('服务器关闭超时，强制退出');
    process.exit(0);
  }, 5000);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ==================== 异常处理 ====================
process.on('uncaughtException', (error) => {
  logger.error('未捕获异常:', error.message);
  // 不立即退出，让当前请求完成
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('未处理的 Promise 拒绝:', reason);
});

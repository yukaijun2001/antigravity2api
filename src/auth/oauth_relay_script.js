/**
 * 生成用于远程部署的零依赖本机 localhost 回调中继脚本（CommonJS，支持 curl | node / irm | node 直接运行）
 */

/**
 * 规范化并校验远端管理后台 origin
 * @param {string} rawOrigin
 * @returns {string|null}
 */
export function normalizeRelayOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return null;
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * 构建可直接在用户本机执行的 Node.js 回调中继脚本
 * @param {{ targetOrigin: string, port: number }} options
 * @returns {string}
 */
export function buildOAuthRelayScript({ targetOrigin, port }) {
  const safeOrigin = normalizeRelayOrigin(targetOrigin);
  if (!safeOrigin) {
    throw new Error('无效的 targetOrigin');
  }
  const parsedPort = Number(port);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error('无效的回调端口');
  }

  return `#!/usr/bin/env node
'use strict';

const http = require('http');

const TARGET_ORIGIN = ${JSON.stringify(safeOrigin)};
const LISTEN_PORT = ${parsedPort};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Cache-Control', 'no-store');
}

function handleRequest(req, res) {
  const reqUrl = new URL(req.url || '/', 'http://localhost:' + LISTEN_PORT);

  if (reqUrl.pathname === '/oauth-relay/ping') {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, mode: 'relay', port: LISTEN_PORT, targetOrigin: TARGET_ORIGIN }));
    return;
  }

  if (reqUrl.pathname === '/oauth-callback') {
    const queryIndex = (req.url || '').indexOf('?');
    const search = queryIndex >= 0 ? req.url.slice(queryIndex) : '';
    const destination = TARGET_ORIGIN + '/oauth-callback' + search;
    console.log('[OAuth Relay] 已捕获回调并转发到 ' + TARGET_ORIGIN + '/oauth-callback');
    res.writeHead(302, {
      Location: destination,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    });
    res.end('Redirecting to OAuth callback handler...');
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

const ipv4Server = http.createServer(handleRequest);
let ipv6Server = null;

ipv4Server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('[OAuth Relay] 端口 ' + LISTEN_PORT + ' 已被本机其他程序占用，请释放该端口或检查服务是否已在本地运行。');
  } else {
    console.error('[OAuth Relay] 启动失败:', err ? err.message : err);
  }
  process.exit(1);
});

ipv4Server.listen({ host: '127.0.0.1', port: LISTEN_PORT }, () => {
  console.log('[OAuth Relay] 本机回调中继已启动: http://localhost:' + LISTEN_PORT + '/oauth-callback -> ' + TARGET_ORIGIN + '/oauth-callback');
  console.log('[OAuth Relay] 保持此窗口运行，回到管理后台点击“打开授权页面”即可自动回填（按 Ctrl+C 停止）');

  // 同时尝试监听 IPv6 ::1，兼容 localhost 优先解析到 IPv6 的系统
  try {
    ipv6Server = http.createServer(handleRequest);
    ipv6Server.on('error', () => {
      ipv6Server = null;
    });
    ipv6Server.listen({ host: '::1', port: LISTEN_PORT, ipv6Only: true });
  } catch {
    ipv6Server = null;
  }
});

function shutdown() {
  console.log('\\n[OAuth Relay] 正在停止...');
  ipv4Server.close(() => {
    if (ipv6Server) {
      ipv6Server.close(() => process.exit(0));
    } else {
      process.exit(0);
    }
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
`;
}

#!/usr/bin/env node
/**
 * 远程部署本机 OAuth 回调中继 CLI
 * 用法: node scripts/oauth-relay.js <远端管理后台地址> [监听端口]
 * 示例: node scripts/oauth-relay.js http://1.2.3.4:10004
 */

import http from 'http';
import { normalizeRelayOrigin } from '../src/auth/oauth_relay_script.js';

const rawTarget = process.argv[2];
const targetOrigin = normalizeRelayOrigin(rawTarget);

if (!targetOrigin) {
  console.error('用法: node scripts/oauth-relay.js <远端管理后台地址> [监听端口]');
  console.error('示例: node scripts/oauth-relay.js http://1.2.3.4:10004');
  process.exit(1);
}

const parsedTarget = new URL(targetOrigin);
const explicitPort = process.argv[3] ? Number(process.argv[3]) : null;
const defaultPort = parsedTarget.port ? Number(parsedTarget.port) : 10004;
const listenPort = explicitPort || defaultPort;

if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
  console.error('监听端口必须是 1-65535 之间的整数');
  process.exit(1);
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Cache-Control', 'no-store');
}

function handleRequest(req, res) {
  const reqUrl = new URL(req.url || '/', `http://localhost:${listenPort}`);

  if (reqUrl.pathname === '/oauth-relay/ping') {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, mode: 'relay', port: listenPort, targetOrigin }));
    return;
  }

  if (reqUrl.pathname === '/oauth-callback') {
    const queryIndex = (req.url || '').indexOf('?');
    const search = queryIndex >= 0 ? req.url.slice(queryIndex) : '';
    const destination = `${targetOrigin}/oauth-callback${search}`;
    console.log(`[OAuth Relay] 已捕获回调并转发到 ${targetOrigin}/oauth-callback`);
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
    console.error(`[OAuth Relay] 端口 ${listenPort} 已被本机其他程序占用`);
  } else {
    console.error('[OAuth Relay] 启动失败:', err?.message || err);
  }
  process.exit(1);
});

ipv4Server.listen({ host: '127.0.0.1', port: listenPort }, () => {
  console.log(`[OAuth Relay] 本机回调中继已启动: http://localhost:${listenPort}/oauth-callback -> ${targetOrigin}/oauth-callback`);
  console.log('[OAuth Relay] 保持此窗口运行，回到管理后台完成 Google 授权后将自动回填（按 Ctrl+C 停止）');

  try {
    ipv6Server = http.createServer(handleRequest);
    ipv6Server.on('error', () => {
      ipv6Server = null;
    });
    ipv6Server.listen({ host: '::1', port: listenPort, ipv6Only: true });
  } catch {
    ipv6Server = null;
  }
});

function shutdown() {
  console.log('\n[OAuth Relay] 正在停止...');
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

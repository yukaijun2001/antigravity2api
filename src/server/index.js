/**
 * 服务器主入口
 * Express 应用配置、中间件、路由挂载、服务器启动和关闭
 */

import express from 'express';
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
app.use(express.static(publicDir));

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
const server = app.listen(config.server.port, config.server.host, () => {
  logger.info(`服务器已启动: ${config.server.host}:${config.server.port}`);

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

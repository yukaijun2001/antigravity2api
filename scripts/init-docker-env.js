import fs from 'node:fs';

const envPath = '.env';
const examplePath = '.env.example';

// 首次部署不再自动生成随机 ADMIN_PASSWORD：
// - 若用户通过环境变量或 .env 显式设置 ADMIN_PASSWORD，则直接使用
// - 否则由管理后台首次访问页面引导设置，并连同 JWT_SECRET 持久化保存在 data/admin_auth.json
if (!fs.existsSync(envPath)) {
  if (fs.existsSync(examplePath)) {
    fs.copyFileSync(examplePath, envPath);
  } else {
    fs.writeFileSync(envPath, '', 'utf8');
  }
}

fs.chmodSync(envPath, 0o600);

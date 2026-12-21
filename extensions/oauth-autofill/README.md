# Antigravity OAuth 自动回填助手

用于在**远程服务器部署**（如 VPS / Docker `http://<服务器IP>:10004` 或 HTTPS 域名）时，自动捕获浏览器地址栏中的 Google OAuth `http://localhost:.../oauth-callback?...` 链接并回填到管理后台输入框，同时自动关闭回调失败页并切回管理页面。

## 安装步骤（Chrome / Edge，只需操作一次）

1. 将本压缩包解压为文件夹 `antigravity-oauth-autofill`
2. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择解压后的文件夹
4. 回到 Token 管理后台页面刷新一下，再次打开 OAuth 弹窗即可看到「浏览器自动回填助手已连接」

## 安全说明

- 仅在管理后台打开 OAuth 弹窗并主动注册随机 `state` 后，才匹配相同 `state` 的 `http://localhost/oauth-callback`（或 `127.0.0.1`）回调链接。
- 不会读取或拦截其他网站的普通请求，也不会向任何第三方发送数据。

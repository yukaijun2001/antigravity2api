// 主入口：初始化和事件绑定

// 页面加载时初始化
initFontSize();
initSensitiveInfo();

// 检查登录状态并初始化
(async function initApp() {
    try {
        // 检查是否已登录（通过 Cookie）
        const loggedIn = await checkLoginStatus();
        
        // 验证完成，切换到 auth-ready 状态
        document.documentElement.classList.remove('auth-checking');
        document.documentElement.classList.add('auth-ready');
        
        if (loggedIn) {
            showMainContent();
            switchTab('tokens');
        }
    } catch (e) {
        // 验证失败也要切换状态，显示登录框
        document.documentElement.classList.remove('auth-checking');
        document.documentElement.classList.add('auth-ready');
    }
})();

// 登录表单提交
document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn.disabled) return;
    
    const password = document.getElementById('password').value;
    
    btn.disabled = true;
    btn.classList.add('loading');
    const originalText = btn.textContent;
    btn.textContent = '登录中';
    
    try {
        const response = await fetch('/admin/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ password })
        });
        
        const data = await response.json();
        if (data.success) {
            // 不再存储 token 到 localStorage，使用 HttpOnly Cookie
            showToast('登录成功', 'success');
            showMainContent();
            loadTokens();
        } else {
            showToast(data.message || '密码错误', 'error');
        }
    } catch (error) {
        showToast('登录失败: ' + error.message, 'error');
    } finally {
        btn.disabled = false;
        btn.classList.remove('loading');
        btn.textContent = originalText;
    }
});

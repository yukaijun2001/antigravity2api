// 主入口：初始化和事件绑定

// 页面加载时初始化
initFontSize();
initSensitiveInfo();

// 检查登录状态并初始化
(async function initApp() {
    let authStatus = { needsSetup: false, authenticated: false };
    try {
        authStatus = await getAuthStatus();
    } catch (e) {
        authStatus = { needsSetup: false, authenticated: false };
    }

    if (authStatus.needsSetup) {
        setAuthFormMode('setup');
    } else {
        setAuthFormMode('login');
    }

    // 验证完成，切换到 auth-ready 状态
    document.documentElement.classList.remove('auth-checking');
    document.documentElement.classList.add('auth-ready');

    if (authStatus.authenticated && !authStatus.needsSetup) {
        showMainContent();
        switchTab('tokens');
    } else if (authStatus.needsSetup) {
        document.getElementById('setupPassword')?.focus();
    } else {
        document.getElementById('password')?.focus();
    }
})();

// 首次部署设置登录密码表单提交
document.getElementById('setupPasswordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn.disabled) return;

    const passwordInput = document.getElementById('setupPassword');
    const confirmInput = document.getElementById('setupConfirmPassword');
    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;

    if (!password || password.trim().length === 0) {
        showToast('请输入登录密码', 'warning');
        passwordInput.focus();
        return;
    }
    if (password.length < 6) {
        showToast('密码长度至少为 6 位', 'warning');
        passwordInput.focus();
        return;
    }
    if (password.length > 100) {
        showToast('密码长度不能超过 100 位', 'warning');
        passwordInput.focus();
        return;
    }
    if (password !== confirmPassword) {
        showToast('两次输入的密码不一致', 'warning');
        confirmInput.focus();
        return;
    }

    btn.disabled = true;
    btn.classList.add('loading');
    const originalText = btn.textContent;
    btn.textContent = '保存中';

    try {
        const response = await fetch('/admin/setup-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ password, confirmPassword })
        });

        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) {
            passwordInput.value = '';
            confirmInput.value = '';
            setAuthFormMode('login');
            showToast(data.message || '登录密码设置成功', 'success');
            showMainContent();
            switchTab('tokens');
        } else if (response.status === 409) {
            setAuthFormMode('login');
            showToast(data.message || '登录密码已设置，请直接登录', 'warning');
            document.getElementById('password')?.focus();
        } else {
            showToast(data.message || '设置密码失败', 'error');
        }
    } catch (error) {
        showToast('设置密码失败: ' + error.message, 'error');
    } finally {
        btn.disabled = false;
        btn.classList.remove('loading');
        btn.textContent = originalText;
    }
});

// 登录表单提交
document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn.disabled) return;
    
    const passwordInput = document.getElementById('password');
    const password = passwordInput.value;
    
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
        
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) {
            // 不再存储 token 到 localStorage，使用 HttpOnly Cookie
            passwordInput.value = '';
            showToast('登录成功', 'success');
            showMainContent();
            switchTab('tokens');
        } else if (data.needsSetup) {
            setAuthFormMode('setup');
            showToast(data.message || '尚未设置登录密码，请先完成首次部署密码设置', 'warning');
            document.getElementById('setupPassword')?.focus();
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

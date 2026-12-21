// 认证相关：登录、登出、OAuth

// 不再使用 localStorage 存储 token，改用 HttpOnly Cookie
let isLoggedIn = false;
let oauthPort = null;

const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const SCOPES = [
    'https://www.googleapis.com/auth/cloud-platform',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/cclog',
    'https://www.googleapis.com/auth/experimentsandconfigs'
].join(' ');

// 封装fetch，自动处理401，使用 credentials: 'include' 发送 Cookie
const authFetch = async (url, options = {}) => {
    const response = await fetch(url, {
        ...options,
        credentials: 'include'
    });
    if (response.status === 401) {
        const payload = await response.clone().json().catch(() => ({}));
        if (payload && payload.needsSetup) {
            silentLogout('setup');
            showToast(payload.message || '尚未设置登录密码，请先完成首次部署密码设置', 'warning');
        } else {
            silentLogout('login');
            showToast('登录已过期，请重新登录', 'warning');
        }
        throw new Error('Unauthorized');
    }
    return response;
};

function setAuthFormMode(mode = 'login') {
    const isSetup = mode === 'setup';
    const loginCard = document.getElementById('loginForm');
    const authTitle = document.getElementById('authTitle');
    const authSubtitle = document.getElementById('authSubtitle');
    const loginForm = document.getElementById('login');
    const setupForm = document.getElementById('setupPasswordForm');

    if (loginCard) loginCard.classList.toggle('setup-mode', isSetup);
    if (authTitle) authTitle.textContent = isSetup ? '设置登录密码' : 'Token 管理';
    if (authSubtitle) authSubtitle.classList.toggle('hidden', !isSetup);
    if (loginForm) loginForm.classList.toggle('hidden', isSetup);
    if (setupForm) setupForm.classList.toggle('hidden', !isSetup);

    const passwordInput = document.getElementById('password');
    const setupPasswordInput = document.getElementById('setupPassword');
    const setupConfirmInput = document.getElementById('setupConfirmPassword');
    if (isSetup) {
        if (passwordInput) passwordInput.value = '';
    } else {
        if (setupPasswordInput) setupPasswordInput.value = '';
        if (setupConfirmInput) setupConfirmInput.value = '';
    }
}

function showMainContent() {
    isLoggedIn = true;
    document.documentElement.classList.add('logged-in');
    document.getElementById('loginForm').classList.add('hidden');
    document.getElementById('mainContent').classList.remove('hidden');
}

function silentLogout(mode = 'login') {
    isLoggedIn = false;
    closeTokenTestModal();
    // 清除旧版本的 localStorage token（如果存在）
    localStorage.removeItem('authToken');
    setAuthFormMode(mode);
    document.documentElement.classList.remove('logged-in');
    document.getElementById('loginForm').classList.remove('hidden');
    document.getElementById('mainContent').classList.add('hidden');
}

async function logout() {
    const confirmed = await showConfirm('确定要退出登录吗？', '退出确认');
    if (!confirmed) return;

    try {
        // 调用后端登出接口清除 Cookie
        await fetch('/admin/logout', {
            method: 'POST',
            credentials: 'include'
        });
    } catch (e) {
        // 忽略错误
    }

    silentLogout();
    showToast('已退出登录', 'info');
}

// 生成一次性授权链接，让另一台设备免密码登录管理后台。
async function showAuthLinkModal() {
    showLoading('正在生成授权链接...');

    try {
        const response = await authFetch('/admin/auth-link', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success || typeof result.url !== 'string' || !result.url) {
            throw new Error(result.message || '生成授权链接失败');
        }

        const expiresIn = Number(result.expiresIn);
        const expiryText = Number.isFinite(expiresIn) && expiresIn > 0
            ? `${Math.ceil(expiresIn / 60)} 分钟`
            : '短时间';
        const safeUrl = escapeHtml(result.url);
        const modal = document.createElement('div');
        modal.className = 'modal form-modal auth-link-modal';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-title">↗ 跨设备授权登录</div>
                <div class="auth-link-note">在另一台设备打开下面的链接，即可直接登录管理后台，无需输入登录密码。</div>
                <div class="auth-link-expiry">◷ 有效期 ${escapeHtml(expiryText)}，仅可使用一次</div>
                <div class="auth-link-input-row">
                    <input type="text" class="auth-link-input" value="${safeUrl}" readonly aria-label="跨设备授权链接">
                    <button type="button" class="btn btn-info btn-sm auth-link-copy-btn">▧ 复制</button>
                </div>
                <div class="modal-actions">
                    <button type="button" class="btn btn-secondary auth-link-close-btn">关闭</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const close = () => modal.remove();
        modal.addEventListener('click', event => {
            if (event.target === modal) close();
        });
        modal.querySelector('.auth-link-close-btn').addEventListener('click', close);

        const linkInput = modal.querySelector('.auth-link-input');
        modal.querySelector('.auth-link-copy-btn').addEventListener('click', async event => {
            const button = event.currentTarget;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(result.url);
                } else {
                    linkInput.focus();
                    linkInput.select();
                    if (!document.execCommand('copy')) throw new Error('copy failed');
                }
                button.textContent = '✓ 已复制';
                showToast('授权链接已复制', 'success');
                setTimeout(() => {
                    if (button.isConnected) button.textContent = '▧ 复制';
                }, 1800);
            } catch (error) {
                linkInput.focus();
                linkInput.select();
                showToast('复制失败，请手动复制链接', 'warning');
            }
        });
    } catch (error) {
        if (error.message !== 'Unauthorized') {
            showToast(`生成授权链接失败: ${error.message}`, 'error');
        }
    } finally {
        hideLoading();
    }
}

function getOAuthUrl() {
    if (!oauthPort) oauthPort = Math.floor(Math.random() * 10000) + 50000;
    const redirectUri = `http://localhost:${oauthPort}/oauth-callback`;
    return `https://accounts.google.com/o/oauth2/v2/auth?` +
        `access_type=offline&client_id=${CLIENT_ID}&prompt=consent&` +
        `redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&` +
        `scope=${encodeURIComponent(SCOPES)}&state=${Date.now()}`;
}

function openOAuthWindow() {
    window.open(getOAuthUrl(), '_blank');
}

function copyOAuthUrl() {
    const url = getOAuthUrl();
    navigator.clipboard.writeText(url).then(() => {
        showToast('授权链接已复制', 'success');
    }).catch(() => {
        showToast('复制失败', 'error');
    });
}

function showOAuthModal() {
    showToast('点击后请在新窗口完成授权', 'info');
    const modal = document.createElement('div');
    modal.className = 'modal form-modal';
    modal.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">◉ OAuth授权登录</div>
            <div class="oauth-steps">
                <p><strong>✎ 授权流程：</strong></p>
                <p>1. 点击下方按钮打开 Google 授权页面</p>
                <p>2. 完成授权后，复制浏览器地址栏的完整 URL</p>
                <p>3. 粘贴 URL 到下方输入框并提交</p>
            </div>
            <div style="display: flex; gap: 8px; margin-bottom: 12px;">
                <button type="button" onclick="openOAuthWindow()" class="btn btn-success" style="flex: 1;">◉ 打开授权页面</button>
                <button type="button" onclick="copyOAuthUrl()" class="btn btn-info" style="flex: 1;">▧ 复制授权链接</button>
            </div>
            <input type="text" id="modalCallbackUrl" placeholder="粘贴完整的回调URL (http://localhost:xxxxx/oauth-callback?code=...)">
            <div class="modal-actions">
                <button class="btn btn-secondary" onclick="this.closest('.modal').remove()">取消</button>
                <button class="btn btn-success" onclick="processOAuthCallbackModal()">✓ 提交</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
}

async function processOAuthCallbackModal() {
    const modal = document.querySelector('.form-modal');
    const callbackUrl = document.getElementById('modalCallbackUrl').value.trim();
    if (!callbackUrl) {
        showToast('请输入回调URL', 'warning');
        return;
    }

    showLoading('正在处理授权...');

    try {
        const url = new URL(callbackUrl);
        const code = url.searchParams.get('code');
        const port = new URL(url.origin).port || (url.protocol === 'https:' ? 443 : 80);

        if (!code) {
            hideLoading();
            showToast('URL中未找到授权码', 'error');
            return;
        }

        const response = await authFetch('/admin/oauth/exchange', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ code, port })
        });

        const result = await response.json();
        if (result.success) {
            const account = result.data;
            const addResponse = await authFetch('/admin/tokens', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(account)
            });

            const addResult = await addResponse.json();
            hideLoading();
            if (addResult.success) {
                modal.remove();
                const message = result.fallbackMode
                    ? 'Token添加成功（该账号无资格，已自动使用随机ProjectId）'
                    : 'Token添加成功';
                showToast(message, result.fallbackMode ? 'warning' : 'success');
                loadTokens();
            } else {
                showToast('添加失败: ' + addResult.message, 'error');
            }
        } else {
            hideLoading();
            showToast('交换失败: ' + result.message, 'error');
        }
    } catch (error) {
        hideLoading();
        showToast('处理失败: ' + error.message, 'error');
    }
}

// 查询管理后台初始化与登录状态
async function getAuthStatus() {
    try {
        const response = await fetch('/admin/auth-status', {
            credentials: 'include'
        });
        if (!response.ok) {
            return { needsSetup: false, authenticated: false };
        }
        const data = await response.json().catch(() => ({}));
        return {
            needsSetup: Boolean(data.needsSetup),
            authenticated: Boolean(data.authenticated)
        };
    } catch (e) {
        return { needsSetup: false, authenticated: false };
    }
}

// 兼容旧调用：检查是否已登录
async function checkLoginStatus() {
    const status = await getAuthStatus();
    return status.authenticated;
}

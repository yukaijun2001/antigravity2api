// 认证相关：登录、登出、OAuth

// 不再使用 localStorage 存储 token，改用 HttpOnly Cookie
let isLoggedIn = false;
let activeOAuthModal = null;

const AUTH_LINK_TTL_STORAGE_KEY = 'authLinkTtlSeconds';
const DEFAULT_AUTH_LINK_TTL_SECONDS = 600;
const MIN_AUTH_LINK_TTL_SECONDS = 60;
const MAX_AUTH_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;
const AUTH_LINK_TTL_PRESETS = [
    { label: '5 分钟', seconds: 5 * 60 },
    { label: '10 分钟', seconds: 10 * 60 },
    { label: '30 分钟', seconds: 30 * 60 },
    { label: '1 小时', seconds: 60 * 60 },
    { label: '24 小时', seconds: 24 * 60 * 60 },
    { label: '7 天', seconds: 7 * 24 * 60 * 60 }
];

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
    closeOAuthModal();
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

function getSavedAuthLinkTtlSeconds() {
    const saved = Number(localStorage.getItem(AUTH_LINK_TTL_STORAGE_KEY));
    if (
        Number.isInteger(saved) &&
        saved >= MIN_AUTH_LINK_TTL_SECONDS &&
        saved <= MAX_AUTH_LINK_TTL_SECONDS
    ) {
        return saved;
    }
    return DEFAULT_AUTH_LINK_TTL_SECONDS;
}

function saveAuthLinkTtlSeconds(seconds) {
    try {
        localStorage.setItem(AUTH_LINK_TTL_STORAGE_KEY, String(seconds));
    } catch {
        // ignore storage errors
    }
}

function splitAuthLinkDuration(seconds) {
    if (seconds % 86400 === 0) {
        return { value: seconds / 86400, unit: 'day' };
    }
    if (seconds % 3600 === 0) {
        return { value: seconds / 3600, unit: 'hour' };
    }
    return { value: Math.max(1, Math.round(seconds / 60)), unit: 'minute' };
}

function formatAuthLinkDuration(seconds) {
    const total = Number(seconds);
    if (!Number.isFinite(total) || total <= 0) return '短时间';
    if (total % 86400 === 0) return `${total / 86400} 天`;
    if (total % 3600 === 0) return `${total / 3600} 小时`;
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.ceil((total % 3600) / 60);
    const parts = [];
    if (days > 0) parts.push(`${days} 天`);
    if (hours > 0) parts.push(`${hours} 小时`);
    if (minutes > 0 && parts.length < 2) parts.push(`${minutes} 分钟`);
    return parts.join(' ') || `${Math.ceil(total / 60)} 分钟`;
}

function formatAuthLinkExpiresAt(isoString) {
    if (!isoString) return '';
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const sameDay =
        date.getFullYear() === now.getFullYear() &&
        date.getMonth() === now.getMonth() &&
        date.getDate() === now.getDate();
    const timePart = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return sameDay ? timePart : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${timePart}`;
}

function extractAuthLinkToken(url) {
    try {
        return new URL(url, window.location.origin).searchParams.get('token') || '';
    } catch {
        return '';
    }
}

async function requestAuthLink(expiresIn, replaceToken = '') {
    const payload = { expiresIn };
    if (replaceToken) payload.replaceToken = replaceToken;

    const response = await authFetch('/admin/auth-link', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success || typeof result.url !== 'string' || !result.url) {
        throw new Error(result.message || '生成授权链接失败');
    }
    return result;
}

// 生成一次性授权链接，让另一台设备免密码登录管理后台（支持自定义有效期）。
async function showAuthLinkModal() {
    const initialTtlSeconds = getSavedAuthLinkTtlSeconds();
    showLoading('正在生成授权链接...');

    try {
        let currentResult = await requestAuthLink(initialTtlSeconds);
        let currentTtlSeconds = Number(currentResult.expiresIn) || initialTtlSeconds;
        let currentToken = extractAuthLinkToken(currentResult.url);
        let regenerating = false;

        const presetButtonsHtml = AUTH_LINK_TTL_PRESETS.map((preset) => `
            <button type="button" class="auth-link-preset-btn${preset.seconds === currentTtlSeconds ? ' active' : ''}" data-ttl-seconds="${preset.seconds}">
                ${escapeHtml(preset.label)}
            </button>
        `).join('');

        const modal = document.createElement('div');
        modal.className = 'modal form-modal auth-link-modal';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-title">↗ 跨设备授权登录</div>
                <div class="auth-link-note">在另一台设备打开下面的链接，即可直接登录管理后台，无需输入登录密码。</div>
                <div class="auth-link-ttl-box">
                    <div class="auth-link-ttl-header">
                        <span class="auth-link-ttl-label">链接有效期</span>
                        <span class="auth-link-ttl-range">支持 1 分钟 – 30 天</span>
                    </div>
                    <div class="auth-link-presets">${presetButtonsHtml}</div>
                    <div class="auth-link-custom-row">
                        <input type="number" class="auth-link-ttl-input" min="1" max="43200" step="1" aria-label="自定义有效期数值">
                        <select class="auth-link-ttl-unit" aria-label="自定义有效期单位">
                            <option value="minute">分钟</option>
                            <option value="hour">小时</option>
                            <option value="day">天</option>
                        </select>
                        <button type="button" class="btn btn-secondary btn-sm auth-link-apply-btn">↻ 重新生成</button>
                    </div>
                </div>
                <div class="auth-link-expiry"></div>
                <div class="auth-link-input-row">
                    <input type="text" class="auth-link-input" readonly aria-label="跨设备授权链接">
                    <button type="button" class="btn btn-info btn-sm auth-link-copy-btn">▧ 复制</button>
                </div>
                <div class="modal-actions">
                    <button type="button" class="btn btn-secondary auth-link-close-btn">关闭</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const expiryBadge = modal.querySelector('.auth-link-expiry');
        const linkInput = modal.querySelector('.auth-link-input');
        const copyBtn = modal.querySelector('.auth-link-copy-btn');
        const ttlInput = modal.querySelector('.auth-link-ttl-input');
        const ttlUnit = modal.querySelector('.auth-link-ttl-unit');
        const applyBtn = modal.querySelector('.auth-link-apply-btn');
        const presetButtons = Array.from(modal.querySelectorAll('.auth-link-preset-btn'));

        const syncModalState = (result, ttlSeconds) => {
            currentResult = result;
            currentTtlSeconds = Number(result.expiresIn) || ttlSeconds;
            currentToken = extractAuthLinkToken(result.url);
            saveAuthLinkTtlSeconds(currentTtlSeconds);

            linkInput.value = result.url;
            copyBtn.textContent = '▧ 复制';

            const durationText = formatAuthLinkDuration(currentTtlSeconds);
            const deadlineText = formatAuthLinkExpiresAt(result.expiresAt);
            expiryBadge.textContent = deadlineText
                ? `◷ 有效期 ${durationText}（截止 ${deadlineText}），仅可使用一次`
                : `◷ 有效期 ${durationText}，仅可使用一次`;

            presetButtons.forEach((btn) => {
                btn.classList.toggle('active', Number(btn.dataset.ttlSeconds) === currentTtlSeconds);
            });

            const { value, unit } = splitAuthLinkDuration(currentTtlSeconds);
            ttlInput.value = String(value);
            ttlUnit.value = unit;
        };

        const setBusy = (busy) => {
            regenerating = busy;
            applyBtn.disabled = busy;
            presetButtons.forEach((btn) => { btn.disabled = busy; });
            applyBtn.textContent = busy ? '生成中...' : '↻ 重新生成';
        };

        const regenerateWithTtl = async (ttlSeconds) => {
            if (regenerating) return;
            if (
                !Number.isInteger(ttlSeconds) ||
                ttlSeconds < MIN_AUTH_LINK_TTL_SECONDS ||
                ttlSeconds > MAX_AUTH_LINK_TTL_SECONDS
            ) {
                showToast('有效期必须在 1 分钟到 30 天之间', 'warning');
                return;
            }

            setBusy(true);
            try {
                const nextResult = await requestAuthLink(ttlSeconds, currentToken);
                if (!modal.isConnected) return;
                syncModalState(nextResult, ttlSeconds);
                showToast(`已生成新链接（有效期 ${formatAuthLinkDuration(nextResult.expiresIn || ttlSeconds)}）`, 'success');
            } catch (error) {
                if (error.message !== 'Unauthorized') {
                    showToast(`生成授权链接失败: ${error.message}`, 'error');
                }
            } finally {
                if (modal.isConnected) setBusy(false);
            }
        };

        syncModalState(currentResult, currentTtlSeconds);

        const keydownHandler = (event) => {
            if (event.key === 'Escape') close();
        };
        const close = () => {
            document.removeEventListener('keydown', keydownHandler);
            modal.remove();
        };
        document.addEventListener('keydown', keydownHandler);

        modal.addEventListener('click', event => {
            if (event.target === modal) close();
        });
        modal.querySelector('.auth-link-close-btn').addEventListener('click', close);

        presetButtons.forEach((btn) => {
            btn.addEventListener('click', () => {
                const seconds = Number(btn.dataset.ttlSeconds);
                regenerateWithTtl(seconds);
            });
        });

        const applyCustomTtl = () => {
            const rawValue = Number(ttlInput.value);
            if (!Number.isFinite(rawValue) || !Number.isInteger(rawValue) || rawValue <= 0) {
                showToast('请输入有效的正整数时长', 'warning');
                ttlInput.focus();
                return;
            }
            const unitMultiplier = ttlUnit.value === 'day' ? 86400 : (ttlUnit.value === 'hour' ? 3600 : 60);
            regenerateWithTtl(rawValue * unitMultiplier);
        };

        applyBtn.addEventListener('click', applyCustomTtl);
        ttlInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                applyCustomTtl();
            }
        });

        copyBtn.addEventListener('click', async () => {
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(currentResult.url);
                } else {
                    linkInput.focus();
                    linkInput.select();
                    if (!document.execCommand('copy')) throw new Error('copy failed');
                }
                copyBtn.textContent = '✓ 已复制';
                showToast('授权链接已复制', 'success');
                setTimeout(() => {
                    if (copyBtn.isConnected) copyBtn.textContent = '▧ 复制';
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

function isLoopbackHost() {
    const host = window.location.hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function detectLocalCallbackPort() {
    if (window.location.protocol === 'http:') {
        if (window.location.port) {
            const parsed = Number(window.location.port);
            if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
                return parsed;
            }
        } else if (isLoopbackHost()) {
            return 80;
        }
    }
    return undefined;
}

function setOAuthCallbackStatus(message, state = 'pending') {
    const statusEl = activeOAuthModal?.modal?.querySelector('#oauthCallbackStatus');
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.className = `oauth-callback-status is-${state}`;
}

function stopOAuthSessionListeners(ctx) {
    if (!ctx) return;
    if (ctx.pollTimer) {
        clearInterval(ctx.pollTimer);
        ctx.pollTimer = null;
    }
    if (ctx.messageHandler) {
        window.removeEventListener('message', ctx.messageHandler);
        ctx.messageHandler = null;
    }
    if (ctx.broadcastChannel) {
        try {
            ctx.broadcastChannel.close();
        } catch {
            // ignore
        }
        ctx.broadcastChannel = null;
    }
}

function cleanupRemoteOAuthSession(state) {
    if (!state) return;
    fetch(`/admin/oauth/session/${encodeURIComponent(state)}`, {
        method: 'DELETE',
        credentials: 'include'
    }).catch(() => {});
}

function closeOAuthModal({ keepServerSession = false } = {}) {
    const ctx = activeOAuthModal;
    if (!ctx) return;
    activeOAuthModal = null;

    stopOAuthSessionListeners(ctx);
    if (ctx.keydownHandler) {
        document.removeEventListener('keydown', ctx.keydownHandler);
    }
    if (!keepServerSession && ctx.session?.state && !ctx.finished) {
        cleanupRemoteOAuthSession(ctx.session.state);
    }
    if (ctx.modal && ctx.modal.parentNode) {
        ctx.modal.remove();
    }
}

async function pollOAuthSession(ctx = activeOAuthModal) {
    if (!ctx || ctx !== activeOAuthModal || ctx.finished || ctx.pollingInFlight || !ctx.session?.state) {
        return;
    }
    ctx.pollingInFlight = true;
    const expectedState = ctx.session.state;

    try {
        const response = await authFetch(`/admin/oauth/session/${encodeURIComponent(expectedState)}`);
        if (ctx !== activeOAuthModal || ctx.session?.state !== expectedState) {
            return;
        }

        if (response.status === 404) {
            ctx.finished = true;
            stopOAuthSessionListeners(ctx);
            setOAuthCallbackStatus('△ 自动回填监听已过期，重新点击“打开授权页面”可恢复', 'warning');
            return;
        }

        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || data.status !== 'received') {
            return;
        }

        ctx.finished = true;
        stopOAuthSessionListeners(ctx);

        if (data.error || !data.hasCode) {
            const reason = data.errorDescription || data.error || '未获取到授权码';
            setOAuthCallbackStatus(`× 授权未完成：${reason}，请重新打开授权页面`, 'error');
            showToast(`授权未完成: ${reason}`, 'error');
            return;
        }

        const input = ctx.modal.querySelector('#modalCallbackUrl');
        if (input && data.callbackUrl) {
            input.value = data.callbackUrl;
            input.classList.add('oauth-callback-filled');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }

        setOAuthCallbackStatus('✓ 已自动回填 localhost 回调链接，点击“提交”即可完成授权', 'success');
        showToast('已自动回填回调链接，请点击提交完成授权', 'success');
        ctx.modal.querySelector('#modalOAuthSubmitBtn')?.focus();
    } catch (error) {
        if (error.message === 'Unauthorized') {
            return;
        }
        // 网络抖动时保持静默，等待下次轮询
    } finally {
        ctx.pollingInFlight = false;
    }
}

async function ensureOAuthSession({ forceNew = false } = {}) {
    const ctx = activeOAuthModal;
    if (!ctx) return null;

    if (!forceNew && ctx.session && !ctx.finished) {
        return ctx.session;
    }
    if (!forceNew && ctx.sessionPromise) {
        return ctx.sessionPromise;
    }

    if (forceNew && ctx.session?.state && !ctx.finished) {
        cleanupRemoteOAuthSession(ctx.session.state);
    }
    stopOAuthSessionListeners(ctx);
    ctx.session = null;
    ctx.finished = false;
    setOAuthCallbackStatus('◌ 正在初始化本地回调监听...', 'pending');

    const port = detectLocalCallbackPort();
    const body = port !== undefined ? { port } : {};

    const requestPromise = (async () => {
        const response = await authFetch('/admin/oauth/session', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !data.authUrl || !data.state) {
            throw new Error(data.message || '初始化 OAuth 回调监听失败');
        }

        if (ctx !== activeOAuthModal) {
            cleanupRemoteOAuthSession(data.state);
            return null;
        }

        ctx.session = data;
        ctx.finished = false;

        const listenMsg = isLoopbackHost()
            ? `◌ 正在监听 localhost:${data.port} 回调，完成授权后将自动回填`
            : `◌ 已开启 localhost:${data.port} 回调监听（远程访问请手动粘贴回调 URL）`;
        setOAuthCallbackStatus(listenMsg, 'pending');

        const handleSignal = (payload) => {
            if (payload && payload.type === 'antigravity-oauth-callback-ready' && payload.state === data.state) {
                pollOAuthSession(ctx);
            }
        };

        ctx.messageHandler = (event) => handleSignal(event.data);
        window.addEventListener('message', ctx.messageHandler);

        if (typeof BroadcastChannel !== 'undefined') {
            try {
                ctx.broadcastChannel = new BroadcastChannel('antigravity-oauth-callback');
                ctx.broadcastChannel.onmessage = (event) => handleSignal(event.data);
            } catch {
                ctx.broadcastChannel = null;
            }
        }

        ctx.pollTimer = setInterval(() => {
            pollOAuthSession(ctx);
        }, 1000);

        return data;
    })().catch((error) => {
        if (ctx === activeOAuthModal && error.message !== 'Unauthorized') {
            setOAuthCallbackStatus(`△ 自动回填暂不可用：${error.message}，仍可手动粘贴回调 URL`, 'warning');
            showToast(`初始化回调监听失败: ${error.message}`, 'error');
        }
        return null;
    }).finally(() => {
        if (ctx.sessionPromise === requestPromise) {
            ctx.sessionPromise = null;
        }
    });

    ctx.sessionPromise = requestPromise;
    return requestPromise;
}

async function openOAuthWindow() {
    if (!activeOAuthModal) return;

    // 会话已就绪时同步打开新窗口，避免浏览器拦截弹窗
    if (activeOAuthModal.session?.authUrl && !activeOAuthModal.finished) {
        window.open(activeOAuthModal.session.authUrl, '_blank');
        return;
    }

    const popup = window.open('about:blank', '_blank');
    const session = await ensureOAuthSession({ forceNew: Boolean(activeOAuthModal.finished) });
    if (!session?.authUrl) {
        if (popup && !popup.closed) popup.close();
        return;
    }

    if (popup && !popup.closed) {
        popup.location.href = session.authUrl;
    } else {
        window.open(session.authUrl, '_blank');
    }
}

async function copyOAuthUrl() {
    const session = await ensureOAuthSession({ forceNew: Boolean(activeOAuthModal?.finished) });
    if (!session?.authUrl) return;

    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(session.authUrl);
        } else {
            const textarea = document.createElement('textarea');
            textarea.value = session.authUrl;
            textarea.setAttribute('readonly', '');
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            if (!document.execCommand('copy')) throw new Error('copy failed');
            textarea.remove();
        }
        showToast('授权链接已复制，在本地完成授权后将自动回填', 'success');
    } catch {
        showToast('复制失败', 'error');
    }
}

function showOAuthModal() {
    closeOAuthModal();
    const modal = document.createElement('div');
    modal.className = 'modal form-modal oauth-modal';
    modal.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">◉ OAuth授权登录</div>
            <div class="oauth-steps">
                <p><strong>✎ 授权流程：</strong></p>
                <p>1. 点击下方按钮打开 Google 授权页面</p>
                <p>2. 完成授权后，本地 localhost 回调链接会自动回填到下方输入框</p>
                <p>3. 确认回填链接后点击「提交」（远程部署也可手动复制粘贴）</p>
            </div>
            <div style="display: flex; gap: 8px; margin-bottom: 12px;">
                <button type="button" onclick="openOAuthWindow()" class="btn btn-success" style="flex: 1;">◉ 打开授权页面</button>
                <button type="button" onclick="copyOAuthUrl()" class="btn btn-info" style="flex: 1;">▧ 复制授权链接</button>
            </div>
            <div id="oauthCallbackStatus" class="oauth-callback-status is-pending" role="status">◌ 正在初始化本地回调监听...</div>
            <input type="text" id="modalCallbackUrl" placeholder="授权完成后自动回填，或手动粘贴回调URL (http://localhost:xxxxx/oauth-callback?code=...)">
            <div class="modal-actions">
                <button type="button" class="btn btn-secondary" onclick="closeOAuthModal()">取消</button>
                <button type="button" id="modalOAuthSubmitBtn" class="btn btn-success" onclick="processOAuthCallbackModal()">✓ 提交</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    const keydownHandler = (event) => {
        if (event.key === 'Escape') {
            closeOAuthModal();
        }
    };
    document.addEventListener('keydown', keydownHandler);

    const inputEl = modal.querySelector('#modalCallbackUrl');
    inputEl.addEventListener('input', () => {
        if (!inputEl.value.trim()) {
            inputEl.classList.remove('oauth-callback-filled');
        }
    });

    activeOAuthModal = {
        modal,
        session: null,
        sessionPromise: null,
        pollTimer: null,
        pollingInFlight: false,
        messageHandler: null,
        broadcastChannel: null,
        keydownHandler,
        finished: false
    };

    modal.onclick = (e) => {
        if (e.target === modal) closeOAuthModal();
    };

    ensureOAuthSession();
}

async function processOAuthCallbackModal() {
    const modal = activeOAuthModal?.modal || document.querySelector('.oauth-modal');
    const inputEl = modal ? modal.querySelector('#modalCallbackUrl') : document.getElementById('modalCallbackUrl');
    const callbackUrl = inputEl ? inputEl.value.trim() : '';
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
                closeOAuthModal({ keepServerSession: true });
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
        if (error.message !== 'Unauthorized') {
            showToast('处理失败: ' + error.message, 'error');
        }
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

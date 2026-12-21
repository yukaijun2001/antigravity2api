// Token 管理：列表展示、查看/复制 Refresh Token、账号模型测试、单条与批量删除

let cachedTokens = [];
let activeTokenTestController = null;

// 移动端操作区手动收起/展开
let actionBarCollapsed = localStorage.getItem('actionBarCollapsed') === 'true';

// 密码输入提示框
function showPasswordPrompt(message) {
    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.className = 'modal form-modal';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-title"><span class="ui-icon" data-icon="lock" aria-hidden="true"></span> 密码验证</div>
                <p>${escapeHtml(message)}</p>
                <div class="form-group">
                    <input type="password" id="promptPassword" placeholder="请输入密码" autocomplete="current-password">
                </div>
                <div class="modal-actions">
                    <button type="button" class="btn btn-secondary" id="promptCancelBtn">取消</button>
                    <button type="button" class="btn btn-success" id="promptConfirmBtn">确认</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const passwordInput = document.getElementById('promptPassword');
        const confirmBtn = document.getElementById('promptConfirmBtn');
        const cancelBtn = document.getElementById('promptCancelBtn');

        const cleanup = () => {
            confirmBtn.removeEventListener('click', handleConfirm);
            cancelBtn.removeEventListener('click', handleCancel);
            passwordInput.removeEventListener('keydown', handleKeydown);
            modal.removeEventListener('click', handleModalClick);
            modal.remove();
        };

        const handleConfirm = () => {
            const password = passwordInput.value;
            cleanup();
            resolve(password || null);
        };

        const handleCancel = () => {
            cleanup();
            resolve(null);
        };

        const handleKeydown = (e) => {
            if (e.key === 'Enter') {
                handleConfirm();
            } else if (e.key === 'Escape') {
                handleCancel();
            }
        };

        const handleModalClick = (e) => {
            if (e.target === modal) {
                cleanup();
                resolve(null);
            }
        };

        confirmBtn.addEventListener('click', handleConfirm);
        cancelBtn.addEventListener('click', handleCancel);
        passwordInput.addEventListener('keydown', handleKeydown);
        modal.addEventListener('click', handleModalClick);

        passwordInput.focus();
    });
}

// 手动切换操作区显示/隐藏（暴露到全局）
window.toggleActionBar = function () {
    const actionBar = document.getElementById('actionBar');
    const toggleBtn = document.getElementById('actionToggleBtn');

    if (!actionBar || !toggleBtn) return;

    actionBarCollapsed = !actionBarCollapsed;
    localStorage.setItem('actionBarCollapsed', actionBarCollapsed);

    if (actionBarCollapsed) {
        actionBar.classList.add('collapsed');
        toggleBtn.classList.add('collapsed');
        toggleBtn.title = '展开操作按钮';
    } else {
        actionBar.classList.remove('collapsed');
        toggleBtn.classList.remove('collapsed');
        toggleBtn.title = '收起操作按钮';
    }
};

// 初始化操作区状态（恢复保存的收起/展开状态）
function initActionBarState() {
    const actionBar = document.getElementById('actionBar');
    const toggleBtn = document.getElementById('actionToggleBtn');

    if (!actionBar || !toggleBtn) return;

    if (actionBarCollapsed) {
        actionBar.classList.add('collapsed');
        toggleBtn.classList.add('collapsed');
        toggleBtn.title = '展开操作按钮';
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initActionBarState);
} else {
    initActionBarState();
}

async function loadTokens() {
    try {
        const response = await authFetch('/admin/tokens');
        const data = await response.json();
        if (data.success) {
            renderTokens(Array.isArray(data.data) ? data.data : []);
        } else {
            showToast('加载失败: ' + (data.message || '未知错误'), 'error');
        }
    } catch (error) {
        if (error.message !== 'Unauthorized') {
            showToast('加载Token失败: ' + error.message, 'error');
        }
    }
}

function renderTokens(tokens) {
    cachedTokens = tokens;

    const totalEl = document.getElementById('totalTokens');
    if (totalEl) totalEl.textContent = tokens.length;

    const tokenList = document.getElementById('tokenList');
    if (!tokenList) return;

    if (tokens.length === 0) {
        tokenList.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon"><span class="ui-icon" data-icon="box" aria-hidden="true"></span></div>
                <div class="empty-state-text">暂无Token</div>
                <div class="empty-state-hint">点击上方 OAuth 按钮获取 Refresh Token</div>
            </div>
        `;
        return;
    }

    tokenList.innerHTML = tokens.map((token, index) => {
        const tokenId = token.id;
        const cardId = tokenId.substring(0, 8);
        const tokenNumber = index + 1;

        const safeTokenId = escapeJs(tokenId);
        const safeProjectId = escapeHtml(token.projectId || '未设置');
        const safeEmail = escapeHtml(token.email || '未获取');

        return `
        <div class="token-card ${!token.enable ? 'disabled' : ''}" id="card-${escapeHtml(cardId)}">
            <div class="token-header">
                <div class="token-header-left">
                    <span class="status ${token.enable ? 'enabled' : 'disabled'}">
                        <span class="ui-icon" data-icon="${token.enable ? 'check' : 'close'}" aria-hidden="true"></span> ${token.enable ? '启用' : '禁用'}
                    </span>
                    ${token.sub ? `<span class="status-subscription subscription-badge ${token.sub === 'free-tier' ? 'free-tier' : 'paid-tier'}" title="${escapeHtml(token.sub)}">${escapeHtml(formatSubTier(token.sub))}</span>` : ''}
                    ${token.credits !== null && token.credits !== undefined ? `<span class="status-credits ${Number(token.credits) <= 0 ? 'credits-empty' : ''}" title="剩余积分: ${formatCredits(token.credits)}"><span class="ui-icon" data-icon="credits" aria-hidden="true"></span> ${formatCredits(token.credits)}</span>` : ''}
                </div>
                <div class="token-header-right">
                    <button type="button" class="btn-icon" onclick="showTokenTestModal('${safeTokenId}', this)" title="测试模型" aria-label="测试模型"><span class="ui-icon" data-icon="test" aria-hidden="true"></span></button>
                    <button type="button" class="btn-icon" onclick="showTokenCredentials('${safeTokenId}')" title="查看账号凭证" aria-label="查看账号凭证"><span class="ui-icon" data-icon="key" aria-hidden="true"></span></button>
                    <span class="token-id">#${tokenNumber}</span>
                </div>
            </div>
            <div class="token-info">
                <div class="info-row sensitive-row" title="Project ID: ${safeProjectId}">
                    <span class="info-label"><span class="ui-icon" data-icon="box" aria-hidden="true"></span></span>
                    <span class="info-value sensitive-info">${safeProjectId}</span>
                </div>
                <div class="info-row sensitive-row" title="邮箱: ${safeEmail}">
                    <span class="info-label"><span class="ui-icon" data-icon="mail" aria-hidden="true"></span></span>
                    <span class="info-value sensitive-info">${safeEmail}</span>
                </div>
            </div>
            <div class="token-id-row" title="Token ID: ${escapeHtml(tokenId)}">
                <span class="token-id-label"><span class="ui-icon" data-icon="hash" aria-hidden="true"></span></span>
                <span class="token-id-value">${escapeHtml(tokenId.length > 24 ? tokenId.substring(0, 12) + '...' + tokenId.substring(tokenId.length - 8) : tokenId)}</span>
            </div>
            <div class="token-actions">
                <button type="button" class="btn btn-info btn-xs" onclick="copyRefreshToken('${safeTokenId}', this)" title="一键复制 Refresh Token"><span class="ui-icon" data-icon="copy" aria-hidden="true"></span> 复制 RT</button>
                <button type="button" class="btn btn-success btn-xs" onclick="showTokenTestModal('${safeTokenId}', this)" title="测试此账号可用模型"><span class="ui-icon" data-icon="test" aria-hidden="true"></span> 测试模型</button>
                <button type="button" class="btn btn-danger btn-xs" onclick="deleteToken('${safeTokenId}')" title="删除此账号"><span class="ui-icon" data-icon="trash" aria-hidden="true"></span> 删除</button>
            </div>
        </div>
        `;
    }).join('');

    updateSensitiveInfoDisplay();
}

async function copyRefreshToken(tokenId, triggerBtn) {
    if (triggerBtn) triggerBtn.disabled = true;
    try {
        const response = await authFetch(`/admin/tokens/${encodeURIComponent(tokenId)}/credentials`);
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.message || '读取凭证失败');
        }
        const refreshToken = result.data?.refresh_token || '';
        if (!refreshToken) {
            showToast('该账号没有 Refresh Token', 'warning');
            return;
        }
        const copied = await copyTokenCredential(refreshToken, 'Refresh Token 已复制到剪贴板');
        if (copied && triggerBtn && triggerBtn.isConnected) {
            const originalHtml = triggerBtn.innerHTML;
            triggerBtn.innerHTML = '<span class="ui-icon" data-icon="submit" aria-hidden="true"></span> 已复制';
            setTimeout(() => {
                if (triggerBtn.isConnected) triggerBtn.innerHTML = originalHtml;
            }, 1500);
        }
    } catch (error) {
        if (error.message !== 'Unauthorized') {
            showToast(`复制 Refresh Token 失败: ${error.message}`, 'error');
        }
    } finally {
        if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    }
}

async function showTokenCredentials(tokenId) {
    const token = cachedTokens.find(item => item.id === tokenId);
    if (!token) {
        showToast('Token不存在', 'error');
        return;
    }

    const credentialFields = {
        refreshTokenValue: 'refresh_token',
        accessTokenValue: 'access_token'
    };
    const credentials = { access_token: '', refresh_token: '' };
    const modal = document.createElement('div');
    modal.className = 'modal form-modal';
    modal.innerHTML = `
        <div class="modal-content token-credentials-modal" role="dialog" aria-modal="true" aria-labelledby="tokenCredentialsTitle">
            <div class="modal-title" id="tokenCredentialsTitle">账号凭证</div>
            <div class="token-credential-field">
                <label for="refreshTokenValue">Refresh token</label>
                <textarea id="refreshTokenValue" readonly spellcheck="false" autocomplete="off" placeholder="加载中..." data-revealed="false"></textarea>
                <div class="token-credential-actions">
                    <button type="button" class="btn btn-secondary btn-xs" data-credential-toggle="refreshTokenValue" aria-pressed="false" disabled>显示</button>
                    <button type="button" class="btn btn-info btn-xs" data-credential-copy="refreshTokenValue" disabled>复制</button>
                </div>
            </div>
            <div class="token-credential-field">
                <label for="accessTokenValue">Access token</label>
                <textarea id="accessTokenValue" readonly spellcheck="false" autocomplete="off" placeholder="加载中..." data-revealed="false"></textarea>
                <div class="token-credential-actions">
                    <button type="button" class="btn btn-secondary btn-xs" data-credential-toggle="accessTokenValue" aria-pressed="false" disabled>显示</button>
                    <button type="button" class="btn btn-info btn-xs" data-credential-copy="accessTokenValue" disabled>复制</button>
                </div>
            </div>
            <div class="modal-actions">
                <button type="button" class="btn btn-secondary" data-credential-close>关闭</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    modal.tabIndex = -1;
    modal.focus();

    const close = () => {
        credentials.access_token = '';
        credentials.refresh_token = '';
        modal.remove();
    };
    modal.addEventListener('click', event => {
        if (event.target === modal || event.target.closest('[data-credential-close]')) close();
    });
    modal.addEventListener('click', async event => {
        const toggle = event.target.closest('[data-credential-toggle]');
        if (toggle) {
            const input = document.getElementById(toggle.dataset.credentialToggle);
            const revealed = input.dataset.revealed !== 'true';
            const credential = credentials[credentialFields[input.id]];
            input.dataset.revealed = String(revealed);
            input.value = revealed ? credential : (credential ? '••••••••••••••••' : '');
            toggle.textContent = revealed ? '隐藏' : '显示';
            toggle.setAttribute('aria-pressed', String(revealed));
            return;
        }

        const copy = event.target.closest('[data-credential-copy]');
        if (copy) {
            const fieldId = copy.dataset.credentialCopy;
            await copyTokenCredential(credentials[credentialFields[fieldId]]);
        }
    });
    modal.addEventListener('keydown', event => {
        if (event.key === 'Escape') close();
    });

    try {
        const response = await authFetch(`/admin/tokens/${encodeURIComponent(tokenId)}/credentials`);
        const result = await response.json();
        if (!result.success) throw new Error(result.message || '读取凭证失败');
        if (!modal.isConnected) return;

        Object.entries(credentialFields).forEach(([fieldId, credentialKey]) => {
            const value = result.data[credentialKey] || '';
            credentials[credentialKey] = value;
            const input = document.getElementById(fieldId);
            if (!input || !modal.isConnected) return;
            input.value = value ? '••••••••••••••••' : '';
            input.placeholder = value ? '' : '无凭证';
            const copyButton = modal.querySelector(`[data-credential-copy="${fieldId}"]`);
            const toggleButton = modal.querySelector(`[data-credential-toggle="${fieldId}"]`);
            if (copyButton) copyButton.disabled = !value;
            if (toggleButton) toggleButton.disabled = !value;
        });
    } catch (error) {
        if (error.message !== 'Unauthorized') showToast(`读取账号凭证失败: ${error.message}`, 'error');
        close();
    }
}

async function copyTokenCredential(value, successMessage = '凭证已复制到剪贴板') {
    if (!value) return false;

    try {
        await navigator.clipboard.writeText(value);
        showToast(successMessage, 'success');
        return true;
    } catch (error) {
        const fallback = document.createElement('textarea');
        fallback.value = value;
        fallback.setAttribute('readonly', '');
        fallback.style.position = 'fixed';
        fallback.style.opacity = '0';
        document.body.appendChild(fallback);
        fallback.select();
        const copied = document.execCommand('copy');
        fallback.remove();
        if (copied) {
            showToast(successMessage, 'success');
            return true;
        }
        showToast('无法直接访问剪贴板，请使用系统复制快捷键', 'warning');
        return false;
    }
}

async function showTokenTestModal(tokenId, trigger) {
    const accountIndex = cachedTokens.findIndex(token => token.id === tokenId);
    if (accountIndex < 0) {
        showToast('Token不存在', 'error');
        return;
    }
    const endpoint = `/admin/tokens/${encodeURIComponent(tokenId)}`;

    closeTokenTestModal();
    const modal = document.createElement('div');
    modal.className = 'modal form-modal token-test-modal';
    modal.innerHTML = `
        <section class="modal-content token-test-content" role="dialog" aria-modal="true" aria-labelledby="tokenTestTitle">
            <header class="token-test-header">
                <div>
                    <div class="modal-title" id="tokenTestTitle">账号模型测试</div>
                    <div class="token-test-account">账号 #${accountIndex + 1}</div>
                </div>
                <button type="button" class="btn-icon" data-test-close title="关闭" aria-label="关闭"><span class="ui-icon" data-icon="close" aria-hidden="true"></span></button>
            </header>
            <div class="token-test-controls">
                <div class="form-group compact">
                    <label for="tokenTestModel">模型</label>
                    <select id="tokenTestModel" disabled><option value="">正在加载模型...</option></select>
                </div>
                <div class="form-group compact">
                    <label for="tokenTestPrompt">提示词</label>
                    <textarea id="tokenTestPrompt" rows="4" maxlength="20000" placeholder="输入要发送给此账号的提示词"></textarea>
                </div>
                <div class="token-test-actions">
                    <span class="token-test-status" id="tokenTestStatus" role="status">正在加载账号模型</span>
                    <div>
                        <button type="button" class="btn btn-danger btn-sm" id="tokenTestStop" disabled>停止</button>
                        <button type="button" class="btn btn-info btn-sm" id="tokenTestSend" disabled>发送</button>
                    </div>
                </div>
            </div>
            <div class="token-test-result-label">流式响应</div>
            <pre class="token-test-output" id="tokenTestOutput" aria-live="polite">选择模型并输入提示词后发送。</pre>
        </section>
    `;
    document.body.appendChild(modal);

    const accountTest = { endpoint, controller: new AbortController(), modal, trigger };
    activeTokenTestController = accountTest;
    const modelSelect = modal.querySelector('#tokenTestModel');
    const promptInput = modal.querySelector('#tokenTestPrompt');
    const status = modal.querySelector('#tokenTestStatus');
    const sendButton = modal.querySelector('#tokenTestSend');
    const stopButton = modal.querySelector('#tokenTestStop');

    const close = () => closeTokenTestModal(modal);
    modal.addEventListener('click', event => {
        if (event.target === modal || event.target.closest('[data-test-close]')) close();
    });
    modal.addEventListener('keydown', event => {
        if (event.key === 'Escape') close();
    });
    promptInput.addEventListener('input', () => {
        sendButton.disabled = !modelSelect.value || !promptInput.value.trim() || stopButton.disabled === false;
    });
    modelSelect.addEventListener('change', () => {
        sendButton.disabled = !modelSelect.value || !promptInput.value.trim() || stopButton.disabled === false;
    });
    stopButton.addEventListener('click', () => accountTest.controller?.abort());
    sendButton.addEventListener('click', () => runTokenTest(accountTest));
    modal.querySelector('[data-test-close]').focus();

    try {
        const response = await authFetch(`${endpoint}/test-models`, { signal: accountTest.controller.signal });
        const data = await response.json();
        if (!data.success || !Array.isArray(data.data)) {
            throw new Error(data.message || '读取模型列表失败');
        }
        if (!modal.isConnected) return;

        const models = [...new Set(data.data.filter(model => typeof model === 'string' && model.trim()))];
        modelSelect.replaceChildren();
        if (models.length === 0) {
            modelSelect.add(new Option('此账号没有可用模型', ''));
            modelSelect.disabled = true;
            status.textContent = '未获取到此账号可用模型';
            return;
        }

        for (const model of models) {
            const displayName = data.displayNames?.[model];
            const label = typeof displayName === 'string' && displayName && displayName !== model
                ? `${displayName} (${model})`
                : model;
            modelSelect.add(new Option(label, model));
        }
        modelSelect.disabled = false;
        sendButton.disabled = !promptInput.value.trim();
        status.textContent = `${models.length} 个可用模型`;
    } catch (error) {
        if (!modal.isConnected || error.name === 'AbortError') return;
        if (error.message !== 'Unauthorized') {
            status.textContent = error.message;
            status.classList.add('error');
        }
        modelSelect.replaceChildren(new Option('模型加载失败', ''));
        modelSelect.disabled = true;
    } finally {
        accountTest.controller = null;
    }
}

function closeTokenTestModal(modal = activeTokenTestController?.modal) {
    if (!modal) return;
    let trigger;
    if (activeTokenTestController?.modal === modal) {
        activeTokenTestController.controller?.abort();
        trigger = activeTokenTestController.trigger;
        activeTokenTestController = null;
    }
    modal.remove();
    if (trigger?.isConnected) trigger.focus();
}

async function runTokenTest(accountTest) {
    const { endpoint, modal } = accountTest;
    if (activeTokenTestController !== accountTest || !modal.isConnected || accountTest.controller) return;
    const model = modal.querySelector('#tokenTestModel').value;
    const prompt = modal.querySelector('#tokenTestPrompt').value.trim();
    if (!model) {
        showToast('请选择模型', 'warning');
        return;
    }
    if (!prompt) {
        showToast('请输入提示词', 'warning');
        return;
    }

    const status = modal.querySelector('#tokenTestStatus');
    const output = modal.querySelector('#tokenTestOutput');
    const sendButton = modal.querySelector('#tokenTestSend');
    const stopButton = modal.querySelector('#tokenTestStop');
    output.textContent = '';
    status.textContent = `正在使用 ${model} 测试...`;
    status.classList.remove('error');
    sendButton.disabled = true;
    stopButton.disabled = false;
    const controller = new AbortController();
    accountTest.controller = controller;

    try {
        const response = await authFetch(`${endpoint}/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt }),
            signal: controller.signal
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            throw new Error(error.message || `请求失败 (HTTP ${response.status})`);
        }
        if (!response.body) throw new Error('浏览器不支持流式响应读取');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let completed = false;
        const appendEvent = rawEvent => {
            const lines = rawEvent.split(/\r?\n/);
            for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const rawData = line.slice(5).trim();
                if (!rawData || rawData === '[DONE]') continue;
                let event;
                try { event = JSON.parse(rawData); } catch { continue; }
                if (event.type === 'text' || event.type === 'content') {
                    output.textContent += event.content || '';
                } else if (event.type === 'reasoning') {
                    output.textContent += event.reasoning_content || '';
                } else if (event.type === 'tool_calls') {
                    const calls = (event.tool_calls || []).map(call => {
                        const name = call.function?.name || 'tool';
                        const args = call.function?.arguments || '';
                        return `[工具调用] ${name}\n${args}`;
                    }).join('\n');
                    if (calls) output.textContent += `\n${calls}\n`;
                } else if (event.type === 'error') {
                    throw new Error(event.message || '上游请求失败');
                } else if (event.type === 'done') {
                    completed = true;
                }
                output.scrollTop = output.scrollHeight;
            }
        };

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop() || '';
            events.forEach(appendEvent);
        }
        buffer += decoder.decode();
        if (buffer.trim()) appendEvent(buffer);
        if (!completed) throw new Error('流式响应提前中断，请重试');
        status.textContent = '响应完成';
    } catch (error) {
        if (error.name === 'AbortError') {
            status.textContent = '已停止';
        } else if (error.message !== 'Unauthorized') {
            status.textContent = error.message;
            status.classList.add('error');
            if (!output.textContent) output.textContent = error.message;
        }
    } finally {
        controller.abort();
        if (modal.isConnected && activeTokenTestController === accountTest) {
            accountTest.controller = null;
            stopButton.disabled = true;
            sendButton.disabled = !modal.querySelector('#tokenTestModel').value || !modal.querySelector('#tokenTestPrompt').value.trim();
        }
    }
}

async function deleteToken(tokenId) {
    const confirmed = await showConfirm('删除后无法恢复，确定删除？', '△ 删除确认');
    if (!confirmed) return;

    showLoading('正在删除...');
    try {
        const response = await authFetch(`/admin/tokens/${encodeURIComponent(tokenId)}`, {
            method: 'DELETE'
        });

        const data = await response.json();
        hideLoading();
        if (data.success) {
            showToast('已删除', 'success');
            loadTokens();
        } else {
            showToast(data.message || '删除失败', 'error');
        }
    } catch (error) {
        hideLoading();
        if (error.message !== 'Unauthorized') {
            showToast('删除失败: ' + error.message, 'error');
        }
    }
}

// 删除全部 Token 账号
async function deleteAllTokens() {
    const confirmed = await showConfirm(
        '此操作会永久删除所有 Token 账号，且无法恢复，确定继续吗？',
        '△ 删除所有账号'
    );
    if (!confirmed) return;

    const password = await showPasswordPrompt('请输入管理员密码以删除所有账号');
    if (!password) return;

    showLoading('正在删除所有账号...');
    try {
        const response = await authFetch('/admin/tokens/delete-all', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ password })
        });

        const data = await response.json();
        hideLoading();

        if (data.success) {
            showToast(data.message || '所有账号已删除', 'success');
            cachedTokens = [];
            loadTokens();
        } else if (response.status === 403) {
            showToast('密码错误，删除未执行', 'error');
        } else {
            showToast(data.message || '删除所有账号失败', 'error');
        }
    } catch (error) {
        hideLoading();
        if (error.message !== 'Unauthorized') {
            showToast('删除所有账号失败: ' + error.message, 'error');
        }
    }
}

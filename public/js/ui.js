// UI组件：Toast、Modal、Loading

// Toast 管理器 - 限制同时显示的 toast 数量
const toastManager = {
    maxToasts: 5,
    activeToasts: [],

    add(toast) {
        this.activeToasts.push(toast);
        // 如果超过最大数量，移除最旧的
        while (this.activeToasts.length > this.maxToasts) {
            const oldest = this.activeToasts.shift();
            if (oldest && oldest.parentNode) {
                oldest.remove();
            }
        }
    },

    remove(toast) {
        const index = this.activeToasts.indexOf(toast);
        if (index > -1) {
            this.activeToasts.splice(index, 1);
        }
    },

    clear() {
        for (const toast of this.activeToasts) {
            if (toast && toast.parentNode) {
                toast.remove();
            }
        }
        this.activeToasts = [];
    }
};

function showToast(message, type = 'info', title = '') {
    const icons = {
        success: '<span class="ui-icon" data-icon="check-circle" aria-hidden="true"></span>',
        error: '<span class="ui-icon" data-icon="error-circle" aria-hidden="true"></span>',
        warning: '<span class="ui-icon" data-icon="warning" aria-hidden="true"></span>',
        info: '<span class="ui-icon" data-icon="info" aria-hidden="true"></span>'
    };
    const titles = { success: '成功', error: '错误', warning: '警告', info: '提示' };
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    // 转义用户输入防止 XSS
    const safeTitle = escapeHtml(title || titles[type]);
    const safeMessage = escapeHtml(message);
    toast.innerHTML = `
        <div class="toast-icon">${icons[type] || icons.info}</div>
        <div class="toast-content">
            <div class="toast-title">${safeTitle}</div>
            <div class="toast-message">${safeMessage}</div>
        </div>
    `;
    document.body.appendChild(toast);
    toastManager.add(toast);

    // 使用 requestAnimationFrame 优化动画性能
    const removeToast = () => {
        toast.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            toastManager.remove(toast);
            if (toast.parentNode) {
                toast.remove();
            }
        }, 300);
    };

    setTimeout(removeToast, 3000);
}

function showConfirm(message, title = '确认操作') {
    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.className = 'modal';
        // 转义用户输入防止 XSS
        const safeTitle = escapeHtml(title);
        const safeMessage = escapeHtml(message);
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-title">${safeTitle}</div>
                <div class="modal-message">${safeMessage}</div>
                <div class="modal-actions">
                    <button class="btn btn-secondary" id="confirmCancelBtn">取消</button>
                    <button class="btn btn-danger" id="confirmOkBtn">确定</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const cancelBtn = modal.querySelector('#confirmCancelBtn');
        const okBtn = modal.querySelector('#confirmOkBtn');

        // 清理函数
        const cleanup = () => {
            cancelBtn.removeEventListener('click', handleCancel);
            okBtn.removeEventListener('click', handleOk);
            modal.removeEventListener('click', handleModalClick);
            modal.remove();
        };

        const handleCancel = () => {
            cleanup();
            resolve(false);
        };

        const handleOk = () => {
            cleanup();
            resolve(true);
        };

        const handleModalClick = (e) => {
            if (e.target === modal) {
                cleanup();
                resolve(false);
            }
        };

        cancelBtn.addEventListener('click', handleCancel);
        okBtn.addEventListener('click', handleOk);
        modal.addEventListener('click', handleModalClick);
    });
}

// 存储当前 loading overlay 引用
let currentLoadingOverlay = null;

function showLoading(text = '处理中...') {
    // 如果已有 loading，先移除
    hideLoading();

    const overlay = document.createElement('div');
    overlay.className = 'loading-overlay';
    overlay.id = 'loadingOverlay';
    // 转义用户输入防止 XSS
    const safeText = escapeHtml(text);
    overlay.innerHTML = `<div class="spinner"></div><div class="loading-text">${safeText}</div>`;
    document.body.appendChild(overlay);
    currentLoadingOverlay = overlay;
}

function hideLoading() {
    if (currentLoadingOverlay && currentLoadingOverlay.parentNode) {
        currentLoadingOverlay.remove();
    }
    currentLoadingOverlay = null;

    // 备用清理：通过 ID 查找
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) overlay.remove();
}

function switchTab(tab = 'tokens') {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    const targetTab = document.querySelector('.tab[data-tab="tokens"]');
    if (targetTab) {
        targetTab.classList.add('active');
    }

    const tokensPage = document.getElementById('tokensPage');
    if (tokensPage) {
        tokensPage.classList.remove('hidden');
        tokensPage.classList.remove('page-enter');
        void tokensPage.offsetWidth;
        tokensPage.classList.add('page-enter');
    }

    if (typeof loadTokens === 'function' && isLoggedIn) {
        loadTokens();
    }
}

// ==================== 通用弹窗工具 ====================

// 点击遮罩关闭（返回 cleanup 用于解绑）
function wireModalBackdropClose(modal, onClose) {
    if (!modal) return () => { };

    const handleModalClick = (e) => {
        if (e.target === modal) {
            try {
                onClose && onClose();
            } catch {
                // ignore
            }
        }
    };

    modal.addEventListener('click', handleModalClick);
    return () => {
        try {
            modal.removeEventListener('click', handleModalClick);
        } catch {
            // ignore
        }
    };
}

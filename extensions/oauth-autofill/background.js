const STORAGE_KEY = 'antigravityOAuthSessions';
const SESSION_TTL_MS = 10 * 60 * 1000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const inFlightStates = new Set();

async function readSessions() {
  const now = Date.now();
  const result = await chrome.storage.session.get(STORAGE_KEY);
  const raw = result && typeof result[STORAGE_KEY] === 'object' && result[STORAGE_KEY] !== null
    ? result[STORAGE_KEY]
    : {};
  const cleaned = {};
  let changed = false;

  for (const [state, session] of Object.entries(raw)) {
    if (session && typeof session.expiresAt === 'number' && session.expiresAt > now) {
      cleaned[state] = session;
    } else {
      changed = true;
    }
  }

  if (changed) {
    await chrome.storage.session.set({ [STORAGE_KEY]: cleaned });
  }
  return cleaned;
}

async function writeSessions(sessions) {
  await chrome.storage.session.set({ [STORAGE_KEY]: sessions });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'WATCH_SESSION') {
    const state = typeof message.state === 'string' ? message.state.trim() : '';
    const tabId = sender?.tab?.id;
    const windowId = sender?.tab?.windowId;
    const tabUrl = sender?.tab?.url || '';

    if (!state || typeof tabId !== 'number' || !tabUrl) {
      sendResponse({ ok: false });
      return;
    }

    let origin = '';
    try {
      const parsed = new URL(tabUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        sendResponse({ ok: false });
        return;
      }
      origin = parsed.origin;
    } catch {
      sendResponse({ ok: false });
      return;
    }

    readSessions()
      .then(async (sessions) => {
        sessions[state] = {
          state,
          tabId,
          windowId,
          origin,
          port: Number(message.port) || null,
          host: typeof message.host === 'string' ? message.host : 'localhost',
          expiresAt: Date.now() + SESSION_TTL_MS
        };
        await writeSessions(sessions);
        sendResponse({ ok: true });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'UNWATCH_SESSION') {
    const state = typeof message.state === 'string' ? message.state.trim() : '';
    if (!state) {
      sendResponse({ ok: true });
      return;
    }
    readSessions()
      .then(async (sessions) => {
        if (state in sessions) {
          delete sessions[state];
          await writeSessions(sessions);
        }
        sendResponse({ ok: true });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  readSessions()
    .then(async (sessions) => {
      let changed = false;
      for (const [state, session] of Object.entries(sessions)) {
        if (session?.tabId === closedTabId) {
          delete sessions[state];
          changed = true;
        }
      }
      if (changed) {
        await writeSessions(sessions);
      }
    })
    .catch(() => {});
});

function parseLoopbackCallback(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('http://')) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:') return null;
    if (!LOOPBACK_HOSTS.has(url.hostname)) return null;
    if (url.pathname !== '/oauth-callback') return null;
    const state = url.searchParams.get('state');
    if (!state) return null;
    return { url, state };
  } catch {
    return null;
  }
}

async function handlePotentialCallback(callbackTabId, rawUrl) {
  const parsed = parseLoopbackCallback(rawUrl);
  if (!parsed) return;

  const { url, state } = parsed;
  if (inFlightStates.has(state)) return;
  inFlightStates.add(state);

  try {
    const sessions = await readSessions();
    const session = sessions[state];
    if (!session) return;

    delete sessions[state];
    await writeSessions(sessions);

    let deliveredToTab = false;
    try {
      const response = await chrome.tabs.sendMessage(session.tabId, {
        type: 'CALLBACK_CAPTURED',
        state,
        callbackUrl: rawUrl
      });
      deliveredToTab = Boolean(response && response.ok);
    } catch {
      deliveredToTab = false;
    }

    if (deliveredToTab) {
      try {
        await chrome.tabs.update(session.tabId, { active: true });
        if (typeof session.windowId === 'number') {
          await chrome.windows.update(session.windowId, { focused: true });
        }
      } catch {
        // ignore focus errors
      }
      if (typeof callbackTabId === 'number' && callbackTabId !== session.tabId) {
        try {
          await chrome.tabs.remove(callbackTabId);
        } catch {
          // ignore close errors
        }
      }
      return;
    }

    // 管理后台标签页未接收到消息时，回退将回调直接转发给管理后台服务端
    if (session.origin && typeof callbackTabId === 'number') {
      const relayTarget = `${session.origin}/oauth-callback${url.search}`;
      try {
        await chrome.tabs.update(callbackTabId, { url: relayTarget });
      } catch {
        // ignore redirect errors
      }
    }
  } finally {
    setTimeout(() => inFlightStates.delete(state), 5000);
  }
}

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  void handlePotentialCallback(details.tabId, details.url);
});

chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (details.frameId !== 0) return;
  void handlePotentialCallback(details.tabId, details.url);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (typeof changeInfo.url === 'string') {
    void handlePotentialCallback(tabId, changeInfo.url);
  }
});

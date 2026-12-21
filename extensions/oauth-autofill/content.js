(() => {
  const EXT_VERSION = '1.0.0';

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;

    if (data.type === 'antigravity-oauth-ext-ping') {
      window.postMessage(
        {
          type: 'antigravity-oauth-ext-pong',
          version: EXT_VERSION
        },
        window.location.origin
      );
      return;
    }

    if (data.type === 'antigravity-oauth-ext-watch' && typeof data.state === 'string' && data.state) {
      chrome.runtime.sendMessage(
        {
          type: 'WATCH_SESSION',
          state: data.state,
          port: data.port,
          host: data.host
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
      return;
    }

    if (data.type === 'antigravity-oauth-ext-unwatch' && typeof data.state === 'string' && data.state) {
      chrome.runtime.sendMessage(
        {
          type: 'UNWATCH_SESSION',
          state: data.state
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (
      message &&
      message.type === 'CALLBACK_CAPTURED' &&
      typeof message.state === 'string' &&
      typeof message.callbackUrl === 'string'
    ) {
      window.postMessage(
        {
          type: 'antigravity-oauth-ext-callback',
          state: message.state,
          callbackUrl: message.callbackUrl
        },
        window.location.origin
      );
      sendResponse({ ok: true });
    }
  });
})();

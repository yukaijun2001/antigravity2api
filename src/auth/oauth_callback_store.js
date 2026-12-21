import crypto from 'crypto';

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 32;

/**
 * In-memory store for pending local OAuth callbacks keyed by a random state token.
 * Only sessions created by an authenticated admin are accepted by /oauth-callback.
 */
export class OAuthCallbackStore {
  constructor({ ttlMs = DEFAULT_TTL_MS, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.sessions = new Map();
  }

  createSession({ host = 'localhost', port, redirectUri }) {
    this.prune();

    const state = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = now + this.ttlMs;
    const normalizedHost = host === '127.0.0.1' ? '127.0.0.1' : 'localhost';

    const session = {
      state,
      host: normalizedHost,
      port,
      redirectUri,
      status: 'pending',
      callbackUrl: null,
      code: null,
      error: null,
      errorDescription: null,
      createdAt: now,
      expiresAt,
      receivedAt: null
    };

    this.sessions.set(state, session);

    while (this.sessions.size > this.maxEntries) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }

    return {
      state,
      host: normalizedHost,
      port,
      redirectUri,
      expiresAt,
      expiresIn: Math.ceil(this.ttlMs / 1000)
    };
  }

  completeSession(state, { search = '', code = null, error = null, errorDescription = null } = {}) {
    if (typeof state !== 'string' || !state) return null;

    this.prune();
    const session = this.sessions.get(state);
    if (!session) return null;

    if (session.status !== 'received') {
      const normalizedSearch = search && search.startsWith('?') ? search : (search ? `?${search}` : '');
      session.status = 'received';
      session.callbackUrl = `http://${session.host || 'localhost'}:${session.port}/oauth-callback${normalizedSearch}`;
      session.code = code || null;
      session.error = error || null;
      session.errorDescription = errorDescription || null;
      session.receivedAt = Date.now();
    }

    return { ...session };
  }

  getSession(state, { consumeIfReceived = true } = {}) {
    if (typeof state !== 'string' || !state) return null;

    this.prune();
    const session = this.sessions.get(state);
    if (!session) return null;

    const snapshot = { ...session };
    if (consumeIfReceived && session.status === 'received') {
      this.sessions.delete(state);
    }
    return snapshot;
  }

  deleteSession(state) {
    if (typeof state !== 'string' || !state) return false;
    return this.sessions.delete(state);
  }

  prune(now = Date.now()) {
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.sessions.delete(key);
      }
    }
  }
}

export const oauthCallbackStore = new OAuthCallbackStore();
export default oauthCallbackStore;

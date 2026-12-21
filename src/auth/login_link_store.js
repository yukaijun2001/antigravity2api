import crypto from 'crypto';

export const DEFAULT_AUTH_LINK_TTL_SECONDS = 10 * 60;
export const MIN_AUTH_LINK_TTL_SECONDS = 60;
export const MAX_AUTH_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

const DEFAULT_TTL_MS = DEFAULT_AUTH_LINK_TTL_SECONDS * 1000;
const DEFAULT_MAX_ENTRIES = 32;

/**
 * In-memory store for one-time administrator login links.
 * Only a SHA-256 digest is retained so a leaked process dump cannot directly
 * be used as a login link. Entries intentionally disappear on process restart.
 */
export class LoginLinkStore {
  constructor({ ttlMs = DEFAULT_TTL_MS, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  create(metadata = {}, { ttlMs } = {}) {
    this.prune();

    const effectiveTtlMs = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : this.ttlMs;
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + effectiveTtlMs;
    this.entries.set(this.digest(token), {
      createdAt: now,
      expiresAt,
      metadata
    });

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    return { token, expiresAt, expiresIn: Math.ceil(effectiveTtlMs / 1000) };
  }

  consume(token) {
    if (typeof token !== 'string' || !token) return null;

    const key = this.digest(token);
    const entry = this.entries.get(key);
    if (!entry) return null;

    // Delete before returning so concurrent requests can only consume once.
    this.entries.delete(key);
    if (entry.expiresAt <= Date.now()) return null;
    return entry;
  }

  revoke(token) {
    if (typeof token !== 'string' || !token) return false;
    return this.entries.delete(this.digest(token));
  }

  prune(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }

  digest(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}

export const loginLinkStore = new LoginLinkStore();

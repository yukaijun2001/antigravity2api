import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDataDir } from '../utils/paths.js';
import log from '../utils/logger.js';

const AUTH_FILE_VERSION = 1;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export const MIN_ADMIN_PASSWORD_LENGTH = 6;
export const MAX_ADMIN_PASSWORD_LENGTH = 100;

function constantTimeEqualString(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P
  }).toString('hex');
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derivedKey}`;
}

export function verifyPasswordHash(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];

  if (
    !Number.isInteger(n) || n <= 1 ||
    !Number.isInteger(r) || r <= 0 ||
    !Number.isInteger(p) || p <= 0 ||
    !salt ||
    !expectedHex ||
    expectedHex.length % 2 !== 0
  ) {
    return false;
  }

  let expected;
  try {
    expected = Buffer.from(expectedHex, 'hex');
  } catch {
    return false;
  }

  if (expected.length === 0) {
    return false;
  }

  try {
    const derived = crypto.scryptSync(password, salt, expected.length, { N: n, r, p });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function validateNewAdminPassword(password, confirmPassword) {
  if (typeof password !== 'string' || password.trim().length === 0) {
    return { valid: false, message: '请输入登录密码' };
  }
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return { valid: false, message: `密码长度至少为 ${MIN_ADMIN_PASSWORD_LENGTH} 位` };
  }
  if (password.length > MAX_ADMIN_PASSWORD_LENGTH) {
    return { valid: false, message: `密码长度不能超过 ${MAX_ADMIN_PASSWORD_LENGTH} 位` };
  }
  if (typeof confirmPassword !== 'string' || password !== confirmPassword) {
    return { valid: false, message: '两次输入的密码不一致' };
  }
  return { valid: true };
}

export class AdminAuthStore {
  constructor({ filePath = path.join(getDataDir(), 'admin_auth.json'), getEnv = () => process.env } = {}) {
    this.filePath = filePath;
    this._getEnv = getEnv;
    this._jwtSecret = null;
    this._setupInProgress = false;
  }

  getEnvPassword() {
    const value = this._getEnv()?.ADMIN_PASSWORD;
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
    return null;
  }

  getEnvJwtSecret() {
    const value = this._getEnv()?.JWT_SECRET;
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    return null;
  }

  _readFile() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('admin_auth.json 格式无效');
      }
      return parsed;
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return {};
      }
      log.error(`读取管理员认证文件失败 (${this.filePath}):`, error.message);
      throw error;
    }
  }

  _writeFileAtomic(data) {
    const dir = path.dirname(this.filePath);
    const base = path.basename(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const tempPath = path.join(
      dir,
      `.${base}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`
    );

    try {
      fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {
        // Windows 等非 POSIX 文件系统忽略 chmod 错误
      }
      fs.renameSync(tempPath, this.filePath);
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {
        // ignore
      }
    } catch (error) {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // ignore cleanup errors
      }
      throw error;
    }
  }

  getPasswordSource() {
    if (this.getEnvPassword()) {
      return 'env';
    }
    const stored = this._readFile();
    if (typeof stored.passwordHash === 'string' && stored.passwordHash.startsWith('scrypt$')) {
      return 'store';
    }
    return 'none';
  }

  isPasswordConfigured() {
    return this.getPasswordSource() !== 'none';
  }

  needsInitialSetup() {
    return !this.isPasswordConfigured();
  }

  verifyPassword(password) {
    if (typeof password !== 'string' || password.length === 0 || password.length > MAX_ADMIN_PASSWORD_LENGTH) {
      return false;
    }

    const envPassword = this.getEnvPassword();
    if (envPassword !== null) {
      return constantTimeEqualString(password, envPassword);
    }

    const stored = this._readFile();
    if (typeof stored.passwordHash !== 'string' || !stored.passwordHash) {
      return false;
    }
    return verifyPasswordHash(password, stored.passwordHash);
  }

  setupInitialPassword(password) {
    if (this._setupInProgress) {
      const error = new Error('登录密码正在初始化，请稍后重试');
      error.code = 'ALREADY_CONFIGURED';
      throw error;
    }

    this._setupInProgress = true;
    try {
      if (this.getEnvPassword() !== null) {
        const error = new Error('已通过环境变量配置登录密码，无法重复初始化');
        error.code = 'ALREADY_CONFIGURED';
        throw error;
      }

      const existing = this._readFile();
      if (typeof existing.passwordHash === 'string' && existing.passwordHash.startsWith('scrypt$')) {
        const error = new Error('登录密码已设置，无法重复初始化');
        error.code = 'ALREADY_CONFIGURED';
        throw error;
      }

      const jwtSecret =
        (typeof existing.jwtSecret === 'string' && existing.jwtSecret.trim()) ||
        this._jwtSecret ||
        crypto.randomBytes(32).toString('hex');

      const nextData = {
        version: AUTH_FILE_VERSION,
        passwordHash: hashPassword(password),
        jwtSecret,
        passwordUpdatedAt: new Date().toISOString()
      };

      this._writeFileAtomic(nextData);
      this._jwtSecret = jwtSecret;
      return { configured: true };
    } finally {
      this._setupInProgress = false;
    }
  }

  getJwtSecret() {
    const envSecret = this.getEnvJwtSecret();
    if (envSecret) {
      return envSecret;
    }

    if (this._jwtSecret) {
      return this._jwtSecret;
    }

    let canPersist = true;
    let existing = {};
    try {
      existing = this._readFile();
    } catch (error) {
      canPersist = false;
      log.warn(`无法读取管理员认证文件，将仅在内存中使用临时 JWT_SECRET: ${error.message}`);
    }

    if (typeof existing.jwtSecret === 'string' && existing.jwtSecret.trim().length > 0) {
      this._jwtSecret = existing.jwtSecret.trim();
      return this._jwtSecret;
    }

    const generated = crypto.randomBytes(32).toString('hex');
    this._jwtSecret = generated;

    if (canPersist) {
      try {
        this._writeFileAtomic({
          version: AUTH_FILE_VERSION,
          ...existing,
          jwtSecret: generated
        });
      } catch (error) {
        log.warn(`持久化 JWT_SECRET 失败，将仅在当前进程内存中使用: ${error.message}`);
      }
    }

    return generated;
  }
}

export const adminAuthStore = new AdminAuthStore();
export default adminAuthStore;

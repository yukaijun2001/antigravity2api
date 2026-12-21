import crypto from 'crypto';
import log from '../utils/logger.js';
import requesterManager from '../utils/requesterManager.js';
import ProjectIdFetcher from './project_id_fetcher.js';
import { OAUTH_CONFIG, OAUTH_SCOPES } from '../constants/oauth.js';

class OAuthManager {
	constructor() {
		this.state = crypto.randomUUID();
	}

	normalizeLoopbackHost(host = 'localhost') {
		return host === '127.0.0.1' ? '127.0.0.1' : 'localhost';
	}

	/**
	 * 生成授权URL
	 * @param {number} port - 回调端口
	 * @param {string} [state] - 自定义 OAuth state（默认使用实例 state）
	 * @param {string} [callbackHost] - 回环主机（localhost 或 127.0.0.1）
	 */
	generateAuthUrl(port, state = `${this.state}_antigravity`, callbackHost = 'localhost') {
		const host = this.normalizeLoopbackHost(callbackHost);
		const params = new URLSearchParams({
			access_type: 'offline',
			client_id: OAUTH_CONFIG.CLIENT_ID,
			prompt: 'consent',
			redirect_uri: `http://${host}:${port}/oauth-callback`,
			response_type: 'code',
			scope: OAUTH_SCOPES.join(' '),
			state
		});
		return `${OAUTH_CONFIG.AUTH_URL}?${params.toString()}`;
	}

	/**
	 * 交换授权码获取Token
	 * @param {string} code - 授权码
	 * @param {number} port - 回调端口
	 * @param {string} [callbackHost] - 回环主机（localhost 或 127.0.0.1）
	 */
	async exchangeCodeForToken(code, port, callbackHost = 'localhost') {
		const host = this.normalizeLoopbackHost(callbackHost);
		const postData = new URLSearchParams({
			code,
			client_id: OAUTH_CONFIG.CLIENT_ID,
			client_secret: OAUTH_CONFIG.CLIENT_SECRET,
			redirect_uri: `http://${host}:${port}/oauth-callback`,
			grant_type: 'authorization_code'
		});

		const headers = {
			'Host': 'oauth2.googleapis.com',
			'User-Agent': 'Go-http-client/1.1',
			'Content-Type': 'application/x-www-form-urlencoded',
			'Accept-Encoding': 'gzip'
		};

		try {
			const { data } = await requesterManager.fetch(OAUTH_CONFIG.TOKEN_URL, {
				method: 'POST',
				headers,
				body: postData.toString(),
			});
			return data;
		} catch (error) {
			throw new Error(`Token交换请求失败 (${error.status ?? ''}): ${error.message}`);
		}
	}

	/**
	 * 获取用户邮箱
	 */
	async fetchUserEmail(accessToken) {
		const headers = {
			'Host': 'www.googleapis.com',
			'User-Agent': 'Go-http-client/1.1',
			'Authorization': `Bearer ${accessToken}`,
			'Accept-Encoding': 'gzip'
		};

		try {
			const { data } = await requesterManager.fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
				method: 'GET',
				headers,
			});
			return data?.email;
		} catch (err) {
			log.warn('获取用户邮箱失败:', err.message);
			return null;
		}
	}

	/**
	 * 使用 ProjectIdFetcher 的新方法进行完整验证
	 * @param {string} accessToken - 访问令牌
	 * @returns {Promise<{projectId: string|null, sub: string, hasQuota: boolean, source: string, isActivated: boolean, credits: number|null}>}
	 */
	async validateAccount(accessToken) {
		const fetcher = new ProjectIdFetcher();
		return await fetcher.validateAccount({ access_token: accessToken });
	}

	/**
	 * 完整的OAuth认证流程：交换Token -> 获取邮箱 -> 资格校验
	 * @param {string} code - 授权码
	 * @param {number} port - 回调端口
	 * @param {string} [callbackHost] - 回环主机（localhost 或 127.0.0.1）
	 */
	async authenticate(code, port, callbackHost = 'localhost') {
		// 1. 交换授权码获取Token
		const tokenData = await this.exchangeCodeForToken(code, port, callbackHost);

		if (!tokenData.access_token) {
			throw new Error('Token交换失败：未获取到access_token');
		}

		const account = {
			access_token: tokenData.access_token,
			refresh_token: tokenData.refresh_token,
			expires_in: tokenData.expires_in,
			timestamp: Date.now()
		};

		// 2. 获取用户邮箱
		const email = await this.fetchUserEmail(account.access_token);
		if (email) {
			account.email = email;
			log.info(`[antigravity] 获取到用户邮箱: ${email}`);
		}

		// 3. 资格校验
		const validation = await this.validateAccount(account.access_token);

		account.projectId = validation.projectId;
		account.sub = validation.sub;
		account.hasQuota = validation.hasQuota;
		account.isActivated = validation.isActivated;

		// 保存积分信息（仅 free-tier 以上订阅才有）
		if (validation.credits !== null && validation.credits !== undefined) {
			account.credits = validation.credits;
			log.info(`[antigravity] 账号验证完成: sub=${validation.sub}, source=${validation.source}, credits=${validation.credits}`);
		} else {
			log.info(`[antigravity] 账号验证完成: sub=${validation.sub}, source=${validation.source}`);
		}

		account.enable = true;

		return account;
	}
}

export default new OAuthManager();

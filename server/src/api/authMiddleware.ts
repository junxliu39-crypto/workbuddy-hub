import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { CryptoBox } from '../utils/crypto.js';
import { verifySessionToken } from '../utils/crypto.js';
import type { StoreRepository } from '../store/repositories.js';

export const SESSION_COOKIE_NAME = 'wb_session';

export function requireAdminSession(store: StoreRepository, crypto: CryptoBox): MiddlewareHandler {
  return async (c, next) => {
    if (!store.hasAdminPassword()) {
      return c.json({ error: '系统尚未初始化管理员密码' }, 401);
    }
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const authHeader = c.req.header('authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const token = cookieToken || bearer;
    if (!token) {
      return c.json({ error: '未登录或会话已过期' }, 401);
    }
    const payload = verifySessionToken(token, crypto.signingKey);
    if (!payload) {
      return c.json({ error: '登录会话无效或已过期' }, 401);
    }
    await next();
  };
}

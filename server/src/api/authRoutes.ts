import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { StoreRepository } from '../store/repositories.js';
import { type CryptoBox, signSessionToken, verifySessionToken } from '../utils/crypto.js';
import { SESSION_COOKIE_NAME } from './authMiddleware.js';

const passwordSchema = z.object({
  password: z.string().min(4, '密码长度至少 4 位').max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(4, '新密码长度至少 4 位').max(128),
});

export function createAuthRoutes(deps: {
  store: StoreRepository;
  crypto: CryptoBox;
  version: string;
}): Hono {
  const app = new Hono();

  function setSessionCookie(c: Parameters<typeof setCookie>[0], token: string) {
    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 7 * 86400,
    });
  }

  app.get('/status', (c) => {
    const initialized = deps.store.hasAdminPassword();
    const token = getCookie(c, SESSION_COOKIE_NAME);
    const authenticated = Boolean(initialized && token && verifySessionToken(token, deps.crypto.signingKey));
    return c.json({ initialized, authenticated, version: deps.version });
  });

  app.post('/setup', async (c) => {
    if (deps.store.hasAdminPassword()) {
      return c.json({ error: '管理员密码已初始化，请直接登录' }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = passwordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
    }
    deps.store.setAdminPassword(parsed.data.password);
    const token = signSessionToken('admin', deps.crypto.signingKey);
    setSessionCookie(c, token);
    return c.json({ ok: true });
  });

  app.post('/login', async (c) => {
    if (!deps.store.hasAdminPassword()) {
      return c.json({ error: '系统尚未初始化，请先设置管理员密码' }, 400);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = passwordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '请输入有效密码' }, 400);
    }
    if (!deps.store.verifyAdminPassword(parsed.data.password)) {
      return c.json({ error: '密码错误' }, 401);
    }
    const token = signSessionToken('admin', deps.crypto.signingKey);
    setSessionCookie(c, token);
    return c.json({ ok: true });
  });

  app.post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  app.post('/password', async (c) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (!token || !verifySessionToken(token, deps.crypto.signingKey)) {
      return c.json({ error: '未登录' }, 401);
    }
    const body = await c.req.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
    }
    if (!deps.store.verifyAdminPassword(parsed.data.currentPassword)) {
      return c.json({ error: '当前密码不正确' }, 400);
    }
    deps.store.setAdminPassword(parsed.data.newPassword);
    const nextToken = signSessionToken('admin', deps.crypto.signingKey);
    setSessionCookie(c, nextToken);
    return c.json({ ok: true });
  });

  return app;
}

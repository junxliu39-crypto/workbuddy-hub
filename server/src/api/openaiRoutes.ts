import { Hono } from 'hono';
import type { GatewayKeyView } from '@wb/shared';
import type { GatewayRouter } from '../gateway/router.js';
import type { StoreRepository } from '../store/repositories.js';

export function createOpenAiRoutes(deps: {
  store: StoreRepository;
  gateway: GatewayRouter;
}): Hono<{ Variables: { gatewayKey: GatewayKeyView } }> {
  const app = new Hono<{ Variables: { gatewayKey: GatewayKeyView } }>();

  app.use('*', async (c, next) => {
    const auth = c.req.header('authorization') || '';
    const xKey = c.req.header('x-api-key') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : xKey.trim();

    if (!token) {
      return c.json({ error: { message: 'Missing API key', type: 'invalid_request_error' } }, 401);
    }
    const key = deps.store.findGatewayKeyByToken(token);
    if (!key || !key.enabled) {
      return c.json({ error: { message: 'Invalid or disabled API key', type: 'invalid_request_error' } }, 401);
    }
    if (!deps.gateway.checkKeyRateLimit(key.id, key.rateLimitRpm)) {
      return c.json({ error: { message: 'Rate limit exceeded for API key', type: 'rate_limit_error' } }, 429);
    }
    c.set('gatewayKey', key);
    await next();
  });

  app.get('/models', async (c) => {
    const key = c.get('gatewayKey');
    let models = await deps.gateway.getAvailableModels();
    if (key.allowedModels.length > 0) {
      const allowed = new Set(key.allowedModels);
      models = models.filter((m) => allowed.has(m));
    }
    const created = Math.floor(Date.now() / 1000);
    return c.json({
      object: 'list',
      data: models.map((id) => ({
        id,
        object: 'model',
        created,
        owned_by: 'workbuddy',
      })),
    });
  });

  app.post('/chat/completions', async (c) => {
    const key = c.get('gatewayKey');
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.messages)) {
      return c.json({ error: { message: 'Invalid body: messages array required', type: 'invalid_request_error' } }, 400);
    }
    const model = String(body.model || '');
    if (key.allowedModels.length > 0 && model && !key.allowedModels.includes(model)) {
      return c.json(
        { error: { message: `Model ${model} is not allowed for this API key`, type: 'permission_error' } },
        403,
      );
    }
    return deps.gateway.handleChatCompletion({
      body,
      apiKeyId: key.id,
      apiKeyName: key.name,
      signal: c.req.raw.signal,
    });
  });

  return app;
}

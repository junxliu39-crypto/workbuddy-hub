import { Hono } from 'hono';
import { GatewayRouter } from './gateway/router.js';
import { TaskJobManager } from './jobs/taskJobs.js';
import { NotifyDispatcher } from './notify/dispatcher.js';
import { SchedulerEngine } from './scheduler/engine.js';
import type { StoreRepository } from './store/repositories.js';
import type { WorkBuddyClient } from './upstream/index.js';
import type { CryptoBox } from './utils/crypto.js';
import { requireAdminSession } from './api/authMiddleware.js';
import { createAuthRoutes } from './api/authRoutes.js';
import { createOpenAiRoutes } from './api/openaiRoutes.js';
import { createPanelRoutes } from './api/panelRoutes.js';

export interface AppBundle {
  app: Hono;
  scheduler: SchedulerEngine;
  gateway: GatewayRouter;
  notify: NotifyDispatcher;
  taskJobs: TaskJobManager;
}

export function createApp(deps: {
  store: StoreRepository;
  crypto: CryptoBox;
  client: WorkBuddyClient;
  version: string;
  fetchImpl?: typeof fetch;
}): AppBundle {
  const notify = new NotifyDispatcher(deps.store, deps.fetchImpl);
  const scheduler = new SchedulerEngine(deps.store, deps.client, notify);
  const taskJobs = new TaskJobManager(deps.store, deps.client);
  const gateway = new GatewayRouter(deps.store, deps.client);

  const app = new Hono();

  app.get('/api/health', (c) => c.json({ ok: true, version: deps.version, time: Date.now() }));

  app.route('/api/auth', createAuthRoutes({
    store: deps.store,
    crypto: deps.crypto,
    version: deps.version,
  }));

  const protectedApi = new Hono();
  protectedApi.use('*', requireAdminSession(deps.store, deps.crypto));
  protectedApi.route(
    '/',
    createPanelRoutes({
      store: deps.store,
      client: deps.client,
      scheduler,
      taskJobs,
      gateway,
      notify,
      version: deps.version,
    }),
  );

  app.route('/api', protectedApi);
  app.route('/v1', createOpenAiRoutes({ store: deps.store, gateway }));

  return { app, scheduler, gateway, notify, taskJobs };
}

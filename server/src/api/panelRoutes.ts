import crypto from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { NotifyChannelType, NotifyEventType, StateResponse } from '@wb/shared';
import type { GatewayRouter } from '../gateway/router.js';
import type { TaskJobManager } from '../jobs/taskJobs.js';
import type { NotifyDispatcher } from '../notify/dispatcher.js';
import type { SchedulerEngine } from '../scheduler/engine.js';
import type { AccountInternal, StoreRepository } from '../store/repositories.js';
import {
  type DeviceLoginSession,
  parseJwtMeta,
  TASK_ACTIONS,
  type WorkBuddyClient,
} from '../upstream/index.js';
import { addDaysStr, bjToday } from '../utils/time.js';

function credsOf(acc: AccountInternal) {
  return {
    uid: acc.uid,
    nickname: acc.nickname,
    realm: acc.realm,
    accessToken: acc.accessToken,
    refreshToken: acc.refreshToken,
    deviceToken: acc.deviceToken,
  };
}

export function createPanelRoutes(deps: {
  store: StoreRepository;
  client: WorkBuddyClient;
  scheduler: SchedulerEngine;
  taskJobs: TaskJobManager;
  gateway: GatewayRouter;
  notify: NotifyDispatcher;
  version: string;
}): Hono {
  const app = new Hono();
  const qrSessions = new Map<string, DeviceLoginSession>();
  let bulkTasksBusy = false;

  // Clean up expired QR sessions periodically
  const cleanupExpiredQr = () => {
    const cutoff = Date.now() - 10 * 60_000;
    for (const [id, sess] of qrSessions.entries()) {
      if (sess.createdAt < cutoff) qrSessions.delete(id);
    }
  };

  // ==================== State & Settings ====================

  app.get('/state', (c) => {
    const accounts = deps.store.listAccountViews();
    const settings = deps.store.getSettings();
    const remain = accounts.reduce((s, a) => s + (a.usage.remain || 0), 0);
    const total = accounts.reduce((s, a) => s + (a.usage.total || 0), 0);
    const claimedToday = accounts.filter((a) => a.today.checkin === 'claimed').length;
    const expiredCount = accounts.filter((a) => a.status === 'expired').length;
    const res: StateResponse = {
      version: deps.version,
      accounts,
      settings,
      summary: {
        remain: Math.round(remain * 100) / 100,
        total: Math.round(total * 100) / 100,
        count: accounts.length,
        claimedToday,
        expiredCount,
      },
    };
    return c.json(res);
  });

  app.patch('/settings', async (c) => {
    const body = await c.req.json().catch(() => null);
    const schema = z.object({
      autoRun: z.boolean().optional(),
      tryRefresh: z.boolean().optional(),
      checkinIntervalMinutes: z.number().int().min(5).max(120).optional(),
      checkinHourBj: z.number().int().min(0).max(23).optional(),
      expiryWarnDays: z.number().int().min(1).max(28).optional(),
      dailySummaryHourBj: z.number().int().min(0).max(23).optional(),
      gatewayStrategy: z.enum(['balance_first', 'round_robin', 'least_recently_used']).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '配置参数无效' }, 400);
    }
    const settings = deps.store.updateSettings(parsed.data);
    deps.store.addExecutionLog({
      category: 'system',
      action: 'update_settings',
      status: 'ok',
      summary: '系统设置已更新',
      detail: parsed.data,
    });
    return c.json({ settings });
  });

  app.post('/run', async (c) => {
    const res = await deps.scheduler.runAllAccounts('manual');
    return c.json(res);
  });

  // ==================== Accounts Onboarding & Actions ====================

  app.post('/accounts/qr/start', async (c) => {
    cleanupExpiredQr();
    const body = (await c.req.json().catch(() => ({}))) as { realm?: string };
    const realm = body?.realm === 'global' ? 'global' : 'cn';
    try {
      const started = await deps.client.auth.startDeviceLogin(realm);
      const id = crypto.randomUUID();
      qrSessions.set(id, {
        id,
        realm,
        state: started.state,
        authUrl: started.authUrl,
        qrPng: started.qrPng,
        createdAt: Date.now(),
        status: 'pending',
      });
      return c.json({ id, authUrl: started.authUrl, realm });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  app.get('/accounts/qr/:id/image', (c) => {
    const sess = qrSessions.get(c.req.param('id'));
    if (!sess) return c.json({ error: '二维码会话不存在或已过期' }, 404);
    return new Response(new Uint8Array(sess.qrPng), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
      },
    });
  });

  app.get('/accounts/qr/:id', async (c) => {
    const sess = qrSessions.get(c.req.param('id'));
    if (!sess) return c.json({ status: 'expired', error: '二维码会话不存在或已过期' });
    if (sess.status === 'confirmed' && sess.result) {
      const acc = deps.store.listAccountViews().find((a) => a.uid === sess.result!.uid);
      return c.json({ status: 'confirmed', account: acc });
    }
    if (sess.status === 'expired' || sess.status === 'failed') {
      return c.json({ status: sess.status, error: sess.error });
    }
    if (sess.processing) {
      return c.json({ status: 'scanned' });
    }

    sess.processing = true;
    try {
      const poll = await deps.client.auth.pollDeviceLogin(sess.realm, sess.state);
      const traceMsg = `${poll.status}:${poll.upstreamMsg || poll.error || ''}`;
      if (sess.lastPollMsg !== traceMsg) {
        sess.lastPollMsg = traceMsg;
        console.log(`[QR Login] state=${sess.state.slice(0, 8)}... ${traceMsg}`);
      }

      if (poll.status === 'confirmed' && poll.result) {
        sess.status = 'confirmed';
        sess.result = poll.result;
        const acc = deps.store.upsertAccount({
          uid: poll.result.uid,
          nickname: poll.result.nickname,
          avatar: poll.result.avatar,
          source: 'qr',
          realm: poll.result.realm,
          accessToken: poll.result.accessToken,
          refreshToken: poll.result.refreshToken,
          expiresAt: poll.result.expiresAt,
          refreshExpiresAt: poll.result.refreshExpiresAt,
        });
        deps.store.addExecutionLog({
          uid: acc.uid,
          nickname: acc.nickname,
          category: 'auth',
          action: 'qr_login',
          status: 'ok',
          summary: `扫码添加账号成功（${acc.realm}）`,
        });
        await deps.scheduler.runAccountSync(acc.uid, 'onboarding').catch(() => null);
        const view = deps.store.listAccountViews().find((a) => a.uid === acc.uid);
        return c.json({ status: 'confirmed', account: view });
      }

      if (poll.status === 'expired' || poll.status === 'failed') {
        sess.status = poll.status;
        sess.error = poll.error;
      } else {
        sess.status = poll.status;
      }
      return c.json({ status: poll.status, error: poll.error });
    } catch (err) {
      // Network/transient errors should NOT kill the QR session permanently
      return c.json({ status: 'pending', error: err instanceof Error ? err.message : String(err) });
    } finally {
      sess.processing = false;
    }
  });

  app.post('/accounts/token', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: string; realm?: string } | null;
    const rawToken = String(body?.token || '').trim().replace(/^Bearer\s+/i, '');
    if (!rawToken) return c.json({ error: '请先粘贴 token' }, 400);

    let meta;
    try {
      meta = parseJwtMeta(rawToken);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Token 无效' }, 400);
    }

    const realm = body?.realm === 'global' ? 'global' : 'cn';
    let nickname = meta.nickname || `账号 ${meta.uid.slice(-4)}`;
    let avatar = '';

    try {
      const profile = await deps.client.auth.fetchAccountProfile({
        uid: meta.uid,
        realm,
        accessToken: rawToken,
      });
      nickname = profile.nickname || nickname;
      avatar = profile.avatar || '';
    } catch (err) {
      // Fallback: validate token against billing balance endpoint
      try {
        await deps.client.billing.fetchResourceBalance({
          uid: meta.uid,
          realm,
          accessToken: rawToken,
        });
      } catch (billErr) {
        const msg = billErr instanceof Error ? billErr.message : err instanceof Error ? err.message : 'Token 校验失败';
        return c.json({ error: `Token 校验失败：${msg}` }, 400);
      }
    }

    const acc = deps.store.upsertAccount({
      uid: meta.uid,
      nickname,
      avatar,
      source: 'token',
      realm,
      accessToken: rawToken,
      expiresAt: meta.expiresAt,
    });

    deps.store.addExecutionLog({
      uid: acc.uid,
      nickname: acc.nickname,
      category: 'auth',
      action: 'token_import',
      status: 'ok',
      summary: `通过 Token 添加/更新账号（${acc.realm}）`,
    });

    await deps.scheduler.runAccountSync(acc.uid, 'onboarding').catch(() => null);
    const view = deps.store.listAccountViews().find((a) => a.uid === acc.uid);
    return c.json({ account: view });
  });

  app.delete('/accounts/:uid', (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    deps.store.deleteAccount(uid);
    deps.store.addExecutionLog({
      uid,
      nickname: acc.nickname,
      category: 'auth',
      action: 'remove_account',
      status: 'ok',
      summary: `移除账号「${acc.nickname}」`,
    });
    return c.json({ ok: true });
  });

  app.post('/accounts/:uid/run', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    const res = await deps.scheduler.runAccountSync(uid, 'manual');
    if (res.error) return c.json({ error: res.error, ...res }, 502);
    return c.json(res);
  });

  app.patch('/accounts/:uid/gateway', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    const body = (await c.req.json().catch(() => null)) as { enabledForGateway?: boolean } | null;
    if (typeof body?.enabledForGateway !== 'boolean') {
      return c.json({ error: '缺少 enabledForGateway 参数' }, 400);
    }
    deps.store.updateAccountFields(uid, { enabledForGateway: body.enabledForGateway });
    return c.json({ ok: true });
  });

  app.post('/accounts/:uid/cooldown/clear', (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    deps.store.updateAccountFields(uid, {
      status: acc.status === 'expired' ? 'expired' : 'ok',
      cooldownUntil: null,
      cooldownReason: null,
    });
    return c.json({ ok: true });
  });

  // ==================== Growth Tasks ====================

  app.get('/tasks/actions', (c) => {
    return c.json({ actions: TASK_ACTIONS });
  });

  app.post('/tasks', async (c) => {
    if (bulkTasksBusy) return c.json({ skipped: true, accounts: [] });
    bulkTasksBusy = true;
    try {
      const list = deps.store.listAccountsInternal().filter((a) => a.status !== 'expired');
      const accounts: { uid: string; error?: string }[] = [];
      for (const acc of list) {
        try {
          const summary = await deps.client.tasks.listTasks(credsOf(acc));
          deps.store.updateAccountFields(acc.uid, { tasks: summary });
          accounts.push({ uid: acc.uid });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          accounts.push({ uid: acc.uid, error: msg });
        }
      }
      return c.json({ skipped: false, accounts });
    } finally {
      bulkTasksBusy = false;
    }
  });

  app.post('/accounts/:uid/tasks', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    try {
      const tasks = await deps.client.tasks.listTasks(credsOf(acc));
      deps.store.updateAccountFields(uid, { tasks });
      return c.json({ tasks });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  app.post('/accounts/:uid/tasks/auto', async (c) => {
    const uid = c.req.param('uid');
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    const res = deps.taskJobs.startJob(uid, body?.code || undefined);
    return c.json(res);
  });

  app.get('/accounts/:uid/tasks/job', (c) => {
    const job = deps.taskJobs.getActiveJob(c.req.param('uid'));
    return c.json({ job });
  });

  app.get('/accounts/:uid/tasks/job/:jobId', (c) => {
    const job = deps.taskJobs.getJob(c.req.param('jobId'));
    if (!job || job.uid !== c.req.param('uid')) {
      return c.json({ error: '任务作业不存在' }, 404);
    }
    return c.json({ job });
  });

  // ==================== Streak & Heatmap ====================

  app.get('/streak', async (c) => {
    const list = deps.store.listAccountsInternal().filter((a) => a.status !== 'expired');
    const results: { uid: string; error?: string }[] = [];
    for (const acc of list) {
      try {
        const { streak, heatmap } = await deps.client.streak.fetchStreakAndHeatmap(credsOf(acc));
        deps.store.updateAccountFields(acc.uid, { streak, heatmap });
        results.push({ uid: acc.uid });
      } catch (err) {
        results.push({ uid: acc.uid, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return c.json({ results });
  });

  app.get('/accounts/:uid/streak', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    try {
      const { streak, heatmap } = await deps.client.streak.fetchStreakAndHeatmap(credsOf(acc));
      deps.store.updateAccountFields(uid, { streak, heatmap });
      return c.json({ streak, heatmap });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  app.post('/accounts/:uid/activity', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    try {
      const { streak, heatmap } = await deps.client.streak.activateToday(credsOf(acc));
      deps.store.updateAccountFields(uid, { streak, heatmap });
      deps.store.addExecutionLog({
        uid,
        nickname: acc.nickname,
        category: 'activity',
        action: 'manual:activate_today',
        status: heatmap.todayActive ? 'ok' : 'warn',
        summary: heatmap.todayActive ? '手动点亮今天活跃成功' : '活跃事件已上报，等待服务端记录',
      });
      const view = deps.store.listAccountViews().find((a) => a.uid === uid);
      return c.json({ activity: { todayActive: heatmap.todayActive }, account: view });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  app.post('/accounts/:uid/streak/butler', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    try {
      const res = await deps.client.streak.runButler(credsOf(acc));
      deps.store.updateAccountFields(uid, { streak: res.streak, heatmap: res.heatmap });
      deps.store.addExecutionLog({
        uid,
        nickname: acc.nickname,
        category: 'streak',
        action: 'manual:butler',
        status: res.errors.length ? 'warn' : 'ok',
        summary: `连登管家：补签 ${res.makeup.length} 天，兑换 ${res.redeemed.length} 档，抽奖 ${res.lottery.length} 次`,
        detail: res,
      });
      const view = deps.store.listAccountViews().find((a) => a.uid === uid);
      return c.json({
        streak: {
          makeup: res.makeup,
          redeemed: res.redeemed,
          lottery: res.lottery,
          errors: res.errors,
        },
        account: view,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  // ==================== Usage Stats ====================

  app.get('/usage', (c) => {
    return c.json(deps.store.getUsageReport(30));
  });

  app.post('/usage/refresh', async (c) => {
    const list = deps.store.listAccountsInternal().filter((a) => a.status !== 'expired');
    const results: { uid: string; nickname: string; error?: string }[] = [];
    const today = bjToday();
    const fromDay = addDaysStr(today, -29);
    for (const acc of list) {
      try {
        const days = await deps.client.billing.fetchRequestUsage30d(credsOf(acc), 30);
        deps.store.saveDailyUsage(acc.uid, days, fromDay, today);
        results.push({ uid: acc.uid, nickname: acc.nickname });
      } catch (err) {
        results.push({
          uid: acc.uid,
          nickname: acc.nickname,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const failed = results.filter((r) => r.error);
    if (results.length > 0 && failed.length === results.length) {
      return c.json({ error: failed[0].error, results }, 502);
    }
    return c.json({ results, failedCount: failed.length, report: deps.store.getUsageReport(30) });
  });

  app.post('/accounts/:uid/usage', async (c) => {
    const uid = c.req.param('uid');
    const acc = deps.store.getAccountInternal(uid);
    if (!acc) return c.json({ error: '账号不存在' }, 404);
    try {
      const today = bjToday();
      const fromDay = addDaysStr(today, -29);
      const days = await deps.client.billing.fetchRequestUsage30d(credsOf(acc), 30);
      deps.store.saveDailyUsage(uid, days, fromDay, today);
      return c.json({ ok: true, report: deps.store.getUsageReport(30) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  // ==================== Execution Logs & Scheduler ====================

  app.get('/logs', (c) => {
    const uid = c.req.query('uid') || undefined;
    const category = c.req.query('category') || undefined;
    const status = c.req.query('status') || undefined;
    const limit = Number(c.req.query('limit') || 100);
    return c.json({ logs: deps.store.listExecutionLogs({ uid, category, status, limit }) });
  });

  app.get('/scheduler/overview', (c) => {
    return c.json({ items: deps.scheduler.getOverview() });
  });

  app.post('/scheduler/daily-summary', async (c) => {
    await deps.scheduler.sendDailySummary(true);
    return c.json({ ok: true });
  });

  // ==================== Gateway Management ====================

  app.get('/gateway/overview', async (c) => {
    return c.json(await deps.gateway.getOverview());
  });

  app.get('/gateway/keys', (c) => {
    return c.json({ keys: deps.store.listGatewayKeys() });
  });

  app.post('/gateway/keys', async (c) => {
    const body = await c.req.json().catch(() => null);
    const schema = z.object({
      name: z.string().min(1, '请输入 Key 名称').max(64),
      rateLimitRpm: z.number().int().min(1).max(10000).optional(),
      allowedModels: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '参数无效' }, 400);
    }
    const created = deps.store.createGatewayKey(parsed.data);
    return c.json(created, 201);
  });

  app.patch('/gateway/keys/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const schema = z.object({
      name: z.string().min(1).max(64).optional(),
      enabled: z.boolean().optional(),
      rateLimitRpm: z.number().int().min(1).max(10000).optional(),
      allowedModels: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) return c.json({ error: '参数无效' }, 400);
    const ok = deps.store.updateGatewayKey(id, parsed.data);
    if (!ok) return c.json({ error: 'API Key 不存在' }, 404);
    return c.json({ ok: true });
  });

  app.delete('/gateway/keys/:id', (c) => {
    const ok = deps.store.deleteGatewayKey(c.req.param('id'));
    if (!ok) return c.json({ error: 'API Key 不存在' }, 404);
    return c.json({ ok: true });
  });

  app.get('/gateway/logs', (c) => {
    const limit = Number(c.req.query('limit') || 100);
    return c.json({ logs: deps.store.listGatewayLogs(limit) });
  });

  app.post('/gateway/test', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.messages)) {
      return c.json({ error: '请求体需包含 messages 数组' }, 400);
    }
    return deps.gateway.handleChatCompletion({
      body,
      apiKeyId: null,
      apiKeyName: 'panel-playground',
      signal: c.req.raw.signal,
    });
  });

  // ==================== Notify Channels ====================

  app.get('/notify/channels', (c) => {
    const channels = deps.store
      .listNotifyChannelsInternal()
      .map((ch) => deps.store.toNotifyChannelView(ch));
    return c.json({ channels });
  });

  const channelSchema = z.object({
    type: z.enum(['wecom', 'dingtalk', 'feishu', 'telegram', 'webhook']),
    name: z.string().min(1, '请输入渠道名称').max(64),
    enabled: z.boolean().optional(),
    config: z.object({
      webhookUrl: z.string().optional(),
      secret: z.string().optional(),
      botToken: z.string().optional(),
      chatId: z.string().optional(),
      headers: z.record(z.string()).optional(),
    }),
    events: z.array(z.enum(['expiry_warn', 'auth_expired', 'streak_broken', 'checkin_failed', 'daily_summary'])),
  });

  app.post('/notify/channels', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = channelSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '通知渠道参数无效' }, 400);
    }
    const ch = deps.store.createNotifyChannel({
      type: parsed.data.type as NotifyChannelType,
      name: parsed.data.name,
      enabled: parsed.data.enabled,
      config: parsed.data.config,
      events: parsed.data.events as NotifyEventType[],
    });
    return c.json({ channel: ch }, 201);
  });

  app.patch('/notify/channels/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = channelSchema.partial().safeParse(body);
    if (!parsed.success) return c.json({ error: '参数无效' }, 400);
    const ch = deps.store.updateNotifyChannel(id, {
      name: parsed.data.name,
      enabled: parsed.data.enabled,
      config: parsed.data.config,
      events: parsed.data.events as NotifyEventType[] | undefined,
    });
    if (!ch) return c.json({ error: '通知渠道不存在' }, 404);
    return c.json({ channel: ch });
  });

  app.delete('/notify/channels/:id', (c) => {
    const ok = deps.store.deleteNotifyChannel(c.req.param('id'));
    if (!ok) return c.json({ error: '通知渠道不存在' }, 404);
    return c.json({ ok: true });
  });

  app.post('/notify/channels/:id/test', async (c) => {
    try {
      const res = await deps.notify.sendTest(c.req.param('id'));
      return c.json(res, res.ok ? 200 : 502);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  return app;
}

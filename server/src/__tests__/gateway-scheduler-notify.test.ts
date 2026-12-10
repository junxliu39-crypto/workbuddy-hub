import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TaskJobManager } from '../jobs/taskJobs.js';
import { buildDingTalkUrl, NotifyDispatcher } from '../notify/dispatcher.js';
import { computeNextAlarms } from '../scheduler/engine.js';
import { openDatabase } from '../store/db.js';
import { StoreRepository } from '../store/repositories.js';
import { WorkBuddyClient } from '../upstream/index.js';
import { CryptoBox } from '../utils/crypto.js';
import { addDaysStr, bjToday } from '../utils/time.js';

const tempDirs: string[] = [];

function setupStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-app-test-'));
  tempDirs.push(dir);
  const crypto = new CryptoBox(dir);
  const db = openDatabase(dir);
  const store = new StoreRepository(db, crypto);
  return { dir, crypto, db, store };
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Gateway failover, Notify signing/dedup, Scheduler alarms & HTTP API', () => {
  it('computes deterministic Beijing alarms for pending checkin and traveling buddy', () => {
    const now = Date.UTC(2026, 11, 8, 2, 0, 0);
    const alarms = computeNextAlarms({
      checkinStatus: 'pending',
      buddyState: 'traveling',
      arriveAt: Math.floor(now / 1000) + 1800,
      todayActive: false,
      checkinHourBj: 6,
      uid: 'u100',
      now,
    });
    expect(alarms.checkinDueAt).toBe(now + 3600 * 1000);
    expect(alarms.taskDueAt).toBe(now + 1830 * 1000);
    expect(alarms.activityDueAt).toBe(now + 15 * 60 * 1000);
  });

  it('signs DingTalk webhook URL and deduplicates repeated alerts', async () => {
    const { db, store } = setupStore();
    try {
      const signed = buildDingTalkUrl('https://oapi.dingtalk.com/robot/send?access_token=abc', 'SECsecret', 1700000000000);
      expect(signed).toContain('timestamp=1700000000000');
      expect(signed).toContain('&sign=');

      const sentUrls: string[] = [];
      const mockFetch: typeof fetch = async (url) => {
        sentUrls.push(String(url));
        return new Response('{"errcode":0}', { status: 200 });
      };

      const dispatcher = new NotifyDispatcher(store, mockFetch);
      store.createNotifyChannel({
        type: 'webhook',
        name: 'Ops Hook',
        enabled: true,
        config: { webhookUrl: 'https://example.com/hook' },
        events: ['expiry_warn'],
      });

      await dispatcher.dispatchEvent('expiry_warn', 'Expiring', 'Body 1', 'exp:u1:2026-12-08');
      await dispatcher.dispatchEvent('expiry_warn', 'Expiring', 'Body 1', 'exp:u1:2026-12-08');
      expect(sentUrls).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('enforces panel auth, gateway API key auth, and fails over from 429 account to healthy account', async () => {
    const { db, crypto, store } = setupStore();
    try {
      let callCount = 0;
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization || '';
        if (url.endsWith('/v2/chat/completions')) {
          callCount++;
          if (authHeader.includes('tok-acc1')) {
            return new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
              status: 429,
              headers: { 'Retry-After': '30' },
            });
          }
          return new Response(
            JSON.stringify({
              id: 'chatcmpl-1',
              object: 'chat.completion',
              choices: [{ index: 0, message: { role: 'assistant', content: 'ok from acc2' } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 });
      };

      const client = new WorkBuddyClient(
        { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
        mockFetch,
      );
      const { app } = createApp({ store, crypto, client, version: '2.0', fetchImpl: mockFetch });

      // 1. Unauthenticated /api/state must return 401
      const unauth = await app.request('/api/state');
      expect(unauth.status).toBe(401);

      // 2. Setup admin password and capture session cookie
      const setupResp = await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'admin-pass-123' }),
      });
      expect(setupResp.status).toBe(200);
      const setCookie = setupResp.headers.get('set-cookie')!;
      const cookieHeader = setCookie.split(';')[0];

      // 3. Authenticated /api/state succeeds
      const stResp = await app.request('/api/state', { headers: { Cookie: cookieHeader } });
      expect(stResp.status).toBe(200);

      // 4. Create gateway API key
      const keyResp = await app.request('/api/gateway/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
        body: JSON.stringify({ name: 'test-client', rateLimitRpm: 100 }),
      });
      expect(keyResp.status).toBe(201);
      const { plaintextKey } = (await keyResp.json()) as { plaintextKey: string };

      // 5. Seed two accounts: acc1 (higher balance, triggers 429) and acc2 (healthy fallback)
      store.upsertAccount({
        uid: 'acc1',
        nickname: 'Acc1',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-acc1',
        expiresAt: Date.now() + 86400_000 * 10,
      });
      store.updateAccountFields('acc1', {
        usage: { remain: 500, total: 1000, activeCount: 1, nextExpiry: null, items: [] },
      });

      store.upsertAccount({
        uid: 'acc2',
        nickname: 'Acc2',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-acc2',
        expiresAt: Date.now() + 86400_000 * 10,
      });
      store.updateAccountFields('acc2', {
        usage: { remain: 200, total: 1000, activeCount: 1, nextExpiry: null, items: [] },
      });

      // 6. Unauthorized /v1/chat/completions fails
      const v1Unauth = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(v1Unauth.status).toBe(401);

      // 7. Authorized /v1/chat/completions picks acc1 -> gets 429 -> cools acc1 -> fails over to acc2
      const v1Ok = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${plaintextKey}`,
        },
        body: JSON.stringify({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(v1Ok.status).toBe(200);
      const body = (await v1Ok.json()) as { choices: { message: { content: string } }[] };
      expect(body.choices[0].message.content).toBe('ok from acc2');
      expect(callCount).toBe(2);

      // Verify acc1 was placed in cooldown
      const acc1 = store.getAccountInternal('acc1');
      expect(acc1?.cooldownUntil).toBeGreaterThan(Date.now());

      // Verify gateway logs recorded
      const logs = store.listGatewayLogs(10);
      expect(logs).toHaveLength(1);
      expect(logs[0].accountUid).toBe('acc2');
      expect(logs[0].promptTokens).toBe(10);
      expect(logs[0].completionTokens).toBe(5);
    } finally {
      db.close();
    }
  });

  it('TaskJobManager runs first_buddy even when claimable and polls async scoring for RichMeow_Chat', async () => {
    const { db, store } = setupStore();
    try {
      let buddyFirstCalled = false;
      let richReported = false;
      let richPollsAfterReport = 0;
      let richClaimed = false;

      const mockFetch: typeof fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname === '/v2/activity/growth/tasks') {
          if (richReported && !richClaimed) richPollsAfterReport++;
          const richDone = richClaimed;
          const richClaimable = richReported && richPollsAfterReport >= 2 && !richClaimed;
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                tasks: [
                  {
                    task_code: 'first_buddy',
                    title: '领取一只 Buddy',
                    accept_status: buddyFirstCalled ? 'claimed' : 'accepted',
                    progress: { current: 1, target: 1 },
                    reward_credit: 300,
                    reward_energy: 8,
                  },
                  {
                    task_code: 'RichMeow_Chat',
                    title: '桌面端对话1次',
                    accept_status: richDone ? 'claimed' : 'not_accepted',
                    progress: richClaimable || richDone ? { current: 1, target: 1 } : null,
                    reward_credit: 50,
                    reward_energy: 5,
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.pathname === '/v2/report') {
          richReported = true;
        }
        if (url.pathname === '/activity/growth/buddy/first') {
          buddyFirstCalled = true;
        }
        if (url.pathname === '/activity/growth/tasks/RichMeow_Chat/claim') {
          richClaimed = true;
          return new Response(JSON.stringify({ code: 0, data: { credit: 50, energy: 5 } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ code: 0, data: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const client = new WorkBuddyClient(
        { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
        mockFetch,
      );
      store.upsertAccount({
        uid: 'u-job',
        nickname: 'JobUser',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-job',
        expiresAt: Date.now() + 86400_000,
      });

      const mgr = new TaskJobManager(store, client, 10, 10);
      const started = mgr.startJob('u-job');
      expect(started.started).toBe(true);
      const job = await mgr.waitForJob(started.jobId!, 10_000);
      expect(job?.status).toBe('completed');
      expect(buddyFirstCalled).toBe(true);
      expect(richClaimed).toBe(true);
      expect(job?.results.every((r) => r.status === 'done')).toBe(true);
      expect(job?.results.reduce((s, r) => s + (r.credit || 0), 0)).toBe(350);
    } finally {
      db.close();
    }
  });

  it('tracks usage stats & reports for accounts with 0 consumption vs unsynced accounts', () => {
    const { db, store } = setupStore();
    try {
      const today = bjToday();
      const fromDay = addDaysStr(today, -29);

      store.upsertAccount({
        uid: 'u-used',
        nickname: 'UsedAcc',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-1',
        expiresAt: Date.now() + 86400_000,
      });
      store.upsertAccount({
        uid: 'u-zero',
        nickname: 'ZeroAcc',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-2',
        expiresAt: Date.now() + 86400_000,
      });
      store.upsertAccount({
        uid: 'u-unsynced',
        nickname: 'UnsyncedAcc',
        source: 'token',
        realm: 'cn',
        accessToken: 'tok-3',
        expiresAt: Date.now() + 86400_000,
      });

      // Account 1: has consumption record today
      store.saveDailyUsage(
        'u-used',
        {
          [today]: {
            credit: 12.5,
            count: 3,
            models: { hy4: { credit: 12.5, count: 3 } },
            clients: { WorkBuddy: { credit: 12.5, count: 3 } },
          },
        },
        fromDay,
        today,
      );

      // Account 2: synced with 0 consumption in past 30 days
      store.saveDailyUsage('u-zero', {}, fromDay, today);

      // Account 3: never synced usage

      const views = store.listAccountViews();
      const v1 = views.find((a) => a.uid === 'u-used');
      const v2 = views.find((a) => a.uid === 'u-zero');
      const v3 = views.find((a) => a.uid === 'u-unsynced');

      expect(v1?.usageStats).toEqual({ today: 12.5, total: 12.5, spanDays: 30 });
      expect(v2?.usageStats).toEqual({ today: 0, total: 0, spanDays: 30 });
      expect(v3?.usageStats).toBeNull();

      const report = store.getUsageReport(30);
      const r1 = report.accounts.find((a) => a.uid === 'u-used');
      const r2 = report.accounts.find((a) => a.uid === 'u-zero');
      const r3 = report.accounts.find((a) => a.uid === 'u-unsynced');

      expect(r1?.summary).toMatchObject({ today: 12.5, total: 12.5, count: 3, activeDays: 1 });
      expect(r2?.stats).not.toBeNull();
      expect(r2?.summary).toMatchObject({ today: 0, total: 0, count: 0, activeDays: 0 });
      expect(r3?.stats).toBeNull();
      expect(r3?.summary).toBeNull();
    } finally {
      db.close();
    }
  });
});

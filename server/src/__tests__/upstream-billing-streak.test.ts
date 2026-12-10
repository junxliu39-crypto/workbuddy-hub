import { describe, expect, it } from 'vitest';
import {
  classifyUpstreamError,
  computeBrokenDates,
  normalizeChatRequest,
  parseJwtMeta,
  WorkBuddyClient,
} from '../upstream/index.js';
import { bjToday } from '../utils/time.js';

function jsonResp(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Upstream client protocol & classification', () => {
  it('classifies upstream errors accurately', () => {
    expect(classifyUpstreamError(401, '{"msg":"expired"}').kind).toBe('auth_expired');
    expect(classifyUpstreamError(200, '{"code":12153,"msg":"Offline user session not found"}').kind).toBe(
      'auth_expired',
    );
    expect(classifyUpstreamError(402, '{"msg":"积分不足"}').kind).toBe('quota_exhausted');
    expect(
      classifyUpstreamError(429, '{"msg":"too many requests"}', new Headers({ 'retry-after': '45' })),
    ).toMatchObject({ kind: 'rate_limited', retryAfterMs: 45_000 });
    expect(classifyUpstreamError(400, '{"code":14017,"msg":"trial not activated"}').kind).toBe('account_fault');
    expect(classifyUpstreamError(400, '{"code":11102,"msg":"model unavailable"}').kind).toBe('model_blocked');
  });

  it('normalizes OpenAI chat requests cleanly', () => {
    const norm = normalizeChatRequest({
      model: 'claude-sonnet-4-5',
      stop: 'END',
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'internal thought' },
            { type: 'text', text: 'final answer' },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe' },
            { type: 'image_url', image_url: 'https://example.com/a.png' },
          ],
        },
      ],
    });
    expect(norm.stop).toEqual(['END']);
    const msgs = norm.messages as { content: unknown[] }[];
    expect(msgs[0].content).toEqual([{ type: 'text', text: 'final answer' }]);
    expect(msgs[1].content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'https://example.com/a.png' },
    });
  });

  it('parses JWT metadata and rejects malformed tokens', () => {
    const payload = Buffer.from(JSON.stringify({ uid: 'u_9988', exp: 1893456000, nickname: 'Tester' })).toString(
      'base64url',
    );
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    expect(parseJwtMeta(jwt)).toEqual({
      uid: 'u_9988',
      expiresAt: 1893456000 * 1000,
      nickname: 'Tester',
    });
    expect(() => parseJwtMeta('not-a-jwt')).toThrow();
  });

  it('computes heatmap brokenDates respecting launch_date, floor 2026-06-17, and makeup_dates', () => {
    const broken = computeBrokenDates({
      todayDate: '2026-12-08',
      launchDate: '2026-12-03',
      makeupDates: ['2026-12-05'],
      cells: [
        { date: '2026-12-01', score: 0 }, // before launchDate -> excluded
        { date: '2026-12-02', score: 0 }, // before launchDate -> excluded
        { date: '2026-12-03', score: 50 },
        { date: '2026-12-04', score: 0 }, // broken!
        { date: '2026-12-05', score: 0 }, // in makeupDates -> excluded
        { date: '2026-12-06', score: 0 }, // broken!
        { date: '2026-12-07', score: 20 },
        { date: '2026-12-08', score: 0 }, // today -> excluded
      ],
    });
    expect(broken).toEqual(['2026-12-04', '2026-12-06']);
  });

  it('fetches resource balance, 30-day usage, checkin pending fallback, and buddy cycle via mock upstream', async () => {
    const today = bjToday();
    let capturedUsageBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/billing/meter/get-user-resource-summary')) {
        return jsonResp({ code: 0, data: { CycleCapacityRemain: 420.5, CycleCapacitySize: 1000 } });
      }
      if (url.endsWith('/billing/meter/get-user-resource-paid-packages')) {
        return jsonResp({
          code: 0,
          data: [
            { PackageName: '已用完包', PackageCapacityRemain: 0, PackageCapacitySize: 100, ExpiredTime: '2026-12-09 00:00:00' },
            { PackageName: '月度包', PackageCapacityRemain: 300, PackageCapacitySize: 500, ExpiredTime: '2026-12-20 00:00:00' },
          ],
        });
      }
      if (url.endsWith('/billing/meter/get-user-resource-free-packages')) {
        return jsonResp({
          code: 0,
          data: [{ PackageName: '签到赠送', PackageCapacityRemain: 120.5, PackageCapacitySize: 500, ExpiredTime: '2026-12-15 12:00:00' }],
        });
      }
      if (url.endsWith('/billing/meter/get-user-request-usage')) {
        capturedUsageBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return jsonResp({
          code: 0,
          data: {
            total: 2,
            data: [
              { requestId: 'req-1', requestTime: `${today} 20:08:00`, credit: 0.09, model: 'hy4', client: 'WorkBuddy' },
              { requestId: 'req-1', requestTime: `${today} 20:08:00`, credit: 0.09, model: 'hy4', client: 'WorkBuddy' },
              { requestId: 'req-2', requestTime: `${today} 09:08:00`, credit: 0.03, model: 'hy4', client: 'WorkBuddy' },
            ],
          },
        });
      }
      if (url.endsWith('/v2/billing/meter/daily-checkin')) {
        return jsonResp({ code: 10002, msg: '今天已签到' });
      }
      if (url.endsWith('/v2/billing/meter/checkin-activity-status')) {
        return jsonResp({ code: 0, data: { today_checked_in: false, week_checkin_days: 3, checkin_dates: [] } });
      }
      if (url.endsWith('/activity/growth/buddy/travel/status')) {
        return jsonResp({ code: 0, data: { state: 'arrived', record_id: 99, daily_limit_reached: false } });
      }
      if (url.endsWith('/activity/growth/buddy/travel/claim')) {
        return jsonResp({ code: 0, data: { reward_credit: 25 } });
      }
      if (url.endsWith('/activity/growth/buddy/travel/depart')) {
        return jsonResp({ code: 0, data: {} });
      }
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );
    const creds = { uid: 'u1', realm: 'cn' as const, accessToken: 'tok' };

    const bal = await client.billing.fetchResourceBalance(creds);
    expect(bal.remain).toBe(420.5);
    expect(bal.activeCount).toBe(2);
    expect(bal.nextExpiry).toBe('2026-12-15 12:00:00'); // ignores 0-remain package

    const chk = await client.checkin.dailyCheckin(creds, today);
    expect(chk.status).toBe('pending');

    const days = await client.billing.fetchRequestUsage30d(creds, 30);
    expect(capturedUsageBody.pageNum).toBe(1);
    expect(capturedUsageBody.pageSize).toBe(100);
    expect(typeof capturedUsageBody.startTime).toBe('string');
    expect(typeof capturedUsageBody.endTime).toBe('string');
    expect(days[today]).toBeDefined();
    expect(days[today].credit).toBe(0.12);
    expect(days[today].count).toBe(2);
    expect(days[today].models.hy4).toEqual({ credit: 0.12, count: 2 });
  });

  it('handles official OAuth device login codes 11217, 12151, confirmed, and 12005', async () => {
    let tokenStep = 0;
    let accountStep = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/v2/plugin/auth/state')) {
        return jsonResp({
          code: 0,
          data: {
            state: 'st-xyz',
            authUrl: 'https://www.workbuddy.cn/login?platform=workbuddy&state=st-xyz',
          },
        });
      }
      if (url.includes('/v2/plugin/auth/token')) {
        tokenStep++;
        if (tokenStep === 1) {
          return jsonResp({ code: 11217, msg: 'login ing...' });
        }
        if (tokenStep === 2 || tokenStep === 3) {
          return jsonResp({
            code: 0,
            data: { accessToken: 'tok-live', refreshToken: 'ref-live', expiresIn: 3600 },
          });
        }
        return jsonResp({ code: 12005, msg: 'License seat limit reached' });
      }
      if (url.includes('/v2/plugin/login/account')) {
        accountStep++;
        if (accountStep === 1) {
          return jsonResp({ code: 12151, msg: 'account syncing' });
        }
        return jsonResp({
          code: 0,
          data: { uid: 'wb-u-888', nickname: 'Alice', avatar: 'https://img.test/a.png' },
        });
      }
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );

    const started = await client.auth.startDeviceLogin('cn');
    expect(started.state).toBe('st-xyz');
    expect(started.authUrl).toContain('version=5.11.3');
    expect(started.authUrl).toContain('loginSessionId=');
    expect(started.qrPng.length).toBeGreaterThan(100);

    // 1st poll: 11217 -> pending
    const p1 = await client.auth.pollDeviceLogin('cn', 'st-xyz');
    expect(p1.status).toBe('pending');

    // 2nd poll: token ready, account returns 12151 -> scanned (retryable)
    const p2 = await client.auth.pollDeviceLogin('cn', 'st-xyz');
    expect(p2.status).toBe('scanned');

    // 3rd poll: token ready, account returns uid/nickname -> confirmed
    const p3 = await client.auth.pollDeviceLogin('cn', 'st-xyz');
    expect(p3.status).toBe('confirmed');
    expect(p3.result?.uid).toBe('wb-u-888');
    expect(p3.result?.nickname).toBe('Alice');

    // 4th poll: 12005 -> failed
    const p4 = await client.auth.pollDeviceLogin('cn', 'st-xyz');
    expect(p4.status).toBe('failed');
  });

  it('parses live Packages[] summary totals, Accounts[] with PackageCodes, and redemption_status.tiers', async () => {
    let paidBody: Record<string, unknown> = {};
    let freeBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/billing/meter/get-user-resource-summary')) {
        return jsonResp({
          code: 0,
          data: {
            Packages: [
              { PackageCode: 'PKG_A', CycleTotalCapacity: '100', CycleRemainCapacity: '100' },
              { PackageCode: 'PKG_B', CycleTotalCapacity: '500', CycleRemainCapacity: '500' },
              { PackageCode: 'PKG_C', CycleTotalCapacity: '1500', CycleRemainCapacity: '1500' },
            ],
            TotalCredits: '2100',
          },
        });
      }
      if (url.endsWith('/billing/meter/get-user-resource-paid-packages')) {
        paidBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return jsonResp({ code: 0, data: { Accounts: [], TotalCount: 0 } });
      }
      if (url.endsWith('/billing/meter/get-user-resource-free-packages')) {
        freeBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return jsonResp({
          code: 0,
          data: {
            Accounts: [
              {
                PackageCode: 'PKG_C',
                PackageName: '拉新权益包',
                CapacityRemain: 0,
                CycleCapacityRemain: 1500,
                CycleCapacitySize: 1500,
                ExpiredTime: '',
                CycleEndTime: '2027-01-09 07:17:25',
                DeductionEndTime: 0,
              },
              {
                PackageCode: 'PKG_A',
                PackageName: '签到包',
                CapacityRemain: 0,
                CycleCapacityRemain: 100,
                CycleCapacitySize: 100,
                ExpiredTime: '',
                CycleEndTime: '2026-12-16 07:17:25',
                DeductionEndTime: Date.UTC(2026, 11, 16, 0, 0, 0),
              },
            ],
            TotalCount: 2,
          },
        });
      }
      if (url.endsWith('/activity/growth/streak')) {
        return jsonResp({
          code: 0,
          data: {
            streak: { days: 3, month_total_days: 3, next_tier: '7d', next_tier_remaining: 4, makeup_dates: [] },
            makeup_cards: { balance: 1, max: 4 },
            redemption_status: {
              tier_7d_status: 'locked',
              tier_14d_status: 'locked',
              tiers: [
                { tier: '7d', days: 7, credit: 0, energy: 2, cards: 1, chances: 1 },
                { tier: '14d', days: 14, credit: 50, energy: 3, cards: 1, chances: 1 },
              ],
            },
            launch_date: '2026-06-17',
          },
        });
      }
      if (url.endsWith('/activity/growth/heatmap')) {
        return jsonResp({
          code: 0,
          data: {
            today: { date: '2026-12-09', score: 10 },
            cells: [
              { date: '2025-12-10', score: 0 },
              { date: '2026-12-08', score: 0 },
              { date: '2026-12-09', score: 10 },
            ],
          },
        });
      }
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );
    const creds = { uid: 'u1', realm: 'cn' as const, accessToken: 'tok' };

    const bal = await client.billing.fetchResourceBalance(creds);
    expect(bal.remain).toBe(2100);
    expect(bal.total).toBe(2100);
    expect(bal.activeCount).toBe(2);
    expect(bal.nextExpiry).toBe('2026-12-16 08:00:00');
    expect(paidBody.PackageCodes).toEqual(['PKG_A', 'PKG_B', 'PKG_C']);
    expect(freeBody.PackageCodes).toEqual(['PKG_A', 'PKG_B', 'PKG_C']);

    const sh = await client.streak.fetchStreakAndHeatmap(creds);
    expect(sh.streak.tiers).toHaveLength(2);
    expect(sh.streak.nextTier).toBe('7d');
    expect(sh.streak.daysToNextTier).toBe(4);
    expect(sh.heatmap.monthCells.map((c) => c.date)).toEqual(['2026-12-08', '2026-12-09']);
    expect(sh.heatmap.brokenDates).toEqual(['2026-12-08']);
  });

  it('reports desktop telemetry array with userId, X-User-Id, and realm-aware qimei36', async () => {
    const captured: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const h = (init?.headers as Record<string, string>) || {};
      captured.push({
        url: String(input),
        headers: h,
        body: JSON.parse(String(init?.body || 'null')),
      });
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );

    await client.report.reportChatActivity({ uid: 'u-cn', nickname: 'Alice', realm: 'cn', accessToken: 't1' });
    await client.report.reportChatActivity({ uid: 'u-gl', nickname: 'Bob', realm: 'global', accessToken: 't2' });

    expect(captured).toHaveLength(2);
    expect(captured[0].url).toBe('https://mock.cn/v2/report');
    expect(captured[0].headers['X-User-Id']).toBe('u-cn');
    const cnArr = captured[0].body as Record<string, unknown>[];
    expect(Array.isArray(cnArr)).toBe(true);
    expect(cnArr[0].eventCode).toBe('chat_request_send');
    expect(cnArr[0].userId).toBe('u-cn');
    expect(typeof cnArr[0].qimei36).toBe('string');

    const glArr = captured[1].body as Record<string, unknown>[];
    expect(glArr[0].userId).toBe('u-gl');
    expect(glArr[0].qimei36).toBeUndefined();
  });

  it('sends authentic 6-event DesktopChatSequence for RichMeow_Chat and agreement+first for first_buddy', async () => {
    const calls: { path: string; body: unknown }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );
    const creds = { uid: 'u1', nickname: 'Alice', realm: 'cn' as const, accessToken: 'tok' };

    await client.tasks.runActionForTask(creds, {
      code: 'RichMeow_Chat',
      title: '桌面端对话1次',
      desc: '',
      state: 'accepted',
      current: 0,
      target: 1,
      credit: 50,
      energy: 5,
      endAt: null,
    });

    const richCall = calls.find((c) => c.path === '/v2/report');
    expect(richCall).toBeDefined();
    const events = richCall!.body as Record<string, unknown>[];
    expect(events.map((e) => e.eventCode)).toEqual([
      'agent_task_created',
      'chat_message_send',
      'chat_request_send',
      'chat_message_response',
      'chat_message_status',
      'chat_request_response',
    ]);
    expect(events[3].isSuccessful).toBe(true);

    calls.length = 0;
    await client.tasks.runActionForTask(creds, {
      code: 'first_buddy',
      title: '领取一只 Buddy',
      desc: '',
      state: 'claimable',
      current: 1,
      target: 1,
      credit: 300,
      energy: 8,
      endAt: null,
    });

    expect(calls.map((c) => c.path)).toEqual([
      '/v2/report',
      '/activity/growth/buddy/agreement',
      '/activity/growth/buddy/first',
    ]);
  });

  it('fetches real CLI models from /v3/config (excluding auto/disabled) and defaults agent to cli', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/config') {
        return jsonResp({
          code: 0,
          data: {
            agents: [{ name: 'cli', models: ['auto', 'deepseek-v4.1-flash', 'hy4std', 'bad-disabled'] }],
            models: [
              { id: 'auto', name: 'Auto' },
              { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash' },
              { id: 'hy4std', name: 'Hy4' },
              { id: 'bad-disabled', name: 'Disabled', disabled: true },
            ],
          },
        });
      }
      return jsonResp({ code: 0, data: {} });
    };

    const client = new WorkBuddyClient(
      { cn: 'https://mock.cn', authCn: 'https://mock.auth', global: 'https://mock.ai' },
      mockFetch,
    );
    const models = await client.chat.fetchModels({ uid: 'u1', realm: 'cn', accessToken: 'tok' });
    expect(models).toEqual(['deepseek-v4.1-flash', 'hy4std']);

    const norm = normalizeChatRequest({
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(norm.agent).toBe('cli');
  });
});

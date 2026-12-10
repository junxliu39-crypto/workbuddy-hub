import type { ScheduleOverviewItem, TodayState } from '@wb/shared';
import type { NotifyDispatcher } from '../notify/dispatcher.js';
import type { AccountInternal, StoreRepository } from '../store/repositories.js';
import { UpstreamError, type WorkBuddyClient } from '../upstream/index.js';
import { addDaysStr, bjClock, bjTimeTodayOrTomorrow, bjToday } from '../utils/time.js';

export interface AccountSyncResult {
  uid: string;
  nickname: string;
  events: {
    checkin?: { credit: number; status: string };
    claim?: { credit: number };
    gift?: { credit: number };
  };
  error?: string;
}

export function computeNextAlarms(params: {
  checkinStatus: TodayState['checkin'];
  buddyState?: string;
  arriveAt?: number;
  dailyLimitReached?: boolean;
  todayActive?: boolean;
  checkinHourBj: number;
  uid: string;
  now?: number;
}): { taskDueAt: number | null; checkinDueAt: number | null; activityDueAt: number | null } {
  const now = params.now ?? Date.now();
  // Deterministic per-account jitter 0..15 min so accounts don't burst together
  let hash = 0;
  for (let i = 0; i < params.uid.length; i++) hash = (hash * 31 + params.uid.charCodeAt(i)) | 0;
  const jitterMin = Math.abs(hash) % 16;

  let checkinDueAt: number | null = null;
  if (params.checkinStatus === 'pending') {
    checkinDueAt = now + 3600 * 1000;
  } else if (params.checkinStatus !== 'claimed') {
    checkinDueAt = now + 5 * 60 * 1000;
  } else {
    checkinDueAt = bjTimeTodayOrTomorrow(params.checkinHourBj, jitterMin, 0, now);
  }

  let taskDueAt: number | null = null;
  if (params.buddyState === 'traveling' && params.arriveAt) {
    const arriveMs = params.arriveAt * 1000 + 30_000;
    taskDueAt = arriveMs > now ? arriveMs : now + 60_000;
  } else if (params.dailyLimitReached) {
    taskDueAt = bjTimeTodayOrTomorrow(params.checkinHourBj, jitterMin, 0, now);
  } else {
    taskDueAt = now + 15 * 60 * 1000;
  }

  let activityDueAt: number | null = null;
  if (params.todayActive === false) {
    activityDueAt = now + 15 * 60 * 1000;
  } else {
    activityDueAt = bjTimeTodayOrTomorrow(params.checkinHourBj + 1, jitterMin, 0, now);
  }

  return { taskDueAt, checkinDueAt, activityDueAt };
}

export class SchedulerEngine {
  private timer: NodeJS.Timeout | null = null;
  private runningTick = false;
  private readonly accountLocks = new Set<string>();
  private readonly usageSyncAt = new Map<string, number>();

  constructor(
    private readonly store: StoreRepository,
    private readonly client: WorkBuddyClient,
    private readonly notify: NotifyDispatcher,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 30_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private credsOf(acc: AccountInternal) {
    return {
      uid: acc.uid,
      nickname: acc.nickname,
      realm: acc.realm,
      accessToken: acc.accessToken,
      refreshToken: acc.refreshToken,
      deviceToken: acc.deviceToken,
    };
  }

  async runAccountSync(uid: string, trigger: 'manual' | 'auto' | 'onboarding' = 'manual'): Promise<AccountSyncResult> {
    const acc = this.store.getAccountInternal(uid);
    if (!acc) throw new Error('账号不存在');
    if (this.accountLocks.has(uid)) {
      return { uid, nickname: acc.nickname, events: {}, error: '账号正在同步中' };
    }

    this.accountLocks.add(uid);
    const start = Date.now();
    const creds = this.credsOf(acc);
    const bjDay = bjToday();
    const settings = this.store.getSettings();
    const events: AccountSyncResult['events'] = {};

    const today: TodayState =
      acc.today.day === bjDay
        ? { ...acc.today }
        : { day: bjDay, checkin: 'unclaimed', checkinCredit: 0, claim: 0, giftCredit: 0 };

    try {
      // 1. Checkin (if not already claimed today)
      if (today.checkin !== 'claimed') {
        try {
          const chk = await this.client.checkin.dailyCheckin(creds, bjDay);
          today.checkin = chk.status;
          if (chk.credit > 0) {
            today.checkinCredit += chk.credit;
            events.checkin = { credit: chk.credit, status: chk.status };
          } else if (chk.status === 'claimed') {
            events.checkin = { credit: 0, status: 'claimed' };
          }
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'checkin',
            action: `${trigger}:daily_checkin`,
            status: chk.status === 'claimed' ? 'ok' : 'warn',
            creditDelta: chk.credit,
            summary:
              chk.status === 'claimed'
                ? `签到成功${chk.credit > 0 ? ` +${chk.credit} 积分` : ''}`
                : chk.message || '签到待确认',
            durationMs: Date.now() - start,
          });
        } catch (err) {
          if (err instanceof UpstreamError && err.kind === 'auth_expired') throw err;
          today.checkin = 'failed';
          const msg = err instanceof Error ? err.message : String(err);
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'checkin',
            action: `${trigger}:daily_checkin`,
            status: 'error',
            summary: `签到失败：${msg}`,
          });
          await this.notify.dispatchEvent(
            'checkin_failed',
            `签到失败 · ${acc.nickname}`,
            `账号 ${acc.nickname} (${acc.uid}) 签到失败：${msg}`,
            `checkin_failed:${acc.uid}:${bjDay}`,
          );
        }
      }

      // 2. Newbie gift check (only claim when active && !claimed)
      try {
        const gift = await this.client.checkin.checkAndClaimGift(creds);
        if (gift.claimed && gift.credit > 0) {
          today.giftCredit += gift.credit;
          events.gift = { credit: gift.credit };
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'checkin',
            action: `${trigger}:claim_gift`,
            status: 'ok',
            creditDelta: gift.credit,
            summary: `领取新手礼包 +${gift.credit} 积分`,
          });
        }
      } catch (err) {
        if (err instanceof UpstreamError && err.kind === 'auth_expired') throw err;
      }

      // 3. Buddy travel cycle
      let buddy = acc.buddy;
      try {
        const travel = await this.client.travel.runBuddyCycle(creds);
        buddy = travel.buddy;
        if (travel.claimedCredit > 0) {
          today.claim += travel.claimedCredit;
          events.claim = { credit: travel.claimedCredit };
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'travel',
            action: `${trigger}:buddy_claim`,
            status: 'ok',
            creditDelta: travel.claimedCredit,
            summary: `喵喵旅行领奖 +${travel.claimedCredit} 积分`,
          });
        }
      } catch (err) {
        if (err instanceof UpstreamError && err.kind === 'auth_expired') throw err;
      }

      // 4. Streak & heatmap check + auto-light-up if todayActive is false
      let streak = acc.streak;
      let heatmap = acc.heatmap;
      try {
        const sh = await this.client.streak.fetchStreakAndHeatmap(creds);
        streak = sh.streak;
        heatmap = sh.heatmap;
        if (!heatmap.todayActive) {
          const lit = await this.client.streak.activateToday(creds);
          streak = lit.streak;
          heatmap = lit.heatmap;
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'activity',
            action: `${trigger}:activate_today`,
            status: heatmap.todayActive ? 'ok' : 'warn',
            summary: heatmap.todayActive ? '已自动上报活跃并点亮今天' : '已上报活跃事件，等待服务端入账',
          });
        }
      } catch (err) {
        if (err instanceof UpstreamError && err.kind === 'auth_expired') throw err;
      }

      // 5. Refresh balance & 30d consumption (throttled to 10m for auto ticks)
      const usage = await this.client.billing.fetchResourceBalance(creds);
      const lastUsageAt = this.usageSyncAt.get(acc.uid) ?? 0;
      if (trigger === 'manual' || Date.now() - lastUsageAt >= 10 * 60_000) {
        try {
          const days = await this.client.billing.fetchRequestUsage30d(creds, 30);
          const fromDay = addDaysStr(bjDay, -29);
          this.store.saveDailyUsage(acc.uid, days, fromDay, bjDay);
          this.usageSyncAt.set(acc.uid, Date.now());
        } catch (err) {
          this.store.addExecutionLog({
            uid: acc.uid,
            nickname: acc.nickname,
            category: 'usage',
            action: `${trigger}:fetch_usage_30d`,
            status: 'warn',
            summary: `拉取 30 天消耗明细失败：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      const alarms = computeNextAlarms({
        checkinStatus: today.checkin,
        buddyState: buddy?.state,
        arriveAt: buddy?.arriveAt,
        dailyLimitReached: buddy?.dailyLimitReached,
        todayActive: heatmap?.todayActive,
        checkinHourBj: settings.checkinHourBj,
        uid: acc.uid,
      });

      this.store.updateAccountFields(acc.uid, {
        status: acc.cooldownUntil && acc.cooldownUntil > Date.now() ? 'cooling' : 'ok',
        usage,
        today,
        buddy,
        streak,
        heatmap,
        lastSyncAt: Date.now(),
        lastError: null,
        ...alarms,
      });

      await this.checkAccountAlerts(acc.uid);

      return { uid: acc.uid, nickname: acc.nickname, events };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof UpstreamError && err.kind === 'auth_expired') {
        this.store.updateAccountFields(acc.uid, {
          status: 'expired',
          lastError: msg,
          lastSyncAt: Date.now(),
        });
        await this.notify.dispatchEvent(
          'auth_expired',
          `账号登录已失效 · ${acc.nickname}`,
          `账号 ${acc.nickname} (${acc.uid}) 凭据已失效，请重新扫码登录。\n错误：${msg}`,
          `auth_expired:${acc.uid}:${bjDay}`,
        );
      } else {
        this.store.updateAccountFields(acc.uid, {
          lastError: msg,
          lastSyncAt: Date.now(),
        });
      }
      return { uid: acc.uid, nickname: acc.nickname, events, error: msg };
    } finally {
      this.accountLocks.delete(uid);
    }
  }

  async runAllAccounts(trigger: 'manual' | 'auto' = 'manual'): Promise<{
    credited: number;
    results: AccountSyncResult[];
  }> {
    const accounts = this.store.listAccountsInternal().filter((a) => a.status !== 'expired');
    const results: AccountSyncResult[] = [];
    for (const acc of accounts) {
      results.push(await this.runAccountSync(acc.uid, trigger));
    }
    const credited = results.reduce(
      (s, r) => s + (r.events.checkin?.credit ?? 0) + (r.events.claim?.credit ?? 0) + (r.events.gift?.credit ?? 0),
      0,
    );
    return { credited, results };
  }

  async checkAccountAlerts(uid: string): Promise<void> {
    const acc = this.store.getAccountInternal(uid);
    if (!acc || acc.status === 'expired') return;
    const settings = this.store.getSettings();
    const bjDay = bjToday();

    if (acc.expiresAt) {
      const daysLeft = Math.ceil((acc.expiresAt - Date.now()) / 86400_000);
      if (daysLeft <= settings.expiryWarnDays) {
        await this.notify.dispatchEvent(
          'expiry_warn',
          `凭据即将过期 · ${acc.nickname}`,
          `账号 ${acc.nickname} (${acc.uid}) 登录凭据仅剩 ${Math.max(0, daysLeft)} 天，请尽快重新扫码续期。`,
          `expiry_warn:${acc.uid}:${daysLeft <= 2 ? 'urgent' : 'warn'}:${bjDay}`,
        );
      }
    }

    if (acc.heatmap && acc.heatmap.brokenDates.length > 0) {
      await this.notify.dispatchEvent(
        'streak_broken',
        `发现连登漏签 · ${acc.nickname}`,
        `账号 ${acc.nickname} 本月有 ${acc.heatmap.brokenDates.length} 天漏签（${acc.heatmap.brokenDates.join('、')}），请及时使用补签卡挽回。`,
        `streak_broken:${acc.uid}:${bjDay}`,
      );
    }
  }

  async tick(): Promise<void> {
    if (this.runningTick) return;
    const settings = this.store.getSettings();
    if (!settings.autoRun) return;
    this.runningTick = true;

    try {
      const now = Date.now();
      const bj = bjClock(now);
      const accounts = this.store.listAccountsInternal();

      for (const acc of accounts) {
        if (acc.status === 'expired') continue;
        const needCheckin =
          acc.today.day !== bj.day ||
          (acc.today.checkin !== 'claimed' && (!acc.checkinDueAt || now >= acc.checkinDueAt));
        const needTravel = acc.taskDueAt !== null && now >= acc.taskDueAt;

        if (needCheckin || needTravel) {
          await this.runAccountSync(acc.uid, 'auto');
        }

        // Daily activity保底点亮
        if (acc.heatmap?.todayActive === false && (!acc.activityDueAt || now >= acc.activityDueAt)) {
          try {
            const { streak: st, heatmap: hm } = await this.client.streak.activateToday(this.credsOf(acc));
            this.store.updateAccountFields(acc.uid, {
              streak: st,
              heatmap: hm,
              activityDueAt: bjTimeTodayOrTomorrow(settings.checkinHourBj + 1, 5, 0, now),
            });
            this.store.addExecutionLog({
              uid: acc.uid,
              nickname: acc.nickname,
              category: 'activity',
              action: 'auto:activate_today',
              status: hm.todayActive ? 'ok' : 'warn',
              summary: hm.todayActive ? '自动上报活跃，今日已点亮' : '自动上报活跃已发出，暂未确认点亮',
            });
          } catch {
            this.store.updateAccountFields(acc.uid, {
              activityDueAt: now + 30 * 60 * 1000,
            });
          }
        }
      }

      if (bj.hour === settings.dailySummaryHourBj) {
        await this.sendDailySummary(false);
      }
    } finally {
      this.runningTick = false;
    }
  }

  async sendDailySummary(force = false): Promise<void> {
    const bjDay = bjToday();
    const dedupKey = force ? undefined : `daily_summary:${bjDay}`;
    const accounts = this.store.listAccountViews();
    const totalRemain = accounts.reduce((s, a) => s + (a.usage?.remain ?? 0), 0);
    const claimedToday = accounts.filter((a) => a.today.checkin === 'claimed').length;
    const expiredCount = accounts.filter((a) => a.status === 'expired').length;
    const body = [
      `统计日期（北京）：${bjDay}`,
      `托管账号总数：${accounts.length}（今日已签到 ${claimedToday}，失效 ${expiredCount}）`,
      `账号池总余量：${Math.round(totalRemain * 100) / 100}`,
    ].join('\n');

    await this.notify.dispatchEvent('daily_summary', `WorkBuddy Hub 每日汇总 (${bjDay})`, body, dedupKey);
  }

  getOverview(): ScheduleOverviewItem[] {
    return this.store.listAccountViews().map((a) => ({
      uid: a.uid,
      nickname: a.nickname,
      status: a.status,
      checkin: a.today.checkin,
      todayActive: a.heatmap ? a.heatmap.todayActive : null,
      buddyState: a.buddy?.state ?? null,
      taskDueAt: a.taskDueAt,
      checkinDueAt: a.checkinDueAt,
      activityDueAt: a.activityDueAt,
      cooldownUntil: a.cooldownUntil,
    }));
  }
}

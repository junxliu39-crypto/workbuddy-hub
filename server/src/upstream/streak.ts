import crypto from 'node:crypto';
import type { HeatmapCell, HeatmapInfo, StreakInfo, StreakTier } from '@wb/shared';
import { bjToday } from '../utils/time.js';
import type { WorkBuddyHttp } from './http.js';
import type { UpstreamReportService } from './report.js';
import type { UpstreamCredentials } from './types.js';

const STREAK_PATH = '/activity/growth/streak';
const HEATMAP_PATH = '/activity/growth/heatmap';
const MAKEUP_USE_PATH = '/activity/growth/makeup-cards/use';
const REDEEM_PATH = '/activity/growth/redeem';
const LOTTERY_SUMMARY_PATH = '/activity/growth/lottery/summary';
const LOTTERY_DRAW_PATH = '/activity/growth/lottery/draw';

export const MAKEUP_LAUNCH_FLOOR = '2026-06-17';

export function isValidDateStr(s: string): boolean {
  if (s.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const ts = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === s;
}

export function computeBrokenDates(params: {
  todayDate: string;
  launchDate: string;
  makeupDates: string[];
  cells: { date: string; score: number }[];
}): string[] {
  if (!isValidDateStr(params.todayDate) || !isValidDateStr(params.launchDate)) return [];
  const madeUp = new Set(params.makeupDates.filter(isValidDateStr));
  let floor = `${params.todayDate.slice(0, 8)}01`;
  if (params.launchDate > floor) floor = params.launchDate;
  if (MAKEUP_LAUNCH_FLOOR > floor) floor = MAKEUP_LAUNCH_FLOOR;

  const out: string[] = [];
  for (const c of params.cells) {
    const d = c.date.slice(0, 10);
    if (!isValidDateStr(d)) continue;
    if (c.score === 0 && d >= floor && d < params.todayDate && !madeUp.has(d)) {
      out.push(d);
    }
  }
  out.sort();
  return out;
}

export class UpstreamStreakService {
  constructor(
    private readonly http: WorkBuddyHttp,
    private readonly report: UpstreamReportService,
  ) {}

  async fetchStreakAndHeatmap(creds: UpstreamCredentials): Promise<{
    streak: StreakInfo;
    heatmap: HeatmapInfo;
  }> {
    const [streakRaw, heatmapRaw] = await Promise.all([
      this.http.growthJson<Record<string, unknown>>(creds, 'GET', STREAK_PATH),
      this.http.growthJson<Record<string, unknown>>(creds, 'GET', HEATMAP_PATH),
    ]);

    const stObj = (streakRaw.streak as Record<string, unknown>) ?? streakRaw;
    const cardsObj = (streakRaw.makeup_cards as Record<string, unknown>) ?? {};
    const redemptionStatus = (streakRaw.redemption_status as Record<string, unknown>) ?? {};
    const tiersRaw = Array.isArray(redemptionStatus.tiers)
      ? redemptionStatus.tiers
      : Array.isArray(streakRaw.tiers)
        ? streakRaw.tiers
        : [];
    const launchDate = String(streakRaw.launch_date ?? '').slice(0, 10);
    const makeupDates = Array.isArray(stObj.makeup_dates) ? stObj.makeup_dates.map(String) : [];

    const tiers: StreakTier[] = tiersRaw.map((t) => {
      const r = t as Record<string, unknown>;
      const tierName = String(r.tier ?? r.name ?? '');
      const statusField = tierName ? redemptionStatus[`tier_${tierName}_status`] : undefined;
      const rawStatus = String(r.status ?? statusField ?? 'locked');
      const status: StreakTier['status'] =
        rawStatus === 'claimed'
          ? 'claimed'
          : rawStatus === 'claimable' || rawStatus === 'unlocked'
            ? 'claimable'
            : 'locked';
      return {
        tier: tierName,
        days: Number(r.days ?? r.target_days ?? 0) || 0,
        status,
        credit: Number(r.credit ?? r.reward_credit ?? 0) || undefined,
        energy: Number(r.energy ?? r.reward_energy ?? 0) || undefined,
        cards: Number(r.cards ?? r.makeup_cards ?? 0) || undefined,
        chances: Number(r.chances ?? r.lottery_chances ?? 0) || undefined,
      };
    });

    const days = Number(stObj.current_days ?? stObj.days ?? 0) || 0;
    const nextTierObj = tiers.find((t) => t.status === 'locked');

    const todayObj = (heatmapRaw.today as Record<string, unknown>) ?? {};
    const todayDate = String(todayObj.date ?? '').slice(0, 10) || bjToday();
    const cellsRaw = Array.isArray(heatmapRaw.cells) ? heatmapRaw.cells : [];

    const allCells: HeatmapCell[] = cellsRaw.map((c) => {
      const r = c as Record<string, unknown>;
      const d = String(r.date ?? '').slice(0, 10);
      return {
        date: d,
        day: Number(d.slice(8, 10)) || 0,
        score: Number(r.score ?? 0) || 0,
        hasNewBuddy: Boolean(r.has_new_buddy),
      };
    });

    const todayCell = allCells.find((c) => c.date === todayDate);
    const todayScore =
      todayObj.score !== undefined ? Number(todayObj.score) || 0 : (todayCell?.score ?? 0);

    const monthPrefix = todayDate.slice(0, 7);
    const monthCells = allCells.filter((c) => c.date.startsWith(monthPrefix));

    const brokenDates = computeBrokenDates({
      todayDate,
      launchDate,
      makeupDates,
      cells: allCells,
    });

    const nextTier =
      typeof stObj.next_tier === 'string' && stObj.next_tier ? stObj.next_tier : nextTierObj?.tier;
    const daysToNextTier =
      stObj.next_tier_remaining !== undefined && stObj.next_tier_remaining !== null
        ? Number(stObj.next_tier_remaining)
        : nextTierObj
          ? Math.max(0, nextTierObj.days - days)
          : null;

    const streak: StreakInfo = {
      days,
      monthTotalDays: Number(stObj.month_total_days ?? monthCells.filter((c) => c.score > 0).length) || 0,
      launchDate,
      makeupDates,
      nextTier,
      daysToNextTier,
      cards: {
        balance: Number(cardsObj.balance ?? 0) || 0,
        max: Number(cardsObj.max ?? 0) || 0,
      },
      tiers,
    };

    const heatmap: HeatmapInfo = {
      todayDate,
      todayActive: todayScore > 0,
      todayScore,
      brokenDates,
      monthCells,
    };

    return { streak, heatmap };
  }

  async activateToday(creds: UpstreamCredentials): Promise<{ streak: StreakInfo; heatmap: HeatmapInfo }> {
    await this.report.reportChatActivity(creds);
    await new Promise((r) => setTimeout(r, 1200));
    return this.fetchStreakAndHeatmap(creds);
  }

  async runButler(creds: UpstreamCredentials): Promise<{
    streak: StreakInfo;
    heatmap: HeatmapInfo;
    makeup: string[];
    redeemed: string[];
    lottery: unknown[];
    errors: string[];
  }> {
    let { streak, heatmap } = await this.fetchStreakAndHeatmap(creds);
    const makeup: string[] = [];
    const redeemed: string[] = [];
    const lottery: unknown[] = [];
    const errors: string[] = [];

    // 1. Apply makeup cards from most recent broken date backwards
    const toMakeup = [...heatmap.brokenDates].sort().reverse();
    let cardsLeft = streak.cards.balance;
    for (const date of toMakeup) {
      if (cardsLeft <= 0) break;
      try {
        await this.http.growthJson(creds, 'POST', MAKEUP_USE_PATH, { target_date: date });
        makeup.push(date);
        cardsLeft -= 1;
      } catch (err) {
        errors.push(`makeup ${date}: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }

    if (makeup.length > 0) {
      ({ streak, heatmap } = await this.fetchStreakAndHeatmap(creds));
    }

    // 2. Redeem unlocked tiers
    for (const tier of streak.tiers) {
      if (tier.status === 'claimable' && tier.tier) {
        try {
          await this.http.growthJson(creds, 'POST', REDEEM_PATH, {
            tier: tier.tier,
            client_token: crypto.randomUUID(),
          });
          redeemed.push(tier.tier);
        } catch (err) {
          errors.push(`redeem ${tier.tier}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 3. Draw lottery chances
    try {
      const sum = await this.http.growthJson<Record<string, unknown>>(creds, 'GET', LOTTERY_SUMMARY_PATH);
      const chances = Number(sum?.chances ?? 0) || 0;
      for (let i = 0; i < Math.min(chances, 20); i++) {
        const prize = await this.http.growthJson(creds, 'POST', LOTTERY_DRAW_PATH, {
          client_token: crypto.randomUUID(),
        });
        lottery.push(prize);
      }
    } catch (err) {
      errors.push(`lottery: ${err instanceof Error ? err.message : String(err)}`);
    }

    ({ streak, heatmap } = await this.fetchStreakAndHeatmap(creds));
    return { streak, heatmap, makeup, redeemed, lottery, errors };
  }
}

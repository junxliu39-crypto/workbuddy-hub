import type { CheckinStatus } from '@wb/shared';
import type { WorkBuddyHttp } from './http.js';
import { type UpstreamCredentials, UpstreamError } from './types.js';

const DAILY_CHECKIN_PATHS = ['/v2/billing/meter/daily-checkin', '/billing/meter/daily-checkin'];
const CHECKIN_ACTIVITY_PATHS = ['/v2/billing/meter/checkin-activity-status', '/billing/meter/checkin-activity-status'];
const GIFT_STATUS_PATH = '/billing/meter/check-gift-claimed';
const GIFT_CLAIM_PATH = '/billing/meter/claim-gift';

const ALREADY_CHECKIN_MARKERS = ['已签到', 'already'];

export interface CheckinResult {
  status: CheckinStatus;
  credit: number;
  weekCheckinDays?: number;
  message?: string;
}

export interface GiftResult {
  claimed: boolean;
  credit: number;
}

export class UpstreamCheckinService {
  constructor(private readonly http: WorkBuddyHttp) {}

  async getCheckinActivityStatus(creds: UpstreamCredentials): Promise<{
    todayCheckedIn: boolean;
    weekCheckinDays: number;
    checkinDates: string[];
  }> {
    const { data } = await this.http.billingMeterRaw<Record<string, unknown>>(
      creds,
      CHECKIN_ACTIVITY_PATHS,
      'POST',
      {},
    );
    const weekCheckinDays = Number(data?.week_checkin_days ?? 0) || 0;
    const checkinDates = Array.isArray(data?.checkin_dates) ? data.checkin_dates.map(String) : [];
    const todayCheckedIn = Boolean(data?.today_checked_in ?? data?.checked_in_today);
    return { todayCheckedIn, weekCheckinDays, checkinDates };
  }

  async dailyCheckin(creds: UpstreamCredentials, bjTodayStr: string): Promise<CheckinResult> {
    try {
      const { data, raw } = await this.http.billingMeterRaw<Record<string, unknown>>(
        creds,
        DAILY_CHECKIN_PATHS,
        'POST',
        {},
      );
      const rawObj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const credit =
        Number(data?.credit ?? data?.reward_credit ?? rawObj.credit ?? rawObj.reward_credit ?? 0) || 0;
      return { status: 'claimed', credit };
    } catch (err) {
      if (err instanceof UpstreamError) {
        const lower = err.message.toLowerCase();
        if (ALREADY_CHECKIN_MARKERS.some((m) => lower.includes(m))) {
          try {
            const act = await this.getCheckinActivityStatus(creds);
            if (act.todayCheckedIn || act.checkinDates.includes(bjTodayStr)) {
              return { status: 'claimed', credit: 0, weekCheckinDays: act.weekCheckinDays };
            }
            return { status: 'pending', credit: 0, message: '服务端返回已签到但日期尚未确认，稍后重探' };
          } catch {
            return { status: 'pending', credit: 0, message: '签到待确认' };
          }
        }
        // Enterprise account unsupported (code 10001)
        if (err.code === 10001 || err.message.includes('企业账号不支持')) {
          return { status: 'claimed', credit: 0, message: '企业账号不支持每日签到' };
        }
      }
      throw err;
    }
  }

  async checkAndClaimGift(creds: UpstreamCredentials): Promise<GiftResult> {
    const st = await this.http.billingJson<Record<string, unknown>>(creds, 'POST', GIFT_STATUS_PATH, {});
    const active = Boolean(st?.active);
    const claimed = Boolean(st?.claimed);
    const creditNum = Number(st?.credit_num ?? 0) || 0;
    if (!active || claimed || creditNum <= 0) {
      return { claimed: false, credit: 0 };
    }
    const res = await this.http.billingJson<Record<string, unknown>>(creds, 'POST', GIFT_CLAIM_PATH, {});
    const got = Number(res?.credit ?? creditNum) || 0;
    return { claimed: true, credit: got };
  }
}

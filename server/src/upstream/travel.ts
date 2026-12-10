import type { BuddyState } from '@wb/shared';
import type { WorkBuddyHttp } from './http.js';
import type { UpstreamCredentials } from './types.js';

const TRAVEL_STATUS_PATH = '/activity/growth/buddy/travel/status';
const TRAVEL_DEPART_PATH = '/activity/growth/buddy/travel/depart';
const TRAVEL_CLAIM_PATH = '/activity/growth/buddy/travel/claim';
const BUDDY_INFO_PATH = '/activity/growth/buddy/info';
const BUDDY_FIRST_PATH = '/activity/growth/buddy/first';
const BUDDY_AGREEMENT_PATH = '/activity/growth/buddy/agreement';

export class UpstreamTravelService {
  constructor(private readonly http: WorkBuddyHttp) {}

  async getTravelStatus(creds: UpstreamCredentials): Promise<BuddyState> {
    const d = await this.http.growthJson<Record<string, unknown>>(creds, 'GET', TRAVEL_STATUS_PATH);
    const rawState = String(d?.state ?? 'unknown');
    const state = (
      rawState === 'idle' || rawState === 'traveling' || rawState === 'arrived' ? rawState : 'unknown'
    ) as BuddyState['state'];
    const arriveAt = d?.arrive_at != null ? Number(d.arrive_at) : undefined;
    const serverNow = d?.server_now != null ? Number(d.server_now) : Math.floor(Date.now() / 1000);
    const recordId = d?.record_id != null ? Number(d.record_id) : undefined;
    const dailyLimitReached = Boolean(d?.daily_limit_reached);
    return { state, arriveAt, serverNow, recordId, dailyLimitReached };
  }

  async claimTravel(creds: UpstreamCredentials, recordId: number): Promise<number> {
    const d = await this.http.growthJson<Record<string, unknown>>(creds, 'POST', TRAVEL_CLAIM_PATH, {
      record_id: recordId,
    });
    return Number(d?.reward_credit ?? d?.credit ?? 0) || 0;
  }

  async departTravel(creds: UpstreamCredentials, locationId = 1): Promise<void> {
    await this.http.growthJson(creds, 'POST', TRAVEL_DEPART_PATH, { location_id: locationId });
  }

  async adoptFirstBuddy(creds: UpstreamCredentials): Promise<void> {
    await this.http.growthJson(creds, 'GET', BUDDY_INFO_PATH).catch(() => null);
    await this.http.growthJson(creds, 'POST', BUDDY_AGREEMENT_PATH, { agree: true }).catch(() => null);
    await this.http.growthJson(creds, 'POST', BUDDY_FIRST_PATH, {});
  }

  async runBuddyCycle(creds: UpstreamCredentials): Promise<{ buddy: BuddyState; claimedCredit: number }> {
    let claimedCredit = 0;
    let st = await this.getTravelStatus(creds);

    if (st.state === 'arrived' && st.recordId) {
      claimedCredit += await this.claimTravel(creds, st.recordId);
      st = await this.getTravelStatus(creds);
    }

    if (st.state === 'idle' && !st.dailyLimitReached) {
      const loc = Math.floor(Math.random() * 4) + 1;
      try {
        await this.departTravel(creds, loc);
      } catch (err) {
        if (err instanceof Error && err.message.includes('first_buddy')) {
          await this.adoptFirstBuddy(creds);
          await this.departTravel(creds, loc);
        } else {
          throw err;
        }
      }
      st = await this.getTravelStatus(creds);
    }

    return { buddy: st, claimedCredit };
  }
}

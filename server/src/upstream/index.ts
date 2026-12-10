import { UpstreamAuthService } from './auth.js';
import { UpstreamBillingService } from './billing.js';
import { UpstreamChatService } from './chat.js';
import { UpstreamCheckinService } from './checkin.js';
import { WorkBuddyHttp } from './http.js';
import { UpstreamReportService } from './report.js';
import { UpstreamStreakService } from './streak.js';
import { UpstreamTaskService } from './tasks.js';
import { UpstreamTravelService } from './travel.js';
import type { FetchLike, UpstreamBases } from './types.js';

export class WorkBuddyClient {
  public readonly http: WorkBuddyHttp;
  public readonly report: UpstreamReportService;
  public readonly auth: UpstreamAuthService;
  public readonly billing: UpstreamBillingService;
  public readonly checkin: UpstreamCheckinService;
  public readonly travel: UpstreamTravelService;
  public readonly tasks: UpstreamTaskService;
  public readonly streak: UpstreamStreakService;
  public readonly chat: UpstreamChatService;

  constructor(bases: UpstreamBases, fetchImpl: FetchLike = fetch) {
    this.http = new WorkBuddyHttp(bases, fetchImpl);
    this.report = new UpstreamReportService(this.http);
    this.auth = new UpstreamAuthService(this.http);
    this.billing = new UpstreamBillingService(this.http);
    this.checkin = new UpstreamCheckinService(this.http);
    this.travel = new UpstreamTravelService(this.http);
    this.tasks = new UpstreamTaskService(this.http, this.report);
    this.streak = new UpstreamStreakService(this.http, this.report);
    this.chat = new UpstreamChatService(this.http);
  }
}

export * from './types.js';
export { parseJwtMeta, type DeviceLoginSession, type ConfirmedLoginResult } from './auth.js';
export { ACTION_ORDER, TASK_ACTIONS } from './tasks.js';
export { computeBrokenDates, MAKEUP_LAUNCH_FLOOR } from './streak.js';
export { DEFAULT_WORKBUDDY_MODELS, normalizeChatRequest } from './chat.js';
export {
  buildAutomationCreateEvent,
  buildBuddyAppSequence,
  buildDesktopChatSequence,
  buildDesktopFingerprint,
  buildExpertActualUseEvent,
  buildExpertSummonSequence,
  buildPlaybookPromptSequence,
  buildTemplateUseSequence,
  deriveDesktopId,
  UpstreamReportService,
} from './report.js';

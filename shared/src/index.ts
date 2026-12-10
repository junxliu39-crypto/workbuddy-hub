export type AccountRealm = 'cn' | 'global';
export type AccountSource = 'qr' | 'token';
export type AccountStatus = 'ok' | 'expired' | 'cooling' | 'error';

export type CheckinStatus = 'claimed' | 'pending' | 'failed' | 'unclaimed';

export interface PackageItem {
  name: string;
  remain: number;
  size: number;
  expires: string;
  isFree?: boolean;
}

export interface UsageBalance {
  remain: number;
  total: number;
  activeCount: number;
  nextExpiry: string | null;
  items: PackageItem[];
}

export interface TodayState {
  day: string; // Beijing YYYY-MM-DD
  checkin: CheckinStatus;
  checkinCredit: number;
  claim: number;
  giftCredit: number;
}

export interface BuddyState {
  state: 'idle' | 'traveling' | 'arrived' | 'unknown';
  arriveAt?: number; // unix seconds
  serverNow?: number; // unix seconds
  recordId?: number;
  dailyLimitReached: boolean;
  hasBuddy?: boolean;
}

export type TaskState = 'claimable' | 'doing' | 'accepted' | 'todo' | 'done';

export interface TaskItem {
  code: string;
  title: string;
  desc: string;
  state: TaskState;
  current: number | null;
  target: number | null;
  credit: number;
  energy: number;
  endAt: string | null;
  taskType?: string;
  locked?: boolean;
  jumpUrl?: string;
}

export interface TaskSummary {
  fetchedAt: number;
  total: number;
  claimed: number;
  unfinished: number;
  claimable: number;
  error?: string;
  tasks: TaskItem[];
}

export interface TaskActionDef {
  code: string;
  desc: string;
}

export interface TaskJobItemResult {
  code: string;
  title: string;
  status: 'done' | 'awaiting_progress' | 'claim_pending' | 'skipped' | 'error';
  credit?: number;
  energy?: number;
  message?: string;
}

export interface TaskJobState {
  jobId: string;
  uid: string;
  status: 'running' | 'completed' | 'error' | 'skipped';
  current: string;
  total: number;
  results: TaskJobItemResult[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface StreakTier {
  tier: string;
  days: number;
  status: 'claimed' | 'claimable' | 'locked';
  credit?: number;
  energy?: number;
  cards?: number;
  chances?: number;
}

export interface StreakInfo {
  days: number;
  monthTotalDays: number;
  launchDate: string;
  makeupDates: string[];
  nextTier?: string;
  daysToNextTier?: number | null;
  cards: {
    balance: number;
    max: number;
  };
  tiers: StreakTier[];
}

export interface HeatmapCell {
  date: string;
  day: number;
  score: number;
  hasNewBuddy?: boolean;
}

export interface HeatmapInfo {
  todayDate: string;
  todayActive: boolean;
  todayScore: number;
  brokenDates: string[];
  monthCells: HeatmapCell[];
}

export interface AccountUsageBrief {
  today: number;
  total: number;
  spanDays: number;
}

export interface AccountView {
  uid: string;
  nickname: string;
  avatar: string;
  source: AccountSource;
  realm: AccountRealm;
  status: AccountStatus;
  hasRefresh: boolean;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
  cooldownUntil: number | null;
  cooldownReason: string | null;
  enabledForGateway: boolean;
  usage: UsageBalance;
  today: TodayState;
  buddy: BuddyState | null;
  streak: StreakInfo | null;
  heatmap: HeatmapInfo | null;
  tasks: TaskSummary | null;
  usageStats: AccountUsageBrief | null;
  lastSyncAt: number | null;
  taskDueAt: number | null;
  checkinDueAt: number | null;
  activityDueAt: number | null;
  lastError: string | null;
}

export interface DailyUsageBucket {
  credit: number;
  count: number;
}

export interface DailyUsageDay {
  credit: number;
  count: number;
  models: Record<string, DailyUsageBucket>;
  clients: Record<string, DailyUsageBucket>;
}

export interface DailyUsageStats {
  from: string;
  to: string;
  updatedAt: number;
  days: Record<string, DailyUsageDay>;
}

export interface UsageSummaryMetrics {
  today: number;
  total: number;
  avg: number;
  peak: number;
  peakDay: string | null;
  activeDays: number;
  count: number;
}

export interface AccountUsageReport {
  uid: string;
  nickname: string;
  stats: DailyUsageStats | null;
  summary: UsageSummaryMetrics | null;
}

export interface UsageReportResponse {
  today: string;
  merged: {
    stats: DailyUsageStats | null;
    summary: UsageSummaryMetrics | null;
  };
  accounts: AccountUsageReport[];
}

export type GatewayRoutingStrategy = 'balance_first' | 'round_robin' | 'least_recently_used';

export interface SystemSettings {
  autoRun: boolean;
  tryRefresh: boolean;
  checkinIntervalMinutes: number;
  checkinHourBj: number;
  expiryWarnDays: number;
  dailySummaryHourBj: number;
  gatewayStrategy: GatewayRoutingStrategy;
}

export interface StateSummary {
  remain: number;
  total: number;
  count: number;
  claimedToday: number;
  expiredCount: number;
}

export interface StateResponse {
  version: string;
  accounts: AccountView[];
  settings: SystemSettings;
  summary: StateSummary;
}

export type LogCategory =
  | 'checkin'
  | 'travel'
  | 'task'
  | 'streak'
  | 'activity'
  | 'usage'
  | 'auth'
  | 'notify'
  | 'system';

export type LogStatus = 'ok' | 'warn' | 'error' | 'skipped';

export interface ExecutionLogItem {
  id: number;
  uid: string | null;
  nickname: string | null;
  category: LogCategory;
  action: string;
  status: LogStatus;
  creditDelta: number;
  summary: string;
  detail: unknown;
  durationMs: number;
  createdAt: number;
}

export interface ScheduleOverviewItem {
  uid: string;
  nickname: string;
  status: AccountStatus;
  checkin: CheckinStatus;
  todayActive: boolean | null;
  buddyState: string | null;
  taskDueAt: number | null;
  checkinDueAt: number | null;
  activityDueAt: number | null;
  cooldownUntil: number | null;
}

export interface GatewayKeyView {
  id: string;
  name: string;
  keyPrefix: string;
  enabled: boolean;
  rateLimitRpm: number;
  allowedModels: string[];
  totalRequests: number;
  totalTokens: number;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface GatewayKeyCreateResponse {
  key: GatewayKeyView;
  plaintextKey: string;
}

export interface GatewayLogItem {
  id: number;
  apiKeyId: string | null;
  apiKeyName: string | null;
  accountUid: string | null;
  model: string;
  stream: boolean;
  statusCode: number;
  errorKind: string | null;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  errorMessage: string | null;
  createdAt: number;
}

export interface GatewayPoolAccount {
  uid: string;
  nickname: string;
  realm: AccountRealm;
  status: AccountStatus;
  enabledForGateway: boolean;
  remain: number;
  cooldownUntil: number | null;
  cooldownReason: string | null;
  expiresAt: number | null;
}

export interface GatewayOverview {
  strategy: GatewayRoutingStrategy;
  models: string[];
  pool: GatewayPoolAccount[];
  stats: {
    availableAccounts: number;
    coolingAccounts: number;
    totalRequests24h: number;
    successRate24h: number;
  };
}

export type NotifyChannelType = 'wecom' | 'dingtalk' | 'feishu' | 'telegram' | 'webhook';

export type NotifyEventType =
  | 'expiry_warn'
  | 'auth_expired'
  | 'streak_broken'
  | 'checkin_failed'
  | 'daily_summary';

export interface NotifyChannelConfigMasked {
  webhookUrl?: string;
  hasSecret?: boolean;
  botTokenMasked?: string;
  chatId?: string;
  headers?: Record<string, string>;
}

export interface NotifyChannelView {
  id: string;
  type: NotifyChannelType;
  name: string;
  enabled: boolean;
  config: NotifyChannelConfigMasked;
  events: NotifyEventType[];
  createdAt: number;
  updatedAt: number;
}

export interface AuthStatusResponse {
  initialized: boolean;
  authenticated: boolean;
  version: string;
}

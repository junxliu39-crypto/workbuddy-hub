import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccountRealm,
  AccountSource,
  AccountStatus,
  AccountUsageBrief,
  AccountUsageReport,
  AccountView,
  BuddyState,
  DailyUsageBucket,
  DailyUsageDay,
  DailyUsageStats,
  ExecutionLogItem,
  GatewayKeyCreateResponse,
  GatewayKeyView,
  GatewayLogItem,
  HeatmapInfo,
  LogCategory,
  LogStatus,
  NotifyChannelConfigMasked,
  NotifyChannelType,
  NotifyChannelView,
  NotifyEventType,
  StreakInfo,
  SystemSettings,
  TaskSummary,
  TodayState,
  UsageBalance,
  UsageReportResponse,
  UsageSummaryMetrics,
} from '@wb/shared';
import { CryptoBox, generateApiKey, hashPassword, sha256Hex, verifyPassword } from '../utils/crypto.js';
import { addDaysStr, bjToday, nextDayStr } from '../utils/time.js';

export interface AccountInternal {
  uid: string;
  nickname: string;
  avatar: string;
  source: AccountSource;
  realm: AccountRealm;
  accessToken: string;
  refreshToken: string;
  deviceToken: string;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
  status: AccountStatus;
  cooldownUntil: number | null;
  cooldownReason: string | null;
  enabledForGateway: boolean;
  usage: UsageBalance;
  today: TodayState;
  buddy: BuddyState | null;
  streak: StreakInfo | null;
  heatmap: HeatmapInfo | null;
  tasks: TaskSummary | null;
  lastSyncAt: number | null;
  usageSyncedAt: number | null;
  taskDueAt: number | null;
  checkinDueAt: number | null;
  activityDueAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NotifyChannelSecretConfig {
  webhookUrl?: string;
  secret?: string;
  botToken?: string;
  chatId?: string;
  headers?: Record<string, string>;
}

export interface NotifyChannelInternal {
  id: string;
  type: NotifyChannelType;
  name: string;
  enabled: boolean;
  config: NotifyChannelSecretConfig;
  events: NotifyEventType[];
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_SETTINGS: SystemSettings = {
  autoRun: true,
  tryRefresh: false,
  checkinIntervalMinutes: 15,
  checkinHourBj: 6,
  expiryWarnDays: 7,
  dailySummaryHourBj: 21,
  gatewayStrategy: 'balance_first',
};

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function emptyUsage(): UsageBalance {
  return { remain: 0, total: 0, activeCount: 0, nextExpiry: null, items: [] };
}

function emptyToday(): TodayState {
  return { day: bjToday(), checkin: 'unclaimed', checkinCredit: 0, claim: 0, giftCredit: 0 };
}

export class StoreRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly crypto: CryptoBox,
  ) {}

  // ==================== Settings & Admin Auth ====================

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? String(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  getSettings(): SystemSettings {
    const raw = this.getSetting('system_settings');
    const parsed = parseJson<Partial<SystemSettings>>(raw, {});
    return { ...DEFAULT_SETTINGS, ...parsed };
  }

  updateSettings(patch: Partial<SystemSettings>): SystemSettings {
    const next = { ...this.getSettings(), ...patch };
    this.setSetting('system_settings', JSON.stringify(next));
    return next;
  }

  hasAdminPassword(): boolean {
    return this.getSetting('admin_password_hash') !== null;
  }

  setAdminPassword(password: string): void {
    this.setSetting('admin_password_hash', hashPassword(password));
  }

  verifyAdminPassword(password: string): boolean {
    const stored = this.getSetting('admin_password_hash');
    if (!stored) return false;
    return verifyPassword(password, stored);
  }

  // ==================== Accounts ====================

  private mapAccountRow(row: Record<string, unknown>): AccountInternal {
    const r = { ...row };
    const todayRaw = parseJson<TodayState>(r.today_json, emptyToday());
    const bjNow = bjToday();
    const today =
      todayRaw.day === bjNow
        ? todayRaw
        : { day: bjNow, checkin: 'unclaimed' as const, checkinCredit: 0, claim: 0, giftCredit: 0 };

    return {
      uid: String(r.uid),
      nickname: String(r.nickname),
      avatar: String(r.avatar || ''),
      source: (r.source === 'qr' ? 'qr' : 'token') as AccountSource,
      realm: (r.realm === 'global' ? 'global' : 'cn') as AccountRealm,
      accessToken: r.access_token_enc ? this.crypto.decrypt(String(r.access_token_enc)) : '',
      refreshToken: r.refresh_token_enc ? this.crypto.decrypt(String(r.refresh_token_enc)) : '',
      deviceToken: r.device_token_enc ? this.crypto.decrypt(String(r.device_token_enc)) : '',
      expiresAt: r.expires_at != null ? Number(r.expires_at) : null,
      refreshExpiresAt: r.refresh_expires_at != null ? Number(r.refresh_expires_at) : null,
      status: (String(r.status || 'ok') as AccountStatus),
      cooldownUntil: r.cooldown_until != null ? Number(r.cooldown_until) : null,
      cooldownReason: r.cooldown_reason != null ? String(r.cooldown_reason) : null,
      enabledForGateway: Number(r.enabled_for_gateway ?? 1) === 1,
      usage: parseJson<UsageBalance>(r.usage_json, emptyUsage()),
      today,
      buddy: parseJson<BuddyState | null>(r.buddy_json, null),
      streak: parseJson<StreakInfo | null>(r.streak_json, null),
      heatmap: parseJson<HeatmapInfo | null>(r.heatmap_json, null),
      tasks: parseJson<TaskSummary | null>(r.tasks_json, null),
      lastSyncAt: r.last_sync_at != null ? Number(r.last_sync_at) : null,
      usageSyncedAt: r.usage_synced_at != null ? Number(r.usage_synced_at) : null,
      taskDueAt: r.task_due_at != null ? Number(r.task_due_at) : null,
      checkinDueAt: r.checkin_due_at != null ? Number(r.checkin_due_at) : null,
      activityDueAt: r.activity_due_at != null ? Number(r.activity_due_at) : null,
      lastError: r.last_error != null ? String(r.last_error) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  getAccountInternal(uid: string): AccountInternal | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE uid = ?').get(uid) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAccountRow(row) : null;
  }

  listAccountsInternal(): AccountInternal[] {
    const rows = this.db.prepare('SELECT * FROM accounts ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => this.mapAccountRow(r));
  }

  upsertAccount(input: {
    uid: string;
    nickname: string;
    avatar?: string;
    source: AccountSource;
    realm: AccountRealm;
    accessToken: string;
    refreshToken?: string;
    deviceToken?: string;
    expiresAt: number | null;
    refreshExpiresAt?: number | null;
  }): AccountInternal {
    const now = Date.now();
    const existing = this.getAccountInternal(input.uid);
    const accessEnc = this.crypto.encrypt(input.accessToken);
    const refreshEnc = this.crypto.encrypt(input.refreshToken ?? existing?.refreshToken ?? '');
    const deviceEnc = this.crypto.encrypt(input.deviceToken ?? existing?.deviceToken ?? '');
    if (existing) {
      this.db
        .prepare(
          `UPDATE accounts SET
             nickname = ?, avatar = ?, source = ?, realm = ?,
             access_token_enc = ?, refresh_token_enc = ?, device_token_enc = ?,
             expires_at = ?, refresh_expires_at = ?, status = 'ok',
             cooldown_until = NULL, cooldown_reason = NULL, last_error = NULL, updated_at = ?
           WHERE uid = ?`,
        )
        .run(
          input.nickname,
          input.avatar ?? existing.avatar,
          input.source,
          input.realm,
          accessEnc,
          refreshEnc,
          deviceEnc,
          input.expiresAt,
          input.refreshExpiresAt ?? existing.refreshExpiresAt,
          now,
          input.uid,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO accounts (
             uid, nickname, avatar, source, realm,
             access_token_enc, refresh_token_enc, device_token_enc,
             expires_at, refresh_expires_at, status, enabled_for_gateway,
             usage_json, today_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', 1, ?, ?, ?, ?)`,
        )
        .run(
          input.uid,
          input.nickname,
          input.avatar ?? '',
          input.source,
          input.realm,
          accessEnc,
          refreshEnc,
          deviceEnc,
          input.expiresAt,
          input.refreshExpiresAt ?? null,
          JSON.stringify(emptyUsage()),
          JSON.stringify(emptyToday()),
          now,
          now,
        );
    }
    return this.getAccountInternal(input.uid)!;
  }

  updateAccountFields(
    uid: string,
    patch: Partial<{
      nickname: string;
      avatar: string;
      status: AccountStatus;
      cooldownUntil: number | null;
      cooldownReason: string | null;
      enabledForGateway: boolean;
      usage: UsageBalance;
      today: TodayState;
      buddy: BuddyState | null;
      streak: StreakInfo | null;
      heatmap: HeatmapInfo | null;
      tasks: TaskSummary | null;
      lastSyncAt: number | null;
      taskDueAt: number | null;
      checkinDueAt: number | null;
      activityDueAt: number | null;
      lastError: string | null;
    }>,
  ): void {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];

    const push = (col: string, val: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.nickname !== undefined) push('nickname', patch.nickname);
    if (patch.avatar !== undefined) push('avatar', patch.avatar);
    if (patch.status !== undefined) push('status', patch.status);
    if (patch.cooldownUntil !== undefined) push('cooldown_until', patch.cooldownUntil);
    if (patch.cooldownReason !== undefined) push('cooldown_reason', patch.cooldownReason);
    if (patch.enabledForGateway !== undefined) push('enabled_for_gateway', patch.enabledForGateway ? 1 : 0);
    if (patch.usage !== undefined) push('usage_json', JSON.stringify(patch.usage));
    if (patch.today !== undefined) push('today_json', JSON.stringify(patch.today));
    if (patch.buddy !== undefined) push('buddy_json', patch.buddy ? JSON.stringify(patch.buddy) : null);
    if (patch.streak !== undefined) push('streak_json', patch.streak ? JSON.stringify(patch.streak) : null);
    if (patch.heatmap !== undefined) push('heatmap_json', patch.heatmap ? JSON.stringify(patch.heatmap) : null);
    if (patch.tasks !== undefined) push('tasks_json', patch.tasks ? JSON.stringify(patch.tasks) : null);
    if (patch.lastSyncAt !== undefined) push('last_sync_at', patch.lastSyncAt);
    if (patch.taskDueAt !== undefined) push('task_due_at', patch.taskDueAt);
    if (patch.checkinDueAt !== undefined) push('checkin_due_at', patch.checkinDueAt);
    if (patch.activityDueAt !== undefined) push('activity_due_at', patch.activityDueAt);
    if (patch.lastError !== undefined) push('last_error', patch.lastError);

    if (sets.length === 0) return;
    push('updated_at', Date.now());
    params.push(uid);

    this.db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE uid = ?`).run(...params);
  }

  deleteAccount(uid: string): boolean {
    const res = this.db.prepare('DELETE FROM accounts WHERE uid = ?').run(uid);
    this.db.prepare('DELETE FROM usage_daily WHERE uid = ?').run(uid);
    return Number(res.changes) > 0;
  }

  toAccountView(acc: AccountInternal, usageBrief: AccountUsageBrief | null): AccountView {
    const now = Date.now();
    const effectiveStatus: AccountStatus =
      acc.status === 'expired'
        ? 'expired'
        : acc.cooldownUntil && acc.cooldownUntil > now
          ? 'cooling'
          : acc.status === 'cooling'
            ? 'ok'
            : acc.status;

    return {
      uid: acc.uid,
      nickname: acc.nickname,
      avatar: acc.avatar,
      source: acc.source,
      realm: acc.realm,
      status: effectiveStatus,
      hasRefresh: Boolean(acc.refreshToken),
      expiresAt: acc.expiresAt,
      refreshExpiresAt: acc.refreshExpiresAt,
      cooldownUntil: acc.cooldownUntil && acc.cooldownUntil > now ? acc.cooldownUntil : null,
      cooldownReason: acc.cooldownUntil && acc.cooldownUntil > now ? acc.cooldownReason : null,
      enabledForGateway: acc.enabledForGateway,
      usage: acc.usage,
      today: acc.today,
      buddy: acc.buddy,
      streak: acc.streak,
      heatmap: acc.heatmap,
      tasks: acc.tasks,
      usageStats: usageBrief,
      lastSyncAt: acc.lastSyncAt,
      taskDueAt: acc.taskDueAt,
      checkinDueAt: acc.checkinDueAt,
      activityDueAt: acc.activityDueAt,
      lastError: acc.lastError,
    };
  }

  listAccountViews(): AccountView[] {
    const internals = this.listAccountsInternal();
    const today = bjToday();
    const fromDay = addDaysStr(today, -29);
    const briefMap = this.getAccountUsageBriefMap(fromDay, today);
    return internals.map((a) => {
      const brief = briefMap.get(a.uid) ?? (a.usageSyncedAt != null ? { today: 0, total: 0, spanDays: 30 } : null);
      return this.toAccountView(a, brief);
    });
  }

  // ==================== Daily Usage ====================

  saveDailyUsage(uid: string, days: Record<string, DailyUsageDay>, fromDay?: string, toDay?: string): void {
    const now = Date.now();
    if (fromDay && toDay) {
      this.db
        .prepare('DELETE FROM usage_daily WHERE uid = ? AND day_bj >= ? AND day_bj <= ?')
        .run(uid, fromDay, toDay);
    }
    const stmt = this.db.prepare(
      `INSERT INTO usage_daily (uid, day_bj, credit, req_count, models_json, clients_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uid, day_bj) DO UPDATE SET
         credit = excluded.credit,
         req_count = excluded.req_count,
         models_json = excluded.models_json,
         clients_json = excluded.clients_json,
         updated_at = excluded.updated_at`,
    );
    for (const [day, d] of Object.entries(days)) {
      stmt.run(uid, day, d.credit, d.count, JSON.stringify(d.models), JSON.stringify(d.clients), now);
    }
    this.db.prepare('UPDATE accounts SET usage_synced_at = ? WHERE uid = ?').run(now, uid);
  }

  getAccountUsageBriefMap(fromDay: string, toDay: string): Map<string, AccountUsageBrief> {
    const rows = this.db
      .prepare(
        `SELECT uid, day_bj, credit FROM usage_daily
         WHERE day_bj >= ? AND day_bj <= ?`,
      )
      .all(fromDay, toDay) as Record<string, unknown>[];

    const map = new Map<string, AccountUsageBrief>();
    for (const raw of rows) {
      const uid = String(raw.uid);
      const day = String(raw.day_bj);
      const credit = Number(raw.credit) || 0;
      let cur = map.get(uid);
      if (!cur) {
        cur = { today: 0, total: 0, spanDays: 30 };
        map.set(uid, cur);
      }
      cur.total += credit;
      if (day === toDay) cur.today += credit;
    }
    for (const b of map.values()) {
      b.today = roundCredit(b.today);
      b.total = roundCredit(b.total);
    }
    return map;
  }

  getUsageReport(spanDays = 30): UsageReportResponse {
    const today = bjToday();
    const fromDay = addDaysStr(today, -(spanDays - 1));
    const accounts = this.listAccountsInternal();

    const rows = this.db
      .prepare('SELECT * FROM usage_daily WHERE day_bj >= ? AND day_bj <= ?')
      .all(fromDay, today) as Record<string, unknown>[];

    const byUid = new Map<string, { days: Record<string, DailyUsageDay>; updatedAt: number }>();
    for (const raw of rows) {
      const uid = String(raw.uid);
      const day = String(raw.day_bj);
      let entry = byUid.get(uid);
      if (!entry) {
        entry = { days: {}, updatedAt: 0 };
        byUid.set(uid, entry);
      }
      const updatedAt = Number(raw.updated_at) || 0;
      if (updatedAt > entry.updatedAt) entry.updatedAt = updatedAt;
      entry.days[day] = {
        credit: Number(raw.credit) || 0,
        count: Number(raw.req_count) || 0,
        models: parseJson<Record<string, DailyUsageBucket>>(raw.models_json, {}),
        clients: parseJson<Record<string, DailyUsageBucket>>(raw.clients_json, {}),
      };
    }

    const accountReports: AccountUsageReport[] = [];
    const mergedDays: Record<string, DailyUsageDay> = {};
    let mergedUpdated = 0;
    let anySynced = false;

    for (const acc of accounts) {
      const rec = byUid.get(acc.uid);
      const hasRows = Boolean(rec && Object.keys(rec.days).length > 0);
      if (!hasRows && acc.usageSyncedAt == null) {
        accountReports.push({ uid: acc.uid, nickname: acc.nickname, stats: null, summary: null });
        continue;
      }
      anySynced = true;
      const updatedAt = Math.max(rec?.updatedAt ?? 0, acc.usageSyncedAt ?? 0);
      const days = rec?.days ?? {};
      if (updatedAt > mergedUpdated) mergedUpdated = updatedAt;
      const stats: DailyUsageStats = {
        from: fromDay,
        to: today,
        updatedAt,
        days,
      };
      accountReports.push({
        uid: acc.uid,
        nickname: acc.nickname,
        stats,
        summary: computeUsageSummary(stats, today),
      });

      for (const [day, d] of Object.entries(days)) {
        let md = mergedDays[day];
        if (!md) {
          md = { credit: 0, count: 0, models: {}, clients: {} };
          mergedDays[day] = md;
        }
        md.credit += d.credit;
        md.count += d.count;
        mergeBuckets(md.models, d.models);
        mergeBuckets(md.clients, d.clients);
      }
    }

    const hasMerged = anySynced || Object.keys(mergedDays).length > 0;
    const mergedStats: DailyUsageStats | null = hasMerged
      ? { from: fromDay, to: today, updatedAt: mergedUpdated, days: mergedDays }
      : null;

    return {
      today,
      merged: {
        stats: mergedStats,
        summary: mergedStats ? computeUsageSummary(mergedStats, today) : null,
      },
      accounts: accountReports,
    };
  }

  // ==================== Execution Logs ====================

  addExecutionLog(entry: {
    uid?: string | null;
    nickname?: string | null;
    category: LogCategory;
    action: string;
    status: LogStatus;
    creditDelta?: number;
    summary: string;
    detail?: unknown;
    durationMs?: number;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO execution_logs (uid, nickname, category, action, status, credit_delta, summary, detail_json, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.uid ?? null,
        entry.nickname ?? null,
        entry.category,
        entry.action,
        entry.status,
        entry.creditDelta ?? 0,
        entry.summary,
        entry.detail !== undefined ? JSON.stringify(entry.detail) : null,
        entry.durationMs ?? 0,
        Date.now(),
      );
    return Number(res.lastInsertRowid);
  }

  listExecutionLogs(filter?: {
    uid?: string;
    category?: string;
    status?: string;
    limit?: number;
  }): ExecutionLogItem[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.uid) {
      where.push('uid = ?');
      params.push(filter.uid);
    }
    if (filter?.category) {
      where.push('category = ?');
      params.push(filter.category);
    }
    if (filter?.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    const limit = Math.min(Math.max(filter?.limit ?? 100, 1), 500);
    const sql = `SELECT * FROM execution_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((raw) => {
      const r = { ...raw };
      return {
        id: Number(r.id),
        uid: r.uid != null ? String(r.uid) : null,
        nickname: r.nickname != null ? String(r.nickname) : null,
        category: String(r.category) as LogCategory,
        action: String(r.action),
        status: String(r.status) as LogStatus,
        creditDelta: Number(r.credit_delta) || 0,
        summary: String(r.summary),
        detail: parseJson<unknown>(r.detail_json, null),
        durationMs: Number(r.duration_ms) || 0,
        createdAt: Number(r.created_at),
      };
    });
  }

  // ==================== Gateway Keys & Logs ====================

  createGatewayKey(input: {
    name: string;
    rateLimitRpm?: number;
    allowedModels?: string[];
  }): GatewayKeyCreateResponse {
    const { plaintext, prefix, hash } = generateApiKey();
    const id = crypto.randomUUID();
    const now = Date.now();
    const rpm = Math.max(1, input.rateLimitRpm ?? 60);
    const models = input.allowedModels ?? [];

    this.db
      .prepare(
        `INSERT INTO gateway_keys (id, name, key_prefix, key_hash, enabled, rate_limit_rpm, allowed_models_json, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(id, input.name.trim(), prefix, hash, rpm, JSON.stringify(models), now);

    return {
      key: {
        id,
        name: input.name.trim(),
        keyPrefix: prefix,
        enabled: true,
        rateLimitRpm: rpm,
        allowedModels: models,
        totalRequests: 0,
        totalTokens: 0,
        lastUsedAt: null,
        createdAt: now,
      },
      plaintextKey: plaintext,
    };
  }

  listGatewayKeys(): GatewayKeyView[] {
    const rows = this.db.prepare('SELECT * FROM gateway_keys ORDER BY created_at DESC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((raw) => this.mapGatewayKey(raw));
  }

  private mapGatewayKey(raw: Record<string, unknown>): GatewayKeyView {
    const r = { ...raw };
    return {
      id: String(r.id),
      name: String(r.name),
      keyPrefix: String(r.key_prefix),
      enabled: Number(r.enabled) === 1,
      rateLimitRpm: Number(r.rate_limit_rpm) || 60,
      allowedModels: parseJson<string[]>(r.allowed_models_json, []),
      totalRequests: Number(r.total_requests) || 0,
      totalTokens: Number(r.total_tokens) || 0,
      lastUsedAt: r.last_used_at != null ? Number(r.last_used_at) : null,
      createdAt: Number(r.created_at),
    };
  }

  findGatewayKeyByToken(plaintextToken: string): GatewayKeyView | null {
    const hash = sha256Hex(plaintextToken);
    const row = this.db.prepare('SELECT * FROM gateway_keys WHERE key_hash = ?').get(hash) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapGatewayKey(row) : null;
  }

  updateGatewayKey(
    id: string,
    patch: Partial<{ name: string; enabled: boolean; rateLimitRpm: number; allowedModels: string[] }>,
  ): boolean {
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(patch.name.trim());
    }
    if (patch.enabled !== undefined) {
      sets.push('enabled = ?');
      params.push(patch.enabled ? 1 : 0);
    }
    if (patch.rateLimitRpm !== undefined) {
      sets.push('rate_limit_rpm = ?');
      params.push(Math.max(1, patch.rateLimitRpm));
    }
    if (patch.allowedModels !== undefined) {
      sets.push('allowed_models_json = ?');
      params.push(JSON.stringify(patch.allowedModels));
    }
    if (sets.length === 0) return false;
    params.push(id);
    const res = this.db.prepare(`UPDATE gateway_keys SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return Number(res.changes) > 0;
  }

  deleteGatewayKey(id: string): boolean {
    const res = this.db.prepare('DELETE FROM gateway_keys WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  recordGatewayCall(entry: {
    apiKeyId?: string | null;
    apiKeyName?: string | null;
    accountUid?: string | null;
    model: string;
    stream: boolean;
    statusCode: number;
    errorKind?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    latencyMs: number;
    errorMessage?: string | null;
  }): void {
    const now = Date.now();
    const pTokens = entry.promptTokens ?? 0;
    const cTokens = entry.completionTokens ?? 0;
    this.db
      .prepare(
        `INSERT INTO gateway_logs (api_key_id, api_key_name, account_uid, model, stream, status_code, error_kind, prompt_tokens, completion_tokens, latency_ms, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.apiKeyId ?? null,
        entry.apiKeyName ?? null,
        entry.accountUid ?? null,
        entry.model,
        entry.stream ? 1 : 0,
        entry.statusCode,
        entry.errorKind ?? null,
        pTokens,
        cTokens,
        entry.latencyMs,
        entry.errorMessage ?? null,
        now,
      );

    if (entry.apiKeyId) {
      this.db
        .prepare(
          `UPDATE gateway_keys
           SET total_requests = total_requests + 1,
               total_tokens = total_tokens + ?,
               last_used_at = ?
           WHERE id = ?`,
        )
        .run(pTokens + cTokens, now, entry.apiKeyId);
    }
  }

  listGatewayLogs(limit = 100): GatewayLogItem[] {
    const rows = this.db
      .prepare('SELECT * FROM gateway_logs ORDER BY id DESC LIMIT ?')
      .all(Math.min(Math.max(limit, 1), 500)) as Record<string, unknown>[];
    return rows.map((raw) => {
      const r = { ...raw };
      return {
        id: Number(r.id),
        apiKeyId: r.api_key_id != null ? String(r.api_key_id) : null,
        apiKeyName: r.api_key_name != null ? String(r.api_key_name) : null,
        accountUid: r.account_uid != null ? String(r.account_uid) : null,
        model: String(r.model),
        stream: Number(r.stream) === 1,
        statusCode: Number(r.status_code),
        errorKind: r.error_kind != null ? String(r.error_kind) : null,
        promptTokens: Number(r.prompt_tokens) || 0,
        completionTokens: Number(r.completion_tokens) || 0,
        latencyMs: Number(r.latency_ms) || 0,
        errorMessage: r.error_message != null ? String(r.error_message) : null,
        createdAt: Number(r.created_at),
      };
    });
  }

  getGateway24hStats(): { totalRequests24h: number; successRate24h: number } {
    const since = Date.now() - 24 * 3600 * 1000;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status_code >= 200 AND status_code < 400 THEN 1 ELSE 0 END) AS ok
         FROM gateway_logs WHERE created_at >= ?`,
      )
      .get(since) as { total: number; ok: number | null } | undefined;
    const total = Number(row?.total ?? 0);
    const ok = Number(row?.ok ?? 0);
    return {
      totalRequests24h: total,
      successRate24h: total > 0 ? Math.round((ok / total) * 1000) / 10 : 100,
    };
  }

  // ==================== Notify Channels ====================

  listNotifyChannelsInternal(): NotifyChannelInternal[] {
    const rows = this.db.prepare('SELECT * FROM notify_channels ORDER BY created_at DESC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((raw) => this.mapNotifyChannel(raw));
  }

  getNotifyChannelInternal(id: string): NotifyChannelInternal | null {
    const row = this.db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapNotifyChannel(row) : null;
  }

  private mapNotifyChannel(raw: Record<string, unknown>): NotifyChannelInternal {
    const r = { ...raw };
    const cfgJson = r.config_enc ? this.crypto.decrypt(String(r.config_enc)) : '{}';
    return {
      id: String(r.id),
      type: String(r.type) as NotifyChannelType,
      name: String(r.name),
      enabled: Number(r.enabled) === 1,
      config: parseJson<NotifyChannelSecretConfig>(cfgJson, {}),
      events: parseJson<NotifyEventType[]>(r.events_json, []),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  toNotifyChannelView(ch: NotifyChannelInternal): NotifyChannelView {
    const masked: NotifyChannelConfigMasked = {
      webhookUrl: ch.config.webhookUrl ? maskUrl(ch.config.webhookUrl) : undefined,
      hasSecret: Boolean(ch.config.secret),
      botTokenMasked: ch.config.botToken ? maskSecret(ch.config.botToken) : undefined,
      chatId: ch.config.chatId,
      headers: ch.config.headers ? Object.fromEntries(Object.keys(ch.config.headers).map((k) => [k, '***'])) : undefined,
    };
    return {
      id: ch.id,
      type: ch.type,
      name: ch.name,
      enabled: ch.enabled,
      config: masked,
      events: ch.events,
      createdAt: ch.createdAt,
      updatedAt: ch.updatedAt,
    };
  }

  createNotifyChannel(input: {
    type: NotifyChannelType;
    name: string;
    enabled?: boolean;
    config: NotifyChannelSecretConfig;
    events: NotifyEventType[];
  }): NotifyChannelView {
    const id = crypto.randomUUID();
    const now = Date.now();
    const enc = this.crypto.encrypt(JSON.stringify(input.config));
    this.db
      .prepare(
        `INSERT INTO notify_channels (id, type, name, enabled, config_enc, events_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.type, input.name.trim(), input.enabled === false ? 0 : 1, enc, JSON.stringify(input.events), now, now);

    return this.toNotifyChannelView(this.getNotifyChannelInternal(id)!);
  }

  updateNotifyChannel(
    id: string,
    patch: Partial<{
      name: string;
      enabled: boolean;
      config: NotifyChannelSecretConfig;
      events: NotifyEventType[];
    }>,
  ): NotifyChannelView | null {
    const cur = this.getNotifyChannelInternal(id);
    if (!cur) return null;
    const nextConfig: NotifyChannelSecretConfig = patch.config
      ? {
          ...cur.config,
          ...patch.config,
          // Keep existing secrets if incoming fields are blank
          secret: patch.config.secret ? patch.config.secret : cur.config.secret,
          botToken: patch.config.botToken ? patch.config.botToken : cur.config.botToken,
          webhookUrl: patch.config.webhookUrl ? patch.config.webhookUrl : cur.config.webhookUrl,
        }
      : cur.config;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE notify_channels SET name = ?, enabled = ?, config_enc = ?, events_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : cur.name,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
        this.crypto.encrypt(JSON.stringify(nextConfig)),
        JSON.stringify(patch.events ?? cur.events),
        now,
        id,
      );
    return this.toNotifyChannelView(this.getNotifyChannelInternal(id)!);
  }

  deleteNotifyChannel(id: string): boolean {
    const res = this.db.prepare('DELETE FROM notify_channels WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  shouldSendDedup(dedupKey: string, ttlMs: number): boolean {
    const now = Date.now();
    const row = this.db.prepare('SELECT sent_at FROM notify_dedup WHERE dedup_key = ?').get(dedupKey) as
      | { sent_at: number }
      | undefined;
    if (row && now - Number(row.sent_at) < ttlMs) return false;
    this.db
      .prepare('INSERT INTO notify_dedup (dedup_key, sent_at) VALUES (?, ?) ON CONFLICT(dedup_key) DO UPDATE SET sent_at = excluded.sent_at')
      .run(dedupKey, now);
    return true;
  }
}

function mergeBuckets(target: Record<string, DailyUsageBucket>, src: Record<string, DailyUsageBucket>): void {
  for (const [k, b] of Object.entries(src)) {
    let cur = target[k];
    if (!cur) {
      cur = { credit: 0, count: 0 };
      target[k] = cur;
    }
    cur.credit += Number(b.credit) || 0;
    cur.count += Number(b.count) || 0;
  }
}

function roundCredit(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  return Math.abs(v) < 0.1 ? Math.round(v * 10000) / 10000 : Math.round(v * 100) / 100;
}

export function computeUsageSummary(stats: DailyUsageStats, today: string): UsageSummaryMetrics {
  let total = 0;
  let peak = 0;
  let peakDay: string | null = null;
  let activeDays = 0;
  let count = 0;

  let cur = stats.from;
  let guard = 0;
  while (cur <= stats.to && guard++ < 400) {
    const v = stats.days[cur];
    if (v) {
      const c = Number(v.credit) || 0;
      const reqs = Number(v.count) || 0;
      total += c;
      count += reqs;
      if (c > 0 || reqs > 0) activeDays++;
      if (c > peak) {
        peak = c;
        peakDay = cur;
      }
    }
    cur = nextDayStr(cur);
  }

  const todayVal = Number(stats.days[today]?.credit) || 0;
  const avg = activeDays > 0 ? total / activeDays : 0;

  return {
    today: roundCredit(todayVal),
    total: roundCredit(total),
    avg: roundCredit(avg),
    peak: roundCredit(peak),
    peakDay,
    activeDays,
    count,
  };
}

function maskSecret(s: string): string {
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function maskUrl(u: string): string {
  try {
    const parsed = new URL(u);
    const tail = parsed.pathname.length > 10 ? `...${parsed.pathname.slice(-6)}` : parsed.pathname;
    return `${parsed.origin}${tail}`;
  } catch {
    return maskSecret(u);
  }
}

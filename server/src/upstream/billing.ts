import type { DailyUsageDay, PackageItem, UsageBalance } from '@wb/shared';
import { addDaysStr, bjClock, bjToday, parseBjDay } from '../utils/time.js';
import type { WorkBuddyHttp } from './http.js';
import type { UpstreamCredentials } from './types.js';

const PATH_SUMMARY = '/billing/meter/get-user-resource-summary';
const PATH_PAID = '/billing/meter/get-user-resource-paid-packages';
const PATH_FREE = '/billing/meter/get-user-resource-free-packages';
const PATH_USAGE = '/billing/meter/get-user-request-usage';

function num(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function firstPositiveOrDefined(obj: Record<string, unknown>, keys: string[]): number | undefined {
  let seenZero = false;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
      const val = num(obj[k]);
      if (val > 0) return val;
      seenZero = true;
    }
  }
  return seenZero ? 0 : undefined;
}

function formatEpochMsBj(ms: number): string {
  const c = bjClock(ms);
  const sec = String(c.second).padStart(2, '0');
  return `${c.day} ${c.hhmm}:${sec}`;
}

interface ParsedPackageDetail {
  code: string;
  item: PackageItem;
}

function parsePackages(raw: unknown, isFree: boolean): ParsedPackageDetail[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null
      ? ((raw as Record<string, unknown>).Accounts as unknown[]) ??
        ((raw as Record<string, unknown>).list as unknown[]) ??
        ((raw as Record<string, unknown>).packages as unknown[]) ??
        ((raw as Record<string, unknown>).items as unknown[]) ??
        ((raw as Record<string, unknown>).records as unknown[]) ??
        []
      : [];

  const out: ParsedPackageDetail[] = [];
  for (const rawItem of list) {
    if (typeof rawItem !== 'object' || rawItem === null) continue;
    const obj = rawItem as Record<string, unknown>;
    const code = String(obj.PackageCode ?? obj.package_code ?? obj.packageCode ?? '');
    const name = String(
      obj.PackageName ??
        obj.package_name ??
        obj.packageName ??
        obj.SubProductName ??
        obj.name ??
        (isFree ? '免费积分包' : '积分套餐'),
    );

    const sizeVal =
      firstPositiveOrDefined(obj, [
        'CycleCapacitySizePrecise',
        'CycleCapacitySize',
        'CapacitySizePrecise',
        'CapacitySize',
        'PackageCapacitySize',
        'total',
        'size',
        'capacity',
        'original_credit',
      ]) ?? 0;

    const remainExplicit = firstPositiveOrDefined(obj, [
      'CycleCapacityRemainPrecise',
      'CycleCapacityRemain',
      'CapacityRemainPrecise',
      'CapacityRemain',
      'PackageCapacityRemain',
      'remain',
      'remaining',
      'available',
    ]);

    const used = num(obj.CycleCapacityUsed ?? obj.CapacityUsed ?? obj.PackageCapacityUsed ?? obj.used);
    const remain = remainExplicit !== undefined ? remainExplicit : Math.max(0, sizeVal - used);

    let expires = String(
      obj.ExpiredTime ?? obj.expired_time ?? obj.expires_at ?? obj.expire_time ?? obj.expires ?? '',
    ).trim();
    if (!expires) {
      const dedEnd = num(obj.DeductionEndTime ?? obj.deduction_end_time);
      if (dedEnd > 0) {
        expires = formatEpochMsBj(dedEnd);
      } else if (obj.CycleEndTime) {
        expires = String(obj.CycleEndTime).trim();
      }
    }

    out.push({
      code,
      item: {
        name,
        remain: Math.round(remain * 100) / 100,
        size: Math.round(sizeVal * 100) / 100,
        expires,
        isFree,
      },
    });
  }
  return out;
}

export class UpstreamBillingService {
  constructor(private readonly http: WorkBuddyHttp) {}

  async fetchResourceBalance(creds: UpstreamCredentials): Promise<UsageBalance> {
    const summary = await this.http.billingJson<Record<string, unknown>>(creds, 'POST', PATH_SUMMARY, {});

    let remain = 0;
    let total = 0;
    let hasSummaryTotals = false;
    const codes: string[] = [];

    const pkgs = Array.isArray(summary?.Packages) ? (summary.Packages as Record<string, unknown>[]) : [];
    if (pkgs.length > 0) {
      hasSummaryTotals = true;
      for (const p of pkgs) {
        if (p.PackageCode) codes.push(String(p.PackageCode));
        let r = num(p.CycleRemainCapacity ?? p.CycleCapacityRemain ?? p.remain);
        const s = num(p.CycleTotalCapacity ?? p.CycleCapacitySize ?? p.total);
        if (r < 0) r = 0;
        if (s > 0 && r > s) r = s;
        remain += r;
        total += s;
      }
    } else if (summary) {
      const sRemain = num(
        summary.CycleCapacityRemain ??
          summary.PackageCapacityRemain ??
          summary.totalRemain ??
          summary.remain ??
          summary.availableCredit ??
          summary.TotalCredits,
      );
      const sTotal = num(
        summary.CycleCapacitySize ??
          summary.PackageCapacitySize ??
          summary.totalCapacity ??
          summary.total ??
          summary.totalCredit ??
          summary.TotalCredits,
      );
      const sUsed = num(summary.CycleCapacityUsed ?? summary.used);
      if (sRemain > 0 || sTotal > 0) {
        hasSummaryTotals = true;
        total = sTotal;
        remain = sRemain > 0 || sTotal === 0 ? sRemain : Math.max(0, sTotal - sUsed);
      }
    }

    const today = bjToday();
    const paidBody =
      codes.length > 0
        ? { PageNumber: 1, PageSize: 200, PackageCodes: codes, Status: [0, 3], NeedRenewInfo: true }
        : {};
    const freeBody =
      codes.length > 0
        ? {
            PageNumber: 1,
            PageSize: 200,
            PackageCodes: codes,
            Status: [0, 3],
            SlicePeriodStartTime: `${today} 00:00:00`,
            SlicePeriodEndTime: `${today} 23:59:59`,
          }
        : {};

    const [paidRes, freeRes] = await Promise.allSettled([
      this.http.billingJson<unknown>(creds, 'POST', PATH_PAID, paidBody),
      this.http.billingJson<unknown>(creds, 'POST', PATH_FREE, freeBody),
    ]);

    const parsedDetails: ParsedPackageDetail[] = [];
    if (paidRes.status === 'fulfilled') parsedDetails.push(...parsePackages(paidRes.value, false));
    if (freeRes.status === 'fulfilled') parsedDetails.push(...parsePackages(freeRes.value, true));

    // Deduplicate identical (code, expires) keeping the entry with larger remain
    const dedupMap = new Map<string, PackageItem>();
    for (const entry of parsedDetails) {
      const key = entry.code ? `${entry.code}|${entry.item.expires}` : `${entry.item.name}|${entry.item.expires}|${dedupMap.size}`;
      const prev = dedupMap.get(key);
      if (!prev || entry.item.remain > prev.remain) {
        dedupMap.set(key, entry.item);
      }
    }
    const items = Array.from(dedupMap.values());

    const active = items
      .filter((i) => i.remain > 0)
      .sort((a, b) => String(a.expires || '9999').localeCompare(String(b.expires || '9999')));

    if (!hasSummaryTotals && items.length > 0) {
      remain = items.reduce((acc, p) => acc + p.remain, 0);
      total = items.reduce((acc, p) => acc + p.size, 0);
    }

    return {
      remain: Math.round(remain * 100) / 100,
      total: Math.round(total * 100) / 100,
      activeCount: active.length,
      nextExpiry: active[0]?.expires || null,
      items,
    };
  }

  /**
   * Fetch request consumption records for the last `spanDays` Beijing days and bucket by Beijing day.
   */
  async fetchRequestUsage30d(
    creds: UpstreamCredentials,
    spanDays = 30,
  ): Promise<Record<string, DailyUsageDay>> {
    const today = bjToday();
    const fromDay = addDaysStr(today, -(spanDays - 1));
    const startTime = `${fromDay} 00:00:00`;
    const endTime = `${today} 23:59:59`;
    const days: Record<string, DailyUsageDay> = {};
    const seenRequestIds = new Set<string>();

    const pageSize = 100;
    let pageNum = 1;
    let totalFetched = 0;
    const maxPages = 50;

    while (pageNum <= maxPages) {
      const resp = await this.http.billingJson<Record<string, unknown>>(creds, 'POST', PATH_USAGE, {
        startTime,
        endTime,
        pageNum,
        pageSize,
      });
      const records: unknown[] = Array.isArray(resp)
        ? resp
        : (resp?.data as unknown[]) ??
          (resp?.records as unknown[]) ??
          (resp?.list as unknown[]) ??
          (resp?.items as unknown[]) ??
          [];

      if (!records.length) break;

      const totalCount = num(resp?.total);
      let reachedBeforeWindow = false;
      for (const raw of records) {
        if (typeof raw !== 'object' || raw === null) continue;
        const r = raw as Record<string, unknown>;
        const reqId = r.requestId != null ? String(r.requestId).trim() : '';
        if (reqId) {
          if (seenRequestIds.has(reqId)) continue;
          seenRequestIds.add(reqId);
        }

        const reqTime = String(r.requestTime ?? r.request_time ?? r.createdAt ?? r.created_at ?? '');
        const bjDay = parseBjDay(reqTime);
        if (!bjDay) continue;
        if (bjDay < fromDay) {
          reachedBeforeWindow = true;
          continue;
        }
        if (bjDay > today) continue;

        const credit = num(r.credit ?? r.deductCredit ?? r.deduct_credit ?? r.cost ?? r.usage);
        const model = String(r.model ?? r.modelName ?? r.model_name ?? 'unknown').trim() || 'unknown';
        const client =
          String(r.client ?? r.clientType ?? r.appType ?? r.platform ?? r.source ?? 'WorkBuddy').trim() ||
          'WorkBuddy';

        let dayEntry = days[bjDay];
        if (!dayEntry) {
          dayEntry = { credit: 0, count: 0, models: {}, clients: {} };
          days[bjDay] = dayEntry;
        }
        dayEntry.credit = Math.round((dayEntry.credit + credit) * 10000) / 10000;
        dayEntry.count += 1;

        if (!dayEntry.models[model]) dayEntry.models[model] = { credit: 0, count: 0 };
        dayEntry.models[model].credit = Math.round((dayEntry.models[model].credit + credit) * 10000) / 10000;
        dayEntry.models[model].count += 1;

        if (!dayEntry.clients[client]) dayEntry.clients[client] = { credit: 0, count: 0 };
        dayEntry.clients[client].credit = Math.round((dayEntry.clients[client].credit + credit) * 10000) / 10000;
        dayEntry.clients[client].count += 1;
      }

      totalFetched += records.length;
      if (reachedBeforeWindow || records.length < pageSize || (totalCount > 0 && totalFetched >= totalCount)) {
        break;
      }
      pageNum++;
    }

    return days;
  }
}

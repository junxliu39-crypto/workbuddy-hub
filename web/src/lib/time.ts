import type { AccountView } from '@wb/shared';

const BJ_TZ = 'Asia/Shanghai';
const bjFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: BJ_TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function bjClock(ts: number) {
  const p: Record<string, string> = {};
  for (const x of bjFmt.formatToParts(new Date(ts))) p[x.type] = x.value;
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    md: `${p.month}-${p.day}`,
    hhmm: `${p.hour}:${p.minute}`,
  };
}

export function fmtDate(ts: number | null | undefined): string {
  if (!ts) return '—';
  const { md, hhmm } = bjClock(ts);
  return `${md} ${hhmm}`;
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null) return '—';
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  if (num !== 0 && Math.abs(num) < 0.1) {
    return String(Math.round(num * 10000) / 10000);
  }
  return String(Math.round(num * 100) / 100);
}

export function daysLeft(ts: number | null | undefined): number | null {
  if (!ts) return null;
  return Math.ceil((ts - Date.now()) / 86400_000);
}

export function fmtExpiry(s: string | null | undefined): string {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return String(s || '—');
  const [, y, mo, d, hh, mm] = m;
  const head = Number(y) === new Date().getFullYear() ? `${mo}-${d}` : `${y}-${mo}-${d}`;
  return hh ? `${head} ${hh}:${mm}` : head;
}

export function clockSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function nextDayStr(d: string): string {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
}

export function nextActionText(acc: AccountView): string {
  const t = acc.today;
  const pendingCheckin = t.checkin === 'pending';
  const pendingActivity = acc.heatmap?.todayActive === false;

  let at: number | null = null;
  let kind = '';
  if (pendingActivity && acc.activityDueAt) {
    at = acc.activityDueAt;
    kind = 'activity';
  } else if (pendingCheckin) {
    at = acc.checkinDueAt || acc.taskDueAt;
    kind = 'checkin';
  } else {
    at = acc.taskDueAt;
  }

  if (!at || at - Date.now() <= 0) return '';
  const { day, hhmm } = bjClock(at);
  const when = day === bjClock(Date.now()).day ? hhmm : `明天 ${hhmm}`;
  if (kind === 'activity') return ` · 补活跃 ~${when}（北京）`;
  if (kind === 'checkin') return ` · 签到重试 ~${when}（北京）`;
  if (acc.buddy?.state === 'traveling') return ` · 旅行结束 ~${when}（北京）`;
  return ` · 下次 ${when}（北京）`;
}

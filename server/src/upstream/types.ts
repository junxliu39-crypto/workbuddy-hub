import type { AccountRealm } from '@wb/shared';

export interface UpstreamCredentials {
  uid: string;
  realm: AccountRealm;
  accessToken: string;
  nickname?: string;
  refreshToken?: string;
  deviceToken?: string;
}

export type UpstreamErrorKind =
  | 'auth_expired'
  | 'quota_exhausted'
  | 'rate_limited'
  | 'model_blocked'
  | 'content_blocked'
  | 'account_fault'
  | 'server_error'
  | 'client_error'
  | 'network_error';

export class UpstreamError extends Error {
  constructor(
    public readonly kind: UpstreamErrorKind,
    public readonly status: number,
    public readonly code: number,
    message: string,
    public readonly retryAfterMs: number = 0,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export interface UpstreamBases {
  cn: string;
  authCn: string;
  global: string;
}

export type FetchLike = typeof fetch;

const HARD_QUOTA_MARKERS = [
  'insufficient credit',
  'no credit',
  'credit exhausted',
  'credits exhausted',
  'out of credit',
  'quota exceeded',
  'quota exhaust',
  'payment required',
  'credit not enough',
  'not enough credit',
  '积分不足',
  '额度不足',
  '余额不足',
  '积分用完',
  '额度用尽',
  '没有积分',
];

const SOFT_RATE_MARKERS = [
  'rate limit',
  'rate-limiting',
  'rate-limited',
  'too many requests',
  'too many',
  'usage limit',
  '请求过于频繁',
  '限流',
];

const SESSION_DEAD_MARKERS = ['offline user session not found', '12153'];

const ACCOUNT_FAULT_MARKERS = [
  'request illegal',
  'trial not activated',
  'trial version is not yet activated',
];

const CONTENT_BLOCKED_MARKERS = [
  'content_policy_violation',
  'content moderation',
  'sensitive content',
  '安全审核',
  '内容违规',
];

export function parseRetryAfterMs(headers?: Headers): number {
  if (!headers) return 0;
  const msHeader = headers.get('retry-after-ms');
  if (msHeader && Number.isFinite(Number(msHeader))) {
    return Math.min(Math.max(Number(msHeader), 0), 2 * 3600 * 1000);
  }
  const secHeader = headers.get('retry-after');
  if (secHeader) {
    const num = Number(secHeader);
    if (Number.isFinite(num)) {
      return Math.min(Math.max(num * 1000, 0), 2 * 3600 * 1000);
    }
    const ts = Date.parse(secHeader);
    if (Number.isFinite(ts)) {
      return Math.min(Math.max(ts - Date.now(), 0), 2 * 3600 * 1000);
    }
  }
  return 0;
}

export function classifyUpstreamError(
  status: number,
  bodyText: string,
  headers?: Headers,
  bizCode = 0,
): UpstreamError {
  const lower = bodyText.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(headers);

  let parsedCode = bizCode;
  let parsedMsg = bodyText;
  try {
    const obj = JSON.parse(bodyText) as { code?: unknown; msg?: unknown; message?: unknown; error?: { message?: string; code?: unknown } };
    if (typeof obj.code === 'number') parsedCode = obj.code;
    if (typeof obj.msg === 'string' && obj.msg) parsedMsg = obj.msg;
    else if (typeof obj.message === 'string' && obj.message) parsedMsg = obj.message;
    else if (obj.error?.message) parsedMsg = obj.error.message;
  } catch {
    // plain text
  }

  if (status === 401 || SESSION_DEAD_MARKERS.some((m) => lower.includes(m)) || parsedCode === 12153) {
    return new UpstreamError('auth_expired', status, parsedCode, parsedMsg || 'Unauthorized / session expired', retryAfterMs);
  }

  if (status === 402 || HARD_QUOTA_MARKERS.some((m) => lower.includes(m))) {
    return new UpstreamError('quota_exhausted', status, parsedCode, parsedMsg || 'Quota exhausted', retryAfterMs);
  }

  if (ACCOUNT_FAULT_MARKERS.some((m) => lower.includes(m)) || parsedCode === 14017) {
    return new UpstreamError('account_fault', status, parsedCode, parsedMsg || 'Account fault', retryAfterMs);
  }

  if (
    status === 429 ||
    parsedCode === 6004 ||
    parsedCode === 14003 ||
    SOFT_RATE_MARKERS.some((m) => lower.includes(m))
  ) {
    return new UpstreamError('rate_limited', status, parsedCode, parsedMsg || 'Rate limited', retryAfterMs);
  }

  if (parsedCode === 11102 || parsedCode === 11158) {
    return new UpstreamError('model_blocked', status, parsedCode, parsedMsg || 'Model not available', retryAfterMs);
  }

  if (CONTENT_BLOCKED_MARKERS.some((m) => lower.includes(m))) {
    return new UpstreamError('content_blocked', status, parsedCode, parsedMsg || 'Content blocked', retryAfterMs);
  }

  if (status >= 500 || status === 0) {
    return new UpstreamError('server_error', status, parsedCode, parsedMsg || `Upstream server error (${status})`, retryAfterMs);
  }

  return new UpstreamError('client_error', status, parsedCode, parsedMsg || `Upstream error (${status})`, retryAfterMs);
}

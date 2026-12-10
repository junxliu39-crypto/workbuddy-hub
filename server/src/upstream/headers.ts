import crypto from 'node:crypto';
import type { AccountRealm } from '@wb/shared';
import type { UpstreamBases, UpstreamCredentials } from './types.js';

export const CLIENT_VER_CN = '5.11.3';
export const CLIENT_VER_GLOBAL = '5.11.7';
export const CLI_VER = '2.176.0';

export function resolveChatBase(realm: AccountRealm, bases: UpstreamBases): string {
  return realm === 'global' ? bases.global : bases.cn;
}

export function resolveBillingBase(realm: AccountRealm, bases: UpstreamBases): string {
  return realm === 'global' ? bases.global : bases.cn;
}

export function resolveWebBase(realm: AccountRealm, bases: UpstreamBases): string {
  return realm === 'global' ? bases.global : bases.cn;
}

export function resolveAuthBase(realm: AccountRealm, bases: UpstreamBases): string {
  return realm === 'global' ? bases.global : bases.authCn;
}

export function rpcUserAgent(realm: AccountRealm): string {
  if (realm === 'global') {
    return `workbuddy-ai/${CLIENT_VER_GLOBAL} workbuddy-ai/${CLIENT_VER_GLOBAL} CLI/${CLI_VER}`;
  }
  return `WorkBuddy/${CLIENT_VER_CN} WorkBuddy/${CLIENT_VER_CN} CLI/${CLI_VER}`;
}

export function originForRealm(realm: AccountRealm): string {
  return realm === 'global' ? 'https://www.workbuddy.ai' : 'https://www.workbuddy.cn';
}

export function buildBillingHeaders(creds: UpstreamCredentials): Record<string, string> {
  const isGlobal = creds.realm === 'global';
  const ver = isGlobal ? CLIENT_VER_GLOBAL : CLIENT_VER_CN;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.accessToken}`,
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'User-Agent': rpcUserAgent(creds.realm),
    'X-IDE-Version': ver,
    'X-Client-Version': ver,
    'X-Client-Platform': 'windows',
    'X-Client-Product': isGlobal ? 'workbuddy-ai' : 'WorkBuddy',
  };
  if (creds.deviceToken) headers['X-Device-Token'] = creds.deviceToken;
  return headers;
}

export function buildWebHeaders(creds: UpstreamCredentials, refererPath = '/'): Record<string, string> {
  const origin = originForRealm(creds.realm);
  return {
    ...buildBillingHeaders(creds),
    'x-client-platform': 'web',
    Origin: origin,
    Referer: `${origin}${refererPath}`,
  };
}

export function buildReportHeaders(creds: UpstreamCredentials): Record<string, string> {
  return {
    ...buildBillingHeaders(creds),
  };
}

export function buildChatHeaders(creds: UpstreamCredentials): Record<string, string> {
  const isGlobal = creds.realm === 'global';
  const ver = isGlobal ? CLIENT_VER_GLOBAL : CLIENT_VER_CN;
  const domain = isGlobal ? 'www.workbuddy.ai' : 'www.workbuddy.cn';
  const convId = crypto.randomUUID();
  const convReqId = crypto.randomBytes(16).toString('hex');
  const msgId = crypto.randomBytes(16).toString('hex');
  const traceId = crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');

  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.accessToken}`,
    Accept: 'text/event-stream, application/json',
    'Content-Type': 'application/json',
    'User-Agent': rpcUserAgent(creds.realm),
    'X-Product': 'SaaS',
    'X-Domain': domain,
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Version': ver,
    'X-Client-Version': ver,
    'X-Client-Platform': 'windows',
    'X-Client-Product': isGlobal ? 'workbuddy-ai' : 'WorkBuddy',
    'X-Conversation-ID': convId,
    'X-Conversation-Request-ID': convReqId,
    'X-Conversation-Message-ID': msgId,
    'X-Request-ID': msgId,
    'X-Trace-ID': traceId,
    'X-B3-TraceId': traceId,
    'X-B3-SpanId': spanId,
    'X-B3-Sampled': '1',
  };
  if (creds.uid) headers['X-User-Id'] = creds.uid;
  if (creds.deviceToken) headers['X-Device-Token'] = creds.deviceToken;
  return headers;
}

function deviceAuthBaseHeaders(realm: AccountRealm): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': rpcUserAgent(realm),
    'X-Product': 'SaaS',
    'X-Request-ID': crypto.randomBytes(16).toString('hex'),
  };
}

export function buildAuthStateHeaders(realm: AccountRealm): Record<string, string> {
  const originHost = realm === 'global' ? 'www.workbuddy.ai' : 'www.workbuddy.cn';
  return {
    ...deviceAuthBaseHeaders(realm),
    'Content-Type': 'application/json',
    'X-Domain': originHost,
    'X-Custom-Channel-Id': 'unknown',
    'X-No-User-Id': 'true',
    'X-No-Enterprise-Id': 'true',
    'X-No-Department-Info': 'true',
    'X-No-Authorization': 'true',
  };
}

export function buildAuthTokenHeaders(realm: AccountRealm): Record<string, string> {
  return {
    ...deviceAuthBaseHeaders(realm),
    'X-No-User-Id': 'true',
    'X-No-Enterprise-Id': 'true',
    'X-No-Department-Info': 'true',
    'X-No-Authorization': 'true',
  };
}

export function buildAuthAccountHeaders(realm: AccountRealm, accessToken: string): Record<string, string> {
  const originHost = realm === 'global' ? 'www.workbuddy.ai' : 'www.workbuddy.cn';
  const headers: Record<string, string> = {
    ...deviceAuthBaseHeaders(realm),
    'X-Domain': originHost,
    'X-No-User-Id': 'true',
    'X-No-Enterprise-Id': 'true',
    'X-No-Department-Info': 'true',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

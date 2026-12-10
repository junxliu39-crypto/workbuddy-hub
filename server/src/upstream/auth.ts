import crypto from 'node:crypto';
import QRCode from 'qrcode';
import type { AccountRealm } from '@wb/shared';
import {
  buildAuthAccountHeaders,
  buildAuthStateHeaders,
  buildAuthTokenHeaders,
  buildWebHeaders,
  CLIENT_VER_CN,
  CLIENT_VER_GLOBAL,
  resolveAuthBase,
  resolveWebBase,
} from './headers.js';
import type { WorkBuddyHttp } from './http.js';
import { type UpstreamCredentials, UpstreamError } from './types.js';

export interface DeviceLoginSession {
  id: string;
  realm: AccountRealm;
  state: string;
  authUrl: string;
  qrPng: Buffer;
  createdAt: number;
  status: 'pending' | 'scanned' | 'confirmed' | 'expired' | 'failed';
  processing?: boolean;
  lastPollMsg?: string;
  error?: string;
  result?: ConfirmedLoginResult;
}

export interface ConfirmedLoginResult {
  uid: string;
  nickname: string;
  avatar: string;
  realm: AccountRealm;
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
}

export const CODE_RETRY_FETCH_TOKEN = 11217;
export const CODE_RETRY_FETCH_ACCOUNT = 12151;
export const CODE_LICENSE_SEAT_LIMIT = 12005;
export const CODE_LICENSE_EXPIRED = 11212;
export const CODE_TRIAL_EXPIRED = 11216;

function isPendingLoginCode(code: number): boolean {
  return code === CODE_RETRY_FETCH_TOKEN || code === CODE_RETRY_FETCH_ACCOUNT;
}

function isFatalLoginCode(code: number): boolean {
  return code === CODE_LICENSE_SEAT_LIMIT || code === CODE_LICENSE_EXPIRED || code === CODE_TRIAL_EXPIRED;
}

export interface JwtMeta {
  uid: string;
  expiresAt: number | null;
  nickname?: string;
}

function cleanName(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  if (!s || s === 'null' || s === 'undefined') return '';
  return s;
}

export function parseJwtMeta(token: string): JwtMeta {
  const trimmed = token.trim().replace(/^Bearer\s+/i, '');
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new Error('Token 格式无效：必须是三段式 JWT（eyJ...）');
  }
  try {
    const payloadStr = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadStr) as Record<string, unknown>;
    const uidRaw = payload.uid ?? payload.userId ?? payload.user_id ?? payload.sub ?? payload.uin;
    const uid = cleanName(uidRaw);
    const exp = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
    const nickname = cleanName(payload.nickname) || cleanName(payload.name) || undefined;
    if (!uid) {
      throw new Error('JWT 中未包含 uid/sub 字段');
    }
    return { uid, expiresAt: exp, nickname };
  } catch (err) {
    if (err instanceof Error && err.message.includes('JWT')) throw err;
    throw new Error('Token 解析失败：无法读取 JWT 载荷');
  }
}

export class UpstreamAuthService {
  constructor(private readonly http: WorkBuddyHttp) {}

  async startDeviceLogin(realm: AccountRealm = 'cn'): Promise<{ state: string; authUrl: string; qrPng: Buffer }> {
    const authBase = resolveAuthBase(realm, this.http.bases);
    const isGlobal = realm === 'global';
    const platform = isGlobal ? 'workbuddy-ai' : 'workbuddy';
    const ver = isGlobal ? CLIENT_VER_GLOBAL : CLIENT_VER_CN;
    const url = `${authBase}/v2/plugin/auth/state?platform=${platform}`;
    const { envelope, raw } = await this.http.requestJsonEnvelope<Record<string, unknown>>(
      url,
      'POST',
      buildAuthStateHeaders(realm),
      {},
    );
    const data = (envelope.data ?? raw) as Record<string, unknown>;
    const state = String(data.state ?? '');
    let authUrl = String(data.authUrl ?? data.auth_url ?? data.url ?? '');
    if (!state || !authUrl) {
      throw new Error('上游未返回有效的授权 state 或 authUrl');
    }

    try {
      const parsed = new URL(authUrl);
      if (!parsed.searchParams.has('version')) {
        parsed.searchParams.set('version', ver);
      }
      if (!isGlobal && !parsed.searchParams.has('loginSessionId')) {
        parsed.searchParams.set('loginSessionId', crypto.randomUUID());
      }
      authUrl = parsed.toString();
    } catch {
      // keep raw authUrl if URL parsing fails
    }

    const qrPng = await QRCode.toBuffer(authUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#0b0e14', light: '#ffffff' },
    });
    return { state, authUrl, qrPng };
  }

  async pollDeviceLogin(
    realm: AccountRealm,
    state: string,
  ): Promise<{
    status: 'pending' | 'scanned' | 'confirmed' | 'expired' | 'failed';
    result?: ConfirmedLoginResult;
    error?: string;
    upstreamMsg?: string;
  }> {
    const authBase = resolveAuthBase(realm, this.http.bases);

    // 1. Poll /v2/plugin/auth/token
    const tokenUrl = `${authBase}/v2/plugin/auth/token?state=${encodeURIComponent(state)}`;
    const resp = await this.http.requestRaw(tokenUrl, {
      method: 'GET',
      headers: buildAuthTokenHeaders(realm),
    });
    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      return {
        status: 'pending',
        upstreamMsg: `http=${resp.status} non-json: ${text.slice(0, 80)}`,
      };
    }

    const code = typeof parsed.code === 'number' ? parsed.code : 0;
    const msg = String(parsed.msg ?? parsed.message ?? '');
    const lowerMsg = msg.toLowerCase();

    if (code === CODE_RETRY_FETCH_TOKEN) {
      return { status: 'pending', upstreamMsg: `code=${code} ${msg}` };
    }
    if (code === CODE_RETRY_FETCH_ACCOUNT) {
      return { status: 'scanned', upstreamMsg: `code=${code} ${msg}` };
    }
    if (isFatalLoginCode(code)) {
      return {
        status: 'failed',
        error: msg || `许可限制 (code=${code})`,
        upstreamMsg: `fatal code=${code} ${msg}`,
      };
    }
    if (lowerMsg.includes('expire') || msg.includes('过期') || lowerMsg.includes('invalid state') || lowerMsg.includes('not found')) {
      return {
        status: 'expired',
        error: msg || '二维码已过期，请刷新重试',
        upstreamMsg: `expired code=${code} ${msg}`,
      };
    }
    if (!resp.ok || (code !== 0 && code !== 200)) {
      return {
        status: 'pending',
        upstreamMsg: `retry code=${code} http=${resp.status} ${msg}`,
      };
    }

    const data = (parsed.data ?? parsed) as Record<string, unknown>;
    const accessToken = String(data.accessToken ?? data.access_token ?? '');
    if (!accessToken) {
      return { status: 'pending', upstreamMsg: 'empty accessToken' };
    }
    const refreshToken = String(data.refreshToken ?? data.refresh_token ?? '');
    const expiresIn = Number(data.expiresIn ?? data.expires_in ?? 0);
    const refreshExpiresIn = Number(data.refreshExpiresIn ?? data.refresh_expires_in ?? 0);

    let uid = cleanName(data.uid) || cleanName(data.userId);
    let nickname = cleanName(data.nickname) || cleanName(data.userName);
    let avatar = cleanName(data.avatar);
    let expiresAt: number | null = expiresIn > 0 ? Date.now() + expiresIn * 1000 : null;
    const refreshExpiresAt = refreshExpiresIn > 0 ? Date.now() + refreshExpiresIn * 1000 : null;

    // 2. Fetch account info from /v2/plugin/login/account
    try {
      const accUrl = `${authBase}/v2/plugin/login/account?state=${encodeURIComponent(state)}`;
      const accResp = await this.http.requestRaw(accUrl, {
        method: 'GET',
        headers: buildAuthAccountHeaders(realm, accessToken),
      });
      const accText = await accResp.text();
      if (accText) {
        const accJson = JSON.parse(accText) as Record<string, unknown>;
        const accCode = typeof accJson.code === 'number' ? accJson.code : 0;
        const accMsg = String(accJson.msg ?? accJson.message ?? '');
        if (isPendingLoginCode(accCode)) {
          return { status: 'scanned', upstreamMsg: `account pending code=${accCode} ${accMsg}` };
        }
        if (isFatalLoginCode(accCode)) {
          return {
            status: 'failed',
            error: accMsg || `账号许可受限 (code=${accCode})`,
            upstreamMsg: `account fatal code=${accCode} ${accMsg}`,
          };
        }
        if (accResp.ok && (accCode === 0 || accCode === 200)) {
          const accData = (accJson.data ?? accJson) as Record<string, unknown>;
          if (!uid) uid = cleanName(accData.uid);
          if (!nickname) nickname = cleanName(accData.nickname);
          if (!avatar) avatar = cleanName(accData.avatar);
        }
      }
    } catch {
      // fallback to JWT meta / profile
    }

    try {
      const meta = parseJwtMeta(accessToken);
      if (!uid) uid = meta.uid;
      if (!expiresAt && meta.expiresAt) expiresAt = meta.expiresAt;
      if (!nickname && meta.nickname) nickname = meta.nickname;
    } catch {
      // ignore if opaque token
    }

    if (uid && !nickname) {
      try {
        const profile = await this.fetchAccountProfile({ uid, realm, accessToken });
        nickname = profile.nickname;
        if (!avatar && profile.avatar) avatar = profile.avatar;
      } catch {
        // non-fatal
      }
    }

    if (!uid) {
      return { status: 'scanned', upstreamMsg: 'token received, awaiting uid from login/account' };
    }

    return {
      status: 'confirmed',
      result: {
        uid,
        nickname: nickname || `账号 ${uid.slice(-4)}`,
        avatar,
        realm,
        accessToken,
        refreshToken,
        expiresAt,
        refreshExpiresAt,
      },
    };
  }

  /**
   * Fetch nickname/avatar from /console/account. Intentionally discards PII (phoneNumber etc.).
   */
  async fetchAccountProfile(creds: UpstreamCredentials): Promise<{ uid: string; nickname: string; avatar?: string }> {
    const url = `${resolveWebBase(creds.realm, this.http.bases)}/console/account`;
    const { envelope, raw } = await this.http.requestJsonEnvelope<Record<string, unknown>>(
      url,
      'GET',
      buildWebHeaders(creds, '/profile/account-settings'),
    );
    const data = (envelope.data ?? raw) as Record<string, unknown>;
    const respUid = data.uid != null ? String(data.uid) : creds.uid;
    if (respUid && creds.uid && respUid !== creds.uid) {
      throw new UpstreamError('client_error', 400, 0, `Profile uid mismatch: ${respUid} != ${creds.uid}`);
    }
    const nickname = cleanName(data.nickname) || cleanName(data.nick_name) || cleanName(data.name);
    const avatar = cleanName(data.avatar) || undefined;
    return {
      uid: respUid || creds.uid,
      nickname: nickname || `账号 ${creds.uid.slice(-4)}`,
      avatar,
    };
  }
}

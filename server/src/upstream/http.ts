import { classifyUpstreamError, type FetchLike, type UpstreamBases, type UpstreamCredentials, UpstreamError } from './types.js';
import { buildBillingHeaders, resolveBillingBase, resolveChatBase, resolveWebBase } from './headers.js';

export interface HttpEnvelope<T = unknown> {
  code?: number;
  msg?: string;
  message?: string;
  data?: T;
}

export class WorkBuddyHttp {
  constructor(
    public readonly bases: UpstreamBases,
    public readonly fetchImpl: FetchLike = fetch,
    public readonly timeoutMs = 20_000,
  ) {}

  async requestRaw(
    url: string,
    init: RequestInit,
    timeoutMs: number = this.timeoutMs,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (init.signal) {
      init.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      throw new UpstreamError(
        'network_error',
        0,
        0,
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async requestJsonEnvelope<T = unknown>(
    url: string,
    method: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<{ envelope: HttpEnvelope<T>; raw: unknown; text: string }> {
    const init: RequestInit = {
      method,
      headers,
      body: method !== 'GET' && body !== undefined ? JSON.stringify(body) : undefined,
    };
    const resp = await this.requestRaw(url, init);
    const text = await resp.text();

    if (!resp.ok) {
      throw classifyUpstreamError(resp.status, text, resp.headers);
    }

    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new UpstreamError('server_error', resp.status, 0, `Invalid JSON response: ${text.slice(0, 120)}`);
    }

    const env = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as HttpEnvelope<T>;
    if (typeof env.code === 'number' && env.code !== 0) {
      throw classifyUpstreamError(resp.status, text, resp.headers, env.code);
    }
    return { envelope: env, raw: parsed, text };
  }

  async billingJson<T = unknown>(
    creds: UpstreamCredentials,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const url = `${resolveBillingBase(creds.realm, this.bases)}${path}`;
    const headers = { ...buildBillingHeaders(creds), ...extraHeaders };
    const { envelope, raw } = await this.requestJsonEnvelope<T>(url, method, headers, body);
    return (envelope.data !== undefined ? envelope.data : raw) as T;
  }

  async billingMeterRaw<T = unknown>(
    creds: UpstreamCredentials,
    paths: string[],
    method: string,
    body?: unknown,
  ): Promise<{ data: T; raw: unknown }> {
    let lastErr: unknown;
    for (const p of paths) {
      const url = `${resolveBillingBase(creds.realm, this.bases)}${p}`;
      try {
        const { envelope, raw } = await this.requestJsonEnvelope<T>(url, method, buildBillingHeaders(creds), body);
        return { data: (envelope.data !== undefined ? envelope.data : raw) as T, raw };
      } catch (err) {
        lastErr = err;
        if (err instanceof UpstreamError && err.status === 404) continue;
        throw err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new UpstreamError('client_error', 404, 0, 'Endpoint not found');
  }

  async growthJson<T = unknown>(
    creds: UpstreamCredentials,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const url = `${resolveChatBase(creds.realm, this.bases)}${path}`;
    const headers = { ...buildBillingHeaders(creds), ...extraHeaders };
    const { envelope, raw } = await this.requestJsonEnvelope<T>(url, method, headers, body);
    return (envelope.data !== undefined ? envelope.data : raw) as T;
  }

  async webJson<T = unknown>(
    creds: UpstreamCredentials,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const url = `${resolveWebBase(creds.realm, this.bases)}${path}`;
    const { envelope, raw } = await this.requestJsonEnvelope<T>(url, method, { ...buildBillingHeaders(creds), ...extraHeaders }, body);
    return (envelope.data !== undefined ? envelope.data : raw) as T;
  }
}

import crypto from 'node:crypto';
import {
  buildChatHeaders,
  CLIENT_VER_CN,
  CLIENT_VER_GLOBAL,
  resolveChatBase,
  rpcUserAgent,
} from './headers.js';
import type { WorkBuddyHttp } from './http.js';
import { classifyUpstreamError, type UpstreamCredentials } from './types.js';

export const DEFAULT_WORKBUDDY_MODELS = [
  'deepseek-v4.1-flash',
  'hy4flash-free',
  'hy4std',
  'hy4flash',
  'glm-5.4',
  'glm-5.3',
  'glm-5.3-flash',
  'glm-5.2',
  'minimax-m4',
  'kimi-k3.1-pro',
  'deepseek-v4-pro',
  'step-5',
  'mimo-v2.6-pro',
];

export function normalizeChatRequest(rawBody: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { ...rawBody };
  if (!body.agent) {
    body.agent = 'cli';
  }

  if (typeof body.stop === 'string') {
    body.stop = [body.stop];
  } else if (Array.isArray(body.stop) && body.stop.length === 0) {
    delete body.stop;
  }

  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map((msg) => {
      if (typeof msg !== 'object' || msg === null) return msg;
      const m = { ...(msg as Record<string, unknown>) };
      if (Array.isArray(m.content)) {
        const cleaned: unknown[] = [];
        for (const part of m.content) {
          if (typeof part !== 'object' || part === null) {
            cleaned.push(part);
            continue;
          }
          const p = { ...(part as Record<string, unknown>) };
          if (p.type === 'reasoning' || p.type === 'reasoning_text') {
            continue;
          }
          if (p.type === 'image_url' && typeof p.image_url === 'string' && p.image_url.length > 0) {
            p.image_url = { url: p.image_url };
          }
          cleaned.push(p);
        }
        m.content = cleaned;
      }
      return m;
    });
  }

  return body;
}

interface ModelCacheEntry {
  models: string[];
  fetchedAt: number;
}

const MODEL_CACHE_TTL_MS = 10 * 60_000;

export class UpstreamChatService {
  private readonly modelCache = new Map<string, ModelCacheEntry>();

  constructor(private readonly http: WorkBuddyHttp) {}

  async fetchModels(creds: UpstreamCredentials): Promise<string[]> {
    const cached = this.modelCache.get(creds.realm);
    if (cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
      return cached.models;
    }

    const base = resolveChatBase(creds.realm, this.http.bases);
    const isGlobal = creds.realm === 'global';
    const ver = isGlobal ? CLIENT_VER_GLOBAL : CLIENT_VER_CN;
    const domain = isGlobal ? 'www.workbuddy.ai' : 'www.workbuddy.cn';
    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.accessToken}`,
      Accept: 'application/json',
      'User-Agent': rpcUserAgent(creds.realm),
      'X-Product': 'SaaS',
      'X-Request-ID': crypto.randomBytes(16).toString('hex'),
      'X-Domain': domain,
      'X-IDE-Version': ver,
      'X-Client-Version': ver,
      'X-Client-Platform': 'windows',
      'X-Client-Product': isGlobal ? 'workbuddy-ai' : 'WorkBuddy',
    };
    if (creds.uid) headers['X-User-Id'] = creds.uid;

    try {
      const { envelope, raw } = await this.http.requestJsonEnvelope<Record<string, unknown>>(
        `${base}/v3/config`,
        'GET',
        headers,
      );
      const data = (envelope.data ?? raw) as Record<string, unknown>;
      const allModels = Array.isArray(data?.models) ? (data.models as Record<string, unknown>[]) : [];
      const modelMetaMap = new Map<string, Record<string, unknown>>();
      for (const m of allModels) {
        const id = String(m.id ?? '').trim();
        if (id) modelMetaMap.set(id, m);
      }

      const agents = Array.isArray(data?.agents) ? (data.agents as Record<string, unknown>[]) : [];
      const cliAgent = agents.find((a) => a.name === 'cli' || a.isDefault) || agents[0];
      const rawIds: string[] = Array.isArray(cliAgent?.models)
        ? cliAgent.models.map(String)
        : allModels.map((m) => String(m.id ?? ''));

      const filtered = rawIds.filter((id) => {
        if (!id || id === 'auto') return false;
        const meta = modelMetaMap.get(id);
        if (meta && meta.disabled === true) return false;
        const cat = String(meta?.category ?? '').toLowerCase();
        if (cat === 'image' || cat === 'video' || cat === 'audio' || cat === 'embedding') return false;
        return true;
      });

      const result = Array.from(new Set(filtered));
      if (result.length > 0) {
        this.modelCache.set(creds.realm, { models: result, fetchedAt: Date.now() });
        return result;
      }
    } catch {
      // fall through to default list
    }

    return DEFAULT_WORKBUDDY_MODELS;
  }

  async forwardChatCompletion(
    creds: UpstreamCredentials,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const normalized = normalizeChatRequest(body);
    const url = `${resolveChatBase(creds.realm, this.http.bases)}/v2/chat/completions`;
    const resp = await this.http.requestRaw(
      url,
      {
        method: 'POST',
        headers: buildChatHeaders(creds),
        body: JSON.stringify(normalized),
        signal,
      },
      180_000,
    );

    if (!resp.ok) {
      const errText = await resp.text();
      throw classifyUpstreamError(resp.status, errText, resp.headers);
    }

    return resp;
  }
}

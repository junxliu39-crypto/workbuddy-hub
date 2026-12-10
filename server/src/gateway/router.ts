import type { GatewayOverview, GatewayPoolAccount, GatewayRoutingStrategy } from '@wb/shared';
import type { AccountInternal, StoreRepository } from '../store/repositories.js';
import { DEFAULT_WORKBUDDY_MODELS, UpstreamError, type WorkBuddyClient } from '../upstream/index.js';

export class GatewayRouter {
  private rrIndex = 0;
  private readonly lastPickedAt = new Map<string, number>();
  private readonly rpmBuckets = new Map<string, number[]>();

  constructor(
    private readonly store: StoreRepository,
    private readonly client: WorkBuddyClient,
  ) {}

  checkKeyRateLimit(keyId: string, limitRpm: number): boolean {
    const now = Date.now();
    const windowStart = now - 60_000;
    const timestamps = (this.rpmBuckets.get(keyId) || []).filter((t) => t > windowStart);
    if (timestamps.length >= limitRpm) {
      this.rpmBuckets.set(keyId, timestamps);
      return false;
    }
    timestamps.push(now);
    this.rpmBuckets.set(keyId, timestamps);
    return true;
  }

  pickCandidates(strategy: GatewayRoutingStrategy, excludeUids: Set<string>): AccountInternal[] {
    const now = Date.now();
    const eligible = this.store.listAccountsInternal().filter((a) => {
      if (excludeUids.has(a.uid)) return false;
      if (!a.enabledForGateway) return false;
      if (a.status === 'expired') return false;
      if (a.cooldownUntil && a.cooldownUntil > now) return false;
      return Boolean(a.accessToken);
    });

    if (eligible.length <= 1) return eligible;

    if (strategy === 'balance_first') {
      return [...eligible].sort((a, b) => (b.usage.remain ?? 0) - (a.usage.remain ?? 0));
    }

    if (strategy === 'least_recently_used') {
      return [...eligible].sort(
        (a, b) => (this.lastPickedAt.get(a.uid) ?? 0) - (this.lastPickedAt.get(b.uid) ?? 0),
      );
    }

    // round_robin
    const start = this.rrIndex % eligible.length;
    this.rrIndex = (this.rrIndex + 1) % eligible.length;
    return [...eligible.slice(start), ...eligible.slice(0, start)];
  }

  private applyErrorPolicy(acc: AccountInternal, err: UpstreamError): boolean {
    const now = Date.now();
    if (err.kind === 'auth_expired') {
      this.store.updateAccountFields(acc.uid, {
        status: 'expired',
        lastError: err.message,
      });
      return true; // failover
    }
    if (err.kind === 'rate_limited') {
      const coolMs = err.retryAfterMs > 0 ? err.retryAfterMs : 60_000;
      this.store.updateAccountFields(acc.uid, {
        status: 'cooling',
        cooldownUntil: now + coolMs,
        cooldownReason: `限流冷却: ${err.message.slice(0, 80)}`,
      });
      return true;
    }
    if (err.kind === 'quota_exhausted') {
      this.store.updateAccountFields(acc.uid, {
        status: 'cooling',
        cooldownUntil: now + 30 * 60_000,
        cooldownReason: '余额/配额不足',
      });
      return true;
    }
    if (err.kind === 'account_fault') {
      this.store.updateAccountFields(acc.uid, {
        status: 'cooling',
        cooldownUntil: now + 10 * 60_000,
        cooldownReason: `账号受限: ${err.message.slice(0, 80)}`,
      });
      return true;
    }
    if (err.kind === 'server_error' || err.kind === 'network_error') {
      this.store.updateAccountFields(acc.uid, {
        status: 'cooling',
        cooldownUntil: now + 30_000,
        cooldownReason: `上游异常: ${err.message.slice(0, 80)}`,
      });
      return true;
    }
    // client_error / content_blocked / model_blocked -> do not penalize account
    return false;
  }

  async getAvailableModels(): Promise<string[]> {
    const settings = this.store.getSettings();
    const candidates = this.pickCandidates(settings.gatewayStrategy, new Set());
    if (!candidates.length) return DEFAULT_WORKBUDDY_MODELS;
    const acc = candidates[0];
    return this.client.chat.fetchModels({
      uid: acc.uid,
      realm: acc.realm,
      accessToken: acc.accessToken,
      refreshToken: acc.refreshToken,
      deviceToken: acc.deviceToken,
    });
  }

  async handleChatCompletion(params: {
    body: Record<string, unknown>;
    apiKeyId?: string | null;
    apiKeyName?: string | null;
    signal?: AbortSignal;
  }): Promise<Response> {
    const start = Date.now();
    const model = String(params.body.model || 'unknown');
    const stream = Boolean(params.body.stream);
    const settings = this.store.getSettings();

    const tried = new Set<string>();
    const maxAttempts = 3;
    let lastErr: UpstreamError | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const candidates = this.pickCandidates(settings.gatewayStrategy, tried);
      if (!candidates.length) break;
      const acc = candidates[0];
      tried.add(acc.uid);
      this.lastPickedAt.set(acc.uid, Date.now());

      try {
        const upstreamResp = await this.client.chat.forwardChatCompletion(
          {
            uid: acc.uid,
            realm: acc.realm,
            accessToken: acc.accessToken,
            refreshToken: acc.refreshToken,
            deviceToken: acc.deviceToken,
          },
          params.body,
          params.signal,
        );

        if (stream && upstreamResp.body) {
          return this.wrapSseResponse(upstreamResp, {
            apiKeyId: params.apiKeyId,
            apiKeyName: params.apiKeyName,
            accountUid: acc.uid,
            model,
            start,
          });
        }

        const rawText = await upstreamResp.text();
        let promptTokens = 0;
        let completionTokens = 0;
        try {
          const obj = JSON.parse(rawText) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
          promptTokens = Number(obj.usage?.prompt_tokens ?? 0) || 0;
          completionTokens = Number(obj.usage?.completion_tokens ?? 0) || 0;
        } catch {
          // ignore
        }

        this.store.recordGatewayCall({
          apiKeyId: params.apiKeyId,
          apiKeyName: params.apiKeyName,
          accountUid: acc.uid,
          model,
          stream: false,
          statusCode: upstreamResp.status,
          promptTokens,
          completionTokens,
          latencyMs: Date.now() - start,
        });

        return new Response(rawText, {
          status: upstreamResp.status,
          headers: { 'Content-Type': upstreamResp.headers.get('content-type') || 'application/json' },
        });
      } catch (err) {
        const uErr =
          err instanceof UpstreamError
            ? err
            : new UpstreamError('server_error', 502, 0, err instanceof Error ? err.message : String(err));
        lastErr = uErr;
        const canRetry = this.applyErrorPolicy(acc, uErr);
        if (!canRetry) {
          this.store.recordGatewayCall({
            apiKeyId: params.apiKeyId,
            apiKeyName: params.apiKeyName,
            accountUid: acc.uid,
            model,
            stream,
            statusCode: uErr.status || 400,
            errorKind: uErr.kind,
            latencyMs: Date.now() - start,
            errorMessage: uErr.message,
          });
          return Response.json(
            { error: { message: uErr.message, type: uErr.kind, code: uErr.code || null } },
            { status: uErr.status >= 400 && uErr.status < 600 ? uErr.status : 400 },
          );
        }
      }
    }

    const finalMsg = lastErr ? lastErr.message : '当前没有可用的健康账号（全部失效、禁用或冷却中）';
    const finalStatus = lastErr?.status && lastErr.status >= 400 ? lastErr.status : 503;
    this.store.recordGatewayCall({
      apiKeyId: params.apiKeyId,
      apiKeyName: params.apiKeyName,
      accountUid: null,
      model,
      stream,
      statusCode: finalStatus,
      errorKind: lastErr?.kind || 'no_available_account',
      latencyMs: Date.now() - start,
      errorMessage: finalMsg,
    });

    return Response.json(
      { error: { message: finalMsg, type: lastErr?.kind || 'service_unavailable' } },
      { status: finalStatus },
    );
  }

  private wrapSseResponse(
    upstreamResp: Response,
    meta: {
      apiKeyId?: string | null;
      apiKeyName?: string | null;
      accountUid: string;
      model: string;
      start: number;
    },
  ): Response {
    const store = this.store;
    const decoder = new TextDecoder();
    let buffer = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let recorded = false;

    const finalize = () => {
      if (recorded) return;
      recorded = true;
      store.recordGatewayCall({
        apiKeyId: meta.apiKeyId,
        apiKeyName: meta.apiKeyName,
        accountUid: meta.accountUid,
        model: meta.model,
        stream: true,
        statusCode: 200,
        promptTokens,
        completionTokens,
        latencyMs: Date.now() - meta.start,
      });
    };

    const transform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr) as {
              usage?: { prompt_tokens?: number; completion_tokens?: number };
            };
            if (parsed.usage) {
              if (typeof parsed.usage.prompt_tokens === 'number') promptTokens = parsed.usage.prompt_tokens;
              if (typeof parsed.usage.completion_tokens === 'number') completionTokens = parsed.usage.completion_tokens;
            }
          } catch {
            // ignore partial/non-json lines
          }
        }
      },
      flush() {
        finalize();
      },
    });

    const piped = upstreamResp.body!.pipeThrough(transform);
    return new Response(piped, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  async getOverview(): Promise<GatewayOverview> {
    const settings = this.store.getSettings();
    const views = this.store.listAccountViews();
    const now = Date.now();

    const pool: GatewayPoolAccount[] = views.map((a) => ({
      uid: a.uid,
      nickname: a.nickname,
      realm: a.realm,
      status: a.status,
      enabledForGateway: a.enabledForGateway,
      remain: a.usage.remain,
      cooldownUntil: a.cooldownUntil,
      cooldownReason: a.cooldownReason,
      expiresAt: a.expiresAt,
    }));

    const availableAccounts = pool.filter(
      (p) => p.enabledForGateway && p.status !== 'expired' && (!p.cooldownUntil || p.cooldownUntil <= now),
    ).length;
    const coolingAccounts = pool.filter((p) => p.cooldownUntil && p.cooldownUntil > now).length;
    const stats24h = this.store.getGateway24hStats();
    const models = await this.getAvailableModels().catch(() => DEFAULT_WORKBUDDY_MODELS);

    return {
      strategy: settings.gatewayStrategy,
      models,
      pool,
      stats: {
        availableAccounts,
        coolingAccounts,
        totalRequests24h: stats24h.totalRequests24h,
        successRate24h: stats24h.successRate24h,
      },
    };
  }
}

import crypto from 'node:crypto';
import type { NotifyEventType } from '@wb/shared';
import type { NotifyChannelInternal, StoreRepository } from '../store/repositories.js';
import type { FetchLike } from '../upstream/types.js';

export function buildDingTalkUrl(webhookUrl: string, secret?: string, timestampMs: number = Date.now()): string {
  if (!secret) return webhookUrl;
  const stringToSign = `${timestampMs}\n${secret}`;
  const hmac = crypto.createHmac('sha256', secret).update(stringToSign, 'utf8').digest('base64');
  const sign = encodeURIComponent(hmac);
  const sep = webhookUrl.includes('?') ? '&' : '?';
  return `${webhookUrl}${sep}timestamp=${timestampMs}&sign=${sign}`;
}

export class NotifyDispatcher {
  constructor(
    private readonly store: StoreRepository,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async sendToChannel(
    ch: NotifyChannelInternal,
    eventType: NotifyEventType | 'test',
    title: string,
    body: string,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      const { type, config } = ch;
      let targetUrl = config.webhookUrl || '';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(config.headers || {}),
      };
      let payload: unknown;

      if (type === 'wecom') {
        payload = {
          msgtype: 'markdown',
          markdown: { content: `### ${title}\n${body}` },
        };
      } else if (type === 'dingtalk') {
        targetUrl = buildDingTalkUrl(targetUrl, config.secret);
        payload = {
          msgtype: 'markdown',
          markdown: { title, text: `### ${title}\n${body}` },
        };
      } else if (type === 'feishu') {
        payload = {
          msg_type: 'text',
          content: { text: `${title}\n\n${body}` },
        };
      } else if (type === 'telegram') {
        if (!config.botToken || !config.chatId) {
          throw new Error('Telegram 配置缺少 botToken 或 chatId');
        }
        targetUrl = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
        payload = {
          chat_id: config.chatId,
          text: `${title}\n\n${body}`,
        };
      } else {
        payload = {
          event: eventType,
          title,
          body,
          timestamp: Date.now(),
        };
      }

      if (!targetUrl) {
        throw new Error('缺少通知目标 URL');
      }

      const resp = await this.fetchImpl(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}: ${text.slice(0, 160)}`);
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendTest(channelId: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const ch = this.store.getNotifyChannelInternal(channelId);
    if (!ch) throw new Error('通知渠道不存在');
    const res = await this.sendToChannel(
      ch,
      'test',
      'WorkBuddy Hub 测试通知',
      '这是一条来自 WorkBuddy Hub 的通道连通性测试消息。',
    );
    this.store.addExecutionLog({
      category: 'notify',
      action: `test:${ch.type}`,
      status: res.ok ? 'ok' : 'error',
      summary: res.ok ? `测试推送成功（${ch.name}）` : `测试推送失败（${ch.name}）：${res.error}`,
      durationMs: res.latencyMs,
    });
    return res;
  }

  async dispatchEvent(
    eventType: NotifyEventType,
    title: string,
    body: string,
    dedupKey?: string,
    dedupTtlMs = 12 * 3600 * 1000,
  ): Promise<void> {
    if (dedupKey && !this.store.shouldSendDedup(dedupKey, dedupTtlMs)) {
      return;
    }
    const channels = this.store
      .listNotifyChannelsInternal()
      .filter((c) => c.enabled && c.events.includes(eventType));

    for (const ch of channels) {
      const res = await this.sendToChannel(ch, eventType, title, body);
      this.store.addExecutionLog({
        category: 'notify',
        action: `${eventType}:${ch.type}`,
        status: res.ok ? 'ok' : 'error',
        summary: res.ok ? `已推送[${ch.name}]：${title}` : `推送失败[${ch.name}]：${res.error}`,
        durationMs: res.latencyMs,
      });
    }
  }
}

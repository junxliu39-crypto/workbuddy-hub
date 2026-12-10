import React, { useEffect, useState } from 'react';
import type {
  GatewayRoutingStrategy,
  NotifyChannelType,
  NotifyChannelView,
  NotifyEventType,
  SystemSettings,
} from '@wb/shared';
import { api } from '../lib/api';
import { useToast } from '../components/ToastProvider';

const ALL_EVENTS: { id: NotifyEventType; label: string }[] = [
  { id: 'expiry_warn', label: '凭据临期预警' },
  { id: 'auth_expired', label: '登录失效告警' },
  { id: 'streak_broken', label: '连登漏签提醒' },
  { id: 'checkin_failed', label: '签到失败告警' },
  { id: 'daily_summary', label: '每日汇总播报' },
];

interface SettingsViewProps {
  settings: SystemSettings;
  onRefreshState: () => Promise<void>;
}

export function SettingsView({ settings, onRefreshState }: SettingsViewProps) {
  const toast = useToast();
  const [form, setForm] = useState<SystemSettings>(settings);
  const [savingSettings, setSavingSettings] = useState(false);

  // Password form
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  // Notify channels
  const [channels, setChannels] = useState<NotifyChannelView[]>([]);
  const [chType, setChType] = useState<NotifyChannelType>('wecom');
  const [chName, setChName] = useState('');
  const [chWebhook, setChWebhook] = useState('');
  const [chSecret, setChSecret] = useState('');
  const [chBotToken, setChBotToken] = useState('');
  const [chChatId, setChChatId] = useState('');
  const [chEvents, setChEvents] = useState<NotifyEventType[]>([
    'expiry_warn',
    'auth_expired',
    'streak_broken',
    'daily_summary',
  ]);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const loadChannels = async () => {
    try {
      const r = await api<{ channels: NotifyChannelView[] }>('/api/notify/channels');
      setChannels(r.channels);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadChannels();
  }, []);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await api('/api/settings', { method: 'PATCH', body: JSON.stringify(form) });
      await onRefreshState();
      toast('系统设置已保存', 'ok');
    } catch (err) {
      toast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setSavingSettings(false);
    }
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!curPw || newPw.length < 4) return toast('新密码至少 4 位', 'err');
    setSavingPw(true);
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: curPw, newPassword: newPw }),
      });
      setCurPw('');
      setNewPw('');
      toast('管理员密码已更新', 'ok');
    } catch (err) {
      toast(`修改失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setSavingPw(false);
    }
  };

  const toggleEvent = (ev: NotifyEventType) => {
    setChEvents((prev) => (prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]));
  };

  const addChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chName.trim()) return toast('请输入渠道名称', 'err');
    try {
      await api('/api/notify/channels', {
        method: 'POST',
        body: JSON.stringify({
          type: chType,
          name: chName.trim(),
          enabled: true,
          config: {
            webhookUrl: chWebhook.trim() || undefined,
            secret: chSecret.trim() || undefined,
            botToken: chBotToken.trim() || undefined,
            chatId: chChatId.trim() || undefined,
          },
          events: chEvents,
        }),
      });
      setChName('');
      setChWebhook('');
      setChSecret('');
      setChBotToken('');
      setChChatId('');
      toast('通知渠道已添加', 'ok');
      await loadChannels();
    } catch (err) {
      toast(`添加失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  const testChannel = async (id: string) => {
    try {
      const r = await api<{ ok: boolean; latencyMs: number; error?: string }>(
        `/api/notify/channels/${encodeURIComponent(id)}/test`,
        { method: 'POST' },
      );
      toast(r.ok ? `测试消息发送成功 (${r.latencyMs} ms)` : `发送失败：${r.error}`, r.ok ? 'ok' : 'err');
    } catch (err) {
      toast(`测试失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  const toggleChannel = async (ch: NotifyChannelView) => {
    await api(`/api/notify/channels/${encodeURIComponent(ch.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !ch.enabled }),
    });
    await loadChannels();
  };

  const deleteChannel = async (id: string) => {
    await api(`/api/notify/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
    toast('已删除通知渠道', 'ok');
    await loadChannels();
  };

  const triggerDailySummary = async () => {
    await api('/api/scheduler/daily-summary', { method: 'POST' });
    toast('已触发每日汇总推送', 'ok');
  };

  return (
    <>
      <div className="panel-card">
        <div className="panel-head">
          <h2>调度与网关策略设置</h2>
          <button className="btn ghost sm" type="button" onClick={triggerDailySummary}>
            立即发送每日汇总
          </button>
        </div>
        <form onSubmit={saveSettings}>
          <div className="form-grid">
            <div className="field">
              <label>每日签到目标小时（北京时间 0-23）</label>
              <input
                className="input"
                type="number"
                min={0}
                max={23}
                value={form.checkinHourBj}
                onChange={(e) => setForm({ ...form, checkinHourBj: Number(e.target.value) })}
              />
            </div>
            <div className="field">
              <label>每日汇总推送小时（北京时间 0-23）</label>
              <input
                className="input"
                type="number"
                min={0}
                max={23}
                value={form.dailySummaryHourBj}
                onChange={(e) => setForm({ ...form, dailySummaryHourBj: Number(e.target.value) })}
              />
            </div>
            <div className="field">
              <label>凭据过期预警天数阈值</label>
              <input
                className="input"
                type="number"
                min={1}
                max={28}
                value={form.expiryWarnDays}
                onChange={(e) => setForm({ ...form, expiryWarnDays: Number(e.target.value) })}
              />
            </div>
            <div className="field">
              <label>OpenAI 网关选号策略</label>
              <select
                className="select"
                value={form.gatewayStrategy}
                onChange={(e) => setForm({ ...form, gatewayStrategy: e.target.value as GatewayRoutingStrategy })}
              >
                <option value="balance_first">余额优先 (balance_first)</option>
                <option value="round_robin">轮询 (round_robin)</option>
                <option value="least_recently_used">最少最近使用 (LRU)</option>
              </select>
            </div>
          </div>

          <div style={{ marginTop: 14, display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="switch">
              <input
                type="checkbox"
                checked={form.autoRun}
                onChange={(e) => setForm({ ...form, autoRun: e.target.checked })}
              />
              <span>开启自动调度（签到 / 喵喵旅行 / 活跃保底）</span>
            </label>
            <button className="btn primary" disabled={savingSettings} type="submit">
              {savingSettings ? '保存中…' : '保存配置'}
            </button>
          </div>
        </form>
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>消息推送渠道（企微 / 钉钉 / 飞书 / Telegram / Webhook）</h2>
        </div>

        <form onSubmit={addChannel} style={{ marginBottom: 18 }}>
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <div className="field">
              <label>渠道类型</label>
              <select
                className="select"
                value={chType}
                onChange={(e) => setChType(e.target.value as NotifyChannelType)}
              >
                <option value="wecom">企业微信机器人</option>
                <option value="dingtalk">钉钉机器人（支持加签）</option>
                <option value="feishu">飞书机器人</option>
                <option value="telegram">Telegram Bot</option>
                <option value="webhook">通用 Webhook</option>
              </select>
            </div>
            <div className="field">
              <label>渠道名称</label>
              <input
                className="input"
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                placeholder="例如：运维告警群"
              />
            </div>

            {chType === 'telegram' ? (
              <>
                <div className="field">
                  <label>Bot Token</label>
                  <input
                    className="input"
                    value={chBotToken}
                    onChange={(e) => setChBotToken(e.target.value)}
                    placeholder="123456:ABC-DEF..."
                  />
                </div>
                <div className="field">
                  <label>Chat ID</label>
                  <input
                    className="input"
                    value={chChatId}
                    onChange={(e) => setChChatId(e.target.value)}
                    placeholder="-100123456789"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label>Webhook URL</label>
                  <input
                    className="input"
                    value={chWebhook}
                    onChange={(e) => setChWebhook(e.target.value)}
                    placeholder="https://..."
                  />
                </div>
                {chType === 'dingtalk' && (
                  <div className="field">
                    <label>加签 Secret（可选）</label>
                    <input
                      className="input"
                      value={chSecret}
                      onChange={(e) => setChSecret(e.target.value)}
                      placeholder="SEC..."
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <span className="dim" style={{ fontSize: 12 }}>
              订阅事件：
            </span>
            {ALL_EVENTS.map((ev) => (
              <label key={ev.id} className="switch" style={{ padding: '4px 9px' }}>
                <input
                  type="checkbox"
                  checked={chEvents.includes(ev.id)}
                  onChange={() => toggleEvent(ev.id)}
                />
                <span>{ev.label}</span>
              </label>
            ))}
          </div>

          <button className="btn primary sm" type="submit">
            添加推送渠道
          </button>
        </form>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>订阅事件</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {channels.length === 0 ? (
                <tr>
                  <td colSpan={5} className="dim-2">
                    尚未配置推送渠道
                  </td>
                </tr>
              ) : (
                channels.map((ch) => (
                  <tr key={ch.id}>
                    <td>{ch.name}</td>
                    <td>
                      <span className="chip">{ch.type}</span>
                    </td>
                    <td className="dim">{ch.events.join(', ')}</td>
                    <td>
                      <span className={`chip ${ch.enabled ? 'ok' : 'err'}`}>{ch.enabled ? '启用' : '停用'}</span>
                    </td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button className="btn ghost xs" onClick={() => testChannel(ch.id)}>
                        测试推送
                      </button>
                      <button className="btn ghost xs" onClick={() => toggleChannel(ch)}>
                        {ch.enabled ? '停用' : '启用'}
                      </button>
                      <button className="btn ghost xs danger" onClick={() => deleteChannel(ch.id)}>
                        删除
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>修改管理员登录密码</h2>
        </div>
        <form onSubmit={changePassword} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field" style={{ flex: '1 1 200px' }}>
            <label>当前密码</label>
            <input
              className="input"
              type="password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
            />
          </div>
          <div className="field" style={{ flex: '1 1 200px' }}>
            <label>新密码（至少 4 位）</label>
            <input
              className="input"
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
            />
          </div>
          <button className="btn ghost" disabled={savingPw} type="submit">
            {savingPw ? '提交中…' : '修改密码'}
          </button>
        </form>
      </div>
    </>
  );
}

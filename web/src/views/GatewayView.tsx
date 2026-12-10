import React, { useEffect, useState } from 'react';
import type { GatewayKeyCreateResponse, GatewayKeyView, GatewayLogItem, GatewayOverview } from '@wb/shared';
import { api } from '../lib/api';
import { fmtDate, fmtNum } from '../lib/time';
import { useToast } from '../components/ToastProvider';

export function GatewayView() {
  const toast = useToast();
  const [overview, setOverview] = useState<GatewayOverview | null>(null);
  const [keys, setKeys] = useState<GatewayKeyView[]>([]);
  const [logs, setLogs] = useState<GatewayLogItem[]>([]);

  // Create key form
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyRpm, setNewKeyRpm] = useState(60);
  const [createdPlaintext, setCreatedPlaintext] = useState<string | null>(null);

  // Playground
  const [testModel, setTestModel] = useState('deepseek-v4.1-flash');
  const [testPrompt, setTestPrompt] = useState('你好，请用一句话自我介绍');
  const [testReply, setTestReply] = useState('');
  const [testing, setTesting] = useState(false);

  const loadAll = async () => {
    try {
      const [ov, ks, lg] = await Promise.all([
        api<GatewayOverview>('/api/gateway/overview'),
        api<{ keys: GatewayKeyView[] }>('/api/gateway/keys'),
        api<{ logs: GatewayLogItem[] }>('/api/gateway/logs?limit=50'),
      ]);
      setOverview(ov);
      setKeys(ks.keys);
      setLogs(lg.logs);
      if (ov.models.length && !ov.models.includes(testModel)) {
        setTestModel(ov.models[0]);
      }
    } catch (err) {
      toast(`加载网关信息失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const baseUrl = `${window.location.origin}/v1`;

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return toast('请输入 Key 名称', 'err');
    try {
      const res = await api<GatewayKeyCreateResponse>('/api/gateway/keys', {
        method: 'POST',
        body: JSON.stringify({ name: newKeyName.trim(), rateLimitRpm: newKeyRpm }),
      });
      setCreatedPlaintext(res.plaintextKey);
      setNewKeyName('');
      toast('API Key 已创建，请立即复制保存', 'ok');
      await loadAll();
    } catch (err) {
      toast(`创建失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  const toggleKey = async (k: GatewayKeyView) => {
    await api(`/api/gateway/keys/${encodeURIComponent(k.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !k.enabled }),
    });
    await loadAll();
  };

  const deleteKey = async (k: GatewayKeyView) => {
    if (!window.confirm(`确定删除 API Key「${k.name}」？`)) return;
    await api(`/api/gateway/keys/${encodeURIComponent(k.id)}`, { method: 'DELETE' });
    toast('已删除 API Key', 'ok');
    await loadAll();
  };

  const toggleAccountGateway = async (uid: string, enabledForGateway: boolean) => {
    await api(`/api/accounts/${encodeURIComponent(uid)}/gateway`, {
      method: 'PATCH',
      body: JSON.stringify({ enabledForGateway }),
    });
    await loadAll();
  };

  const clearCooldown = async (uid: string) => {
    await api(`/api/accounts/${encodeURIComponent(uid)}/cooldown/clear`, { method: 'POST' });
    toast('已解除冷却', 'ok');
    await loadAll();
  };

  const runPlayground = async () => {
    if (!testPrompt.trim()) return;
    setTesting(true);
    setTestReply('');
    try {
      const resp = await fetch('/api/gateway/test', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: testModel,
          stream: true,
          messages: [{ role: 'user', content: testPrompt }],
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error?.message || err?.error || `HTTP_${resp.status}`);
      }
      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream')) {
        const txt = await resp.text();
        try {
          const j = JSON.parse(txt);
          const content = j.choices?.[0]?.message?.content ?? j.choices?.[0]?.delta?.content;
          setTestReply(content || txt);
        } catch {
          setTestReply(txt);
        }
        await loadAll();
        return;
      }

      const reader = resp.body?.getReader();
      if (!reader) {
        const txt = await resp.text();
        setTestReply(txt);
        return;
      }
      const decoder = new TextDecoder();
      let buf = '';
      let accText = '';
      let accReason = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const j = JSON.parse(payload);
            const deltaObj = j.choices?.[0]?.delta ?? {};
            const delta = deltaObj.content ?? j.choices?.[0]?.message?.content ?? '';
            const reasoning = deltaObj.reasoning_content ?? '';
            if (reasoning) accReason += reasoning;
            if (delta) accText += delta;
            if (accText || accReason) {
              setTestReply(accReason && !accText ? `[思考中] ${accReason}` : accText || accReason);
            }
          } catch {
            // ignore
          }
        }
      }
      if (!accText && !accReason) setTestReply('(响应流已结束，无文本内容)');
      await loadAll();
    } catch (err) {
      setTestReply(`调用失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <section className="summary">
        <div className="metric">
          <span className="label">可用网关账号</span>
          <strong>{overview?.stats.availableAccounts ?? 0}</strong>
        </div>
        <div className="metric">
          <span className="label">冷却中账号</span>
          <strong>{overview?.stats.coolingAccounts ?? 0}</strong>
        </div>
        <div className="metric">
          <span className="label">24h 请求数</span>
          <strong>{overview?.stats.totalRequests24h ?? 0}</strong>
        </div>
        <div className="metric">
          <span className="label">24h 成功率</span>
          <strong>{overview?.stats.successRate24h ?? 100}%</strong>
        </div>
      </section>

      <div className="panel-card">
        <div className="panel-head">
          <h2>OpenAI 兼容接入信息</h2>
          <span className="chip">当前策略：{overview?.strategy || 'balance_first'}</span>
        </div>
        <div className="code-block">{`Base URL: ${baseUrl}

curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer <你的网关API Key>" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${testModel}","messages":[{"role":"user","content":"Hello"}]}'`}</div>
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>网关 API Key 管理</h2>
        </div>

        <form onSubmit={handleCreateKey} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
          <input
            className="input"
            style={{ flex: '1 1 200px' }}
            placeholder="Key 名称（如 Cursor / Claude Code）"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
          />
          <input
            className="input"
            type="number"
            style={{ width: 120 }}
            min={1}
            max={10000}
            value={newKeyRpm}
            onChange={(e) => setNewKeyRpm(Number(e.target.value) || 60)}
            title="每分钟限流 (RPM)"
          />
          <button className="btn primary" type="submit">
            生成 Key
          </button>
        </form>

        {createdPlaintext && (
          <div className="modal-error" style={{ borderColor: '#1e4034', background: '#111f1a', color: 'var(--ok)', marginBottom: 14 }}>
            新生成的 Key（仅展示这一次，请立即保存）：<code className="mono">{createdPlaintext}</code>
            <button
              className="btn ghost xs"
              style={{ marginLeft: 10 }}
              onClick={() => {
                void navigator.clipboard?.writeText(createdPlaintext);
                toast('已复制 Key', 'ok');
              }}
            >
              复制
            </button>
          </div>
        )}

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>Key 前缀</th>
                <th>限流</th>
                <th>调用 / Token</th>
                <th>最近使用</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={7} className="dim-2">
                    暂无网关 Key，请在上方生成一个
                  </td>
                </tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.id}>
                    <td>{k.name}</td>
                    <td className="mono dim">{k.keyPrefix}</td>
                    <td>{k.rateLimitRpm} RPM</td>
                    <td>
                      {k.totalRequests} 次 / {k.totalTokens} tok
                    </td>
                    <td className="dim">{k.lastUsedAt ? fmtDate(k.lastUsedAt) : '未使用'}</td>
                    <td>
                      <span className={`chip ${k.enabled ? 'ok' : 'err'}`}>{k.enabled ? '启用' : '停用'}</span>
                    </td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button className="btn ghost xs" onClick={() => toggleKey(k)}>
                        {k.enabled ? '停用' : '启用'}
                      </button>
                      <button className="btn ghost xs danger" onClick={() => deleteKey(k)}>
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
          <h2>账号池路由与熔断状态</h2>
          <button className="btn ghost sm" onClick={loadAll}>
            刷新状态
          </button>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>账号</th>
                <th>区域</th>
                <th>余量</th>
                <th>状态 / 冷却原因</th>
                <th>参与网关</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {(overview?.pool ?? []).map((p) => (
                <tr key={p.uid}>
                  <td>
                    <div>{p.nickname}</div>
                    <div className="mono dim-2" style={{ fontSize: 11 }}>
                      {p.uid}
                    </div>
                  </td>
                  <td>{p.realm.toUpperCase()}</td>
                  <td>{fmtNum(p.remain)}</td>
                  <td>
                    {p.status === 'expired' ? (
                      <span className="chip err">凭据失效</span>
                    ) : p.cooldownUntil ? (
                      <span className="chip warn" title={p.cooldownReason || ''}>
                        冷却至 {fmtDate(p.cooldownUntil)}
                      </span>
                    ) : (
                      <span className="chip ok">健康可用</span>
                    )}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={p.enabledForGateway}
                      onChange={(e) => toggleAccountGateway(p.uid, e.target.checked)}
                    />
                  </td>
                  <td>
                    {p.cooldownUntil && (
                      <button className="btn ghost xs" onClick={() => clearCooldown(p.uid)}>
                        解除冷却
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>在线对话测试台</h2>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <select
            className="select"
            style={{ width: 220 }}
            value={testModel}
            onChange={(e) => setTestModel(e.target.value)}
          >
            {(overview?.models ?? []).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            className="input"
            style={{ flex: '1 1 260px' }}
            value={testPrompt}
            onChange={(e) => setTestPrompt(e.target.value)}
            placeholder="输入测试提示词…"
          />
          <button className="btn primary" disabled={testing} onClick={runPlayground}>
            {testing ? '生成中…' : '发送测试'}
          </button>
        </div>
        {testReply && <div className="code-block">{testReply}</div>}
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>近期网关调用日志</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间（北京）</th>
                <th>Key</th>
                <th>模型</th>
                <th>命中账号</th>
                <th>状态</th>
                <th>Tokens (P/C)</th>
                <th>耗时</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="dim-2">
                    暂无网关请求记录
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td className="dim">{fmtDate(l.createdAt)}</td>
                    <td>{l.apiKeyName || '—'}</td>
                    <td className="mono">{l.model}</td>
                    <td className="mono dim">{l.accountUid || '—'}</td>
                    <td>
                      <span className={`chip ${l.statusCode < 400 ? 'ok' : 'err'}`}>
                        {l.statusCode}
                        {l.errorKind ? ` (${l.errorKind})` : ''}
                      </span>
                    </td>
                    <td>
                      {l.promptTokens} / {l.completionTokens}
                    </td>
                    <td>{l.latencyMs} ms</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

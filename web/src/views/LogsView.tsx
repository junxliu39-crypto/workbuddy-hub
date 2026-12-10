import React, { useEffect, useState } from 'react';
import type { AccountView, ExecutionLogItem, ScheduleOverviewItem } from '@wb/shared';
import { api } from '../lib/api';
import { fmtDate } from '../lib/time';
import { useToast } from '../components/ToastProvider';

interface LogsViewProps {
  accounts: AccountView[];
}

export function LogsView({ accounts }: LogsViewProps) {
  const toast = useToast();
  const [logs, setLogs] = useState<ExecutionLogItem[]>([]);
  const [schedule, setSchedule] = useState<ScheduleOverviewItem[]>([]);
  const [uidFilter, setUidFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const load = async () => {
    try {
      const qs = new URLSearchParams({ limit: '150' });
      if (uidFilter) qs.set('uid', uidFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const [logRes, schRes] = await Promise.all([
        api<{ logs: ExecutionLogItem[] }>(`/api/logs?${qs.toString()}`),
        api<{ items: ScheduleOverviewItem[] }>('/api/scheduler/overview'),
      ]);
      setLogs(logRes.logs);
      setSchedule(schRes.items);
    } catch (err) {
      toast(`加载日志失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  useEffect(() => {
    void load();
  }, [uidFilter, categoryFilter, statusFilter]);

  return (
    <>
      <div className="panel-card">
        <div className="panel-head">
          <h2>调度计划监控（北京时间）</h2>
          <button className="btn ghost sm" onClick={load}>
            刷新
          </button>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>账号</th>
                <th>签到状态</th>
                <th>今日活跃</th>
                <th>喵喵状态</th>
                <th>下次签到/重试</th>
                <th>下次旅行检查</th>
                <th>下次活跃检查</th>
              </tr>
            </thead>
            <tbody>
              {schedule.length === 0 ? (
                <tr>
                  <td colSpan={7} className="dim-2">
                    暂无账号
                  </td>
                </tr>
              ) : (
                schedule.map((s) => (
                  <tr key={s.uid}>
                    <td>{s.nickname}</td>
                    <td>
                      <span
                        className={`chip ${
                          s.checkin === 'claimed' ? 'ok' : s.checkin === 'failed' ? 'err' : 'warn'
                        }`}
                      >
                        {s.checkin}
                      </span>
                    </td>
                    <td>
                      {s.todayActive === null ? '—' : s.todayActive ? '已点亮' : '未点亮'}
                    </td>
                    <td>{s.buddyState || '—'}</td>
                    <td className="dim">{s.checkinDueAt ? fmtDate(s.checkinDueAt) : '—'}</td>
                    <td className="dim">{s.taskDueAt ? fmtDate(s.taskDueAt) : '—'}</td>
                    <td className="dim">{s.activityDueAt ? fmtDate(s.activityDueAt) : '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel-card">
        <div className="panel-head">
          <h2>执行流水与排障日志</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select
              className="select"
              style={{ width: 150 }}
              value={uidFilter}
              onChange={(e) => setUidFilter(e.target.value)}
            >
              <option value="">全部账号</option>
              {accounts.map((a) => (
                <option key={a.uid} value={a.uid}>
                  {a.nickname}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 130 }}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="">全部分类</option>
              <option value="checkin">签到</option>
              <option value="travel">喵喵旅行</option>
              <option value="task">成长任务</option>
              <option value="streak">连登管家</option>
              <option value="activity">活跃点亮</option>
              <option value="auth">账号认证</option>
              <option value="notify">消息推送</option>
              <option value="system">系统</option>
            </select>
            <select
              className="select"
              style={{ width: 110 }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">全部状态</option>
              <option value="ok">成功</option>
              <option value="warn">警告</option>
              <option value="error">失败</option>
            </select>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间（北京）</th>
                <th>账号</th>
                <th>分类</th>
                <th>动作</th>
                <th>状态</th>
                <th>积分变化</th>
                <th>摘要</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="dim-2">
                    暂无执行记录
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <React.Fragment key={l.id}>
                    <tr
                      style={{ cursor: l.detail ? 'pointer' : 'default' }}
                      onClick={() => l.detail && setExpandedId(expandedId === l.id ? null : l.id)}
                    >
                      <td className="dim">{fmtDate(l.createdAt)}</td>
                      <td>{l.nickname || l.uid || '系统'}</td>
                      <td>
                        <span className="chip">{l.category}</span>
                      </td>
                      <td className="mono dim">{l.action}</td>
                      <td>
                        <span
                          className={`chip ${
                            l.status === 'ok' ? 'ok' : l.status === 'error' ? 'err' : 'warn'
                          }`}
                        >
                          {l.status}
                        </span>
                      </td>
                      <td>{l.creditDelta > 0 ? `+${l.creditDelta}` : '—'}</td>
                      <td>
                        {l.summary}
                        {l.detail ? ' ▾' : ''}
                      </td>
                    </tr>
                    {expandedId === l.id && l.detail ? (
                      <tr>
                        <td colSpan={7}>
                          <pre className="code-block" style={{ margin: 0 }}>
                            {JSON.stringify(l.detail, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    ) : null}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

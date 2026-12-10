import React, { useEffect, useRef, useState } from 'react';
import type { AccountView, TaskActionDef, TaskItem, TaskJobState } from '@wb/shared';
import { api } from '../lib/api';
import { bjClock, fmtDate } from '../lib/time';
import { useToast } from './ToastProvider';

const TASK_LABEL: Record<string, string> = {
  claimable: '可领奖',
  doing: '进行中',
  accepted: '已报名',
  todo: '未报名',
  done: '已领奖',
};

const TASK_ORDER: Record<string, number> = {
  claimable: 0,
  doing: 1,
  accepted: 2,
  todo: 3,
  done: 4,
};

const MANUAL_HINT: Record<string, string> = {
  wb_wechat_oa_subscribe_task: '要在微信里订阅「腾讯 WorkBuddy」官方公众号，接口层面没有「订阅」动作',
  skill_share: '要在电脑端「技能」列表选一个技能，进详情页分享给好友',
};

interface TasksModalProps {
  account: AccountView | null;
  onClose: () => void;
  onRefreshState: () => Promise<void>;
}

function DeadlineBadge({ iso }: { iso: string | null }) {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = bjClock(ms);
  const today = bjClock(Date.now()).day;
  const tomorrow = bjClock(Date.now() + 86400_000).day;
  const label = d.day === today ? `今天 ${d.hhmm}` : d.day === tomorrow ? `明天 ${d.hhmm}` : `${d.md} ${d.hhmm}`;
  const left = ms - Date.now();
  const cls = left <= 0 ? 'expired' : left <= 6 * 3600_000 ? 'soon' : '';
  return (
    <span className={`tend ${cls}`} title={`截止 ${d.day} ${d.hhmm}（北京）`}>
      {label} 截止
    </span>
  );
}

export function TasksModal({ account, onClose, onRefreshState }: TasksModalProps) {
  const toast = useToast();
  const [filter, setFilter] = useState<'unfinished' | 'all'>('unfinished');
  const [actions, setActions] = useState<Map<string, string>>(new Map());
  const [reloading, setReloading] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const mountedUidRef = useRef<string | null>(null);

  useEffect(() => {
    api<{ actions: TaskActionDef[] }>('/api/tasks/actions')
      .then((r) => setActions(new Map(r.actions.map((a) => [a.code, a.desc]))))
      .catch(() => {});
  }, []);

  const pollJob = async (uid: string, jobId: string) => {
    setRunning(true);
    let lastJob: TaskJobState | null = null;
    while (mountedUidRef.current === uid) {
      await new Promise((r) => setTimeout(r, 800));
      try {
        const res = await api<{ job: TaskJobState }>(
          `/api/accounts/${encodeURIComponent(uid)}/tasks/job/${encodeURIComponent(jobId)}`,
        );
        lastJob = res.job;
        if (lastJob.current) setProgress(`正在处理：${lastJob.current}`);
        else if (lastJob.results.length > 0) setProgress(`已处理 ${lastJob.results.length} 项`);
        if (lastJob.status !== 'running') break;
      } catch {
        break;
      }
    }
    setRunning(false);
    setProgress('');
    await onRefreshState().catch(() => {});
    if (lastJob) {
      if (lastJob.status === 'error') toast(`执行出错：${lastJob.error || '未知错误'}`, 'err');
      else if (lastJob.status === 'skipped') toast(lastJob.error || '已跳过');
      else {
        const done = lastJob.results.filter((r) => r.status === 'done');
        const credit = done.reduce((s, r) => s + (r.credit || 0), 0);
        toast(`完成 ${done.length}/${lastJob.results.length}${credit > 0 ? ` · +${credit} 分` : ''}`, 'ok');
      }
    }
  };

  useEffect(() => {
    mountedUidRef.current = account?.uid || null;
    setFilter('unfinished');
    setProgress('');
    setRunning(false);
    if (!account) return;
    api<{ job: TaskJobState | null }>(`/api/accounts/${encodeURIComponent(account.uid)}/tasks/job`)
      .then((r) => {
        if (r.job && r.job.status === 'running' && mountedUidRef.current === account.uid) {
          void pollJob(account.uid, r.job.jobId);
        }
      })
      .catch(() => {});
    return () => {
      mountedUidRef.current = null;
    };
  }, [account?.uid]);

  if (!account) return null;

  const tk = account.tasks;
  const sorted: TaskItem[] = tk?.tasks
    ? [...tk.tasks].sort(
        (a, b) => (TASK_ORDER[a.state] ?? 9) - (TASK_ORDER[b.state] ?? 9) || a.code.localeCompare(b.code),
      )
    : [];
  const visible = filter === 'unfinished' ? sorted.filter((t) => t.state !== 'done') : sorted;
  const pendingCount = sorted.filter((t) => t.state !== 'done').length;

  const reloadTasks = async () => {
    setReloading(true);
    try {
      await api(`/api/accounts/${encodeURIComponent(account.uid)}/tasks`, { method: 'POST' });
      await onRefreshState();
      toast('任务列表已更新', 'ok');
    } catch (err) {
      toast(`刷新失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setReloading(false);
    }
  };

  const runAuto = async (code?: string) => {
    if (running) return;
    setRunning(true);
    setProgress('正在启动…');
    try {
      const r = await api<{ started: boolean; jobId?: string; reason?: string }>(
        `/api/accounts/${encodeURIComponent(account.uid)}/tasks/auto`,
        {
          method: 'POST',
          body: JSON.stringify(code ? { code } : {}),
        },
      );
      if (!r.started || !r.jobId) {
        toast(r.reason || '已经有任务在跑了', 'err');
        setRunning(false);
        setProgress('');
        return;
      }
      await pollJob(account.uid, r.jobId);
    } catch (err) {
      toast(`执行失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      setRunning(false);
      setProgress('');
    }
  };

  const subBits = tk
    ? [
        `已完成 ${tk.claimed}/${tk.total}`,
        `未完成 ${tk.unfinished}`,
        tk.claimable > 0 ? `可领奖 ${tk.claimable}` : '',
        tk.fetchedAt ? `同步于 ${fmtDate(tk.fetchedAt)}` : '',
      ].filter(Boolean)
    : ['还没同步过任务列表'];

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>成长任务 · {account.nickname}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <p className="task-sub">{subBits.join(' · ')}</p>

        <div className="task-bar">
          <div className="tabs task-tabs">
            <button
              className={`ttab ${filter === 'unfinished' ? 'active' : ''}`}
              onClick={() => setFilter('unfinished')}
            >
              未完成
            </button>
            <button className={`ttab ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}>
              全部
            </button>
          </div>
          <div className="task-bar-right">
            {progress && <span className="task-progress">{progress}</span>}
            <button
              className="btn primary sm"
              disabled={running || pendingCount === 0}
              onClick={() => runAuto()}
            >
              {running ? '执行中…' : '一键完成'}
            </button>
            <button className="btn ghost sm" disabled={reloading} onClick={reloadTasks}>
              {reloading ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>

        <div className="task-list">
          {!tk ? (
            <p className="task-empty">点右上角「刷新」拉一次任务清单</p>
          ) : visible.length === 0 ? (
            <p className="task-empty">{filter === 'unfinished' ? '全部任务都已完成' : '没有任务数据'}</p>
          ) : (
            visible.map((t) => {
              const desc = actions.get(t.code);
              const canRun = !running && t.state !== 'done' && (Boolean(desc) || t.state === 'claimable');
              const isManual = !canRun && t.state !== 'done' && t.state !== 'claimable';
              return (
                <div key={t.code} className={`task-row st-${t.state}`}>
                  <span className="tstate">{TASK_LABEL[t.state] || t.state}</span>
                  <div className="tbody">
                    <div className="ttitle">
                      <span>{t.title}</span>
                      <code>{t.code}</code>
                      <DeadlineBadge iso={t.endAt} />
                    </div>
                    {t.desc && <div className="tdesc">{t.desc}</div>}
                  </div>
                  <div className="tright">
                    <span className="tprog">{t.target != null ? `${t.current ?? 0}/${t.target}` : '—'}</span>
                    <span className="treward">
                      {t.credit > 0 && (
                        <>
                          +{t.credit}
                          <i>分</i>
                        </>
                      )}
                      {t.energy > 0 && (
                        <>
                          +{t.energy}
                          <i>能</i>
                        </>
                      )}
                      {t.credit === 0 && t.energy === 0 && '—'}
                    </span>
                    {isManual && (
                      <span
                        className="tmanual"
                        title={MANUAL_HINT[t.code] || '这个任务要在官方客户端里手动完成，面板代劳不了'}
                      >
                        需在客户端完成
                      </span>
                    )}
                    {canRun && (
                      <button
                        className="btn ghost xs task-go"
                        title={t.state === 'claimable' ? '进度已达标，点此领奖' : desc || ''}
                        onClick={() => runAuto(t.code)}
                      >
                        一键完成
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

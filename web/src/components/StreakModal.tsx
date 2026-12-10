import React, { useEffect, useState } from 'react';
import type { AccountView } from '@wb/shared';
import { api } from '../lib/api';
import { useToast } from './ToastProvider';

interface StreakModalProps {
  account: AccountView | null;
  onClose: () => void;
  onRefreshState: () => Promise<void>;
}

export function StreakModal({ account, onClose, onRefreshState }: StreakModalProps) {
  const toast = useToast();
  const [busy, setBusy] = useState<'refresh' | 'active' | 'butler' | null>(null);

  useEffect(() => {
    if (account && !account.streak && !account.heatmap) {
      setBusy('refresh');
      api(`/api/accounts/${encodeURIComponent(account.uid)}/streak`)
        .then(() => onRefreshState())
        .catch(() => {})
        .finally(() => setBusy(null));
    }
  }, [account?.uid]);

  if (!account) return null;

  const st = account.streak;
  const hm = account.heatmap;
  const broken = hm?.brokenDates ?? [];

  const stats: string[] = [];
  if (st?.days != null) stats.push(`连登 ${st.days} 天`);
  if (st?.monthTotalDays != null) stats.push(`本月活跃 ${st.monthTotalDays} 天`);
  if (st?.nextTier) {
    stats.push(`下一档 ${st.nextTier}${st.daysToNextTier != null ? `（还差 ${st.daysToNextTier} 天）` : ''}`);
  }
  if (st) stats.push(`补签卡 ${st.cards.balance}/${st.cards.max} 张`);

  const handleRefresh = async () => {
    setBusy('refresh');
    try {
      await api(`/api/accounts/${encodeURIComponent(account.uid)}/streak`);
      await onRefreshState();
      toast('活跃地图已更新', 'ok');
    } catch (err) {
      toast(`刷新失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleActivate = async () => {
    setBusy('active');
    try {
      const r = await api<{ activity: { todayActive: boolean } }>(
        `/api/accounts/${encodeURIComponent(account.uid)}/activity`,
        { method: 'POST' },
      );
      await onRefreshState();
      toast(r.activity.todayActive ? '今天已点亮' : '上报已发出，等待服务端记录', r.activity.todayActive ? 'ok' : 'err');
    } catch (err) {
      toast(`活跃上报失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setBusy(null);
    }
  };

  const handleButler = async () => {
    setBusy('butler');
    try {
      const r = await api<{ streak: { makeup: string[]; redeemed: string[]; lottery: unknown[] } }>(
        `/api/accounts/${encodeURIComponent(account.uid)}/streak/butler`,
        { method: 'POST' },
      );
      await onRefreshState();
      const s = r.streak;
      const bits: string[] = [];
      if (s.makeup?.length) bits.push(`补签 ${s.makeup.length} 天`);
      if (s.redeemed?.length) bits.push(`兑换 ${s.redeemed.join('、')}`);
      if (s.lottery?.length) bits.push(`抽奖 ${s.lottery.length} 次`);
      toast(bits.length ? bits.join(' · ') : '没有可补签/兑换/抽奖的内容', bits.length ? 'ok' : '');
    } catch (err) {
      toast(`连登管家失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>活跃地图 · {account.nickname}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="streak-panel">
          <div className="streak-head">
            <span className="streak-title">{account.nickname}</span>
            <span className="streak-stats">{stats.length ? stats.join(' · ') : '还没拉取过连登状态'}</span>
            <span className="streak-actions">
              <button className="btn ghost xs" disabled={busy !== null} onClick={handleRefresh}>
                {busy === 'refresh' ? '刷新中…' : '刷新'}
              </button>
              <button className="btn ghost xs" disabled={busy !== null || (!st && !hm)} onClick={handleButler}>
                {busy === 'butler' ? '处理中…' : '补签·兑换'}
              </button>
              <button
                className="btn ghost xs"
                disabled={busy !== null || hm?.todayActive === true || (!st && !hm)}
                onClick={handleActivate}
              >
                {busy === 'active' ? '上报中…' : '点亮今天'}
              </button>
            </span>
          </div>

          <div className="streak-cells">
            {hm?.monthCells?.length ? (
              hm.monthCells.map((c) => {
                const isToday = c.date === hm.todayDate;
                const isBroken = c.score === 0 && c.date < hm.todayDate;
                const hi = c.score >= 100 ? ' s-hi' : '';
                const cls = isBroken ? 'scell broken' : isToday ? `scell today${hi}` : `scell on${hi}`;
                return (
                  <i
                    key={c.date}
                    className={cls}
                    title={`${c.date} 活跃分 ${c.score}${c.hasNewBuddy ? ' · 有新 Buddy' : ''}`}
                  >
                    {c.day}
                  </i>
                );
              })
            ) : (
              <span className="dim-2">没有格子数据</span>
            )}
          </div>

          <div className="streak-note">
            <div>
              {hm?.todayActive
                ? `今天已点亮（活跃分 ${hm.todayScore}）`
                : '今天还没点亮 —— 面板会自动保底上报，也可点右上角「点亮今天」'}
            </div>
            {broken.length > 0 && (
              <div>
                漏签 {broken.length} 天：{broken.join('、')}
                {st && st.cards.balance > 0
                  ? '（有补签卡，可点「补签·兑换」救回最近一天）'
                  : '（暂无补签卡）'}
              </div>
            )}
            {st?.tiers?.length ? (
              <div>
                档位奖励：
                {st.tiers
                  .map((t) => {
                    const rw = [
                      t.credit ? `+${t.credit}分` : '',
                      t.energy ? `+${t.energy}能` : '',
                      t.cards ? `${t.cards}卡` : '',
                      t.chances ? `${t.chances}抽` : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const mark = t.status === 'claimed' ? '✓已领' : t.status === 'locked' ? '未解锁' : '可领';
                    return `${t.tier}(${t.days}天) ${mark}${rw ? ` ${rw}` : ''}`;
                  })
                  .join(' · ')}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

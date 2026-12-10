import React, { useEffect, useRef, useState } from 'react';
import type { AccountView, StateSummary } from '@wb/shared';
import { PackageTooltip } from '../components/PackageTooltip';
import { api } from '../lib/api';
import { clockSec, daysLeft, fmtDate, fmtExpiry, fmtNum, nextActionText } from '../lib/time';
import { useToast } from '../components/ToastProvider';

interface AccountsViewProps {
  accounts: AccountView[];
  summary: StateSummary;
  loadedAt: number;
  tryRefresh: boolean;
  onRefreshState: () => Promise<void>;
  onOpenTasks: (uid: string) => void;
  onOpenStreak: (uid: string) => void;
  onOpenUsage: (uid: string) => void;
}

export function AccountsView({
  accounts,
  summary,
  loadedAt,
  tryRefresh,
  onRefreshState,
  onOpenTasks,
  onOpenStreak,
  onOpenUsage,
}: AccountsViewProps) {
  const toast = useToast();
  const [runningUid, setRunningUid] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Hover tooltip state for 「明细」
  const [tipAcc, setTipAcc] = useState<AccountView | null>(null);
  const [tipPos, setTipPos] = useState({ left: 0, top: 0 });
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const hide = () => setTipAcc(null);
    window.addEventListener('scroll', hide, { passive: true });
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide);
      window.removeEventListener('resize', hide);
    };
  }, []);

  const cancelHideTip = () => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHideTip = () => {
    cancelHideTip();
    hideTimerRef.current = window.setTimeout(() => setTipAcc(null), 180);
  };

  const showTipForCard = (cardEl: HTMLElement | null, acc: AccountView) => {
    cancelHideTip();
    if (!cardEl) return;
    const box = cardEl.getBoundingClientRect();
    const tipW = 424;
    const tipH = 260;
    const pad = 12;
    let left = box.right + pad;
    if (left + tipW > window.innerWidth - pad) left = box.left - tipW - pad;
    left = Math.max(pad, Math.min(left, window.innerWidth - tipW - pad));
    let top = box.top;
    if (top + tipH > window.innerHeight - pad) top = window.innerHeight - tipH - pad;
    top = Math.max(pad, top);
    setTipPos({ left: Math.round(left), top: Math.round(top) });
    setTipAcc(acc);
  };

  const handleRunOne = async (uid: string) => {
    setRunningUid(uid);
    try {
      const r = await api<{ events: { checkin?: { credit: number }; claim?: { credit: number }; gift?: { credit: number } } }>(
        `/api/accounts/${encodeURIComponent(uid)}/run`,
        { method: 'POST' },
      );
      const ev = r.events || {};
      const got = (ev.checkin?.credit ?? 0) + (ev.claim?.credit ?? 0) + (ev.gift?.credit ?? 0);
      if (got > 0) toast(`领取成功 +${got}`, 'ok');
      else if (ev.checkin) toast('签到成功，积分已到账', 'ok');
      else toast('已是最新，今天没有可领的积分');
    } catch (err) {
      toast(`失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setRunningUid(null);
      await onRefreshState();
    }
  };

  const handleRemove = async (acc: AccountView) => {
    if (!window.confirm(`确定移除「${acc.nickname || acc.uid}」？\n本地保存的凭据会被立即删除。`)) return;
    try {
      await api(`/api/accounts/${encodeURIComponent(acc.uid)}`, { method: 'DELETE' });
      toast('已移除账号', 'ok');
      await onRefreshState();
    } catch (err) {
      toast(`移除失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  return (
    <>
      <section className="summary">
        <div className="metric">
          <span className="label">总余量</span>
          <strong>{fmtNum(summary.remain)}</strong>
        </div>
        <div className="metric">
          <span className="label">账号数</span>
          <strong>{accounts.length}</strong>
        </div>
        <div className="metric">
          <span className="label">今日已签到</span>
          <strong>
            {summary.claimedToday}/{accounts.length}
          </strong>
        </div>
        <div className="metric">
          <span className="label">最近刷新</span>
          <strong>{loadedAt ? fmtDate(loadedAt) : '—'}</strong>
        </div>
      </section>

      {accounts.length === 0 ? (
        <div className="empty">
          <p>还没有账号</p>
          <p className="dim">点右上角「添加账号」，用微信扫码或粘贴 token 加入第一个账号</p>
        </div>
      ) : (
        <main className="grid">
          {accounts.map((acc) => {
            const pct = acc.usage.total > 0 ? Math.min(100, (acc.usage.remain / acc.usage.total) * 100) : 0;
            const left = daysLeft(acc.expiresAt);
            const refreshLeft = daysLeft(acc.refreshExpiresAt);
            const rawInit = (acc.nickname || '').trim().charAt(0);
            const initial = /[\p{L}\p{N}]/u.test(rawInit)
              ? rawInit.toUpperCase()
              : String(acc.uid || '?').charAt(0).toUpperCase();

            // Streak chip
            const st = acc.streak;
            const hm = acc.heatmap;
            const broken = hm?.brokenDates?.length ?? 0;
            const streakParts: string[] = [];
            if (st?.days != null) streakParts.push(`连登 ${st.days} 天`);
            if (broken > 0) streakParts.push(`漏签 ${broken} 天`);
            if (hm && hm.todayActive === false) streakParts.push('今天未点亮');
            if (!streakParts.length) streakParts.push('连登 —');
            const streakCls = broken > 0 || hm?.todayActive === false ? 'chip streak-chip warn' : 'chip streak-chip ok';

            // Buddy chip
            let buddyText = '';
            if (acc.buddy) {
              if (acc.buddy.state === 'traveling' && acc.buddy.arriveAt) {
                const remainSec = Math.max(0, acc.buddy.arriveAt - nowSec);
                buddyText = remainSec > 0 ? `旅行中 ${clockSec(remainSec)}` : '旅行已结束';
              } else if (acc.buddy.dailyLimitReached) {
                buddyText = '旅行已完成';
              } else {
                buddyText = '待出发';
              }
            }

            const unfinished = acc.tasks?.unfinished ?? null;
            const claimable = acc.tasks?.claimable ?? 0;

            let credText = left == null ? '凭据有效期未知' : `凭据剩 ${left} 天`;
            if (tryRefresh && acc.hasRefresh && refreshLeft != null) {
              credText += ` · refresh 剩 ${refreshLeft} 天`;
            }

            return (
              <article
                key={acc.uid}
                className={`card ${acc.status === 'expired' ? 'expired' : ''}`}
              >
                <div className="card-head">
                  <div className="avatar">
                    {acc.avatar ? <img src={acc.avatar} alt="" /> : initial}
                  </div>
                  <div className="who">
                    <div className="name">{acc.nickname}</div>
                    <div className="uid">
                      {acc.uid} · {acc.source === 'qr' ? '扫码添加' : '手动添加'} · {acc.realm.toUpperCase()}
                    </div>
                  </div>
                  <span
                    className={`dot ${acc.status || 'ok'}`}
                    title={acc.lastError || acc.cooldownReason || acc.status}
                  />
                </div>

                <div className="usage-block">
                  <div className="balance">
                    <span className="big">{fmtNum(acc.usage.remain)}</span>
                    <span className="of">/ {fmtNum(acc.usage.total)}</span>
                    <button
                      type="button"
                      className={streakCls}
                      title="点击查看活跃地图（本月格子 / 漏签日 / 档位奖励）"
                      onClick={() => onOpenStreak(acc.uid)}
                    >
                      {streakParts.join(' · ')}
                    </button>
                  </div>

                  <div className="bar">
                    <i style={{ width: `${pct}%` }} />
                  </div>

                  <div className="spend-line">
                    {acc.usageStats ? (
                      <>
                        <span className="k">今日消耗</span>
                        <b>{fmtNum(acc.usageStats.today)}</b>
                        <span className="dotsep">·</span>
                        <span className="dimv">
                          {acc.usageStats.spanDays} 天 {fmtNum(acc.usageStats.total)}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="k">今日消耗</span>
                        <span className="dimv">待同步</span>
                      </>
                    )}
                    <span
                      className="more-usage"
                      title="按天查看这个账号的积分消耗明细"
                      onClick={() => onOpenUsage(acc.uid)}
                    >
                      明细
                    </span>
                  </div>

                  <div className="expiry">
                    {acc.usage.nextExpiry ? (
                      <>
                        <span className="k">最近到期</span>
                        <b>{fmtExpiry(acc.usage.nextExpiry)}</b>
                        <span className="dotsep">·</span>
                        <span className="dimv">{acc.usage.activeCount} 个套餐</span>
                        <span
                          className="more"
                          title="查看各套餐的余量明细"
                          onMouseEnter={(e) =>
                            showTipForCard(e.currentTarget.closest('.card') as HTMLElement | null, acc)
                          }
                          onMouseLeave={scheduleHideTip}
                        >
                          明细
                        </span>
                      </>
                    ) : (
                      <span className="dimv">暂无套餐数据</span>
                    )}
                  </div>
                </div>

                <div className="chips">
                  {acc.today.checkin === 'claimed' ? (
                    <span className="chip ok">
                      ✓ 已签到{acc.today.checkinCredit > 0 ? ` +${acc.today.checkinCredit}` : ''}
                    </span>
                  ) : acc.today.checkin === 'pending' ? (
                    <span className="chip">签到待确认</span>
                  ) : acc.today.checkin === 'failed' ? (
                    <span className="chip err">签到失败</span>
                  ) : (
                    <span className="chip warn">未签到</span>
                  )}

                  {acc.today.claim > 0 && <span className="chip ok">领取 +{acc.today.claim}</span>}
                  {buddyText && <span className="chip">{buddyText}</span>}
                  {acc.status === 'expired' && <span className="chip err">登录失效</span>}
                  {acc.status === 'cooling' && <span className="chip warn">网关冷却中</span>}
                  {left != null && left <= 7 && acc.status !== 'expired' && (
                    <span className={`chip ${left <= 2 ? 'err' : 'warn'}`}>
                      {left <= 0 ? '今天过期，请重扫' : `${left} 天后失效，请重扫`}
                    </span>
                  )}
                </div>

                <div className="meta">
                  <span>{credText}</span>
                  <span>
                    {acc.lastSyncAt ? `同步于 ${fmtDate(acc.lastSyncAt)}` : '未同步'}
                    {nextActionText(acc)}
                  </span>
                </div>

                <div className="card-foot">
                  <button
                    className="btn ghost sm"
                    disabled={runningUid === acc.uid}
                    onClick={() => handleRunOne(acc.uid)}
                  >
                    {runningUid === acc.uid ? '处理中…' : '立即领取'}
                  </button>
                  <button
                    className="btn ghost sm"
                    onClick={() => onOpenTasks(acc.uid)}
                    title={
                      unfinished == null
                        ? '查看成长任务'
                        : `${unfinished} 个未完成${claimable > 0 ? `，${claimable} 个可领奖` : ''}`
                    }
                  >
                    任务
                    {unfinished != null && (
                      <b className={`tbadge${claimable > 0 ? ' hot' : ''}`}>{unfinished}</b>
                    )}
                  </button>
                  <button className="btn ghost sm danger narrow" onClick={() => handleRemove(acc)}>
                    移除
                  </button>
                </div>
              </article>
            );
          })}
        </main>
      )}

      <PackageTooltip
        account={tipAcc}
        pos={tipPos}
        onMouseEnter={cancelHideTip}
        onMouseLeave={scheduleHideTip}
      />
    </>
  );
}

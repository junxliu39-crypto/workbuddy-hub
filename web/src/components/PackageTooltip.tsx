import React from 'react';
import type { AccountView } from '@wb/shared';
import { fmtDate, fmtExpiry, fmtNum } from '../lib/time';

interface PackageTooltipProps {
  account: AccountView | null;
  pos: { left: number; top: number };
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

const TIP_LIMIT = 6;

export function PackageTooltip({ account, pos, onMouseEnter, onMouseLeave }: PackageTooltipProps) {
  if (!account) return null;
  const u = account.usage;
  const active = (u.items || [])
    .filter((i) => i.remain > 0)
    .sort((a, b) => String(a.expires).localeCompare(String(b.expires)));
  const pct = u.total > 0 ? ((u.remain / u.total) * 100).toFixed(1) : '0.0';
  const t = account.today;

  const states: string[] = [];
  states.push(
    t.checkin === 'claimed'
      ? '✓ 已签到'
      : t.checkin === 'pending'
        ? '签到待确认'
        : t.checkin === 'failed'
          ? '签到失败'
          : '未签到',
  );
  if (t.claim > 0) states.push(`今日已领 +${t.claim}`);
  if (account.buddy?.dailyLimitReached) states.push('旅行已完成');
  else if (account.buddy?.state === 'traveling') states.push('旅行中');

  return (
    <div
      className="tip"
      style={{ left: pos.left, top: pos.top }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="tip-title">{account.nickname} · 积分余量</div>
      <div className="tip-sum">
        <span className="k">总计</span>
        <span>
          剩余 <b>{fmtNum(u.remain)}</b> / 总量 <b>{fmtNum(u.total)}</b>
        </span>
        <span className="dim">({pct}%)</span>
      </div>
      <div className="tip-sub">
        <span>
          共 {active.length} 个有余量套餐，显示前 {Math.min(active.length, TIP_LIMIT)} 条
        </span>
        <span>
          最近到期 <b>{fmtExpiry(u.nextExpiry)}</b>
        </span>
      </div>

      {active.length > 0 ? (
        <table className="tip-table">
          <thead>
            <tr>
              <th>套餐</th>
              <th className="num">剩余</th>
              <th className="num">总量</th>
              <th className="num">到期</th>
            </tr>
          </thead>
          <tbody>
            {active.slice(0, TIP_LIMIT).map((i, idx) => (
              <tr key={idx}>
                <td className="pk" title={i.name}>
                  {i.name}
                </td>
                <td className="num">{fmtNum(i.remain)}</td>
                <td className="num dim">{fmtNum(i.size)}</td>
                <td className="num">{fmtExpiry(i.expires)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="tip-empty">当前没有有余量的套餐</div>
      )}

      <div className="tip-foot">
        <span>{states.join(' · ')}</span>
        <span>最近更新 {account.lastSyncAt ? fmtDate(account.lastSyncAt) : '未同步'}</span>
      </div>
    </div>
  );
}

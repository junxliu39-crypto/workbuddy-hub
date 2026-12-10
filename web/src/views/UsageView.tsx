import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DailyUsageBucket, DailyUsageStats, UsageReportResponse } from '@wb/shared';
import { api } from '../lib/api';
import { fmtDate, fmtNum, nextDayStr } from '../lib/time';
import { useToast } from '../components/ToastProvider';

interface UsageViewProps {
  initialScope?: string;
  onRefreshState?: () => Promise<void>;
}

interface SeriesPoint {
  day: string;
  credit: number;
  count: number;
}

function buildSeries(stats: DailyUsageStats | null): SeriesPoint[] {
  if (!stats?.from || !stats?.to) return [];
  const out: SeriesPoint[] = [];
  let d = stats.from;
  let guard = 0;
  while (d <= stats.to && guard++ < 400) {
    const v = stats.days?.[d];
    out.push({
      day: d,
      credit: Number(v?.credit) || 0,
      count: Number(v?.count) || 0,
    });
    d = nextDayStr(d);
  }
  return out;
}

function mergeBuckets(stats: DailyUsageStats | null, key: 'models' | 'clients'): Record<string, DailyUsageBucket> {
  const out: Record<string, DailyUsageBucket> = {};
  for (const v of Object.values(stats?.days ?? {})) {
    for (const [k, b] of Object.entries(v?.[key] ?? {})) {
      if (!out[k]) out[k] = { credit: 0, count: 0 };
      out[k].credit += Number(b?.credit) || 0;
      out[k].count += Number(b?.count) || 0;
    }
  }
  return out;
}

function BucketList({ map }: { map: Record<string, DailyUsageBucket> }) {
  const rows = Object.entries(map)
    .map(([name, v]) => ({ name, credit: Number(v.credit) || 0, count: Number(v.count) || 0 }))
    .filter((r) => r.credit > 0 || r.count > 0)
    .sort((a, b) => b.credit - a.credit || b.count - a.count);

  if (!rows.length) return <div className="usage-empty">无记录</div>;
  const total = rows.reduce((s, r) => s + r.credit, 0) || 1;
  const shown = rows.slice(0, 8);
  const rest = rows.slice(8);

  return (
    <div className="usage-break">
      {shown.map((r) => (
        <div key={r.name} className="brow" title={`${r.name} · ${r.count} 次请求`}>
          <span className="bname">{r.name}</span>
          <span className="bbar">
            <i style={{ width: `${((r.credit / total) * 100).toFixed(1)}%` }} />
          </span>
          <span className="bval">{fmtNum(r.credit)}</span>
          <span className="bcount">{r.count} 次</span>
        </div>
      ))}
      {rest.length > 0 && (
        <div className="brow rest">
          <span className="bname">其余 {rest.length} 项</span>
          <span className="bbar" />
          <span className="bval">{fmtNum(rest.reduce((s, r) => s + r.credit, 0))}</span>
          <span className="bcount">{rest.reduce((s, r) => s + r.count, 0)} 次</span>
        </div>
      )}
    </div>
  );
}

export function UsageView({ initialScope = 'all', onRefreshState }: UsageViewProps) {
  const toast = useToast();
  const [report, setReport] = useState<UsageReportResponse | null>(null);
  const [scope, setScope] = useState(initialScope);
  const [busy, setBusy] = useState(false);
  const [chartWidth, setChartWidth] = useState(760);
  const [hoverTip, setHoverTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const chartWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setScope(initialScope || 'all');
  }, [initialScope]);

  const load = async () => {
    try {
      const data = await api<UsageReportResponse>('/api/usage');
      setReport(data);
    } catch (err) {
      toast(`消耗明细拉取失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const el = chartWrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 200) setChartWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [report]);

  const refreshUsage = async () => {
    setBusy(true);
    try {
      if (scope === 'all') {
        const res = await api<{ results?: { uid: string; nickname?: string; error?: string }[]; failedCount?: number }>(
          '/api/usage/refresh',
          { method: 'POST' },
        );
        await load();
        if (onRefreshState) await onRefreshState();
        const failed = (res.results || []).filter((r) => r.error);
        if (failed.length > 0) {
          toast(`部分账号刷新失败（${failed.length} 个）：${failed[0].error}`, 'err');
        } else {
          toast('消耗明细已刷新', 'ok');
        }
      } else {
        await api(`/api/accounts/${encodeURIComponent(scope)}/usage`, { method: 'POST' });
        await load();
        if (onRefreshState) await onRefreshState();
        toast('消耗明细已刷新', 'ok');
      }
    } catch (err) {
      toast(`刷新失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const currentStats = useMemo(() => {
    if (!report) return null;
    if (scope === 'all') return report.merged.stats;
    return report.accounts.find((a) => a.uid === scope)?.stats ?? null;
  }, [report, scope]);

  const currentSummary = useMemo(() => {
    if (!report) return null;
    if (scope === 'all') return report.merged.summary;
    return report.accounts.find((a) => a.uid === scope)?.summary ?? null;
  }, [report, scope]);

  const series = useMemo(() => buildSeries(currentStats), [currentStats]);
  const modelBuckets = useMemo(() => mergeBuckets(currentStats, 'models'), [currentStats]);
  const clientBuckets = useMemo(() => mergeBuckets(currentStats, 'clients'), [currentStats]);

  // SVG layout math
  const H = 190;
  const AXIS_H = 22;
  const PLOT_TOP = 18;
  const PAD_L = 46;
  const PAD_R = 10;
  const plotW = Math.max(120, chartWidth - PAD_L - PAD_R);
  const plotH = H - AXIS_H - PLOT_TOP;
  const n = series.length;
  const gap = n > 40 ? 1 : 2;
  const bw = n > 0 ? Math.max(2, (plotW - gap * (n - 1)) / n) : 8;
  const maxVal = Math.max(...series.map((s) => s.credit), 1);
  const xOf = (i: number) => PAD_L + i * (bw + gap);
  const yOf = (v: number) => PLOT_TOP + plotH * (1 - v / maxVal);

  let peakIdx = 0;
  series.forEach((s, i) => {
    if (s.credit > (series[peakIdx]?.credit ?? 0)) peakIdx = i;
  });

  const shownLabels = useMemo(() => {
    const todayStr = report?.today ?? '';
    const cand: { i: number; cx: number; p: number }[] = [];
    series.forEach((s, i) => {
      const cx = xOf(i) + bw / 2;
      if (i === 0) cand.push({ i, cx, p: 3 });
      if (i % 5 === 0) cand.push({ i, cx, p: 2 });
      if (i === peakIdx) cand.push({ i, cx, p: 1 });
      if (s.day === todayStr) cand.push({ i, cx, p: 0 });
    });
    cand.sort((a, b) => a.p - b.p || a.i - b.i);
    const shown = new Set<number>();
    const placed: number[] = [];
    for (const c of cand) {
      if (shown.has(c.i)) continue;
      if (placed.some((px) => Math.abs(px - c.cx) < 36)) continue;
      placed.push(c.cx);
      shown.add(c.i);
    }
    return shown;
  }, [series, bw, peakIdx, report?.today]);

  return (
    <div className="panel-card">
      <div className="panel-head">
        <h2>积分消耗明细</h2>
        <button className="btn ghost sm" disabled={busy} onClick={refreshUsage}>
          {busy ? '刷新中…' : '拉取最新 30 天'}
        </button>
      </div>

      <div className="usage-tabs">
        <button
          className={`utab ${scope === 'all' ? 'active' : ''}`}
          onClick={() => setScope('all')}
        >
          全部账号
        </button>
        {(report?.accounts ?? []).map((a) => (
          <button
            key={a.uid}
            className={`utab ${scope === a.uid ? 'active' : ''}`}
            onClick={() => setScope(a.uid)}
          >
            {a.nickname || a.uid.slice(-4)}
          </button>
        ))}
      </div>

      {!currentSummary ? (
        <div className="usage-empty">还没有消耗数据，点右上角「拉取最新 30 天」从官网同步一次</div>
      ) : (
        <>
          <div className="usum">
            <div className="umetric">
              <span className="label">今日消耗</span>
              <strong>{fmtNum(currentSummary.today)}</strong>
            </div>
            <div className="umetric">
              <span className="label">区间合计</span>
              <strong>{fmtNum(currentSummary.total)}</strong>
            </div>
            <div className="umetric">
              <span className="label">日均（活跃日）</span>
              <strong>{fmtNum(currentSummary.avg)}</strong>
            </div>
            <div className="umetric">
              <span className="label">
                单日峰值{currentSummary.peakDay ? ` · ${currentSummary.peakDay.slice(5)}` : ''}
              </span>
              <strong>{fmtNum(currentSummary.peak)}</strong>
            </div>
          </div>
          <div className="usage-span">
            {currentStats?.from} ~ {currentStats?.to} · {currentSummary.activeDays} 天有消耗 · 共 {currentSummary.count} 次请求
          </div>
        </>
      )}

      <div className="usage-chart" ref={chartWrapRef}>
        {series.length > 0 && (
          <>
            <div className="uchart-wrap" onMouseLeave={() => setHoverTip(null)}>
              <svg className="uchart" width={chartWidth} height={H} viewBox={`0 0 ${chartWidth} ${H}`}>
                <defs>
                  <linearGradient id="ugNormal" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#6d8dff" />
                    <stop offset="100%" stopColor="#4a63c8" />
                  </linearGradient>
                  <linearGradient id="ugToday" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#9b8bff" />
                    <stop offset="100%" stopColor="#6b5bff" />
                  </linearGradient>
                </defs>

                {[0, maxVal / 2, maxVal].map((v, idx) => {
                  const y = yOf(v);
                  return (
                    <g key={idx}>
                      <line className="ugrid" x1={PAD_L} y1={y} x2={chartWidth - PAD_R} y2={y} />
                      <text className="uylab" x={PAD_L - 6} y={y + 3.5} textAnchor="end">
                        {Math.round(v)}
                      </text>
                    </g>
                  );
                })}

                {series.map((s, i) => {
                  const x = xOf(i);
                  const v = s.credit;
                  const y = v > 0 ? yOf(v) : PLOT_TOP + plotH;
                  const h = v > 0 ? Math.max(2, PLOT_TOP + plotH - y) : 1.5;
                  const tip = v > 0 ? `${s.day} · 消耗 ${fmtNum(v)} 分 · ${s.count} 次请求` : `${s.day} · 无消耗`;
                  return (
                    <g
                      key={s.day}
                      className="ucol"
                      onMouseMove={(e) => {
                        const rect = chartWrapRef.current?.getBoundingClientRect();
                        if (!rect) return;
                        const rx = Math.min(rect.width - 180, Math.max(0, e.clientX - rect.left + 12));
                        const ry = Math.max(0, e.clientY - rect.top - 32);
                        setHoverTip({ text: tip, x: rx, y: ry });
                      }}
                    >
                      <rect className="uhit" x={x - gap / 2} y={PLOT_TOP} width={bw + gap} height={plotH} />
                      <rect
                        className="ufill"
                        x={x}
                        y={y}
                        width={bw}
                        height={h}
                        rx={Math.min(2, bw / 2)}
                        fill={s.day === report?.today ? 'url(#ugToday)' : 'url(#ugNormal)'}
                      />
                    </g>
                  );
                })}

                {series.map((s, i) =>
                  shownLabels.has(i) ? (
                    <text
                      key={s.day}
                      className={s.day === report?.today ? 'ulab utoday' : 'ulab'}
                      x={xOf(i) + bw / 2}
                      y={PLOT_TOP + plotH + 15}
                      textAnchor="middle"
                    >
                      {s.day.slice(5)}
                    </text>
                  ) : null,
                )}

                {series[peakIdx] && series[peakIdx].credit > 0 && (
                  <text
                    className="upeak"
                    x={xOf(peakIdx) + bw / 2}
                    y={yOf(series[peakIdx].credit) - 5}
                    textAnchor="middle"
                  >
                    {fmtNum(series[peakIdx].credit)}
                  </text>
                )}
              </svg>
              {hoverTip && (
                <div className="utip" style={{ left: hoverTip.x, top: hoverTip.y }}>
                  {hoverTip.text}
                </div>
              )}
            </div>
            <div className="usage-axis">横轴为日期（每格一天，北京时间）；悬停看当天明细，今天高亮</div>
          </>
        )}
      </div>

      <div className="usage-cols">
        <div className="usage-col">
          <div className="usage-col-title">按模型</div>
          <BucketList map={modelBuckets} />
        </div>
        <div className="usage-col">
          <div className="usage-col-title">按客户端</div>
          <BucketList map={clientBuckets} />
        </div>
      </div>

      <p className="hint" style={{ marginTop: 14 }}>
        数据来自官网「积分消费明细」，严格按北京时间（UTC+8）切分汇总
        {currentStats?.updatedAt ? ` · 最后更新 ${fmtDate(currentStats.updatedAt)}` : ''}
      </p>
    </div>
  );
}

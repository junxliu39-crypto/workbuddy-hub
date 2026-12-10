import React, { useCallback, useEffect, useState } from 'react';
import type { AuthStatusResponse, StateResponse } from '@wb/shared';
import { AddAccountModal } from './components/AddAccountModal';
import { AuthGate } from './components/AuthGate';
import { StreakModal } from './components/StreakModal';
import { TasksModal } from './components/TasksModal';
import { ToastProvider, useToast } from './components/ToastProvider';
import { api, setUnauthorizedHandler } from './lib/api';
import { AccountsView } from './views/AccountsView';
import { GatewayView } from './views/GatewayView';
import { LogsView } from './views/LogsView';
import { SettingsView } from './views/SettingsView';
import { UsageView } from './views/UsageView';

type MainTab = 'accounts' | 'usage' | 'gateway' | 'logs' | 'settings';

function HubApp() {
  const toast = useToast();
  const [auth, setAuth] = useState<AuthStatusResponse | null>(null);
  const [stateData, setStateData] = useState<StateResponse | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [activeTab, setActiveTab] = useState<MainTab>('accounts');
  const [usageScope, setUsageScope] = useState('all');

  const [addOpen, setAddOpen] = useState(false);
  const [taskUid, setTaskUid] = useState<string | null>(null);
  const [streakUid, setStreakUid] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);

  const checkAuth = useCallback(async () => {
    const status = await api<AuthStatusResponse>('/api/auth/status');
    setAuth(status);
    return status;
  }, []);

  const refreshState = useCallback(async (): Promise<StateResponse> => {
    const data = await api<StateResponse>('/api/state');
    setStateData(data);
    setLoadedAt(Date.now());
    return data;
  }, []);

  const refreshStateVoid = useCallback(async (): Promise<void> => {
    await refreshState();
  }, [refreshState]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth((prev) => (prev ? { ...prev, authenticated: false } : { initialized: true, authenticated: false, version: '2.0' }));
    });
  }, []);

  useEffect(() => {
    checkAuth()
      .then(async (st) => {
        if (!st.authenticated) return;
        const stData = await refreshState();
        if (window.location.hash === '#add') setAddOpen(true);
        // Initial one-shot sync of tasks & streak on page load
        api('/api/tasks', { method: 'POST' })
          .then(() => refreshStateVoid())
          .catch(() => {});
        api('/api/streak')
          .then(() => refreshStateVoid())
          .catch(() => {});
        if (stData.accounts.some((a) => a.status !== 'expired' && !a.usageStats)) {
          api('/api/usage/refresh', { method: 'POST' })
            .then(() => refreshStateVoid())
            .catch(() => {});
        }
      })
      .catch((err) => toast(`初始化失败：${err instanceof Error ? err.message : String(err)}`, 'err'));
  }, [checkAuth, refreshState, refreshStateVoid, toast]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const timer = window.setInterval(() => {
      refreshState().catch(() => {});
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [auth?.authenticated, refreshState]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (addOpen) setAddOpen(false);
      else if (streakUid) setStreakUid(null);
      else if (taskUid) setTaskUid(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen, streakUid, taskUid]);

  if (!auth) {
    return (
      <div className="auth-wrap">
        <div className="dim">正在加载 WorkBuddy Hub…</div>
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <AuthGate
        initialized={auth.initialized}
        version={auth.version}
        onAuthenticated={async () => {
          await checkAuth();
          await refreshState();
        }}
      />
    );
  }

  const accounts = stateData?.accounts ?? [];
  const settings = stateData?.settings ?? {
    autoRun: true,
    tryRefresh: false,
    checkinIntervalMinutes: 15,
    checkinHourBj: 6,
    expiryWarnDays: 7,
    dailySummaryHourBj: 21,
    gatewayStrategy: 'balance_first' as const,
  };
  const summary = stateData?.summary ?? {
    remain: 0,
    total: 0,
    count: 0,
    claimedToday: 0,
    expiredCount: 0,
  };

  const toggleAutoRun = async (checked: boolean) => {
    await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ autoRun: checked }),
    });
    toast(checked ? '自动领取已开启' : '自动领取已关闭');
    await refreshState();
  };

  const runAll = async () => {
    setRunningAll(true);
    try {
      const r = await api<{ credited: number }>('/api/run', { method: 'POST' });
      toast(r.credited > 0 ? `全部完成，共领取 ${r.credited} 积分` : '全部完成，没有可领的积分', 'ok');
    } catch (err) {
      toast(`失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setRunningAll(false);
      await refreshState();
    }
  };

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    setAuth({ ...auth, authenticated: false });
  };

  const taskAcc = accounts.find((a) => a.uid === taskUid) ?? null;
  const streakAcc = accounts.find((a) => a.uid === streakUid) ?? null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo" />
          <div>
            <h1>
              积分托管 · Hub <span className="ver">v{stateData?.version || auth.version}</span>
            </h1>
            <p>
              {accounts.length
                ? `${accounts.length} 个账号 · 自动任务${settings.autoRun ? '开启' : '关闭'}`
                : '还没有添加账号'}
            </p>
          </div>
        </div>

        <div className="actions">
          <label className="switch" title="按北京时间自动签到、喵喵旅行与活跃保底">
            <input
              type="checkbox"
              checked={settings.autoRun}
              onChange={(e) => void toggleAutoRun(e.target.checked)}
            />
            <span>自动领取</span>
          </label>
          <button className="btn ghost" disabled={runningAll} onClick={runAll}>
            {runningAll ? '执行中…' : '全部领取'}
          </button>
          <button className="btn primary" onClick={() => setAddOpen(true)}>
            添加账号
          </button>
          <button className="btn ghost sm" onClick={logout} title="退出当前登录会话">
            退出
          </button>
        </div>
      </header>

      <nav className="nav-tabs">
        <button
          className={`nav-tab ${activeTab === 'accounts' ? 'active' : ''}`}
          onClick={() => setActiveTab('accounts')}
        >
          账号托管
        </button>
        <button
          className={`nav-tab ${activeTab === 'usage' ? 'active' : ''}`}
          onClick={() => {
            setUsageScope('all');
            setActiveTab('usage');
          }}
        >
          消耗统计
        </button>
        <button
          className={`nav-tab ${activeTab === 'gateway' ? 'active' : ''}`}
          onClick={() => setActiveTab('gateway')}
        >
          API 网关
        </button>
        <button
          className={`nav-tab ${activeTab === 'logs' ? 'active' : ''}`}
          onClick={() => setActiveTab('logs')}
        >
          调度日志
        </button>
        <button
          className={`nav-tab ${activeTab === 'settings' ? 'active' : ''}`}
          onClick={() => setActiveTab('settings')}
        >
          系统设置
        </button>
      </nav>

      {activeTab === 'accounts' && (
        <AccountsView
          accounts={accounts}
          summary={summary}
          loadedAt={loadedAt}
          tryRefresh={settings.tryRefresh}
          onRefreshState={refreshStateVoid}
          onOpenTasks={(uid) => setTaskUid(uid)}
          onOpenStreak={(uid) => setStreakUid(uid)}
          onOpenUsage={(uid) => {
            setUsageScope(uid);
            setActiveTab('usage');
          }}
        />
      )}

      {activeTab === 'usage' && <UsageView initialScope={usageScope} onRefreshState={refreshStateVoid} />}
      {activeTab === 'gateway' && <GatewayView />}
      {activeTab === 'logs' && <LogsView accounts={accounts} />}
      {activeTab === 'settings' && <SettingsView settings={settings} onRefreshState={refreshStateVoid} />}

      <AddAccountModal open={addOpen} onClose={() => setAddOpen(false)} onSuccess={refreshStateVoid} />
      <TasksModal account={taskAcc} onClose={() => setTaskUid(null)} onRefreshState={refreshStateVoid} />
      <StreakModal account={streakAcc} onClose={() => setStreakUid(null)} onRefreshState={refreshStateVoid} />
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <HubApp />
    </ToastProvider>
  );
}

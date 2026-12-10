import React, { useState } from 'react';
import { api } from '../lib/api';

interface AuthGateProps {
  initialized: boolean;
  version: string;
  onAuthenticated: () => void;
}

export function AuthGate({ initialized, version, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!password || password.length < 4) {
      setError('密码长度至少需要 4 位');
      return;
    }
    if (!initialized && password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      await api(initialized ? '/api/auth/login' : '/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={handleSubmit}>
        <div className="brand" style={{ marginBottom: 18 }}>
          <div className="logo" />
          <div>
            <h1>
              WorkBuddy Hub <span className="ver">v{version}</span>
            </h1>
            <p>{initialized ? '请输入管理密码登录面板' : '首次启动 · 请设置管理员密码'}</p>
          </div>
        </div>

        <div className="field" style={{ marginBottom: 12 }}>
          <label>{initialized ? '管理员密码' : '设置管理员密码（至少 4 位）'}</label>
          <input
            className="input"
            type="password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入密码…"
          />
        </div>

        {!initialized && (
          <div className="field" style={{ marginBottom: 14 }}>
            <label>确认密码</label>
            <input
              className="input"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入密码…"
            />
          </div>
        )}

        <button className="btn primary" style={{ width: '100%' }} disabled={busy}>
          {busy ? '验证中…' : initialized ? '登录' : '初始化并进入面板'}
        </button>

        {error && <p className="modal-error">{error}</p>}
      </form>
    </div>
  );
}

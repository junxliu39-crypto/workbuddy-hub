import React, { useEffect, useRef, useState } from 'react';
import type { AccountRealm } from '@wb/shared';
import { api } from '../lib/api';
import { useToast } from './ToastProvider';

interface AddAccountModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export function AddAccountModal({ open, onClose, onSuccess }: AddAccountModalProps) {
  const toast = useToast();
  const [tab, setTab] = useState<'qr' | 'token'>('qr');
  const [realm, setRealm] = useState<AccountRealm>('cn');
  const [qrId, setQrId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string>('');
  const [qrStatus, setQrStatus] = useState('请使用微信或浏览器扫码登录');
  const [qrKind, setQrKind] = useState<'' | 'ok' | 'err'>('');
  const [qrDimmed, setQrDimmed] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const timerRef = useRef<number | null>(null);
  const activeQrIdRef = useRef<string | null>(null);

  const stopPolling = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    activeQrIdRef.current = null;
  };

  const startQr = async (targetRealm: AccountRealm) => {
    stopPolling();
    setError('');
    setQrId(null);
    setAuthUrl('');
    setQrDimmed(false);
    setQrKind('');
    setQrStatus('正在生成二维码…');

    try {
      const res = await api<{ id: string; authUrl: string }>('/api/accounts/qr/start', {
        method: 'POST',
        body: JSON.stringify({ realm: targetRealm }),
      });
      setQrId(res.id);
      setAuthUrl(res.authUrl);
      activeQrIdRef.current = res.id;
      setQrStatus('请使用微信扫描二维码（或点击下方授权链接）');

      let sawScanned = false;
      const pollLoop = async () => {
        if (activeQrIdRef.current !== res.id) return;
        if (sawScanned) setQrStatus('正在完成登录并同步账号数据…');
        try {
          const r = await api<{ status: string; error?: string; account?: { nickname?: string; uid: string } }>(
            `/api/accounts/qr/${encodeURIComponent(res.id)}`,
          );
          if (activeQrIdRef.current !== res.id) return;

          if (r.status === 'scanned') {
            sawScanned = true;
            setQrDimmed(true);
            setQrStatus('已扫码，正在完成登录并同步账号数据…');
          } else if (r.status === 'confirmed') {
            stopPolling();
            setQrKind('ok');
            setQrStatus('登录成功，账号已加入');
            toast(`已添加：${r.account?.nickname || r.account?.uid || '新账号'}`, 'ok');
            await onSuccess();
            window.setTimeout(onClose, 800);
            return;
          } else if (r.status === 'expired') {
            stopPolling();
            setQrDimmed(true);
            setQrKind('err');
            setQrStatus(r.error || '二维码已失效，请点下方刷新');
            return;
          } else if (r.status === 'failed') {
            stopPolling();
            setQrDimmed(true);
            setQrKind('err');
            setQrStatus(`登录失败：${r.error || '未知原因'}`);
            setError(r.error || '换取 token 失败');
            return;
          }
        } catch {
          // ignore transient poll error
        }
        if (activeQrIdRef.current === res.id) {
          timerRef.current = window.setTimeout(pollLoop, 2000);
        }
      };
      void pollLoop();
    } catch (err) {
      setQrKind('err');
      const msg = err instanceof Error ? err.message : String(err);
      setQrStatus(`二维码生成失败：${msg}`);
      setError(`无法创建扫码会话：${msg}。可以切到「粘贴 Token」手动添加。`);
    }
  };

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    if (tab === 'qr') {
      void startQr(realm);
    } else {
      stopPolling();
    }
    return () => stopPolling();
  }, [open, tab, realm]);

  if (!open) return null;

  const submitToken = async () => {
    const token = tokenInput.trim();
    if (!token) {
      setError('请先粘贴 token');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const r = await api<{ account: { nickname: string; uid: string } }>('/api/accounts/token', {
        method: 'POST',
        body: JSON.stringify({ token, realm }),
      });
      toast(`已添加：${r.account?.nickname || r.account?.uid}`, 'ok');
      setTokenInput('');
      await onSuccess();
      window.setTimeout(onClose, 500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>添加账号</h2>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="field" style={{ marginBottom: 12 }}>
          <label>站点区域</label>
          <select
            className="select"
            value={realm}
            onChange={(e) => setRealm(e.target.value as AccountRealm)}
          >
            <option value="cn">国内版 (workbuddy.cn)</option>
            <option value="global">国际版 (workbuddy.ai)</option>
          </select>
        </div>

        <div className="tabs">
          <button className={`tab ${tab === 'qr' ? 'active' : ''}`} onClick={() => setTab('qr')}>
            微信扫码
          </button>
          <button className={`tab ${tab === 'token' ? 'active' : ''}`} onClick={() => setTab('token')}>
            粘贴 Token
          </button>
        </div>

        {tab === 'qr' ? (
          <div>
            <div className="qr-wrap">
              <div className={`qr-box ${qrDimmed ? 'dimmed' : ''}`}>
                {qrId ? (
                  <img src={`/api/accounts/qr/${encodeURIComponent(qrId)}/image`} alt="扫码登录" />
                ) : (
                  <div className="qr-loading">正在生成二维码…</div>
                )}
              </div>
              <p className={`qr-status ${qrKind}`}>{qrStatus}</p>
              <div className="qr-actions">
                <button className="btn ghost sm" onClick={() => startQr(realm)}>
                  刷新二维码
                </button>
                {authUrl && (
                  <a className="btn ghost sm" href={authUrl} target="_blank" rel="noreferrer">
                    打开授权页
                  </a>
                )}
              </div>
            </div>
            <p className="hint">
              扫码确认后会自动加入账号池，无需再操作。token 与 refresh_token 均使用 AES-256-GCM 加密保存在本地数据库。
            </p>
          </div>
        ) : (
          <div>
            <textarea
              className="textarea"
              spellCheck={false}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="粘贴 accessToken（JWT，三段式，eyJhbGciOi…）"
            />
            <div className="token-actions">
              <button className="btn primary" disabled={submitting} onClick={submitToken}>
                {submitting ? '校验中…' : '添加'}
              </button>
            </div>
            <p className="hint">
              用于扫码失败时兜底：在官网登录后，从开发者工具任一请求的 <code>authorization</code> 头里复制 Bearer 后面的部分。
            </p>
          </div>
        )}

        {error && <p className="modal-error">{error}</p>}
      </div>
    </div>
  );
}

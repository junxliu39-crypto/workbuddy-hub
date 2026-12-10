import React, { createContext, useCallback, useContext, useState } from 'react';

interface ToastItem {
  id: number;
  msg: string;
  kind: '' | 'ok' | 'err';
}

const ToastContext = createContext<(msg: string, kind?: '' | 'ok' | 'err') => void>(() => {});

let nextId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((msg: string, kind: '' | 'ok' | 'err' = '') => {
    const id = nextId++;
    setItems((prev) => [...prev, { id, msg, kind }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, 2800);
  }, []);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toast-wrap">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

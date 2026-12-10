import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  secretKey?: string;
  adminPassword?: string;
  upstreamCn: string;
  upstreamAuthCn: string;
  upstreamGlobal: string;
  version: string;
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.PORT || 7791);
  return {
    port: Number.isFinite(port) && port > 0 ? port : 7791,
    host: process.env.HOST || '0.0.0.0',
    dataDir: path.resolve(process.env.WB_DATA_DIR || './data'),
    secretKey: process.env.WB_SECRET_KEY || undefined,
    adminPassword: process.env.WB_ADMIN_PASSWORD || undefined,
    upstreamCn: (process.env.WB_UPSTREAM_CN || 'https://www.workbuddy.cn').replace(/\/+$/, ''),
    upstreamAuthCn: (process.env.WB_UPSTREAM_AUTH_CN || 'https://copilot.tencent.com').replace(/\/+$/, ''),
    upstreamGlobal: (process.env.WB_UPSTREAM_GLOBAL || 'https://www.workbuddy.ai').replace(/\/+$/, ''),
    version: '2.0',
  };
}

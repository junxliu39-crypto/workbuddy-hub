import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'workbuddy.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS accounts (
      uid TEXT PRIMARY KEY,
      nickname TEXT NOT NULL,
      avatar TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'token',
      realm TEXT NOT NULL DEFAULT 'cn',
      access_token_enc TEXT NOT NULL,
      refresh_token_enc TEXT NOT NULL DEFAULT '',
      device_token_enc TEXT NOT NULL DEFAULT '',
      expires_at INTEGER,
      refresh_expires_at INTEGER,
      status TEXT NOT NULL DEFAULT 'ok',
      cooldown_until INTEGER,
      cooldown_reason TEXT,
      enabled_for_gateway INTEGER NOT NULL DEFAULT 1,
      usage_json TEXT NOT NULL DEFAULT '{}',
      buddy_json TEXT,
      today_json TEXT NOT NULL DEFAULT '{}',
      streak_json TEXT,
      heatmap_json TEXT,
      tasks_json TEXT,
      last_sync_at INTEGER,
      usage_synced_at INTEGER,
      task_due_at INTEGER,
      checkin_due_at INTEGER,
      activity_due_at INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_daily (
      uid TEXT NOT NULL,
      day_bj TEXT NOT NULL,
      credit REAL NOT NULL DEFAULT 0,
      req_count INTEGER NOT NULL DEFAULT 0,
      models_json TEXT NOT NULL DEFAULT '{}',
      clients_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (uid, day_bj)
    );

    CREATE TABLE IF NOT EXISTS execution_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uid TEXT,
      nickname TEXT,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      credit_delta REAL NOT NULL DEFAULT 0,
      summary TEXT NOT NULL,
      detail_json TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_exec_logs_created ON execution_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_exec_logs_uid_created ON execution_logs(uid, created_at DESC);

    CREATE TABLE IF NOT EXISTS gateway_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      rate_limit_rpm INTEGER NOT NULL DEFAULT 60,
      allowed_models_json TEXT NOT NULL DEFAULT '[]',
      total_requests INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      last_used_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gateway_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      api_key_id TEXT,
      api_key_name TEXT,
      account_uid TEXT,
      model TEXT NOT NULL,
      stream INTEGER NOT NULL DEFAULT 0,
      status_code INTEGER NOT NULL,
      error_kind TEXT,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_gw_logs_created ON gateway_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS notify_channels (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_enc TEXT NOT NULL,
      events_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notify_dedup (
      dedup_key TEXT PRIMARY KEY,
      sent_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  const accountCols = db.prepare('PRAGMA table_info(accounts)').all() as { name?: string }[];
  if (!accountCols.some((c) => c.name === 'usage_synced_at')) {
    db.exec('ALTER TABLE accounts ADD COLUMN usage_synced_at INTEGER;');
  }
  return db;
}

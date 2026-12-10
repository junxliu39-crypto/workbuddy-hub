import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CryptoBox,
  generateApiKey,
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../utils/crypto.js';
import { bjClock, bjTimeTodayOrTomorrow, nextDayStr, parseBjDay, utcNaiveToBjDay } from '../utils/time.js';

const tempDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('CryptoBox & auth helpers', () => {
  it('encrypts and decrypts with AES-256-GCM and rejects tampering', () => {
    const dir = makeTmpDir();
    const box = new CryptoBox(dir);
    const cipher = box.encrypt('eyJhbGciOiJIUzI1NiJ9.secret');
    expect(cipher.startsWith('v1:')).toBe(true);
    expect(box.decrypt(cipher)).toBe('eyJhbGciOiJIUzI1NiJ9.secret');

    const parts = cipher.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}00`;
    expect(() => box.decrypt(tampered)).toThrow();
  });

  it('persists generated secret key across restarts', () => {
    const dir = makeTmpDir();
    const box1 = new CryptoBox(dir);
    const enc = box1.encrypt('hello-world');
    const box2 = new CryptoBox(dir);
    expect(box2.decrypt(enc)).toBe('hello-world');
  });

  it('hashes and verifies scrypt passwords and session tokens', () => {
    const hash = hashPassword('super-secret-123');
    expect(verifyPassword('super-secret-123', hash)).toBe(true);
    expect(verifyPassword('wrong-password', hash)).toBe(false);

    const secret = Buffer.alloc(32, 7);
    const token = signSessionToken('admin', secret, 3600);
    expect(verifySessionToken(token, secret)?.sub).toBe('admin');
    expect(verifySessionToken(`${token}x`, secret)).toBeNull();
  });

  it('generates prefixed gateway API keys', () => {
    const k = generateApiKey();
    expect(k.plaintext.startsWith('wb-sk-')).toBe(true);
    expect(k.hash).toHaveLength(64);
  });
});

describe('Beijing timezone helpers (UTC+8)', () => {
  it('converts UTC naive timestamps across midnight to Beijing calendar day', () => {
    // 2026-12-07 16:30:00 UTC == 2026-12-08 00:30:00 Beijing (UTC+8)
    expect(utcNaiveToBjDay('2026-12-07 16:30:00')).toBe('2026-12-08');
    // 2026-12-07 15:59:59 UTC == 2026-12-07 23:59:59 Beijing
    expect(utcNaiveToBjDay('2026-12-07 15:59:59')).toBe('2026-12-07');
  });

  it('formats bjClock deterministically in Asia/Shanghai', () => {
    const ts = Date.UTC(2026, 11, 7, 22, 5, 0); // 2026-12-08 06:05:00 BJ
    const c = bjClock(ts);
    expect(c.day).toBe('2026-12-08');
    expect(c.hhmm).toBe('06:05');
    expect(c.hour).toBe(6);
  });

  it('advances calendar days cleanly without TZ drift', () => {
    expect(nextDayStr('2026-12-31')).toBe('2027-01-01');
  });

  it('computes today or tomorrow Beijing alarm accurately', () => {
    // 2026-12-08 05:00:00 BJ = 2026-12-07 21:00:00 UTC
    const nowBefore = Date.UTC(2026, 11, 7, 21, 0, 0);
    const targetSameDay = bjTimeTodayOrTomorrow(6, 10, 0, nowBefore);
    expect(bjClock(targetSameDay).day).toBe('2026-12-08');
    expect(bjClock(targetSameDay).hhmm).toBe('06:10');

    // 2026-12-08 07:00:00 BJ = 2026-12-07 23:00:00 UTC
    const nowAfter = Date.UTC(2026, 11, 7, 23, 0, 0);
    const targetNextDay = bjTimeTodayOrTomorrow(6, 10, 0, nowAfter);
    expect(bjClock(targetNextDay).day).toBe('2026-12-09');
    expect(bjClock(targetNextDay).hhmm).toBe('06:10');
  });

  it('parses Beijing day from naive, ISO UTC, slash, and epoch timestamps', () => {
    expect(parseBjDay('2026-12-09 09:08:00')).toBe('2026-12-09');
    expect(parseBjDay('2026/12/09 09:08:00')).toBe('2026-12-09');
    // 2026-12-08T18:00:00Z == 2026-12-09 02:00:00 Beijing
    expect(parseBjDay('2026-12-08T18:00:00Z')).toBe('2026-12-09');
    const ms = Date.UTC(2026, 11, 8, 18, 0, 0); // 2026-12-09 02:00:00 BJ
    expect(parseBjDay(ms)).toBe('2026-12-09');
    expect(parseBjDay(Math.floor(ms / 1000))).toBe('2026-12-09');
    expect(parseBjDay(String(ms))).toBe('2026-12-09');
  });
});

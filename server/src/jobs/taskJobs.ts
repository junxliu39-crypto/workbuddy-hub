import crypto from 'node:crypto';
import type { TaskItem, TaskJobItemResult, TaskJobState } from '@wb/shared';
import type { AccountInternal, StoreRepository } from '../store/repositories.js';
import { ACTION_ORDER, TASK_ACTIONS, type UpstreamCredentials, type WorkBuddyClient } from '../upstream/index.js';

const ACTION_CODES = new Set(TASK_ACTIONS.map((a) => a.code));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class TaskJobManager {
  private readonly activeByUid = new Map<string, TaskJobState>();
  private readonly jobsById = new Map<string, TaskJobState>();

  constructor(
    private readonly store: StoreRepository,
    private readonly client: WorkBuddyClient,
    private readonly pollDelayMs = 2000,
    private readonly acceptDelayMs = 800,
  ) {}

  getActiveJob(uid: string): TaskJobState | null {
    const job = this.activeByUid.get(uid);
    return job && job.status === 'running' ? job : null;
  }

  getJob(jobId: string): TaskJobState | null {
    return this.jobsById.get(jobId) ?? null;
  }

  startJob(uid: string, targetCode?: string): { started: boolean; jobId?: string; reason?: string } {
    const existing = this.activeByUid.get(uid);
    if (existing && existing.status === 'running') {
      return { started: false, jobId: existing.jobId, reason: '该账号已有成长任务正在执行中' };
    }
    const acc = this.store.getAccountInternal(uid);
    if (!acc) return { started: false, reason: '账号不存在' };
    if (acc.status === 'expired') return { started: false, reason: '账号登录已失效，请重新扫码或更新 Token' };

    const jobId = crypto.randomUUID();
    const job: TaskJobState = {
      jobId,
      uid,
      status: 'running',
      current: '准备同步任务列表…',
      total: 0,
      results: [],
      startedAt: Date.now(),
    };
    this.activeByUid.set(uid, job);
    this.jobsById.set(jobId, job);

    void this.executeJob(job, acc, targetCode);
    return { started: true, jobId };
  }

  async waitForJob(jobId: string, timeoutMs = 30_000): Promise<TaskJobState | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const job = this.jobsById.get(jobId);
      if (!job || job.status !== 'running') return job ?? null;
      await sleep(30);
    }
    return this.jobsById.get(jobId) ?? null;
  }

  private sortCandidates(tasks: TaskItem[]): TaskItem[] {
    return [...tasks].sort(
      (a, b) => (ACTION_ORDER.get(a.code) ?? 999) - (ACTION_ORDER.get(b.code) ?? 999) || a.code.localeCompare(b.code),
    );
  }

  private pickCandidates(tasks: TaskItem[], targetCode?: string, excludeCodes = new Set<string>()): TaskItem[] {
    const filtered = tasks.filter((t) => {
      if (t.state === 'done' || t.locked || excludeCodes.has(t.code)) return false;
      if (targetCode) return t.code === targetCode;
      return t.state === 'claimable' || ACTION_CODES.has(t.code);
    });
    return this.sortCandidates(filtered);
  }

  private async executeJob(job: TaskJobState, acc: AccountInternal, targetCode?: string): Promise<void> {
    const creds: UpstreamCredentials = {
      uid: acc.uid,
      nickname: acc.nickname,
      realm: acc.realm,
      accessToken: acc.accessToken,
      refreshToken: acc.refreshToken,
      deviceToken: acc.deviceToken,
    };

    try {
      const summary = await this.client.tasks.listTasks(creds);
      this.store.updateAccountFields(acc.uid, { tasks: summary });

      const candidates = this.pickCandidates(summary.tasks, targetCode);
      if (candidates.length === 0) {
        job.status = 'skipped';
        job.current = '';
        job.error = targetCode ? '该任务已完成或没有可执行的自动动作' : '没有可自动执行的未完成任务';
        job.finishedAt = Date.now();
        return;
      }

      // Batch accept all unaccepted tasks first
      const toAccept = candidates.filter((t) => t.state === 'todo').map((t) => t.code);
      if (toAccept.length > 0) {
        job.current = `批量报名 ${toAccept.length} 项任务…`;
        await this.client.tasks.acceptTasks(creds, toAccept).catch(() => null);
        if (this.acceptDelayMs > 0) await sleep(this.acceptDelayMs);
      }

      const attempted = new Set<string>();
      job.total = candidates.length;

      for (const task of candidates) {
        attempted.add(task.code);
        job.current = `${task.title} (${task.code})`;
        const result = await this.runSingleTask(creds, task);
        job.results.push(result);
        if (this.acceptDelayMs > 0) await sleep(this.acceptDelayMs);
      }

      // If running all and first_buddy finished, re-check once for newly unlocked tasks
      if (!targetCode && job.results.some((r) => r.code === 'first_buddy' && r.status === 'done')) {
        const refreshed = await this.client.tasks.listTasks(creds).catch(() => null);
        if (refreshed) {
          const unlocked = this.pickCandidates(refreshed.tasks, undefined, attempted);
          if (unlocked.length > 0) {
            job.total += unlocked.length;
            const unlockedAccept = unlocked.filter((t) => t.state === 'todo').map((t) => t.code);
            if (unlockedAccept.length > 0) {
              await this.client.tasks.acceptTasks(creds, unlockedAccept).catch(() => null);
              if (this.acceptDelayMs > 0) await sleep(this.acceptDelayMs);
            }
            for (const task of unlocked) {
              attempted.add(task.code);
              job.current = `${task.title} (${task.code})`;
              const result = await this.runSingleTask(creds, task);
              job.results.push(result);
            }
          }
        }
      }

      // Final refresh of tasks, balance, and buddy status
      const [latestTasks, latestBalance, latestBuddy] = await Promise.allSettled([
        this.client.tasks.listTasks(creds),
        this.client.billing.fetchResourceBalance(creds),
        this.client.travel.getTravelStatus(creds),
      ]);
      const patch: Parameters<StoreRepository['updateAccountFields']>[1] = {};
      if (latestTasks.status === 'fulfilled') patch.tasks = latestTasks.value;
      if (latestBalance.status === 'fulfilled') patch.usage = latestBalance.value;
      if (latestBuddy.status === 'fulfilled') patch.buddy = latestBuddy.value;
      this.store.updateAccountFields(acc.uid, patch);

      const credit = job.results.reduce((s, r) => s + (r.credit || 0), 0);
      const doneCnt = job.results.filter((r) => r.status === 'done').length;
      this.store.addExecutionLog({
        uid: acc.uid,
        nickname: acc.nickname,
        category: 'task',
        action: targetCode ? `auto:${targetCode}` : 'auto:all',
        status: doneCnt > 0 ? 'ok' : 'warn',
        creditDelta: credit,
        summary: `成长任务执行结束：完成 ${doneCnt}/${job.results.length}${credit > 0 ? `，+${credit} 积分` : ''}`,
        detail: job.results,
        durationMs: Date.now() - job.startedAt,
      });

      job.status = 'completed';
      job.current = '';
      job.finishedAt = Date.now();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      job.status = 'error';
      job.current = '';
      job.error = msg;
      job.finishedAt = Date.now();
      this.store.addExecutionLog({
        uid: acc.uid,
        nickname: acc.nickname,
        category: 'task',
        action: targetCode ? `auto:${targetCode}` : 'auto:all',
        status: 'error',
        summary: `成长任务执行失败：${msg}`,
        durationMs: Date.now() - job.startedAt,
      });
    }
  }

  private async waitForTaskScoring(creds: UpstreamCredentials, code: string): Promise<TaskItem | null> {
    for (let i = 0; i < 4; i++) {
      if (this.pollDelayMs > 0) await sleep(this.pollDelayMs);
      try {
        const sum = await this.client.tasks.listTasks(creds);
        const found = sum.tasks.find((t) => t.code === code) ?? null;
        if (!found || found.state === 'done' || found.state === 'claimable') {
          return found;
        }
      } catch {
        // retry
      }
    }
    return null;
  }

  private async runSingleTask(creds: UpstreamCredentials, task: TaskItem): Promise<TaskJobItemResult> {
    try {
      let currentTask: TaskItem | null = task;

      // first_buddy must always run agreement + buddy/first even when progress is 1/1
      if (task.state !== 'claimable' || task.code === 'first_buddy') {
        if (!ACTION_CODES.has(task.code)) {
          return { code: task.code, title: task.title, status: 'skipped', message: '无自动动作' };
        }
        await this.client.tasks.runActionForTask(creds, task);
        const scored = await this.waitForTaskScoring(creds, task.code);
        if (scored) currentTask = scored;
      }

      if (currentTask.state === 'done') {
        return {
          code: task.code,
          title: task.title,
          status: 'done',
          credit: currentTask.credit || task.credit,
          energy: currentTask.energy || task.energy,
          message: '已完成并到账',
        };
      }

      if (currentTask.state !== 'claimable') {
        return {
          code: task.code,
          title: task.title,
          status: 'awaiting_progress',
          message: '已上报行为事件，等待服务端异步计分后重试',
        };
      }

      try {
        const reward = await this.client.tasks.claimReward(creds, task.code);
        return {
          code: task.code,
          title: task.title,
          status: 'done',
          credit: reward.credit || currentTask.credit || task.credit,
          energy: reward.energy || currentTask.energy || task.energy,
        };
      } catch (claimErr) {
        // Re-check if already auto-claimed
        const recheck = await this.client.tasks
          .listTasks(creds)
          .then((s) => s.tasks.find((t) => t.code === task.code))
          .catch(() => null);
        if (recheck?.state === 'done') {
          return {
            code: task.code,
            title: task.title,
            status: 'done',
            credit: recheck.credit || task.credit,
            energy: recheck.energy || task.energy,
          };
        }
        return {
          code: task.code,
          title: task.title,
          status: 'claim_pending',
          message: claimErr instanceof Error ? claimErr.message : String(claimErr),
        };
      }
    } catch (err) {
      return {
        code: task.code,
        title: task.title,
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

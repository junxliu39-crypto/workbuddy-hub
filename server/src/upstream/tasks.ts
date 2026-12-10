import crypto from 'node:crypto';
import type { TaskActionDef, TaskItem, TaskState, TaskSummary } from '@wb/shared';
import { buildWebHeaders, resolveWebBase } from './headers.js';
import type { WorkBuddyHttp } from './http.js';
import {
  buildAutomationCreateEvent,
  buildBuddyAppSequence,
  buildDesktopChatSequence,
  buildExpertActualUseEvent,
  buildExpertSummonSequence,
  buildPlaybookPromptSequence,
  buildTemplateUseSequence,
  type MarketExpert,
  type UpstreamReportService,
} from './report.js';
import type { UpstreamCredentials } from './types.js';

const TASKS_LIST_PATH = '/v2/activity/growth/tasks';
const TASKS_ACCEPT_PATH = '/v2/activity/growth/tasks/accept';

export const TASK_ACTIONS: TaskActionDef[] = [
  { code: 'first_buddy', desc: '上报解锁 → 同意协议 → 领养第一只 Buddy' },
  { code: 'chat_5', desc: '上报 5 条对话活跃事件（自动补足差额）' },
  { code: 'RichMeow_Chat', desc: '桌面指纹对话事件链' },
  { code: 'Buddy_App', desc: '进入 Buddy 应用五连事件' },
  { code: 'automation_1', desc: '定时任务创建事件' },
  { code: 'Library_read', desc: '资料库介绍阅读事件' },
  { code: 'template_5', desc: '使用模板创建任务事件组 ×5' },
  { code: 'playbook_prompt', desc: '灵感案例发送 Prompt 事件组' },
  { code: 'Hp_Appearance', desc: '设置主题 + 皮肤生效事件' },
  { code: 'skill_1', desc: '真实对话 + skill_info 技能加载事件' },
  { code: 'expert_5', desc: '真实专家召唤+使用链 ×5' },
  { code: 'Expert_team_use_3', desc: '真实专家团召唤+使用链 ×3' },
  { code: 'Expert_lighthouse', desc: '轻量云专家召唤+使用链' },
  { code: 'WorkBuddy_Valorant', desc: '无畏契约拼豆专家召唤+使用链' },
  { code: 'expert_use_maidehao', desc: '中国电商运营专家召唤+使用链' },
  { code: 'expert_use_douyinyin', desc: '抖音策略师召唤+使用链' },
  { code: 'expert_use_shangjia_xuanchuan', desc: '商家宣传页与海报设计师召唤+使用链' },
  { code: 'expert_use_bowangwang', desc: '直播电商教练召唤+使用链' },
];

export const ACTION_ORDER = new Map<string, number>(TASK_ACTIONS.map((a, idx) => [a.code, idx]));

const EXPERT_SPECS: Record<string, MarketExpert> = {
  Expert_lighthouse: {
    expert_id: 'ex_2cvvUZQhDyeJ',
    expert_type: 'agent',
    display_name_zh: '腾讯轻量云专家',
    profession_zh: '腾讯轻量云专家',
    version: '1.0.2',
  },
  WorkBuddy_Valorant: {
    expert_id: 'ex_xQHHD1u5Jkua',
    expert_type: 'agent',
    display_name_zh: '无畏契约拼豆专家',
    profession_zh: '无畏契约拼豆专家',
    version: '1.2.1',
  },
  expert_use_maidehao: {
    expert_id: 'ex_GDl31WahyIH0',
    expert_type: 'agent',
    display_name_zh: '卖得好',
    profession_zh: '中国电商运营专家',
    version: '1.0.1',
  },
  expert_use_douyinyin: {
    expert_id: 'ex_FbY5nlWTqDod',
    expert_type: 'agent',
    display_name_zh: '斗音音',
    profession_zh: '抖音策略师',
    version: '1.0.2',
  },
  expert_use_shangjia_xuanchuan: {
    expert_id: 'ex_Weo3x2EZuSDm',
    expert_type: 'agent',
    display_name_zh: '商家宣传设计师',
    profession_zh: '商家宣传页与海报设计师',
    version: '1.6.0',
  },
  expert_use_bowangwang: {
    expert_id: 'ex_WZY136wV5aMt',
    expert_type: 'agent',
    display_name_zh: '播旺旺',
    profession_zh: '直播电商教练',
    version: '1.0.2',
  },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function deriveTaskState(raw: Record<string, unknown>, current: number | null, target: number | null): TaskState {
  const acceptStatus = String(raw.accept_status ?? '').toLowerCase();
  const status = String(raw.status ?? '').toLowerCase();
  if (acceptStatus === 'claimed' || status === 'claimed') return 'done';
  const reached =
    Boolean(raw.claimable) ||
    status === 'complete' ||
    status === 'completed' ||
    (current !== null && target !== null && target > 0 && current >= target);
  if (reached) return 'claimable';
  if (current !== null && current > 0) return 'doing';
  if (acceptStatus === 'accepted') return 'accepted';
  return 'todo';
}

export class UpstreamTaskService {
  constructor(
    private readonly http: WorkBuddyHttp,
    private readonly report: UpstreamReportService,
  ) {}

  async listTasks(creds: UpstreamCredentials): Promise<TaskSummary> {
    const data = await this.http.growthJson<unknown>(creds, 'GET', TASKS_LIST_PATH);
    const list: unknown[] = Array.isArray(data)
      ? data
      : typeof data === 'object' && data !== null
        ? ((data as Record<string, unknown>).tasks as unknown[]) ??
          ((data as Record<string, unknown>).list as unknown[]) ??
          []
        : [];

    const tasks: TaskItem[] = [];
    for (const rawItem of list) {
      if (typeof rawItem !== 'object' || rawItem === null) continue;
      const r = rawItem as Record<string, unknown>;
      const code = String(r.task_code ?? r.code ?? '').trim();
      if (!code) continue;
      const prog = typeof r.progress === 'object' && r.progress !== null ? (r.progress as Record<string, unknown>) : null;
      const currentRaw = prog?.current ?? r.current;
      const targetRaw = prog?.target ?? r.target;
      const current = currentRaw !== undefined && currentRaw !== null ? Number(currentRaw) : null;
      const target = targetRaw !== undefined && targetRaw !== null ? Number(targetRaw) : null;

      const state = deriveTaskState(r, current, target);
      tasks.push({
        code,
        title: String(r.title ?? code),
        desc: String(r.task_desc ?? r.description ?? ''),
        state,
        current,
        target,
        credit: Number(r.reward_credit ?? r.credit ?? 0) || 0,
        energy: Number(r.reward_energy ?? r.energy ?? 0) || 0,
        endAt: typeof r.valid_end === 'string' ? r.valid_end : null,
        taskType: typeof r.task_type === 'string' ? r.task_type : undefined,
        locked: Boolean(r.locked),
        jumpUrl: typeof r.jump_url === 'string' ? r.jump_url : undefined,
      });
    }

    const claimed = tasks.filter((t) => t.state === 'done').length;
    const claimable = tasks.filter((t) => t.state === 'claimable').length;
    return {
      fetchedAt: Date.now(),
      total: tasks.length,
      claimed,
      unfinished: tasks.length - claimed,
      claimable,
      tasks,
    };
  }

  async acceptTasks(creds: UpstreamCredentials, codes: string[]): Promise<void> {
    if (!codes.length) return;
    await this.http.growthJson(creds, 'POST', TASKS_ACCEPT_PATH, { task_codes: codes });
  }

  async claimReward(creds: UpstreamCredentials, code: string): Promise<{ credit: number; energy: number }> {
    const base = resolveWebBase(creds.realm, this.http.bases);
    const url = `${base}/activity/growth/tasks/${encodeURIComponent(code)}/claim`;
    const headers: Record<string, string> = {
      ...buildWebHeaders(creds, '/profile/growth-center'),
    };
    if (creds.uid) headers['X-User-Id'] = creds.uid;
    const { envelope, raw } = await this.http.requestJsonEnvelope<Record<string, unknown>>(url, 'POST', headers);
    const d = (envelope.data ?? raw) as Record<string, unknown>;
    if (d?.already_claimed) {
      return { credit: 0, energy: 0 };
    }
    return {
      credit: Number(d?.credit ?? d?.reward_credit ?? 0) || 0,
      energy: Number(d?.energy ?? d?.reward_energy ?? 0) || 0,
    };
  }

  private async runExpertLocal(creds: UpstreamCredentials, spec: MarketExpert): Promise<void> {
    let expert = spec;
    try {
      const list = await this.report.marketExpertList(creds, { keyword: spec.profession_zh });
      const found = list.find((m) => m.expert_id === spec.expert_id);
      if (found) expert = found;
    } catch {
      // fall back to static spec
    }

    await this.report.sendDesktopEvents(creds, buildExpertSummonSequence(expert));
    const { conversationId, requestId } = await this.report.desktopChatWithExpert(creds, expert.expert_id);
    const tail = requestId.length > 8 ? requestId.slice(-8) : requestId;
    const events = buildDesktopChatSequence(conversationId, requestId, `msg-${tail}`, 'fast-model', 'fast-model');
    for (const ev of events) {
      if (ev.eventCode === 'agent_task_created') {
        ev.has_expert = true;
        ev.expert_id = expert.expert_id;
        ev.expert_name = expert.display_name_zh;
        ev.expert_industry_id = '';
      }
    }
    events.push(buildExpertActualUseEvent(expert, conversationId, requestId, true));
    await this.report.sendDesktopEvents(creds, events);
  }

  private async runExpertBatch(creds: UpstreamCredentials, expertType: 'agent' | 'team', count: number): Promise<void> {
    const experts = await this.report.marketExpertList(creds, { expertType });
    if (!experts.length) throw new Error(`专家市场 (${expertType}) 列表为空`);

    const limit = Math.min(count, experts.length);
    for (let i = 0; i < limit; i++) {
      const e = experts[i];
      await this.report.sendDesktopEvents(creds, buildExpertSummonSequence(e));
      const { conversationId, requestId } = await this.report.desktopChatWithExpert(creds, e.expert_id);
      const tail = requestId.length > 8 ? requestId.slice(-8) : requestId;
      const events = buildDesktopChatSequence(conversationId, requestId, `msg-${tail}`, 'fast-model', 'fast-model');
      for (const ev of events) {
        if (ev.eventCode === 'agent_task_created') {
          ev.has_expert = true;
          ev.expert_id = e.expert_id;
          ev.expert_name = e.display_name_zh;
          ev.expert_industry_id = '';
        }
      }
      events.push(buildExpertActualUseEvent(e, conversationId, requestId, false));
      await this.report.sendDesktopEvents(creds, events);
      if (i < limit - 1) await sleep(2000);
    }
  }

  async runActionForTask(creds: UpstreamCredentials, task: TaskItem): Promise<void> {
    if (task.state === 'todo') {
      await this.acceptTasks(creds, [task.code]).catch(() => null);
    }

    switch (task.code) {
      case 'first_buddy': {
        await this.report.reportChatActivity(creds);
        await sleep(1050);
        await this.http.growthJson(creds, 'POST', '/activity/growth/buddy/agreement', { agree: true }).catch(() => null);
        await this.http.growthJson(creds, 'POST', '/activity/growth/buddy/first', {});
        return;
      }

      case 'chat_5': {
        const target = task.target && task.target > 0 ? task.target : 5;
        const need = Math.max(1, target - (task.current ?? 0));
        for (let i = 0; i < need; i++) {
          await this.report.reportChatActivity(creds);
          if (i < need - 1) await sleep(1050);
        }
        return;
      }

      case 'RichMeow_Chat': {
        const conv = crypto.randomUUID();
        const req = crypto.randomBytes(16).toString('hex');
        const msg = crypto.randomBytes(16).toString('hex');
        await this.report.sendDesktopEvents(
          creds,
          buildDesktopChatSequence(conv, req, msg, 'fast-model', 'fast-model'),
        );
        return;
      }

      case 'Buddy_App': {
        await this.report.sendDesktopEvents(
          creds,
          buildBuddyAppSequence('cb_y5Dy46tPQGGWtueMxXbe', '企鹅教师助手'),
        );
        return;
      }

      case 'automation_1': {
        await this.report.sendDesktopEvents(creds, [buildAutomationCreateEvent('自动化')]);
        return;
      }

      case 'Library_read': {
        await this.report.reportWebEvent(
          creds,
          'web_element_click',
          'https://www.workbuddy.cn/space/d/o0KWYeynteVv06UnAZqIFm',
          'library_doc_intro_click',
          'WorkBuddy资料库介绍',
        );
        return;
      }

      case 'template_5': {
        const templates: [string, string][] = [
          ['1', '深度研究'],
          ['2', '周报生成'],
          ['3', '竞品分析'],
          ['4', '活动策划'],
          ['5', '代码评审'],
        ];
        for (let i = 0; i < templates.length; i++) {
          const [id, name] = templates[i];
          await this.report.sendDesktopEvents(
            creds,
            buildTemplateUseSequence(crypto.randomUUID(), crypto.randomBytes(16).toString('hex'), id, name),
          );
          if (i < templates.length - 1) await sleep(300);
        }
        return;
      }

      case 'playbook_prompt': {
        await this.report.sendDesktopEvents(
          creds,
          buildPlaybookPromptSequence(
            crypto.randomUUID(),
            crypto.randomBytes(16).toString('hex'),
            'pm-gtm-launch-plan',
            '新产品上市 GTM 发布计划一页纸',
          ),
        );
        return;
      }

      case 'Hp_Appearance': {
        const themeKey = 'theme-tkmw7j';
        await this.report.setAppearanceTheme(creds, themeKey);
        await sleep(2000);
        await this.report.sendDesktopEvents(creds, [
          {
            eventCode: 'appearance_skin_apply',
            action: 'apply',
            source: 'settings_close',
            id: themeKey,
            vipLevel: 0,
            series: '',
            type: 'unknown',
          },
        ]);
        return;
      }

      case 'skill_1': {
        const { conversationId, requestId } = await this.report.desktopChatWithExpert(creds, '');
        const tail = requestId.length > 8 ? requestId.slice(-8) : requestId;
        const msgId = `msg-${tail}`;
        const events = buildDesktopChatSequence(conversationId, requestId, msgId, 'fast-model', 'fast-model');
        for (const ev of events) {
          if (ev.eventCode === 'chat_message_response') ev.finishReason = 'tool_calls';
        }
        events.push({
          eventCode: 'skill_info',
          id: '润泽小馆·日报撰写',
          skillId: 'skill_2097350077599879168',
          skillVersion: '1.0.0',
          toolStatus: 'success',
          fileCount: 56,
          source: 'workbuddy-desktop',
          conversationId,
          requestId,
          messageId: msgId,
          requestModelId: 'fast-model',
          requestModelName: 'fast-model',
          traceId: requestId,
        });
        await this.report.sendDesktopEvents(creds, events);
        return;
      }

      case 'expert_5':
        await this.runExpertBatch(creds, 'agent', 5);
        return;

      case 'Expert_team_use_3':
        await this.runExpertBatch(creds, 'team', 3);
        return;

      default: {
        const spec = EXPERT_SPECS[task.code];
        if (spec) {
          await this.runExpertLocal(creds, spec);
        }
      }
    }
  }
}

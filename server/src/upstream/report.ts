import crypto from 'node:crypto';
import {
  buildChatHeaders,
  CLIENT_VER_CN,
  CLIENT_VER_GLOBAL,
  resolveChatBase,
  resolveWebBase,
  rpcUserAgent,
} from './headers.js';
import type { WorkBuddyHttp } from './http.js';
import { classifyUpstreamError, type UpstreamCredentials } from './types.js';

const REPORT_PATH = '/v2/report';
const APPEARANCE_SET_PATH = '/v2/user-asset/appearance/set';
const MARKET_EXPERT_LIST_PATH = '/portal/operation-platform/market/expert/list';

const DESKTOP_VERSION_CN = CLIENT_VER_CN;
const DESKTOP_COMMIT_CN = 'ecace0f7028166695994300182295329b8b95449';
const DESKTOP_RELEASE_CN = 1794502169764;

const DESKTOP_VERSION_GLOBAL = CLIENT_VER_GLOBAL;
const DESKTOP_COMMIT_GLOBAL = '525fde106956c7265f8b4d8d93aadd139915588b';
const DESKTOP_RELEASE_GLOBAL = 1795618165629;

export interface MarketExpert {
  expert_id: string;
  expert_type: string;
  display_name_zh: string;
  profession_zh: string;
  version: string;
  categories?: unknown[];
}

export function deriveDesktopId(uid: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${uid}`, 'utf8').digest('hex').slice(0, 36);
}

export function buildDesktopFingerprint(creds: UpstreamCredentials): Record<string, unknown> {
  const now = Date.now();
  const isGlobal = creds.realm === 'global';
  const ver = isGlobal ? DESKTOP_VERSION_GLOBAL : DESKTOP_VERSION_CN;
  const commit = isGlobal ? DESKTOP_COMMIT_GLOBAL : DESKTOP_COMMIT_CN;
  const releaseDate = isGlobal ? DESKTOP_RELEASE_GLOBAL : DESKTOP_RELEASE_CN;

  const fp: Record<string, unknown> = {
    timezone: 'Asia/Shanghai',
    reportDelay: 2000,
    userId: creds.uid,
    username: creds.nickname || '',
    userNickname: creds.nickname || '',
    product: 'SaaS',
    releaseDate,
    commit,
    ideName: 'WorkBuddy',
    ideType: 'WorkBuddy',
    ideVersion: ver,
    machineId: deriveDesktopId(creds.uid, 'machine'),
    sessionId: deriveDesktopId(creds.uid, 'session'),
    extName: 'workbuddy-desktop',
    extVersion: ver,
    os: 'win32',
    arch: 'x64',
    osVersion: '10.0.28000',
    cpuModel: '11th Gen Intel(R) Core(TM) i5-11320H @ 3.20GHz',
    cpuCores: 8,
    memorySize: 16,
    timestamp: now,
    presentAt: now,
  };

  if (!isGlobal) {
    fp.qimei36 = deriveDesktopId(creds.uid, 'qimei');
  }

  return fp;
}

export function buildDesktopChatSequence(
  conversationId: string,
  requestId: string,
  messageId: string,
  modelId: string,
  modelName: string,
): Record<string, unknown>[] {
  return [
    {
      eventCode: 'agent_task_created',
      source: 'LOCAL',
      name: 'working',
      task_target: 'local',
      mode: 'craft',
      requestModelId: modelId,
      requestModelName: modelName,
      has_repo: false,
      repo_type: 'none',
      workspace_type: 'empty',
      has_connector: false,
      connector_types: [],
      has_mention: false,
      mention_types: [],
      has_template: false,
      action: '',
      template_name: '',
      has_expert: false,
      expert_id: '',
      expert_name: '',
      expert_industry_id: '',
      has_skill: false,
      skill_names: [],
      conversationId,
      messageId,
      buddyId: '',
      buddyName: '',
    },
    {
      eventCode: 'chat_message_send',
      messageId: `${messageId}-assistant`,
      historyCount: 0,
      isContextTruncated: false,
      currentStepCount: 1,
      traceId: requestId,
      rootRequestId: requestId,
      parentConversationId: conversationId,
      agentName: 'cli',
      agentType: 'main',
    },
    {
      eventCode: 'chat_request_send',
      inputLength: 24,
      isPlan: false,
      isAutoExecuteTerminal: false,
      isAutoModify: false,
      codebaseEnable: false,
      maxToken: 0,
      maxSteps: 500,
      temperature: 0,
      maxRetries: 0,
      mentionContexts: [],
      knowledgeId: [],
      knowledgeName: [],
      codebaseId: '',
      mentionContextCount: 0,
      command: '',
      recommendId: '',
      skillId: '',
      skillCount: 0,
      totalCount: 0,
      traceId: requestId,
      rootRequestId: requestId,
      parentConversationId: conversationId,
      agentName: 'cli',
      agentType: 'main',
      'codebuddy.session_id': conversationId,
      'codebuddy.conversation_request_id': requestId,
    },
    {
      eventCode: 'chat_message_response',
      messageId: `${messageId}-assistant`,
      responseModelId: modelId,
      inputToken: 120,
      outputToken: 80,
      totalToken: 200,
      cachedTokens: 0,
      cachedWriteTokens: 0,
      cachedMissTokens: 0,
      isSuccessful: true,
      messageErrorCode: '',
      finishReason: 'stop',
      firstTokenAt: Date.now(),
      traceId: requestId,
      conversationId,
      rootRequestId: requestId,
      parentConversationId: conversationId,
      agentName: 'cli',
      agentType: 'main',
      'codebuddy.session_id': conversationId,
      'codebuddy.conversation_request_id': requestId,
    },
    {
      eventCode: 'chat_message_status',
      messageId: `${messageId}-assistant`,
      messageErrorCode: '0',
      traceId: requestId,
      rootRequestId: requestId,
      parentConversationId: conversationId,
      agentName: 'cli',
      agentType: 'main',
    },
    {
      eventCode: 'chat_request_response',
      mode: 'craft',
      toolCallCount: 0,
      inputToken: 120,
      outputToken: 80,
      totalToken: 200,
      cachedTokens: 0,
      cachedWriteTokens: 0,
      cachedMissTokens: 0,
      isSuccessful: true,
      messageErrorCode: '',
      finishReason: 'stop',
      rootRequestId: requestId,
      parentConversationId: conversationId,
    },
  ];
}

export function buildBuddyAppSequence(buddyId: string, buddyName: string): Record<string, unknown>[] {
  const base = { mode: 'LOCAL', buddyId, buddyName };
  return [
    { ...base, eventCode: 'buddyapp_discover_click' },
    { ...base, eventCode: 'buddyapp_show', elementId: buddyId, elementName: buddyName, position: 2 },
    {
      ...base,
      eventCode: 'buddyapp_enter_click',
      elementId: buddyId,
      elementName: buddyName,
      position: 2,
      isFirstPage: true,
    },
    { ...base, eventCode: 'buddyapp_auth_confirm_click', elementId: buddyId, elementName: buddyName },
    { ...base, eventCode: 'buddyapp_bindaccount_skip_click', elementId: buddyId, elementName: buddyName },
  ];
}

export function buildAutomationCreateEvent(name: string): Record<string, unknown> {
  return {
    eventCode: 'automated_task_create_suc',
    name,
    source: 'manually',
    modelId: 'fast-model',
    modelIsThinking: true,
    connectorCount: 0,
    skills: '',
    skillCount: 0,
    scheduleType: 'once',
    mode: 'LOCAL',
  };
}

export function buildTemplateUseSequence(
  conversationId: string,
  requestId: string,
  templateId: string,
  templateName: string,
): Record<string, unknown>[] {
  return [
    ...buildDesktopChatSequence(conversationId, requestId, `msg-${templateId}`, 'fast-model', 'fast-model'),
    {
      eventCode: 'agent_task_created_with_template',
      mode: 'working',
      isCustomModel: false,
      id: templateId,
      name: templateName,
      requestId,
    },
    {
      eventCode: 'template_used',
      template_id: templateId,
      task_mode: 'working',
    },
  ];
}

export function buildPlaybookPromptSequence(
  conversationId: string,
  requestId: string,
  caseId: string,
  caseName: string,
): Record<string, unknown>[] {
  const payload = {
    id: caseId,
    name: caseName,
    type: 'document',
    categoryId: '',
    categoryName: '',
  };
  return [
    ...buildDesktopChatSequence(conversationId, requestId, 'msg-pb', 'fast-model', 'fast-model'),
    {
      eventCode: 'web_element_click',
      pageName: 'playbook_detail',
      elementId: 'playbook_ctaClick',
      elementName: caseName,
      source: 'discover',
    },
    {
      eventCode: 'playbook_cta_click',
      source: 'discover',
      position: 0,
      ...payload,
    },
    {
      eventCode: 'playbook_prompt_send',
      conversationId,
      requestId,
      ...payload,
    },
  ];
}

export function buildExpertSummonSequence(e: MarketExpert): Record<string, unknown>[] {
  const cat = Array.isArray(e.categories) && typeof e.categories[0] === 'string' ? e.categories[0] : 'expert-all';
  const ver = e.version || '1.0.0';
  return [
    {
      eventCode: 'web_element_click',
      source: e.expert_id,
      type: cat,
      version: ver,
      elementId: 'expert_summon_click',
      elementName: '立即召唤',
      pageURL: '/C:/Program%20Files/WorkBuddy/resources/app.asar/renderer/index.html',
    },
    {
      eventCode: 'expert_summon_click',
      id: e.expert_id,
      name: e.display_name_zh,
      expertTitle: e.profession_zh,
      type: 'expert-all',
      position: 0,
      expertType: e.expert_type || 'agent',
      version: ver,
      mode: 'LOCAL',
    },
    {
      eventCode: 'expert_summoned',
      id: e.expert_id,
      name: e.display_name_zh,
      expertTitle: e.profession_zh,
      type: 'expert-all',
    },
  ];
}

export function buildExpertActualUseEvent(
  e: MarketExpert,
  conversationId: string,
  requestId: string,
  localMode: boolean,
): Record<string, unknown> {
  const cat = Array.isArray(e.categories) && typeof e.categories[0] === 'string' ? e.categories[0] : 'expert-all';
  const ver = e.version || '1.0.0';
  const tail = requestId.length > 8 ? requestId.slice(-8) : requestId;
  return {
    eventCode: 'expert_actual_use',
    id: e.expert_id,
    name: e.display_name_zh,
    expertTitle: e.profession_zh,
    type: localMode ? '' : cat,
    expertType: e.expert_type || 'agent',
    source: 'builtin',
    version: ver,
    cost: localMode ? 0 : 9000,
    characterCount: 14,
    conversationId,
    requestId,
    messageId: `msg-${tail}`,
    requestModelId: 'fast-model',
    requestModelName: 'fast-model',
    mode: localMode ? 'LOCAL' : 'craft',
  };
}

const REQUEST_ID_REGEX = /"id":"((?:cmb-)?[0-9a-f]{32})"/;

export class UpstreamReportService {
  constructor(private readonly http: WorkBuddyHttp) {}

  private desktopHeaders(creds: UpstreamCredentials, host: string): Record<string, string> {
    const isGlobal = creds.realm === 'global';
    const ver = isGlobal ? DESKTOP_VERSION_GLOBAL : DESKTOP_VERSION_CN;
    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json;charset=UTF-8',
      'X-Request-ID': crypto.randomBytes(16).toString('hex'),
      'X-Product': 'SaaS',
      'User-Agent': rpcUserAgent(creds.realm),
      Authorization: `Bearer ${creds.accessToken}`,
      'X-User-Id': creds.uid,
      'X-Domain': host,
      'X-IDE-Version': ver,
      'X-Client-Version': ver,
      'X-Client-Platform': 'windows',
      'X-Client-Product': isGlobal ? 'workbuddy-ai' : 'WorkBuddy',
    };
    if (creds.deviceToken) headers['X-Device-Token'] = creds.deviceToken;
    return headers;
  }

  private resolveHost(baseUrl: string, fallback: string): string {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return fallback;
    }
  }

  async sendDesktopEvents(
    creds: UpstreamCredentials,
    events: Record<string, unknown>[],
  ): Promise<void> {
    if (!events.length) return;
    const base = resolveChatBase(creds.realm, this.http.bases);
    const host = this.resolveHost(base, creds.realm === 'global' ? 'www.workbuddy.ai' : 'www.workbuddy.cn');
    const fp = buildDesktopFingerprint(creds);
    const payload = events.map((ev) => ({ ...fp, ...ev }));
    await this.http.requestJsonEnvelope(`${base}${REPORT_PATH}`, 'POST', this.desktopHeaders(creds, host), payload);
  }

  async reportWebEvent(
    creds: UpstreamCredentials,
    eventCode: string,
    pageUrl: string,
    elementId: string,
    elementName: string,
  ): Promise<void> {
    const base = resolveWebBase(creds.realm, this.http.bases);
    const host = this.resolveHost(base, creds.realm === 'global' ? 'www.workbuddy.ai' : 'www.workbuddy.cn');
    const ev = {
      eventCode,
      timestamp: Date.now(),
      reportDelay: 0,
      pageURL: pageUrl,
      elementId,
      elementName,
      os: 'Win32',
      arch: '',
      osVersion: '10.0',
      userAgent: rpcUserAgent(creds.realm),
      machineId: deriveDesktopId(creds.uid, 'webmachine'),
      userId: creds.uid,
      userNickname: creds.nickname || '',
      enterpriseId: '',
    };
    await this.http.requestJsonEnvelope(`${base}${REPORT_PATH}`, 'POST', this.desktopHeaders(creds, host), [ev]);
  }

  async setAppearanceTheme(creds: UpstreamCredentials, resourceKey: string): Promise<void> {
    const base = resolveChatBase(creds.realm, this.http.bases);
    const host = this.resolveHost(base, creds.realm === 'global' ? 'www.workbuddy.ai' : 'www.workbuddy.cn');
    await this.http.requestJsonEnvelope(
      `${base}${APPEARANCE_SET_PATH}`,
      'POST',
      this.desktopHeaders(creds, host),
      { kind: 'theme', resource_key: resourceKey },
    );
  }

  async marketExpertList(
    creds: UpstreamCredentials,
    opts: { expertType?: string; keyword?: string } = {},
  ): Promise<MarketExpert[]> {
    const base = resolveChatBase(creds.realm, this.http.bases);
    const body: Record<string, unknown> = { page: 1, page_size: 20 };
    if (opts.keyword) {
      body.keyword = opts.keyword;
    } else {
      body.sort_by = 'reco_rank';
      body.sort_order = 'desc';
      if (opts.expertType) body.expert_type = opts.expertType;
    }
    const headers = {
      ...this.desktopHeaders(creds, base),
      'Content-Type': 'application/json',
    };
    const { envelope, raw } = await this.http.requestJsonEnvelope<Record<string, unknown>>(
      `${base}${MARKET_EXPERT_LIST_PATH}`,
      'POST',
      headers,
      body,
    );
    const data = (envelope.data ?? raw) as Record<string, unknown>;
    return Array.isArray(data?.experts) ? (data.experts as MarketExpert[]) : [];
  }

  async desktopChatWithExpert(
    creds: UpstreamCredentials,
    expertId = '',
  ): Promise<{ conversationId: string; requestId: string }> {
    const conversationId = crypto.randomUUID();
    const base = resolveChatBase(creds.realm, this.http.bases);
    const headers: Record<string, string> = {
      ...buildChatHeaders(creds),
      'X-Conversation-ID': conversationId,
      'X-Conversation-Request-ID': crypto.randomBytes(16).toString('hex'),
    };
    if (expertId) headers['X-Expert-Id'] = expertId;

    const resp = await this.http.requestRaw(
      `${base}/v2/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'fast-model',
          messages: [
            { role: 'system', content: 'You are a helpful assistant. 当前处于中文环境，使用简体中文回答。' },
            { role: 'user', content: '1+1等于几？直接回答。' },
          ],
          agent: 'cli',
          temperature: 1,
          stream: true,
          stream_options: { include_usage: true },
        }),
      },
      60_000,
    );

    if (!resp.ok) {
      const errText = await resp.text();
      throw classifyUpstreamError(resp.status, errText, resp.headers);
    }

    const text = await resp.text();
    const m = REQUEST_ID_REGEX.exec(text);
    if (!m) {
      throw new Error('SSE 中未找到服务端 requestId');
    }
    return { conversationId, requestId: m[1] };
  }

  async reportChatActivity(
    creds: UpstreamCredentials,
    opts?: {
      conversationId?: string;
      requestId?: string;
      modelId?: string;
      modelName?: string;
    },
  ): Promise<void> {
    const conversationId = opts?.conversationId || crypto.randomUUID();
    const requestId = opts?.requestId || crypto.randomBytes(16).toString('hex');
    const modelId = opts?.modelId || 'deepseek-v4.1-flash';
    const modelName = opts?.modelName || 'DeepSeek-V4.1-Flash';
    const traceId = crypto.randomBytes(16).toString('hex');

    await this.sendDesktopEvents(creds, [
      {
        eventCode: 'chat_request_send',
        mode: 'craft',
        conversationId,
        requestId,
        inputLength: 12,
        requestModelId: modelId,
        requestModelName: modelName,
        isPlan: false,
        isAutoExecuteTerminal: false,
        isAutoModify: false,
        codebaseEnable: false,
        isMaxMode: true,
        source: 'work',
        mentionContexts: [],
        knowledgeId: [],
        knowledgeName: [],
        codebaseId: '',
        mentionContextCount: 0,
        command: '',
        inputAttemptId: crypto.randomUUID(),
        recommendId: '',
        skillId: '',
        traceId,
        rootRequestId: requestId,
        parentConversationId: conversationId,
        agentName: 'cli',
        agentType: 'main',
        vcsType: 'unknown',
        vcsRepo: '',
        vcsBranchName: '',
        vcsRevId: '',
        buddyId: '',
        buddyName: '',
        'codebuddy.session_id': conversationId,
        'codebuddy.conversation_request_id': requestId,
      },
    ]);
  }
}

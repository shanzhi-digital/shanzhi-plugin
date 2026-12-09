import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccountManager, AUTH_REQUIRED_KIND } from './accounts.js';
import {
  ApiError,
  TASK_PRIORITIES,
  buildFullProjectUpdateBody,
  buildFullTaskUpdateBody,
  defaultApiClient,
  safeErrorMessage,
} from './api-client.js';
import {
  MAX_LONG_TEXT_LENGTH,
  dateText,
  invalid,
  optBool,
  optDate,
  optEnum,
  optInt,
  optNullableText,
  optStringList,
  optText,
  rejectUnknown,
  round,
  text,
  toKaneoIsoDate,
  toNumber,
} from './args.js';
import { defaultGithubClient, normalizeRepoName } from './github-client.js';
import { KANEO_PROMPT, PROMPT_SECTION_NAME, PROMPT_SECTION_ORDER } from './prompts.js';
import { registerKaneoRemote } from './remote-service.js';
import { toToolOutput } from './tool-output.js';

// 宿主包动态加载：独立跑 Node 单测时不要求任何 npm 依赖。
let hostTypert = null;
let hostAppendPluginRecord = null;
try {
  const sessionMod = await import('@deepseek-ai/dsh-session');
  hostAppendPluginRecord = sessionMod.appendPluginRecord || null;
} catch {
  // 非 DSH 宿主运行（例如单测）。
}
try {
  const typertMod = await import('@deepseek-ai/dsh-typert-protocol');
  if (typertMod.TypertRemoteService && typertMod.Remote && typertMod.RemoteError) {
    hostTypert = {
      TypertRemoteService: typertMod.TypertRemoteService,
      Remote: typertMod.Remote,
      RemoteError: typertMod.RemoteError,
    };
  }
} catch {
  // 非 DSH 宿主运行（例如单测）。
}

export const name = '@local/kaneo';
export const description =
  '研发看板（Kaneo）：在小智办公里直接录需求、提 Bug、改需求、拆验收子任务，结合 GitHub 分支 Diff 核验完成度并统计周期交付，删除前先让你确认';
export const inject = ['tools'];

export const UNRESOLVED_KIND = 'kaneo-unresolved';
export const MISSING_FIELDS_KIND = 'kaneo-missing-fields';
export const ACTION_PENDING_KIND = 'kaneo-action-pending';
export const ACTION_DONE_KIND = 'kaneo-action-done';
export const ACTION_RECORD_TYPE = 'plugin:kaneo/action-done';

export const SKILLS_DIR = fileURLToPath(new URL('./skills', import.meta.url));
export const SKILL_PROVIDER_NAME = 'plugin:kaneo';
export const BUNDLED_SKILL_NAMES = Object.freeze([
  'kaneo-query-board',
  'kaneo-manage-requirements',
  'kaneo-track-progress',
  'kaneo-delivery-stats',
]);

const MAX_PENDING_ACTIONS = 50;
const MAX_DELETE_IDS = 20;
const MAX_SUBTASKS_PER_CALL = 50;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_CALL = 20;
const BUG_VALID_PRIORITIES = Object.freeze(['urgent', 'high', 'medium', 'low']);
const BUG_PRIORITY_OPTIONS = Object.freeze([
  { value: 'urgent', label: '紧急' },
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
]);
const INLINE_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/apng',
  'image/svg+xml',
]);
const EXT_TO_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.apng': 'image/apng',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
});

async function readSafeAttachmentFile(rawPath) {
  const input = text(rawPath).trim();
  if (!input || input.includes('\0')) {
    throw invalid('附件路径不能为空或包含非法字符。');
  }
  let realPath;
  try {
    realPath = await realpath(input);
  } catch {
    throw invalid(`找不到本地文件：${basename(input) || input}。请确认绝对路径正确。`);
  }
  const origExt = extname(input).toLowerCase();
  const realExt = extname(realPath).toLowerCase();
  if (origExt && origExt !== realExt) {
    throw invalid(`拒绝上传软链接目标扩展名不一致的文件：${basename(input)}。`);
  }
  let info;
  try {
    info = await stat(realPath);
  } catch {
    throw invalid(`无法读取文件信息：${basename(input)}。`);
  }
  if (!info.isFile()) {
    throw invalid(`路径不是普通文件：${basename(input)}。`);
  }
  if (info.size <= 0) {
    throw invalid(`文件内容为空，无法上传：${basename(input)}。`);
  }
  if (info.size > MAX_ATTACHMENT_BYTES) {
    throw invalid(`文件超过 20MB 限制：${basename(input)}。`);
  }
  const buffer = await readFile(realPath);
  if (buffer.length <= 0 || buffer.length > MAX_ATTACHMENT_BYTES) {
    throw invalid(`文件大小无效或超过 20MB 限制：${basename(input)}。`);
  }
  const filename = basename(realPath) || 'attachment';
  const contentType = EXT_TO_MIME[realExt] || 'application/octet-stream';
  const isImage = INLINE_IMAGE_MIME_TYPES.has(contentType);
  return { filename, contentType, isImage, size: buffer.length, buffer };
}

function escapeMarkdownLabel(label) {
  return String(label || 'attachment').replace(/[[\]\\]/gu, '\\$&');
}

function formatAttachmentMarkdown({ filename, isImage, url }) {
  const label = escapeMarkdownLabel(filename);
  return isImage ? `![${label}](${url})` : `[📎 ${label}](${url})`;
}
const SCAN_PAGE_SIZE = 100;
const SCAN_MAX_TASKS = 1000;
const PRIORITY_LABELS = Object.freeze({
  'no-priority': '无优先级',
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
});
const ITEM_TYPE_LABELS = Object.freeze({
  requirement: { name: '需求', color: '#3B82F6' },
  bug: { name: 'Bug', color: '#EF4444' },
});
const REQUIREMENT_LABEL_NAMES = new Set(['需求', 'feature', 'requirement', 'feat', '功能']);
const BUG_LABEL_NAMES = new Set(['bug', '缺陷', '故障', 'defect', 'fix']);
const REVIEW_STATUS_HINTS = ['review', 'test', 'qa', 'verify', '审核', '评审', '测试', '提测', '验收'];
const IN_PROGRESS_STATUS_HINTS = ['progress', 'doing', 'dev', 'coding', '进行', '开发', '处理'];
const TODO_STATUS_HINTS = ['todo', 'to-do', 'backlog', 'open', 'planned', '待办', '待开发', '计划'];

const textRender = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }];

// 只能用 ctx.get 读取可选服务，严禁回退 ctx[name] 触发 Cordis Proxy 报错。
function service(ctx, serviceName) {
  if (!ctx || typeof ctx.get !== 'function') return undefined;
  try {
    return ctx.get(serviceName);
  } catch {
    return undefined;
  }
}

function safeWarn(ctx, message) {
  try {
    ctx?.logger?.warn?.(message);
  } catch {
    // 忽略日志失败。
  }
}

function table(records, columns) {
  return {
    columns: columns.map(([label]) => label),
    rows: records.map((record) => Object.fromEntries(columns.map(([label, pick]) => [label, pick(record ?? {})]))),
  };
}

function ticketCodeOf(projectSlug, taskNumber, fallbackId = '') {
  const slug = text(projectSlug).toUpperCase();
  const num = toNumber(taskNumber);
  if (slug && num !== null) return `${slug}-${num}`;
  return fallbackId;
}

function normalizeLabelName(value) {
  return text(value).trim().toLowerCase();
}

function classifyTaskType(labels) {
  const names = (Array.isArray(labels) ? labels : []).map((l) => normalizeLabelName(typeof l === 'string' ? l : l?.name));
  if (names.some((n) => BUG_LABEL_NAMES.has(n))) return 'bug';
  if (names.some((n) => REQUIREMENT_LABEL_NAMES.has(n))) return 'requirement';
  return 'other';
}

function formatSubtaskProgress(counts) {
  const total = toNumber(counts?.total) ?? 0;
  const completed = toNumber(counts?.completed) ?? 0;
  if (total <= 0) return '-';
  return `${completed}/${total}（${Math.round((completed / total) * 100)}%）`;
}

function changesOf(before, after, labels) {
  const changes = [];
  for (const [key, label] of Object.entries(labels)) {
    const from = before[key] ?? '';
    const to = after[key] ?? '';
    if (String(from) !== String(to)) changes.push({ field: label, before: from, after: to });
  }
  return changes;
}

function flattenBoardTasks(boardResp) {
  const data = boardResp?.data && typeof boardResp.data === 'object' ? boardResp.data : boardResp || {};
  const columns = Array.isArray(data.columns) ? data.columns : [];
  const tasks = [];
  const colMeta = new Map();
  for (const col of columns) {
    const slug = text(col.slug || col.id);
    colMeta.set(slug, { slug, name: text(col.name || slug), isFinal: Boolean(col.isFinal), position: toNumber(col.position) ?? 0 });
    for (const task of Array.isArray(col.tasks) ? col.tasks : []) {
      tasks.push({ ...task, _columnName: text(col.name || slug), _isFinal: Boolean(col.isFinal) });
    }
  }
  for (const extra of ['plannedTasks', 'archivedTasks']) {
    for (const task of Array.isArray(data[extra]) ? data[extra] : []) {
      tasks.push({
        ...task,
        _columnName: extra === 'archivedTasks' ? '已归档' : '计划中',
        _isFinal: extra === 'archivedTasks',
      });
    }
  }
  return {
    project: {
      id: text(data.id),
      name: text(data.name),
      slug: text(data.slug),
      workspaceId: text(data.workspaceId),
    },
    columns: columns.map((c) => ({
      slug: text(c.slug || c.id),
      name: text(c.name || c.slug || c.id),
      isFinal: Boolean(c.isFinal),
      position: toNumber(c.position) ?? 0,
    })),
    colMeta,
    tasks,
    pagination: boardResp?.pagination || {
      total: tasks.length,
      page: 1,
      pageSize: tasks.length || SCAN_PAGE_SIZE,
      totalPages: 1,
    },
  };
}

function isStatusKind(slug, name, hints) {
  const target = `${text(slug).toLowerCase()} ${text(name).toLowerCase()}`;
  return hints.some((hint) => target.includes(hint));
}

function resolveColumnFromList(columns, input) {
  if (!input) return null;
  const raw = text(input).trim();
  const lower = raw.toLowerCase();
  const exact = columns.find((c) => c.slug.toLowerCase() === lower || c.name.toLowerCase() === lower);
  if (exact) return exact;

  // 常见中英文列名别名兜底。
  if (['已完成', '完成', '已关闭', 'done', 'completed', 'closed'].includes(lower)) {
    const finalCol = columns.find((c) => c.isFinal);
    if (finalCol) return finalCol;
  }
  if (['进行中', '开发中', '处理中', 'doing', 'in progress', 'in-progress'].includes(lower)) {
    const prog = columns.find((c) => !c.isFinal && isStatusKind(c.slug, c.name, IN_PROGRESS_STATUS_HINTS));
    if (prog) return prog;
  }
  if (['审核中', '待验收', '待提测', '测试中', 'in review', 'in-review', 'review'].includes(lower)) {
    const rev = columns.find((c) => !c.isFinal && isStatusKind(c.slug, c.name, REVIEW_STATUS_HINTS));
    if (rev) return rev;
  }
  if (['待办', '待开发', '待评审', '待pm评审', 'todo', 'to do', 'to-do', 'backlog'].includes(lower)) {
    const todo = columns.find((c) => !c.isFinal && isStatusKind(c.slug, c.name, TODO_STATUS_HINTS));
    if (todo) return todo;
  }

  const partial = columns.filter((c) => c.name.toLowerCase().includes(lower) || c.slug.toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0];
  const options = columns.map((c) => `${c.name}（${c.slug}）`).join('、');
  throw invalid(`找不到状态列「${raw}」。该项目可用的状态列：${options || '暂无'}。`);
}

function pickRepoMapping(repoMappings, project) {
  if (!Array.isArray(repoMappings) || !project) return null;
  const keys = [text(project.id), text(project.slug), text(project.name)]
    .map((k) => k.toLowerCase())
    .filter(Boolean);
  for (const mapping of repoMappings) {
    if (keys.includes(text(mapping.projectKey).toLowerCase())) return mapping;
  }
  return null;
}

// ---------- 内置 Skill 解析与提供方 ----------
export function parseSkillFile(raw, expectedName) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(String(raw || ''));
  if (!match) return null;
  const meta = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const pair = /^([A-Za-z][\w-]*): (.+)$/u.exec(line);
    if (!pair) return null;
    meta[pair[1]] = pair[2].trim();
  }
  if (!meta.name || !meta.description) return null;
  if (expectedName && meta.name !== expectedName) return null;
  return { name: meta.name, description: meta.description, content: match[2].trim() };
}

export function createSkillProvider({ skillsDir = SKILLS_DIR, skillNames = BUNDLED_SKILL_NAMES, control, logger } = {}) {
  const warned = new Set();
  const warnOnce = (key, message) => {
    if (warned.has(key)) return;
    warned.add(key);
    try {
      logger?.warn?.(message);
    } catch {
      // 忽略。
    }
  };

  return {
    name: SKILL_PROVIDER_NAME,
    async list() {
      const candidates = [];
      for (const skillName of skillNames) {
        const dirPath = join(skillsDir, skillName);
        const filePath = join(dirPath, 'SKILL.md');
        let raw;
        try {
          raw = await readFile(filePath, 'utf8');
        } catch {
          warnOnce(`missing:${skillName}`, `@local/kaneo: 缺少内置 skill 文件 ${skillName}/SKILL.md`);
          continue;
        }
        const parsed = parseSkillFile(raw, skillName);
        if (!parsed) {
          warnOnce(`invalid:${skillName}`, `@local/kaneo: 内置 skill ${skillName}/SKILL.md frontmatter 格式不正确`);
          continue;
        }
        candidates.push({
          name: parsed.name,
          description: parsed.description,
          provider: SKILL_PROVIDER_NAME,
          source: 'bundled',
          rank: 600,
          invocation: { modelInvocable: true, userInvocable: true },
          path: filePath,
          locator: filePath,
          resourceBase: { kind: 'directory', path: dirPath.split(sep).join('/') },
        });
      }
      return { candidates, complete: true };
    },
    async get(candidate) {
      if (!candidate?.path) return undefined;
      let raw;
      try {
        raw = await readFile(candidate.path, 'utf8');
      } catch {
        control?.invalidate?.();
        return undefined;
      }
      const parsed = parseSkillFile(raw, candidate.name);
      if (!parsed) {
        control?.invalidate?.();
        return undefined;
      }
      return {
        name: parsed.name,
        description: parsed.description,
        provider: SKILL_PROVIDER_NAME,
        source: 'bundled',
        invocation: candidate.invocation || { modelInvocable: true, userInvocable: true },
        path: candidate.path,
        resourceBase: candidate.resourceBase,
        content: parsed.content,
      };
    },
  };
}

// ---------- 插件主装配 ----------
export function setupKaneo(ctx, deps = {}) {
  const apiClient = deps.apiClient || defaultApiClient;
  const githubClient = deps.githubClient || defaultGithubClient;
  const accounts = deps.accounts || createAccountManager(ctx, { ...deps, apiClient });
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const appendPluginRecord = deps.appendPluginRecord || hostAppendPluginRecord;
  const disposers = [];
  const pendingActions = new Map();

  const callOpts = (signal) => (signal ? { signal } : {});
  const isFatalRequestError = (error) =>
    Boolean(
      error &&
        (error.name === 'AbortError' ||
          (error instanceof ApiError && (error.status === 401 || error.code === 'AUTH_EXPIRED' || error.status === 503))),
    );

  // Kaneo 的 get-tasks / get-task 接口当前不返回 taskTable.updatedAt，但状态流转会写入 activity（type="status_changed"）。
  // 对已完成任务优先取 updatedAt，缺失时按需查 activity 里的最近状态变更时间（带并发与条数上限），最后回退 createdAt。
  async function resolveCompletionTimeMap(cfg, tasks, signal) {
    const resolved = new Map();
    const needLookup = [];
    for (const t of tasks) {
      if (!t?._isFinal) continue;
      if (t.updatedAt) {
        resolved.set(t.id, t.updatedAt);
      } else if (t.id) {
        needLookup.push(t);
      }
    }
    const MAX_ACTIVITY_LOOKUPS = 60;
    const CONCURRENCY = 6;
    let usedFallback = false;
    if (needLookup.length > 0 && typeof apiClient.listActivity === 'function') {
      const targets = needLookup.slice(0, MAX_ACTIVITY_LOOKUPS);
      if (needLookup.length > MAX_ACTIVITY_LOOKUPS) usedFallback = true;
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        const batch = targets.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (t) => {
            try {
              const acts = await apiClient.listActivity(cfg, t.id, callOpts(signal));
              const list = Array.isArray(acts) ? acts : [];
              let bestStatusTs = -Infinity;
              let bestStatusVal = '';
              let bestAnyTs = -Infinity;
              let bestAnyVal = '';
              for (const a of list) {
                const raw = a?.createdAt;
                const ts = raw ? Date.parse(raw) : Number.NaN;
                if (!Number.isFinite(ts)) continue;
                if (ts > bestAnyTs) {
                  bestAnyTs = ts;
                  bestAnyVal = raw;
                }
                if (a?.type === 'status_changed' && ts > bestStatusTs) {
                  bestStatusTs = ts;
                  bestStatusVal = raw;
                }
              }
              return { id: t.id, value: bestStatusVal || bestAnyVal || '' };
            } catch (error) {
              if (isFatalRequestError(error)) throw error;
              return { id: t.id, value: '' };
            }
          }),
        );
        for (const r of batchResults) {
          if (r.value) resolved.set(r.id, r.value);
          else usedFallback = true;
        }
      }
    } else if (needLookup.length > 0) {
      usedFallback = true;
    }
    return {
      getCompletedAt(task) {
        if (!task) return '';
        return resolved.get(task.id) || task.updatedAt || task.createdAt || '';
      },
      usedFallback,
    };
  }

  function sessionTurnOf(sessionId, callId) {
    const sessions = service(ctx, 'sessions');
    if (sessions && typeof sessions.get === 'function' && sessionId) {
      try {
        const session = sessions.get(sessionId) || null;
        if (session) {
          let turn = null;
          if (callId && typeof session.snapshotEvents === 'function') {
            const call = session.snapshotEvents().find((event) => event?.type === 'tool/call' && event.data?.callId === callId);
            turn = call?.data?.turn ?? null;
          }
          return { session, turn };
        }
      } catch {
        // 忽略。
      }
    }
    if (typeof deps.resolveSessionTurn === 'function') {
      try {
        const found = deps.resolveSessionTurn(sessionId, callId);
        if (found) return found;
      } catch {
        // 忽略。
      }
    }
    return { session: null, turn: null };
  }

  function stagePendingAction(entry) {
    while (pendingActions.size >= MAX_PENDING_ACTIONS) {
      const oldest = pendingActions.keys().next().value;
      if (oldest === undefined) break;
      pendingActions.delete(oldest);
    }
    pendingActions.set(entry.actionId, entry);
  }

  async function viaKaneo(fn) {
    const res = await accounts.withActiveAccount(fn);
    if (!res.ok) return res.authRequired;
    return res.value;
  }

  // 解析工作区（唯一工作区自动选中，多个返回候选）。
  async function resolveWorkspace(cfg, workspaceInput, signal) {
    const list = await apiClient.listWorkspaces(cfg, callOpts(signal));
    const workspaces = (Array.isArray(list) ? list : [])
      .map((w) => ({ id: text(w?.id), name: text(w?.name), slug: text(w?.slug) }))
      .filter((w) => w.id);
    if (!workspaces.length) {
      throw invalid('当前 Kaneo 账号还没有任何工作区，请先在 Kaneo 网页里创建一个工作区。');
    }
    if (workspaceInput) {
      const q = workspaceInput.trim();
      const lower = q.toLowerCase();
      const exact = workspaces.find((w) => w.id === q || w.slug.toLowerCase() === lower || w.name.toLowerCase() === lower);
      if (exact) return { workspace: exact, workspaces };
      const partial = workspaces.filter((w) => w.name.toLowerCase().includes(lower));
      if (partial.length === 1) return { workspace: partial[0], workspaces };
      return {
        unresolved: {
          kind: UNRESOLVED_KIND,
          field: 'workspaceId',
          query: q,
          candidates: workspaces,
          message: `没有找到唯一匹配的工作区「${q}」，请从以下工作区中选择并使用 workspaceId：${workspaces.map((w) => `${w.name}（${w.id}）`).join('、')}。`,
        },
      };
    }
    if (workspaces.length === 1) return { workspace: workspaces[0], workspaces };
    return {
      unresolved: {
        kind: UNRESOLVED_KIND,
        field: 'workspaceId',
        query: '',
        candidates: workspaces,
        message: `你的账号下有 ${workspaces.length} 个工作区，请确认要操作哪一个并传入 workspaceId：${workspaces.map((w) => `${w.name}（${w.id}）`).join('、')}。`,
      },
    };
  }

  // 解析项目（支持 ID、slug、名称；唯一项目在 required=true 时自动选中）。
  async function resolveProject(cfg, workspaceId, projectInput, { required = false, includeArchived = false, signal } = {}) {
    const list = await apiClient.listProjects(cfg, workspaceId, includeArchived, callOpts(signal));
    const projects = (Array.isArray(list) ? list : [])
      .map((p) => ({
        id: text(p?.id),
        name: text(p?.name),
        slug: text(p?.slug),
        description: text(p?.description),
        workspaceId: text(p?.workspaceId || workspaceId),
      }))
      .filter((p) => p.id);
    if (!projectInput) {
      if (!required) return { project: null, projects };
      if (projects.length === 1) return { project: projects[0], projects };
      if (!projects.length) throw invalid('当前工作区还没有项目，请先用 kaneo_create_project 创建一个项目。');
      return {
        unresolved: {
          kind: UNRESOLVED_KIND,
          field: 'project',
          query: '',
          candidates: projects,
          message: `当前工作区有 ${projects.length} 个项目，请指定具体项目（填名称、slug 或 ID）：${projects.map((p) => `${p.name}（${p.slug} / ${p.id}）`).join('、')}。`,
        },
      };
    }
    const q = projectInput.trim();
    const lower = q.toLowerCase();
    const exact = projects.find((p) => p.id === q || p.slug.toLowerCase() === lower || p.name.toLowerCase() === lower);
    if (exact) return { project: exact, projects };
    const partial = projects.filter((p) => p.name.toLowerCase().includes(lower) || p.slug.toLowerCase().includes(lower));
    if (partial.length === 1) return { project: partial[0], projects };
    return {
      unresolved: {
        kind: UNRESOLVED_KIND,
        field: 'project',
        query: q,
        candidates: partial.length ? partial : projects,
        message: partial.length
          ? `有 ${partial.length} 个项目匹配「${q}」，请明确指定：${partial.map((p) => `${p.name}（${p.slug} / ${p.id}）`).join('、')}。`
          : `没有找到项目「${q}」。可用项目：${projects.map((p) => `${p.name}（${p.slug}）`).join('、') || '暂无'}。`,
      },
    };
  }

  // 解析成员（支持 ID、姓名、邮箱前缀）。
  async function resolveMember(cfg, workspaceId, projectId, assigneeId, assigneeName, signal) {
    if (!assigneeId && !assigneeName) return { member: null };
    const list = await apiClient.listWorkspaceMembers(cfg, workspaceId, projectId, callOpts(signal));
    const members = (Array.isArray(list) ? list : [])
      .map((m) => ({
        id: text(m?.id || m?.userId),
        name: text(m?.name),
        email: text(m?.email),
        role: text(m?.role),
      }))
      .filter((m) => m.id);

    if (assigneeId) {
      const found = members.find((m) => m.id === assigneeId);
      if (found) return { member: found, members };
      return {
        unresolved: {
          kind: UNRESOLVED_KIND,
          field: 'assigneeId',
          query: assigneeId,
          candidates: members,
          message: `成员 ${assigneeId} 不在当前项目可访问成员中。可选成员：${members.map((m) => `${m.name}（${m.id}）`).join('、') || '暂无'}。`,
        },
      };
    }

    const q = assigneeName.trim();
    const lower = q.toLowerCase();
    const exact = members.filter(
      (m) => m.name.toLowerCase() === lower || m.email.toLowerCase() === lower || m.email.toLowerCase().split('@')[0] === lower,
    );
    const pool = exact.length
      ? exact
      : members.filter((m) => m.name.toLowerCase().includes(lower) || m.email.toLowerCase().includes(lower));
    if (pool.length === 1) return { member: pool[0], members };
    return {
      unresolved: {
        kind: UNRESOLVED_KIND,
        field: 'assigneeName',
        query: q,
        candidates: pool.length ? pool : members,
        message: pool.length
          ? `有 ${pool.length} 位成员匹配「${q}」，请确认后用 assigneeId 指定：${pool.map((m) => `${m.name}（${m.id}，${m.role || 'member'}）`).join('、')}。`
          : `没有找到成员「${q}」。当前成员：${members.map((m) => `${m.name}（${m.id}）`).join('、') || '暂无'}。`,
      },
    };
  }

  // 解析任务（支持 taskId 或单号 ticketId 如 MYF-3）。
  async function resolveTask(cfg, { taskId, ticketId, workspaceId, projectId }, signal) {
    if (taskId) {
      const task = await apiClient.getTask(cfg, taskId, callOpts(signal));
      if (!task?.id) throw invalid(`找不到任务 ${taskId}。`);
      return task;
    }
    if (ticketId) {
      const task = await apiClient.getTaskByTicketId(cfg, ticketId, { workspaceId, projectId }, callOpts(signal));
      if (!task?.id) throw invalid(`找不到单号为「${ticketId}」的任务。`);
      return task;
    }
    throw invalid('请提供 taskId 或 ticketId（例如 MYF-3）。');
  }

  // 翻页读取某个项目的全部任务（受 SCAN_MAX_TASKS 上限保护）。
  async function scanProjectTasks(cfg, projectId, query = {}, signal) {
    const allTasks = [];
    let projectInfo = null;
    let columns = [];
    let total = 0;
    let truncated = false;
    for (let page = 1; allTasks.length < SCAN_MAX_TASKS; page += 1) {
      const resp = await apiClient.listTasks(cfg, projectId, { ...query, page, limit: SCAN_PAGE_SIZE }, callOpts(signal));
      const flat = flattenBoardTasks(resp);
      if (!projectInfo) projectInfo = flat.project;
      if (!columns.length) columns = flat.columns;
      total = toNumber(flat.pagination?.total) ?? allTasks.length + flat.tasks.length;
      allTasks.push(...flat.tasks);
      const totalPages = toNumber(flat.pagination?.totalPages) ?? 1;
      if (page >= totalPages || flat.tasks.length === 0) break;
    }
    if (allTasks.length > SCAN_MAX_TASKS || total > allTasks.length) {
      truncated = total > Math.min(allTasks.length, SCAN_MAX_TASKS);
    }
    const kept = allTasks.slice(0, SCAN_MAX_TASKS);
    return { project: projectInfo, columns, tasks: kept, total, scanTruncated: truncated };
  }

  // 给任务挂载标签（复用工作区已有标签颜色，Kaneo 通过 POST /api/label + taskId 幂等关联）。
  async function attachLabelsByName(cfg, workspaceId, taskId, labelRequests, signal) {
    if (!labelRequests.length) return [];
    const existingList = await apiClient.listLabels(cfg, workspaceId, callOpts(signal));
    const colorByLower = new Map();
    for (const lbl of Array.isArray(existingList) ? existingList : []) {
      const n = normalizeLabelName(lbl?.name);
      if (n && !colorByLower.has(n)) colorByLower.set(n, text(lbl?.color) || '#6366F1');
    }
    const attached = [];
    const seen = new Set();
    for (const req of labelRequests) {
      const labelName = typeof req === 'string' ? req.trim() : text(req?.name).trim();
      if (!labelName) continue;
      const lower = labelName.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const defaultColor = typeof req === 'object' && req?.color ? req.color : '#6366F1';
      const color = colorByLower.get(lower) || defaultColor;
      const created = await apiClient.createLabel(cfg, { name: labelName, color, workspaceId, taskId }, callOpts(signal));
      attached.push({ id: text(created?.id), name: text(created?.name || labelName), color: text(created?.color || color) });
    }
    return attached;
  }

  // 确认/取消删除（仅通过宿主 RPC 执行，不暴露为模型工具）。
  async function confirmAction({ actionId, signal }) {
    const entry = pendingActions.get(actionId);
    if (!entry) {
      throw new ApiError('这条待确认的删除记录已过期或不存在（重启小智办公后需重新发起）。', { code: 'NOT_FOUND' });
    }
    if (entry.status === 'done' || entry.status === 'partial' || entry.status === 'cancelled') {
      return { kind: ACTION_DONE_KIND, actionId, status: entry.status, results: entry.results || [] };
    }
    if (entry.status === 'running') {
      throw new ApiError('删除操作正在执行中，请稍候。', { code: 'IN_PROGRESS' });
    }
    entry.status = 'running';

    let execResult;
    try {
      execResult = await accounts.withActiveAccount(async (cfg) => {
        if (cfg.serverUrl !== entry.serverUrl || cfg.accountId !== entry.accountId) {
          throw new ApiError('当前连接的 Kaneo 账户或服务器已经切换，请重新发起删除。', { code: 'ACCOUNT_CHANGED' });
        }
        const results = [];
        for (const item of entry.items) {
          try {
            await apiClient.deleteTask(cfg, item.id, callOpts(signal));
            results.push({ id: item.id, ticketId: item.ticketId, label: item.label, ok: true });
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
            results.push({
              id: item.id,
              ticketId: item.ticketId,
              label: item.label,
              ok: false,
              error: safeErrorMessage(error, '删除失败'),
            });
          }
        }
        return results;
      });
    } catch (error) {
      entry.status = 'pending';
      throw error;
    }

    if (!execResult.ok) {
      entry.status = 'pending';
      throw new ApiError('Kaneo 账户未连接或授权已过期，请先重新连接后再点确认删除。', { code: 'AUTH_REQUIRED' });
    }

    const results = execResult.value;
    const okCount = results.filter((r) => r.ok).length;
    const status = okCount === results.length ? 'done' : okCount > 0 ? 'partial' : 'failed';
    entry.status = status;
    entry.results = results;

    if (appendPluginRecord && entry.session) {
      try {
        appendPluginRecord(entry.session, ACTION_RECORD_TYPE, {
          version: 1,
          turn: entry.turn,
          actionId,
          status,
          results,
        });
      } catch {
        // 记不进会话不影响已完成的删除结果。
      }
    }

    return { kind: ACTION_DONE_KIND, actionId, status, results };
  }

  async function cancelAction({ actionId }) {
    const entry = pendingActions.get(actionId);
    if (!entry) return { kind: ACTION_DONE_KIND, actionId, status: 'cancelled', results: [] };
    if (entry.status === 'pending' || entry.status === 'failed') {
      entry.status = 'cancelled';
      entry.results = [];
      if (appendPluginRecord && entry.session) {
        try {
          appendPluginRecord(entry.session, ACTION_RECORD_TYPE, {
            version: 1,
            turn: entry.turn,
            actionId,
            status: 'cancelled',
            results: [],
          });
        } catch {
          // 忽略。
        }
      }
    }
    return { kind: ACTION_DONE_KIND, actionId, status: entry.status, results: entry.results || [] };
  }

  // ---------- 1. 系统提示词 ----------
  const registerPrompt = (sp) => {
    if (!sp?.section) return;
    try {
      const dispose = sp.section({ name: PROMPT_SECTION_NAME, order: PROMPT_SECTION_ORDER, text: KANEO_PROMPT });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      safeWarn(ctx, '@local/kaneo: 系统提示词注册失败。');
    }
  };
  const immediatePrompt = service(ctx, 'systemPrompt');
  if (immediatePrompt?.section) {
    registerPrompt(immediatePrompt);
  } else if (typeof ctx?.inject === 'function') {
    ctx.inject(['systemPrompt'], (c) => registerPrompt(service(c, 'systemPrompt')));
  }

  // ---------- 1b. 内置 Skill ----------
  const registerSkills = (skills) => {
    if (typeof skills?.registerProvider !== 'function') return;
    try {
      const dispose = skills.registerProvider((control) => createSkillProvider({ control, logger: ctx?.logger }));
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      safeWarn(ctx, '@local/kaneo: 内置 skill 注册失败。');
    }
  };
  const immediateSkills = service(ctx, 'skills');
  if (immediateSkills) {
    registerSkills(immediateSkills);
  } else if (typeof ctx?.inject === 'function') {
    ctx.inject(['skills'], (c) => registerSkills(service(c, 'skills')));
  }

  // ---------- 2. 工具注册 ----------
  const tools = service(ctx, 'tools');
  const registerTool = (def) =>
    tools.register({
      ...def,
      output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
      async execute(args, exec) {
        const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
        return toToolOutput(await def.execute(input, exec ?? {}));
      },
    });

  // 工具 1：kaneo_config（只读）
  registerTool({
    name: 'kaneo_config',
    description:
      '只读查看研发看板（Kaneo）插件连接状态（action="get"，默认），或查询当前 Kaneo 账户身份及可访问的工作区列表（action="profile"）。不能修改配置或凭据；修改服务器地址、连接账户和 GitHub 映射请用户在「设置 → 研发看板配置」操作。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['get', 'profile'], description: 'get 看连接状态（默认）；profile 看当前用户与工作区列表' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(args, ['action'], 'kaneo_config');
      const action = optEnum(args, 'action', ['get', 'profile']) ?? 'get';
      if (action === 'profile') {
        return viaKaneo(async (cfg) => {
          const [user, workspacesRaw] = await Promise.all([
            apiClient.getCurrentUser(cfg, callOpts(exec.signal)),
            apiClient.listWorkspaces(cfg, callOpts(exec.signal)),
          ]);
          const workspaces = (Array.isArray(workspacesRaw) ? workspacesRaw : [])
            .map((w) => ({ workspaceId: text(w?.id), name: text(w?.name), slug: text(w?.slug) }))
            .filter((w) => w.workspaceId);
          return {
            action: 'profile',
            user: {
              id: text(user?.id),
              name: text(user?.name),
              email: text(user?.email),
              role: text(user?.role),
            },
            workspaceCount: workspaces.length,
            workspaces,
          };
        });
      }
      const conn = await accounts.describeConnection();
      const who = conn.account ? conn.account.name || conn.account.email : '';
      let message = '尚未连接 Kaneo 研发看板账户，请在「设置 → 研发看板配置」点「连接账户」完成授权。';
      if (conn.connected) {
        message = `已连接 Kaneo 账户：${who}（${conn.serverUrl}）。`;
      } else if (conn.status === 'expired' || conn.status === 'revoked') {
        message = `Kaneo 账户「${who}」授权已失效，请在「设置 → 研发看板配置」重新连接。`;
      }
      return { action: 'get', ...conn, message };
    },
  });

  // 工具 2：kaneo_workspace（查项目、列、成员、标签）
  registerTool({
    name: 'kaneo_workspace',
    description:
      '查看 Kaneo 工作区里的项目列表（mode="projects"，默认）、某个项目的看板状态列（mode="columns"）、成员列表（mode="members"）、标签列表（mode="labels"）或一次性总览（mode="overview"）。账号只有一个工作区时会自动选中，无需传 workspaceId。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['projects', 'columns', 'members', 'labels', 'overview'], description: '查询内容，默认 projects' },
        workspaceId: { type: 'string', description: '可选：工作区 ID、slug 或名称；单工作区可省略' },
        project: { type: 'string', description: '可选：项目 ID、slug 或名称（mode="columns" 时建议填写）' },
        includeArchived: { type: 'boolean', description: '可选：列出项目时是否包含已归档项目，默认 false' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(args, ['mode', 'workspaceId', 'project', 'includeArchived'], 'kaneo_workspace');
      const mode = optEnum(args, 'mode', ['projects', 'columns', 'members', 'labels', 'overview']) ?? 'projects';
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const includeArchived = optBool(args, 'includeArchived') ?? false;

      return viaKaneo(async (cfg) => {
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;
        const ghCfg = await accounts.getGithubConfig();

        if (mode === 'projects') {
          const pr = await resolveProject(cfg, workspace.id, undefined, { includeArchived, signal: exec.signal });
          const enriched = pr.projects.map((p) => {
            const mapping = pickRepoMapping(ghCfg.repoMappings, p);
            return { ...p, githubRepo: mapping?.repo || '', baseBranch: mapping?.baseBranch || '' };
          });
          const tbl = table(enriched, [
            ['项目名称', (p) => p.name],
            ['项目代号', (p) => p.slug],
            ['项目ID', (p) => p.id],
            ['关联GitHub仓库', (p) => p.githubRepo || '-'],
            ['简介', (p) => p.description],
          ]);
          return { mode, workspace, projectCount: enriched.length, projects: enriched, ...tbl };
        }

        if (mode === 'columns') {
          const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
          if (pr.unresolved) return pr.unresolved;
          const colsRaw = await apiClient.listColumns(cfg, pr.project.id, callOpts(exec.signal));
          const columns = (Array.isArray(colsRaw) ? colsRaw : []).map((c) => ({
            id: text(c?.id),
            slug: text(c?.slug || c?.id),
            name: text(c?.name || c?.slug),
            position: toNumber(c?.position) ?? 0,
            isFinal: Boolean(c?.isFinal),
          }));
          return { mode, workspace, project: pr.project, columnCount: columns.length, columns };
        }

        if (mode === 'members') {
          let projectId;
          let project = null;
          if (projectInput) {
            const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
            if (pr.unresolved) return pr.unresolved;
            project = pr.project;
            projectId = project.id;
          }
          const membersRaw = await apiClient.listWorkspaceMembers(cfg, workspace.id, projectId, callOpts(exec.signal));
          const members = (Array.isArray(membersRaw) ? membersRaw : [])
            .map((m) => ({ id: text(m?.id), name: text(m?.name), email: text(m?.email), role: text(m?.role) }))
            .filter((m) => m.id);
          const tbl = table(members, [
            ['姓名', (m) => m.name],
            ['邮箱', (m) => m.email],
            ['角色', (m) => m.role],
            ['成员ID', (m) => m.id],
          ]);
          return { mode, workspace, ...(project ? { project } : {}), memberCount: members.length, members, ...tbl };
        }

        if (mode === 'labels') {
          const labelsRaw = await apiClient.listLabels(cfg, workspace.id, callOpts(exec.signal));
          const labels = (Array.isArray(labelsRaw) ? labelsRaw : [])
            .filter((l) => !l?.taskId)
            .map((l) => ({ id: text(l?.id), name: text(l?.name), color: text(l?.color) }))
            .filter((l) => l.name);
          return { mode, workspace, labelCount: labels.length, labels };
        }

        // overview
        const [pr, membersRaw, labelsRaw] = await Promise.all([
          resolveProject(cfg, workspace.id, undefined, { includeArchived, signal: exec.signal }),
          apiClient.listWorkspaceMembers(cfg, workspace.id, undefined, callOpts(exec.signal)),
          apiClient.listLabels(cfg, workspace.id, callOpts(exec.signal)),
        ]);
        const projects = pr.projects.map((p) => {
          const mapping = pickRepoMapping(ghCfg.repoMappings, p);
          return { ...p, githubRepo: mapping?.repo || '' };
        });
        const members = (Array.isArray(membersRaw) ? membersRaw : [])
          .map((m) => ({ id: text(m?.id), name: text(m?.name), role: text(m?.role) }))
          .filter((m) => m.id);
        const labels = (Array.isArray(labelsRaw) ? labelsRaw : [])
          .filter((l) => !l?.taskId)
          .map((l) => ({ id: text(l?.id), name: text(l?.name), color: text(l?.color) }))
          .filter((l) => l.name);
        return { mode, workspace, projects, members, labels };
      });
    },
  });

  function normalizeProjectSlug(raw) {
    const cleaned = text(raw).trim().toUpperCase();
    if (!cleaned || !/^[A-Z0-9][A-Z0-9_-]{0,15}$/u.test(cleaned)) {
      throw invalid('slug（项目单号前缀）必须是 1 到 16 位英文大写字母或数字，例如 SALP、SALT、MFP。');
    }
    return cleaned;
  }

  function formatProjectSummary(p, fallbackWorkspaceId = '') {
    return {
      id: text(p?.id),
      name: text(p?.name),
      slug: text(p?.slug),
      icon: text(p?.icon || 'Layout'),
      description: text(p?.description),
      isPublic: Boolean(p?.isPublic),
      includeSubtasks: p?.includeSubtasks === undefined ? true : Boolean(p.includeSubtasks),
      workspaceId: text(p?.workspaceId || fallbackWorkspaceId),
    };
  }

  // 工具 3：kaneo_create_project（创建项目，支持一次性写入项目描述与仓库/分支绑定）
  registerTool({
    name: 'kaneo_create_project',
    description:
      '在 Kaneo 工作区里创建一个新项目（自动生成默认看板列；若提供 description，会自动追加保存项目描述，可直接写入 GitHub/Gitee/GitLab 仓库链接及环境分支）。账号只有一个工作区时会自动选中，无需传 workspaceId。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: '必填：项目名称，例如「销售管理-生产端」' },
        slug: { type: 'string', description: '必填：项目单号前缀（1-16 位英文字母或数字，自动转大写），例如 SALP、SALT、MFP' },
        description: { type: 'string', description: '可选：项目描述（可直接贴入 Git 仓库链接或环境分支，如 http://.../repo/-/tree/prod）' },
        icon: { type: 'string', description: '可选：项目图标名，默认 Layout' },
        includeSubtasks: { type: 'boolean', description: '可选：看板是否将子任务平铺展示；默认 false（子任务收拢在父任务卡片内，更整洁）' },
        workspaceId: { type: 'string', description: '可选：工作区 ID、slug 或名称；单工作区可省略' },
      },
      required: ['name', 'slug'],
    },
    async execute(args, exec) {
      rejectUnknown(args, ['name', 'slug', 'description', 'icon', 'includeSubtasks', 'workspaceId'], 'kaneo_create_project');
      const projectName = optText(args, 'name', 120);
      if (!projectName) throw invalid('创建项目必须提供项目名称（name）。');
      const slugRaw = optText(args, 'slug', 20);
      if (!slugRaw) throw invalid('创建项目必须提供项目单号前缀（slug），例如 SALP、MFP。');
      const slug = normalizeProjectSlug(slugRaw);
      const description = optText(args, 'description', MAX_LONG_TEXT_LENGTH);
      const icon = optText(args, 'icon', 60) ?? 'Layout';
      const includeSubtasks = optBool(args, 'includeSubtasks') ?? false;
      const workspaceInput = optText(args, 'workspaceId');

      return viaKaneo(async (cfg) => {
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;

        const createdRaw = await apiClient.createProject(
          cfg,
          { workspaceId: workspace.id, name: projectName, icon, slug },
          callOpts(exec.signal),
        );
        let finalProject = createdRaw;
        const warnings = [];

        const needPostUpdate = Boolean(
          createdRaw?.id &&
            (description || (createdRaw.includeSubtasks !== undefined && Boolean(createdRaw.includeSubtasks) !== includeSubtasks)),
        );
        if (needPostUpdate) {
          try {
            const updateBody = buildFullProjectUpdateBody(createdRaw, {
              ...(description ? { description } : {}),
              includeSubtasks,
            });
            finalProject = await apiClient.updateProject(cfg, createdRaw.id, updateBody, callOpts(exec.signal));
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
            warnings.push(`项目已创建，但保存描述/子任务折叠设置失败：${safeErrorMessage(error, '请稍后用 kaneo_update_project 补设。')}`);
          }
        }

        const project = formatProjectSummary(finalProject, workspace.id);
        return {
          created: true,
          workspace,
          project,
          ...(warnings.length ? { warnings } : {}),
          message: `已创建项目「${project.name}」（代号 ${project.slug}）。`,
        };
      });
    },
  });

  // 工具 4：kaneo_update_project（修改项目名称、代号、描述/仓库绑定、公开状态，严格先读后写）
  registerTool({
    name: 'kaneo_update_project',
    description:
      '修改已有 Kaneo 项目的名称、单号前缀（slug）、项目描述（如绑定 Git 仓库链接与环境分支）、图标或公开状态。严格先读后写，只改传入的字段并返回 changes 前后对照。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', description: '必填：要修改的项目 ID、slug 或名称' },
        workspaceId: { type: 'string', description: '可选：工作区 ID、slug 或名称；单工作区可省略' },
        name: { type: 'string', description: '可选：新项目名称' },
        slug: { type: 'string', description: '可选：新单号前缀（1-16 位英文字母或数字，自动转大写）' },
        description: { type: 'string', description: '可选：新项目描述（传空字符串可清空）' },
        icon: { type: 'string', description: '可选：新项目图标名' },
        isPublic: { type: 'boolean', description: '可选：是否开启公开看板' },
        includeSubtasks: { type: 'boolean', description: '可选：看板是否显示子任务' },
      },
      required: ['project'],
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        ['project', 'workspaceId', 'name', 'slug', 'description', 'icon', 'isPublic', 'includeSubtasks'],
        'kaneo_update_project',
      );
      const projectInput = optText(args, 'project');
      if (!projectInput) throw invalid('请提供要修改的项目（project，可填名称、slug 或 ID）。');
      const workspaceInput = optText(args, 'workspaceId');
      const newName = optText(args, 'name', 120);
      const newSlugRaw = optText(args, 'slug', 20);
      const newSlug = newSlugRaw !== undefined ? normalizeProjectSlug(newSlugRaw) : undefined;
      const newDescription = optNullableText(args, 'description', MAX_LONG_TEXT_LENGTH);
      const newIcon = optText(args, 'icon', 60);
      const newIsPublic = optBool(args, 'isPublic');
      const newIncludeSubtasks = optBool(args, 'includeSubtasks');

      if (
        newName === undefined &&
        newSlug === undefined &&
        newDescription === undefined &&
        newIcon === undefined &&
        newIsPublic === undefined &&
        newIncludeSubtasks === undefined
      ) {
        throw invalid('至少提供一个要修改的字段（name、slug、description、icon、isPublic 或 includeSubtasks）。');
      }

      return viaKaneo(async (cfg) => {
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;

        const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
        if (pr.unresolved) return pr.unresolved;

        const existing = await apiClient.getProject(cfg, pr.project.id, callOpts(exec.signal));
        const before = formatProjectSummary(existing, workspace.id);
        const body = buildFullProjectUpdateBody(existing, {
          ...(newName !== undefined ? { name: newName } : {}),
          ...(newSlug !== undefined ? { slug: newSlug } : {}),
          ...(newDescription !== undefined ? { description: newDescription } : {}),
          ...(newIcon !== undefined ? { icon: newIcon } : {}),
          ...(newIsPublic !== undefined ? { isPublic: newIsPublic } : {}),
          ...(newIncludeSubtasks !== undefined ? { includeSubtasks: newIncludeSubtasks } : {}),
        });

        const updatedRaw = await apiClient.updateProject(cfg, existing.id, body, callOpts(exec.signal));
        const after = formatProjectSummary(updatedRaw, workspace.id);
        const changes = changesOf(before, after, {
          name: '项目名称',
          slug: '项目代号',
          description: '项目描述',
          icon: '图标',
          isPublic: '公开看板',
          includeSubtasks: '展示子任务',
        });

        return {
          updated: true,
          workspace,
          project: after,
          changes,
          message: changes.length
            ? `已更新项目「${after.name}」（修改了 ${changes.map((c) => c.field).join('、')}）。`
            : `项目「${after.name}」的字段未发生变化。`,
        };
      });
    },
  });

  // 工具 3：kaneo_tasks（列表、详情、全局搜索）
  registerTool({
    name: 'kaneo_tasks',
    description:
      '查询 Kaneo 里的需求和 Bug。mode="list"（默认）：按项目（或全工作区）列出任务，支持按状态、优先级、负责人、标签（如 需求/Bug）、关键词、未完成状态和截止日期筛选，返回中文表格（可联动 query_result_chart）；mode="detail"：按 taskId 或单号 ticketId（如 MYF-3）看完整详情、验收子任务列表、评论和最近动态；mode="search"：全局关键词搜索。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['list', 'detail', 'search'], description: 'list 列表（默认）；detail 单条详情；search 全局搜索' },
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：项目 ID/slug/名称；list 模式下不填则汇总整个工作区所有项目' },
        taskId: { type: 'string', description: 'detail 模式可选：任务 ID' },
        ticketId: { type: 'string', description: 'detail 模式可选：单号，例如 MYF-3' },
        status: { type: 'string', description: 'list 模式可选：状态列 slug 或中文名（如 进行中、待办、已完成）' },
        priority: { type: 'string', enum: [...TASK_PRIORITIES], description: 'list 模式可选：按优先级筛选' },
        assigneeId: { type: 'string', description: 'list 模式可选：按负责人 ID 筛选' },
        assigneeName: { type: 'string', description: 'list 模式可选：按负责人姓名筛选（自动匹配，重名返回候选）' },
        label: { type: 'string', description: 'list 模式可选：按标签名筛选（例如 需求、Bug）' },
        keyword: { type: 'string', description: 'list 或 search 模式的关键词' },
        onlyOpen: { type: 'boolean', description: 'list 模式可选：true 时仅返回未进入完成列的任务' },
        includeSubtasks: { type: 'boolean', description: 'list 模式可选：是否包含子任务，默认 false（只列顶层需求/Bug）' },
        dueBefore: { type: 'string', description: 'list 模式可选：截止日期不晚于 YYYY-MM-DD' },
        dueAfter: { type: 'string', description: 'list 模式可选：截止日期不早于 YYYY-MM-DD' },
        sortBy: { type: 'string', enum: ['createdAt', 'priority', 'dueDate', 'position', 'title', 'number'], description: '可选：排序字段' },
        sortOrder: { type: 'string', enum: ['asc', 'desc'], description: '可选：排序方向 asc/desc' },
        page: { type: 'integer', minimum: 1, description: '可选：页码，默认 1' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '可选：每页条数，默认 30，最大 100' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        [
          'mode',
          'workspaceId',
          'project',
          'taskId',
          'ticketId',
          'status',
          'priority',
          'assigneeId',
          'assigneeName',
          'label',
          'keyword',
          'onlyOpen',
          'includeSubtasks',
          'dueBefore',
          'dueAfter',
          'sortBy',
          'sortOrder',
          'page',
          'limit',
        ],
        'kaneo_tasks',
      );
      const mode = optEnum(args, 'mode', ['list', 'detail', 'search']) ?? 'list';
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const taskId = optText(args, 'taskId');
      const ticketId = optText(args, 'ticketId');
      const statusInput = optText(args, 'status');
      const priority = optEnum(args, 'priority', TASK_PRIORITIES);
      const assigneeId = optText(args, 'assigneeId');
      const assigneeName = optText(args, 'assigneeName');
      const labelFilter = optText(args, 'label');
      const keyword = optText(args, 'keyword');
      const onlyOpen = optBool(args, 'onlyOpen') ?? false;
      const includeSubtasks = optBool(args, 'includeSubtasks') ?? false;
      const dueBefore = optDate(args, 'dueBefore');
      const dueAfter = optDate(args, 'dueAfter');
      const sortBy = optEnum(args, 'sortBy', ['createdAt', 'priority', 'dueDate', 'position', 'title', 'number']);
      const sortOrder = optEnum(args, 'sortOrder', ['asc', 'desc']);
      const page = optInt(args, 'page', 1, 1000) ?? 1;
      const limit = optInt(args, 'limit', 1, 100) ?? 30;

      return viaKaneo(async (cfg) => {
        if (mode === 'detail') {
          let resolvedWorkspaceId;
          let resolvedProjectId;
          if (workspaceInput || projectInput) {
            const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
            if (ws.unresolved) return ws.unresolved;
            resolvedWorkspaceId = ws.workspace.id;
            if (projectInput) {
              const pr = await resolveProject(cfg, resolvedWorkspaceId, projectInput, { required: true, signal: exec.signal });
              if (pr.unresolved) return pr.unresolved;
              resolvedProjectId = pr.project.id;
            }
          }
          const task = await resolveTask(cfg, { taskId, ticketId, workspaceId: resolvedWorkspaceId, projectId: resolvedProjectId }, exec.signal);
          const [project, relationsRaw, commentsRaw, activityRaw, taskLabelsRaw] = await Promise.all([
            apiClient.getProject(cfg, task.projectId, callOpts(exec.signal)).catch(() => null),
            apiClient.getTaskRelations(cfg, task.id, callOpts(exec.signal)).catch(() => []),
            apiClient.listComments(cfg, task.id, callOpts(exec.signal)).catch(() => []),
            apiClient.listActivity(cfg, task.id, callOpts(exec.signal)).catch(() => []),
            apiClient.listTaskLabels(cfg, task.id, callOpts(exec.signal)).catch(() => []),
          ]);
          const slug = text(project?.slug);
          const ticket = ticketCodeOf(slug, task.number, task.id);
          const relations = Array.isArray(relationsRaw) ? relationsRaw : [];
          const subtasks = relations
            .filter((r) => r?.relationType === 'subtask' && r?.sourceTaskId === task.id && r?.targetTask)
            .map((r) => ({
              relationId: text(r.id),
              taskId: text(r.targetTask.id),
              ticketId: ticketCodeOf(slug, r.targetTask.number, text(r.targetTask.id)),
              title: text(r.targetTask.title),
              status: text(r.targetTask.status),
              isCompleted: Boolean(r.targetTask.isCompleted),
              assigneeName: text(r.targetTask.assigneeName),
            }));
          const parentRel = relations.find((r) => r?.relationType === 'subtask' && r?.targetTaskId === task.id && r?.sourceTask);
          const labels = (Array.isArray(taskLabelsRaw) ? taskLabelsRaw : []).map((l) => text(l?.name)).filter(Boolean);
          const comments = (Array.isArray(commentsRaw) ? commentsRaw : []).slice(-20).map((c) => ({
            id: text(c?.id),
            author: text(c?.user?.name || c?.authorName || c?.userName),
            content: text(c?.content),
            createdAt: dateText(c?.createdAt, true),
          }));
          const activities = (Array.isArray(activityRaw) ? activityRaw : []).slice(-15).map((a) => ({
            type: text(a?.type),
            content: text(a?.content),
            createdAt: dateText(a?.createdAt, true),
          }));
          const completedSubtasks = subtasks.filter((s) => s.isCompleted).length;
          return {
            mode,
            task: {
              id: text(task.id),
              ticketId: ticket,
              projectId: text(task.projectId),
              projectName: text(project?.name),
              projectSlug: slug,
              title: text(task.title),
              description: text(task.description),
              status: text(task.status),
              priority: text(task.priority),
              priorityLabel: PRIORITY_LABELS[task.priority] || text(task.priority),
              assigneeId: text(task.userId || task.assigneeId),
              assigneeName: text(task.assigneeName),
              labels,
              startDate: dateText(task.startDate),
              dueDate: dateText(task.dueDate),
              createdAt: dateText(task.createdAt, true),
              boardUrl: project?.workspaceId
                ? `${cfg.serverUrl}/dashboard/workspace/${project.workspaceId}/project/${task.projectId}/task/${task.id}`
                : '',
            },
            ...(parentRel
              ? {
                  parentTask: {
                    taskId: text(parentRel.sourceTask.id),
                    ticketId: ticketCodeOf(slug, parentRel.sourceTask.number, text(parentRel.sourceTask.id)),
                    title: text(parentRel.sourceTask.title),
                  },
                }
              : {}),
            subtaskSummary: {
              total: subtasks.length,
              completed: completedSubtasks,
              percent: subtasks.length ? Math.round((completedSubtasks / subtasks.length) * 100) : null,
            },
            subtasks,
            comments,
            recentActivities: activities,
          };
        }

        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;

        if (mode === 'search') {
          if (!keyword) throw invalid('search 模式需要提供 keyword（搜索关键词）。');
          let projectId;
          if (projectInput) {
            const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
            if (pr.unresolved) return pr.unresolved;
            projectId = pr.project.id;
          }
          const data = await apiClient.search(
            cfg,
            { q: keyword, type: 'tasks', workspaceId: workspace.id, projectId, limit: Math.min(limit, 50) },
            callOpts(exec.signal),
          );
          const rawResults = Array.isArray(data?.results) ? data.results : Array.isArray(data?.tasks) ? data.tasks : Array.isArray(data) ? data : [];
          const items = rawResults.map((item) => ({
            id: text(item?.id),
            ticketId: text(item?.ticketId || (item?.projectSlug && item?.number ? `${String(item.projectSlug).toUpperCase()}-${item.number}` : '')),
            title: text(item?.title || item?.name),
            projectName: text(item?.projectName),
            status: text(item?.status),
            priority: PRIORITY_LABELS[item?.priority] || text(item?.priority),
          }));
          const tbl = table(items, [
            ['单号', (r) => r.ticketId || r.id],
            ['标题', (r) => r.title],
            ['项目', (r) => r.projectName],
            ['状态', (r) => r.status],
            ['优先级', (r) => r.priority],
          ]);
          return { mode, keyword, total: items.length, items, ...tbl };
        }

        // mode === 'list'
        const pr = await resolveProject(cfg, workspace.id, projectInput, { required: false, signal: exec.signal });
        if (pr.unresolved) return pr.unresolved;
        const targetProjects = pr.project ? [pr.project] : pr.projects;
        if (!targetProjects.length) {
          return { mode, workspace, total: 0, rowCount: 0, columns: [], rows: [], note: '当前工作区还没有项目。' };
        }

        let resolvedAssignee = null;
        if (assigneeId || assigneeName) {
          const mem = await resolveMember(cfg, workspace.id, pr.project?.id, assigneeId, assigneeName, exec.signal);
          if (mem.unresolved) return mem.unresolved;
          resolvedAssignee = mem.member;
        }

        const collected = [];
        let scanTruncated = false;
        const memberMap = new Map();
        const membersRaw = await apiClient.listWorkspaceMembers(cfg, workspace.id, pr.project?.id, callOpts(exec.signal)).catch(() => []);
        for (const m of Array.isArray(membersRaw) ? membersRaw : []) {
          if (m?.id) memberMap.set(text(m.id), text(m.name));
        }

        for (const proj of targetProjects) {
          let statusSlug;
          if (statusInput && targetProjects.length === 1) {
            const colsRaw = await apiClient.listColumns(cfg, proj.id, callOpts(exec.signal));
            const cols = (Array.isArray(colsRaw) ? colsRaw : []).map((c) => ({
              slug: text(c?.slug || c?.id),
              name: text(c?.name || c?.slug),
              isFinal: Boolean(c?.isFinal),
            }));
            statusSlug = resolveColumnFromList(cols, statusInput)?.slug;
          }
          const scanned = await scanProjectTasks(
            cfg,
            proj.id,
            {
              ...(statusSlug ? { status: statusSlug } : {}),
              ...(priority ? { priority } : {}),
              ...(resolvedAssignee ? { assigneeId: resolvedAssignee.id } : {}),
              ...(sortBy ? { sortBy } : {}),
              ...(sortOrder ? { sortOrder } : {}),
              ...(dueBefore ? { dueBefore: toKaneoIsoDate(dueBefore, 'end') } : {}),
              ...(dueAfter ? { dueAfter: toKaneoIsoDate(dueAfter, 'start') } : {}),
            },
            exec.signal,
          );
          if (scanned.scanTruncated) scanTruncated = true;
          for (const t of scanned.tasks) {
            if (!includeSubtasks && t.isSubtask) continue;
            const lblNames = (Array.isArray(t.labels) ? t.labels : []).map((l) => text(l?.name)).filter(Boolean);
            const colName = text(t._columnName || t.status);
            if (onlyOpen && t._isFinal) continue;
            if (statusInput && targetProjects.length > 1) {
              const lower = statusInput.toLowerCase();
              if (text(t.status).toLowerCase() !== lower && colName.toLowerCase() !== lower) continue;
            }
            if (labelFilter) {
              const lf = labelFilter.toLowerCase();
              if (!lblNames.some((n) => n.toLowerCase() === lf || n.toLowerCase().includes(lf))) continue;
            }
            if (keyword) {
              const kw = keyword.toLowerCase();
              const ticket = ticketCodeOf(proj.slug, t.number, text(t.id)).toLowerCase();
              const hay = `${ticket} ${text(t.title).toLowerCase()} ${text(t.description).toLowerCase()}`;
              if (!hay.includes(kw)) continue;
            }
            collected.push({
              id: text(t.id),
              ticketId: ticketCodeOf(proj.slug, t.number, text(t.id)),
              projectId: proj.id,
              projectName: proj.name,
              title: text(t.title),
              labelsText: lblNames.join('、') || '-',
              status: colName,
              statusSlug: text(t.status),
              isFinal: Boolean(t._isFinal),
              priority: PRIORITY_LABELS[t.priority] || text(t.priority),
              assigneeName: text(t.assigneeName || memberMap.get(text(t.userId)) || '未指派'),
              subtaskProgress: formatSubtaskProgress(t.subtaskCounts),
              dueDate: dateText(t.dueDate) || '-',
              createdAt: dateText(t.createdAt),
            });
          }
        }

        const total = collected.length;
        const start = (page - 1) * limit;
        const slice = collected.slice(start, start + limit);
        const tbl = table(slice, [
          ['单号', (r) => r.ticketId],
          ['项目', (r) => r.projectName],
          ['标题', (r) => r.title],
          ['标签', (r) => r.labelsText],
          ['状态', (r) => r.status],
          ['优先级', (r) => r.priority],
          ['负责人', (r) => r.assigneeName],
          ['子任务进度', (r) => r.subtaskProgress],
          ['截止日期', (r) => r.dueDate],
          ['创建日期', (r) => r.createdAt],
        ]);
        return {
          mode,
          workspace,
          ...(pr.project ? { project: pr.project } : {}),
          total,
          page,
          limit,
          rowCount: slice.length,
          hasMore: start + slice.length < total,
          ...(scanTruncated ? { scanTruncated: true } : {}),
          items: slice.map((r) => ({ id: r.id, ticketId: r.ticketId, projectId: r.projectId, title: r.title, statusSlug: r.statusSlug })),
          ...tbl,
        };
      });
    },
  });

  // 工具 4：kaneo_create_task（录需求 / 提 Bug / 建子任务）
  registerTool({
    name: 'kaneo_create_task',
    description:
      '在 Kaneo 里录入新需求、提 Bug 或创建任务，并支持一次性拆出具体功能清单/验收子任务（subtasks，最多 50 条）与上传本地图片/文档附件（attachments，最多 20 个）。' +
      '需求文档请先由 AI 提取具体功能清单并向用户展示确认，确认后再调用本工具入库并上传原文档；' +
      '提交 Bug（itemType="bug"）时不需要解读/识别图片内容，直接把图片路径（支持多图）传给 attachments 存储即可，且必须齐备 5 项必填字段：产品名（project）、Bug 描述（description）、图片（attachments，至少 1 张）、优先级（priority：urgent/high/medium/low）、指定人员（assigneeName 或 assigneeId），缺任一项将拒绝创建并返回缺失清单供反问用户。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称；单工作区可省略' },
        project: { type: 'string', description: '目标产品/项目 ID、slug 或名称；提 Bug 时必填，普通需求在工作区仅 1 个项目时可省略' },
        title: { type: 'string', description: '必填：需求/Bug 简明标题（照用户原话提炼）' },
        description: { type: 'string', description: '需求详细描述或 Bug 完整描述（提 Bug 时必填，照用户原话写，不扩写）' },
        itemType: { type: 'string', enum: ['requirement', 'bug', 'task'], description: '类型：requirement 需求（自动打「需求」标签）、bug 缺陷（自动打「Bug」标签，强校验 5 项必填字段）、task 普通任务（默认）' },
        status: { type: 'string', description: '可选：目标看板列 slug 或中文名（如 待开发、开发中），不填默认项目首个未完成列' },
        priority: { type: 'string', enum: [...TASK_PRIORITIES], description: '优先级：urgent（紧急）、high（高）、medium（中）、low（低）；提 Bug 时必填且不能为 no-priority，需求/普通任务默认 medium' },
        assigneeId: { type: 'string', description: '指派负责人 ID（提 Bug 时与 assigneeName 二选一必填）' },
        assigneeName: { type: 'string', description: '指派负责人姓名（自动匹配；提 Bug 时与 assigneeId 二选一必填）' },
        labels: { type: 'array', items: { type: 'string' }, description: '可选：额外标签名列表' },
        startDate: { type: 'string', description: '可选：开始日期 YYYY-MM-DD' },
        dueDate: { type: 'string', description: '可选：截止日期 YYYY-MM-DD' },
        subtasks: { type: 'array', items: { type: 'string' }, description: '可选：一次性创建的功能清单/验收子任务条目（最多 50 条）' },
        attachments: { type: 'array', items: { type: 'string' }, description: '要上传并嵌入任务描述的本地图片或文档绝对路径列表（支持多图，最多 20 个，单文件上限 20MB；提 Bug 时必填至少 1 张图片，无需解读图片内容）' },
        parentTaskId: { type: 'string', description: '可选：若要作为某个已有任务的子任务，填父任务 ID' },
        parentTicketId: { type: 'string', description: '可选：若要作为某个已有任务的子任务，填父任务单号（如 MYF-3）' },
      },
      required: ['title'],
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        [
          'workspaceId',
          'project',
          'title',
          'description',
          'itemType',
          'status',
          'priority',
          'assigneeId',
          'assigneeName',
          'labels',
          'startDate',
          'dueDate',
          'subtasks',
          'attachments',
          'parentTaskId',
          'parentTicketId',
        ],
        'kaneo_create_task',
      );
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const title = optText(args, 'title', 200);
      if (!title) throw invalid('标题（title）不能为空。');
      const description = optNullableText(args, 'description', MAX_LONG_TEXT_LENGTH) ?? '';
      const itemType = optEnum(args, 'itemType', ['requirement', 'bug', 'task']) ?? 'task';
      const statusInput = optText(args, 'status');
      const explicitPriority = optEnum(args, 'priority', TASK_PRIORITIES);
      const priority = explicitPriority ?? 'medium';
      const assigneeId = optText(args, 'assigneeId');
      const assigneeName = optText(args, 'assigneeName');
      const extraLabels = optStringList(args, 'labels', 10, 50) ?? [];
      const startDate = optDate(args, 'startDate');
      const dueDate = optDate(args, 'dueDate');
      const subtasks = optStringList(args, 'subtasks', MAX_SUBTASKS_PER_CALL, 200) ?? [];
      const attachmentPaths = optStringList(args, 'attachments', MAX_ATTACHMENTS_PER_CALL, 1000) ?? [];
      const parentTaskId = optText(args, 'parentTaskId');
      const parentTicketId = optText(args, 'parentTicketId');

      return viaKaneo(async (cfg) => {
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;

        // 提 Bug 强制 5 项必填校验：产品名、Bug 描述、图片（支持多图）、优先级、指定人员；缺任一项立即阻断并列出候选供反问。
        const isBugFeedback = itemType === 'bug' && !parentTaskId && !parentTicketId;
        let preloadedBugAttachments = null;
        if (isBugFeedback) {
          const missingFields = [];
          const missingLabels = [];
          if (!projectInput) {
            missingFields.push('project');
            missingLabels.push('产品名');
          }
          if (!description.trim()) {
            missingFields.push('description');
            missingLabels.push('Bug 描述');
          }
          if (!attachmentPaths.length) {
            missingFields.push('attachments');
            missingLabels.push('Bug 截图/图片（支持多图）');
          }
          if (!explicitPriority || !BUG_VALID_PRIORITIES.includes(explicitPriority)) {
            missingFields.push('priority');
            missingLabels.push('优先级（紧急/高/中/低）');
          }
          if (!assigneeId && !assigneeName) {
            missingFields.push('assignee');
            missingLabels.push('指定人员');
          }

          if (missingFields.length) {
            const [prList, membersRaw] = await Promise.all([
              resolveProject(cfg, workspace.id, undefined, { signal: exec.signal }).catch(() => ({ projects: [] })),
              apiClient.listWorkspaceMembers(cfg, workspace.id, undefined, callOpts(exec.signal)).catch(() => []),
            ]);
            const availableProjects = (prList.projects || []).map((p) => ({
              id: p.id,
              name: p.name,
              slug: p.slug,
            }));
            const availableMembers = (Array.isArray(membersRaw) ? membersRaw : [])
              .map((m) => ({ id: text(m?.id), name: text(m?.name) }))
              .filter((m) => m.id && m.name);
            return {
              kind: MISSING_FIELDS_KIND,
              created: false,
              itemType: 'bug',
              missingFields,
              missingLabels,
              requiredFields: ['产品名', 'Bug 描述', '图片（支持多图）', '优先级', '指定人员'],
              availableProjects,
              availableMembers,
              availablePriorities: [...BUG_PRIORITY_OPTIONS],
              message: `提交 Bug 还缺少必填字段：${missingLabels.join('、')}。请一次性向用户反问补齐上述信息后再调用 kaneo_create_task；注意 Bug 图片直接存储即可，无需解读图片内容。`,
            };
          }

          // 提前单次读取并校验 Bug 图片附件（防 TOCTOU 且避免生成无图空 Bug）。
          preloadedBugAttachments = [];
          for (const filePath of attachmentPaths) {
            preloadedBugAttachments.push(await readSafeAttachmentFile(filePath));
          }
          if (!preloadedBugAttachments.some((f) => f.isImage)) {
            return {
              kind: MISSING_FIELDS_KIND,
              created: false,
              itemType: 'bug',
              missingFields: ['attachments'],
              missingLabels: ['Bug 截图/图片（至少 1 张 png/jpg/webp/gif 等图片，支持多图）'],
              requiredFields: ['产品名', 'Bug 描述', '图片（支持多图）', '优先级', '指定人员'],
              availablePriorities: [...BUG_PRIORITY_OPTIONS],
              message: '提交 Bug 至少需要附带 1 张图片（png/jpg/webp/gif 等，支持多图），当前传入的附件中不含图片。请向用户反问补充截图后再提交。',
            };
          }
        }

        let parentTask = null;
        let project = null;
        if (parentTaskId || parentTicketId) {
          parentTask = await resolveTask(
            cfg,
            { taskId: parentTaskId, ticketId: parentTicketId, workspaceId: workspace.id },
            exec.signal,
          );
          const pInfo = await apiClient.getProject(cfg, parentTask.projectId, callOpts(exec.signal));
          project = {
            id: text(pInfo?.id || parentTask.projectId),
            name: text(pInfo?.name),
            slug: text(pInfo?.slug),
            workspaceId: text(pInfo?.workspaceId || workspace.id),
          };
        } else {
          const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
          if (pr.unresolved) return pr.unresolved;
          project = pr.project;
        }

        const colsRaw = await apiClient.listColumns(cfg, project.id, callOpts(exec.signal));
        const columns = (Array.isArray(colsRaw) ? colsRaw : []).map((c) => ({
          slug: text(c?.slug || c?.id),
          name: text(c?.name || c?.slug),
          isFinal: Boolean(c?.isFinal),
          position: toNumber(c?.position) ?? 0,
        }));
        const chosenCol = statusInput
          ? resolveColumnFromList(columns, statusInput)
          : columns.find((c) => !c.isFinal) || columns[0] || { slug: 'to-do', name: '待开发' };

        let member = null;
        if (assigneeId || assigneeName) {
          const mem = await resolveMember(cfg, workspace.id, project.id, assigneeId, assigneeName, exec.signal);
          if (mem.unresolved) return mem.unresolved;
          member = mem.member;
        }

        const createBody = {
          title,
          description,
          priority,
          status: chosenCol.slug,
          ...(startDate ? { startDate: toKaneoIsoDate(startDate) } : {}),
          ...(dueDate ? { dueDate: toKaneoIsoDate(dueDate) } : {}),
          ...(member ? { userId: member.id } : {}),
        };
        const created = await apiClient.createTask(cfg, project.id, createBody, callOpts(exec.signal));
        const taskId = text(created?.id);
        const ticketId = ticketCodeOf(project.slug, created?.number, taskId);

        // 自动挂载 itemType 标签与用户额外标签。
        const labelRequests = [];
        if (ITEM_TYPE_LABELS[itemType]) labelRequests.push(ITEM_TYPE_LABELS[itemType]);
        for (const nameItem of extraLabels) labelRequests.push({ name: nameItem });
        const attachedLabels = await attachLabelsByName(cfg, workspace.id, taskId, labelRequests, exec.signal);

        // 若指定父任务，建立 subtask 关系。
        if (parentTask) {
          await apiClient.createTaskRelation(
            cfg,
            { sourceTaskId: parentTask.id, targetTaskId: taskId, relationType: 'subtask' },
            callOpts(exec.signal),
          );
        }

        // 若提供验收子任务清单，逐条创建并挂接。
        const createdSubtasks = [];
        const defaultOpenSlug = (columns.find((c) => !c.isFinal) || chosenCol).slug;
        for (const subTitle of subtasks) {
          const sub = await apiClient.createTask(
            cfg,
            project.id,
            {
              title: subTitle,
              description: '',
              priority,
              status: defaultOpenSlug,
              ...(member ? { userId: member.id } : {}),
            },
            callOpts(exec.signal),
          );
          if (sub?.id) {
            await apiClient.createTaskRelation(
              cfg,
              { sourceTaskId: taskId, targetTaskId: sub.id, relationType: 'subtask' },
              callOpts(exec.signal),
            );
            createdSubtasks.push({
              taskId: text(sub.id),
              ticketId: ticketCodeOf(project.slug, sub.number, text(sub.id)),
              title: subTitle,
            });
          }
        }

        // 若提供本地图片/附件路径，逐个上传并自动嵌入任务描述中，确保在看板中可直接渲染/下载。
        let finalDescription = description;
        const uploadedAttachments = [];
        const attachmentWarnings = [];
        const filesToUpload = preloadedBugAttachments
          ? preloadedBugAttachments.map((file) => ({ file, rawPath: file.filename }))
          : attachmentPaths.map((rawPath) => ({ file: null, rawPath }));
        if (filesToUpload.length) {
          const markdownLines = [];
          for (const item of filesToUpload) {
            try {
              const file = item.file || (await readSafeAttachmentFile(item.rawPath));
              const presign = await apiClient.createTaskImageUpload(
                cfg,
                taskId,
                { filename: file.filename, contentType: file.contentType, size: file.size, surface: 'description' },
                callOpts(exec.signal),
              );
              await apiClient.uploadAssetBytes(presign.uploadUrl, presign.headers, file.buffer, callOpts(exec.signal));
              const finalized = await apiClient.finalizeTaskImageUpload(
                cfg,
                taskId,
                { key: presign.key, filename: file.filename, contentType: file.contentType, size: file.size, surface: 'description' },
                callOpts(exec.signal),
              );
              const md = formatAttachmentMarkdown({ filename: file.filename, isImage: file.isImage, url: finalized.url });
              markdownLines.push(md);
              uploadedAttachments.push({
                id: text(finalized.id),
                filename: file.filename,
                contentType: file.contentType,
                size: file.size,
                kind: file.isImage ? 'image' : 'attachment',
                url: text(finalized.url),
                markdown: md,
              });
            } catch (error) {
              if (isFatalRequestError(error)) throw error;
              attachmentWarnings.push(`${basename(item.rawPath)} 上传失败：${safeErrorMessage(error)}`);
            }
          }
          if (markdownLines.length) {
            finalDescription = finalDescription ? `${finalDescription}\n\n${markdownLines.join('\n\n')}` : markdownLines.join('\n\n');
            if (typeof apiClient.updateTaskDescription === 'function') {
              await apiClient.updateTaskDescription(cfg, taskId, finalDescription, callOpts(exec.signal));
            } else {
              const full = await apiClient.getTask(cfg, taskId, callOpts(exec.signal));
              await apiClient.updateTask(cfg, taskId, buildFullTaskUpdateBody(full, { description: finalDescription }), callOpts(exec.signal));
            }
          }
        }

        return {
          created: true,
          task: {
            id: taskId,
            ticketId,
            projectId: project.id,
            projectName: project.name,
            title,
            description: finalDescription,
            itemType,
            status: chosenCol.name,
            statusSlug: chosenCol.slug,
            priority,
            priorityLabel: PRIORITY_LABELS[priority] || priority,
            assigneeId: member?.id || '',
            assigneeName: member?.name || '未指派',
            labels: attachedLabels.map((l) => l.name),
            startDate: startDate || '',
            dueDate: dueDate || '',
            boardUrl: `${cfg.serverUrl}/dashboard/workspace/${workspace.id}/project/${project.id}/task/${taskId}`,
          },
          ...(parentTask ? { parentTaskId: text(parentTask.id) } : {}),
          subtasks: createdSubtasks,
          ...(uploadedAttachments.length ? { attachments: uploadedAttachments } : {}),
          ...(attachmentWarnings.length ? { warnings: attachmentWarnings } : {}),
        };
      });
    },
  });

  // 工具 7：kaneo_upload_attachment（给已有任务上传本地图片/附件，自动嵌入描述或评论）
  registerTool({
    name: 'kaneo_upload_attachment',
    description:
      '把本地图片（png/jpg/webp/gif 等）或文档附件（pdf/docx/xlsx/zip 等，单文件上限 20MB）真正上传到 Kaneo 存储，并自动以可渲染图片 ![name](url) 或可下载链接嵌入到指定任务的描述（surface="description"，默认）或评论（surface="comment"）中。切勿只在描述里写本地文件路径而不上传。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: '目标任务 ID（与 ticketId 二选一）' },
        ticketId: { type: 'string', description: '目标任务单号，例如 XZAI-1（与 taskId 二选一）' },
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：辅助定位单号的项目名称/slug/ID' },
        filePaths: { type: 'array', items: { type: 'string' }, description: '必填：本地文件绝对路径列表（最多 20 个，单文件不超过 20MB）' },
        surface: { type: 'string', enum: ['description', 'comment'], description: '挂载位置：description 追加到任务描述（默认）；comment 以一条新评论发出' },
        caption: { type: 'string', description: '可选：附带说明文字（例如「参考原型图」）' },
        appendToTask: { type: 'boolean', description: '可选：是否自动写入任务描述或评论，默认 true；false 时仅上传并返回可嵌入的 url 与 markdown' },
      },
      required: ['filePaths'],
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        ['taskId', 'ticketId', 'workspaceId', 'project', 'filePaths', 'surface', 'caption', 'appendToTask'],
        'kaneo_upload_attachment',
      );
      const taskIdInput = optText(args, 'taskId');
      const ticketIdInput = optText(args, 'ticketId');
      if (!taskIdInput && !ticketIdInput) {
        throw invalid('请提供目标任务的 taskId 或 ticketId（如 XZAI-1）。');
      }
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const filePaths = optStringList(args, 'filePaths', MAX_ATTACHMENTS_PER_CALL, 1000) ?? [];
      if (!filePaths.length) {
        throw invalid('filePaths 至少需要提供 1 个本地文件路径。');
      }
      const surface = optEnum(args, 'surface', ['description', 'comment']) ?? 'description';
      const caption = optText(args, 'caption', 500);
      const appendToTask = optBool(args, 'appendToTask') ?? true;

      return viaKaneo(async (cfg) => {
        let resolvedWsId;
        let resolvedProjId;
        if (workspaceInput || projectInput) {
          const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
          if (ws.unresolved) return ws.unresolved;
          resolvedWsId = ws.workspace.id;
          if (projectInput) {
            const pr = await resolveProject(cfg, resolvedWsId, projectInput, { required: true, signal: exec.signal });
            if (pr.unresolved) return pr.unresolved;
            resolvedProjId = pr.project.id;
          }
        }
        const task = await resolveTask(
          cfg,
          { taskId: taskIdInput, ticketId: ticketIdInput, workspaceId: resolvedWsId, projectId: resolvedProjId },
          exec.signal,
        );
        const project = await apiClient.getProject(cfg, task.projectId, callOpts(exec.signal)).catch(() => null);
        const ticket = ticketCodeOf(text(project?.slug), task.number, text(task.id));

        const uploaded = [];
        const warnings = [];
        for (const fp of filePaths) {
          try {
            const file = await readSafeAttachmentFile(fp);
            const presign = await apiClient.createTaskImageUpload(
              cfg,
              task.id,
              { filename: file.filename, contentType: file.contentType, size: file.size, surface },
              callOpts(exec.signal),
            );
            await apiClient.uploadAssetBytes(presign.uploadUrl, presign.headers, file.buffer, callOpts(exec.signal));
            const finalized = await apiClient.finalizeTaskImageUpload(
              cfg,
              task.id,
              { key: presign.key, filename: file.filename, contentType: file.contentType, size: file.size, surface },
              callOpts(exec.signal),
            );
            const markdown = formatAttachmentMarkdown({ filename: file.filename, isImage: file.isImage, url: finalized.url });
            uploaded.push({
              id: text(finalized.id),
              filename: file.filename,
              contentType: file.contentType,
              size: file.size,
              kind: file.isImage ? 'image' : 'attachment',
              url: text(finalized.url),
              markdown,
            });
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
            warnings.push(`${basename(fp)} 上传失败：${safeErrorMessage(error)}`);
          }
        }

        let appended = false;
        if (appendToTask && uploaded.length) {
          const block = [...(caption ? [caption] : []), ...uploaded.map((u) => u.markdown)].join('\n\n');
          if (surface === 'comment') {
            await apiClient.createComment(cfg, task.id, block, callOpts(exec.signal));
            appended = true;
          } else {
            const currentDesc = text(task.description).trim();
            const nextDesc = currentDesc ? `${currentDesc}\n\n${block}` : block;
            if (typeof apiClient.updateTaskDescription === 'function') {
              await apiClient.updateTaskDescription(cfg, task.id, nextDesc, callOpts(exec.signal));
            } else {
              await apiClient.updateTask(cfg, task.id, buildFullTaskUpdateBody(task, { description: nextDesc }), callOpts(exec.signal));
            }
            appended = true;
          }
        }

        return {
          taskId: text(task.id),
          ticketId: ticket,
          surface,
          appended,
          uploadedCount: uploaded.length,
          uploaded,
          ...(warnings.length ? { warnings } : {}),
          message: uploaded.length
            ? `已为 ${ticket} 上传 ${uploaded.length} 个文件${appended ? (surface === 'comment' ? '并发布到评论' : '并嵌入任务描述') : ''}。`
            : `未能上传任何文件${warnings.length ? `：${warnings.join('；')}` : ''}。`,
        };
      });
    },
  });

  // 工具 5：kaneo_update_task（先读后写修改需求/Bug、切列、指派、标签、补/勾子任务、加评论）
  registerTool({
    name: 'kaneo_update_task',
    description:
      '修改 Kaneo 里已有的需求、Bug 或子任务（先读原记录再合并，不会清空未传字段），返回改动前后对照 changes。支持修改标题、描述、状态列、优先级、负责人、起止日期、增删标签、追加验收子任务、标记子任务完成、移动项目以及添加评论。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: '目标任务 ID（与 ticketId 二选一）' },
        ticketId: { type: 'string', description: '目标任务单号，如 MYF-3（与 taskId 二选一）' },
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：辅助定位单号的项目名称/slug/ID' },
        title: { type: 'string', description: '可选：新标题（照用户原话写）' },
        description: { type: 'string', description: '可选：新描述（传空串清空；照用户原话写，不扩写）' },
        status: { type: 'string', description: '可选：新状态列 slug 或中文名（如 进行中、审核中、已完成）' },
        priority: { type: 'string', enum: [...TASK_PRIORITIES], description: '可选：新优先级' },
        assigneeId: { type: 'string', description: '可选：新负责人 ID' },
        assigneeName: { type: 'string', description: '可选：新负责人姓名' },
        unassign: { type: 'boolean', description: '可选：true 时取消当前指派' },
        startDate: { type: 'string', description: '可选：新开始日期 YYYY-MM-DD（传空串清空）' },
        dueDate: { type: 'string', description: '可选：新截止日期 YYYY-MM-DD（传空串清空）' },
        addLabels: { type: 'array', items: { type: 'string' }, description: '可选：要添加的标签名列表' },
        removeLabels: { type: 'array', items: { type: 'string' }, description: '可选：要移除的标签名列表' },
        addSubtasks: { type: 'array', items: { type: 'string' }, description: '可选：追加的验收子任务标题列表' },
        completeSubtaskIds: { type: 'array', items: { type: 'string' }, description: '可选：要标记为已完成的子任务 ID 或单号列表' },
        addComment: { type: 'string', description: '可选：追加一条评论（照用户原话写）' },
        moveToProject: { type: 'string', description: '可选：移动到另一个项目（ID/slug/名称）' },
        moveToStatus: { type: 'string', description: '可选：移动项目时的目标状态列' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        [
          'taskId',
          'ticketId',
          'workspaceId',
          'project',
          'title',
          'description',
          'status',
          'priority',
          'assigneeId',
          'assigneeName',
          'unassign',
          'startDate',
          'dueDate',
          'addLabels',
          'removeLabels',
          'addSubtasks',
          'completeSubtaskIds',
          'addComment',
          'moveToProject',
          'moveToStatus',
        ],
        'kaneo_update_task',
      );
      const taskId = optText(args, 'taskId');
      const ticketId = optText(args, 'ticketId');
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const title = optText(args, 'title', 200);
      const description = optNullableText(args, 'description', MAX_LONG_TEXT_LENGTH);
      const statusInput = optText(args, 'status');
      const priority = optEnum(args, 'priority', TASK_PRIORITIES);
      const assigneeId = optText(args, 'assigneeId');
      const assigneeName = optText(args, 'assigneeName');
      const unassign = optBool(args, 'unassign') ?? false;
      const startDate = optDate(args, 'startDate', { allowEmpty: true });
      const dueDate = optDate(args, 'dueDate', { allowEmpty: true });
      const addLabels = optStringList(args, 'addLabels', 10, 50) ?? [];
      const removeLabels = optStringList(args, 'removeLabels', 10, 50) ?? [];
      const addSubtasks = optStringList(args, 'addSubtasks', 20, 200) ?? [];
      const completeSubtaskIds = optStringList(args, 'completeSubtaskIds', 20, 100) ?? [];
      const addComment = optText(args, 'addComment', MAX_LONG_TEXT_LENGTH);
      const moveToProject = optText(args, 'moveToProject');
      const moveToStatus = optText(args, 'moveToStatus');

      const hasMutation =
        title !== undefined ||
        description !== undefined ||
        statusInput !== undefined ||
        priority !== undefined ||
        assigneeId !== undefined ||
        assigneeName !== undefined ||
        unassign ||
        startDate !== undefined ||
        dueDate !== undefined ||
        addLabels.length > 0 ||
        removeLabels.length > 0 ||
        addSubtasks.length > 0 ||
        completeSubtaskIds.length > 0 ||
        addComment !== undefined ||
        moveToProject !== undefined;
      if (!hasMutation) throw invalid('请至少提供一项要修改的内容（例如 status、title、description、assigneeName、addSubtasks 或 addComment）。');

      return viaKaneo(async (cfg) => {
        let resolvedWsId;
        let resolvedProjId;
        if (workspaceInput || projectInput) {
          const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
          if (ws.unresolved) return ws.unresolved;
          resolvedWsId = ws.workspace.id;
          if (projectInput) {
            const pr = await resolveProject(cfg, resolvedWsId, projectInput, { required: true, signal: exec.signal });
            if (pr.unresolved) return pr.unresolved;
            resolvedProjId = pr.project.id;
          }
        }
        const existing = await resolveTask(cfg, { taskId, ticketId, workspaceId: resolvedWsId, projectId: resolvedProjId }, exec.signal);
        const project = await apiClient.getProject(cfg, existing.projectId, callOpts(exec.signal));
        const workspaceId = text(project?.workspaceId || resolvedWsId);
        const colsRaw = await apiClient.listColumns(cfg, existing.projectId, callOpts(exec.signal));
        const columns = (Array.isArray(colsRaw) ? colsRaw : []).map((c) => ({
          slug: text(c?.slug || c?.id),
          name: text(c?.name || c?.slug),
          isFinal: Boolean(c?.isFinal),
        }));

        let activeColumns = columns;
        let current = existing;
        let movedProject = null;

        // 1. 跨项目移动（若指定）：先拉目标项目列并执行移动，再刷新任务最新快照，避免后续 PUT 拿旧状态/旧 position 覆盖。
        if (moveToProject) {
          const destPr = await resolveProject(cfg, workspaceId, moveToProject, { required: true, signal: exec.signal });
          if (destPr.unresolved) return destPr.unresolved;
          const destColsRaw = await apiClient.listColumns(cfg, destPr.project.id, callOpts(exec.signal));
          const destCols = (Array.isArray(destColsRaw) ? destColsRaw : []).map((c) => ({
            slug: text(c?.slug || c?.id),
            name: text(c?.name || c?.slug),
            isFinal: Boolean(c?.isFinal),
          }));
          const requestedDestStatus = moveToStatus ?? statusInput;
          const destStatus = requestedDestStatus !== undefined ? resolveColumnFromList(destCols, requestedDestStatus).slug : undefined;
          const movedRes = await apiClient.moveTask(cfg, existing.id, destPr.project.id, destStatus, callOpts(exec.signal));
          movedProject = destPr.project;
          activeColumns = destCols;
          const refreshed = await apiClient.getTask(cfg, existing.id, callOpts(exec.signal)).catch((error) => {
            if (isFatalRequestError(error)) throw error;
            return null;
          });
          current = refreshed || {
            ...existing,
            projectId: destPr.project.id,
            ...(destStatus ? { status: destStatus } : {}),
            ...(movedRes?.number ? { number: movedRes.number } : {}),
            ...(movedRes?.position !== undefined ? { position: movedRes.position } : {}),
          };
        }

        let nextStatusSlug;
        if (statusInput !== undefined && !movedProject) {
          nextStatusSlug = resolveColumnFromList(activeColumns, statusInput).slug;
        } else if (statusInput !== undefined && movedProject && moveToStatus === undefined) {
          const targetSlug = resolveColumnFromList(activeColumns, statusInput).slug;
          if (text(current.status) !== targetSlug) nextStatusSlug = targetSlug;
        }

        let nextAssignee = undefined;
        let nextAssigneeName = text(existing.assigneeName);
        if (unassign) {
          nextAssignee = null;
          nextAssigneeName = '未指派';
        } else if (assigneeId || assigneeName) {
          const mem = await resolveMember(cfg, workspaceId, current.projectId, assigneeId, assigneeName, exec.signal);
          if (mem.unresolved) return mem.unresolved;
          nextAssignee = mem.member.id;
          nextAssigneeName = mem.member.name;
        }

        const beforeSummary = {
          title: text(existing.title),
          description: text(existing.description),
          status: text(existing.status),
          priority: text(existing.priority),
          assignee: text(existing.assigneeName) || '未指派',
          startDate: dateText(existing.startDate),
          dueDate: dateText(existing.dueDate),
        };

        // 2. 主字段读取合并更新（基于最新 current 快照）
        const needFieldPut =
          title !== undefined ||
          description !== undefined ||
          nextStatusSlug !== undefined ||
          priority !== undefined ||
          nextAssignee !== undefined ||
          startDate !== undefined ||
          dueDate !== undefined;
        let updated = current;
        if (needFieldPut) {
          const patch = {
            ...(title !== undefined ? { title } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(nextStatusSlug !== undefined ? { status: nextStatusSlug } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(nextAssignee !== undefined ? { userId: nextAssignee } : {}),
            ...(startDate !== undefined ? { startDate: startDate ? toKaneoIsoDate(startDate) : null } : {}),
            ...(dueDate !== undefined ? { dueDate: dueDate ? toKaneoIsoDate(dueDate) : null } : {}),
          };
          const fullBody = buildFullTaskUpdateBody(current, patch);
          updated = (await apiClient.updateTask(cfg, existing.id, fullBody, callOpts(exec.signal))) || { ...current, ...fullBody };
        }

        // 3. 标签增删
        const addedLabels = await attachLabelsByName(cfg, workspaceId, existing.id, addLabels, exec.signal);
        const removedLabels = [];
        if (removeLabels.length) {
          const currentLabels = await apiClient.listTaskLabels(cfg, existing.id, callOpts(exec.signal)).catch((error) => {
            if (isFatalRequestError(error)) throw error;
            return [];
          });
          const targets = new Set(removeLabels.map((n) => n.toLowerCase()));
          for (const lbl of Array.isArray(currentLabels) ? currentLabels : []) {
            if (targets.has(normalizeLabelName(lbl?.name)) && lbl?.id) {
              await apiClient.deleteLabel(cfg, lbl.id, callOpts(exec.signal));
              removedLabels.push(text(lbl.name));
            }
          }
        }

        // 4. 追加验收子任务
        const addedSubtasks = [];
        if (addSubtasks.length) {
          const activeProjId = movedProject?.id || current.projectId;
          const activeSlug = movedProject?.slug || text(project?.slug);
          const openCol = (activeColumns.find((c) => !c.isFinal) || activeColumns[0] || { slug: 'to-do' }).slug;
          for (const subTitle of addSubtasks) {
            const sub = await apiClient.createTask(
              cfg,
              activeProjId,
              {
                title: subTitle,
                description: '',
                priority: text(updated.priority || current.priority || 'medium'),
                status: openCol,
                ...(updated.userId ? { userId: text(updated.userId) } : {}),
              },
              callOpts(exec.signal),
            );
            if (sub?.id) {
              await apiClient.createTaskRelation(
                cfg,
                { sourceTaskId: existing.id, targetTaskId: sub.id, relationType: 'subtask' },
                callOpts(exec.signal),
              );
              addedSubtasks.push({
                taskId: text(sub.id),
                ticketId: ticketCodeOf(activeSlug, sub.number, text(sub.id)),
                title: subTitle,
              });
            }
          }
        }

        // 5. 标记子任务完成（移动到项目完成列）
        const completedSubtasks = [];
        if (completeSubtaskIds.length) {
          const finalCol = activeColumns.find((c) => c.isFinal) || resolveColumnFromList(activeColumns, 'done');
          const rels = await apiClient.getTaskRelations(cfg, existing.id, callOpts(exec.signal)).catch((error) => {
            if (isFatalRequestError(error)) throw error;
            return [];
          });
          const slug = movedProject?.slug || text(project?.slug);
          const childMap = new Map();
          for (const r of Array.isArray(rels) ? rels : []) {
            if (r?.relationType === 'subtask' && r?.sourceTaskId === existing.id && r?.targetTask?.id) {
              const cid = text(r.targetTask.id);
              const cTicket = ticketCodeOf(slug, r.targetTask.number, cid);
              childMap.set(cid, { id: cid, ticketId: cTicket, title: text(r.targetTask.title) });
              childMap.set(cTicket.toLowerCase(), { id: cid, ticketId: cTicket, title: text(r.targetTask.title) });
            }
          }
          for (const ref of completeSubtaskIds) {
            const matched = childMap.get(ref) || childMap.get(ref.toLowerCase());
            const targetId = matched ? matched.id : ref;
            await apiClient.updateTaskStatus(cfg, targetId, finalCol.slug, callOpts(exec.signal));
            completedSubtasks.push({
              taskId: targetId,
              ticketId: matched?.ticketId || targetId,
              title: matched?.title || '',
              status: finalCol.slug,
            });
          }
        }

        // 6. 添加评论
        let comment = null;
        if (addComment) {
          const createdComment = await apiClient.createComment(cfg, existing.id, addComment, callOpts(exec.signal));
          comment = { id: text(createdComment?.id), content: addComment };
        }

        const afterSummary = {
          title: text(updated.title),
          description: text(updated.description),
          status: text(updated.status),
          priority: text(updated.priority),
          assignee: nextAssigneeName || '未指派',
          startDate: dateText(updated.startDate),
          dueDate: dateText(updated.dueDate),
        };
        const changes = changesOf(beforeSummary, afterSummary, {
          title: '标题',
          description: '描述',
          status: '状态',
          priority: '优先级',
          assignee: '负责人',
          startDate: '开始日期',
          dueDate: '截止日期',
        });
        if (movedProject) changes.push({ field: '所属项目', before: text(project?.name), after: movedProject.name });
        if (addedLabels.length) changes.push({ field: '新增标签', before: '', after: addedLabels.map((l) => l.name).join('、') });
        if (removedLabels.length) changes.push({ field: '移除标签', before: removedLabels.join('、'), after: '' });

        const finalSlug = movedProject?.slug || text(project?.slug);
        const finalNumber = updated.number ?? current.number ?? existing.number;
        return {
          updated: true,
          taskId: text(existing.id),
          ticketId: ticketCodeOf(finalSlug, finalNumber, text(existing.id)),
          changes,
          ...(addedSubtasks.length ? { addedSubtasks } : {}),
          ...(completedSubtasks.length ? { completedSubtasks } : {}),
          ...(comment ? { comment } : {}),
        };
      });
    },
  });

  // 工具 6：kaneo_delete_task（高危物理隔离：只生成确认卡片，不直接删除）
  registerTool({
    name: 'kaneo_delete_task',
    description:
      '发起删除一个或多个 Kaneo 需求/Bug/任务。本工具不会直接删除数据，只在对话里显示「确认删除」卡片；只有用户亲自点「确认删除」后才会执行，删除后无法恢复。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskIds: { type: 'array', items: { type: 'string' }, description: '可选：待删除的任务 ID 列表（最多 20 条）' },
        ticketIds: { type: 'array', items: { type: 'string' }, description: '可选：待删除的单号列表（如 ["MYF-3"]，最多 20 条）' },
        workspaceId: { type: 'string', description: '可选：辅助定位单号的工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：辅助定位单号的项目名称/slug/ID' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(args, ['taskIds', 'ticketIds', 'workspaceId', 'project'], 'kaneo_delete_task');
      const taskIds = optStringList(args, 'taskIds', MAX_DELETE_IDS, 100) ?? [];
      const ticketIds = optStringList(args, 'ticketIds', MAX_DELETE_IDS, 50) ?? [];
      if (!taskIds.length && !ticketIds.length) {
        throw invalid('请提供要删除的 taskIds 或 ticketIds（例如 ticketIds=["MYF-3"]）。');
      }
      if (taskIds.length + ticketIds.length > MAX_DELETE_IDS) {
        throw invalid(`单次最多只能发起删除 ${MAX_DELETE_IDS} 条任务。`);
      }
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');

      return viaKaneo(async (cfg) => {
        let resolvedWsId;
        let resolvedProjId;
        if (workspaceInput || projectInput) {
          const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
          if (ws.unresolved) return ws.unresolved;
          resolvedWsId = ws.workspace.id;
          if (projectInput) {
            const pr = await resolveProject(cfg, resolvedWsId, projectInput, { required: true, signal: exec.signal });
            if (pr.unresolved) return pr.unresolved;
            resolvedProjId = pr.project.id;
          }
        }

        const items = [];
        const skipped = [];
        const seenIds = new Set();
        const projectCache = new Map();
        const projectOf = async (pid) => {
          if (projectCache.has(pid)) return projectCache.get(pid);
          const p = await apiClient.getProject(cfg, pid, callOpts(exec.signal)).catch(() => null);
          projectCache.set(pid, p);
          return p;
        };

        for (const id of taskIds) {
          try {
            const t = await apiClient.getTask(cfg, id, callOpts(exec.signal));
            if (t?.id && !seenIds.has(t.id)) {
              seenIds.add(t.id);
              const proj = await projectOf(t.projectId);
              const ticket = ticketCodeOf(proj?.slug, t.number, t.id);
              items.push({ id: t.id, ticketId: ticket, label: `${ticket} ${text(t.title)}（${text(proj?.name || t.projectId)}）` });
            }
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
            skipped.push({ id, reason: safeErrorMessage(error, '未找到该任务') });
          }
        }
        for (const tk of ticketIds) {
          try {
            const t = await apiClient.getTaskByTicketId(
              cfg,
              tk,
              { workspaceId: resolvedWsId, projectId: resolvedProjId },
              callOpts(exec.signal),
            );
            if (t?.id && !seenIds.has(t.id)) {
              seenIds.add(t.id);
              const proj = await projectOf(t.projectId);
              const ticket = ticketCodeOf(proj?.slug, t.number, t.id);
              items.push({ id: t.id, ticketId: ticket, label: `${ticket} ${text(t.title)}（${text(proj?.name || t.projectId)}）` });
            }
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
            skipped.push({ id: tk, reason: safeErrorMessage(error, '未找到该单号') });
          }
        }

        if (!items.length) {
          throw invalid(`没有找到可删除的任务。${skipped.map((s) => `${s.id}：${s.reason}`).join('；')}`);
        }

        const actionId = `kdel_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const { session, turn } = sessionTurnOf(exec.sessionId || null, exec.callId);
        stagePendingAction({
          actionId,
          serverUrl: cfg.serverUrl,
          accountId: cfg.accountId,
          session,
          turn,
          items,
          skipped,
          status: 'pending',
          results: [],
        });

        return {
          kind: ACTION_PENDING_KIND,
          actionId,
          action: 'delete',
          title: `确认删除 ${items.length} 条 Kaneo 任务`,
          items,
          skipped,
          hint: '确认删除卡片已显示在对话末尾，尚未执行删除。请用户核对后点击卡片上的「确认删除」；不要说已经删除。',
        };
      });
    },
  });

  // 工具 9：kaneo_check_progress（团队每日进展 + 催 PM 预警 / 代码仓实时动态与分支提交 / 单需求多平台 Diff 核验）
  registerTool({
    name: 'kaneo_check_progress',
    description:
      '追踪研发工作进展与代码仓动态（统一支持服务端托管的 GitLab、Gitee、GitHub 私有仓库，无需本机额外配仓库 Token）。mode="team"（默认）：按负责人汇总各项目进行中/待办任务、pmAlerts，并在指定项目时顺带返回代码仓近期提交与分支动态；mode="repo"：直接读取项目描述里绑定的 GitLab/Gitee/GitHub 仓库最近提交、活跃分支、MR/PR 与已核验进度（即使看板尚未录任务也能看真实代码开发进展），可选 triggerSync=true 立即触发同步；mode="task"：核验单个需求的验收子任务清单，自动通过服务端同步代理（或本机 GitHub 映射）拉取净业务代码 Diff。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: {
          type: 'string',
          enum: ['team', 'repo', 'task'],
          description: 'team 团队每日进展与催 PM 预警（默认）；repo 查看项目绑定代码仓（GitLab/Gitee/GitHub）最近提交、活跃分支与 MR/PR；task 单需求验收项与代码 Diff 核验',
        },
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：指定单个项目（名称、slug 或 ID）；repo 模式必填或单项目自动选中；team 模式下不填则汇总整个工作区' },
        taskId: { type: 'string', description: 'task 模式可选：任务 ID' },
        ticketId: { type: 'string', description: 'task 模式可选：单号（如 MYF-3、XZAI-1）' },
        branch: { type: 'string', description: '可选：指定要查看或对比的分支名（repo 模式默认取项目环境分支，task 模式默认按单号自动匹配）' },
        baseBranch: { type: 'string', description: 'task 模式可选：对比基准分支，默认取项目描述环境分支或仓库默认分支' },
        repo: { type: 'string', description: '可选：限定或临时指定仓库名（多仓项目可按仓库名过滤）' },
        commitLimit: { type: 'integer', minimum: 1, maximum: 50, description: 'repo 模式可选：每个仓库返回的最近提交条数，默认 20' },
        triggerSync: { type: 'boolean', description: 'repo 模式可选：true 时先立即触发一次线上进度同步再返回最新状态' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(
        args,
        ['mode', 'workspaceId', 'project', 'taskId', 'ticketId', 'branch', 'baseBranch', 'repo', 'commitLimit', 'triggerSync'],
        'kaneo_check_progress',
      );
      const mode = optEnum(args, 'mode', ['team', 'repo', 'task']) ?? 'team';
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const taskId = optText(args, 'taskId');
      const ticketId = optText(args, 'ticketId');
      const branchInput = optText(args, 'branch');
      const baseBranchInput = optText(args, 'baseBranch');
      const repoInput = optText(args, 'repo');
      const commitLimit = optInt(args, 'commitLimit', 1, 50) ?? 20;
      const triggerSync = optBool(args, 'triggerSync') ?? false;

      return viaKaneo(async (cfg) => {
        const ghCfg = await accounts.getGithubConfig();

        if (mode === 'repo') {
          const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
          if (ws.unresolved) return ws.unresolved;
          const workspace = ws.workspace;
          const pr = await resolveProject(cfg, workspace.id, projectInput, { required: true, signal: exec.signal });
          if (pr.unresolved) return pr.unresolved;

          let syncResult = null;
          if (triggerSync && typeof apiClient.triggerProgressSync === 'function') {
            const trig = await apiClient.triggerProgressSync(
              cfg,
              { projectKeys: [pr.project.slug] },
              callOpts(exec.signal),
            );
            if (trig.available) syncResult = trig.result || { ok: true };
          }

          const activity =
            typeof apiClient.getProjectRepoActivity === 'function'
              ? await apiClient.getProjectRepoActivity(
                  cfg,
                  pr.project.slug,
                  { branch: branchInput, commitLimit },
                  callOpts(exec.signal),
                )
              : { available: false };

          if (!activity.available) {
            return {
              mode,
              workspace,
              project: pr.project,
              syncAvailable: false,
              message: '当前 Kaneo 服务器未启用 /progress-sync 代码进度同步服务，无法通过服务端读取私有 GitLab/Gitee/GitHub 仓库。',
            };
          }

          const repos = Array.isArray(activity.repos) ? activity.repos : [];
          const commitRows = [];
          for (const r of repos) {
            for (const c of Array.isArray(r.recentCommits) ? r.recentCommits : []) {
              commitRows.push({
                repo: r.repo,
                provider: r.provider,
                branch: r.inspectedBranch || r.baseBranch,
                author: text(c.author),
                date: dateText(c.date, true),
                message: text(c.message),
                shortSha: text(c.shortSha || String(c.sha || '').slice(0, 8)),
              });
            }
          }
          const tbl = table(commitRows, [
            ['仓库', (c) => c.repo],
            ['平台', (c) => c.provider],
            ['分支', (c) => c.branch],
            ['提交人', (c) => c.author],
            ['时间', (c) => c.date],
            ['提交说明', (c) => c.message],
            ['SHA', (c) => c.shortSha],
          ]);

          return {
            mode,
            workspace,
            project: pr.project,
            syncAvailable: true,
            hasRepos: Boolean(activity.hasRepos),
            repoCount: repos.length,
            repos,
            cursors: Array.isArray(activity.cursors) ? activity.cursors : [],
            snapshots: Array.isArray(activity.snapshots) ? activity.snapshots : [],
            ...(syncResult ? { syncResult } : {}),
            ...(activity.message ? { message: activity.message } : {}),
            ...tbl,
          };
        }

        if (mode === 'task') {
          let resolvedWsId;
          let resolvedProjId;
          if (workspaceInput || projectInput) {
            const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
            if (ws.unresolved) return ws.unresolved;
            resolvedWsId = ws.workspace.id;
            if (projectInput) {
              const pr = await resolveProject(cfg, resolvedWsId, projectInput, { required: true, signal: exec.signal });
              if (pr.unresolved) return pr.unresolved;
              resolvedProjId = pr.project.id;
            }
          }
          const task = await resolveTask(cfg, { taskId, ticketId, workspaceId: resolvedWsId, projectId: resolvedProjId }, exec.signal);
          const [project, relationsRaw, commentsRaw, activityRaw] = await Promise.all([
            apiClient.getProject(cfg, task.projectId, callOpts(exec.signal)).catch(() => null),
            apiClient.getTaskRelations(cfg, task.id, callOpts(exec.signal)).catch(() => []),
            apiClient.listComments(cfg, task.id, callOpts(exec.signal)).catch(() => []),
            apiClient.listActivity(cfg, task.id, callOpts(exec.signal)).catch(() => []),
          ]);
          const slug = text(project?.slug);
          const ticket = ticketCodeOf(slug, task.number, task.id);
          const checklist = (Array.isArray(relationsRaw) ? relationsRaw : [])
            .filter((r) => r?.relationType === 'subtask' && r?.sourceTaskId === task.id && r?.targetTask)
            .map((r, index) => ({
              index: index + 1,
              taskId: text(r.targetTask.id),
              ticketId: ticketCodeOf(slug, r.targetTask.number, text(r.targetTask.id)),
              title: text(r.targetTask.title),
              status: text(r.targetTask.status),
              isCompleted: Boolean(r.targetTask.isCompleted),
            }));
          const completedCount = checklist.filter((c) => c.isCompleted).length;

          const mapping = pickRepoMapping(ghCfg.repoMappings, project);
          const targetRepo = repoInput ? normalizeRepoName(repoInput) : mapping?.repo || '';
          const baseBranch = baseBranchInput || mapping?.baseBranch || 'main';

          let githubDiff = null;
          let repoDiffs = null;
          let githubNote = '';

          // 优先通过服务端 /progress-sync 读取 GitLab / Gitee / GitHub 代码 Diff（免本机配 Token）。
          let handledBySyncService = false;
          if (!mapping && slug && typeof apiClient.getProjectRepoActivity === 'function' && typeof apiClient.getProjectBranchDiff === 'function') {
            try {
              let chosenBranch = branchInput || '';
              if (!chosenBranch) {
                const act = await apiClient.getProjectRepoActivity(cfg, slug, { commitLimit: 10 }, callOpts(exec.signal));
                if (act.available && act.hasRepos && Array.isArray(act.repos) && act.repos.length) {
                  handledBySyncService = true;
                  const ticketLower = ticket.toLowerCase();
                  const matchedBranches = [];
                  for (const r of act.repos) {
                    for (const b of Array.isArray(r.activeBranches) ? r.activeBranches : []) {
                      if (String(b?.name || '').toLowerCase().includes(ticketLower)) {
                        matchedBranches.push(b.name);
                      }
                    }
                  }
                  if (matchedBranches.length === 1) {
                    chosenBranch = matchedBranches[0];
                  } else if (matchedBranches.length > 1) {
                    githubNote = `项目绑定的代码仓里有多个包含「${ticket}」的分支（${matchedBranches.join('、')}），请指定 branch 参数后再核验代码 Diff。`;
                  } else {
                    const diffRes = await apiClient.getProjectBranchDiff(cfg, slug, { repo: repoInput || '' }, callOpts(exec.signal));
                    if (diffRes.available && Array.isArray(diffRes.diffs) && diffRes.diffs.length) {
                      repoDiffs = diffRes.diffs;
                      githubNote = `未找到名称包含「${ticket}」的独立开发分支，已通过同步服务拉取项目环境分支的近期提交 Diff 供核验。`;
                    }
                  }
                }
              }
              if (chosenBranch) {
                const diffRes = await apiClient.getProjectBranchDiff(
                  cfg,
                  slug,
                  { branch: chosenBranch, repo: repoInput || '' },
                  callOpts(exec.signal),
                );
                if (diffRes.available && Array.isArray(diffRes.diffs) && diffRes.diffs.length) {
                  handledBySyncService = true;
                  repoDiffs = diffRes.diffs;
                }
              }
            } catch (error) {
              if (isFatalRequestError(error)) throw error;
            }
          }

          if (!handledBySyncService) {
            if (repoInput && !targetRepo) throw invalid('repo 格式应为 owner/repo。');
            if (targetRepo) {
              let chosenBranch = branchInput || '';
              if (!chosenBranch) {
                try {
                  const branches = await githubClient.listBranches(ghCfg, targetRepo, callOpts(exec.signal));
                  const ticketLower = ticket.toLowerCase();
                  const matched = branches.filter((b) => b.name.toLowerCase().includes(ticketLower));
                  if (matched.length === 1) {
                    chosenBranch = matched[0].name;
                  } else if (matched.length > 1) {
                    githubNote = `仓库 ${targetRepo} 里有多个包含「${ticket}」的分支（${matched.map((b) => b.name).join('、')}），请指定 branch 参数后再核验代码 Diff。`;
                  } else {
                    githubNote = `仓库 ${targetRepo} 里暂未找到名称包含「${ticket}」的开发分支（如 feat/${ticket}），研发 push 分支或手动传 branch 参数后即可读取代码 Diff。`;
                  }
                } catch (error) {
                  githubNote = `读取仓库 ${targetRepo} 分支列表失败：${safeErrorMessage(error)}`;
                }
              }
              if (chosenBranch) {
                try {
                  githubDiff = await githubClient.compareBranches(ghCfg, targetRepo, baseBranch, chosenBranch, callOpts(exec.signal));
                } catch (error) {
                  githubNote = `读取 ${targetRepo}（${baseBranch}...${chosenBranch}）代码 Diff 失败：${safeErrorMessage(error)}`;
                }
              }
            } else {
              githubNote = '该项目尚未在项目描述里填写代码仓库链接，也未在「设置 → 研发看板配置」里映射 GitHub 仓库。';
            }
          }

          return {
            mode,
            task: {
              id: text(task.id),
              ticketId: ticket,
              projectName: text(project?.name),
              title: text(task.title),
              description: text(task.description),
              status: text(task.status),
              assigneeName: text(task.assigneeName || '未指派'),
              dueDate: dateText(task.dueDate),
            },
            checklistSummary: {
              total: checklist.length,
              completed: completedCount,
              percent: checklist.length ? Math.round((completedCount / checklist.length) * 100) : null,
            },
            checklist,
            recentComments: (Array.isArray(commentsRaw) ? commentsRaw : []).slice(-5).map((c) => ({
              author: text(c?.user?.name || c?.authorName),
              content: text(c?.content),
              createdAt: dateText(c?.createdAt, true),
            })),
            recentActivities: (Array.isArray(activityRaw) ? activityRaw : []).slice(-8).map((a) => ({
              type: text(a?.type),
              content: text(a?.content),
              createdAt: dateText(a?.createdAt, true),
            })),
            ...(githubDiff ? { githubDiff } : {}),
            ...(repoDiffs ? { repoDiffs } : {}),
            ...(githubNote ? { githubNote } : {}),
          };
        }

        // mode === 'team'
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;
        const pr = await resolveProject(cfg, workspace.id, projectInput, { required: false, signal: exec.signal });
        if (pr.unresolved) return pr.unresolved;
        const targetProjects = pr.project ? [pr.project] : pr.projects;

        const membersRaw = await apiClient.listWorkspaceMembers(cfg, workspace.id, pr.project?.id, callOpts(exec.signal)).catch(() => []);
        const memberMap = new Map();
        for (const m of Array.isArray(membersRaw) ? membersRaw : []) {
          if (m?.id) memberMap.set(text(m.id), { id: text(m.id), name: text(m.name), role: text(m.role) });
        }

        const perDev = new Map();
        const ensureDev = (key, displayName) => {
          if (!perDev.has(key)) {
            perDev.set(key, {
              assigneeId: key === '__unassigned__' ? '' : key,
              assigneeName: displayName,
              inProgressTasks: [],
              reviewTasks: [],
              todoTasks: [],
              nearCompletionTasks: [],
              completedRecentCount: 0,
            });
          }
          return perDev.get(key);
        };

        const weekAgoMs = now() - 7 * 24 * 60 * 60 * 1000;
        let scanTruncated = false;
        const scannedEntries = [];

        for (const proj of targetProjects) {
          const scanned = await scanProjectTasks(cfg, proj.id, {}, exec.signal);
          if (scanned.scanTruncated) scanTruncated = true;
          for (const t of scanned.tasks) {
            // 子任务进度已体现在父任务的 subtaskCounts 上，不重复计入顶层负载或待办队列。
            if (t.isSubtask) continue;
            scannedEntries.push({ proj, t });
          }
        }

        const completionTimes = await resolveCompletionTimeMap(
          cfg,
          scannedEntries.map((e) => e.t),
          exec.signal,
        );

        for (const { proj, t } of scannedEntries) {
          const uid = text(t.userId);
          const key = uid || '__unassigned__';
          const displayName = text(t.assigneeName || memberMap.get(uid)?.name || '未指派');
          const bucket = ensureDev(key, displayName);
          const ticket = ticketCodeOf(proj.slug, t.number, text(t.id));
          const subTotal = toNumber(t.subtaskCounts?.total) ?? 0;
          const subDone = toNumber(t.subtaskCounts?.completed) ?? 0;
          const subPct = subTotal > 0 ? Math.round((subDone / subTotal) * 100) : null;
          const colName = text(t._columnName || t.status);
          const summary = {
            id: text(t.id),
            ticketId: ticket,
            projectName: proj.name,
            title: text(t.title),
            status: colName,
            subtaskProgress: formatSubtaskProgress(t.subtaskCounts),
            subtaskPercent: subPct,
            dueDate: dateText(t.dueDate),
          };

          if (t._isFinal) {
            const ts = Date.parse(completionTimes.getCompletedAt(t) || '');
            if (Number.isFinite(ts) && ts >= weekAgoMs) bucket.completedRecentCount += 1;
            continue;
          }
          if (isStatusKind(t.status, colName, REVIEW_STATUS_HINTS)) {
            bucket.reviewTasks.push(summary);
            bucket.nearCompletionTasks.push(summary);
          } else if (isStatusKind(t.status, colName, IN_PROGRESS_STATUS_HINTS)) {
            bucket.inProgressTasks.push(summary);
            if (subPct !== null && subPct >= 80) bucket.nearCompletionTasks.push(summary);
          } else {
            bucket.todoTasks.push(summary);
          }
        }

        const developers = [...perDev.values()].sort((a, b) => {
          if (a.assigneeId === '' && b.assigneeId !== '') return 1;
          if (b.assigneeId === '' && a.assigneeId !== '') return -1;
          return a.assigneeName.localeCompare(b.assigneeName, 'zh-CN');
        });

        const pmAlerts = [];
        for (const dev of developers) {
          if (!dev.assigneeId) continue;
          const activeCount = dev.inProgressTasks.length + dev.reviewTasks.length;
          if (dev.todoTasks.length === 0 && (dev.nearCompletionTasks.length > 0 || activeCount === 0)) {
            const reason =
              activeCount === 0
                ? `${dev.assigneeName} 当前没有进行中任务，也没有待开发任务，请产品经理尽快分配新需求。`
                : `${dev.assigneeName} 的任务（${dev.nearCompletionTasks.map((t) => `${t.ticketId} ${t.title}`).join('、')}）已临近完成，且名下待开发任务为 0，建议提醒产品经理准备下一版功能设计。`;
            pmAlerts.push({
              assigneeId: dev.assigneeId,
              assigneeName: dev.assigneeName,
              nearCompletionTasks: dev.nearCompletionTasks.map((t) => `${t.ticketId} ${t.title}`),
              queuedTodoCount: 0,
              reason,
            });
          }
        }

        const tbl = table(developers, [
          ['负责人', (d) => d.assigneeName],
          ['进行中', (d) => d.inProgressTasks.length],
          ['待验收/审核中', (d) => d.reviewTasks.length],
          ['待开发', (d) => d.todoTasks.length],
          ['近7天完成', (d) => d.completedRecentCount],
          ['当前重点任务', (d) => [...d.reviewTasks, ...d.inProgressTasks].slice(0, 3).map((t) => `${t.ticketId} ${t.title}(${t.subtaskProgress})`).join('；') || '-'],
          ['排期预警', (d) => (pmAlerts.some((a) => a.assigneeId === d.assigneeId) ? '建议催PM排期' : '正常')],
        ]);

        let repoActivity = null;
        if (pr.project && typeof apiClient.getProjectRepoActivity === 'function') {
          try {
            const act = await apiClient.getProjectRepoActivity(
              cfg,
              pr.project.slug,
              { commitLimit: 15 },
              callOpts(exec.signal),
            );
            if (act.available && act.hasRepos) {
              repoActivity = {
                repos: act.repos,
                cursors: act.cursors || [],
                snapshots: act.snapshots || [],
              };
            }
          } catch (error) {
            if (isFatalRequestError(error)) throw error;
          }
        }

        return {
          mode,
          workspace,
          ...(pr.project ? { project: pr.project } : {}),
          developerCount: developers.length,
          pmAlertCount: pmAlerts.length,
          pmAlerts,
          developers,
          ...(repoActivity ? { repoActivity } : {}),
          ...(scanTruncated ? { scanTruncated: true } : {}),
          ...tbl,
        };
      });
    },
  });

  // 工具 8：kaneo_stats（周期交付统计，适配 @local/datahub-echarts）
  registerTool({
    name: 'kaneo_stats',
    description:
      '按时间周期统计每个研发（或每个项目/状态）完成的需求数、修复的 Bug 数、总完成数、进行中和逾期任务数，输出标准中文 columns 与 rows，可直接交给 query_result_chart 生成柱状图或对比图表。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        workspaceId: { type: 'string', description: '可选：工作区 ID/slug/名称' },
        project: { type: 'string', description: '可选：限定单个项目；不填则统计整个工作区' },
        from: { type: 'string', description: '可选：开始日期 YYYY-MM-DD，默认近 30 天' },
        to: { type: 'string', description: '可选：结束日期 YYYY-MM-DD，默认今天' },
        groupBy: { type: 'string', enum: ['assignee', 'project', 'status'], description: '分组维度：assignee 按负责人（默认）、project 按项目、status 按状态' },
      },
    },
    async execute(args, exec) {
      rejectUnknown(args, ['workspaceId', 'project', 'from', 'to', 'groupBy'], 'kaneo_stats');
      const workspaceInput = optText(args, 'workspaceId');
      const projectInput = optText(args, 'project');
      const todayDay = new Date(now()).toISOString().slice(0, 10);
      const defaultFrom = new Date(now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const from = optDate(args, 'from') ?? defaultFrom;
      const to = optDate(args, 'to') ?? todayDay;
      if (from > to) throw invalid('from（开始日期）不能晚于 to（结束日期）。');
      const groupBy = optEnum(args, 'groupBy', ['assignee', 'project', 'status']) ?? 'assignee';

      return viaKaneo(async (cfg) => {
        const ws = await resolveWorkspace(cfg, workspaceInput, exec.signal);
        if (ws.unresolved) return ws.unresolved;
        const workspace = ws.workspace;
        const pr = await resolveProject(cfg, workspace.id, projectInput, { required: false, signal: exec.signal });
        if (pr.unresolved) return pr.unresolved;
        const targetProjects = pr.project ? [pr.project] : pr.projects;

        const membersRaw = await apiClient.listWorkspaceMembers(cfg, workspace.id, pr.project?.id, callOpts(exec.signal)).catch(() => []);
        const memberMap = new Map();
        for (const m of Array.isArray(membersRaw) ? membersRaw : []) {
          if (m?.id) memberMap.set(text(m.id), text(m.name));
        }

        const buckets = new Map();
        const ensure = (key) => {
          if (!buckets.has(key)) {
            buckets.set(key, {
              label: key,
              doneRequirements: 0,
              doneBugs: 0,
              doneOthers: 0,
              doneTotal: 0,
              inProgress: 0,
              todo: 0,
              overdue: 0,
              total: 0,
            });
          }
          return buckets.get(key);
        };

        let scanTruncated = false;
        let matchedTasks = 0;
        const scannedEntries = [];
        for (const proj of targetProjects) {
          const scanned = await scanProjectTasks(cfg, proj.id, {}, exec.signal);
          if (scanned.scanTruncated) scanTruncated = true;
          for (const t of scanned.tasks) {
            // 仅统计顶层需求/Bug，避免子任务重复计数。
            if (t.isSubtask) continue;
            scannedEntries.push({ proj, t });
          }
        }

        const completionTimes = await resolveCompletionTimeMap(
          cfg,
          scannedEntries.map((e) => e.t),
          exec.signal,
        );

        for (const { proj, t } of scannedEntries) {
          const colName = text(t._columnName || t.status);
          const assigneeName = text(t.assigneeName || memberMap.get(text(t.userId)) || '未指派');
          const groupKey = groupBy === 'project' ? proj.name : groupBy === 'status' ? colName : assigneeName;

          if (t._isFinal) {
            const doneDay = dateText(completionTimes.getCompletedAt(t));
            if (doneDay && (doneDay < from || doneDay > to)) continue;
            matchedTasks += 1;
            const b = ensure(groupKey);
            b.total += 1;
            b.doneTotal += 1;
            const kind = classifyTaskType(t.labels);
            if (kind === 'requirement') b.doneRequirements += 1;
            else if (kind === 'bug') b.doneBugs += 1;
            else b.doneOthers += 1;
          } else {
            // 进行中 / 待开始 / 逾期反映当前活跃积压，不按创建时间裁剪（避免早期建单但仍在开发/已逾期的任务被漏掉）。
            matchedTasks += 1;
            const b = ensure(groupKey);
            b.total += 1;
            if (isStatusKind(t.status, colName, IN_PROGRESS_STATUS_HINTS) || isStatusKind(t.status, colName, REVIEW_STATUS_HINTS)) {
              b.inProgress += 1;
            } else {
              b.todo += 1;
            }
            const dueDay = dateText(t.dueDate);
            if (dueDay && dueDay < todayDay) b.overdue += 1;
          }
        }

        const rowsData = [...buckets.values()].sort((a, b) => b.doneTotal - a.doneTotal || b.total - a.total);
        const dimLabel = groupBy === 'project' ? '项目' : groupBy === 'status' ? '状态' : '负责人';
        const tbl = table(rowsData, [
          [dimLabel, (r) => r.label],
          ['完成需求数', (r) => r.doneRequirements],
          ['修复Bug数', (r) => r.doneBugs],
          ['其他完成数', (r) => r.doneOthers],
          ['完成总数', (r) => r.doneTotal],
          ['进行中', (r) => r.inProgress],
          ['待开始', (r) => r.todo],
          ['逾期数', (r) => r.overdue],
        ]);
        const totals = rowsData.reduce(
          (acc, r) => ({
            doneRequirements: acc.doneRequirements + r.doneRequirements,
            doneBugs: acc.doneBugs + r.doneBugs,
            doneTotal: acc.doneTotal + r.doneTotal,
            inProgress: acc.inProgress + r.inProgress,
            overdue: acc.overdue + r.overdue,
          }),
          { doneRequirements: 0, doneBugs: 0, doneTotal: 0, inProgress: 0, overdue: 0 },
        );
        const completionRate = matchedTasks > 0 ? round((totals.doneTotal / matchedTasks) * 100, 1) : 0;

        return {
          workspace,
          ...(pr.project ? { project: pr.project } : {}),
          period: { from, to },
          groupBy,
          matchedTasks,
          completionRate,
          completionTimeSource: completionTimes.usedFallback ? 'partial_created_at_fallback' : 'activity_or_updated',
          totals,
          ...(scanTruncated ? { scanTruncated: true } : {}),
          ...tbl,
        };
      });
    },
  });

  // ---------- 3. 宿主 RPC ----------
  const remote = registerKaneoRemote(ctx, {
    ...(hostTypert || {}),
    ...(deps.typert || {}),
    accounts,
    confirmAction,
    cancelAction,
  });

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // 忽略清理异常。
        }
      }
    }, '@local/kaneo: cleanup');
  }

  return {
    accounts,
    remoteHandlers: remote.handlers,
    pendingActions,
    confirmAction,
    cancelAction,
    dispose() {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // 忽略。
        }
      }
    },
  };
}

export function apply(ctx) {
  return setupKaneo(ctx);
}

export { AUTH_REQUIRED_KIND };

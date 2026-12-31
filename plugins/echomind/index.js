import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, defaultApiClient, safeErrorMessage } from './api-client.js';
import { createWorkspacePaths } from './workspace-paths.js';
import { loadConfig } from './config-store.js';
import { createAccountManager, expectedOwner, ownerFor, matchesOwner, ownsMeeting } from './accounts.js';
import { createBinaryManager } from './binary-manager.js';
import { createCaptureManager } from './capture-manager.js';
import { createTranscriberManager } from './transcriber-manager.js';
import { createAudioImporter } from './audio-importer.js';
import { directoryCacheKey, buildFeishuTaskPayload, createMeetingStore, describeMarks, manualEditsRevision, normalizeMarks, todosRevision, transcriptRevision } from './meeting-store.js';
import { createVoiceprintManager } from './voiceprints.js';
import { createKnowledgeSync } from './knowledge-sync.js';
import { createPipelineRunner, isTrackedPush, pushedTitleScore, statusForTodos } from './pipeline-runner.js';
import { createPlaybackServer } from './playback-server.js';
import { registerEchoMindRemote } from './remote-service.js';
import { toToolOutput } from './tool-output.js';
import { ECHOMIND_PROMPT, PROMPT_SECTION_NAME, PROMPT_SECTION_ORDER } from './prompts.js';
import {
  MINUTES_CARD_KIND,
  MINUTES_PRESENTED_RECORD_TYPE,
  RECORDING_CARD_KIND,
  RECORDING_EVENT_RECORD_TYPE,
  TODO_DRAFT_KIND,
  TODO_DRAFT_RECORD_TYPE,
  TODO_PUSHED_RECORD_TYPE,
  TODO_CANCELLED_RECORD_TYPE,
} from './event-projection.js';

// 动态按需加载可选 DSH 宿主包，保证独立 Node 单测在零三方依赖下可直接执行。
let hostAppendPluginRecord = null;
let hostTypert = null;
let hostDshHomePath = null;

try {
  const sessionMod = await import('@deepseek-ai/dsh-session');
  hostAppendPluginRecord = sessionMod.appendPluginRecord || null;
} catch {
  // Running outside DSH host.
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
  // Running outside DSH host.
}

try {
  const pathsMod = await import('@deepseek-ai/dsh-home-paths');
  hostDshHomePath = pathsMod.dshHomePath || null;
} catch {
  // Running outside DSH host.
}

export const name = '@local/echomind';
export const description =
  'EchoMind 智能会议纪要助手（双轨实时录音、本机离线转写、声纹识别、纪要与待办核对推飞书、音频回放与知识库同步）';
export const inject = ['tools'];

export const SKILL_PROVIDER_NAME = '@local/echomind';
export const BUNDLED_SKILL_NAMES = Object.freeze([
  'echomind-live-meeting',
  'echomind-review-and-push',
  'echomind-search-and-trace',
  'echomind-import-audio',
  'echomind-cross-system-followup',
]);
export const SKILLS_DIR = fileURLToPath(new URL('./skills/', import.meta.url));
const BUNDLED_SKILL_RANK = 600;
const MAX_STAGED_TODO_DRAFTS = 100;

const SOURCE_LABELS = Object.freeze({
  tencent: '腾讯会议',
  feishu: '飞书会议',
  zoom: 'Zoom',
  offline: '线下会议',
  other: '其他',
});

const STATUS_LABELS = Object.freeze({
  recording: '录音中',
  waiting_binary: '等待安装组件',
  waiting_models: '等待下载模型',
  waiting_auth: '等待连接账户',
  transcribing: '转写中',
  review: '待确认待办',
  ready: '已生成',
  pushed: '已推送飞书',
  failed: '处理失败',
});

const textRender = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }];

/** 给模型看的重点标记最多几条、每条带多少字的原话。 */
const MAX_MARKS_FOR_MODEL = 50;
const MARK_TEXT_CHARS = 160;

function formatClock(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 纪要人工修订过、又没得到用户同意覆盖时，重新生成前要先拦下来。 */
function editedMinutesGuard(meeting, overwriteEdits, revision) {
  if (!meeting?.minutes?.editedAt && !meeting?.todosEditedAt) return null;
  const current = manualEditsRevision(meeting);
  // 同意绑定在用户当时看到的那一版修订上：之后纪要又被改过，旧的同意不能拿来覆盖新内容。
  if (overwriteEdits === true && revision === current) return null;
  return {
    needsConfirmation: true,
    meetingId: meeting.id,
    editedAt: meeting.todosEditedAt || meeting.minutes?.editedAt,
    minutesRevision: current,
    message: overwriteEdits === true
      ? '这场会议的纪要或待办在征得同意之后又被修订过（或没有带上 minutesRevision），请把最新的修订情况告诉用户、重新取得同意，再带 overwriteEdits: true 和这次返回的 minutesRevision 重新调用。'
      : '这场会议的纪要或待办被人工修订过，重新生成会覆盖这些修订。请先向用户说明并取得同意，用户同意后再带 overwriteEdits: true 和这次返回的 minutesRevision 重新调用。',
  };
}

/** 待推送的待办和已推送任务标题相似到这个程度，就提示“疑似重复”并默认不勾选。 */
const LOOKALIKE_THRESHOLD = 0.45;

function sharesEvidence(a, b) {
  const ids = Array.isArray(a?.evidence) ? a.evidence : [];
  return ids.length > 0 && (Array.isArray(b?.evidence) ? b.evidence : []).some((id) => ids.includes(id));
}

/** 找出和这条待办最像的已推送飞书任务；没有足够像的返回 null。 */
export function findPushedLookalike(todo, pushedTodos, threshold = LOOKALIKE_THRESHOLD) {
  let best = null;
  let bestScore = 0;
  for (const p of Array.isArray(pushedTodos) ? pushedTodos : []) {
    if (!p || !p.feishuTaskId) continue;
    let score = pushedTitleScore(p, todo);
    // 0.2.1 之前推送的任务不知道原标题（可能在卡上改过），负责人编号也可能过期：引了同一句原话就提示，标题不像、
    // 负责人对不上也提示（只是默认不勾，用户可以勾上）。0.2.1 起推送的记了原标题，按标题判断就够了，
    // 同一句话里布置的另一件事不会被误标。
    if (score < threshold && !isTrackedPush(p) && sharesEvidence(p, todo)) score = threshold;
    if (score >= threshold && score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  if (!best) return null;
  return { title: String(best.title || ''), url: String(best.feishuTaskUrl || '') };
}

// 详情和确认卡共用相似度算法，提示与待办分开返回，避免作为编辑字段写回。
function todoLookalikes(todos) {
  if (!Array.isArray(todos)) return {};
  const sent = todos.filter((t) => t.feishuTaskId);
  return Object.fromEntries(todos.filter((t) => !t.feishuTaskId)
    .map((t) => [t.id, findPushedLookalike(t, sent)]).filter(([, hit]) => hit));
}

export function parseSkillFile(raw, path) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
  if (!block) throw new Error(`${path} 缺少 frontmatter`);
  const meta = {};
  for (const line of block[1].split(/\r?\n/u)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line);
    if (pair) meta[pair[1]] = pair[2].trim().replace(/^(['"])(.*)\1$/u, '$2');
  }
  if (!meta.name) throw new Error(`${path} 缺少 name`);
  if (!meta.description) throw new Error(`${path} 缺少 description`);
  return { name: meta.name, description: meta.description, content: raw.slice(block[0].length).trim() };
}

export function createSkillProvider({
  providerName = SKILL_PROVIDER_NAME,
  skillsDir = SKILLS_DIR,
  skillNames = BUNDLED_SKILL_NAMES,
  control,
  logger,
} = {}) {
  const warned = new Map();
  const warnOnce = (skillName, error) => {
    const text = String(error?.message ?? error);
    if (warned.get(skillName) === text) return;
    warned.set(skillName, text);
    try {
      logger?.warn?.(`${providerName}: skill "${skillName}" 不可用：${text}`);
    } catch {
      // Ignore logger errors.
    }
  };

  async function readSkill(skillName, signal) {
    const directory = join(skillsDir, skillName);
    const path = join(directory, 'SKILL.md');
    let raw;
    try {
      raw = await readFile(path, { encoding: 'utf8', signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      warnOnce(skillName, error);
      return { ok: false, error, persistent: error?.code === 'ENOENT' || error?.code === 'ENOTDIR' };
    }
    try {
      const parsed = parseSkillFile(raw, path);
      if (parsed.name !== skillName) {
        throw new Error(`${path} 的 name 是 "${parsed.name}"，应与目录名 "${skillName}" 一致`);
      }
      warned.delete(skillName);
      return { ok: true, ...parsed, directory, path };
    } catch (error) {
      warnOnce(skillName, error);
      return { ok: false, error, persistent: true };
    }
  }

  return {
    name: providerName,
    async list(options = {}) {
      const reads = await Promise.all(skillNames.map((skillName) => readSkill(skillName, options.signal)));
      const candidates = reads
        .filter((r) => r.ok)
        .map((r) => ({
          name: r.name,
          description: r.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: providerName,
          source: 'bundled',
          rank: BUNDLED_SKILL_RANK,
          path: r.path,
          resourceBase: { kind: 'directory', path: r.directory.split(sep).join('/') },
          locator: r.path,
        }));
      return { candidates, complete: reads.every((r) => r.ok || r.persistent) };
    },
    async get(candidate, options = {}) {
      const read = await readSkill(candidate.name, options.signal);
      if (!read.ok) {
        if (!read.persistent) throw read.error;
        control?.invalidate?.();
        return undefined;
      }
      const { rank: _rank, locator: _locator, ...summary } = candidate;
      return { ...summary, content: read.content };
    },
  };
}

function getHostService(ctx, svcName) {
  return ctx?.get?.(svcName);
}

function resolveSessionContext(ctx, sessionId, callId) {
  const sessions = getHostService(ctx, 'sessions');
  if (!sessions || !sessionId) return { session: null, turn: null, callSeq: null, workspaceDir: '' };
  const session = sessions.get?.(sessionId) || null;
  const workspaceDir = [session?.header?.cwd, session?.cwd, session?.workspace]
    .find((value) => typeof value === 'string' && value.trim())?.trim() || '';
  if (!session || typeof session.snapshotEvents !== 'function') {
    return { session, turn: null, callSeq: null, workspaceDir };
  }
  const events = session.snapshotEvents();
  const callEvent = callId ? events.findLast?.((ev) => ev.type === 'tool/call' && ev.data?.callId === callId) : null;
  const turn =
    callEvent?.data?.turn ??
    events.findLast?.((ev) => ev.type === 'turn/start')?.data?.turn ??
    null;
  return { session, turn, callSeq: callEvent?.seq ?? null, workspaceDir };
}

function emitPluginRecord(appendFn, session, type, data) {
  if (!appendFn || !session) return;
  try {
    appendFn(session, type, data);
  } catch {
    // Non-fatal: tool JSON fallback still renders client cards.
  }
}

function formatDurationMinutes(durationMs) {
  const ms = Number(durationMs) || 0;
  if (ms <= 0) return '0 分钟';
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

function formatMeetingListRows(meetings = []) {
  const columns = ['会议ID', '会议标题', '形式', '开始时间', '时长', '状态', '待办数', '已入知识库'];
  const rows = meetings.map((m) => ({
    会议ID: m.id,
    会议标题: m.title || '未命名会议',
    形式: SOURCE_LABELS[m.source] || m.source || '其他',
    开始时间: m.startedAt || '',
    时长: formatDurationMinutes(m.durationMs),
    状态: STATUS_LABELS[m.status] || m.status || '',
    待办数: Array.isArray(m.todos) ? m.todos.length : 0,
    已入知识库: m.knowledge?.off ? '已关闭' : (m.knowledge?.sentHash ? '已同步' : '待同步'),
  }));
  return { columns, rows };
}

export function setupEchoMind(ctx, deps = {}) {
  const apiClient = deps.apiClient || defaultApiClient;
  const appendPluginRecord = deps.appendPluginRecord ?? hostAppendPluginRecord;
  const dshHomePath = deps.dshHomePath ?? hostDshHomePath;
  const now = deps.now || (() => Date.now());
  const disposers = [];
  const stagedTodoDrafts = new Map();

  let currentConfigCache = { recordingsDir: '', binaryMirrorUrl: '', modelMirrorUrl: '' };

  const paths = createWorkspacePaths({
    dataRoot: deps.dataRoot,
    dshHomePath,
    getConfiguredRecordingsDir: () => currentConfigCache.recordingsDir,
  });

  const configPath = deps.configPath || paths.configPath;
  const credentialsPath = deps.credentialsPath || paths.credentialsPath;

  currentConfigCache = loadConfig({ configPath });
  const accounts = createAccountManager(ctx, {
    apiClient,
    configPath,
    credentialsPath,
    credentialStore: deps.credentialStore,
    callbackHost: deps.callbackHost,
    callbackPort: deps.callbackPort,
    hostname: deps.hostname,
    now,
    onAccountChange: (event) => {
      currentConfigCache = loadConfig({ configPath });
      if (event === 'switched') pipelineRunner.resumeWaitingJobs?.('auth');
    },
  });
  disposers.push(() => accounts.dispose());

  function cachedPeople(meeting) {
    const owner = accounts.currentOwner();
    if (!owner || (meeting && !matchesOwner(meeting, owner))) return [];
    return meetingStore.loadDirectoryCache({ allowStale: true, accountKey: directoryCacheKey(owner) })?.people || [];
  }

  function ownerAtConfirmation(meeting, active) {
    const owner = meeting.owner;
    if (!ownsMeeting(meeting, active.account, active.cfg.serverUrl)
      || (owner?.openId && owner.openId !== active.account.openId)
      || (owner?.joinCode && owner.joinCode.toUpperCase() !== active.account.joinCode)) {
      throw new ApiError('该会议属于其他账户，请切换回原账户后重新核对。', { code: 'ACCOUNT_MISMATCH' });
    }
    return meeting.owner || ownerFor(active.account, active.cfg.serverUrl);
  }

  const binaryManager =
    deps.binaryManager ||
    createBinaryManager({
      paths,
      getServerUrl: () => currentConfigCache.serverUrl,
      caPem: deps.caPem,
      getMirrorUrl: () => currentConfigCache.binaryMirrorUrl,
      manifestPath: deps.manifestPath,
      platform: deps.platform,
      arch: deps.arch,
      envBinDir: deps.envBinDir,
      extraSearchDirs: deps.extraSearchDirs,
      downloader: deps.downloader,
    });

  // 飞书已建单但本机未能保存时，两个推送入口共享回执。只有本机目录删除成功才清掉回执。
  const unsavedTasks = new Map();
  const meetingStore = deps.meetingStore || createMeetingStore({
    paths, now, onDeleted: (realDir) => unsavedTasks.delete(realDir),
  });

  const transcriberManager =
    deps.transcriberManager ||
    createTranscriberManager({
      binaryManager,
      paths,
      getServerUrl: () => currentConfigCache.serverUrl,
      caPem: deps.caPem,
      platform: deps.platform,
      getModelMirrorUrl: () => currentConfigCache.modelMirrorUrl,
      spawnImpl: deps.spawnImpl,
    });
  disposers.push(() => transcriberManager.dispose());

  const voiceprintManager =
    deps.voiceprintManager ||
    createVoiceprintManager({
      accounts,
      meetingStore: {
        getMeeting(id, options) {
          const meeting = meetingStore.getMeeting(id, options);
          const active = accounts.currentOwner();
          if (meeting && (!active || !matchesOwner(meeting, active))) {
            throw new ApiError('请切换回会议所属账户再操作声纹。', { code: 'ACCOUNT_MISMATCH', retryable: true });
          }
          return meeting;
        },
      },
      transcriberManager,
      paths,
      apiClient,
      enableBackgroundTimer: false,
    });
  // 原生 voices 只识别目录内的正式文件名，暂存稿使用隔离的音频目录。
  const stagedVoiceprintManager = deps.voiceprintManager || createVoiceprintManager({
    accounts, paths, apiClient, enableBackgroundTimer: false,
    transcriberManager: {
      extractVoices: (dir, options) => transcriberManager.extractVoices(dir, { ...options, staging: true }),
    },
  });
  // 后台声纹续传跨越多次异步调用，整轮绑定启动时的账户，防止提取后切换账户。
  if (!deps.voiceprintManager && deps.enableBackgroundTimers !== false) {
    const timer = setInterval(() => {
      const owner = accounts.currentOwner();
      if (owner) void accounts.withOwner(owner, () => voiceprintManager.flushPending()).catch(() => {});
    }, 300_000);
    timer.unref?.();
    disposers.push(() => clearInterval(timer));
  }
  disposers.push(() => voiceprintManager.dispose());

  const knowledgeSync =
    deps.knowledgeSync ||
    createKnowledgeSync({
      accounts,
      meetingStore,
      apiClient,
      enableBackgroundTimer: deps.enableBackgroundTimers !== false,
    });
  disposers.push(() => knowledgeSync.dispose());

  const pipelineRunner =
    deps.pipelineRunner ||
    createPipelineRunner({
      accounts,
      meetingStore,
      transcriberManager,
      voiceprintManager,
      stagedVoiceprintManager,
      knowledgeSync,
      paths,
      apiClient,
      createProvider: deps.createProvider,
      isRecordingMeeting: (id) => captureManager.getSnapshot()?.meetingId === id,
      now,
    });

  const audioImporter =
    deps.audioImporter ||
    createAudioImporter({
      paths,
      platform: deps.platform,
      spawnImpl: deps.spawnImpl,
      now,
    });

  const captureManager =
    deps.captureManager ||
    createCaptureManager({
      binaryManager,
      paths,
      platform: deps.platform,
      spawnImpl: deps.spawnImpl,
      now,
      getOwner: accounts.currentOwner,
      onRecordingStarted: (snap, owner) => {
        meetingStore.ensureMeetingSkeleton({
          meetingId: snap.meetingId,
          owner,
          outDir: snap.outDir,
          title: snap.title,
          source: snap.source,
          startedAt: snap.startedAt,
        });
      },
      onRecordingStopped: (info, owner) => {
        meetingStore.ensureMeetingSkeleton({
          meetingId: info.meetingId,
          owner,
          outDir: info.outDir,
          title: info.title,
          source: info.source,
          startedAt: info.startedAt,
          durationMs: info.durationMs,
        });
        meetingStore.patchMeeting(info.meetingId, {
          durationMs: info.durationMs || 0,
          status: 'transcribing',
          marks: normalizeMarks(info.marks),
        });
        // 录完自动排队跑转写 → 声纹 → 日历 → 纪要。
        void pipelineRunner.start(info.meetingId).catch(() => {});
      },
    });
  disposers.push(() => {
    void captureManager.dispose();
  });

  pipelineRunner.restorePendingJobs?.();
  disposers.push(accounts.onAuthCompleted(() => pipelineRunner.resumeWaitingJobs?.('auth')));

  const playbackServer = deps.playbackServer || createPlaybackServer({ paths });
  disposers.push(() => playbackServer.dispose());

  function storeTodoDraft(entry) {
    if (stagedTodoDrafts.size >= MAX_STAGED_TODO_DRAFTS) {
      const oldest = stagedTodoDrafts.keys().next().value;
      if (oldest !== undefined) stagedTodoDrafts.delete(oldest);
    }
    stagedTodoDrafts.set(entry.draftId, entry);
  }

  function clearMeetingTodoDrafts(meetingId) {
    for (const [id, draft] of stagedTodoDrafts) {
      if (draft.meetingId !== meetingId) continue;
      if (draft.status === 'pushed') stagedTodoDrafts.delete(id);
      else cancelTodoDraft({ draftId: id });
    }
  }

  function pushTarget(meetingId) {
    const resolveDir = () => {
      const dir = paths.resolveMeetingDir(meetingId, { mustExist: true });
      return dir && realpathSync(dir);
    };
    const original = resolveDir();
    const check = () => {
      if (!original || resolveDir() !== original) {
        throw new ApiError('录音目录已切换，请切回原目录后重新核对待办。', { code: 'MEETING_CHANGED' });
      }
    };
    return {
      check,
      receipt: (id) => unsavedTasks.get(original)?.get(id),
      remember(failed) {
        if (!unsavedTasks.has(original)) unsavedTasks.set(original, new Map());
        unsavedTasks.get(original).set(failed.id, failed);
      },
    };
  }

  /** 确认卡上用户能改的字段。 */
  const EDITABLE_DRAFT_FIELDS = Object.freeze(['title', 'detail', 'ownerPersonId', 'external', 'due']);

  /**
   * 仅通过前端 RPC 调用的「确认并推送飞书任务」：
   * 逐条顺序创建，遇首错立即停止并保留已成功条目的 feishuTaskId，防止重试产生重复任务。
   */
  async function confirmPushTodos({ draftId, editedTodos, signal }) {
    const draft = stagedTodoDrafts.get(draftId);
    if (!draft) {
      throw new ApiError('该待办推送草稿已失效或已处理，请重新发起核对。', { code: 'DRAFT_NOT_FOUND' });
    }
    if (draft.status === 'pushed') {
      return { draftId, status: 'pushed', pushed: draft.pushed || [], failed: null };
    }
    const meeting = meetingStore.getMeeting(draft.meetingId, { includeTranscript: true });
    if (!meeting) {
      throw new ApiError('找不到对应的会议记录。', { code: 'NOT_FOUND' });
    }

    const target = pushTarget(meeting.id);
    const active = await accounts.getActiveBackend();
    if (!active.ok) {
      throw new ApiError(active.authRequired.message, { code: 'UNAUTHORIZED' });
    }
    const owner = ownerAtConfirmation(meeting, active);
    if ((draft.accountId && draft.accountId !== active.account.id) || (draft.serverOrigin && draft.serverOrigin !== owner.serverOrigin)) {
      throw new ApiError('当前账户已切换，请重新核对待办后再推送。', { code: 'ACCOUNT_SWITCHED' });
    }

    // 卡片里的每一行都必须是这次暂存的条目（按 id 对上草稿）；前端只能改标题、说明、负责人、截止日期，
    // 出处、负责人依据等其余字段以暂存时的草稿为准。
    const draftById = new Map((Array.isArray(draft.todos) ? draft.todos : []).filter((t) => t && t.id).map((t) => [t.id, t]));
    const sourceList = Array.isArray(editedTodos) && editedTodos.length > 0 ? editedTodos : draft.todos;
    const selected = [];
    for (const item of sourceList) {
      if (!item || item.selected === false) continue;
      const base = typeof item.id === 'string' ? draftById.get(item.id) : null;
      if (!base) {
        throw new ApiError('确认卡里有不属于这次核对的待办，请重新核对后再推送。', { code: 'INVALID_REQUEST' });
      }
      const row = { ...base };
      for (const key of EDITABLE_DRAFT_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(item, key)) row[key] = item[key];
      }
      if (String(row.title || '').trim()) selected.push(row);
    }
    if (selected.length === 0) {
      throw new ApiError('请至少勾选一条有效待办再推送。', { code: 'INVALID_REQUEST' });
    }

    // 推送期间不许重新生成纪要（反过来也一样），两边才不会拿着旧快照互相覆盖待办。
    const releasePush = typeof pipelineRunner.beginPush === 'function' ? pipelineRunner.beginPush(meeting.id) : () => {};
    try {
      if (stagedTodoDrafts.get(draftId) !== draft) throw new ApiError('待办草稿已取消。', { code: 'DRAFT_NOT_FOUND' });
      if (draft.status === 'pushed') return { draftId, status: 'pushed', pushed: draft.pushed || [], failed: null };
      target.check();
      return await pushSelectedTodos({ draft, meeting, active, owner, selected, signal, target });
    } finally {
      releasePush();
    }
  }

  /** 仅由会议详情 RPC 调用。editableTodoMeeting 检查后，在任何异步操作前占住同一把推送锁。 */
  async function pushMeetingTodos({ meetingId, todoIds, baseRevision, expectedAccountId, signal }) {
    const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: true });
    if (!meeting) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
    if (typeof baseRevision !== 'string' || !baseRevision.trim()) {
      throw new ApiError('缺少待办版本号，请刷新会议详情后再确认推送。', { code: 'INVALID_REQUEST' });
    }
    if (baseRevision !== todosRevision(meeting.todos)) {
      throw new ApiError('待办在你操作期间更新过，请刷新会议详情后再确认推送。', { code: 'TODOS_CHANGED' });
    }
    const byId = new Map((meeting.todos || []).map((todo) => [todo.id, todo]));
    const ids = Array.isArray(todoIds) ? [...new Set(todoIds)] : [];
    const selected = ids.map((id) => {
      const todo = typeof id === 'string' && id.trim() && byId.get(id);
      if (!todo || typeof todo.title !== 'string' || !todo.title.trim()) {
        throw new ApiError('所选待办不存在或标题为空，请刷新会议详情后重新选择。', { code: 'INVALID_REQUEST' });
      }
      return todo;
    });
    if (!selected.some((todo) => !todo.feishuTaskId)) {
      throw new ApiError('请至少勾选一条尚未推送的有效待办。', { code: 'INVALID_REQUEST' });
    }

    const target = pushTarget(meeting.id);
    const releasePush = pipelineRunner.beginPush(meeting.id);
    try {
      const active = await accounts.getActiveBackend();
      if (!active.ok || active.account.feishuAuthExpired) {
        throw new ApiError(active.authRequired?.message || '飞书授权已失效，请重新连接飞书账户。', { code: 'UNAUTHORIZED' });
      }
      if (expectedAccountId != null && active.account.id !== expectedAccountId) {
        throw new ApiError('当前账户已切换，请重新核对待办后再推送。', { code: 'ACCOUNT_SWITCHED' });
      }
      const owner = ownerAtConfirmation(meeting, active);
      const { pushed, failed, latest } = await pushTodoBatch({ meeting, active, owner, selected, signal, target });
      return {
        meetingId, status: failed ? 'partial' : 'pushed', pushed, failed,
        title: latest.title, minutes: latest.minutes || null, todosEditedAt: latest.todosEditedAt || null,
        todoLookalikes: todoLookalikes(latest.todos),
        todos: latest.todos, todosRevision: todosRevision(latest.todos), meetingStatus: latest.status,
        minutesRevision: manualEditsRevision(latest), ...(failed ? { error: failed.message } : {}),
      };
    } finally {
      releasePush();
    }
  }

  /** 详情页和对话确认卡共用。每成功一条就按最新待办合并落盘，会议状态跟着全量待办算。 */
  async function pushTodoBatch({ meeting, active, owner, selected, signal, draft, target }) {
    target.check();
    let latest = meeting;
    if (!meeting.owner) {
      const bound = meetingStore.patchMeeting(meeting.id, { owner });
      if (!bound) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
      ownerAtConfirmation(bound, active);
      latest = bound;
    }
    const readTodos = () => {
      target.check();
      const current = meetingStore.getMeeting(meeting.id, { includeTranscript: false });
      if (!current) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
      latest = current;
      return current.todos || [];
    };
    const people = await pipelineRunner.loadDirectory(false, signal, owner);
    const nameOf = (pid) => people.find((p) => p.id === pid)?.name;
    const meOpenId = active.account.openId;

    const pushed = [];
    let failed = null;

    for (const item of selected) {
      // 已经推送过的条目直接跳过，保证失败断点重试幂等（以磁盘上的最新状态为准，另一张卡刚推过的也算）。
      const existing = readTodos().find((t) => t.id === item.id);
      if (existing?.feishuTaskId) {
        pushed.push({ id: existing.id, title: existing.title, guid: existing.feishuTaskId, url: existing.feishuTaskUrl || '' });
        continue;
      }

      const receipt = target.receipt(item.id);
      if (receipt) {
        failed = receipt;
        break;
      }

      // 记下原来提取出的标题（没改过就和标题相同）：用户在卡上改了标题，重新生成时也能据此认出同一件事；
      // 有这个字段也表示是 0.2.1 起推送的记录（见 isTrackedPush）。
      const title = String(item.title || '').trim();
      const extractedTitle = (existing ? String(existing.sourceTitle || existing.title || '').trim() : '') || title;
      const todoObj = {
        id: item.id,
        title,
        sourceTitle: extractedTitle,
        detail: String(item.detail || '').trim(),
        ownerMention: item.ownerMention ?? null,
        ownerSpeakerId: item.ownerSpeakerId ?? null,
        ownerPersonId: item.ownerPersonId || null,
        ownerBasis: item.ownerBasis || 'assigned',
        ownerConfidence: Number(item.ownerConfidence ?? 1),
        external: Boolean(item.external),
        due: item.due || null,
        dueText: item.dueText || null,
        evidence: Array.isArray(item.evidence) ? item.evidence : [],
        status: 'confirmed',
      };

      const payload = buildFeishuTaskPayload(todoObj, meeting, meOpenId, nameOf);
      try {
        if (draft?.status === 'cancelled') throw new ApiError('推送已取消，尚未推送的待办保留为草稿。', { code: 'CANCELLED' });
        const res = await accounts.runBackend((cfg) => {
          target.check();
          return apiClient.createFeishuTask(cfg, payload, { signal });
        }, expectedOwner(owner));
        if (!res.ok) {
          failed = { id: todoObj.id, title: todoObj.title, message: res.mismatch ? '账户已切换，推送已停止。请切换回原账户后继续。' : res.authRequired.message };
          break;
        }
        const created = res.value || {};
        if (typeof created.guid !== 'string' || !created.guid.trim()) {
          throw new ApiError('未收到飞书任务编号，请先在飞书核对任务是否已创建。', { code: 'INVALID_RESPONSE' });
        }
        todoObj.status = 'pushed';
        todoObj.feishuTaskId = created.guid;
        todoObj.feishuTaskUrl = created.url || '';
        const meetingTodos = [...readTodos()];
        const idx = meetingTodos.findIndex((t) => t.id === todoObj.id);
        if (idx < 0) throw new Error('Todo disappeared');
        meetingTodos[idx] = { ...meetingTodos[idx], ...todoObj };
        if (!todoObj.detail) delete meetingTodos[idx].detail;

        const saved = meetingStore.patchMeeting(meeting.id, {
          todos: meetingTodos, status: statusForTodos(meetingTodos),
        });
        if (!saved) throw new Error('Meeting disappeared');
        latest = saved;
        pushed.push({
          id: todoObj.id,
          title: todoObj.title,
          guid: todoObj.feishuTaskId,
          url: todoObj.feishuTaskUrl,
        });
      } catch (error) {
        if (todoObj.feishuTaskId) {
          failed = {
            meetingId: meeting.id, id: todoObj.id, title: todoObj.title, guid: todoObj.feishuTaskId, retryable: false,
            message: '任务已在飞书创建（编号 ' + todoObj.feishuTaskId + '），但本机保存失败。请先核对飞书任务，切勿重复推送。',
          };
          target.remember(failed);
          break;
        }
        if (error?.code === 'MEETING_CHANGED') throw error;
        failed = {
          id: todoObj.id,
          title: todoObj.title,
          message: safeErrorMessage(error, '创建飞书任务失败，请稍后重试。'),
        };
        break;
      }
    }

    if (failed && failed.retryable !== false) {
      const selectedIds = new Set(selected.map((item) => item.id));
      const todos = readTodos().map((todo) => todo.feishuTaskId || !selectedIds.has(todo.id)
        ? todo : { ...todo, status: 'draft' });
      latest = meetingStore.patchMeeting(meeting.id, { todos, status: 'review' }) || latest;
    }
    if (pushed.length && knowledgeSync && failed?.retryable !== false) knowledgeSync.scheduleSync(meeting.id);
    return { pushed, failed, latest };
  }

  async function pushSelectedTodos({ draft, meeting, active, owner, selected, signal, target }) {
    const { draftId } = draft;
    // 在创建任何飞书任务之前核对整批。已推送行允许断点重试。
    const latest = meetingStore.getMeeting(meeting.id, { includeTranscript: false });
    const currentById = new Map((latest?.todos || []).map((t) => [t.id, t]));
    for (const item of selected) {
      const current = currentById.get(item.id);
      if (!current || (!current.feishuTaskId && todosRevision([current]) !== item.sourceRevision)) {
        throw new ApiError('这张确认卡生成之后，会议待办已经更新，请重新核对待办后再推送。', { code: 'DRAFT_STALE' });
      }
    }
    const { pushed, failed } = await pushTodoBatch({ draft, meeting, active, owner, selected, signal, target });

    if (!failed) {
      draft.status = 'pushed';
      draft.pushed = pushed;
      const { session, turn, callSeq } = resolveSessionContext(ctx, draft.sessionId, draft.callId);
      emitPluginRecord(appendPluginRecord, session, TODO_PUSHED_RECORD_TYPE, {
        version: 1,
        turn: turn ?? draft.turn ?? null,
        callId: draft.callId || null,
        callSeq,
        draftId,
        meetingId: meeting.id,
        status: 'pushed',
        pushedCount: pushed.length,
        pushed,
      });
    }

    return {
      draftId,
      meetingId: meeting.id,
      status: failed ? 'partial' : 'pushed',
      pushed,
      failed,
      ...(failed ? { error: failed.message } : {}),
    };
  }

  function cancelTodoDraft({ draftId }) {
    const draft = stagedTodoDrafts.get(draftId);
    if (draft && draft.status !== 'pushed') {
      const { session, turn, callSeq } = resolveSessionContext(ctx, draft.sessionId, draft.callId);
      emitPluginRecord(appendPluginRecord, session, TODO_CANCELLED_RECORD_TYPE, {
        version: 1, turn: turn ?? draft.turn ?? null, callId: draft.callId || null,
        callSeq, draftId, meetingId: draft.meetingId, status: 'cancelled',
      });
      draft.status = 'cancelled';
      stagedTodoDrafts.delete(draftId);
    }
    return { ok: true, draftId };
  }

  // 1a. 注册系统提示段落（可选服务 systemPrompt）
  const registerPrompt = (sp) => {
    if (typeof sp?.section !== 'function') return;
    try {
      const dispose = sp.section(PROMPT_SECTION_NAME, ECHOMIND_PROMPT, { order: PROMPT_SECTION_ORDER });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      ctx.logger?.warn?.('@local/echomind: systemPrompt 段落注册失败。');
    }
  };
  const immediateSp = getHostService(ctx, 'systemPrompt');
  if (immediateSp?.section) {
    registerPrompt(immediateSp);
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (c) => registerPrompt(getHostService(c, 'systemPrompt')));
  }

  // 1b. 注册 5 个随包业务 Skill（可选服务 skills）
  const registerSkills = (skills) => {
    if (typeof skills?.registerProvider !== 'function') return;
    try {
      const dispose = skills.registerProvider((control) => createSkillProvider({ control, logger: ctx.logger }));
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch {
      ctx.logger?.warn?.('@local/echomind: 内置 skill 注册失败。');
    }
  };
  const immediateSkills = getHostService(ctx, 'skills');
  if (immediateSkills) {
    registerSkills(immediateSkills);
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['skills'], (c) => registerSkills(getHostService(c, 'skills')));
  }

  // 2. 注册 8 个宿主模型工具（所有输出统一经 toToolOutput 清洗为无损 JSON）
  const tools = getHostService(ctx, 'tools');
  const registerTool = (def) =>
    tools.register({
      ...def,
      async execute(args, exec) {
        return toToolOutput(await def.execute(args ?? {}, exec ?? {}));
      },
    });

  // Tool 1: echomind_status（纯只读）
  registerTool({
    name: 'echomind_status',
    description:
      '查看 EchoMind 的当前运行状态：服务端连接与飞书账户信息、双轨录音与本机转写二进制是否就绪、语音模型下载状态、当前是否正在录音或后台处理、工作区目录及本地会议数量。纯只读，不能修改任何配置或凭据。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(_args, exec) {
      const state = await accounts.getState();
      const binaries = binaryManager.getStatus();
      let models = null;
      let modelsError = null;
      if (binaries.transcribe.ready) {
        try {
          models = await transcriberManager.checkModels(exec.signal);
        } catch (error) {
          modelsError = safeErrorMessage(error, '无法检查本机语音模型。');
        }
      }
      const { workspaceDir } = resolveSessionContext(ctx, exec.agent?.id || null, exec.callId);
      const recording = captureManager.getSnapshot();
      const jobs = pipelineRunner.listJobs();
      const connected = Boolean(state.activeAccount && state.activeAccount.status === 'ok' && !state.activeAccount.feishuAuthExpired);
      return {
        connected,
        serverUrl: state.serverUrl,
        account: state.activeAccount
          ? {
              name: state.activeAccount.name,
              companyName: state.activeAccount.companyName,
              status: state.activeAccount.status,
              feishuAuthExpired: state.activeAccount.feishuAuthExpired,
              missingScopes: state.activeAccount.missingScopes,
            }
          : null,
        accountsCount: state.accounts.length,
        binaries: {
          platform: binaries.platform,
          ready: binaries.ready,
          captureReady: binaries.capture.ready,
          transcribeReady: binaries.transcribe.ready,
        },
        modelsReady: Boolean(models?.ready),
        modelsError,
        modelsDownloadBytes: models?.downloadBytes ?? null,
        recording: recording
          ? {
              meetingId: recording.meetingId,
              title: recording.title,
              paused: recording.paused,
              elapsedMs: recording.elapsedMs,
              marksCount: recording.marks.length,
            }
          : null,
        activeJobs: jobs,
        dataRoot: paths.dataRoot,
        recordingsDir: paths.resolveRecordingsDir({ workspaceDir }),
        meetingsCount: meetingStore.countMeetings({ workspaceDir }),
      };
    },
  });

  // Tool 2: echomind_recording_control
  registerTool({
    name: 'echomind_recording_control',
    description:
      '控制本机 EchoMind 双轨会议录音：支持 check_env（检查麦克风/系统录音权限与正在运行的腾讯会议/飞书会议/Zoom）、start（开启双轨录音）、pause（暂停）、resume（继续）、mark（标记重点时刻）、stop（结束录音并自动排队本机转写与生成纪要）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['check_env', 'start', 'pause', 'resume', 'mark', 'stop'],
          description: '录音控制动作。',
        },
        title: { type: 'string', description: '可选：开始录音时的会议标题。' },
        source: {
          type: 'string',
          enum: ['tencent', 'feishu', 'zoom', 'offline', 'other'],
          description: '可选：会议来源形式。',
        },
        systemPids: {
          type: 'array',
          items: { type: 'integer' },
          description: '可选（仅 macOS）：仅录制指定会议进程的 audioPids。',
        },
      },
      required: ['action'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const sessionId = exec.agent?.id || null;
      const { session, turn, callSeq, workspaceDir } = resolveSessionContext(ctx, sessionId, exec.callId);
      const action = args.action;

      if (action === 'check_env') {
        const binaries = binaryManager.getStatus();
        const permissions = binaries.capture.ready ? await captureManager.checkPermissions(exec.signal) : null;
        const runningMeetings = binaries.capture.ready ? await captureManager.detectMeetings(exec.signal) : [];
        return {
          action: 'check_env',
          binariesReady: binaries.ready,
          captureReady: binaries.capture.ready,
          transcribeReady: binaries.transcribe.ready,
          permissions,
          runningMeetings,
          isRecording: captureManager.isRecording(),
        };
      }

      if (action === 'start') {
        const snap = await captureManager.startRecording({
          title: args.title || '',
          source: args.source || 'other',
          systemPids: args.systemPids,
          workspaceDir,
          signal: exec.signal,
        });
        const card = {
          kind: RECORDING_CARD_KIND,
          action: 'started',
          meetingId: snap.meetingId,
          title: snap.title || '新会议',
          source: snap.source,
          warnings: snap.warnings,
          message: '已开始双轨会议录音，小智办公窗口底部已显示实时电平与控制条。录音结束后将自动转写并生成纪要。',
        };
        emitPluginRecord(appendPluginRecord, session, RECORDING_EVENT_RECORD_TYPE, {
          version: 1,
          turn,
          callId: exec.callId || null,
          callSeq,
          ...card,
        });
        return card;
      }

      if (action === 'pause' || action === 'resume' || action === 'mark') {
        const snap = await captureManager.sendCommand(action);
        return {
          action,
          ok: true,
          meetingId: snap?.meetingId || null,
          paused: Boolean(snap?.paused),
          elapsedMs: snap?.elapsedMs || 0,
          marksCount: snap?.marks?.length || 0,
          message: action === 'mark' ? '已为当前时刻打上重点标记。' : action === 'pause' ? '已暂停录音。' : '已继续录音。',
        };
      }

      if (action === 'stop') {
        const before = await captureManager.stopRecording();
        if (!before) {
          throw new ApiError('当前没有正在进行的会议录音。', { code: 'NOT_RECORDING' });
        }
        const card = {
          kind: RECORDING_CARD_KIND,
          action: 'stopped',
          meetingId: before.meetingId,
          title: before.title || '新会议',
          elapsedMs: before.elapsedMs,
          message: `已结束会议「${before.meetingId}」的录音，正在后台排队进行本机离线转写、声纹识别与 DeepSeek 纪要生成。`,
        };
        emitPluginRecord(appendPluginRecord, session, RECORDING_EVENT_RECORD_TYPE, {
          version: 1,
          turn,
          callId: exec.callId || null,
          callSeq,
          ...card,
        });
        return card;
      }

      throw new ApiError(`不支持的录音动作：${action}`, { code: 'INVALID_ARGUMENT' });
    },
  });

  // Tool 3: echomind_import_audio
  registerTool({
    name: 'echomind_import_audio',
    description:
      '导入本机已有的会议音频文件（WAV/M4A/MP3/FLAC/OGG/AAC/MP4/WEBM，上限 500 MB）到 EchoMind 工作区，并自动触发本机离线转写、说话人分离与纪要生成。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filePath: { type: 'string', description: '本机音频文件绝对路径。' },
        title: { type: 'string', description: '可选：会议标题，默认取文件名。' },
        startedAt: { type: 'string', description: '录音开始时间，使用带时区的 ISO 日期时间。' },
        source: {
          type: 'string',
          enum: ['offline', 'tencent', 'feishu', 'zoom', 'other'],
          description: '可选：会议形式，默认 offline（线下/手机录音）。',
        },
        scene: {
          type: 'string',
          enum: ['in-person', 'online'],
          description: '可选：说话人分离场景，默认 in-person。',
        },
        speakers: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: '可选：已知的参会发言人数（1-20）。',
        },
      },
      required: ['filePath'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const sessionId = exec.agent?.id || null;
      const { session, turn, callSeq, workspaceDir } = resolveSessionContext(ctx, sessionId, exec.callId);
      const owner = accounts.currentOwner();
      const imported = await audioImporter.importAudio({
        startedAt: args.startedAt,
        filePath: args.filePath,
        title: args.title || '',
        source: args.source || 'offline',
        workspaceDir,
      });
      meetingStore.ensureMeetingSkeleton({
        meetingId: imported.meetingId,
        owner,
        outDir: imported.outDir,
        title: imported.title,
        source: imported.source,
        startedAt: imported.startedAt,
        durationMs: imported.durationMs,
      });
      const hints = {
        scene: args.scene || 'in-person',
        ...(args.speakers ? { speakers: args.speakers } : {}),
      };
      let reason = null;
      let detail = '';
      try {
        if (!binaryManager.getStatus().transcribe.ready) reason = 'binary';
        else if ((await transcriberManager.checkModels(exec.signal))?.ready !== true) reason = 'models';
        else if (!(await accounts.getActiveBackend(expectedOwner(owner))).ok) reason = 'auth';
      } catch (error) {
        reason = ['BINARY_MISSING', 'UNSUPPORTED_PLATFORM'].includes(error.code) ? 'binary' : 'models';
        detail = safeErrorMessage(error, '检查转写环境失败，请在设置中重试。');
      }
      const status = reason ? 'waiting_' + reason : 'transcribing';
      const instructions = {
        binary: '请先在设置中安装转写组件。',
        models: '请先在设置中下载语音模型。',
        auth: '已安排本机转写，请连接会议所属的飞书账户以生成纪要。',
      };
      const pendingProcess = reason ? {
        reason, mode: 'full', scene: hints.scene, speakers: hints.speakers ?? null,
        overwriteEdits: false, consentRevision: '', updatedAt: new Date(now()).toISOString(),
      } : null;
      meetingStore.patchMeeting(imported.meetingId, { status, pendingProcess });
      if (!reason || reason === 'auth') void pipelineRunner.rediarize(imported.meetingId, hints).catch(() => {});
      else pipelineRunner.restorePendingJobs?.(imported.meetingId);

      const card = {
        kind: RECORDING_CARD_KIND,
        action: 'imported',
        meetingId: imported.meetingId,
        title: imported.title,
        durationMs: imported.durationMs,
        segments: imported.segments,
        status,
        pendingReason: reason,
        message: '已导入音频并创建会议「' + imported.title + '」。' + (detail || instructions[reason] || '正在后台本机离线转写并生成纪要。'),
      };
      emitPluginRecord(appendPluginRecord, session, RECORDING_EVENT_RECORD_TYPE, {
        version: 1,
        turn,
        callId: exec.callId || null,
        callSeq,
        ...card,
      });
      return card;
    },
  });

  // Tool 4: echomind_list_meetings
  registerTool({
    name: 'echomind_list_meetings',
    description:
      '查询与筛选本机工作区的 EchoMind 历史会议列表，返回标准中文 columns + rows（可直接配合 query_result_chart 展示图表）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keyword: { type: 'string', description: '按会议标题、纪要概要、议题或待办关键词筛选。' },
        status: {
          type: 'string',
          enum: ['recording', 'waiting_binary', 'waiting_models', 'waiting_auth', 'transcribing', 'review', 'ready', 'pushed', 'failed'],
          description: '按处理状态筛选。',
        },
        source: {
          type: 'string',
          enum: ['tencent', 'feishu', 'zoom', 'offline', 'other'],
          description: '按会议形式筛选。',
        },
        fromDate: { type: 'string', description: '开始日期（YYYY-MM-DD）。' },
        toDate: { type: 'string', description: '结束日期（YYYY-MM-DD）。' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数上限，默认 50。' },
      },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const { workspaceDir } = resolveSessionContext(ctx, exec.agent?.id || null, exec.callId);
      const res = meetingStore.listMeetings({ ...args, workspaceDir });
      const { columns, rows } = formatMeetingListRows(res.meetings);
      return {
        total: res.total,
        returned: res.meetings.length,
        columns,
        rows,
        meetings: res.meetings.map((m) => ({
          id: m.id,
          title: m.title,
          source: m.source,
          startedAt: m.startedAt,
          durationMs: m.durationMs || 0,
          status: m.status,
          todosCount: Array.isArray(m.todos) ? m.todos.length : 0,
          hasMinutes: Boolean(m.minutes),
        })),
      };
    },
  });

  // Tool 5: echomind_get_meeting
  registerTool({
    name: 'echomind_get_meeting',
    description:
      '获取单场会议的结构化纪要（概要、议题、结论、决定、待议问题）、待办清单、说话人列表、录音时打的重点标记（时间点与当时那句话）与知识库同步状态，并在对话尾部渲染纪要卡片。纪要被人工修订过时 minutes.editedAt 有值。默认不返回全量逐字稿以保护隐私和上下文；需要原话出处请调用 echomind_search_transcript。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        meetingId: { type: 'string', description: '会议 ID（例如 rec-1791884868281）。' },
        marksFrom: {
          type: 'integer',
          minimum: 0,
          description: '可选：重点标记按时间先后从第几个开始列（0 起，默认 0）。一次最多列 50 个，结果里 marksNextFrom 有值时用它往后翻。',
        },
      },
      required: ['meetingId'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const sessionId = exec.agent?.id || null;
      const { session, turn, callSeq, workspaceDir } = resolveSessionContext(ctx, sessionId, exec.callId);
      const meeting = meetingStore.getMeeting(args.meetingId, { workspaceDir, includeTranscript: true });
      if (!meeting) {
        throw new ApiError(`找不到会议「${args.meetingId}」。请先调用 echomind_list_meetings 确认会议编号。`, {
          code: 'NOT_FOUND',
        });
      }
      const people = cachedPeople(meeting);
      const personName = (id) => people.find((p) => p.id === id)?.name || null;

      const speakers = (meeting.transcript?.speakers || []).map((sp) => ({
        id: sp.id,
        label: sp.label,
        resolvedName: personName(sp.personId) || sp.label,
        personId: sp.personId || null,
        track: sp.track,
        source: sp.source,
        ...(sp.confidence != null ? { confidence: sp.confidence } : {}),
      }));
      const speakerNameById = new Map(speakers.map((sp) => [sp.id, sp.resolvedName]));
      // 先按总数切出这一页，只为这一页的标记找对应句子，长会议翻页时不反复扫全部标记。
      const marksTotal = normalizeMarks(meeting.marks).length;
      const marksFrom = Math.min(Math.max(0, Math.floor(Number(args.marksFrom) || 0)), marksTotal);
      const marksNextFrom = marksFrom + MAX_MARKS_FOR_MODEL < marksTotal ? marksFrom + MAX_MARKS_FOR_MODEL : null;
      const marks = describeMarks(meeting, { offset: marksFrom, limit: MAX_MARKS_FOR_MODEL })
        .map((m) => ({
          atMs: m.atMs,
          clock: formatClock(m.atMs),
          segmentId: m.segmentId,
          speakerName: m.speakerId ? speakerNameById.get(m.speakerId) || m.speakerId : null,
          text: m.text.length > MARK_TEXT_CHARS ? `${m.text.slice(0, MARK_TEXT_CHARS)}…` : m.text,
        }));

      const payload = {
        kind: MINUTES_CARD_KIND,
        meetingId: meeting.id,
        title: meeting.title,
        source: meeting.source,
        sourceLabel: SOURCE_LABELS[meeting.source] || '其他',
        startedAt: meeting.startedAt,
        durationMs: meeting.durationMs || 0,
        status: meeting.status,
        statusLabel: STATUS_LABELS[meeting.status] || meeting.status,
        scene: meeting.transcript?.scene || 'online',
        speakers,
        segmentsCount: Array.isArray(meeting.transcript?.segments) ? meeting.transcript.segments.length : 0,
        hasAudio: meetingStore.hasLocalAudio(meeting.id),
        marks,
        marksTotal,
        ...(marksFrom > 0 ? { marksFrom } : {}),
        ...(marksNextFrom != null ? { marksNextFrom } : {}),
        minutes: meeting.minutes || null,
        todos: (meeting.todos || []).map((t) => ({
          id: t.id,
          title: t.title,
          detail: t.detail || '',
          ownerMention: t.ownerMention || null,
          ownerPersonId: t.ownerPersonId || null,
          ownerName: personName(t.ownerPersonId) || (t.external ? t.ownerMention || '外部联系人' : null),
          ownerBasis: t.ownerBasis || 'unresolved',
          ownerConfidence: t.ownerConfidence ?? 0,
          external: Boolean(t.external),
          due: t.due || null,
          dueText: t.dueText || null,
          evidence: Array.isArray(t.evidence) ? t.evidence : [],
          status: t.status || 'draft',
          feishuTaskId: t.feishuTaskId || null,
          feishuTaskUrl: t.feishuTaskUrl || null,
        })),
        knowledge: {
          off: Boolean(meeting.knowledge?.off),
          synced: Boolean(meeting.knowledge?.sentHash),
          status: knowledgeSync.getStatus(meeting.id),
        },
        activeJob: pipelineRunner.getJob(meeting.id),
      };

      emitPluginRecord(appendPluginRecord, session, MINUTES_PRESENTED_RECORD_TYPE, {
        version: 1,
        turn,
        callId: exec.callId || null,
        callSeq,
        meetingId: meeting.id,
        title: meeting.title,
      });
      return payload;
    },
  });

  // Tool 6: echomind_search_transcript
  registerTool({
    name: 'echomind_search_transcript',
    description:
      '在本机会议逐字稿中离线按关键词、说话人或时间区间检索原话证据，仅返回命中片段及前后文（最多 30 条 / 12,000 字），不上传服务端。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        meetingId: { type: 'string', description: '可选：限定单场会议 ID；不填则跨全部本机会议检索。' },
        keyword: { type: 'string', description: '关键词（精确子串匹配）。' },
        speakerName: { type: 'string', description: '可选：按说话人姓名或标签过滤（如「张三」或「说话人 2」）。' },
        startMs: { type: 'integer', minimum: 0, description: '可选：起始毫秒时间戳。' },
        endMs: { type: 'integer', minimum: 0, description: '可选：结束毫秒时间戳。' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '返回命中条数上限，默认 15。' },
      },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      if (!args.keyword && !args.speakerName && args.startMs == null && args.endMs == null && !args.meetingId) {
        throw new ApiError('请至少提供 keyword、speakerName、meetingId 或时间范围之一。', {
          code: 'INVALID_ARGUMENT',
        });
      }
      const { workspaceDir } = resolveSessionContext(ctx, exec.agent?.id || null, exec.callId);
      const people = cachedPeople();
      return meetingStore.searchTranscript({ ...args, workspaceDir, people, directoryOwner: accounts.currentOwner() });
    },
  });

  // Tool 7: echomind_process_meeting
  registerTool({
    name: 'echomind_process_meeting',
    description:
      '对已有会议执行本地重处理：rediarize（切换面对面/线上场景或指定说话人数重新分离并更新纪要）、regenerate_minutes（基于最新说话人重新调用 DeepSeek 生成纪要）、rename_speaker（同步更新纪要和未推送待办中的对应称呼，开启同步时更新知识库，不自动上传声纹）。已推送飞书的待办在重新生成后会保留，不会重复列出。纪要被人工修订过时，rediarize 和 regenerate_minutes 会先返回 needsConfirmation 和 minutesRevision，须征得用户同意后带 overwriteEdits: true 和这个 minutesRevision 再调用。会议正在处理时不能改说话人名称。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        meetingId: { type: 'string', description: '会议 ID。' },
        action: {
          type: 'string',
          enum: ['rediarize', 'regenerate_minutes', 'rename_speaker'],
          description: '处理动作。',
        },
        scene: { type: 'string', enum: ['in-person', 'online'], description: 'rediarize 时必填：会议场景。' },
        speakers: { type: 'integer', minimum: 1, maximum: 20, description: 'rediarize 时可选：参与说话人数。' },
        speakerId: { type: 'string', description: 'rename_speaker 时必填：说话人编号（如 S2）。' },
        speakerName: { type: 'string', description: 'rename_speaker 时必填：新的说话人姓名。' },
        personId: { type: 'string', description: 'rename_speaker 时可选：通讯录人员 openId。' },
        overwriteEdits: {
          type: 'boolean',
          description: 'rediarize / regenerate_minutes 时可选：用户已明确同意覆盖人工修订过的纪要时传 true。',
        },
        minutesRevision: {
          type: 'string',
          description: '和 overwriteEdits: true 一起传：needsConfirmation 结果里返回的 minutesRevision，表示用户同意覆盖的是这一版修订。',
        },
      },
      required: ['meetingId', 'action'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const meeting = meetingStore.getMeeting(args.meetingId, { includeTranscript: true });
      if (!meeting) {
        throw new ApiError(`找不到会议「${args.meetingId}」。`, { code: 'NOT_FOUND' });
      }

      if (args.action === 'rename_speaker') {
        if (!args.speakerId || !args.speakerName) {
          throw new ApiError('rename_speaker 必须提供 speakerId 和 speakerName。', { code: 'INVALID_ARGUMENT' });
        }
        // 生成纪要时按当时的说话人认定待办负责人：处理中改名会让逐字稿和待办负责人对不上。
        if (pipelineRunner.isRunning?.(args.meetingId) || pipelineRunner.isPushing?.(args.meetingId)) {
          return {
            action: args.action,
            busy: true,
            meetingId: args.meetingId,
            message: '这场会议正在处理，请等处理完再修改说话人名称。',
          };
        }
        const exact = cachedPeople(meeting).filter((p) => !p.external && p.name === args.speakerName.trim());
        const resolvedPersonId = args.personId || (exact.length === 1 ? exact[0].id : null);
        // 复用详情页的企业成员、版本和并发检查。模型不能发起声纹操作。
        await remote.handlers.renameSpeaker(args.meetingId, args.speakerId, resolvedPersonId,
          args.speakerName.trim(), false, transcriptRevision(meeting.transcript), exec.signal);
        return {
          action: 'rename_speaker',
          ok: true,
          meetingId: args.meetingId,
          speakerId: args.speakerId,
          speakerName: args.speakerName.trim(),
          personId: resolvedPersonId,
          message: `已将 ${args.speakerId} 命名为「${args.speakerName.trim()}」。如需让系统记住其声纹，请在会议详情面板勾选「记住声音」。`,
        };
      }

      const active = await accounts.getActiveBackend();
      if (!active.ok) return active.authRequired;

      if (args.action === 'rediarize' || args.action === 'regenerate_minutes') {
        pipelineRunner.assertNotRecording?.(args.meetingId);
        if (pipelineRunner.isRunning?.(args.meetingId) || pipelineRunner.isPushing?.(args.meetingId)) {
          return {
            action: args.action,
            busy: true,
            meetingId: args.meetingId,
            message: '这场会议正在处理或推送待办，请等完成后再重新处理。',
          };
        }
        if (args.action === 'regenerate_minutes') {
          // 没有逐字稿，或在等语音模型下载（不能顶掉排队的转写）：直接告诉模型，不在后台静默失败。
          try {
            pipelineRunner.assertCanRegenerate?.(args.meetingId);
          } catch (error) {
            return { action: args.action, busy: error?.code === 'MEETING_BUSY', meetingId: args.meetingId, code: error?.code || null, message: error?.message || String(error) };
          }
        }
        // 等账户期间用户可能刚在界面上修订过纪要：用最新的会议判断要不要先征得同意。
        const current = meetingStore.getMeeting(args.meetingId, { includeTranscript: false }) || meeting;
        const blocked = editedMinutesGuard(current, args.overwriteEdits, args.minutesRevision);
        if (blocked) return { action: args.action, ...blocked };
      }
      const overwriteEdits = args.overwriteEdits === true;
      // 覆盖许可绑定到用户同意时的那一版纪要，流水线启动和等模型后续跑都再核对一次。
      const consentRevision = overwriteEdits && typeof args.minutesRevision === 'string' ? args.minutesRevision : undefined;

      if (args.action === 'rediarize') {
        if (!args.scene) {
          throw new ApiError('rediarize 必须提供 scene（in-person 或 online）。', { code: 'INVALID_ARGUMENT' });
        }
        void pipelineRunner
          .rediarize(args.meetingId, { scene: args.scene, speakers: args.speakers }, { signal: exec.signal, overwriteEdits, consentRevision })
          .catch(() => {});
        return {
          kind: RECORDING_CARD_KIND,
          action: 'rediarize',
          meetingId: args.meetingId,
          title: meeting.title,
          message: `已开始按「${args.scene === 'in-person' ? '面对面' : '线上'}」${args.speakers ? `（${args.speakers} 人）` : ''}重新区分说话人并更新纪要。`,
        };
      }

      if (args.action === 'regenerate_minutes') {
        void pipelineRunner.regenerateMinutes(args.meetingId, { signal: exec.signal, overwriteEdits, consentRevision }).catch(() => {});
        return {
          kind: RECORDING_CARD_KIND,
          action: 'regenerate_minutes',
          meetingId: args.meetingId,
          title: meeting.title,
          message: `已开始为会议「${meeting.title}」重新生成纪要与待办草稿。`,
        };
      }

      throw new ApiError(`不支持的处理动作：${args.action}`, { code: 'INVALID_ARGUMENT' });
    },
  });

  // Tool 8: echomind_stage_todo_push（只暂存草稿，绝不直接调用飞书创建任务）
  registerTool({
    name: 'echomind_stage_todo_push',
    description:
      '整理会议待办并生成「待办确认并推送飞书」交互卡片（仅在宿主内存暂存草稿，绝不直接创建飞书任务）。由用户在卡片中核对勾选并点击「确认并推送到飞书」后执行。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        meetingId: { type: 'string', description: '会议 ID。' },
        todoIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：仅暂存指定的待办 ID；不传则默认带入该会议全部尚未推送的待办。',
        },
      },
      required: ['meetingId'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
    async execute(args, exec) {
      const active = await accounts.getActiveBackend();
      if (!active.ok) return active.authRequired;

      const sessionId = exec.agent?.id || null;
      const { session, turn, callSeq, workspaceDir } = resolveSessionContext(ctx, sessionId, exec.callId);
      const meeting = meetingStore.getMeeting(args.meetingId, { workspaceDir, includeTranscript: true });
      if (!meeting) {
        throw new ApiError(`找不到会议「${args.meetingId}」。`, { code: 'NOT_FOUND' });
      }
      const allTodos = Array.isArray(meeting.todos) ? meeting.todos : [];
      const wanted = Array.isArray(args.todoIds) && args.todoIds.length > 0 ? new Set(args.todoIds) : null;
      const pending = allTodos.filter((t) => {
        if (!t || t.feishuTaskId) return false;
        if (wanted && !wanted.has(t.id)) return false;
        return true;
      });
      if (pending.length === 0) {
        return {
          meetingId: meeting.id,
          title: meeting.title,
          pendingCount: 0,
          message: '该会议当前没有尚未推送的待办事项。',
        };
      }

      const owner = ownerAtConfirmation(meeting, active);
      const people = await pipelineRunner.loadDirectory(false, exec.signal, owner);
      if (!meetingStore.getMeeting(meeting.id, { workspaceDir, includeTranscript: false })) {
        throw new ApiError('会议已删除，无法暂存待办。', { code: 'NOT_FOUND' });
      }
      const nameOf = (pid) => people.find((p) => p.id === pid)?.name || null;

      const draftId = `em_draft_${randomUUID().slice(0, 12)}`;
      const pushedTodos = allTodos.filter((t) => t && t.feishuTaskId);
      const stagedTodos = pending.map((t) => {
        const dup = findPushedLookalike(t, pushedTodos);
        return {
          id: t.id,
          selected: !dup,
          ...(dup ? { possibleDuplicate: dup } : {}),
          title: t.title,
          detail: t.detail || '',
          ownerMention: t.ownerMention || null,
          ownerSpeakerId: t.ownerSpeakerId || null,
          ownerPersonId: t.ownerPersonId || null,
          ownerName: nameOf(t.ownerPersonId) || (t.external ? t.ownerMention || '外部联系人' : null),
          ownerBasis: t.ownerBasis || 'unresolved',
          ownerConfidence: t.ownerConfidence ?? 0,
          external: Boolean(t.external),
          due: t.due || null,
          dueText: t.dueText || null,
          evidence: Array.isArray(t.evidence) ? t.evidence : [],
        };
      });
      const lookalikes = stagedTodos.filter((t) => t.possibleDuplicate).length;

      storeTodoDraft({
        draftId,
        meetingId: meeting.id,
        accountId: active.account.id,
        serverOrigin: owner.serverOrigin,
        sessionId,
        turn,
        callId: exec.callId || null,
        status: 'pending',
        todos: stagedTodos.map((row, i) => ({ ...row, sourceRevision: todosRevision([pending[i]]) })),
        createdAt: new Date(now()).toISOString(),
      });

      const payload = {
        kind: TODO_DRAFT_KIND,
        draftId,
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        todos: stagedTodos,
        knowledge: {
          off: Boolean(meeting.knowledge?.off),
          synced: Boolean(meeting.knowledge?.sentHash),
        },
        message:
          `已整理 ${stagedTodos.length} 条待推送待办，请在下方确认卡片核对负责人和截止日期后点击「确认并推送到飞书」。` +
          (lookalikes > 0
            ? `其中 ${lookalikes} 条和已推送的飞书任务很像，已默认不勾选，请用户确认确实是新事项再勾上。`
            : ''),
      };
      emitPluginRecord(appendPluginRecord, session, TODO_DRAFT_RECORD_TYPE, {
        version: 1,
        turn,
        callId: exec.callId || null,
        callSeq,
        draftId,
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        todos: stagedTodos,
        knowledge: payload.knowledge,
        count: stagedTodos.length,
      });
      return payload;
    },
  });

  // 3. 注册 TypertRemoteService ("echomind")
  const remote = registerEchoMindRemote(ctx, {
    ...(hostTypert || {}),
    ...(deps.typert || {}),
    accounts,
    binaryManager,
    captureManager,
    transcriberManager,
    meetingStore,
    pipelineRunner,
    voiceprintManager,
    knowledgeSync,
    playbackServer,
    apiClient,
    confirmPushTodosFn: confirmPushTodos,
    pushMeetingTodosFn: pushMeetingTodos,
    clearMeetingTodoDrafts,
    todoLookalikes,
    cancelTodoDraftFn: cancelTodoDraft,
    paths,
  });

  function dispose() {
    for (const fn of disposers) {
      try {
        fn();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, '@local/echomind: cleanup');
  }

  return {
    paths,
    accounts,
    binaryManager,
    captureManager,
    transcriberManager,
    audioImporter,
    meetingStore,
    voiceprintManager,
    knowledgeSync,
    pipelineRunner,
    playbackServer,
    stagedTodoDrafts,
    remoteHandlers: remote.handlers,
    confirmPushTodos,
    cancelTodoDraft,
    dispose,
  };
}

export function apply(ctx) {
  return setupEchoMind(ctx);
}

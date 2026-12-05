import { DeepSeekProvider, runPipeline, titleSimilarity } from './lib/minutes-engine.mjs';
import { ApiError, defaultApiClient, safeErrorMessage } from './api-client.js';
import { ModelsMissingError } from './transcriber-manager.js';
import { isDefaultMeetingTitle, minutesRevision } from './meeting-store.js';

// 录后全自动处理流水线（完整移植自 apps/desktop/src/lib/process.ts）：
// 本机转写（VAD / 说话人分离 / SenseVoice）→ 声纹自动认人 → 通讯录 & 飞书日历参会人 →
// DeepSeek 确定性纪要与待办提取（@echomind/minutes-engine）→ 落盘待确认 → 触发知识库同步。

export const STAGE_LABEL = Object.freeze({
  models: '等待下载本机语音模型（约 200 MB）',
  prepare: '正在读取录音',
  speech: '正在找出说话的片段',
  speakers: '正在区分说话人',
  text: '正在把语音转成文字',
  voices: '正在用声纹认出说话人',
  attendees: '正在从飞书日历找参会人',
  chapters: 'DeepSeek 正在划分议题',
  minutes: 'DeepSeek 正在写纪要',
  todos: 'DeepSeek 正在找待办',
});

function overallProgressFor(step, stage, p) {
  const clamped = Math.max(0, Math.min(1, Number(p) || 0));
  if (step === 'models') return 0;
  if (step === 'transcribe') {
    if (stage === 'prepare') return 0.02;
    if (stage === 'speech') return 0.02 + clamped * 0.05;
    if (stage === 'speakers') return 0.07 + clamped * 0.25;
    if (stage === 'text') return 0.32 + clamped * 0.43;
    if (stage === 'voices') return 0.77;
  }
  if (step === 'minutes') {
    if (stage === 'attendees') return 0.80;
    if (stage === 'chapters') return 0.82 + clamped * 0.06;
    if (stage === 'minutes') return 0.88 + clamped * 0.06;
    if (stage === 'todos') return 0.94 + clamped * 0.06;
  }
  return clamped;
}

/**
 * 新待办和已推送待办算同一件事的标题相似度：负责人是同一个通讯录成员时 0.6，
 * 双方都没对上通讯录、按说话人或称呼比对时 0.8（与引擎合并重复待办的规则一致）。
 */
export const PUSHED_MATCH_THRESHOLD = 0.6;
export const PUSHED_MATCH_THRESHOLD_UNRESOLVED = 0.8;

const SELF_MENTION = /^(我|俺|本人|我们|咱们|咱)/u;
const VAGUE_MENTION = /^(你|您|他|她|大家|各位)/u;

function mentionKey(mention) {
  return String(mention ?? '').trim().replace(/^[「“"']+|[」”"']+$/gu, '').replace(/\s+/gu, '');
}

/**
 * 新待办和已推送待办是不是同一个负责人。有一方对上了通讯录，就必须是同一人。
 * 都没对上时比引擎更保守，拿不准就当不同人（照常列出，由暂存推送时的「疑似重复」提示兜底）：
 * - 「我来」「我们来」：说这句话的人就是负责人，比说话人编号；编号只在同一版逐字稿里可比，重新转写后不认。
 * - 点名了一个通讯录里找不到的人：引擎记的 ownerSpeakerId 是派活的人，不是负责人，只能比称呼本身。
 * - 「你」「大家」这类称呼指不出是谁，不自动合并。
 * - 两边都没有负责人（会上没说谁做）：不存在吞掉别人任务的问题，按同一件事处理。
 */
export function sameTodoOwner(pushed, fresh, { speakersComparable = true } = {}) {
  if (pushed.ownerPersonId || fresh.ownerPersonId) return pushed.ownerPersonId === fresh.ownerPersonId;
  const a = mentionKey(pushed.ownerMention);
  const b = mentionKey(fresh.ownerMention);
  if (!a && !b) return true;
  if (!a || !b) return false;
  const selfA = SELF_MENTION.test(a);
  const selfB = SELF_MENTION.test(b);
  if (selfA || selfB) {
    return selfA && selfB && speakersComparable
      && Boolean(pushed.ownerSpeakerId) && pushed.ownerSpeakerId === fresh.ownerSpeakerId;
  }
  if (VAGUE_MENTION.test(a) || VAGUE_MENTION.test(b)) return false;
  return a === b;
}

function titleText(title) {
  return String(title ?? '').trim().replace(/\s+/gu, ' ');
}

/**
 * 字面上就是同一个标题（只忽略首尾和连续空白；用户在卡上改过标题的，原标题也算）。
 * 相似度会忽略标点，「1.25 万元」和「12.5 万元」也能得满分，所以“完全相同”要单独按字面判断。
 */
function sameTitleText(pushed, fresh) {
  const title = titleText(fresh?.title);
  if (!title) return false;
  return titleText(pushed?.title) === title || (Boolean(pushed?.sourceTitle) && titleText(pushed.sourceTitle) === title);
}

/** 已推送待办和新待办的标题相似度：用户在确认卡上改过标题的，原来提取出的标题（sourceTitle）也算。 */
export function pushedTitleScore(pushed, fresh) {
  const title = String(fresh?.title || '');
  const score = titleSimilarity(String(pushed?.title || ''), title);
  return pushed?.sourceTitle ? Math.max(score, titleSimilarity(String(pushed.sourceTitle), title)) : score;
}

/**
 * 0.2.1 起推送的待办：推送时一定记下原来提取出的标题（sourceTitle，没改过标题时和标题相同），
 * 负责人说话人编号也随每次重新分离换算。更早推送的没有这个字段：原标题不知道（可能在卡上改过），
 * 说话人编号可能是 0.2.0 重新分离前的旧编号，都不能当真。
 */
export function isTrackedPush(todo) {
  return typeof todo?.sourceTitle === 'string' && todo.sourceTitle.trim() !== '';
}

/**
 * 0.2.1 之前推送的「我来」类待办（负责人没对上通讯录，只能比说话人编号）：0.2.0 重新分离时没换算编号，
 * 记录里的编号可能已经是另一个人，出处里碰巧也有那人的话时无从分辨。这类记录必须引到同一句原话才算同一件事，
 * 字面上相同的标题也不例外（另一个人在别的句子里认领同名任务时不会被吞掉）；正常重新生成会引回原来那句话，照常合并。
 */
function needsSharedEvidence(pushed) {
  return !isTrackedPush(pushed) && !pushed.ownerPersonId && SELF_MENTION.test(mentionKey(pushed.ownerMention));
}

function numbersIn(title) {
  return (String(title ?? '').match(/\d+(?:[.,:：/／-]\d+)*/gu) || []).sort().join(' ');
}

/**
 * 两边标题里都有数字（金额、版本号、日期……）而且对不上：相似度会抹掉「1.25」「12.5」里的小数点，
 * 同一句话里布置的两笔报价也会共享出处，只能看数字本身。
 */
function numbersConflict(pushed, fresh) {
  const own = numbersIn(fresh?.title);
  if (!own) return false;
  const theirs = [pushed?.title, pushed?.sourceTitle].map(numbersIn).filter(Boolean);
  return theirs.length > 0 && !theirs.includes(own);
}

/**
 * 重新生成纪要时合并待办：已推送飞书的待办原样保留（含 feishuTaskId），
 * 新一轮里负责人相同、说的是同一件事的待办不再列出，把它们的原话出处补给已推送那条（可以多条对一条）。
 * 负责人对不上或缺失的、措辞相近但出处一句都不重合的，照常列出，由暂存推送时的「疑似重复」提示兜底，避免吞掉别人的任务。
 * 逐字稿重新转写过时（`speakersComparable: false`）：`remapEvidence` 把已推送待办的旧出处换算到新句子，
 * `remapOwnerSpeaker` 把它的负责人说话人编号换算到新编号（换不准就清空），说话人编号前后对不上，不拿来判断是不是同一人。
 * 0.2.1 之前推送、只能靠说话人编号认人的待办（见 `needsSharedEvidence`），必须引到同一句原话才合并。
 */
export function keepPushedTodos(previous, fresh, {
  remapEvidence = null,
  remapOwnerSpeaker = null,
  speakersComparable = true,
} = {}) {
  const freshList = Array.isArray(fresh) ? fresh : [];
  const pushed = (Array.isArray(previous) ? previous : []).filter((t) => t && t.feishuTaskId);
  if (pushed.length === 0) return freshList;

  const kept = pushed.map((t) => ({ ...t }));
  const strict = kept.map(needsSharedEvidence);
  // 已推送待办的出处先换成和新待办同一版逐字稿的句子编号，才能比较是不是同一句话说的。
  const pushedEvidence = kept.map((p) => {
    const ids = Array.isArray(p.evidence) ? p.evidence : [];
    return typeof remapEvidence === 'function' ? remapEvidence(ids) : ids;
  });
  const freshEvidence = kept.map(() => []);
  const freshOwnerSpeaker = kept.map(() => undefined);
  const added = [];
  for (const todo of freshList) {
    const threshold = todo.ownerPersonId ? PUSHED_MATCH_THRESHOLD : PUSHED_MATCH_THRESHOLD_UNRESOLVED;
    const evidence = Array.isArray(todo.evidence) ? todo.evidence : [];
    let best = -1;
    let bestScore = 0;
    kept.forEach((p, idx) => {
      if (!sameTodoOwner(p, todo, { speakersComparable })) return;
      const exact = sameTitleText(p, todo);
      const score = exact ? 1.01 : pushedTitleScore(p, todo);
      if (score < threshold || score <= bestScore) return;
      // 下面两种不自动并掉，字面上完全相同的标题除外：
      // 标题里的数字对不上（「核对 1.25 万元报价」和「核对 12.5 万元报价」）；
      // 出处证明不了重合（给甲方、乙方各发一份合同；或旧出处在新逐字稿里换算不出来、之前就存成了空的——
      // 已推送的待办都来自引擎，引擎不产出没有出处的待办，出处为空只可能是换算丢了）。
      if (!exact && numbersConflict(p, todo)) return;
      const old = pushedEvidence[idx];
      if ((!exact || strict[idx]) && evidence.length > 0 && !evidence.some((id) => old.includes(id))) return;
      best = idx;
      bestScore = score;
    });
    if (best < 0) {
      added.push(todo);
      continue;
    }
    freshEvidence[best].push(...evidence);
    if (freshOwnerSpeaker[best] === undefined) freshOwnerSpeaker[best] = todo.ownerSpeakerId ?? null;
  }
  kept.forEach((p, idx) => {
    if (freshEvidence[idx].length > 0) {
      // 重新转写过：换算后的旧出处也是同一件事的原话（一句被拆成几句时，新待办可能只引了其中一半），一起保留。
      const base = typeof remapEvidence === 'function' ? pushedEvidence[idx] : [];
      p.evidence = [...new Set([...base, ...freshEvidence[idx]])];
    } else if (typeof remapEvidence === 'function') {
      p.evidence = pushedEvidence[idx];
    }
    if (!speakersComparable) {
      // 新编号来自并进来的新待办；没有的按出处换算，换不准就清空，免得下一轮把别人的新编号当成同一人。
      p.ownerSpeakerId = freshOwnerSpeaker[idx] !== undefined
        ? freshOwnerSpeaker[idx]
        : (typeof remapOwnerSpeaker === 'function' ? remapOwnerSpeaker(pushed[idx]) : null);
    }
  });
  return [...kept, ...added];
}

/**
 * 旧句子在新逐字稿里对应哪些句子：同一音轨上和它重叠、且重叠不少于两句中较短一句一半的都算
 * （一句被拆成几句时全部保留，几句被并成一句时取那一句），按开始时间排序。
 */
function segmentMatcher(oldSegments, newSegments) {
  const oldById = new Map(
    (Array.isArray(oldSegments) ? oldSegments : []).filter((s) => s && s.id).map((s) => [s.id, s]),
  );
  const segs = (Array.isArray(newSegments) ? newSegments : []).filter((s) => s && s.id);
  const match = (old) => {
    const start = Number(old?.start);
    const end = Number(old?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    const out = [];
    for (const seg of segs) {
      if (old.track && seg.track && old.track !== seg.track) continue;
      const segStart = Number(seg.start);
      const segEnd = Number(seg.end);
      if (!Number.isFinite(segStart) || !Number.isFinite(segEnd) || segEnd <= segStart) continue;
      const overlap = Math.min(end, segEnd) - Math.max(start, segStart);
      if (overlap > 0 && overlap >= Math.min(end - start, segEnd - segStart) / 2) out.push(seg);
    }
    return out.sort((a, b) => Number(a.start) - Number(b.start));
  };
  return { oldById, match };
}

/**
 * 逐字稿重新转写后句子编号会整体重排：把旧出处换算成新逐字稿同一时段的句子。
 * 找不到可靠对应（含旧编号在旧逐字稿里查不到）的出处丢掉。
 */
export function evidenceRemapper(oldSegments, newSegments) {
  const { oldById, match } = segmentMatcher(oldSegments, newSegments);
  return (ids) => {
    const out = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      const old = oldById.get(id);
      for (const seg of old ? match(old) : []) {
        if (!out.includes(seg.id)) out.push(seg.id);
      }
    }
    return out;
  };
}

/**
 * 重新转写后已推送待办的负责人说话人编号：引擎记的是说出负责人那句话的人（「我来」的说话人，或点名派活的人）。
 * 找出处里这个人说的句子，看它们在新逐字稿里归到谁；归属不唯一或找不到就返回 null。
 */
export function ownerSpeakerRemapper(oldSegments, newSegments) {
  const { oldById, match } = segmentMatcher(oldSegments, newSegments);
  return (todo) => {
    const owner = todo?.ownerSpeakerId;
    if (!owner) return null;
    const speakers = new Set();
    for (const id of Array.isArray(todo.evidence) ? todo.evidence : []) {
      const old = oldById.get(id);
      if (!old || old.speakerId !== owner) continue;
      for (const seg of match(old)) speakers.add(seg.speakerId || null);
    }
    return speakers.size === 1 ? [...speakers][0] : null;
  };
}

/** 会议状态跟着待办走：还有没推送的就是待确认，全部推完就是已推送。 */
export function statusForTodos(todos) {
  const list = Array.isArray(todos) ? todos : [];
  if (list.some((t) => t && !t.feishuTaskId)) return 'review';
  if (list.length > 0) return 'pushed';
  return 'ready';
}

function claimMicSpeaker(transcript, meOpenId) {
  if (!transcript || !Array.isArray(transcript.speakers) || !meOpenId) return transcript;
  return {
    ...transcript,
    speakers: transcript.speakers.map((s) =>
      s.track === 'mic' && s.source === 'self' && !s.personId ? { ...s, personId: meOpenId } : s,
    ),
  };
}

function applyVoiceprintMatches(transcript, matches, people) {
  if (!transcript || !Array.isArray(matches) || matches.length === 0) return transcript;
  const knownIds = new Set((people || []).map((p) => p.id));
  const taken = new Set((transcript.speakers || []).map((s) => s.personId).filter(Boolean));
  const speakers = (transcript.speakers || []).map((s) => {
    const hit = matches.find((m) => m.speakerId === s.id);
    if (s.personId || !hit || taken.has(hit.openId) || (knownIds.size > 0 && !knownIds.has(hit.openId))) {
      return s;
    }
    taken.add(hit.openId);
    return { ...s, personId: hit.openId, source: 'voiceprint', confidence: hit.score };
  });
  return { ...transcript, speakers };
}

export function createPipelineRunner({
  accounts,
  meetingStore,
  transcriberManager,
  voiceprintManager,
  knowledgeSync,
  paths,
  apiClient = defaultApiClient,
  createProvider = null,
  onJobChange = () => {},
  onMeetingUpdated = () => {},
  now = () => Date.now(),
} = {}) {
  const jobs = new Map();
  const running = new Set();
  /**
   * 正在推送飞书任务的会议：同一场会议同一时间只允许一次推送（两张确认卡同时推同一条会在飞书重复建任务），
   * 推送和重新生成也互斥，避免两边拿着旧快照互相覆盖待办。
   */
  const pushing = new Set();
  /**
   * 等语音模型下载的任务原来的处理参数（重新分离的场景、人数、覆盖许可），模型就绪后照原样续跑。
   * 覆盖许可绑定在用户同意时的纪要版本上（consentRevision），等待期间纪要变了就不再算数。
   */
  const waitingOpts = new Map();
  /** 模型已就绪、但因为正在推送没能续跑的会议：推送结束时补跑。 */
  const resumeAfterPush = new Set();

  function busyError() {
    return new ApiError('这场会议正在处理或推送待办，请等完成后再操作。', { code: 'MEETING_BUSY' });
  }

  /** 这场会议正在跑流水线（含还没发出第一条进度的启动阶段）。 */
  function isRunning(meetingId) {
    return running.has(meetingId);
  }

  /** 正在跑流水线、正在推送，或在等语音模型下载后自动续跑：这些时候不能改纪要和待办。 */
  function isBusy(meetingId) {
    if (running.has(meetingId) || pushing.has(meetingId)) return true;
    const job = jobs.get(meetingId);
    return Boolean(job && !job.error);
  }

  /**
   * 重新生成纪要前检查（界面和模型工具都在后台发起，出错看不到，所以先在这里拦下）：
   * 正在处理或推送的报忙；在等语音模型下载的任务不能被顶掉（下载完会按原来的做法自动接着处理）；没有逐字稿的生成不了。
   */
  function assertCanRegenerate(meetingId) {
    if (running.has(meetingId) || pushing.has(meetingId)) throw busyError();
    const job = jobs.get(meetingId);
    if (job && !job.error && job.step === 'models') {
      throw new ApiError('这场会议在等本机语音模型下载，下载完会自动接着处理；要换别的做法，请先取消等待。', {
        code: 'MEETING_BUSY',
      });
    }
    const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: true });
    if (!meeting) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
    if (!meeting.transcript?.segments?.length) {
      throw new ApiError('这场会议还没有逐字稿，不能重新生成纪要。', { code: 'NO_TRANSCRIPT' });
    }
  }

  /** 推送飞书任务前占住会议；返回释放函数。流水线在跑或另一次推送没结束时直接报忙。 */
  function beginPush(meetingId) {
    if (running.has(meetingId) || pushing.has(meetingId)) throw busyError();
    pushing.add(meetingId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      pushing.delete(meetingId);
      if (resumeAfterPush.delete(meetingId) && jobs.get(meetingId)?.step === 'models') resumeWaiting(meetingId);
    };
  }

  function setJob(meetingId, job) {
    if (!job) jobs.delete(meetingId);
    else {
      jobs.set(meetingId, {
        meetingId,
        step: job.step,
        stage: job.stage || job.step,
        progress: Number(job.progress) || 0,
        overallProgress: overallProgressFor(job.step, job.stage || job.step, job.progress),
        label: STAGE_LABEL[job.stage || job.step] || '正在处理会议',
        ...(job.error ? { error: job.error } : {}),
      });
    }
    onJobChange(listJobs());
  }

  function listJobs() {
    return [...jobs.values()];
  }

  async function loadDirectory(forceRefresh = false, signal) {
    const cached = !forceRefresh ? meetingStore.loadDirectoryCache({ allowStale: false }) : null;
    if (cached) return cached.people;
    try {
      const res = await accounts.runBackend((cfg) => apiClient.getDirectory(cfg, { refresh: forceRefresh }, { signal }));
      if (res.ok && Array.isArray(res.value)) {
        meetingStore.saveDirectoryCache(res.value);
        return res.value;
      }
    } catch {
      // Offline fallback below.
    }
    const stale = meetingStore.loadDirectoryCache({ allowStale: true });
    return stale?.people || [];
  }

  async function lookupCalendarAttendees(meeting, signal) {
    if (!meeting?.startedAt) return null;
    const startMs = Date.parse(meeting.startedAt);
    if (Number.isNaN(startMs)) return null;
    const endIso = new Date(startMs + Math.max(60_000, Number(meeting.durationMs) || 0)).toISOString();
    try {
      const res = await accounts.runBackend((cfg) =>
        apiClient.getCalendarAttendees(cfg, { start: meeting.startedAt, end: endIso }, { signal }),
      );
      if (!res.ok || !res.value) return null;
      return {
        eventTitle: res.value.eventTitle || '',
        participantIds: [
          ...new Set([
            ...(meeting.recorderId ? [meeting.recorderId] : []),
            ...(meeting.participantIds || []),
            ...(Array.isArray(res.value.attendeeIds) ? res.value.attendeeIds : []),
          ]),
        ],
      };
    } catch {
      return null;
    }
  }

  function buildProxiedProvider(cfg, model) {
    if (typeof createProvider === 'function') {
      return createProvider({ cfg, model, apiClient });
    }
    const proxiedFetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body || {});
      const reply = await apiClient.proxyLlmChat(cfg, body, { signal: init?.signal });
      return new Response(reply.body, {
        status: reply.status,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    };
    return new DeepSeekProvider({
      apiKey: 'proxied-by-echomind-server',
      model: model || 'deepseek-flash',
      fetch: proxiedFetch,
    });
  }

  async function run(meetingId, { hints = null, regenerateOnly = false, overwriteEdits = false, consentRevision, signal } = {}) {
    if (running.has(meetingId)) return meetingStore.getMeeting(meetingId, { includeTranscript: true });
    if (pushing.has(meetingId)) throw busyError();
    const before = meetingStore.getMeeting(meetingId, { includeTranscript: true });
    if (!before) {
      throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
    }
    // 所有入口（界面、模型工具、重试、模型下载后续跑）都在这里统一校验：人工修订过的纪要要用户同意才覆盖。
    // 续跑带着用户当时同意覆盖的纪要版本；等待期间纪要又被改过，就不能拿旧的同意覆盖新内容。
    const consented = overwriteEdits === true
      && (consentRevision === undefined || consentRevision === minutesRevision(before.minutes));
    if (before.minutes?.editedAt && !consented) {
      throw new ApiError('这场会议的纪要人工修订过，重新生成会覆盖这些修订，需要先得到用户同意。', {
        code: 'MINUTES_EDITED',
      });
    }
    running.add(meetingId);
    waitingOpts.delete(meetingId);
    let step = 'transcribe';
    let transcribed = false;

    try {
      let meeting = meetingStore.patchMeeting(meetingId, { status: 'transcribing' }) || before;
      onMeetingUpdated(meeting);

      const activeState = await accounts.getActiveBackend();
      const meOpenId = activeState.ok ? activeState.account.openId : '';
      if (meOpenId && !meeting.recorderId) {
        meeting = meetingStore.patchMeeting(meetingId, {
          recorderId: meOpenId,
          participantIds: [...new Set([meOpenId, ...(meeting.participantIds || [])])],
        }) || meeting;
      }

      const needTranscribe = !regenerateOnly && (!meeting.transcript?.segments?.length || Boolean(hints));
      if (needTranscribe) {
        const models = await transcriberManager.checkModels(signal);
        if (!models?.ready) {
          waitingOpts.set(meetingId, { hints, regenerateOnly, overwriteEdits, consentRevision: minutesRevision(before.minutes) });
          setJob(meetingId, { step: 'models', stage: 'models', progress: 0 });
          meeting = meetingStore.patchMeeting(meetingId, { status: before.minutes ? before.status : 'failed' }) || meeting;
          return meeting;
        }
        setJob(meetingId, { step: 'transcribe', stage: 'prepare', progress: 0 });
        const dir = paths.resolveMeetingDir(meetingId, { mustExist: true });
        let transcript = await transcriberManager.transcribe(meetingId, dir, {
          scene: hints?.scene,
          speakers: hints?.speakers,
          signal,
          onProgress: ({ stage, progress }) => setJob(meetingId, { step: 'transcribe', stage, progress }),
        });
        transcript = claimMicSpeaker(transcript, meOpenId);

        const people = await loadDirectory(false, signal);
        if (activeState.ok && voiceprintManager) {
          setJob(meetingId, { step: 'transcribe', stage: 'voices', progress: 0.5 });
          try {
            const matches = await voiceprintManager.matchMeetingVoices(meetingId, { signal });
            transcript = applyVoiceprintMatches(transcript, matches, people);
          } catch {
            // Best-effort voiceprint recognition.
          }
        }
        // 转写可能跑了好几分钟：以磁盘上的最新版本为底只换逐字稿，别把期间关掉的知识库同步等改动写回去。
        const current = meetingStore.getMeeting(meetingId, { includeTranscript: true }) || meeting;
        meeting = meetingStore.saveMeeting({ ...current, transcript });
        transcribed = true;
      }

      if (!meeting.transcript?.segments?.length) {
        throw new ApiError('录音里没有识别到说话声。请确认麦克风与系统录音权限都已开启后再录一次。', {
          code: 'EMPTY_TRANSCRIPT',
        });
      }

      step = 'minutes';
      const backend = await accounts.getActiveBackend();
      if (!backend.ok) {
        throw new ApiError(backend.authRequired.message, { code: 'UNAUTHORIZED' });
      }

      const people = await loadDirectory(false, signal);
      setJob(meetingId, { step: 'minutes', stage: 'attendees', progress: 0.3 });
      const calendar = await lookupCalendarAttendees(meeting, signal);
      const titled = !isDefaultMeetingTitle(meeting) ? meeting.title : (calendar?.eventTitle || '');
      if (calendar) {
        meeting = meetingStore.patchMeeting(meetingId, {
          participantIds: calendar.participantIds,
          ...(titled ? { title: titled } : {}),
        }) || meeting;
      }

      const llmRes = await accounts.runBackend((cfg) => apiClient.getLlmStatus(cfg, { signal }));
      if (!llmRes.ok) {
        throw new ApiError(llmRes.authRequired.message, { code: 'UNAUTHORIZED' });
      }
      if (!llmRes.value?.configured) {
        throw new ApiError('EchoMind 服务端尚未配置 DeepSeek 模型密钥，请联系管理员。', { code: 'LLM_NOT_CONFIGURED' });
      }

      const provider = buildProxiedProvider(backend.cfg, llmRes.value.model);
      let doneSteps = 0;
      const result = await runPipeline(meeting, {
        provider,
        directory: people,
        signal,
        onProgress: (stage, state) => {
          if (state === 'done') doneSteps += 1;
          setJob(meetingId, { step: 'minutes', stage, progress: doneSteps / 3 });
        },
      });

      const batch = now().toString(36);
      const fresh = (result.todos || []).map((t) => ({
        ...t,
        id: `${meetingId}.${batch}.${t.id}`,
      }));
      // 等模型期间别的入口可能改过这场会议（关知识库同步、改说话人……）：以磁盘上的最新版本为底，
      // 只写流水线负责的标题、状态、纪要和待办。
      const latest = meetingStore.getMeeting(meetingId, { includeTranscript: true }) || meeting;
      if (latest.minutes?.editedAt && latest.minutes.editedAt !== before.minutes?.editedAt) {
        throw new ApiError('处理期间纪要被人工修订过，这次生成的结果没有覆盖它。', { code: 'MINUTES_EDITED' });
      }
      // 重新生成或重新分离时保住已推送飞书的待办，避免同一件事在飞书里再建一遍；
      // 逐字稿重新转写过的，把保留待办的旧出处按时间换算到新句子。
      const todos = keepPushedTodos(latest.todos, fresh, {
        remapEvidence: transcribed
          ? evidenceRemapper(before.transcript?.segments, latest.transcript?.segments)
          : null,
        remapOwnerSpeaker: transcribed
          ? ownerSpeakerRemapper(before.transcript?.segments, latest.transcript?.segments)
          : null,
        speakersComparable: !transcribed,
      });

      const finalTitle = titled || result.minutes?.title || latest.title;
      meeting = meetingStore.saveMeeting({
        ...latest,
        title: finalTitle,
        status: statusForTodos(todos),
        minutes: result.minutes,
        todos,
      });

      setJob(meetingId, null);
      onMeetingUpdated(meeting);
      if (knowledgeSync) knowledgeSync.scheduleSync(meetingId);
      return meeting;
    } catch (error) {
      if (error instanceof ModelsMissingError) {
        waitingOpts.set(meetingId, { hints, regenerateOnly, overwriteEdits, consentRevision: minutesRevision(before.minutes) });
        setJob(meetingId, { step: 'models', stage: 'models', progress: 0 });
        return meetingStore.getMeeting(meetingId, { includeTranscript: true });
      }
      const msg = safeErrorMessage(error, error?.message || '处理会议失败，请重试。');
      if (before.minutes) {
        const restored = meetingStore.patchMeeting(meetingId, { status: before.status }) || before;
        setJob(meetingId, null);
        onMeetingUpdated(restored);
        throw new ApiError(
          transcribed ? `说话人已重新区分，但纪要更新失败：${msg}` : msg,
          { code: error?.code || 'PIPELINE_FAILED' },
        );
      }
      const failed = meetingStore.patchMeeting(meetingId, { status: 'failed' });
      setJob(meetingId, { step, stage: step, progress: 0, error: msg });
      if (failed) onMeetingUpdated(failed);
      throw error;
    } finally {
      running.delete(meetingId);
    }
  }

  function dismissJob(meetingId) {
    if (!meetingId || !jobs.has(meetingId)) return false;
    jobs.delete(meetingId);
    waitingOpts.delete(meetingId);
    resumeAfterPush.delete(meetingId);
    onJobChange(listJobs());
    return true;
  }

  /** 照等待前的参数续跑：重新分离的场景和人数、用户给过的覆盖许可（连同当时的纪要版本）都保留。 */
  function resumeWaiting(meetingId) {
    const opts = waitingOpts.get(meetingId) || {};
    setJob(meetingId, null);
    void run(meetingId, opts).catch(() => {});
  }

  function resumeWaitingModelsJobs() {
    const waiting = [];
    for (const job of listJobs()) {
      if (job.step !== 'models') continue;
      if (pushing.has(job.meetingId)) {
        resumeAfterPush.add(job.meetingId);
        continue;
      }
      waiting.push(job.meetingId);
      resumeWaiting(job.meetingId);
    }
    return waiting;
  }

  /** 已经在跑的会议不清进度、不重复启动；调用方应先用 isBusy 判断并提示用户。 */
  function restart(meetingId, opts) {
    if (running.has(meetingId)) return Promise.resolve(meetingStore.getMeeting(meetingId, { includeTranscript: true }));
    setJob(meetingId, null);
    return run(meetingId, opts);
  }

  return {
    listJobs,
    getJob: (meetingId) => jobs.get(meetingId) || null,
    isRunning,
    isPushing: (meetingId) => pushing.has(meetingId),
    isBusy,
    assertCanRegenerate,
    beginPush,
    dismissJob,
    resumeWaitingModelsJobs,
    loadDirectory,
    start: (meetingId, opts) => run(meetingId, opts),
    retry: (meetingId, opts) => restart(meetingId, opts),
    rediarize: (meetingId, hints, opts = {}) => restart(meetingId, { ...opts, hints }),
    regenerateMinutes: (meetingId, opts = {}) => restart(meetingId, { ...opts, regenerateOnly: true }),
  };
}

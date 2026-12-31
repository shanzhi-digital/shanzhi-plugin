import { DeepSeekProvider, runPipeline, titleSimilarity } from './lib/minutes-engine.mjs';
import { ApiError, defaultApiClient, safeErrorMessage } from './api-client.js';
import { ModelsMissingError } from './transcriber-manager.js';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expectedOwner, ownerFor, matchesOwner, ownsMeeting } from './accounts.js';
import { directoryCacheKey, isDefaultMeetingTitle, manualEditsRevision } from './meeting-store.js';

// 录后全自动处理流水线（完整移植自 apps/desktop/src/lib/process.ts）：
// 本机转写（VAD / 说话人分离 / SenseVoice）→ 声纹自动认人 → 通讯录 & 飞书日历参会人 →
// DeepSeek 确定性纪要与待办提取（@echomind/minutes-engine）→ 落盘待确认 → 触发知识库同步。

export const STAGE_LABEL = Object.freeze({
  auth: '等待连接会议所属的飞书账户',
  binary: '等待安装本机转写组件',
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
  stagedVoiceprintManager = null,
  knowledgeSync,
  paths,
  apiClient = defaultApiClient,
  createProvider = null,
  isRecordingMeeting = () => false,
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
  const retryOptions = new Map();
  const resumeAfterPush = new Set();

  function assertNotRecording(meetingId) {
    if (isRecordingMeeting(meetingId)) {
      throw new ApiError('正在录音，请先结束录音再处理这场会议。', { code: 'RECORDING_ACTIVE' });
    }
  }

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
    assertNotRecording(meetingId);
    if (running.has(meetingId) || pushing.has(meetingId)) throw busyError();
    const job = jobs.get(meetingId);
    const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: true });
    if (['binary', 'models'].includes(meeting?.pendingProcess?.reason || (job && !job.error && job.step))) {
      throw new ApiError('这场会议正在等待转写组件或语音模型，安装完成后会自动继续。', {
        code: 'MEETING_BUSY',
      });
    }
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
      if (resumeAfterPush.delete(meetingId)) resumeWaiting(meetingId);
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
        ...(job.code ? { code: job.code } : {}),
        ...(job.error ? { error: job.error } : {}),
      });
    }
    onJobChange(listJobs());
  }

  function listJobs() {
    return [...jobs.values()];
  }

  function requireBackend(res) {
    if (!res.ok) throw new ApiError(res.authRequired?.message || '请重新连接会议所属的飞书账户。', {
      code: res.mismatch ? 'ACCOUNT_MISMATCH' : 'UNAUTHORIZED',
    });
    return res;
  }

  function checkOwner(meeting, active) {
    if (!ownsMeeting(meeting, active.account, active.cfg.serverUrl)) {
      throw new ApiError('该会议属于其他账户，请切换回原账户。', { code: 'ACCOUNT_MISMATCH' });
    }
  }

  async function loadDirectory(forceRefresh = false, signal, owner = null) {
    const active = await accounts.getActiveBackend(expectedOwner(owner));
    if (!active.ok && !owner) return [];
    requireBackend(active);
    const bound = owner || ownerFor(active.account, active.cfg.serverUrl);
    checkOwner({ owner: bound }, active);
    const accountKey = directoryCacheKey(bound);
    if (!accountKey) return [];
    const cached = !forceRefresh && meetingStore.loadDirectoryCache({ accountKey });
    if (cached) return cached.people;
    try {
      const res = await accounts.runBackend((cfg) => apiClient.getDirectory(cfg, { refresh: forceRefresh }, { signal }), expectedOwner(bound));
      requireBackend(res);
      if (Array.isArray(res.value)) {
        meetingStore.saveDirectoryCache(res.value, { accountKey });
        checkOwner({ owner: bound }, requireBackend(await accounts.getActiveBackend(expectedOwner(bound))));
        return res.value;
      }
    } catch (error) {
      if (['ACCOUNT_MISMATCH', 'UNAUTHORIZED', 'CANCELLED'].includes(error.code)) throw error;
    }
    checkOwner({ owner: bound }, requireBackend(await accounts.getActiveBackend(expectedOwner(bound))));
    return meetingStore.loadDirectoryCache({ allowStale: true, accountKey })?.people || [];
  }

  async function lookupCalendarAttendees(meeting, signal) {
    if (!meeting?.startedAt) return null;
    const startMs = Date.parse(meeting.startedAt);
    if (Number.isNaN(startMs)) return null;
    const endIso = new Date(startMs + Math.max(60_000, Number(meeting.durationMs) || 0)).toISOString();
    try {
      const res = await accounts.runBackend((cfg) =>
        apiClient.getCalendarAttendees(cfg, { start: meeting.startedAt, end: endIso }, { signal }),
        expectedOwner(meeting.owner),
      );
      requireBackend(res);
      if (!res.value) return null;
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
    } catch (error) {
      if (['ACCOUNT_MISMATCH', 'UNAUTHORIZED', 'CANCELLED'].includes(error.code)) throw error;
      return null;
    }
  }

  function buildProxiedProvider(cfg, model, owner, authAbort) {
    if (typeof createProvider === 'function') {
      return createProvider({ cfg, model, apiClient });
    }
    const proxiedFetch = async (_url, init) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body || {});
      const response = await accounts.runBackend(
        (current) => apiClient.proxyLlmChat(current, body, { signal: init?.signal }), expectedOwner(owner),
      );
      if (!response.ok) {
        try { requireBackend(response); } catch (error) { authAbort.abort(error); throw error; }
      }
      const reply = response.value;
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

  function pendingFor(reason, mode, hints, overwriteEdits, consentRevision) {
    return {
      reason, mode, scene: hints?.scene || null, speakers: hints?.speakers ?? null,
      overwriteEdits: Boolean(overwriteEdits), consentRevision: consentRevision ?? '', updatedAt: new Date(now()).toISOString(),
    };
  }

  function markWaiting(meetingId, pendingProcess, error) {
    const step = pendingProcess.reason;
    const waiting = meetingStore.patchMeeting(meetingId, { status: 'waiting_' + step, pendingProcess });
    setJob(meetingId, { step, code: error?.code, error: step === 'auth' ? safeErrorMessage(error, STAGE_LABEL.auth) : null });
    onMeetingUpdated(waiting);
    return waiting;
  }

  async function run(meetingId, { hints = null, regenerateOnly = false, overwriteEdits = false, consentRevision, signal } = {}) {
    assertNotRecording(meetingId);
    if (running.has(meetingId)) return meetingStore.getMeeting(meetingId);
    if (pushing.has(meetingId)) throw busyError();
    const before = meetingStore.getMeeting(meetingId);
    if (!before) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
    const revision = manualEditsRevision(before);
    const consentMatches = consentRevision === revision || (!before.todosEditedAt && consentRevision === undefined);
    if ((before.minutes?.editedAt || before.todosEditedAt) && !(overwriteEdits === true && consentMatches)) {
      throw new ApiError('该会议的纪要或待办人工修订过，请先确认是否覆盖修订。', { code: 'MINUTES_EDITED' });
    }
    const needTranscribe = !regenerateOnly && (!before.transcript?.segments?.length || Boolean(hints));
    const staging = needTranscribe && Boolean(before.minutes || before.transcript);
    const mode = staging ? 'rediarize' : needTranscribe ? 'full' : 'minutes_only';
    const authAbort = new AbortController();
    let stageFile;
    let step = 'transcribe';
    let transcribed = false;
    running.add(meetingId);
    try {
      let meeting = before;
      const initial = await accounts.getActiveBackend(expectedOwner(before.owner));
      if (initial.ok) {
        checkOwner(before, initial);
        if (!before.owner) {
          meeting = meetingStore.patchMeeting(meetingId, { owner: ownerFor(initial.account, initial.cfg.serverUrl) });
          checkOwner(meeting, initial);
        }
      } else if (initial.mismatch && (!needTranscribe || !accounts.currentOwner || accounts.currentOwner())) {
        requireBackend(initial);
      }
      const meOpenId = meeting.owner?.openId || meeting.recorderId || '';
      if (!staging) meeting = meetingStore.patchMeeting(meetingId, { status: 'transcribing' });
      onMeetingUpdated(meeting);
      if (needTranscribe) {
        const models = await transcriberManager.checkModels(signal);
        if (models?.ready !== true) throw new ModelsMissingError();
        setJob(meetingId, { step, stage: 'prepare' });
        const dir = paths.resolveMeetingDir(meetingId, { mustExist: true });
        if (staging) stageFile = join(dir, 'transcript.staging.json');
        const transcript = await transcriberManager.transcribe(meetingId, dir, {
          scene: hints?.scene, speakers: hints?.speakers, staging, signal,
          onProgress: ({ stage, progress }) => setJob(meetingId, { step, stage, progress }),
        });
        if (!transcript?.segments?.length) throw new ApiError('录音里没有识别到说话声，请检查录音权限。', { code: 'EMPTY_TRANSCRIPT' });
        transcribed = true;
        meeting = staging ? { ...meeting, transcript } : meetingStore.patchMeeting(meetingId, { transcript });
      }

      if (!meeting.transcript?.segments?.length) throw new ApiError('这场会议还没有逐字稿。', { code: 'NO_TRANSCRIPT' });
      const backend = requireBackend(await accounts.getActiveBackend(expectedOwner(meeting.owner)));
      checkOwner(meeting, backend);
      const owner = meeting.owner || ownerFor(backend.account, backend.cfg.serverUrl);
      const recorderId = meOpenId || owner.openId;
      if (!meeting.owner || !meeting.recorderId) {
        const saved = meetingStore.patchMeeting(meetingId, {
          owner, recorderId, participantIds: [...new Set([recorderId, ...(meeting.participantIds || [])])],
        });
        checkOwner(saved, backend);
        meeting = { ...saved, transcript: meeting.transcript };
      }
      let transcript = claimMicSpeaker(meeting.transcript, recorderId);
      const people = await loadDirectory(false, signal, owner);
      const voiceMatcher = staging ? stagedVoiceprintManager : voiceprintManager;
      if (transcribed && voiceMatcher) {
        setJob(meetingId, { step, stage: 'voices', progress: 0.5 });
        const match = () => voiceMatcher.matchMeetingVoices(meetingId, { signal, ...expectedOwner(owner) });
        try {
          const matches = await (accounts.withOwner ? accounts.withOwner(owner, match) : match());
          transcript = applyVoiceprintMatches(transcript, matches, people);
        } catch (error) {
          if (['ACCOUNT_MISMATCH', 'UNAUTHORIZED', 'CANCELLED'].includes(error.code)) throw error;
        }
      }
      meeting = { ...meeting, transcript };
      step = 'minutes';
      setJob(meetingId, { step, stage: 'attendees', progress: 0.3 });
      const calendar = await lookupCalendarAttendees(meeting, signal);
      const titled = !isDefaultMeetingTitle(meeting) ? meeting.title : (calendar?.eventTitle || '');
      if (calendar) meeting = { ...meeting, participantIds: calendar.participantIds, ...(titled ? { title: titled } : {}) };
      const llmRes = requireBackend(await accounts.runBackend((cfg) => apiClient.getLlmStatus(cfg, { signal }), expectedOwner(owner)));
      if (!llmRes.value?.configured) {
        throw new ApiError('EchoMind 服务端尚未配置 DeepSeek 模型密钥，请联系管理员。', { code: 'LLM_NOT_CONFIGURED' });
      }
      checkOwner(meeting, requireBackend(await accounts.getActiveBackend(expectedOwner(owner))));
      const provider = buildProxiedProvider(backend.cfg, llmRes.value.model, owner, authAbort);
      let doneSteps = 0;
      const result = await runPipeline(meeting, {
        provider, directory: people,
        signal: signal ? AbortSignal.any([signal, authAbort.signal]) : authAbort.signal,
        onProgress: (stage, state) => {
          if (state === 'done') doneSteps += 1;
          setJob(meetingId, { step, stage, progress: doneSteps / 3 });
        },
      });
      if (authAbort.signal.aborted) throw authAbort.signal.reason;
      checkOwner(meeting, requireBackend(await accounts.getActiveBackend(expectedOwner(owner))));
      const batch = now().toString(36);
      const fresh = (result.todos || []).map((t) => ({
        ...t,
        id: `${meetingId}.${batch}.${t.id}`,
      }));
      // 等模型期间别的入口可能改过这场会议（关知识库同步、改说话人……）：以磁盘上的最新版本为底，
      // 只写流水线负责的标题、状态、纪要和待办。
      const latest = meetingStore.getMeeting(meetingId, { includeTranscript: true }) || meeting;
      if ((latest.minutes?.editedAt && latest.minutes.editedAt !== before.minutes?.editedAt)
        || latest.todosEditedAt !== before.todosEditedAt) {
        throw new ApiError('处理期间纪要或待办被人工修订过，这次生成的结果没有覆盖它。', { code: 'MINUTES_EDITED' });
      }
      // 重新生成或重新分离时保住已推送飞书的待办，避免同一件事在飞书里再建一遍；
      // 逐字稿重新转写过的，把保留待办的旧出处按时间换算到新句子。
      const todos = keepPushedTodos(latest.todos, fresh, {
        remapEvidence: transcribed
          ? evidenceRemapper(before.transcript?.segments, transcript.segments)
          : null,
        remapOwnerSpeaker: transcribed
          ? ownerSpeakerRemapper(before.transcript?.segments, transcript.segments)
          : null,
        speakersComparable: !transcribed,
      });

      const finalTitle = titled || result.minutes?.title || latest.title;
      meeting = meetingStore.saveMeeting({
        ...latest,
        title: finalTitle,
        participantIds: meeting.participantIds,
        transcript,
        pendingProcess: null,
        status: statusForTodos(todos),
        minutes: result.minutes,
        todos,
        todosEditedAt: null,
      });

      retryOptions.delete(meetingId);
      setJob(meetingId, null);
      onMeetingUpdated(meeting);
      if (knowledgeSync) knowledgeSync.scheduleSync(meetingId);
      return meeting;
    } catch (caught) {
      const error = authAbort.signal.reason || caught;
      let reason;
      if (['BINARY_MISSING', 'UNSUPPORTED_PLATFORM'].includes(error.code)) reason = 'binary';
      if (error instanceof ModelsMissingError || ['MODELS_MISSING', 'MODELS_INCOMPLETE'].includes(error.code)) reason = 'models';
      if (['ACCOUNT_MISMATCH', 'UNAUTHORIZED', 'FEISHU_UNAUTHORIZED'].includes(error.code)) reason = 'auth';
      if (reason) {
        const resumeMode = transcribed && !staging ? 'minutes_only' : mode;
        return markWaiting(meetingId, pendingFor(reason, resumeMode, hints, overwriteEdits, revision), error);
      }
      retryOptions.set(meetingId, {
        hints: transcribed && !staging ? null : hints,
        regenerateOnly: regenerateOnly || (transcribed && !staging), overwriteEdits, consentRevision: revision,
      });
      const failed = meetingStore.patchMeeting(meetingId, {
        status: staging || before.minutes ? before.status : 'failed',
        pendingProcess: staging || before.minutes ? before.pendingProcess || null : null,
      });
      setJob(meetingId, { step, error: safeErrorMessage(error, '处理会议失败，请重试。'), code: error.code || 'PIPELINE_FAILED' });
      if (failed) onMeetingUpdated(failed);
      throw error;
    } finally {
      running.delete(meetingId);
      if (stageFile) {
        try { rmSync(stageFile, { force: true }); } catch {}
      }
    }
  }

  function dismissJob(meetingId) {
    if (running.has(meetingId)) return false;
    retryOptions.delete(meetingId);
    if (!jobs.delete(meetingId)) return false;
    onJobChange(listJobs());
    return true;
  }

  function optionsFor(meetingId) {
    const pending = meetingStore.getMeeting(meetingId, { includeTranscript: false })?.pendingProcess;
    if (!pending) return retryOptions.get(meetingId) || {};
    const { mode, scene, speakers, overwriteEdits, consentRevision } = pending;
    return {
      hints: mode === 'minutes_only' ? null : { scene, speakers },
      regenerateOnly: mode === 'minutes_only', overwriteEdits, consentRevision,
    };
  }

  function restorePendingJobs(meetingId) {
    const restored = [];
    const records = meetingId ? [meetingStore.getMeeting(meetingId, { includeTranscript: false })] : meetingStore.listAllMeetings();
    for (const meeting of records) {
      if (!meeting) continue;
      const step = meeting.pendingProcess?.reason;
      if (!step || running.has(meeting.id)) continue;
      setJob(meeting.id, { step });
      restored.push(meeting.id);
    }
    return restored;
  }

  function resumeWaiting(meetingId) {
    const opts = optionsFor(meetingId);
    setJob(meetingId, null);
    void run(meetingId, opts).catch((error) => {
      if (!jobs.get(meetingId)?.error) setJob(meetingId, { step: 'prepare', error: safeErrorMessage(error), code: error.code });
    });
  }

  function resumeWaitingJobs(reason) {
    const waiting = [];
    for (const meeting of meetingStore.listAllMeetings()) {
      if (meeting.pendingProcess?.reason !== reason || running.has(meeting.id)) continue;
      if (reason === 'auth' && accounts.currentOwner) {
        const owner = accounts.currentOwner();
        if (!owner || !matchesOwner(meeting, owner)) continue;
      }
      if (pushing.has(meeting.id)) {
        resumeAfterPush.add(meeting.id);
        continue;
      }
      waiting.push(meeting.id);
      resumeWaiting(meeting.id);
    }
    return waiting;
  }

  function restart(meetingId, opts) {
    if (running.has(meetingId)) return Promise.resolve(meetingStore.getMeeting(meetingId));
    setJob(meetingId, null);
    return run(meetingId, opts);
  }

  return {
    listJobs,
    getJob: (meetingId) => jobs.get(meetingId) || null,
    isRunning,
    isPushing: (meetingId) => pushing.has(meetingId),
    isBusy,
    assertNotRecording,
    assertCanRegenerate,
    beginPush,
    dismissJob,
    restorePendingJobs,
    resumeWaitingJobs,
    resumeWaitingModelsJobs: () => resumeWaitingJobs('models'),
    loadDirectory,
    start: (meetingId, opts) => run(meetingId, opts),
    retry: (meetingId, opts) => restart(meetingId, { ...optionsFor(meetingId), ...opts }),
    rediarize: (meetingId, hints, opts = {}) => restart(meetingId, { ...opts, hints }),
    regenerateMinutes: (meetingId, opts = {}) => restart(meetingId, { ...opts, regenerateOnly: true }),
  };
}

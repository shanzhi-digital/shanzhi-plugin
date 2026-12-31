import { copyFileSync, existsSync, lstatSync, rmSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { dateParts, dayLabel, timeOfDay } from './lib/minutes-engine.mjs';
import { validMeetingId } from './workspace-paths.js';
import { ApiError } from './api-client.js';

// 本地会议仓储（recordings/<meetingId>/meeting.json + transcript.json）与离线逐字稿检索。
// 与 EchoMind 桌面端磁盘格式 100% 兼容，支持跨工作区扫描与原子写入。

const DIRECTORY_TTL_MS = 12 * 3600 * 1000;
export const MAX_SEARCH_MATCHES = 30;
export const MAX_SEARCH_CHARS = 12_000;
/** 按出处翻页时，目标句前面最多留几句上下文。 */
const TRANSCRIPT_CONTEXT_BEFORE = 20;
/** 只防异常数据撑爆文件；给模型和界面看的条数在展示时另行限制。 */
const MAX_MARKS = 5000;

const MINUTES_LIMITS = Object.freeze({
  title: 200,
  text: 20_000,
  point: 5000,
  points: 200,
  evidence: 100,
});
const SEGMENT_ID = /^seg-[A-Za-z0-9_-]{1,40}$/u;

/**
 * 录音时打的重点标记统一成毫秒数（录音时间轴，和逐字稿 start/end 同一条轴）。
 * 录音进程写的是 `{ atMs }`，会议记录里存纯数字；两种都认。
 */
export function normalizeMarks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = new Set();
  for (const item of raw) {
    const value = typeof item === 'number' ? item : Number(item?.atMs);
    if (Number.isFinite(value) && value >= 0) out.add(Math.round(value));
    if (out.size >= MAX_MARKS) break;
  }
  return [...out].sort((a, b) => a - b);
}

/** 某个时刻落在哪一句：先找正在说的那句，没有就取这个时刻前最近开口的一句。 */
export function segmentAtMs(segments, atMs) {
  let before = null;
  for (const seg of segments) {
    const start = Number(seg?.start);
    const end = Number(seg?.end);
    if (!Number.isFinite(start)) continue;
    if (atMs >= start && Number.isFinite(end) && atMs <= end) return seg;
    if (start <= atMs && (!before || start > Number(before.start))) before = seg;
  }
  return before || segments[0] || null;
}

/** 每个重点标记对应的那句话（会后定位用）。只要其中一段时用 offset / limit，只为这一段找句子。 */
export function describeMarks(meeting, { offset = 0, limit = Infinity } = {}) {
  const marks = normalizeMarks(meeting?.marks).slice(offset, offset + limit);
  const segments = Array.isArray(meeting?.transcript?.segments) ? meeting.transcript.segments : [];
  return marks.map((atMs) => {
    const seg = segments.length ? segmentAtMs(segments, atMs) : null;
    return {
      atMs,
      segmentId: seg?.id || null,
      speakerId: seg?.speakerId || null,
      text: seg ? String(seg.text || '') : '',
    };
  });
}

function cleanLine(value, max) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
}

function cleanBlock(value, max) {
  return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, max);
}

function invalidEdit(message) {
  return new ApiError(message, { code: 'INVALID_REQUEST' });
}

function requireText(value, label) {
  if (typeof value !== 'string') throw invalidEdit(`${label}必须是文字。`);
  return value;
}

/** 人工修订的文字：超过上限直接报错（不悄悄截断后提示保存成功），用户能看到是哪一项、多长。 */
function editText(value, label, max, clean) {
  const text = clean(requireText(value, label), Infinity);
  // 按字符（码点）数，不按 UTF-16 单元：生僻字（如「𠮷」）也只算一个字。
  const length = [...text].length;
  if (length > max) throw invalidEdit(`${label}太长了（${length} 字），最多 ${max} 字，请精简后再保存。`);
  return text;
}

const POINT_KEYS = Object.freeze(['conclusions', 'decisions', 'openQuestions']);

/**
 * 纪要版本号：生成时间 + 最后一次人工修订时间 + 正文指纹（说话人改名不写修订时间）。前端编辑时带上打开编辑器那一刻的版本，
 * 保存时对不上就说明这期间纪要被重新生成或在别处改过，拒绝保存，避免用旧草稿盖掉新内容。
 */
export function minutesRevision(minutes) {
  if (!minutes || typeof minutes !== 'object') return '';
  const body = ['title', 'overview', 'chapters', ...POINT_KEYS];
  const hash = listRevision(body, (key) => JSON.stringify(minutes[key]));
  return `${minutes.generation?.generatedAt || ''}|${minutes.editedAt || ''}|${hash}`;
}

export function manualEditsRevision(meeting) {
  let revision = minutesRevision(meeting?.minutes);
  if (revision && meeting.title !== meeting.minutes.title) {
    revision += '|title:' + listRevision([meeting.title], JSON.stringify);
  }
  return meeting?.todosEditedAt ? `${revision}|todos:${meeting.todosEditedAt}` : revision;
}

/** 按行计算 FNV-1a 指纹，避免拼出整场逐字稿。 */
function listRevision(list, lineOf) {
  let hash = 0x811c9dc5;
  for (const item of list) {
    const text = lineOf(item) + '\n';
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `${list.length}-${hash.toString(16)}`;
}

/** 逐字稿版本号：句子编号、起止、说话人和正文的指纹。重新转写或分离后会变，前端据此判断已加载的分页能不能接着拼。 */
export function transcriptRevision(transcript) {
  const segments = Array.isArray(transcript?.segments) ? transcript.segments : [];
  return listRevision(segments, (seg) => `${seg?.id}|${seg?.start}|${seg?.end}|${seg?.speakerId}|${seg?.text ?? ''}`);
}

const TODO_FIELDS = [
  'title', 'detail', 'ownerPersonId', 'ownerMention', 'external', 'due', 'dueText', 'status', 'feishuTaskId', 'feishuTaskUrl',
];

export function todosRevision(todos) {
  const list = Array.isArray(todos) ? todos : [];
  // 分别编码各字段，标题和说明里的竖线、换行也能和分隔符区分开。
  return listRevision(list, (t) => [t?.id, ...TODO_FIELDS.map((key) => t?.[key]), t?.editedAt]
    .map((value) => JSON.stringify(value)).join('|'));
}

function todoDue(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
  }
  throw invalidEdit('待办截止日期必须是有效的公历日期（YYYY-MM-DD），也可以留空。');
}

function editDraftTodo(edit, original, editedAt) {
  const title = editText(edit.title, '待办标题', 500, cleanLine);
  if (!title) throw invalidEdit('待办标题不能为空。');
  const {
    detail: rawDetail = original?.detail,
    external = original?.external ?? false,
    ownerPersonId: rawOwner = original?.external ? null : original?.ownerPersonId ?? null,
    due: rawDue = original?.due,
  } = edit;
  const detail = editText(rawDetail ?? '', '待办补充说明', 5000, cleanBlock);
  if (typeof external !== 'boolean') throw invalidEdit('待办的外部跟进标记必须是布尔值。');
  // 已匹配的外部联系人只能从原记录继承，改称呼后解除原关联。
  let ownerPersonId = external ? (original?.external ? original.ownerPersonId ?? null : null)
    : rawOwner === null ? null : editText(rawOwner, '负责人编号', 128, (s) => s.trim());
  if (ownerPersonId === '') throw invalidEdit('负责人编号不能为空，请选择通讯录成员或待定。');
  const changedAssignment = ownerPersonId !== (original?.ownerPersonId ?? null) || external !== Boolean(original?.external);
  const mention = edit.ownerMention === undefined && !changedAssignment ? original?.ownerMention : edit.ownerMention;
  const ownerMention = editText(mention ?? '', '负责人称呼', 100, cleanLine) || null;
  const mentionChanged = ownerMention !== (original?.ownerMention ?? null);
  if (external && mentionChanged) ownerPersonId = null;
  const ownerChanged = changedAssignment || mentionChanged;
  const due = todoDue(rawDue);
  const dueChanged = due !== (original?.due || null);

  // 仅采用表单可编辑字段。出处、推送状态和 sourceTitle 等信息只能来自本机原记录。
  const todo = original ? { ...original } : {
    id: 'todo-' + randomUUID().slice(0, 12), manual: true, evidence: [], status: 'draft', ownerSpeakerId: null,
  };
  if (original && !original.feishuTaskId && !original.manual && title !== original.title) {
    todo.sourceTitle = original.sourceTitle || original.title;
  }
  Object.assign(todo, { title, ownerPersonId, ownerMention, external, due, dueText: dueChanged ? null : original?.dueText ?? null });
  if (detail) todo.detail = detail;
  else delete todo.detail;
  if (!original || ownerChanged) {
    const assigned = Boolean(ownerPersonId || external);
    todo.ownerBasis = assigned ? 'assigned' : 'unresolved';
    todo.ownerConfidence = assigned ? 1 : 0;
    if (!assigned) todo.ownerSpeakerId = null;
  }
  if (!original || ownerChanged || dueChanged || title !== original.title || detail !== (original.detail || '')) {
    todo.editedAt = editedAt;
  }
  return todo;
}

/** 全量替换待办列表。已推送的条目逐项核对、原样保留，其余条目只允许编辑本地草稿。 */
export function applyTodosEdit(meeting, nextTodos, editedAt, baseRevision) {
  if (!Array.isArray(nextTodos) || nextTodos.length > 200) throw invalidEdit('待办必须是列表，最多 200 条。');
  const current = Array.isArray(meeting.todos) ? meeting.todos : [];
  if (baseRevision != null && baseRevision !== todosRevision(current)) {
    throw new ApiError('待办在你编辑期间更新过，请先复制修改内容，关闭编辑并刷新后再试。', { code: 'TODOS_CHANGED' });
  }
  const remaining = new Map(current.map((t) => [t.id, t]));
  const protectedMessage = '已推送到飞书的待办不可在本地删除或修改。';
  const todos = [];
  for (const edit of nextTodos) {
    if (!edit || typeof edit !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(edit))) {
      throw invalidEdit('待办条目的格式不对。');
    }
    let original;
    if (Object.hasOwn(edit, 'id')) {
      original = remaining.get(edit.id);
      if (typeof edit.id !== 'string' || !original) throw invalidEdit('待办编号不存在或重复，请刷新会议详情后再修改。');
      remaining.delete(edit.id);
    }
    if (original?.feishuTaskId) {
      if (TODO_FIELDS.some((key) => edit[key] !== original[key])) throw invalidEdit(protectedMessage);
      todos.push(original);
    } else {
      todos.push(editDraftTodo(edit, original, editedAt));
    }
  }
  for (const todo of remaining.values()) {
    if (todo.feishuTaskId) throw invalidEdit(protectedMessage);
  }
  let status = meeting.status;
  if (['review', 'ready', 'pushed'].includes(status)) {
    if (todos.some((t) => !t.feishuTaskId)) status = 'review';
    else if (todos.length) status = 'pushed';
    else if (meeting.minutes) status = 'ready';
  }
  return { todos, status };
}

/**
 * 把人工修订合进纪要：可改会议标题、概要、各议题的标题和摘要（议题的起止时间不动）、
 * 结论、决定和待议问题（可增删，原话出处只保留这场会议里真实存在的句子编号）。
 * 只改传了的部分，并记下 editedAt，供重新生成前提醒“会覆盖手工修订”。
 * 传了 baseRevision 且和当前纪要版本不一致时拒绝（MINUTES_CHANGED）。
 */
export function applyMinutesEdit(meeting, patch, editedAt, baseRevision) {
  const current = meeting?.minutes;
  if (!current) {
    throw new ApiError('这场会议还没有生成纪要，暂时不能修订。', { code: 'NO_MINUTES' });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalidEdit('纪要修订内容的格式不对。');
  }
  if (baseRevision !== undefined && baseRevision !== null && baseRevision !== manualEditsRevision(meeting)) {
    throw new ApiError('这场会议的纪要在你编辑期间更新过，请关闭编辑器、刷新后再修改。', { code: 'MINUTES_CHANGED' });
  }
  // 能引用的句子：有逐字稿时只认逐字稿里真实存在的编号；只剩纪要的旧会议只认纪要里原有的编号。
  const segmentIds = (Array.isArray(meeting.transcript?.segments) ? meeting.transcript.segments : []).map((s) => s?.id);
  const known = new Set(
    segmentIds.length > 0
      ? segmentIds
      : POINT_KEYS.flatMap((key) => (Array.isArray(current[key]) ? current[key] : []).flatMap((p) => (Array.isArray(p?.evidence) ? p.evidence : []))),
  );
  const cleanEvidence = (raw) => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw invalidEdit('原话出处的格式不对。');
    const ids = raw.filter((id) => typeof id === 'string' && SEGMENT_ID.test(id) && known.has(id));
    return [...new Set(ids)].slice(0, MINUTES_LIMITS.evidence);
  };

  const next = { ...current };
  let title = meeting.title;
  if (patch.title !== undefined) {
    title = editText(patch.title, '会议标题', MINUTES_LIMITS.title, cleanLine);
    if (!title) throw invalidEdit('会议标题不能为空。');
  }
  if (patch.overview !== undefined) {
    const overview = editText(patch.overview, '会议概要', MINUTES_LIMITS.text, cleanBlock);
    if (!overview) throw invalidEdit('会议概要不能为空。');
    next.overview = overview;
  }
  if (patch.chapters !== undefined) {
    if (!Array.isArray(patch.chapters)) throw invalidEdit('议题修订内容的格式不对。');
    const edits = new Map();
    for (const c of patch.chapters) {
      if (!c || typeof c !== 'object' || typeof c.id !== 'string') throw invalidEdit('议题修订内容的格式不对。');
      edits.set(c.id, c);
    }
    next.chapters = (Array.isArray(current.chapters) ? current.chapters : []).map((ch) => {
      const edit = edits.get(ch.id);
      if (!edit) return ch;
      const chapterTitle = edit.title === undefined
        ? ch.title
        : editText(edit.title, '议题标题', MINUTES_LIMITS.title, cleanLine);
      if (!chapterTitle) throw invalidEdit('议题标题不能为空。');
      const summary = edit.summary === undefined
        ? ch.summary
        : editText(edit.summary, '议题小结', MINUTES_LIMITS.text, cleanBlock);
      return { ...ch, title: chapterTitle, summary };
    });
  }
  for (const key of POINT_KEYS) {
    if (patch[key] === undefined) continue;
    if (!Array.isArray(patch[key])) throw invalidEdit('纪要修订内容的格式不对。');
    if (patch[key].length > MINUTES_LIMITS.points) throw invalidEdit('单项条目太多，请精简后再保存。');
    next[key] = patch[key]
      .map((p) => {
        if (!p || typeof p !== 'object' || Array.isArray(p)) throw invalidEdit('纪要条目的格式不对。');
        return {
          text: editText(p.text, '纪要条目', MINUTES_LIMITS.point, cleanBlock),
          evidence: cleanEvidence(p.evidence),
        };
      })
      .filter((p) => p.text);
  }
  next.editedAt = editedAt;
  return { minutes: next, title };
}

function writeAtomicJson(filePath, value, mode = 0o644) {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode });
    renameSync(tmp, filePath);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function parseTimestamp(iso) {
  if (typeof iso !== 'string' || !iso.trim()) return 0;
  const raw = iso.trim();
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(raw);
  const ms = Date.parse(hasOffset ? raw : `${raw}+08:00`);
  return Number.isNaN(ms) ? 0 : ms;
}

export function defaultMeetingTitle(startedAt) {
  try {
    const d = dateParts(startedAt);
    return `新会议 ${d.month}月${d.day}日 ${String(d.hour).padStart(2, '0')}:${String(d.minute).padStart(2, '0')}`;
  } catch {
    return '新会议';
  }
}

export function isDefaultMeetingTitle(meeting) {
  if (!meeting || !meeting.title) return true;
  return meeting.title === defaultMeetingTitle(meeting.startedAt);
}

/** 构造飞书任务请求体（与 EchoMind desktop/src/lib/push.ts 保持一致）。 */
export function buildFeishuTaskPayload(todo, meeting, meOpenId, nameOf) {
  const segments = meeting?.transcript?.segments || [];
  const evidenceSet = new Set(Array.isArray(todo.evidence) ? todo.evidence : []);
  const quotes = segments
    .filter((s) => evidenceSet.has(s.id))
    .slice(0, 2)
    .map((s) => `“${s.text.length > 120 ? `${s.text.slice(0, 120)}…` : s.text}”`);

  const lines = [
    todo.detail || null,
    todo.external ? `对方：${nameOf(todo.ownerPersonId) || todo.ownerMention || '外部联系人'}` : null,
    `来自会议「${meeting.title}」· ${dayLabel(meeting.startedAt)} ${timeOfDay(meeting.startedAt)}`,
    quotes.length ? `会上原话：\n${quotes.join('\n')}` : null,
    '由 EchoMind 整理',
  ];

  return {
    title: todo.external ? `跟进：${todo.title}` : todo.title,
    description: lines.filter(Boolean).join('\n'),
    due: todo.due || null,
    assigneeId: todo.external || !todo.ownerPersonId ? meOpenId : todo.ownerPersonId,
  };
}

export function directoryCacheKey(owner) {
  return owner?.accountId && owner.serverOrigin ? owner.serverOrigin + '|' + owner.accountId : '';
}

/** 只同步结构化正文和本地待办。原话、出处、手工修订时间和已推送的任务保持原样。 */
export function syncSpeakerNameInMeeting(meeting, { speakerId, oldLabel, oldPersonName, oldPersonId, otherPersonNames = [], newLabel, personId }) {
  if (!newLabel) return meeting;
  const others = (meeting.transcript?.speakers || []).filter((sp) => sp.id !== speakerId)
    .map((sp) => sp.label).concat(otherPersonNames).map((name) => String(name || '').trim()).filter(Boolean);
  const label = String(oldLabel || '').trim();
  const patterns = new Set();
  const chinese = /^说话人\s*(\d+)$/u;
  const english = /^Speaker\s*(\d+)$/iu;
  const idNumber = /^(?:S_?|sp|spk_?|speaker_?)(\d+)$/iu.exec(speakerId)?.[1];
  // 旧版曾经只改了说话人标签，正文还可能留着编号。另一个人占用该编号时不能推断。
  for (const n of [chinese.exec(label)?.[1], idNumber]) {
    if (n && !others.some((name) => chinese.exec(name)?.[1] === n)) {
      patterns.add('说话人\\s*' + n + '(?!\\p{Nd})');
    }
  }
  const englishId = /^(?:speaker_?|S_)(\d+)$/iu.exec(speakerId)?.[1];
  for (const n of [english.exec(label)?.[1], englishId]) {
    if (n && !others.some((name) => english.exec(name)?.[1] === n)) {
      patterns.add('\\b[Ss][Pp][Ee][Aa][Kk][Ee][Rr]\\s*' + n + '(?!\\p{Nd})');
    }
  }
  const numberedMention = patterns.size && new RegExp('^(?:' + [...patterns].join('|') + ')$', 'u');
  const previous = [label, String(oldPersonName || '').trim()].sort((a, b) => b.length - a.length);
  const aliases = new Set();
  for (const name of previous) {
    if (!name || chinese.test(name) || english.test(name)) continue;
    if (others.some((other) => name.includes(other) || other.includes(name))) continue;
    // 单字姓名可精确匹配负责人，代词和泛称不能跨说话人认领，单字均不替换正文。
    if (!/^(?:我|俺|本人|我们|咱们|咱|你|他|她|大家)$/u.test(name)) aliases.add(name);
    if ([...name].length < 2 || name === newLabel) continue;
    const literal = name.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&');
    patterns.add(/^[A-Za-z0-9_]+$/u.test(name)
      ? '(?<![A-Za-z0-9_])' + literal + '(?![A-Za-z0-9_])' : literal);
  }

  // 一次替换，避免新名字中的旧名或 $& 被二次展开。负责人只按完整称呼匹配。
  const source = [...patterns].join('|');
  const protectedLabel = newLabel.replace(/[.*+?^$()|[\]{}\\]/gu, '\\$&');
  const protect = source && new RegExp(source, 'u').test(newLabel);
  const pattern = source && new RegExp(protect ? '(?:' + protectedLabel + ')|(?:' + source + ')' : source, 'gu');
  function replaceFields(record, fields) {
    if (!record || !pattern) return record;
    const next = { ...record };
    for (const field of fields) {
      if (typeof record[field] === 'string') next[field] = record[field].replace(pattern, () => newLabel);
    }
    return next;
  }

  const updated = { ...replaceFields(meeting, ['title']) };
  if (meeting.minutes && pattern) {
    const minutes = replaceFields(meeting.minutes, ['title', 'overview']);
    for (const key of ['chapters', ...POINT_KEYS]) {
      const fields = key === 'chapters' ? ['title', 'summary'] : ['text'];
      if (Array.isArray(minutes[key])) minutes[key] = minutes[key].map((row) => replaceFields(row, fields));
    }
    updated.minutes = minutes;
  }
  if (Array.isArray(meeting.todos)) {
    updated.todos = meeting.todos.map((t) => {
      if (t.feishuTaskId) return t;
      const todo = replaceFields(t, ['title', 'detail']);
      if (t.external) return todo;
      // ownerSpeakerId 也可能指派活人。已关联的负责人优先，不能覆盖手动改派。
      const bound = oldPersonId && t.ownerPersonId === oldPersonId;
      const owner = String(t.ownerMention || '').trim();
      const self = t.ownerSpeakerId === speakerId && (!owner || /^(我|俺|本人|我们|咱们|咱)/u.test(owner) || t.ownerBasis === 'speaker');
      const named = aliases.has(owner) || (numberedMention && numberedMention.test(owner));
      if (!bound && (t.ownerPersonId || (!self && !named))) return todo;
      if (personId) return { ...todo, ownerPersonId: personId, ownerMention: newLabel, ownerBasis: 'assigned', ownerConfidence: 1 };
      if (bound) return { ...todo, ownerPersonId: null, ownerMention: newLabel, ownerBasis: 'unresolved', ownerConfidence: 0 };
      return { ...todo, ownerMention: newLabel };
    });
  }
  return updated;
}

export function createMeetingStore({ paths, now = () => Date.now(), onDeleted } = {}) {
  const deleting = new Map();

  function readJsonIfExists(filePath) {
    try {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  }

  function loadMeetingFromDir(meetingId, dir, { includeTranscript = true } = {}) {
    const meeting = readJsonIfExists(join(dir, 'meeting.json'));
    if (!meeting || typeof meeting !== 'object') return null;
    const normalized = { owner: null, pendingProcess: null, ...meeting, id: meetingId };
    if (includeTranscript && !normalized.transcript) {
      const tr = readJsonIfExists(join(dir, 'transcript.json'));
      if (tr && typeof tr === 'object') normalized.transcript = tr;
    }
    // 旧版本没把录音时的重点标记写进 meeting.json：从录音清单 manifest.json 补读，历史录音也能定位。
    if (includeTranscript && !Array.isArray(normalized.marks)) {
      const manifest = readJsonIfExists(join(dir, 'manifest.json'));
      normalized.marks = normalizeMarks(manifest?.marks);
    }
    return normalized;
  }

  function listAllMeetings({ workspaceDir = '', includeTranscript = false } = {}) {
    const seen = new Set();
    const list = [];
    for (const root of paths.listRecordingsRoots({ workspaceDir, onlyExisting: true })) {
      let entries;
      try {
        entries = readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        // 撤回知识库期间不能让后台扫描把等待中的会议再次排入续跑队列。
        if (!entry.isDirectory() || !validMeetingId(entry.name) || seen.has(entry.name) || deleting.has(entry.name)) continue;
        const dir = join(root, entry.name);
        const meeting = loadMeetingFromDir(entry.name, dir, { includeTranscript });
        if (!meeting) continue;
        seen.add(entry.name);
        list.push(meeting);
      }
    }
    list.sort((a, b) => parseTimestamp(b.startedAt) - parseTimestamp(a.startedAt));
    return list;
  }

  function listMeetings({
    workspaceDir = '',
    keyword = '',
    status = '',
    source = '',
    fromDate = '',
    toDate = '',
    limit = 50,
  } = {}) {
    const kw = String(keyword || '').trim().toLowerCase();
    const fromMs = fromDate ? parseTimestamp(fromDate.length === 10 ? `${fromDate}T00:00:00+08:00` : fromDate) : 0;
    const toMs = toDate ? parseTimestamp(toDate.length === 10 ? `${toDate}T23:59:59+08:00` : toDate) : 0;
    const maxItems = Math.max(1, Math.min(200, Number(limit) || 50));

    const all = listAllMeetings({ workspaceDir, includeTranscript: false });
    const filtered = all.filter((m) => {
      if (status && m.status !== status) return false;
      if (source && m.source !== source) return false;
      const ts = parseTimestamp(m.startedAt);
      if (fromMs && ts < fromMs) return false;
      if (toMs && ts > toMs) return false;
      if (kw) {
        const hay = [
          m.id,
          m.title,
          m.minutes?.title,
          m.minutes?.overview,
          ...(m.minutes?.chapters || []).map((c) => `${c.title} ${c.summary}`),
          ...(m.todos || []).map((t) => `${t.title} ${t.ownerMention || ''}`),
        ]
          .filter(Boolean)
          .join('\n')
          .toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    return {
      total: filtered.length,
      meetings: filtered.slice(0, maxItems),
    };
  }

  function getMeeting(meetingId, { workspaceDir = '', includeTranscript = true } = {}) {
    if (!validMeetingId(meetingId)) return null;
    const dir = paths.resolveMeetingDir(meetingId, { workspaceDir, mustExist: true });
    if (!dir) return null;
    const expected = deleting.get(meetingId);
    if (expected) {
      const stat = lstatSync(dir);
      if (realpathSync(dir) !== expected.realDir || stat.dev !== expected.dev || stat.ino !== expected.ino) return null;
    }
    return loadMeetingFromDir(meetingId, dir, { includeTranscript });
  }

  function resolveDeletionDir(meetingId) {
    if (!validMeetingId(meetingId)) throw invalidEdit('会议编号不合法。');
    const dir = paths.resolveMeetingDir(meetingId, { mustExist: true });
    if (!dir) return null;
    const absDir = resolve(dir);
    const roots = paths.listRecordingsRoots({ onlyExisting: true }).map((root) => resolve(root));
    // 必须是已登记根目录的直接子目录，不能删掉根目录本身、嵌套的其他录音根或软链目标。
    if (basename(absDir) !== meetingId || !roots.some((root) => absDir.startsWith(root + sep) && dirname(absDir) === root)) {
      throw invalidEdit('会议目录路径不安全，已拒绝删除。');
    }
    const stat = lstatSync(absDir);
    if (!stat.isDirectory()) throw invalidEdit('会议目录路径不安全，已拒绝删除。');
    const realDir = realpathSync(absDir);
    if (roots.some((root) => {
      const realRoot = realpathSync(root);
      return realRoot === realDir || realRoot.startsWith(realDir + sep);
    })) throw invalidEdit('不能删除录音根目录。');
    const file = join(absDir, 'meeting.json');
    const raw = lstatSync(file, { throwIfNoEntry: false })?.isFile() && readJsonIfExists(file);
    const hasStart = typeof raw?.startedAt === 'string' && raw.startedAt.trim();
    const hasStatus = ['recording', 'transcribing', 'waiting_auth', 'waiting_binary', 'waiting_models',
      'review', 'ready', 'pushed', 'failed'].includes(raw?.status);
    if (!raw || Object.getPrototypeOf(raw) !== Object.prototype || raw.id !== meetingId || (!hasStart && !hasStatus)) {
      throw invalidEdit('会议文件身份不符，已拒绝删除。');
    }
    return { absDir, realDir, dev: stat.dev, ino: stat.ino };
  }

  function beginDeletion(meetingId) {
    if (deleting.has(meetingId)) throw new ApiError('正在删除这场会议。', { code: 'MEETING_BUSY' });
    const target = resolveDeletionDir(meetingId);
    if (!target) throw new ApiError('找不到指定的会议记录。', { code: 'NOT_FOUND' });
    deleting.set(meetingId, target);
    return () => deleting.delete(meetingId);
  }

  function deleteMeeting(meetingId) {
    const target = resolveDeletionDir(meetingId);
    if (!target) return null;
    const { absDir, realDir, dev, ino } = target;
    const expected = deleting.get(meetingId);
    if (expected && (realDir !== expected.realDir || dev !== expected.dev || ino !== expected.ino)) {
      throw invalidEdit('会议目录已变更，请刷新会议列表后重新确认。');
    }
    rmSync(absDir, { recursive: true, force: true });
    onDeleted?.(realDir);
    return { deleted: true, meetingId };
  }

  function saveMeeting(meeting, { workspaceDir = '', writeTranscript = true } = {}) {
    if (!meeting || !validMeetingId(meeting.id)) {
      throw new RangeError('保存会议失败：会议编号不合法。');
    }
    const dir = paths.resolveMeetingDir(meeting.id, { workspaceDir, mustExist: false });
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    // 同时登记其父目录到工作区索引，确保跨会话可检索。
    const parentRoot = join(dir, '..');
    paths.registerRecordingsRoot(parentRoot);
    const record = { owner: null, pendingProcess: null, ...meeting };
    const file = join(dir, 'meeting.json');
    const previous = readJsonIfExists(file);
    if (previous?.owner) record.owner = previous.owner;
    // meeting.json 内嵌完整逐字稿，是最终提交点。单独的逐字稿供原生声纹模块使用。
    const transcriptFile = join(dir, 'transcript.json');
    const replace = writeTranscript && record.transcript && typeof record.transcript === 'object';
    const backup = transcriptFile + '.' + randomUUID() + '.bak';
    const hadTranscript = replace && existsSync(transcriptFile);
    if (hadTranscript) copyFileSync(transcriptFile, backup);
    try {
      if (replace) writeAtomicJson(transcriptFile, record.transcript);
      writeAtomicJson(file, record);
    } catch (error) {
      if (hadTranscript) renameSync(backup, transcriptFile);
      else if (replace) rmSync(transcriptFile, { force: true });
      throw error;
    }
    if (hadTranscript) {
      try { rmSync(backup, { force: true }); } catch {}
    }
    return record;
  }

  function patchMeeting(meetingId, patch, { workspaceDir = '' } = {}) {
    const existing = getMeeting(meetingId, { workspaceDir, includeTranscript: true });
    if (!existing) return null;
    const updated = { ...existing, ...patch, id: meetingId };
    return saveMeeting(updated, { workspaceDir, writeTranscript: Object.hasOwn(patch, 'transcript') });
  }

  function ensureMeetingSkeleton({ meetingId, outDir, title, source, startedAt, durationMs = 0, owner = null, recorderId = owner?.openId || '' }) {
    const existing = getMeeting(meetingId, { includeTranscript: true });
    if (existing) return existing;
    const meeting = {
      id: meetingId,
      title: String(title || '').trim() || defaultMeetingTitle(startedAt),
      source: source || 'other',
      startedAt: startedAt || new Date(now()).toISOString(),
      durationMs: Math.max(0, Number(durationMs) || 0),
      status: 'recording',
      owner,
      pendingProcess: null,
      recorderId: recorderId || '',
      participantIds: recorderId ? [recorderId] : [],
      todos: [],
      knowledge: { off: false },
    };
    mkdirSync(outDir, { recursive: true, mode: 0o755 });
    writeAtomicJson(join(outDir, 'meeting.json'), meeting);
    paths.registerRecordingsRoot(join(outDir, '..'));
    return meeting;
  }

  function renameSpeaker(meetingId, speakerId, { personId = null, label = '', source = 'manual', oldPersonName, otherPersonNames } = {}) {
    const meeting = getMeeting(meetingId, { includeTranscript: true });
    if (!meeting || !meeting.transcript) return null;
    const previous = (meeting.transcript.speakers || []).find((sp) => sp.id === speakerId);
    if (!previous) return null;
    const newLabel = String(label || '').trim() || previous.label;
    const updated = syncSpeakerNameInMeeting(meeting, { speakerId, oldLabel: previous.label, oldPersonName, oldPersonId: previous.personId, otherPersonNames, newLabel, personId });
    const speakers = meeting.transcript.speakers.map((sp) => sp.id === speakerId
      ? { ...sp, personId: personId || null, label: newLabel, source } : sp);
    const nextTranscript = { ...meeting.transcript, speakers };
    const participantIds = personId
      ? [...new Set([...(meeting.participantIds || []), personId])]
      : (meeting.participantIds || []);
    return saveMeeting({ ...updated, participantIds, transcript: nextTranscript });
  }

  /**
   * 前端会议详情分页读逐字稿（不进模型上下文）。
   * 传 aroundSegmentId 时，翻到包含这句话的那一页（出处、议题、重点标记跳转用），忽略 offset。
   */
  function getTranscriptPage(meetingId, { offset = 0, limit = 100, speakerId = '', keyword = '', aroundSegmentId = '' } = {}) {
    const meeting = getMeeting(meetingId, { includeTranscript: true });
    if (!meeting?.transcript) return null;
    const kw = String(keyword || '').trim().toLowerCase();
    const allSegments = Array.isArray(meeting.transcript.segments) ? meeting.transcript.segments : [];
    const filtered = allSegments.filter((seg) => {
      if (speakerId && seg.speakerId !== speakerId) return false;
      if (kw && !String(seg.text || '').toLowerCase().includes(kw)) return false;
      return true;
    });
    const safeLimit = Math.max(1, Math.min(300, Number(limit) || 100));
    let safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    let focusSegmentId = null;
    if (aroundSegmentId) {
      const idx = filtered.findIndex((seg) => seg.id === aroundSegmentId);
      if (idx >= 0) {
        // 目标句前面留一小段上下文。
        safeOffset = Math.max(0, idx - Math.min(TRANSCRIPT_CONTEXT_BEFORE, Math.floor(safeLimit / 4)));
        focusSegmentId = aroundSegmentId;
      }
    }
    const slice = filtered.slice(safeOffset, safeOffset + safeLimit);
    return {
      meetingId,
      scene: meeting.transcript.scene || 'online',
      speakers: meeting.transcript.speakers || [],
      total: filtered.length,
      offset: safeOffset,
      hasMore: safeOffset + slice.length < filtered.length,
      nextOffset: safeOffset + slice.length < filtered.length ? safeOffset + slice.length : null,
      focusSegmentId,
      revision: transcriptRevision(meeting.transcript),
      segments: slice,
    };
  }

  /** 保存人工修订后的纪要；返回保存后的会议，找不到会议返回 null。 */
  function updateMinutes(meetingId, patch, baseRevision) {
    const meeting = getMeeting(meetingId, { includeTranscript: true });
    if (!meeting) return null;
    const { minutes, title } = applyMinutesEdit(meeting, patch, new Date(now()).toISOString(), baseRevision);
    return saveMeeting({ ...meeting, title, minutes });
  }

  function updateTodos(meetingId, nextTodos, baseRevision) {
    const meeting = getMeeting(meetingId, { includeTranscript: true });
    if (!meeting) return null;
    // 同一毫秒内的连续保存也要使上一次覆盖许可失效，删除最后一条时仍保留修订标记。
    const editedAt = new Date(Math.max(now(), parseTimestamp(meeting.todosEditedAt) + 1)).toISOString();
    const patch = applyTodosEdit(meeting, nextTodos, editedAt, baseRevision);
    return saveMeeting({ ...meeting, ...patch, todosEditedAt: editedAt }, { writeTranscript: false });
  }

  /**
   * 面向模型工具的本地离线逐字稿证据检索：
   * 仅返回命中的局部片段（含前后 1 句上下文），严格限制条数与总字数，绝不吐出整场会议全文。
   */
  function searchTranscript({
    meetingId = '',
    keyword = '',
    speakerName = '',
    startMs = null,
    endMs = null,
    limit = 15,
    maxChars = MAX_SEARCH_CHARS,
    workspaceDir = '',
    people = [],
    directoryOwner = null,
  } = {}) {
    const kw = String(keyword || '').trim().toLowerCase();
    const spFilter = String(speakerName || '').trim().toLowerCase();
    const maxHits = Math.max(1, Math.min(MAX_SEARCH_MATCHES, Number(limit) || 15));
    const charBudget = Math.max(1000, Math.min(MAX_SEARCH_CHARS, Number(maxChars) || MAX_SEARCH_CHARS));
    const personById = new Map((Array.isArray(people) ? people : []).map((p) => [p.id, p.name]));

    const targets = meetingId
      ? [getMeeting(meetingId, { workspaceDir, includeTranscript: true })].filter(Boolean)
      : listAllMeetings({ workspaceDir, includeTranscript: true });

    const hits = [];
    let usedChars = 0;
    let truncated = false;

    for (const meeting of targets) {
      const tr = meeting.transcript;
      if (!tr || !Array.isArray(tr.segments) || tr.segments.length === 0) continue;
      const useDirectory = !directoryOwner || (meeting.owner
        ? directoryCacheKey(meeting.owner) === directoryCacheKey(directoryOwner)
        : !meeting.recorderId || meeting.recorderId === directoryOwner.openId);
      const speakerMap = new Map(
        (tr.speakers || []).map((sp) => {
          const resolvedName = (useDirectory && sp.personId && personById.get(sp.personId)) || sp.label || sp.id;
          return [sp.id, { ...sp, displayName: resolvedName }];
        }),
      );
      const segments = tr.segments;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        if (startMs != null && Number.isFinite(Number(startMs)) && seg.end < Number(startMs)) continue;
        if (endMs != null && Number.isFinite(Number(endMs)) && seg.start > Number(endMs)) continue;
        const sp = speakerMap.get(seg.speakerId);
        const displayName = sp?.displayName || seg.speakerId;
        if (spFilter && !displayName.toLowerCase().includes(spFilter) && !seg.speakerId.toLowerCase().includes(spFilter)) {
          continue;
        }
        const text = String(seg.text || '');
        if (kw && !text.toLowerCase().includes(kw)) continue;

        const prev = i > 0 ? segments[i - 1] : null;
        const next = i + 1 < segments.length ? segments[i + 1] : null;
        const hit = {
          meetingId: meeting.id,
          meetingTitle: meeting.title,
          startedAt: meeting.startedAt,
          segmentId: seg.id,
          speakerId: seg.speakerId,
          speakerName: displayName,
          startMs: seg.start,
          endMs: seg.end,
          text,
          contextBefore: prev ? `${speakerMap.get(prev.speakerId)?.displayName || prev.speakerId}：${prev.text}` : null,
          contextAfter: next ? `${speakerMap.get(next.speakerId)?.displayName || next.speakerId}：${next.text}` : null,
        };
        const cost = text.length + (hit.contextBefore?.length || 0) + (hit.contextAfter?.length || 0) + 40;
        if (hits.length >= maxHits || usedChars + cost > charBudget) {
          truncated = true;
          break;
        }
        hits.push(hit);
        usedChars += cost;
      }
      if (truncated) break;
    }

    return {
      totalReturned: hits.length,
      truncated,
      hits,
    };
  }

  function cachePath(accountKey) {
    if (!accountKey) return paths.directoryCachePath;
    return paths.directoryCachePath + '.' + createHash('sha256').update(accountKey).digest('hex');
  }

  function loadDirectoryCache({ allowStale = false, accountKey = '' } = {}) {
    const cached = readJsonIfExists(cachePath(accountKey));
    if (!cached || !Array.isArray(cached.people)) return null;
    const ageMs = now() - (Number(cached.fetchedAt) || 0) * 1000;
    if (!allowStale && ageMs > DIRECTORY_TTL_MS) return null;
    return {
      fetchedAt: Number(cached.fetchedAt) || 0,
      stale: ageMs > DIRECTORY_TTL_MS,
      people: cached.people,
    };
  }

  function saveDirectoryCache(people, { accountKey = '' } = {}) {
    paths.ensureDir(paths.dataRoot);
    writeAtomicJson(cachePath(accountKey), {
      fetchedAt: Math.floor(now() / 1000),
      people: Array.isArray(people) ? people : [],
    }, 0o600);
  }

  function countMeetings({ workspaceDir = '' } = {}) {
    return listAllMeetings({ workspaceDir, includeTranscript: false }).length;
  }

  function hasLocalAudio(meetingId) {
    const dir = paths.resolveMeetingDir(meetingId, { mustExist: true });
    if (!dir) return false;
    return existsSync(join(dir, 'manifest.json')) || existsSync(join(dir, 'mic-0001.wav'));
  }

  return {
    listAllMeetings,
    listMeetings,
    getMeeting,
    beginDeletion,
    deleteMeeting,
    saveMeeting,
    patchMeeting,
    ensureMeetingSkeleton,
    renameSpeaker,
    getTranscriptPage,
    updateMinutes,
    updateTodos,
    searchTranscript,
    loadDirectoryCache,
    saveDirectoryCache,
    countMeetings,
    hasLocalAudio,
  };
}

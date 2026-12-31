import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockProvider } from './lib/minutes-engine.mjs';
import { createWorkspacePaths } from './workspace-paths.js';
import {
  applyMinutesEdit,
  applyTodosEdit,
  createMeetingStore,
  describeMarks,
  directoryCacheKey,
  manualEditsRevision,
  minutesRevision,
  normalizeMarks,
  syncSpeakerNameInMeeting,
  todosRevision,
  transcriptRevision,
} from './meeting-store.js';
import { createPipelineRunner, evidenceRemapper, keepPushedTodos, ownerSpeakerRemapper, statusForTodos } from './pipeline-runner.js';
import { createEchoMindRemoteHandlers } from './remote-service.js';
import { findPushedLookalike, setupEchoMind } from './index.js';
import { assertLossless } from './assert-lossless.js';
import { createVoiceprintManager } from './voiceprints.js';

const dir = mkdtempSync(join(tmpdir(), 'echomind-p0-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

const GENERATION = { provider: 'deepseek', model: 'deepseek-flash', promptVersion: 'v1', generatedAt: '2026-11-25T09:30:00Z' };

function makeSegments(count) {
  const segments = [];
  for (let i = 1; i <= count; i += 1) {
    segments.push({
      id: `seg-${String(i).padStart(4, '0')}`,
      speakerId: i % 2 ? 'S1' : 'S2',
      track: i % 2 ? 'mic' : 'system',
      start: i * 4000,
      end: i * 4000 + 3000,
      text: `第 ${i} 句`,
    });
  }
  return segments;
}

function seedMeeting(store, id, extra = {}) {
  return store.saveMeeting({
    id,
    title: '季度履约复盘会',
    source: 'tencent',
    startedAt: '2026-11-25T09:00:00+08:00',
    durationMs: 1800_000,
    status: 'review',
    recorderId: 'ou_me',
    participantIds: ['ou_me'],
    knowledge: { off: false },
    minutes: {
      title: '季度履约复盘会',
      overview: '明确了月底前的两项交付。',
      chapters: [
        { id: 'ch-1', title: '回款', start: 4000, end: 40000, summary: '讨论尾款回收。', firstSegmentId: 'seg-0001', lastSegmentId: 'seg-0009' },
      ],
      conclusions: [{ text: '月底前回收尾款', evidence: ['seg-0001'] }],
      decisions: [{ text: '周五前完成压测', evidence: ['seg-0002'] }],
      openQuestions: [],
      generation: GENERATION,
    },
    transcript: {
      meetingId: id,
      language: 'zh',
      scene: 'online',
      speakers: [
        { id: 'S1', label: '我', track: 'mic', personId: 'ou_me', source: 'self' },
        { id: 'S2', label: '说话人 2', track: 'system', personId: null, source: 'unknown' },
      ],
      segments: makeSegments(12),
    },
    todos: [],
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// 1. 重新生成纪要不再冲掉已推送的飞书待办

test('keepPushedTodos keeps pushed todos once, refreshes their evidence and drops unpushed drafts', () => {
  const previous = [
    { id: 'old.1', title: '核对合同回款节点', feishuTaskId: 'task_1', feishuTaskUrl: 'https://f/1', status: 'pushed', evidence: ['seg-0001'] },
    { id: 'old.2', title: '整理验收材料', status: 'draft', evidence: ['seg-0003'] },
  ];
  const fresh = [
    { id: 'new.1', title: '核对合同的回款节点', status: 'draft', evidence: ['seg-0001', 'seg-0004'] },
    { id: 'new.2', title: '安排下周客户回访', status: 'draft', evidence: ['seg-0005'] },
  ];
  const merged = keepPushedTodos(previous, fresh);
  assert.deepEqual(merged.map((t) => t.id), ['old.1', 'new.2']);
  assert.equal(merged[0].feishuTaskId, 'task_1');
  assert.deepEqual(merged[0].evidence, ['seg-0001', 'seg-0004']);
  assert.equal(statusForTodos(merged), 'review');

  // 措辞相近但出处一句都不重合：不自动并掉，照常列出（暂存时会标疑似重复、默认不勾）
  const disjoint = keepPushedTodos(previous, [{ id: 'new.3', title: '核对合同的回款节点', status: 'draft', evidence: ['seg-0004'] }]);
  assert.deepEqual(disjoint.map((t) => t.id), ['old.1', 'new.3']);
  assert.deepEqual(disjoint[0].evidence, ['seg-0001']);

  const allPushed = keepPushedTodos(previous, [fresh[0]]);
  assert.deepEqual(allPushed.map((t) => t.id), ['old.1']);
  assert.equal(statusForTodos(allPushed), 'pushed');
  assert.equal(statusForTodos([]), 'ready');

  // 没有推送过的会议照旧整批替换
  assert.equal(keepPushedTodos([previous[1]], fresh), fresh);
});

test('findPushedLookalike flags near-duplicates of pushed tasks only', () => {
  const pushed = [{ title: '完成双轨录音实机验证', feishuTaskId: 't1', feishuTaskUrl: 'https://f/t1' }];
  assert.deepEqual(findPushedLookalike({ title: '完成双轨录音的实机验证工作' }, pushed), {
    title: '完成双轨录音实机验证',
    url: 'https://f/t1',
  });
  assert.equal(findPushedLookalike({ title: '准备季度汇报材料' }, pushed), null);
  assert.equal(findPushedLookalike({ title: '完成双轨录音实机验证' }, [{ title: '完成双轨录音实机验证' }]), null);
});

test('regenerating minutes after a push keeps the pushed Feishu task and does not list it again', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'regen') });
  const meetingStore = createMeetingStore({ paths });
  seedMeeting(meetingStore, 'rec-regen', {
    status: 'pushed',
    todos: [
      {
        id: 'rec-regen.a.t1',
        title: '完成双轨录音实机验证',
        ownerMention: '我',
        ownerSpeakerId: 'S2',
        ownerPersonId: null,
        ownerBasis: 'self-claimed',
        ownerConfidence: 0.9,
        external: false,
        due: '2026-11-27',
        dueText: '本周五前',
        evidence: ['seg-0002'],
        status: 'pushed',
        feishuTaskId: 'task_1',
        feishuTaskUrl: 'https://feishu.cn/task/task_1',
      },
    ],
  });

  const accounts = {
    async getActiveBackend() {
      return { ok: true, cfg: { serverUrl: 'https://mock.local' }, account: { id: 'em_1', openId: 'ou_me', name: '张三' } };
    },
    async runBackend(fn) {
      const active = await this.getActiveBackend();
      return { ok: true, value: await fn(active.cfg, active.account), account: active.account };
    },
  };
  const apiClient = {
    async getDirectory() {
      return [
        { id: 'ou_me', name: '张三', feishuOpenId: 'ou_me', aliases: [], external: false },
        { id: 'ou_li', name: '李四', feishuOpenId: 'ou_li', aliases: ['小李'], external: false },
      ];
    },
    async getCalendarAttendees() { return null; },
    async getLlmStatus() { return { configured: true, model: 'deepseek-flash' }; },
  };
  const provider = new MockProvider({
    chapters: [{ chapters: [{ title: '验证排期', startSegmentId: 'seg-0001', endSegmentId: 'seg-0012', summary: '排期与验证。' }] }],
    minutes: [{
      title: '季度履约复盘会',
      overview: '重新整理后的概要。',
      conclusions: [{ text: '本周五前完成验证', evidence: ['seg-0002'] }],
      decisions: [],
      openQuestions: [],
    }],
    todos: [{
      todos: [
        { title: '完成双轨录音实机验证', detail: '', ownerMention: '我', ownerSegmentId: 'seg-0002', dueText: '本周五前', evidence: ['seg-0002'] },
        { title: '准备季度汇报材料', detail: '', ownerMention: '我', ownerSegmentId: 'seg-0003', dueText: null, evidence: ['seg-0003'] },
      ],
    }],
  });

  const runner = createPipelineRunner({
    accounts,
    meetingStore,
    transcriberManager: { async checkModels() { return { ready: true }; } },
    voiceprintManager: null,
    knowledgeSync: null,
    paths,
    apiClient,
    createProvider: () => provider,
  });

  const meeting = await runner.regenerateMinutes('rec-regen');
  assert.equal(meeting.minutes.overview, '重新整理后的概要。');
  const pushed = meeting.todos.filter((t) => t.feishuTaskId);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].feishuTaskId, 'task_1');
  const titles = meeting.todos.map((t) => t.title);
  assert.equal(titles.filter((t) => t === '完成双轨录音实机验证').length, 1);
  assert.ok(titles.includes('准备季度汇报材料'));
  assert.equal(meeting.status, 'review');
});

// ---------------------------------------------------------------------------
// 2. 重点标记会后可定位

test('normalizeMarks and describeMarks map recorder marks onto transcript sentences', () => {
  assert.deepEqual(normalizeMarks([{ atMs: 1200.4 }, { atMs: 'x' }, 500, 500, -1, null]), [500, 1200]);
  assert.deepEqual(normalizeMarks(undefined), []);

  const meeting = { marks: [8500, 13000, 0], transcript: { segments: makeSegments(4) } };
  // 8500 落在 seg-0002（8000–11000）；13000 在 seg-0003 结束后、seg-0004 开始前；0 在第一句之前
  assert.deepEqual(describeMarks(meeting).map((m) => [m.atMs, m.segmentId]), [
    [0, 'seg-0001'],
    [8500, 'seg-0002'],
    [13000, 'seg-0003'],
  ]);
});

test('meeting store falls back to manifest marks for older recordings', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'marks') });
  const store = createMeetingStore({ paths });
  seedMeeting(store, 'rec-oldmarks');
  const recDir = paths.resolveMeetingDir('rec-oldmarks', { mustExist: true });
  writeFileSync(join(recDir, 'manifest.json'), JSON.stringify({ version: 1, status: 'stopped', segments: [], marks: [{ atMs: 9000 }] }));
  const meeting = store.getMeeting('rec-oldmarks');
  assert.deepEqual(meeting.marks, [9000]);
});

// ---------------------------------------------------------------------------
// 3. 长会议逐字稿按出处翻页

test('getTranscriptPage jumps to the page that holds a cited sentence', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'pages') });
  const store = createMeetingStore({ paths });
  seedMeeting(store, 'rec-long', {
    transcript: {
      meetingId: 'rec-long',
      scene: 'online',
      speakers: [{ id: 'S1', label: '我', track: 'mic', personId: null, source: 'self' }],
      segments: makeSegments(600),
    },
  });
  const first = store.getTranscriptPage('rec-long', { offset: 0, limit: 200 });
  assert.equal(first.segments.length, 200);
  assert.equal(first.focusSegmentId, null);
  assert.ok(!first.segments.some((s) => s.id === 'seg-0450'));

  const around = store.getTranscriptPage('rec-long', { limit: 200, aroundSegmentId: 'seg-0450' });
  assert.ok(around.segments.some((s) => s.id === 'seg-0450'));
  assert.equal(around.offset, 449 - 20);
  assert.equal(around.focusSegmentId, 'seg-0450');
  assert.equal(around.hasMore, false); // 429 起取 200 句正好到第 600 句

  const middle = store.getTranscriptPage('rec-long', { limit: 100, aroundSegmentId: 'seg-0300' });
  assert.equal(middle.offset, 299 - 20);
  assert.equal(middle.hasMore, true);
  assert.equal(middle.nextOffset, 379);

  // 找不到的编号退回普通分页，不报错
  const missing = store.getTranscriptPage('rec-long', { offset: 0, limit: 50, aroundSegmentId: 'seg-9999' });
  assert.equal(missing.offset, 0);
  assert.equal(missing.focusSegmentId, null);
});

// ---------------------------------------------------------------------------
// 4. 纪要人工修订

test('applyMinutesEdit keeps chapter timing, filters fake evidence and stamps editedAt', () => {
  const meeting = {
    title: '旧标题',
    minutes: {
      title: '旧标题',
      overview: '旧概要',
      chapters: [{ id: 'ch-1', title: '回款', start: 4000, end: 40000, summary: '旧摘要', firstSegmentId: 'seg-0001', lastSegmentId: 'seg-0009' }],
      conclusions: [{ text: '旧结论', evidence: ['seg-0001'] }],
      decisions: [{ text: '旧决定', evidence: ['seg-0002'] }],
      openQuestions: [],
      generation: GENERATION,
    },
    transcript: { segments: makeSegments(5) },
  };
  const { minutes, title } = applyMinutesEdit(meeting, {
    title: '  新标题  ',
    overview: '新概要\n第二行',
    chapters: [{ id: 'ch-1', title: '回款节点', summary: '新摘要' }, { id: 'ch-x', title: '不存在的议题' }],
    conclusions: [
      { text: '改过的结论', evidence: ['seg-0001', 'seg-9999', '../etc/passwd'] },
      { text: '   ', evidence: [] },
      { text: '新加的结论' },
    ],
    openQuestions: [{ text: '还没定的事', evidence: [] }],
  }, '2026-12-04T08:00:00.000Z');

  assert.equal(title, '新标题');
  assert.equal(minutes.overview, '新概要\n第二行');
  assert.equal(minutes.chapters.length, 1);
  assert.equal(minutes.chapters[0].title, '回款节点');
  assert.equal(minutes.chapters[0].start, 4000);
  assert.equal(minutes.chapters[0].firstSegmentId, 'seg-0001');
  assert.deepEqual(minutes.conclusions, [
    { text: '改过的结论', evidence: ['seg-0001'] },
    { text: '新加的结论', evidence: [] },
  ]);
  assert.deepEqual(minutes.decisions, meeting.minutes.decisions); // 没传的部分不动
  assert.equal(minutes.openQuestions.length, 1);
  assert.equal(minutes.editedAt, '2026-12-04T08:00:00.000Z');
  assert.deepEqual(minutes.generation, GENERATION);

  assert.throws(() => applyMinutesEdit(meeting, { overview: '  ' }, 'x'), /概要不能为空/u);
  assert.throws(() => applyMinutesEdit({ title: 'a' }, { overview: 'x' }, 'x'), /还没有生成纪要/u);
  assert.throws(() => applyMinutesEdit(meeting, { chapters: [{ id: 'ch-1', title: '' }] }, 'x'), /议题标题不能为空/u);
});

test('todosRevision covers every editable and push field, row order and field boundaries', () => {
  const a = { id: 'a', title: '核对合同', detail: '金额|税率' };
  const b = { id: 'b', title: '回访' };
  const revision = todosRevision([a, b]);
  assert.match(revision, /^2-[0-9a-f]+$/u);
  assert.equal(todosRevision(null), todosRevision([]));
  assert.equal(todosRevision([{ ...a }, { ...b }]), revision);
  assert.notEqual(todosRevision([b, a]), revision);
  assert.notEqual(todosRevision([{ ...a, title: '核对合同|金额', detail: '税率' }, b]), revision);
  for (const key of ['id', 'title', 'detail', 'ownerPersonId', 'ownerMention', 'external', 'due', 'dueText',
    'status', 'feishuTaskId', 'feishuTaskUrl', 'editedAt']) {
    assert.notEqual(todosRevision([{ ...a, [key]: key === 'external' ? true : 'changed' }, b]), revision, key);
  }
});

test('updateTodos creates local drafts with fresh IDs, keeps the transcript file and rejects stale writes', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'edit-todos') });
  const store = createMeetingStore({ paths, now: () => Date.parse(GENERATION.generatedAt) });
  const id = 'rec-todos';
  seedMeeting(store, id, { status: 'ready' });
  const transcript = join(paths.resolveMeetingDir(id), 'transcript.json');
  writeFileSync(transcript, '{"segments":[]}\n');
  const empty = todosRevision([]);
  const saved = store.updateTodos(id, [
    { title: '  对账   清单 ', evidence: ['seg-0001'], sourceTitle: '伪造', status: 'pushed', feishuTaskId: 'fake' },
    { title: '回访', external: true, ownerPersonId: 'ignored', ownerMention: '客户', due: '2028-02-29' },
  ], empty);
  assert.equal(saved.status, 'review');
  const [first, second] = saved.todos;
  assert.match(first.id, /^todo-[\da-f-]{12}$/u);
  assert.match(second.id, /^todo-[\da-f-]{12}$/u);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first, {
    id: first.id, manual: true, title: '对账 清单', evidence: [], status: 'draft', ownerPersonId: null, ownerMention: null,
    ownerSpeakerId: null, ownerBasis: 'unresolved', ownerConfidence: 0, external: false, due: null, dueText: null,
    editedAt: '2026-11-25T09:30:00.000Z',
  });
  assert.equal(second.ownerPersonId, null);
  const renamed = applyTodosEdit(saved, [{ ...first, title: '手工改名', sourceTitle: '伪造' }], 'now');
  assert.equal(Object.hasOwn(renamed.todos[0], 'sourceTitle'), false);
  assert.equal(second.ownerBasis, 'assigned');
  assert.equal(second.ownerConfidence, 1);
  assert.equal(second.due, '2028-02-29');
  assert.throws(() => store.updateTodos(id, [], empty), { code: 'TODOS_CHANGED' });
  assert.deepEqual(store.getMeeting(id).todos, saved.todos);
  assert.equal(store.updateTodos(id, [], todosRevision(saved.todos)).status, 'ready');
  assert.deepEqual(store.getMeeting(id).todos, []);
  assert.equal(readFileSync(transcript, 'utf8'), '{"segments":[]}\n');
  assert.equal(store.updateTodos('missing', [], empty), null);
});

test('applyTodosEdit preserves provenance, updates ownership and clears dueText only when the date changes', () => {
  const draft = {
    id: 't1', title: '跟进回款', detail: '旧说明', status: 'draft', evidence: ['seg-0002'],
    ownerPersonId: 'ou_me', ownerMention: '我', external: false, ownerSpeakerId: 'S1',
    ownerBasis: 'self-claimed', ownerConfidence: 0.9, due: '2026-11-27', dueText: '周五前',
  };
  const meeting = { todos: [draft], status: 'review' };
  const edit = (patch) => applyTodosEdit(meeting, [{ ...draft, ...patch }], 'now').todos[0];
  assert.deepEqual(edit({}), draft);
  for (const change of [{ title: '新标题' }, { detail: '新说明' }, { due: null }, { ownerPersonId: 'ou_2' }]) {
    assert.equal(edit(change).editedAt, 'now');
  }
  const edited = edit({
    title: '核实\n 回款', detail: '  查收\r\n再复核 ', ownerPersonId: 'ou_2', ownerMention: null,
    evidence: ['seg-fake'], ownerSpeakerId: 'S2', sourceTitle: '伪造', dueText: '明年', feishuTaskId: 'fake',
  });
  assert.deepEqual(edited, {
    ...draft, title: '核实 回款', sourceTitle: draft.title, detail: '查收\n再复核', ownerPersonId: 'ou_2', ownerMention: null,
    ownerBasis: 'assigned', ownerConfidence: 1, editedAt: 'now',
  });
  assert.equal(edited.sourceTitle, draft.title);
  const external = edit({ external: true, ownerMention: ' 王\t  总 ', due: '2026-12-01', detail: ' ' });
  const withoutDetail = { ...draft };
  delete withoutDetail.detail;
  assert.deepEqual(external, {
    ...withoutDetail, external: true, ownerPersonId: null, ownerMention: '王 总',
    ownerBasis: 'assigned', ownerConfidence: 1, due: '2026-12-01', dueText: null, editedAt: 'now',
  });
  const pending = edit({ ownerPersonId: null, ownerMention: '', due: '' });
  assert.deepEqual(pending, {
    ...draft, ownerPersonId: null, ownerMention: null, ownerSpeakerId: null, ownerBasis: 'unresolved',
    ownerConfidence: 0, due: null, dueText: null, editedAt: 'now',
  });
  const old = { ...draft, sourceTitle: '原始标题', editedAt: 'before' };
  const [kept] = applyTodosEdit({ todos: [old] }, [{ ...old, sourceTitle: '伪造', editedAt: 'fake' }], 'now').todos;
  assert.deepEqual(kept, old);
});

test('editing another row preserves a resolved external contact until the mention changes', () => {
  const contact = {
    id: 'ext-todo', title: '跟进', external: true, ownerPersonId: 'ext', ownerMention: '我',
    ownerBasis: 'self-claimed', ownerConfidence: 0.93, ownerSpeakerId: 'S1', due: null, dueText: null,
  };
  const meeting = { todos: [contact, { id: 'second', title: '待修改' }] };
  const saved = applyTodosEdit(meeting, [
    { ...contact, ownerPersonId: null, ownerMention: ' 我 ' }, { id: 'second', title: '已修改' },
  ], 'now');
  assert.deepEqual(saved.todos[0], contact);
  const changed = applyTodosEdit(saved, [{ ...contact, ownerMention: '王总' }], 'later').todos[0];
  assert.equal(changed.ownerPersonId, null);
  assert.equal(changed.ownerBasis, 'assigned');
});

test('applyTodosEdit protects pushed tasks and only transitions completed meeting states', () => {
  const pushed = {
    id: 'p', title: '已发', detail: '说明', ownerPersonId: 'ou_1', ownerMention: '小王', external: false,
    due: '2026-11-27', dueText: '周五', status: 'pushed', feishuTaskId: 'task', feishuTaskUrl: 'https://f/1',
    evidence: ['seg-0001'],
  };
  const meeting = { status: 'review', todos: [pushed, { id: 'd', title: '未发' }] };
  const reject = (todos) => assert.throws(() => applyTodosEdit(meeting, todos, 'now'), {
    code: 'INVALID_REQUEST', message: /已推送到飞书的待办不可在本地删除或修改/u,
  });
  reject([]);
  for (const key of ['title', 'detail', 'ownerPersonId', 'ownerMention', 'external', 'due', 'dueText',
    'status', 'feishuTaskId', 'feishuTaskUrl']) {
    reject([{ ...pushed, [key]: key === 'external' ? true : 'changed' }]);
  }
  const saved = applyTodosEdit(meeting, [{ ...pushed, evidence: [] }], 'now');
  assert.deepEqual(saved, { todos: [pushed], status: 'pushed' });
  assert.equal(applyTodosEdit(saved, [pushed, { title: '新增' }], 'now').status, 'review');
  for (const status of ['recording', 'transcribing', 'failed']) {
    assert.equal(applyTodosEdit({ ...meeting, status }, [pushed], 'now').status, status);
  }
});

test('applyTodosEdit checks IDs, plain objects, code point limits, flags and real calendar dates', () => {
  const draft = { id: 'd', title: '草稿' };
  const apply = (todos) => applyTodosEdit({ todos: [draft] }, todos, 'now');
  for (const invalid of [null, {}, Array(1), [null], [[]], [new Date()], [Object.create(draft)],
    [draft, draft], [{ ...draft, id: 'unknown' }], Array(201).fill({ title: '任务' })]) {
    assert.throws(() => apply(invalid), { code: 'INVALID_REQUEST' });
  }
  for (const patch of [
    { title: ' \n ' }, { title: 123 }, { title: '𠮷'.repeat(501) }, { detail: '字'.repeat(5001) }, { external: 'false' },
    { ownerPersonId: ' ' }, { ownerPersonId: 'a'.repeat(129) }, { ownerMention: '人'.repeat(101) },
    ...['2026-02-31', '2026-02-29', '2026-13-01', '2026-2-01', '0000-01-01', '2026-12-01 ', 0].map((due) => ({ due })),
  ]) {
    assert.throws(() => apply([{ ...draft, ...patch }]), { code: 'INVALID_REQUEST' });
  }
  assert.equal(apply([{ title: '𠮷'.repeat(500) }]).todos[0].title, '𠮷'.repeat(500));
  assert.equal(apply(Array(200).fill({ title: '任务' })).todos.length, 200);
});

// ---------------------------------------------------------------------------
// 5. 插件入口：RPC 与模型工具的接线

function createHost() {
  const tools = new Map();
  const ctx = {
    tools: { register(def) { tools.set(def.name, def); } },
    get(svc) { return this[svc]; },
    effect() {},
  };
  return { ctx, tools };
}

function signIn(inst) {
  const accountId = 'em_00112233445566778899aabb';
  writeFileSync(
    inst.paths.configPath,
    JSON.stringify({
      version: 1,
      serverUrl: 'https://58.87.77.127:8443',
      activeAccountId: accountId,
      accounts: [{ id: accountId, openId: 'ou_me', name: '张三', joinCode: 'SZ01', status: 'ok' }],
    }),
  );
  writeFileSync(
    inst.paths.credentialsPath,
    JSON.stringify({
      version: 1,
      records: { 'echomind/acct-00112233445566778899aabb': { kind: 'grant', payload: { version: 1, token: 'tok', serverUrl: 'https://58.87.77.127:8443', openId: 'ou_me', joinCode: 'SZ01' } } },
    }),
  );
}

test('RPC: detail returns marks, minutes edits save + resync, and regenerate asks before overwriting edits', async () => {
  const host = createHost();
  const synced = [];
  const regenerated = [];
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'rpc'),
    apiClient: { async getDirectory() { return []; } },
    enableBackgroundTimers: false,
    knowledgeSync: {
      scheduleSync(id) { synced.push(id); },
      getStatus() { return {}; },
      dispose() {},
    },
    pipelineRunner: {
      getJob() { return null; },
      listJobs() { return []; },
      async loadDirectory() { return []; },
      async regenerateMinutes(id) { regenerated.push(id); },
      async rediarize(id) { regenerated.push(`rediarize:${id}`); },
      async start() {},
    },
  });

  try {
    seedMeeting(inst.meetingStore, 'rec-rpc', { marks: [8500] });

    const detail = await inst.remoteHandlers.getMeetingDetail('rec-rpc');
    assert.deepEqual(detail.meeting.marks, [{ atMs: 8500, segmentId: 'seg-0002' }]);

    const page = await inst.remoteHandlers.getTranscriptPage('rec-rpc', 0, 5, '', '', 'seg-0010');
    assert.ok(page.segments.some((s) => s.id === 'seg-0010'));

    // 没修订过：直接重新生成
    await inst.remoteHandlers.regenerateMinutes('rec-rpc', false);
    assert.deepEqual(regenerated, ['rec-rpc']);

    // 编辑必须带打开编辑器时的纪要版本
    await assert.rejects(
      () => inst.remoteHandlers.updateMeetingMinutes('rec-rpc', { overview: '没带版本' }),
      (err) => err.code === 'INVALID_REQUEST',
    );
    const saved = await inst.remoteHandlers.updateMeetingMinutes('rec-rpc', {
      overview: '人工改过的概要',
      decisions: [{ text: '周四前完成压测', evidence: ['seg-0002'] }],
    }, detail.meeting.minutesRevision);
    assert.equal(saved.minutes.overview, '人工改过的概要');
    assert.ok(saved.minutes.editedAt);
    assert.deepEqual(synced, ['rec-rpc']);
    const onDisk = JSON.parse(readFileSync(join(inst.paths.resolveMeetingDir('rec-rpc', { mustExist: true }), 'meeting.json'), 'utf8'));
    assert.equal(onDisk.minutes.decisions[0].text, '周四前完成压测');

    // 修订过：不带 overwriteEdits 会被拦下
    await assert.rejects(() => inst.remoteHandlers.regenerateMinutes('rec-rpc', false), (err) => err.code === 'MINUTES_EDITED');
    await assert.rejects(() => inst.remoteHandlers.rediarizeMeeting('rec-rpc', 'online', null, undefined), (err) => err.code === 'MINUTES_EDITED');
    // 同意的是旧版修订（确认框打开后纪要又改过）：要重新确认
    await assert.rejects(
      () => inst.remoteHandlers.regenerateMinutes('rec-rpc', true, detail.meeting.minutesRevision),
      (err) => err.code === 'MINUTES_EDITED',
    );
    await inst.remoteHandlers.regenerateMinutes('rec-rpc', true, saved.minutesRevision);
    assert.deepEqual(regenerated, ['rec-rpc', 'rec-rpc']);

    await assert.rejects(
      () => inst.remoteHandlers.updateMeetingMinutes('rec-rpc', { overview: '' }, saved.minutesRevision),
      (err) => err.code === 'INVALID_REQUEST' && /概要不能为空/u.test(err.message),
    );

    // 模型工具：get_meeting 带出重点标记，process_meeting 遇到人工修订先要确认
    const got = await host.tools.get('echomind_get_meeting').execute({ meetingId: 'rec-rpc' }, {});
    assertLossless(got);
    assert.equal(got.marks.length, 1);
    assert.equal(got.marks[0].clock, '00:08');
    assert.equal(got.marks[0].segmentId, 'seg-0002');
    assert.equal(got.marks[0].text, '第 2 句');

    signIn(inst);
    const blocked = await host.tools.get('echomind_process_meeting').execute({ meetingId: 'rec-rpc', action: 'regenerate_minutes' }, {});
    assertLossless(blocked);
    assert.equal(blocked.needsConfirmation, true);
    assert.equal(regenerated.length, 2);
    assert.equal(blocked.minutesRevision, saved.minutesRevision);
    // 只说同意、不带同意的那一版：仍要确认
    const noRevision = await host.tools.get('echomind_process_meeting').execute(
      { meetingId: 'rec-rpc', action: 'regenerate_minutes', overwriteEdits: true },
      {},
    );
    assert.equal(noRevision.needsConfirmation, true);
    assert.equal(regenerated.length, 2);
    const allowed = await host.tools.get('echomind_process_meeting').execute(
      { meetingId: 'rec-rpc', action: 'regenerate_minutes', overwriteEdits: true, minutesRevision: blocked.minutesRevision },
      {},
    );
    assert.equal(allowed.action, 'regenerate_minutes');
    assert.equal(regenerated.length, 3);
  } finally {
    inst.dispose();
  }
});

test('stage_todo_push leaves lookalikes of pushed tasks unticked with a warning', async () => {
  const host = createHost();
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'stage'),
    apiClient: { async getDirectory() { return []; } },
    enableBackgroundTimers: false,
  });
  try {
    seedMeeting(inst.meetingStore, 'rec-stage', {
      todos: [
        { id: 'a', title: '完成双轨录音实机验证', status: 'pushed', feishuTaskId: 'task_1', feishuTaskUrl: 'https://f/1', evidence: ['seg-0001'] },
        { id: 'b', title: '完成双轨录音的实机验证工作', status: 'draft', evidence: ['seg-0002'] },
        { id: 'c', title: '准备季度汇报材料', status: 'draft', evidence: ['seg-0003'] },
      ],
    });
    signIn(inst);
    const staged = await host.tools.get('echomind_stage_todo_push').execute({ meetingId: 'rec-stage' }, {});
    assertLossless(staged);
    assert.deepEqual(staged.todos.map((t) => [t.id, t.selected]), [['b', false], ['c', true]]);
    assert.equal(staged.todos[0].possibleDuplicate.title, '完成双轨录音实机验证');
    assert.match(staged.message, /1 条和已推送的飞书任务很像/u);
  } finally {
    inst.dispose();
  }
});

test('marks pressed while recording are saved into the meeting when the recording stops', async () => {
  const stub = join(dir, 'stub-capture.mjs');
  writeFileSync(stub, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'record') {
  console.log(JSON.stringify({ type: 'started', startedAt: '2026-11-25T10:00:00+08:00', mic: { device: 'Mic' }, system: { device: 'Spk' } }));
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    for (const cmd of chunk.trim().split(/\\r?\\n/)) {
      if (cmd === 'mark') console.log(JSON.stringify({ type: 'mark', atMs: 1500 }));
      if (cmd === 'stop') { console.log(JSON.stringify({ type: 'stopped', durationMs: 4200, segments: 1 })); process.exit(0); }
    }
  });
}
`, 'utf8');
  chmodSync(stub, 0o755);

  const host = createHost();
  const started = [];
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'capture'),
    apiClient: { async getDirectory() { return []; } },
    enableBackgroundTimers: false,
    binaryManager: {
      resolveBinary: () => ({ ready: true, supported: true, path: stub }),
      getStatus: () => ({ ready: true, capture: { ready: true }, transcribe: { ready: false } }),
    },
    pipelineRunner: {
      getJob() { return null; },
      listJobs() { return []; },
      async start(id) { started.push(id); },
    },
  });
  try {
    const snap = await inst.remoteHandlers.startRecording({ title: '打点测试', skipPermissionCheck: true });
    await inst.remoteHandlers.controlRecording('mark');
    await new Promise((r) => setTimeout(r, 150));
    await inst.remoteHandlers.controlRecording('stop');
    const meeting = inst.meetingStore.getMeeting(snap.meetingId, { includeTranscript: false });
    assert.deepEqual(meeting.marks, [1500]);
    assert.deepEqual(started, [snap.meetingId]);
  } finally {
    inst.dispose();
  }
});


// ---------------------------------------------------------------------------
// 6. 审查后返工：并发、覆盖确认、匹配规则、编辑版本

function regenEnv(name, { onLlmStatus = null, checkModels = null, transcribe = null, gate = null } = {}) {
  const paths = createWorkspacePaths({ dataRoot: join(dir, name) });
  const meetingStore = createMeetingStore({ paths });
  const accounts = {
    async getActiveBackend() {
      if (gate) await gate.promise;
      return { ok: true, cfg: { serverUrl: 'https://mock.local' }, account: { id: 'em_1', openId: 'ou_me', name: '张三' } };
    },
    async runBackend(fn) {
      const active = await this.getActiveBackend();
      return { ok: true, value: await fn(active.cfg, active.account), account: active.account };
    },
  };
  const apiClient = {
    async getDirectory() { return [{ id: 'ou_me', name: '张三', feishuOpenId: 'ou_me', aliases: [], external: false }]; },
    async getCalendarAttendees() { return null; },
    async getLlmStatus() {
      if (onLlmStatus) return onLlmStatus(meetingStore);
      return { configured: true, model: 'deepseek-flash' };
    },
  };
  const provider = () => new MockProvider({
    chapters: [{ chapters: [{ title: '验证排期', startSegmentId: 'seg-0001', endSegmentId: 'seg-0012', summary: '排期与验证。' }] }],
    minutes: [{ title: '季度履约复盘会', overview: '重新整理后的概要。', conclusions: [{ text: '本周五前完成验证', evidence: ['seg-0002'] }], decisions: [], openQuestions: [] }],
    todos: [{ todos: [{ title: '完成双轨录音实机验证', detail: '', ownerMention: '我', ownerSegmentId: 'seg-0002', dueText: '本周五前', evidence: ['seg-0002'] }] }],
  });
  const runner = createPipelineRunner({
    accounts,
    meetingStore,
    transcriberManager: {
      async checkModels() { return checkModels ? checkModels() : { ready: true }; },
      async transcribe(...args) { if (transcribe) return transcribe(...args); throw new Error('not expected'); },
    },
    voiceprintManager: null,
    knowledgeSync: null,
    paths,
    apiClient,
    createProvider: () => provider(),
  });
  return { paths, meetingStore, accounts, runner };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test('keepPushedTodos only merges the same owner, lets several new todos fold into one pushed task and remaps old evidence', () => {
  const pushed = { id: 'p1', title: '提交验收报告', ownerPersonId: 'ou_jia', feishuTaskId: 't1', status: 'pushed', evidence: ['seg-0002', 'seg-0099'] };
  // 乙的同名待办排在前面：不能吞掉乙的任务，也不能把乙的出处写给甲
  const merged = keepPushedTodos([pushed], [
    { id: 'n1', title: '提交验收报告', ownerPersonId: 'ou_yi', evidence: ['seg-0005'] },
    { id: 'n2', title: '提交验收报告', ownerPersonId: 'ou_jia', evidence: ['seg-0006'] },
  ]);
  assert.deepEqual(merged.map((t) => t.id), ['p1', 'n1']);
  assert.deepEqual(merged[0].evidence, ['seg-0006']);

  // 同一负责人的两条新待办都和已推送那条是同一件事：都不再列出，出处合并
  const p2 = { id: 'p2', title: '核对合同回款验收节点', ownerPersonId: 'ou_me', feishuTaskId: 't2', evidence: ['seg-0001'] };
  const folded = keepPushedTodos([p2], [
    { id: 'a', title: '核对合同回款情况', ownerPersonId: 'ou_me', evidence: ['seg-0001'] },
    { id: 'b', title: '核对回款验收节点', ownerPersonId: 'ou_me', evidence: ['seg-0003', 'seg-0001'] },
  ]);
  assert.deepEqual(folded.map((t) => t.id), ['p2']);
  assert.deepEqual(folded[0].evidence, ['seg-0001', 'seg-0003']);

  // 新待办的负责人没对上通讯录：不自动合并，留给暂存时的疑似重复提示
  const unresolved = keepPushedTodos([pushed], [{ id: 'c', title: '提交验收报告', ownerPersonId: null, ownerMention: '甲', evidence: [] }]);
  assert.deepEqual(unresolved.map((t) => t.id), ['p1', 'c']);

  // 重新转写后，没匹配上的已推送待办按时间换算出处；旧稿里没有的编号丢掉
  const oldSegs = makeSegments(5); // seg-0002 从 8000ms 开始
  const newSegs = [
    { id: 'seg-0001', start: 0, end: 3000 },
    { id: 'seg-0002', start: 3000, end: 7500 },
    { id: 'seg-0003', start: 7500, end: 9500 },
  ];
  const remapped = keepPushedTodos([pushed], [], { remapEvidence: evidenceRemapper(oldSegs, newSegs) });
  assert.deepEqual(remapped[0].evidence, ['seg-0003']);
});

test('pipeline keeps Feishu IDs and knowledge settings written while the model was running', async () => {
  const id = 'rec-race';
  const env = regenEnv('race', {
    onLlmStatus(store) {
      // 模拟模型生成期间：用户推送了一条待办、并关闭了知识库同步
      const m = store.getMeeting(id, { includeTranscript: false });
      store.patchMeeting(id, {
        knowledge: { off: true },
        todos: m.todos.map((t) => (t.id === `${id}.a.t2` ? { ...t, status: 'pushed', feishuTaskId: 'task_2', feishuTaskUrl: 'https://f/2' } : t)),
      });
      return { configured: true, model: 'deepseek-flash' };
    },
  });
  seedMeeting(env.meetingStore, id, {
    todos: [{ id: `${id}.a.t2`, title: '准备季度汇报材料', ownerMention: '李四', ownerPersonId: 'ou_li', status: 'draft', evidence: ['seg-0003'] }],
  });
  const meeting = await env.runner.regenerateMinutes(id);
  assert.equal(meeting.minutes.overview, '重新整理后的概要。');
  assert.ok(meeting.todos.some((t) => t.feishuTaskId === 'task_2'), '生成期间写入的飞书任务编号不能丢');
  assert.equal(meeting.knowledge.off, true, '生成期间关掉的知识库同步不能被恢复');
  assert.equal(meeting.status, 'review');
});

test('pipeline refuses to overwrite edited minutes without consent, from any entry point', async () => {
  const id = 'rec-consent';
  const env = regenEnv('consent');
  seedMeeting(env.meetingStore, id);
  env.meetingStore.updateMinutes(id, { overview: '人工改过' });
  await assert.rejects(() => env.runner.regenerateMinutes(id), (err) => err.code === 'MINUTES_EDITED');
  await assert.rejects(() => env.runner.retry(id), (err) => err.code === 'MINUTES_EDITED');
  assert.equal(env.meetingStore.getMeeting(id).minutes.overview, '人工改过');
  const done = await env.runner.regenerateMinutes(id, { overwriteEdits: true });
  assert.equal(done.minutes.overview, '重新整理后的概要。');
  assert.equal(done.minutes.editedAt, undefined);
});

test('meeting todo RPC requires a current revision, isolates directory assignments and schedules sync on success', async () => {
  const id = 'rec-todo-rpc';
  const env = regenEnv('todo-rpc');
  const owner = { accountId: 'em_1', serverOrigin: 'https://mock.local', openId: 'ou_me' };
  const draft = { id: 't1', title: '对账', ownerPersonId: 'ou_1', external: false, status: 'draft' };
  seedMeeting(env.meetingStore, id, { owner, todos: [draft] });
  let active = owner;
  const syncs = [];
  const lookups = [];
  env.runner.loadDirectory = async (...args) => {
    lookups.push(args);
    return [{ id: 'ou_2' }, { id: 'ext', external: true }];
  };
  const handlers = createEchoMindRemoteHandlers({
    accounts: { currentOwner: () => active }, meetingStore: env.meetingStore, pipelineRunner: env.runner,
    knowledgeSync: { getStatus: () => ({}), scheduleSync: (meetingId) => syncs.push(meetingId) },
  });
  const { meeting } = await handlers.getMeetingDetail(id);
  const revision = meeting.todosRevision;
  assert.equal(revision, todosRevision([draft]));
  for (const missing of [undefined, null, '   ', 1]) {
    await assert.rejects(() => handlers.updateMeetingTodos(id, [], missing), { code: 'INVALID_REQUEST' });
  }
  await assert.rejects(() => handlers.updateMeetingTodos('missing', [], revision), { code: 'NOT_FOUND' });
  for (const other of [{ ...owner, accountId: 'em_2' }, { ...owner, serverOrigin: 'https://other.local' }, null]) {
    active = other;
    await assert.rejects(() => handlers.updateMeetingTodos(id, [{ ...draft, ownerPersonId: 'ou_2' }], revision),
      { code: 'ACCOUNT_MISMATCH' });
    await assert.rejects(() => handlers.updateMeetingTodos(id, [draft, { title: '跟进', ownerPersonId: 'ou_1' }], revision),
      { code: 'ACCOUNT_MISMATCH' });
  }
  assert.deepEqual(syncs, []);
  const saved = await handlers.updateMeetingTodos(id, [{ ...draft, title: '对账修订' }, { title: '回访', external: true }], revision);
  assertLossless(saved);
  assert.equal(saved.meetingId, id);
  assert.equal(saved.status, 'review');
  assert.equal(saved.todos[0].ownerPersonId, 'ou_1');
  assert.equal(saved.todosRevision, todosRevision(saved.todos));
  assert.notEqual(saved.todosRevision, revision);
  await assert.rejects(() => handlers.updateMeetingTodos(id, [], revision), { code: 'TODOS_CHANGED' });
  assert.deepEqual(syncs, [id]);
  assert.deepEqual(lookups, []);
  active = owner;
  for (const ownerPersonId of ['foreign', 'ext']) {
    await assert.rejects(handlers.updateMeetingTodos(id, [{ title: '新增', ownerPersonId }], saved.todosRevision),
      { code: 'INVALID_REQUEST', message: /不在当前账户的通讯录/u });
  }
  const signal = new AbortController().signal;
  const assigned = await handlers.updateMeetingTodos(id, [{ ...draft, ownerPersonId: 'ou_2' }], saved.todosRevision, signal);
  assert.deepEqual(lookups.at(-1), [false, signal, owner]);
  assert.equal(assigned.todos[0].ownerPersonId, 'ou_2');
  assert.equal((await handlers.getMeetingDetail(id)).meeting.todosRevision, assigned.todosRevision);
  assert.deepEqual(syncs, [id, id]);
  env.meetingStore.saveMeeting({ ...env.meetingStore.getMeeting(id), id: 'legacy', owner: null, recorderId: 'ou_other' });
  await assert.rejects(handlers.updateMeetingTodos('legacy', [{ title: '新增', ownerPersonId: 'ou_2' }], assigned.todosRevision),
    { code: 'ACCOUNT_MISMATCH' });
  active = null;
  await handlers.updateMeetingTodos('legacy', [{ ...assigned.todos[0], ownerPersonId: null }], assigned.todosRevision);
  assert.equal(lookups.length, 3);
});

test('an account switch or push while checking the directory prevents the pending todo write', async () => {
  const { meetingStore, runner } = regenEnv('todo-directory-race');
  const owner = { accountId: 'em_1', serverOrigin: 'https://mock.local', openId: 'ou_me' };
  let active = owner;
  const id = 'rec-directory-race';
  seedMeeting(meetingStore, id, { owner });
  const rpc = createEchoMindRemoteHandlers({ accounts: { currentOwner: () => active }, meetingStore, pipelineRunner: runner });
  for (const code of ['ACCOUNT_MISMATCH', 'MEETING_BUSY']) {
    const gate = deferred();
    runner.loadDirectory = () => gate.promise;
    const saving = rpc.updateMeetingTodos(id, [{ title: '关联', ownerPersonId: 'ou_2' }], todosRevision([]));
    const release = code === 'MEETING_BUSY' ? runner.beginPush(id) : null;
    if (!release) active = null;
    gate.resolve([{ id: 'ou_2' }]);
    await assert.rejects(saving, { code });
    release?.();
    active = owner;
  }
  assert.deepEqual(meetingStore.getMeeting(id).todos, []);
});

test('todo writes refuse persisted recording, transcribing and waiting states even without live jobs', async () => {
  const { accounts, meetingStore, runner } = regenEnv('todo-waits');
  const rpc = createEchoMindRemoteHandlers({ accounts, meetingStore, pipelineRunner: runner });
  const id = 'rec-await';
  seedMeeting(meetingStore, id);
  for (const status of ['recording', 'transcribing', 'waiting_models', 'waiting_auth', 'waiting_binary', 'ready']) {
    meetingStore.patchMeeting(id, { status, pendingProcess: status === 'ready' ? { reason: 'models' } : null });
    await assert.rejects(rpc.updateMeetingTodos(id, [{ title: '手工待办' }], todosRevision([])), { code: 'MEETING_BUSY' });
  }
  assert.equal(meetingStore.getMeeting(id).todosEditedAt, undefined);
});

test('todo additions, edits and deleting the last draft require versioned overwrite consent', async () => {
  const { accounts, meetingStore, runner } = regenEnv('todo-consent');
  const id = 'rec-todo-consent';
  const rpc = createEchoMindRemoteHandlers({ accounts, meetingStore, pipelineRunner: runner });
  const initial = seedMeeting(meetingStore, id);
  assert.equal(manualEditsRevision(initial), minutesRevision(initial.minutes));
  const added = await rpc.updateMeetingTodos(id, [{ title: '补充' }], todosRevision([]));
  const edited = await rpc.updateMeetingTodos(id, [{ ...added.todos[0], title: '修订' }], added.todosRevision);
  const removed = await rpc.updateMeetingTodos(id, [], edited.todosRevision);
  assert.equal(new Set([added, edited, removed].map((r) => r.todosEditedAt)).size, 3);
  const { meeting } = await rpc.getMeetingDetail(id);
  assert.ok(meeting.todosEditedAt);
  assert.equal(meeting.minutesRevision, minutesRevision(initial.minutes) + '|todos:' + removed.todosEditedAt);
  for (const revision of [undefined, edited.minutesRevision]) {
    await assert.rejects(rpc.regenerateMinutes(id, true, revision), { code: 'MINUTES_EDITED' });
    await assert.rejects(rpc.rediarizeMeeting(id, 'online', null, true, revision), { code: 'MINUTES_EDITED' });
    await assert.rejects(runner.rediarize(id, {}, { overwriteEdits: true, consentRevision: revision }), { code: 'MINUTES_EDITED' });
  }
  const minutes = await rpc.updateMeetingMinutes(id, { overview: '新摘要' }, meeting.minutesRevision);
  assert.equal(minutes.minutesRevision, manualEditsRevision(meetingStore.getMeeting(id)));
  const result = await runner.regenerateMinutes(id, { overwriteEdits: true, consentRevision: minutes.minutesRevision });
  assert.equal(result.todosEditedAt, null);
  assert.equal(manualEditsRevision(result), minutesRevision(result.minutes));
});

test('regeneration cannot overwrite a new todo edit made during processing', async () => {
  const id = 'rec-todo-race';
  const env = regenEnv('todo-race', { onLlmStatus(store) {
    store.updateTodos(id, [{ title: '处理中另存' }], todosRevision([]));
    return { configured: true, model: 'deepseek-flash' };
  } });
  seedMeeting(env.meetingStore, id);
  await assert.rejects(env.runner.regenerateMinutes(id), { code: 'MINUTES_EDITED' });
  assert.equal(env.meetingStore.getMeeting(id).todos[0].title, '处理中另存');
});

test('a starting pipeline already counts as busy: edits, pushes and a second regenerate are refused', async () => {
  const id = 'rec-busy';
  const gate = deferred();
  const env = regenEnv('busy', { gate, onLlmStatus: () => ({ configured: false }) });
  seedMeeting(env.meetingStore, id);
  const handlers = createEchoMindRemoteHandlers({
    accounts: env.accounts,
    meetingStore: env.meetingStore,
    pipelineRunner: env.runner,
    knowledgeSync: null,
  });

  const running = env.runner.regenerateMinutes(id);
  assert.equal(env.runner.getJob(id), null); // 还没发出第一条进度
  assert.equal(env.runner.isRunning(id), true);
  await assert.rejects(() => handlers.updateMeetingTodos(id, [], todosRevision([])), { code: 'MEETING_BUSY' });
  await assert.rejects(() => handlers.updateMeetingMinutes(id, { overview: '想改' }), (err) => err.code === 'MEETING_BUSY');
  await assert.rejects(() => handlers.regenerateMinutes(id, true), (err) => err.code === 'MEETING_BUSY');
  assert.throws(() => env.runner.beginPush(id), (err) => err.code === 'MEETING_BUSY');

  gate.resolve();
  await running.catch(() => {}); // 服务端没配模型：失败后恢复原状态
  assert.equal(env.runner.isBusy(id), false);
  assert.equal(env.meetingStore.getMeeting(id).minutes.overview, '明确了月底前的两项交付。');

  // 推送期间反过来也不许重新生成；另一张确认卡也不能同时推（会在飞书重复建任务）
  const release = env.runner.beginPush(id);
  await assert.rejects(() => handlers.updateMeetingTodos(id, [], todosRevision([])), { code: 'MEETING_BUSY' });
  assert.throws(() => env.runner.beginPush(id), (err) => err.code === 'MEETING_BUSY');
  await assert.rejects(() => handlers.regenerateMinutes(id, true), (err) => err.code === 'MEETING_BUSY');
  await assert.rejects(() => env.runner.regenerateMinutes(id), (err) => err.code === 'MEETING_BUSY');
  await assert.rejects(() => handlers.updateMeetingMinutes(id, { overview: '想改' }), (err) => err.code === 'MEETING_BUSY');
  release();
  release(); // 重复释放不影响下一次占用
  assert.equal(env.runner.isBusy(id), false);
  env.runner.beginPush(id)();
});

test('a rediarize waiting for speech models resumes with its original scene and overwrite consent', async () => {
  const id = 'rec-wait';
  let ready = false;
  const seenScenes = [];
  const env = regenEnv('wait', {
    checkModels: () => ({ ready }),
    transcribe: async (_id, _dir, opts) => {
      seenScenes.push(opts.scene);
      throw new Error('stop after transcribe');
    },
  });
  seedMeeting(env.meetingStore, id);
  env.meetingStore.updateMinutes(id, { overview: '人工改过' });

  await assert.rejects(() => env.runner.rediarize(id, { scene: 'in-person', speakers: 3 }), (err) => err.code === 'MINUTES_EDITED');
  await env.runner.rediarize(id, { scene: 'in-person', speakers: 3 }, { overwriteEdits: true });
  assert.equal(env.runner.getJob(id).step, 'models');
  assert.equal(env.runner.isBusy(id), true); // 等模型期间也不许改纪要
  const handlers = createEchoMindRemoteHandlers({ accounts: env.accounts, meetingStore: env.meetingStore, pipelineRunner: env.runner });
  await assert.rejects(() => handlers.updateMeetingTodos(id, [], todosRevision([])), { code: 'MEETING_BUSY' });

  ready = true;
  env.runner.resumeWaitingModelsJobs();
  for (let i = 0; i < 50 && seenScenes.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seenScenes, ['in-person']);
});

test('minutes edits check the revision, validate types and only accept known evidence', () => {
  const meeting = {
    title: '旧标题',
    minutes: {
      title: '旧标题',
      overview: '旧概要',
      chapters: [],
      conclusions: [{ text: '旧结论', evidence: ['seg-0001'] }],
      decisions: [],
      openQuestions: [],
      generation: GENERATION,
      editedAt: '2026-12-04T08:00:00.000Z',
    },
    transcript: { segments: makeSegments(3) },
  };
  const rev = minutesRevision(meeting.minutes);
  assert.ok(rev.startsWith(GENERATION.generatedAt + '|2026-12-04T08:00:00.000Z|'));
  assert.ok(applyMinutesEdit(meeting, { overview: '新' }, 'x', rev));
  assert.throws(() => applyMinutesEdit(meeting, { overview: '新' }, 'x', `${GENERATION.generatedAt}|`), (err) => err.code === 'MINUTES_CHANGED');

  assert.throws(() => applyMinutesEdit(meeting, { overview: {} }, 'x'), /会议概要必须是文字/u);
  assert.throws(() => applyMinutesEdit(meeting, { conclusions: ['原结论'] }, 'x'), /纪要条目的格式不对/u);
  assert.throws(() => applyMinutesEdit(meeting, { conclusions: [{ text: 1 }] }, 'x'), /纪要条目必须是文字/u);
  assert.throws(() => applyMinutesEdit(meeting, { chapters: [null] }, 'x'), /议题修订内容的格式不对/u);

  // 只剩纪要、没有逐字稿的旧会议：只认纪要里原有的出处
  const legacy = { ...meeting, transcript: null };
  const { minutes } = applyMinutesEdit(legacy, { conclusions: [{ text: '旧结论', evidence: ['seg-0001', 'seg-9999'] }] }, 'x');
  assert.deepEqual(minutes.conclusions[0].evidence, ['seg-0001']);
});

test('transcript pages carry a revision that changes when sentences are re-split', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'revision') });
  const store = createMeetingStore({ paths });
  seedMeeting(store, 'rec-rev');
  const before = store.getTranscriptPage('rec-rev', { offset: 0, limit: 5 });
  assert.equal(store.getTranscriptPage('rec-rev', { offset: 5, limit: 5 }).revision, before.revision);
  const m = store.getMeeting('rec-rev');
  store.saveMeeting({ ...m, transcript: { ...m.transcript, segments: makeSegments(13) } });
  assert.notEqual(store.getTranscriptPage('rec-rev', { offset: 5, limit: 5 }).revision, before.revision);
});

test('marks are kept in full instead of being cut at 500', () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ atMs: i * 1000 }));
  assert.equal(normalizeMarks(many).length, 600);
});

test('confirm push refuses cards from before a regenerate and keeps review status after a partial push', async () => {
  const host = createHost();
  const created = [];
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'confirm'),
    apiClient: {
      async getDirectory() { return []; },
      async createFeishuTask(_cfg, task) {
        const guid = `task_${created.length + 1}`;
        created.push({ guid, task });
        return { guid, url: `https://feishu.cn/task/${guid}` };
      },
    },
    enableBackgroundTimers: false,
  });
  try {
    seedMeeting(inst.meetingStore, 'rec-confirm', {
      todos: [
        { id: 'rec-confirm.a.t1', title: '核对合同回款节点', ownerMention: '我', status: 'draft', evidence: ['seg-0001'] },
        { id: 'rec-confirm.a.t2', title: '准备季度汇报材料', ownerMention: '我', status: 'draft', evidence: ['seg-0003'] },
      ],
    });
    signIn(inst);
    const stage = host.tools.get('echomind_stage_todo_push');
    const cardA = await stage.execute({ meetingId: 'rec-confirm' }, {});
    const cardB = await stage.execute({ meetingId: 'rec-confirm' }, {});

    // 只推第一条：会议仍是待确认，不能整场标成已推送
    const onlyFirst = cardA.todos.map((t, i) => ({ ...t, selected: i === 0 }));
    const res = await inst.remoteHandlers.confirmPushTodos(cardA.draftId, onlyFirst);
    assert.equal(res.status, 'pushed');
    assert.equal(created.length, 1);
    assert.equal(inst.meetingStore.getMeeting('rec-confirm').status, 'review');

    // 纪要重新生成后待办换了批次：旧卡片不能再推
    const m = inst.meetingStore.getMeeting('rec-confirm');
    inst.meetingStore.patchMeeting('rec-confirm', {
      todos: [m.todos[0], { id: 'rec-confirm.b.t1', title: '准备季度汇报材料', ownerMention: '我', status: 'draft', evidence: ['seg-0003'] }],
    });
    await assert.rejects(
      () => inst.remoteHandlers.confirmPushTodos(cardB.draftId, cardB.todos),
      (err) => err.code === 'DRAFT_STALE',
    );
    assert.equal(created.length, 1);
  } finally {
    inst.dispose();
  }
});


// ---------------------------------------------------------------------------
// 7. 定向复审后的修复

test('pushed todos only absorb new ones whose owner is certain when nobody is in the directory', () => {
  // 0.2.1 起推送的记录（记了原标题）：说话人编号随重新分离换算过，可以拿来比
  const pushedTo = (mention, speaker) => ({
    id: 'p', title: '提交验收报告', sourceTitle: '提交验收报告', ownerMention: mention, ownerSpeakerId: speaker, ownerPersonId: null,
    feishuTaskId: 't', status: 'pushed', evidence: ['seg-0001'],
  });
  const fresh = (mention, speaker) => ({
    id: 'n', title: '提交验收报告', ownerMention: mention, ownerSpeakerId: speaker, ownerPersonId: null, evidence: ['seg-0009'],
  });
  const ids = (list) => list.map((t) => t.id);

  // 同一个人（S1）分别点名甲和乙：引擎记的说话人是派活的人，不能据此认成同一负责人
  const otherPerson = keepPushedTodos([pushedTo('甲', 'S1')], [fresh('乙', 'S1')]);
  assert.deepEqual(ids(otherPerson), ['p', 'n']);
  assert.deepEqual(otherPerson[0].evidence, ['seg-0001']);
  // 称呼一样就是同一人，哪怕换了人派活
  assert.deepEqual(ids(keepPushedTodos([pushedTo('甲', 'S1')], [fresh('甲', 'S2')])), ['p']);

  // 「我来」：比说话人；重新转写过的说话人编号对不上，不认
  assert.deepEqual(ids(keepPushedTodos([pushedTo('我', 'S1')], [fresh('我', 'S1')])), ['p']);
  assert.deepEqual(ids(keepPushedTodos([pushedTo('我', 'S1')], [fresh('我', 'S2')])), ['p', 'n']);
  assert.deepEqual(ids(keepPushedTodos([pushedTo('我', 'S1')], [fresh('我', 'S1')], { speakersComparable: false })), ['p', 'n']);

  // 「你」指不出是谁；一边有负责人一边没有，也不合并
  assert.deepEqual(ids(keepPushedTodos([pushedTo('你', 'S1')], [fresh('你', 'S1')])), ['p', 'n']);
  assert.deepEqual(ids(keepPushedTodos([pushedTo(null, null)], [fresh('甲', 'S1')])), ['p', 'n']);
});

test('evidence remapping stays on the same track and drops sentences without a real overlap', () => {
  const oldSegs = [
    { id: 'seg-0002', track: 'system', start: 8000, end: 11000 },
    { id: 'seg-0007', track: 'mic', start: 20000, end: 23000 },
  ];
  const newSegs = [
    { id: 'seg-0001', track: 'mic', start: 7000, end: 12000 },
    { id: 'seg-0002', track: 'system', start: 8500, end: 10500 },
    { id: 'seg-0003', track: 'mic', start: 15000, end: 19000 }, // 旧句所在时段在新稿里是静音
  ];
  const remap = evidenceRemapper(oldSegs, newSegs);
  assert.deepEqual(remap(['seg-0002']), ['seg-0002']);
  assert.deepEqual(remap(['seg-0007']), []);
});

test('transcript revision also changes when only the wording changes', () => {
  const segs = makeSegments(3);
  const before = transcriptRevision({ segments: segs });
  const after = transcriptRevision({ segments: segs.map((s, i) => (i === 1 ? { ...s, text: `${s.text}（改）` } : s)) });
  assert.notEqual(before, after);
});

test('rediarize keeps a knowledge-sync switch turned off while it was transcribing', async () => {
  const id = 'rec-kb';
  let env = null;
  let transcript = null;
  env = regenEnv('kb', {
    transcribe: async () => {
      env.meetingStore.patchMeeting(id, { knowledge: { off: true } });
      return transcript;
    },
  });
  seedMeeting(env.meetingStore, id);
  transcript = env.meetingStore.getMeeting(id).transcript;
  const done = await env.runner.rediarize(id, { scene: 'online' });
  assert.equal(done.minutes.overview, '重新整理后的概要。');
  assert.equal(env.meetingStore.getMeeting(id).knowledge.off, true);
});

async function settle(check) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
}

test('overwrite consent given before waiting for models does not cover minutes edited during the wait', async () => {
  const id = 'rec-consent-wait';
  let ready = false;
  const scenes = [];
  const env = regenEnv('consent-wait', {
    checkModels: () => ({ ready }),
    transcribe: async (_id, _dir, opts) => { scenes.push(opts.scene); throw new Error('stop'); },
  });
  seedMeeting(env.meetingStore, id);
  env.meetingStore.updateMinutes(id, { overview: '修订 A' });
  await env.runner.rediarize(id, { scene: 'in-person' }, { overwriteEdits: true });
  assert.equal(env.runner.getJob(id).step, 'models');

  // 等待期间纪要在别处又改成了修订 B（界面编辑此时被拦，这里模拟外部写入）
  await new Promise((r) => setTimeout(r, 5));
  env.meetingStore.updateMinutes(id, { overview: '修订 B' });
  ready = true;
  env.runner.resumeWaitingModelsJobs();
  await settle(() => env.runner.isBusy(id) === false);
  assert.deepEqual(scenes, []);
  assert.equal(env.meetingStore.getMeeting(id).minutes.overview, '修订 B');
});

test('a models-ready resume blocked by a push runs once the push finishes', async () => {
  const id = 'rec-resume-push';
  let ready = false;
  const scenes = [];
  const env = regenEnv('resume-push', {
    checkModels: () => ({ ready }),
    transcribe: async (_id, _dir, opts) => { scenes.push(opts.scene); throw new Error('stop'); },
  });
  seedMeeting(env.meetingStore, id);
  await env.runner.rediarize(id, { scene: 'in-person' });
  assert.equal(env.runner.getJob(id).step, 'models');

  const release = env.runner.beginPush(id);
  ready = true;
  assert.deepEqual(env.runner.resumeWaitingModelsJobs(), []);
  assert.equal(env.runner.getJob(id).step, 'models');
  release();
  await settle(() => scenes.length > 0);
  assert.deepEqual(scenes, ['in-person']);
});

// ---------------------------------------------------------------------------
// 8. 0.2.0 整体审查（gpt-6.2-astra）后的修复

test('after a rediarize the kept pushed todo carries the new speaker numbering, so the next regenerate does not swallow someone else', () => {
  // 旧稿：甲是 S1，在 seg-0001 说「我来发报价单」；重新分离后甲变成 S2，S1 成了乙
  const oldSegs = [
    { id: 'seg-0001', speakerId: 'S1', track: 'mic', start: 0, end: 4000 },
    { id: 'seg-0002', speakerId: 'S2', track: 'mic', start: 5000, end: 9000 },
  ];
  const newSegs = [
    { id: 'seg-0001', speakerId: 'S2', track: 'mic', start: 0, end: 4000 },
    { id: 'seg-0002', speakerId: 'S1', track: 'mic', start: 5000, end: 9000 },
  ];
  const self = (id, speaker, seg, extra = {}) => ({
    id, title: '发送报价单', ownerMention: '我', ownerSpeakerId: speaker, ownerPersonId: null, evidence: [seg], ...extra,
  });
  const round1 = keepPushedTodos([self('p', 'S1', 'seg-0001', { feishuTaskId: 't' })], [self('y', 'S1', 'seg-0002')], {
    remapEvidence: evidenceRemapper(oldSegs, newSegs),
    remapOwnerSpeaker: ownerSpeakerRemapper(oldSegs, newSegs),
    speakersComparable: false,
  });
  assert.deepEqual(round1.map((t) => t.id), ['p', 'y']);
  assert.equal(round1[0].ownerSpeakerId, 'S2');
  assert.deepEqual(round1[0].evidence, ['seg-0001']);

  // 下一轮普通重新生成：乙（新 S1）的同名事项照常列出，甲（新 S2）的那条并回已推送任务
  const round2 = keepPushedTodos(round1, [self('y2', 'S1', 'seg-0002'), self('j2', 'S2', 'seg-0001')]);
  assert.deepEqual(round2.map((t) => t.id), ['p', 'y2']);
  assert.deepEqual(round2[0].evidence, ['seg-0001']);
});

test('an old sentence split in two keeps both halves as evidence, and an owner split across speakers is cleared', () => {
  const remap = evidenceRemapper(
    [{ id: 'seg-0001', track: 'mic', start: 0, end: 10000 }],
    [
      { id: 'seg-0001', track: 'mic', start: 0, end: 7000 },
      { id: 'seg-0002', track: 'mic', start: 7000, end: 10000 },
      { id: 'seg-0003', track: 'mic', start: 10000, end: 15000 },
    ],
  );
  assert.deepEqual(remap(['seg-0001']), ['seg-0001', 'seg-0002']);

  const owner = ownerSpeakerRemapper(
    [{ id: 'seg-0001', speakerId: 'S1', track: 'mic', start: 0, end: 10000 }],
    [
      { id: 'seg-0001', speakerId: 'S1', track: 'mic', start: 0, end: 7000 },
      { id: 'seg-0002', speakerId: 'S2', track: 'mic', start: 7000, end: 10000 },
    ],
  );
  assert.equal(owner({ ownerSpeakerId: 'S1', evidence: ['seg-0001'] }), null);
  // 没有可换算的出处：清空，不沿用旧编号
  const cleared = keepPushedTodos([{ id: 'p', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', feishuTaskId: 't', evidence: [] }], [], {
    speakersComparable: false,
  });
  assert.equal(cleared[0].ownerSpeakerId, null);
});

test('same owner, similar wording but no shared sentence: the second deliverable is listed, not folded in', () => {
  const pushed = { id: 'p', title: '向甲方发送年度采购合同', ownerPersonId: 'ou_me', feishuTaskId: 't', evidence: ['seg-0003'] };
  const merged = keepPushedTodos([pushed], [{ id: 'n', title: '向乙方发送年度采购合同', ownerPersonId: 'ou_me', evidence: ['seg-0009'] }]);
  assert.deepEqual(merged.map((t) => t.id), ['p', 'n']);
  assert.deepEqual(merged[0].evidence, ['seg-0003']);
  // 暂存时它会被标成疑似重复、默认不勾
  assert.ok(findPushedLookalike(merged[1], merged));
});

test('a title edited on the card is still recognised after a regenerate; card rows must come from the draft', async () => {
  const host = createHost();
  const created = [];
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'card-title'),
    apiClient: {
      async getDirectory() { return []; },
      async createFeishuTask(_cfg, task) {
        const guid = `task_${created.length + 1}`;
        created.push({ guid, task });
        return { guid, url: `https://feishu.cn/task/${guid}` };
      },
    },
    enableBackgroundTimers: false,
  });
  try {
    seedMeeting(inst.meetingStore, 'rec-card', {
      todos: [{ id: 'rec-card.a.t1', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', status: 'draft', evidence: ['seg-0001'] }],
    });
    signIn(inst);
    const card = await host.tools.get('echomind_stage_todo_push').execute({ meetingId: 'rec-card' }, {});

    // 卡片里混进不属于这次暂存的行（没有 id，或 id 对不上）：拒绝，不建任务
    await assert.rejects(
      () => inst.remoteHandlers.confirmPushTodos(card.draftId, [{ title: '凭空多出来的一条', selected: true }]),
      (err) => err.code === 'INVALID_REQUEST',
    );
    await assert.rejects(
      () => inst.remoteHandlers.confirmPushTodos(card.draftId, [{ ...card.todos[0], id: 'rec-card.x.t9' }]),
      (err) => err.code === 'INVALID_REQUEST',
    );
    assert.equal(created.length, 0);

    // 用户把标题改成 PO-123 再推；前端改不了出处，传了也以草稿为准
    const res = await inst.remoteHandlers.confirmPushTodos(card.draftId, [{ ...card.todos[0], title: 'PO-123', evidence: ['seg-0012'] }]);
    assert.equal(res.status, 'pushed');
    assert.equal(created.length, 1);
    const pushed = inst.meetingStore.getMeeting('rec-card').todos[0];
    assert.equal(pushed.title, 'PO-123');
    assert.equal(pushed.sourceTitle, '发送报价单');
    assert.deepEqual(pushed.evidence, ['seg-0001']);

    // 重新生成又从同一句提取出「发送报价单」：认得出是同一件事，不再列出；疑似重复提示也认原标题
    const fresh = { id: 'rec-card.b.t1', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', evidence: ['seg-0001'] };
    assert.deepEqual(keepPushedTodos([pushed], [fresh]).map((t) => t.id), ['rec-card.a.t1']);
    assert.ok(findPushedLookalike(fresh, [pushed]));
  } finally {
    inst.dispose();
  }
});

test('regenerate is refused while a transcription waits for models or when there is no transcript, and the wait survives', async () => {
  const id = 'rec-wait-regen';
  let ready = false;
  const scenes = [];
  const env = regenEnv('wait-regen', {
    checkModels: () => ({ ready }),
    transcribe: async (_id, _dir, opts) => { scenes.push(opts.scene); throw new Error('stop'); },
  });
  seedMeeting(env.meetingStore, id);
  seedMeeting(env.meetingStore, 'rec-no-transcript', { transcript: null, minutes: null, status: 'failed' });
  const handlers = createEchoMindRemoteHandlers({
    accounts: env.accounts,
    meetingStore: env.meetingStore,
    pipelineRunner: env.runner,
    knowledgeSync: null,
  });

  await assert.rejects(() => handlers.regenerateMinutes('rec-no-transcript', false, ''), (err) => err.code === 'NO_TRANSCRIPT');

  await env.runner.rediarize(id, { scene: 'in-person' });
  assert.equal(env.runner.getJob(id).step, 'models');
  await assert.rejects(() => handlers.regenerateMinutes(id, false, ''), (err) => err.code === 'MEETING_BUSY');
  assert.equal(env.runner.getJob(id).step, 'models');

  ready = true;
  env.runner.resumeWaitingModelsJobs();
  await settle(() => scenes.length > 0);
  assert.deepEqual(scenes, ['in-person']);
});

test('speakers cannot be renamed while the meeting is being processed', async () => {
  const id = 'rec-rename-busy';
  const gate = deferred();
  const env = regenEnv('rename-busy', { gate, onLlmStatus: () => ({ configured: false }) });
  seedMeeting(env.meetingStore, id);
  const handlers = createEchoMindRemoteHandlers({
    accounts: env.accounts,
    meetingStore: env.meetingStore,
    pipelineRunner: env.runner,
    knowledgeSync: null,
  });
  const revision = (await handlers.getMeetingDetail(id)).meeting.transcriptRevision;
  const running = env.runner.regenerateMinutes(id);
  await assert.rejects(() => handlers.renameSpeaker(id, 'S2', 'ou_yi', '乙', false, revision), (err) => err.code === 'MEETING_BUSY');
  gate.resolve();
  await running.catch(() => {});
  const ok = await handlers.renameSpeaker(id, 'S2', null, '乙', false, revision);
  assert.ok(ok);
  assert.equal(env.meetingStore.getMeeting(id, { includeTranscript: true }).transcript.speakers[1].label, '乙');
});

test('an over-long manual edit is refused with the field and length instead of being cut silently', () => {
  const store = createMeetingStore({ paths: createWorkspacePaths({ dataRoot: join(dir, 'too-long') }) });
  const meeting = seedMeeting(store, 'rec-long');
  assert.throws(
    () => applyMinutesEdit(meeting, { overview: '字'.repeat(20_001) }, '2026-12-05T00:00:00Z', minutesRevision(meeting.minutes)),
    (err) => err.code === 'INVALID_REQUEST' && /会议概要太长了（20001 字），最多 20000 字/u.test(err.message),
  );
  assert.throws(
    () => applyMinutesEdit(meeting, { decisions: [{ text: '字'.repeat(5001), evidence: [] }] }, '2026-12-05T00:00:00Z'),
    (err) => err.code === 'INVALID_REQUEST' && /纪要条目太长了/u.test(err.message),
  );
  const ok = applyMinutesEdit(meeting, { overview: '字'.repeat(20_000) }, '2026-12-05T00:00:00Z');
  assert.equal(ok.minutes.overview.length, 20_000);
});

test('get_meeting pages through marks beyond the first 50 and says how many there are', async () => {
  const host = createHost();
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'marks-page'),
    apiClient: { async getDirectory() { return []; } },
    enableBackgroundTimers: false,
  });
  try {
    seedMeeting(inst.meetingStore, 'rec-marks', { marks: Array.from({ length: 60 }, (_, i) => (i + 1) * 1000) });
    const tool = host.tools.get('echomind_get_meeting');
    const first = await tool.execute({ meetingId: 'rec-marks' }, {});
    assertLossless(first);
    assert.equal(first.marks.length, 50);
    assert.equal(first.marksTotal, 60);
    assert.equal(first.marksNextFrom, 50);
    const rest = await tool.execute({ meetingId: 'rec-marks', marksFrom: first.marksNextFrom }, {});
    assert.equal(rest.marks.length, 10);
    assert.equal(rest.marks[9].atMs, 60_000);
    assert.equal(rest.marksFrom, 50);
    assert.equal(rest.marksNextFrom, undefined);
  } finally {
    inst.dispose();
  }
});

// ---------------------------------------------------------------------------
// 9. 0.2.1 定向复审（gpt-6.2-astra）后的修复

test('pushed todos: unmappable old evidence, punctuation-only title differences and split sentences', () => {
  const pushed = { id: 'p', title: '向甲方发送年度采购合同', ownerPersonId: 'ou_me', feishuTaskId: 't', evidence: ['seg-0001'] };
  // 旧出处在新逐字稿里换算不出来：证明不了是同一句话，相似标题不自动并掉
  const unmapped = keepPushedTodos([pushed], [{ id: 'n', title: '向乙方发送年度采购合同', ownerPersonId: 'ou_me', evidence: ['seg-0002'] }], {
    remapEvidence: () => [],
    speakersComparable: false,
  });
  assert.deepEqual(unmapped.map((t) => t.id), ['p', 'n']);
  assert.deepEqual(unmapped[0].evidence, []);

  // 相似度会忽略标点：金额不同的两件事不能当成"标题完全相同"
  const money = { id: 'm', title: '核对 1.25 万元报价', ownerPersonId: 'ou_me', feishuTaskId: 't2', evidence: ['seg-0003'] };
  assert.deepEqual(keepPushedTodos([money], [{ id: 'x', title: '核对 12.5 万元报价', ownerPersonId: 'ou_me', evidence: ['seg-0008'] }]).map((t) => t.id), ['m', 'x']);
  // 字面上完全相同的标题照样合并（出处不重合也一样）
  assert.deepEqual(keepPushedTodos([money], [{ id: 'y', title: '核对  1.25 万元报价 ', ownerPersonId: 'ou_me', evidence: ['seg-0008'] }]).map((t) => t.id), ['m']);

  // 旧句被拆成两句、这一轮只引了后一半：换算出的前一半也留着
  const remap = evidenceRemapper(
    [{ id: 'seg-0001', track: 'mic', start: 0, end: 10000 }],
    [{ id: 'seg-0001', track: 'mic', start: 0, end: 7000 }, { id: 'seg-0002', track: 'mic', start: 7000, end: 10000 }],
  );
  const split = keepPushedTodos([{ ...pushed, title: '发合同' }], [{ id: 'n2', title: '发合同', ownerPersonId: 'ou_me', evidence: ['seg-0002'] }], {
    remapEvidence: remap,
    speakersComparable: false,
  });
  assert.deepEqual(split.map((t) => t.id), ['p']);
  assert.deepEqual(split[0].evidence, ['seg-0001', 'seg-0002']);
});

// ---------------------------------------------------------------------------
// 10. 0.2.1 第二次定向复审后的修复

test('a self-claimed task pushed before 0.2.1 only absorbs new ones that cite the same sentence', () => {
  // 0.2.0 重新分离后出处换算了、编号没换：记录写着 S1（原来是甲），现在 S1 是乙；甲的出处里也有乙的一句回应
  const legacy = { id: 'p', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', ownerPersonId: null, feishuTaskId: 't', evidence: ['seg-0001', 'seg-0002'] };
  // 乙在第三句话里自己认领了同名任务：不能被甲的旧记录吞掉
  const yi = { id: 'y', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', ownerPersonId: null, evidence: ['seg-0003'] };
  const kept = keepPushedTodos([legacy], [yi]);
  assert.deepEqual(kept.map((t) => t.id), ['p', 'y']);
  assert.deepEqual(kept[0].evidence, ['seg-0001', 'seg-0002']);
  // 正常重新生成会引回原来那句话：照常合并，不重复列出
  assert.deepEqual(keepPushedTodos([legacy], [{ ...yi, id: 'j', evidence: ['seg-0001'] }]).map((t) => t.id), ['p']);
  // 0.2.1 起推送的记录编号可信，字面相同的标题照常合并
  assert.deepEqual(keepPushedTodos([{ ...legacy, sourceTitle: '发送报价单' }], [yi]).map((t) => t.id), ['p']);
  // 点了通讯录里的人、或点名称呼的旧记录不靠说话人编号认人，不受影响
  assert.deepEqual(keepPushedTodos([{ ...legacy, ownerPersonId: 'ou_jia' }], [{ ...yi, ownerPersonId: 'ou_jia' }]).map((t) => t.id), ['p']);
});

test('pushed todos with lost evidence or different numbers in the title are not folded in by similarity', () => {
  // 旧出处换算不出来、存成了空的：再生成一次也不能按相似度吞掉另一件事
  const jia = { id: 'p', title: '向甲方发送年度采购合同', ownerPersonId: 'ou_me', feishuTaskId: 't', evidence: ['seg-0001'] };
  const yi = { id: 'n', title: '向乙方发送年度采购合同', ownerPersonId: 'ou_me', evidence: ['seg-0002'] };
  const first = keepPushedTodos([jia], [yi], { remapEvidence: () => [], speakersComparable: false });
  assert.deepEqual(first.map((t) => t.id), ['p', 'n']);
  assert.deepEqual(first[0].evidence, []);
  const second = keepPushedTodos(first, [{ ...yi, id: 'n2' }]);
  assert.deepEqual(second.map((t) => t.id), ['p', 'n2']);
  assert.deepEqual(second[0].evidence, []);

  // 同一句话里布置的两笔报价：出处相同，但金额不同，不是同一件事
  const money = { id: 'm', title: '核对 1.25 万元报价', ownerPersonId: 'ou_me', feishuTaskId: 't2', due: '2026-12-07', evidence: ['seg-0003'] };
  const other = { id: 'x', title: '核对 12.5 万元报价', ownerPersonId: 'ou_me', due: '2026-12-11', evidence: ['seg-0003'] };
  assert.deepEqual(keepPushedTodos([money], [other]).map((t) => t.id), ['m', 'x']);
  // 数字一样、措辞略有出入的照常合并
  assert.deepEqual(keepPushedTodos([money], [{ ...other, title: '核对1.25万元的报价' }]).map((t) => t.id), ['m']);
  // 只有一边有数字的不按数字拦
  assert.deepEqual(keepPushedTodos([{ ...money, title: '核对报价单' }], [{ ...other, title: '核对报价单金额' }]).map((t) => t.id), ['m']);
  // 暂存推送时仍提示疑似重复，默认不勾
  assert.ok(findPushedLookalike(other, [{ ...money, feishuTaskUrl: 'https://f/t2' }]));
});

test('tasks pushed before 0.2.1 are flagged when a new todo cites the same sentence; newer pushes go by title', () => {
  const old = { id: 'p', title: 'PO-123', ownerMention: '我', ownerSpeakerId: 'S1', ownerPersonId: null, feishuTaskId: 't', feishuTaskUrl: 'https://f/t', evidence: ['seg-0001'] };
  const fresh = { title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', ownerPersonId: null, evidence: ['seg-0001'] };
  assert.deepEqual(findPushedLookalike(fresh, [old]), { title: 'PO-123', url: 'https://f/t' });
  // 旧编号换了人、或者后来对上了通讯录：负责人字段对不上也照样提示（只是默认不勾）
  assert.deepEqual(findPushedLookalike({ ...fresh, ownerSpeakerId: 'S2' }, [old]), { title: 'PO-123', url: 'https://f/t' });
  assert.deepEqual(findPushedLookalike({ ...fresh, ownerPersonId: 'ou_me' }, [old]), { title: 'PO-123', url: 'https://f/t' });
  // 没引同一句话的不提示
  assert.equal(findPushedLookalike({ ...fresh, evidence: ['seg-0004'] }, [old]), null);
  // 0.2.1 起推送的记了原标题：同一句话里布置的另一件事不会被误标
  const tracked = { ...old, title: '机场接送', sourceTitle: '订车去机场' };
  assert.equal(findPushedLookalike({ ...fresh, title: '归档发票' }, [tracked]), null);
  assert.deepEqual(findPushedLookalike({ ...fresh, title: '订车去机场' }, [tracked]), { title: '机场接送', url: 'https://f/t' });
});

test('speaker renames carry the transcript revision the form was opened on', async () => {
  const env = regenEnv('rename-rev');
  const id = 'rec-rename-rev';
  seedMeeting(env.meetingStore, id);
  const handlers = createEchoMindRemoteHandlers({
    accounts: env.accounts,
    meetingStore: env.meetingStore,
    pipelineRunner: env.runner,
    knowledgeSync: null,
  });
  const detail = await handlers.getMeetingDetail(id);
  const page = await handlers.getTranscriptPage(id, 0, 5, '', '', '');
  assert.equal(detail.meeting.transcriptRevision, page.revision);

  await assert.rejects(() => handlers.renameSpeaker(id, 'S2', null, '乙', false, ''), (err) => err.code === 'INVALID_REQUEST');
  // 表单打开后逐字稿被重新切分：同一个编号可能已经是别人，拒绝
  const m = env.meetingStore.getMeeting(id, { includeTranscript: true });
  env.meetingStore.saveMeeting({ ...m, transcript: { ...m.transcript, segments: m.transcript.segments.map((seg) => ({ ...seg, speakerId: 'S1' })) } });
  await assert.rejects(
    () => handlers.renameSpeaker(id, 'S2', null, '乙', false, detail.meeting.transcriptRevision),
    (err) => err.code === 'TRANSCRIPT_CHANGED',
  );
  const fresh = await handlers.getMeetingDetail(id);
  const ok = await handlers.renameSpeaker(id, 'S2', null, '乙', false, fresh.meeting.transcriptRevision);
  assert.ok(ok);
  // 改名不改逐字稿版本，接着再改不用刷新
  assert.equal((await handlers.getMeetingDetail(id)).meeting.transcriptRevision, fresh.meeting.transcriptRevision);
});

test('edit length counts characters, not UTF-16 units; marks can be described one page at a time', () => {
  const store = createMeetingStore({ paths: createWorkspacePaths({ dataRoot: join(dir, 'codepoints') }) });
  const meeting = seedMeeting(store, 'rec-cp', { marks: [1000, 2000, 3000, 4000] });
  const title = `${'题'.repeat(199)}𠮷`;
  assert.equal(applyMinutesEdit(meeting, { title }, '2026-12-05T00:00:00Z').title, title);
  assert.throws(
    () => applyMinutesEdit(meeting, { title: `${title}题` }, '2026-12-05T00:00:00Z'),
    (err) => /会议标题太长了（201 字），最多 200 字/u.test(err.message),
  );
  assert.deepEqual(describeMarks(meeting, { offset: 1, limit: 2 }).map((m) => m.atMs), [2000, 3000]);
  assert.equal(describeMarks(meeting).length, 4);
});

test('pushing without editing the title still records the extracted title, marking the record as 0.2.1', async () => {
  const host = createHost();
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, 'card-source-title'),
    apiClient: {
      async getDirectory() { return []; },
      async createFeishuTask() { return { guid: 'task_1', url: 'https://feishu.cn/task/task_1' }; },
    },
    enableBackgroundTimers: false,
  });
  try {
    seedMeeting(inst.meetingStore, 'rec-src', {
      todos: [{ id: 'rec-src.a.t1', title: '发送报价单', ownerMention: '我', ownerSpeakerId: 'S1', status: 'draft', evidence: ['seg-0001'] }],
    });
    signIn(inst);
    const card = await host.tools.get('echomind_stage_todo_push').execute({ meetingId: 'rec-src' }, {});
    await inst.remoteHandlers.confirmPushTodos(card.draftId, [card.todos[0]]);
    const pushed = inst.meetingStore.getMeeting('rec-src').todos[0];
    assert.equal(pushed.feishuTaskId, 'task_1');
    assert.equal(pushed.sourceTitle, '发送报价单');
  } finally {
    inst.dispose();
  }
});

test('a voice sample taken while the speakers were re-split is not stored for the named person', async () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'vp-guard') });
  const store = createMeetingStore({ paths });
  seedMeeting(store, 'rec-vp');
  store.renameSpeaker('rec-vp', 'S2', { personId: 'ou_jia', label: '甲' });
  const revisionNow = () => transcriptRevision(store.getMeeting('rec-vp', { includeTranscript: true }).transcript);
  let resplitWhileSampling = false;
  const samples = [];
  const voiceprints = createVoiceprintManager({
    accounts: {
      async getActiveBackend() {
        return { ok: true, cfg: { serverUrl: 'https://mock.local' }, account: { id: 'em_1', openId: 'ou_me', name: '张三' } };
      },
      async runBackend(fn) {
        const active = await this.getActiveBackend();
        return { ok: true, value: await fn(active.cfg, active.account), account: active.account };
      },
    },
    meetingStore: store,
    transcriberManager: {
      async extractVoices() {
        if (resplitWhileSampling) {
          // 取样期间另一次重新分离完成：S1、S2 对调
          const m = store.getMeeting('rec-vp', { includeTranscript: true });
          store.saveMeeting({
            ...m,
            transcript: { ...m.transcript, segments: m.transcript.segments.map((seg) => ({ ...seg, speakerId: seg.speakerId === 'S1' ? 'S2' : 'S1' })) },
          });
        }
        return [{ speakerId: 'S2', vector: [0.1, 0.2], seconds: 12 }];
      },
    },
    paths,
    apiClient: {
      async listVoiceprints() { return { voiceprints: [{ openId: 'ou_jia', status: 'agreed' }] }; },
      async addVoiceprintSample(_cfg, openId, sample) { samples.push({ openId, sample }); return { openId, status: 'agreed' }; },
    },
    enableBackgroundTimer: false,
  });

  resplitWhileSampling = true;
  await assert.rejects(
    () => voiceprints.rememberSpeakerVoice({ meetingId: 'rec-vp', speakerId: 'S2', openId: 'ou_jia', revision: revisionNow() }),
    (err) => err.code === 'TRANSCRIPT_CHANGED',
  );
  assert.equal(samples.length, 0);

  resplitWhileSampling = false;
  const res = await voiceprints.rememberSpeakerVoice({ meetingId: 'rec-vp', speakerId: 'S2', openId: 'ou_jia', revision: revisionNow() });
  assert.equal(res.value.status, 'saved');
  assert.deepEqual(samples.map((x) => x.openId), ['ou_jia']);
  voiceprints.dispose();
});

import { existsSync } from 'node:fs';
import { ApiError } from './api-client.js';
import { TODO_CANCELLED_RECORD_TYPE, MINUTES_PRESENTED_RECORD_TYPE, projectTurnEvents } from './event-projection.js';

function companyFixture(t, name, api = {}, options = {}) {
  const host = createHost();
  const events = [];
  const session = { header: { cwd: join(dir, name, 'workspace') }, cwd: dir, snapshotEvents: () => [{ type: 'turn/start', data: { turn: 7 } }] };
  host.ctx.sessions = { get: () => session };
  const calls = [];
  const inst = setupEchoMind(host.ctx, {
    dataRoot: join(dir, name), enableBackgroundTimers: false,
    appendPluginRecord(_session, type, data) { events.push({ type, data }); },
    apiClient: {
      async getDirectory(cfg) { calls.push('dir-' + cfg.token); return [{ id: 'same', name: cfg.token + '-company' }]; },
      async getCalendarAttendees(cfg) { calls.push('calendar-' + cfg.token); return null; },
      async getLlmStatus(cfg) { calls.push('llm-' + cfg.token); return { configured: true }; },
      async putMeetingMinutes(cfg) { calls.push('put-' + cfg.token); return {}; },
      async withdrawMeetingMinutes(cfg) { calls.push('withdraw-' + cfg.token); return {}; },
      ...api,
    },
    ...options,
  });
  t.after(() => inst.dispose());
  inst.paths.ensureDir(inst.paths.dataRoot);
  const serverUrl = 'https://mock.local';
  const accounts = ['a', 'b'].map((id) => ({ id: 'em_' + id, openId: 'ou_' + id, name: id, joinCode: id.toUpperCase() }));
  writeFileSync(inst.paths.configPath, JSON.stringify({ serverUrl, accounts, activeAccountId: 'em_a' }));
  const records = {};
  for (const a of accounts) records['echomind/acct-' + a.name] = { kind: 'grant', payload: { token: a.name, serverUrl, openId: a.openId } };
  writeFileSync(inst.paths.credentialsPath, JSON.stringify({ records }));
  const owner = inst.accounts.currentOwner();
  seedMeeting(inst.meetingStore, 'rec-owned', {
    owner, recorderId: owner.openId,
    todos: ['t1', 't2'].map((id) => ({ id, title: '任务' + id, status: 'draft', evidence: ['seg-0001'] })),
  });
  return { ...inst, host, events, calls, owner, session };
}

test('a stale card fails before the first task, while another card can retry already pushed rows', async (t) => {
  const sent = [];
  const inst = companyFixture(t, 'stale-inline', {
    async createFeishuTask(_cfg, task) { sent.push(task); return { guid: 'task-' + sent.length }; },
  });
  const meetingId = 'rec-owned';
  const stage = () => inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId }, {});
  const card = await stage();
  assert.ok(!Object.hasOwn(card.todos[0], 'sourceRevision'));
  const { meeting } = await inst.remoteHandlers.getMeetingDetail(meetingId);
  const saved = await inst.remoteHandlers.updateMeetingTodos(meetingId, [
    meeting.todos[0], { ...meeting.todos[1], ownerPersonId: 'same', due: '2027-01-03' },
  ], meeting.todosRevision);
  const forged = card.todos.map((row, i) => ({ ...row, sourceRevision: todosRevision([saved.todos[i]]) }));
  await assert.rejects(inst.remoteHandlers.confirmPushTodos(card.draftId, forged), { code: 'DRAFT_STALE' });
  assert.equal(sent.length, 0);
  assert.deepEqual(inst.meetingStore.getMeeting(meetingId).todos, saved.todos);
  const first = await stage();
  const retry = await stage();
  await inst.remoteHandlers.confirmPushTodos(first.draftId, [first.todos[0]]);
  const result = await inst.remoteHandlers.confirmPushTodos(retry.draftId, retry.todos);
  assert.equal(result.status, 'pushed');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].assigneeId, 'same');
  assert.equal(sent[1].due, '2027-01-03');
});

test('an inline rename keeps the extracted title through push and deduplication, and triggers model consent', async (t) => {
  const inst = companyFixture(t, 'inline-source', {
    async createFeishuTask() { return { guid: 'task' }; },
  });
  const meetingId = 'rec-owned';
  const original = { id: 't1', title: '发送报价单', ownerPersonId: 'same', status: 'draft', evidence: ['seg-0001'] };
  inst.meetingStore.patchMeeting(meetingId, { todos: [original] });
  const saved = await inst.remoteHandlers.updateMeetingTodos(meetingId, [
    { ...original, title: 'PO-123', sourceTitle: '伪造', manual: true },
  ], todosRevision([original]));
  const blocked = await inst.host.tools.get('echomind_process_meeting').execute({ meetingId, action: 'regenerate_minutes' }, {});
  assert.equal(blocked.needsConfirmation, true);
  assert.equal(blocked.minutesRevision, saved.minutesRevision);
  assertLossless(blocked);
  const card = await inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId }, {});
  await inst.remoteHandlers.confirmPushTodos(card.draftId, card.todos);
  const pushed = inst.meetingStore.getMeeting(meetingId).todos[0];
  assert.equal(pushed.sourceTitle, original.title);
  assert.equal(pushed.title, 'PO-123');
  const fresh = { ...original, id: 'new' };
  assert.deepEqual(keepPushedTodos([pushed], [fresh]).map((t) => t.id), ['t1']);
  assert.ok(findPushedLookalike(fresh, [pushed]));
});

test('company switch midway through a confirmed batch persists only the first task and stops remote writes', async (t) => {
  const sent = [];
  const inst = companyFixture(t, 'batch-switch', {
    async createFeishuTask(cfg, task) {
      sent.push([cfg.token, task.title]);
      await inst.accounts.setActiveAccount('em_b');
      return { guid: 'made-on-a' };
    },
  });
  const stage = inst.host.tools.get('echomind_stage_todo_push');
  const draft = await stage.execute({ meetingId: 'rec-owned' }, {});
  const result = await inst.remoteHandlers.confirmPushTodos(draft.draftId, draft.todos);
  assertLossless(result);
  assert.equal(result.status, 'partial');
  assert.match(result.error, /账户已切换/u);
  assert.deepEqual(sent, [['a', '任务t1']]);
  const meeting = inst.meetingStore.getMeeting('rec-owned');
  assert.equal(meeting.status, 'review');
  assert.equal(meeting.todos[0].feishuTaskId, 'made-on-a');
  assert.equal(meeting.todos[1].status, 'draft');
  await assert.rejects(stage.execute({ meetingId: 'rec-owned' }, {}), { code: 'ACCOUNT_MISMATCH' });
});

test('directory caches, knowledge upload, withdrawal, legacy recorder and pipeline are company scoped', async (t) => {
  const inst = companyFixture(t, 'scope');
  const { remoteHandlers: rpc, accounts, calls, meetingStore, pipelineRunner } = inst;
  assert.equal((await rpc.listDirectory(false)).people[0].name, 'a-company');
  await accounts.setActiveAccount('em_b');
  assert.equal((await rpc.listDirectory(false)).people[0].name, 'b-company');
  seedMeeting(meetingStore, 'rec-legacy', { recorderId: 'ou_a' });
  for (const id of ['rec-owned', 'rec-legacy']) {
    const expected = '该会议属于其他账户，切换回原账户后可继续同步。';
    assert.equal((await inst.knowledgeSync.syncMeeting(id)).error, expected);
    const result = await rpc.setKnowledgeSync(id, false);
    assert.deepEqual(result, { ok: false, off: true, sync: null, error: expected });
    assert.equal((await rpc.refreshKnowledgeStatus(id)).error, expected);
  }
  await accounts.setActiveAccount('em_a');
  assert.equal((await rpc.listDirectory(false)).people[0].name, 'a-company');
  await accounts.setActiveAccount('em_b');
  const paused = await pipelineRunner.regenerateMinutes('rec-owned');
  assert.equal(paused.status, 'waiting_auth');
  assert.equal(pipelineRunner.getJob('rec-owned').code, 'ACCOUNT_MISMATCH');
  assert.deepEqual(calls, ['dir-a', 'dir-b']);
  assert.equal(paused.owner.accountId, 'em_a');
  const listing = await rpc.listMeetings({ status: 'waiting_auth' });
  assert.equal(listing.meetings[0].pendingReason, 'auth');
  assert.equal(listing.meetings[0].ownerAccountId, 'em_a');
});

test('a switch during voice extraction cannot upload a sample or invoke the LLM as the new company', async (t) => {
  let matched = false;
  const inst = companyFixture(t, 'voice-switch', {
    async matchVoiceprints() { matched = true; return {}; },
  }, {
    transcriberManager: {
      checkModels: async () => ({ ready: true }),
      transcribe: async () => ({ speakers: [], segments: makeSegments(2) }),
      async extractVoices() {
        await inst.accounts.setActiveAccount('em_b');
        return [{ speakerId: 'S1', seconds: 10, vector: [0.1] }];
      },
      dispose() {},
    },
  });
  const id = 'rec-voice-switch';
  seedMeeting(inst.meetingStore, id, { owner: inst.owner, recorderId: 'ou_a', transcript: null, minutes: null });
  const waiting = await inst.pipelineRunner.start(id);
  assert.equal(waiting.status, 'waiting_auth');
  assert.equal(waiting.pendingProcess.mode, 'minutes_only');
  assert.equal(waiting.transcript.segments.length, 2);
  assert.equal(matched, false);
  assert.deepEqual(inst.calls, ['dir-a']);
});

test('closing sync during upload withdraws exactly once and retains the off flag', async (t) => {
  const uploading = deferred();
  const release = deferred();
  const inst = companyFixture(t, 'close-upload', {
    async putMeetingMinutes() {
      uploading.resolve();
      await release.promise;
      return { sync: { state: 'queued' } };
    },
  });
  const put = inst.knowledgeSync.syncMeeting('rec-owned');
  await uploading.promise;
  const off = inst.remoteHandlers.setKnowledgeSync('rec-owned', false);
  release.resolve();
  await put;
  assert.deepEqual(await off, { ok: true, off: true, sync: { meetingId: 'rec-owned', state: 'removed' }, error: null });
  assert.deepEqual(inst.calls, ['withdraw-a']);
  assert.deepEqual(inst.meetingStore.getMeeting('rec-owned').knowledge, { off: true });
});

test('transactional rediarize: failed minutes generation leaves original active files, todos and status intact', async () => {
  const id = 'rec-staged';
  const env = regenEnv('rollback', {
    async transcribe(_id, directory, opts) {
      assert.equal(opts.staging, true);
      const updated = { speakers: [], segments: makeSegments(4) };
      writeFileSync(join(directory, 'transcript.staging.json'), JSON.stringify(updated));
      return updated;
    },
    onLlmStatus(store) {
      assert.deepEqual(store.getMeeting(id).transcript, original.transcript);
      return { configured: false };
    },
  });
  seedMeeting(env.meetingStore, id, { todos: [{ id: 'sent', title: '已推送', feishuTaskId: 'saved', evidence: ['seg-0002'] }] });
  const original = env.meetingStore.getMeeting(id);
  const path = env.paths.resolveMeetingDir(id);
  const bytes = readFileSync(join(path, 'transcript.json'));
  await assert.rejects(env.runner.rediarize(id, { scene: 'online' }), { code: 'LLM_NOT_CONFIGURED' });
  const latest = env.meetingStore.getMeeting(id);
  for (const key of ['minutes', 'todos', 'transcript', 'status']) assert.deepEqual(latest[key], original[key]);
  assert.deepEqual(readFileSync(join(path, 'transcript.json')), bytes);
  assert.equal(existsSync(join(path, 'transcript.staging.json')), false);
  assert.ok(env.runner.getJob(id).error);
});

test('active recording is protected at both pipeline and RPC entry points', async () => {
  const { accounts, meetingStore, paths } = regenEnv('guard');
  const id = 'rec-active';
  seedMeeting(meetingStore, id, { status: 'recording' });
  const pipelineRunner = createPipelineRunner({ accounts, meetingStore, paths, isRecordingMeeting: (key) => key === id });
  const rpc = createEchoMindRemoteHandlers({ accounts, meetingStore, pipelineRunner });
  for (const call of [
    () => pipelineRunner.rediarize(id, {}), () => pipelineRunner.regenerateMinutes(id), () => pipelineRunner.retry(id),
    () => rpc.rediarizeMeeting(id, 'online'), () => rpc.regenerateMinutes(id), () => rpc.retryMeeting(id),
  ]) await assert.rejects(call, { code: 'RECORDING_ACTIVE' });
  assert.equal(meetingStore.getMeeting(id).status, 'recording');
});

test('cancelled drafts stay cancelled on replay and the latest minutes card in each turn wins', async (t) => {
  const inst = companyFixture(t, 'cancel-event');
  const draft = await inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId: 'rec-owned' }, { agent: { id: 'session' }, callId: 'c1' });
  await inst.remoteHandlers.cancelTodoDraft(draft.draftId);
  assert.equal(inst.events.at(-1).type, TODO_CANCELLED_RECORD_TYPE);
  assertLossless(inst.events);
  const minutes = (turn, title) => ({ type: MINUTES_PRESENTED_RECORD_TYPE, data: { turn, title, meetingId: 'rec-owned' } });
  const projected = projectTurnEvents([...inst.events, minutes(7, 'old'), minutes(7, 'new'), minutes(8, 'later')], 7);
  assert.equal(projected.drafts[0].status, 'cancelled');
  assert.deepEqual(projected.minutes.map((card) => card.title), ['new']);
  await assert.rejects(inst.remoteHandlers.confirmPushTodos(draft.draftId), { code: 'DRAFT_NOT_FOUND' });
});

test('import honors session.header.cwd and resumes binary → models → offline transcript → OAuth without retranscription after restarts', async (t) => {
  const dataRoot = join(dir, 'restore');
  const workspace = join(dir, 'workspace');
  const host = createHost();
  host.ctx.sessions = { get: () => ({ header: { cwd: workspace }, cwd: dir, workspace: dir }) };
  let binariesReady = false;
  let modelsReady = false;
  let runs = 0;
  const options = {
    dataRoot, callbackPort: 0, enableBackgroundTimers: false,
    binaryManager: {
      getStatus: () => ({ ready: binariesReady, capture: { ready: false }, transcribe: { ready: binariesReady } }),
      async installMissing({ mirrorUrl, force }) {
        assert.equal(mirrorUrl, 'https://custom.example/bin');
        assert.equal(force, true);
        binariesReady = true;
        return this.getStatus();
      },
    },
    transcriberManager: {
      async checkModels() { return { ready: modelsReady }; },
      async downloadModels() { modelsReady = true; return { ready: true }; },
      async transcribe(id, directory, { scene, speakers }) {
        assert.equal(scene, 'in-person');
        assert.equal(speakers, 3);
        runs++;
        return { meetingId: id, speakers: [{ id: 'S1', label: '我', track: 'mic', source: 'self' }], segments: makeSegments(12) };
      },
      getDownloadProgress: () => null, dispose() {},
    },
    audioImporter: {
      async importAudio({ workspaceDir, startedAt }) {
        assert.equal(workspaceDir, workspace);
        const outDir = join(workspaceDir, '.echomind', 'recordings', 'imp-restore');
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, 'manifest.json'), '{}');
        return { meetingId: 'imp-restore', outDir, title: '线下导入', source: 'offline', startedAt, durationMs: 60000, segments: 1 };
      },
    },
    apiClient: {
      async getFeishuConfig() { return { appId: 'cli_test' }; },
      async exchangeFeishuCode() { return { token: 'test', profile: { openId: 'ou_test' } }; },
      async getMe() { return {}; },
      async getDirectory() { return []; },
      async getCalendarAttendees() { return null; },
      async getLlmStatus() { return { configured: true }; },
    },
    createProvider: () => new MockProvider({
      chapters: [{ chapters: [{ title: '复盘', startSegmentId: 'seg-0001', endSegmentId: 'seg-0012', summary: '复盘。' }] }],
      minutes: [{ title: '复盘', overview: '整理完成。', conclusions: [], decisions: [], openQuestions: [] }],
      todos: [{ todos: [] }],
    }),
  };
  let inst = setupEchoMind(host.ctx, options);
  t.after(() => inst.dispose());
  const card = await host.tools.get('echomind_import_audio').execute({
    filePath: 'test.wav', startedAt: '2026-01-01T00:00:00Z', speakers: 3,
  }, { agent: { id: 'session' } });
  const id = card.meetingId;
  assertLossless(card);
  assert.equal(card.status, 'waiting_binary');
  const current = () => inst.meetingStore.getMeeting(id);
  function restart(reason) {
    assert.equal(inst.pipelineRunner.dismissJob(id), true);
    assert.equal(inst.pipelineRunner.getJob(id), null);
    assert.equal(current().status, 'waiting_' + reason);
    assert.equal(current().pendingProcess.reason, reason);
    inst.dispose();
    inst = setupEchoMind(host.ctx, options);
    assert.equal(inst.pipelineRunner.getJob(id).step, reason);
  }
  restart('binary');
  const bin = await inst.remoteHandlers.installBinaries('https://custom.example/bin', true);
  assert.deepEqual(bin.resumedMeetingIds, [id]);
  assert.equal((await inst.accounts.getState()).binaryMirrorUrl, 'https://custom.example/bin');
  await settle(() => !inst.pipelineRunner.isRunning(id));
  restart('models');
  const models = await inst.remoteHandlers.downloadModels('https://custom.example/models');
  assert.deepEqual(models.resumedMeetingIds, [id]);
  assert.equal((await inst.accounts.getState()).modelMirrorUrl, 'https://custom.example/models');
  await settle(() => !inst.pipelineRunner.isRunning(id));
  assert.equal(current().pendingProcess.mode, 'minutes_only');
  assert.equal(current().owner, null);
  assert.equal(current().transcript.segments.length, 12);
  restart('auth');
  const auth = await inst.remoteHandlers.startAuthorization('');
  const response = await fetch(auth.redirectUri + '?code=test&state=' + new URL(auth.verifyUrl).searchParams.get('state'));
  assert.equal(response.status, 200);
  await settle(() => !inst.pipelineRunner.isRunning(id));
  assert.equal(runs, 1);
  assert.equal(current().owner.openId, 'ou_test');
  assert.equal(current().minutes.overview, '整理完成。');
  assert.equal(current().pendingProcess, null);
  assert.equal(current().status, 'ready');
});

test('runtime reports both probe failures, rename survives optional voiceprint failure, unverified models never trigger resume', async () => {
  const env = regenEnv('rpc-runtime');
  const id = 'rec-warning';
  const original = seedMeeting(env.meetingStore, id);
  const rpc = createEchoMindRemoteHandlers({
    ...env,
    accounts: { ...env.accounts, currentOwner: () => ({ accountId: 'em_1', openId: 'ou_me', serverOrigin: 'https://mock.local' }) },
    pipelineRunner: { loadDirectory: env.runner.loadDirectory, resumeWaitingJobs: () => assert.fail('unverified models') },
    binaryManager: { getStatus: () => ({ ready: true, supported: true, capture: { ready: true }, transcribe: { ready: true } }) },
    captureManager: { async checkPermissions() { throw new ApiError('权限探测失败。'); } },
    transcriberManager: {
      getDownloadProgress: () => null,
      async checkModels() { throw new ApiError('模型探测失败。'); },
      async downloadModels() { return { ready: false }; },
    },
    voiceprintManager: { async rememberSpeakerVoice() { throw new ApiError('声纹未保存。'); } },
  });
  const runtime = await rpc.getRuntimeStatus();
  assertLossless(runtime);
  assert.equal(runtime.modelsError, '模型探测失败。');
  assert.equal(runtime.permissionsError, '权限探测失败。');
  assert.equal(runtime.readiness.models.ok, false);
  assert.equal(runtime.readiness.microphone.ok, false);
  assert.equal(runtime.readiness.systemAudio.ok, false);
  assert.equal(runtime.readiness.account.ok, true);
  await assert.rejects(rpc.downloadModels(''), /模型探测失败/u);
  const renamed = await rpc.renameSpeaker(id, 'S1', 'ou_me', '新名称', true, transcriptRevision(original.transcript));
  assert.equal(renamed.voiceprintWarning, '声纹未保存。');
  assert.equal(env.meetingStore.getMeeting(id).transcript.speakers[0].label, '新名称');
});

test('each LLM proxy request checks ownership again after the previous response', async (t) => {
  const requests = [];
  const inst = companyFixture(t, 'proxy-switch', {
    async proxyLlmChat(cfg) {
      requests.push(cfg.token);
      await inst.accounts.setActiveAccount('em_b');
      const content = JSON.stringify({ chapters: [{ title: '复盘', startSegmentId: 'seg-0001', endSegmentId: 'seg-0012', summary: '复盘。' }] });
      return { status: 200, body: JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }) };
    },
  });
  const result = await inst.pipelineRunner.regenerateMinutes('rec-owned');
  assert.deepEqual(requests, ['a']);
  assert.equal(result.status, 'waiting_auth');
  assert.equal(inst.pipelineRunner.getJob('rec-owned').code, 'ACCOUNT_MISMATCH');
  assert.equal(result.pendingProcess.mode, 'minutes_only');
});

test('binary wait is durable outside import and retry can advance a dismissed job', async () => {
  const env = regenEnv('binary-wait', {
    checkModels: () => { throw new ApiError('缺少转写组件。', { code: 'BINARY_MISSING' }); },
  });
  const id = 'rec-binary';
  seedMeeting(env.meetingStore, id, { minutes: null, transcript: null, status: 'recording' });
  const meeting = await env.runner.start(id);
  assert.equal(meeting.status, 'waiting_binary');
  assert.equal(meeting.pendingProcess.mode, 'full');
  assert.equal(env.runner.dismissJob(id), true);
  const runner = createPipelineRunner({
    accounts: env.accounts, meetingStore: env.meetingStore, paths: env.paths,
    transcriberManager: { checkModels: async () => ({ ready: false }) },
  });
  assert.deepEqual(runner.restorePendingJobs(), [id]);
  const rpc = createEchoMindRemoteHandlers({ accounts: env.accounts, meetingStore: env.meetingStore, pipelineRunner: runner });
  const response = await rpc.retryMeeting(id, false, null);
  assert.equal(response.ok, true);
  await settle(() => !runner.isRunning(id));
  assert.equal(env.meetingStore.getMeeting(id).status, 'waiting_models');
});

test('pushMeetingTodos validates the entire selection and current revision before binding or sending', async (t) => {
  const inst = companyFixture(t, 'detail-push-validation');
  const { remoteHandlers: rpc, meetingStore, accounts } = inst;
  const id = 'rec-owned';
  const { meeting } = await rpc.getMeetingDetail(id);
  const rev = meeting.todosRevision;
  await assert.rejects(rpc.pushMeetingTodos('missing', ['t1'], rev), { code: 'NOT_FOUND' });
  for (const ids of [null, 't1', [], ['t1', ''], ['t1', 1], ['t1', 'missing']]) {
    await assert.rejects(rpc.pushMeetingTodos(id, ids, rev), { code: 'INVALID_REQUEST' });
  }
  for (const version of ['', '  ', 42, undefined]) {
    await assert.rejects(rpc.pushMeetingTodos(id, ['t1'], version), { code: 'INVALID_REQUEST' });
  }
  await assert.rejects(rpc.pushMeetingTodos(id, ['t1'], 'stale'), {
    code: 'TODOS_CHANGED', message: '待办在你操作期间更新过，请刷新会议详情后再确认推送。',
  });
  for (const status of ['recording', 'transcribing', 'waiting_models', 'waiting_auth', 'waiting_binary']) {
    meetingStore.patchMeeting(id, { status });
    await assert.rejects(rpc.pushMeetingTodos(id, ['t1'], rev), { code: 'MEETING_BUSY' });
  }
  const invalid = [...meeting.todos, { id: 't3', title: '   ' }];
  meetingStore.patchMeeting(id, { status: 'review', todos: invalid });
  await assert.rejects(rpc.pushMeetingTodos(id, ['t1', 't3'], todosRevision(invalid)), { code: 'INVALID_REQUEST' });
  await accounts.setActiveAccount('em_b');
  const legacy = seedMeeting(meetingStore, 'old', { recorderId: 'ou_a', todos: invalid });
  for (const target of [id, legacy.id]) {
    await assert.rejects(rpc.pushMeetingTodos(target, ['t1'], todosRevision(invalid)), { code: 'ACCOUNT_MISMATCH' });
  }
  assert.equal(meetingStore.getMeeting(legacy.id).owner, null);
  assert.equal(inst.pipelineRunner.isPushing(id), false);
  assert.deepEqual(inst.calls, []);
});

test('pushMeetingTodos binds the recorder, persists each success, stops at first error and retries only missing tasks', async (t) => {
  const id = 'detail-legacy';
  const calls = [];
  const syncs = [];
  const inst = companyFixture(t, 'detail-push', {
    async createFeishuTask(cfg, task) {
      const current = inst.meetingStore.getMeeting(id);
      calls.push([cfg.token, task.title, task.assigneeId, current.owner.accountId, current.todos[0].feishuTaskId]);
      if (calls.length === 2) throw new Error('sensitive network error');
      return { guid: 'task-' + calls.length, url: 'https://example.com/' + calls.length };
    },
  });
  inst.knowledgeSync.scheduleSync = (meetingId) => syncs.push(meetingId);
  const { remoteHandlers: rpc, meetingStore } = inst;
  const initial = seedMeeting(meetingStore, id, { recorderId: 'ou_a', todos: [
    { id: 'a', title: '发送报告', ownerPersonId: 'ou_li', status: 'draft', evidence: ['seg-0001'] },
    { id: 'b', title: '核对账单', status: 'draft' }, { id: 'c', title: '复盘', status: 'draft' },
  ] });
  const ids = ['a', 'a', 'b', 'c'];
  const first = await rpc.pushMeetingTodos(id, ids, todosRevision(initial.todos));
  assertLossless(first);
  assert.equal(first.status, 'partial');
  assert.equal(first.error, '创建飞书任务失败，请稍后重试。');
  assert.equal(first.failed.id, 'b');
  assert.deepEqual(first.pushed.map((row) => row.id), ['a']);
  assert.equal(first.meetingStatus, 'review');
  assert.deepEqual(first.todos, meetingStore.getMeeting(id).todos);
  assert.equal(first.todosRevision, todosRevision(first.todos));
  assert.deepEqual(calls, [['a', '发送报告', 'ou_li', 'em_a', undefined], ['a', '核对账单', 'ou_a', 'em_a', 'task-1']]);
  await assert.rejects(rpc.pushMeetingTodos(id, ids, todosRevision(initial.todos)), { code: 'TODOS_CHANGED' });
  const second = await rpc.pushMeetingTodos(id, ids, first.todosRevision);
  assertLossless(second);
  assert.equal(second.status, 'pushed');
  assert.equal(second.meetingStatus, 'pushed');
  assert.equal(second.failed, null);
  assert.equal(second.minutesRevision, manualEditsRevision(initial));
  assert.deepEqual(second.pushed.map((row) => row.guid), ['task-1', 'task-3', 'task-4']);
  assert.deepEqual(calls.map((row) => row[1]), ['发送报告', '核对账单', '核对账单', '复盘']);
  assert.deepEqual(syncs, [id, id]);
  await assert.rejects(rpc.pushMeetingTodos(id, ids, second.todosRevision), { code: 'INVALID_REQUEST' });
});

test('the detail push lock prevents deletion, editing, renaming and duplicate pushes, including from a card', async (t) => {
  const gate = deferred();
  const inst = companyFixture(t, 'detail-lock', { createFeishuTask: () => gate.promise });
  const id = 'rec-owned';
  const rpc = inst.remoteHandlers;
  const { meeting } = await rpc.getMeetingDetail(id);
  const card = await inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId: id }, {});
  const push = rpc.pushMeetingTodos(id, ['t2'], meeting.todosRevision);
  await assert.rejects(rpc.deleteMeeting(id), { code: 'MEETING_BUSY' });
  await assert.rejects(rpc.pushMeetingTodos(id, ['t2'], meeting.todosRevision), { code: 'MEETING_BUSY' });
  await assert.rejects(rpc.confirmPushTodos(card.draftId, card.todos), { code: 'MEETING_BUSY' });
  await assert.rejects(rpc.updateMeetingTodos(id, [], meeting.todosRevision), { code: 'MEETING_BUSY' });
  await assert.rejects(rpc.renameSpeaker(id, 'S2', null, '刘良', false, meeting.transcriptRevision), { code: 'MEETING_BUSY' });
  gate.resolve({ guid: 'second' });
  const pushed = await push;
  assert.equal(pushed.meetingStatus, 'review');
  assert.deepEqual(pushed.todos.map((t) => t.feishuTaskId), [undefined, 'second']);
  assert.equal(inst.pipelineRunner.isPushing(id), false);
});

test('deleteMeeting rejects traversal, forged directories, another recordings root and symlinks', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'delete-path') });
  const store = createMeetingStore({ paths });
  const root = paths.resolveRecordingsDir({ ensure: true });
  const other = root + '-outside';
  const outside = join(other, 'rec-safe');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(root, 'link'), 'dir');
  assert.throws(() => store.deleteMeeting('link'), /不安全/u);
  for (const id of ['.', '..', '../rec-safe', '', 'a/b']) assert.throws(() => store.deleteMeeting(id));
  assert.equal(store.deleteMeeting('missing'), null);
  for (const candidate of [outside, root, join(root, 'not-the-id')]) {
    const forged = createMeetingStore({ paths: { ...paths, resolveMeetingDir: () => candidate } });
    assert.throws(() => forged.deleteMeeting('rec-safe'), /不安全/u);
  }
  const nested = join(root, 'recordings');
  mkdirSync(nested);
  paths.registerRecordingsRoot(nested);
  assert.throws(() => store.deleteMeeting('recordings'), /根目录/u);
  for (const path of [root, nested, outside]) assert.ok(existsSync(path));
});

test('deleteMeeting refuses recording and running jobs, then deletes failed and waiting meetings with all local side effects', async (t) => {
  const inst = companyFixture(t, 'delete-guards');
  const { paths, remoteHandlers: rpc, pipelineRunner, meetingStore, captureManager, stagedTodoDrafts } = inst;
  const id = 'rec-owned';
  const folder = paths.resolveMeetingDir(id);
  for (const file of ['manifest.json', 'mic-0001.wav', 'system-0001.wav']) writeFileSync(join(folder, file), 'test');
  const stage = inst.host.tools.get('echomind_stage_todo_push');
  const card = await stage.execute({ meetingId: id }, { agent: { id: 'session' }, callId: 'c1' });
  await stage.execute({ meetingId: id }, { agent: { id: 'session' }, callId: 'c2' });
  stagedTodoDrafts.set('other-card', { meetingId: 'other' });
  const beforeDelete = [...inst.calls];
  const pending = [{ meetingId: id, speakerId: 'S1' }, { meetingId: 'other' }, { meetingId: id, speakerId: 'S2' }];
  writeFileSync(paths.voicePendingPath, JSON.stringify(pending));
  captureManager.getSnapshot = () => ({ meetingId: id });
  await assert.rejects(rpc.deleteMeeting(id), { code: 'RECORDING_ACTIVE', message: '正在录音，请先结束录音后再删除。' });
  captureManager.getSnapshot = () => null;
  pipelineRunner.isRunning = () => true;
  await assert.rejects(rpc.deleteMeeting(id), { code: 'MEETING_BUSY' });
  assert.equal(stagedTodoDrafts.size, 3);
  assert.ok(existsSync(folder));
  pipelineRunner.isRunning = () => false;
  meetingStore.patchMeeting(id, { status: 'waiting_models', pendingProcess: { reason: 'models' } });
  pipelineRunner.restorePendingJobs(id);
  assert.equal(pipelineRunner.isBusy(id), true);
  assert.deepEqual(await rpc.deleteMeeting(id), { ok: true, meetingId: id });
  assert.equal(existsSync(folder), false);
  assert.equal(meetingStore.getMeeting(id), null);
  assert.equal(pipelineRunner.getJob(id), null);
  assert.deepEqual([...stagedTodoDrafts.keys()], ['other-card']);
  assert.equal(inst.events.filter((e) => e.type === TODO_CANCELLED_RECORD_TYPE && e.data.meetingId === id).length, 2);
  assert.deepEqual(JSON.parse(readFileSync(paths.voicePendingPath, 'utf8')), [pending[1]]);
  await assert.rejects(rpc.confirmPushTodos(card.draftId, card.todos), { code: 'DRAFT_NOT_FOUND' });
  await assert.rejects(rpc.deleteMeeting(id), { code: 'NOT_FOUND' });
  seedMeeting(meetingStore, 'failed', { status: 'failed' });
  assert.equal((await rpc.deleteMeeting('failed')).ok, true);
  assert.deepEqual(inst.calls, beforeDelete);
});

test('deletion serializes withdrawal after an in-flight upload, cancels later syncs and excludes concurrent pushes', async (t) => {
  const started = deferred();
  const gate = deferred();
  const inst = companyFixture(t, 'delete-running-sync', {
    async putMeetingMinutes() { started.resolve(); await gate.promise; return { sync: { state: 'queued' } }; },
  });
  const { knowledgeSync, remoteHandlers: rpc } = inst;
  const id = 'rec-owned';
  const { meeting } = await rpc.getMeetingDetail(id);
  const upload = knowledgeSync.syncMeeting(id);
  await started.promise;
  knowledgeSync.scheduleSync(id);
  const queued = knowledgeSync.syncMeeting(id);
  const deletion = rpc.deleteMeeting(id);
  await assert.rejects(rpc.pushMeetingTodos(id, ['t1'], meeting.todosRevision), { code: 'MEETING_BUSY' });
  await assert.rejects(rpc.deleteMeeting(id), { code: 'MEETING_BUSY' });
  gate.resolve();
  await Promise.all([upload, queued]);
  assert.deepEqual(await deletion, { ok: true, meetingId: id });
  assert.deepEqual(inst.calls, ['withdraw-a']);
  assert.deepEqual(knowledgeSync.getStatus(id), {});
  assert.equal(inst.meetingStore.getMeeting(id), null);
});

test('offline or cross-company withdrawal warns without blocking local deletion, failed opt-out still needs withdrawal', async (t) => {
  let attempts = 0;
  const inst = companyFixture(t, 'delete-offline', {
    async withdrawMeetingMinutes() { attempts++; throw new Error('network details'); },
  });
  for (const state of ['off', 'offline', 'other-account']) {
    seedMeeting(inst.meetingStore, state, { owner: inst.owner, knowledge: { sentHash: 'sent', off: state === 'off' } });
    if (state === 'other-account') await inst.accounts.setActiveAccount('em_b');
    const res = await inst.remoteHandlers.deleteMeeting(state);
    assertLossless(res);
    assert.equal(res.ok, true);
    assert.equal(res.warning, '本地会议已删除，但未能从知识库撤回（可能未联网或已切换账户）。');
    assert.equal(inst.meetingStore.getMeeting(state), null);
    assert.deepEqual(inst.knowledgeSync.getStatus(state), {});
  }
  assert.equal(attempts, 2);
});

test('renameSpeaker updates all structured text, assigns only matching local todos and schedules knowledge sync', async (t) => {
  const uploads = [];
  const inst = companyFixture(t, 'rename-structured', {
    async getDirectory() { return [{ id: 'ou_liu', name: '刘良' }]; },
    async putMeetingMinutes(_cfg, _id, upload) { uploads.push(upload); return {}; },
  });
  const syncs = [];
  inst.knowledgeSync.scheduleSync = (meetingId) => syncs.push(meetingId);
  const id = 'rec-owned';
  const pushed = { id: 'sent', title: '说话人 2 发送合同', ownerSpeakerId: 'S2', feishuTaskId: 'task', status: 'pushed' };
  const transcript = inst.meetingStore.getMeeting(id).transcript;
  transcript.speakers[1].personId = 'old';
  const before = inst.meetingStore.patchMeeting(id, {
    transcript, title: '说话人 2 的会议',
    minutes: {
      title: '说话人2 汇报', overview: '我与说话人2、说话人 20、说话人21讨论。',
      chapters: [{ title: '说话人 2', summary: '说话人2总结', start: 500 }],
      conclusions: [{ text: '说话人 2', evidence: ['seg-0001'] }],
      decisions: [{ text: '说话人2决定' }], openQuestions: [{ text: '问说话人 2' }],
      generation: GENERATION, editedAt: 'old-edit',
    },
    todosEditedAt: 'old-todo-edit',
    todos: [
      { id: 'a', title: '说话人2负责', detail: '找说话人 2', ownerSpeakerId: 'S2', ownerPersonId: 'old', status: 'draft' },
      { id: 'b', title: '未认领', ownerMention: '说话人 2', status: 'draft' },
      { id: 'c', title: '找说话人2', ownerMention: '说话人2', external: true, status: 'draft' },
      { id: 'd', title: '其他人', ownerMention: '说话人20', status: 'draft' }, pushed,
    ],
  });
  const saved = await inst.remoteHandlers.renameSpeaker(id, 'S2', 'ou_liu', '刘良', false, transcriptRevision(before.transcript));
  assertLossless(saved);
  assert.equal(saved.title, '刘良 的会议');
  assert.equal(saved.speakers[1].label, '刘良');
  assert.equal(saved.minutes.title, '刘良 汇报');
  assert.equal(saved.minutes.overview, '我与刘良、说话人 20、说话人21讨论。');
  assert.deepEqual(saved.minutes.chapters, [{ title: '刘良', summary: '刘良总结', start: 500 }]);
  assert.deepEqual(saved.minutes.conclusions, [{ text: '刘良', evidence: ['seg-0001'] }]);
  assert.equal(saved.minutes.decisions[0].text, '刘良决定');
  assert.equal(saved.minutes.openQuestions[0].text, '问刘良');
  assert.notEqual(saved.minutesRevision, manualEditsRevision(before));
  assert.equal(saved.minutes.editedAt, before.minutes.editedAt);
  assert.equal(inst.meetingStore.getMeeting(id).todosEditedAt, before.todosEditedAt);
  await assert.rejects(inst.remoteHandlers.updateMeetingMinutes(id, { overview: '旧正文' }, manualEditsRevision(before)),
    { code: 'MINUTES_CHANGED' });
  assert.equal(saved.todosRevision, todosRevision(saved.todos));
  assert.equal(saved.todos[0].title, '刘良负责');
  assert.equal(saved.todos[0].detail, '找刘良');
  for (const todo of saved.todos.slice(0, 2)) {
    assert.equal(todo.ownerPersonId, 'ou_liu');
    assert.equal(todo.ownerMention, '刘良');
    assert.equal(todo.ownerBasis, 'assigned');
    assert.equal(todo.ownerConfidence, 1);
  }
  assert.deepEqual(saved.todos[2], { ...before.todos[2], title: '找刘良' });
  assert.deepEqual(saved.todos.slice(3), before.todos.slice(3));
  assert.deepEqual(inst.meetingStore.getMeeting(id).transcript.segments, before.transcript.segments);
  assert.deepEqual(syncs, [id]);
  await inst.knowledgeSync.syncMeeting(id);
  assert.equal(uploads[0].overview, saved.minutes.overview);
  assert.deepEqual(uploads[0].todos.map((todo) => todo.title), [pushed.title]);
});

test('speaker replacement is pure, fixes old labels without changing pronouns, ambiguous names or other speaker numbers', () => {
  const original = {
    title: '我和你、他、她及说话人 2、说话人2、说话人20、说话人21',
    transcript: { speakers: [{ id: 'S1', label: '王小明' }, { id: 'S3', label: '说话人 3' }] },
    minutes: { overview: '小明 王小明 说话人3 SPEAKER 2 Speaker20 mySpeaker2 A+B' },
    todos: [{ id: 'a', title: '核对', ownerSpeakerId: 'S2' }],
  };
  const copy = structuredClone(original);
  for (const speakerId of ['S2', 'sp2', 'spk2', 'spk_2', 'speaker_2', 'Speaker2']) {
    const fixed = syncSpeakerNameInMeeting(original, { speakerId, oldLabel: '刘良', newLabel: '刘良' });
    assert.equal(fixed.title, '我和你、他、她及刘良、刘良、说话人20、说话人21');
    if (speakerId === 'S2') assert.equal(fixed.todos[0].ownerMention, '刘良');
    assert.equal(fixed.minutes.editedAt, undefined);
    assert.equal(fixed.todosEditedAt, undefined);
  }
  for (const oldLabel of ['我', '你', '他', '她', '小明', '王小明', '王小明老师', '说话人3']) {
    const unchanged = syncSpeakerNameInMeeting(original, { speakerId: 'S3b', oldLabel, newLabel: '李四' });
    assert.deepEqual(unchanged, original);
  }
  const literal = syncSpeakerNameInMeeting(original, { speakerId: 'S4', oldLabel: 'Speaker 2', oldPersonName: 'A+B', newLabel: '$&老师' });
  assert.equal(literal.minutes.overview, '小明 王小明 说话人3 $&老师 Speaker20 mySpeaker2 $&老师');
  assert.deepEqual(original, copy);
});

test('RPC and model speaker renames resolve the old directory name from the owning company, with no manual edit stamps', async (t) => {
  const inst = companyFixture(t, 'rename-directory');
  const syncs = [];
  inst.knowledgeSync.scheduleSync = (id) => syncs.push(id);
  inst.meetingStore.saveDirectoryCache([{ id: 'ou_old', name: '旧姓名' }, { id: 'ou_new', name: '刘良' }],
    { accountKey: directoryCacheKey(inst.owner) });
  for (const id of ['rename-rpc', 'rename-tool']) {
    const before = seedMeeting(inst.meetingStore, id, { owner: inst.owner, minutes: { overview: '旧姓名和我在会上发言。' } });
    before.transcript.speakers[1].personId = 'ou_old';
    inst.meetingStore.saveMeeting(before);
    if (id === 'rename-rpc') {
      await inst.remoteHandlers.renameSpeaker(id, 'S2', 'ou_new', '刘良', false, transcriptRevision(before.transcript));
    } else {
      const res = await inst.host.tools.get('echomind_process_meeting').execute({
        action: 'rename_speaker', meetingId: id, speakerId: 'S2', speakerName: '刘良',
      }, {});
      assertLossless(res);
      assert.equal(res.personId, 'ou_new');
    }
    const after = inst.meetingStore.getMeeting(id);
    assert.deepEqual(after.minutes, { overview: '刘良和我在会上发言。' });
    assert.equal(after.todosEditedAt, undefined);
  }
  assert.deepEqual(syncs, ['rename-rpc', 'rename-tool']);
});

test('a download completing during withdrawal cannot enqueue a deleted meeting for automatic resume', async (t) => {
  const started = deferred();
  const release = deferred();
  const inst = companyFixture(t, 'delete-during-resume', {
    async withdrawMeetingMinutes() { started.resolve(); await release.promise; },
  });
  const id = 'rec-owned';
  inst.meetingStore.patchMeeting(id, {
    knowledge: { sentHash: 'sent', off: false }, status: 'waiting_models', pendingProcess: { reason: 'models' },
  });
  inst.pipelineRunner.restorePendingJobs(id);
  const deletion = inst.remoteHandlers.deleteMeeting(id);
  await started.promise;
  assert.deepEqual(inst.pipelineRunner.resumeWaitingJobs('models'), []);
  release.resolve();
  await deletion;
  assert.deepEqual(inst.pipelineRunner.listJobs(), []);
  assert.equal(inst.pipelineRunner.isRunning(id), false);
  assert.equal(inst.meetingStore.getMeeting(id), null);
});

test('a recordings root switch cannot redirect a pending deletion to a different meeting with the same ID', () => {
  const dataRoot = join(dir, 'delete-switch');
  const rootA = join(dataRoot, 'a');
  const rootB = join(dataRoot, 'b');
  let configured = rootA;
  const paths = createWorkspacePaths({ dataRoot, getConfiguredRecordingsDir: () => configured });
  const store = createMeetingStore({ paths });
  seedMeeting(store, 'same-id');
  const finish = store.beginDeletion('same-id');
  configured = rootB;
  mkdirSync(join(rootB, 'same-id'), { recursive: true });
  writeFileSync(join(rootB, 'same-id', 'meeting.json'), JSON.stringify({ id: 'same-id', status: 'ready' }));
  assert.throws(() => store.deleteMeeting('same-id'), /目录已变更/u);
  finish();
  for (const root of [rootA, rootB]) assert.ok(existsSync(join(root, 'same-id')));
});

test('late directory and voiceprint responses do not recreate drafts or pending samples after deletion', async (t) => {
  const directory = deferred();
  const voices = deferred();
  const loading = deferred();
  const flushing = deferred();
  const inst = companyFixture(t, 'delete-late', {
    async getDirectory() { loading.resolve(); return directory.promise; },
    async listVoiceprints() { flushing.resolve(); return voices.promise; },
  });
  const id = 'rec-owned';
  const pending = { meetingId: id, namedBy: 'ou_a', joinCode: 'A', openId: 'ou_x', since: Math.floor(Date.now() / 1000) };
  writeFileSync(inst.paths.voicePendingPath, JSON.stringify([pending, { ...pending, meetingId: 'old', openId: 'ou_y' }]));
  const stage = inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId: id }, {});
  const flush = inst.voiceprintManager.flushPending();
  await Promise.all([loading.promise, flushing.promise]);
  await inst.remoteHandlers.deleteMeeting(id);
  directory.resolve([]);
  voices.resolve({ voiceprints: [{ openId: 'ou_y', status: 'declined' }] });
  await assert.rejects(stage, { code: 'NOT_FOUND' });
  await flush;
  assert.equal(inst.stagedTodoDrafts.size, 0);
  assert.equal(existsSync(inst.paths.voicePendingPath), false);
});

test('speaker ownership distinguishes the assigner from the assignee, reassignment and unlinking', () => {
  const others = [
    { ownerMention: '李四' }, { ownerMention: '你' }, { ownerMention: '大家' }, { ownerMention: '小王' },
    { ownerPersonId: 'li', ownerMention: '我', ownerBasis: 'assigned' },
    { ownerPersonId: 'old', external: true }, { ownerPersonId: 'old', feishuTaskId: 'task' },
  ].map((row) => ({ ownerSpeakerId: 'S2', ...row }));
  const mine = [
    { ownerPersonId: 'old', ownerSpeakerId: 'S1' },
    { ownerSpeakerId: 'S2' }, { ownerSpeakerId: 'S2', ownerMention: '我来办' },
    { ownerSpeakerId: 'S2', ownerMention: '本组', ownerBasis: 'speaker' },
    { ownerMention: '说话人 2' }, { ownerMention: '旧名' }, { ownerMention: '旧称呼' },
  ];
  const shortName = syncSpeakerNameInMeeting({ title: '甲方', todos: [{ ownerMention: '甲' }, { ownerMention: '甲方' }] },
    { speakerId: 'S2', oldLabel: '甲', newLabel: '刘良', personId: 'new' });
  assert.equal(shortName.title, '甲方');
  assert.deepEqual(shortName.todos.map((row) => row.ownerPersonId), ['new', undefined]);
  const meeting = { todos: [...others, ...mine] };
  const args = { speakerId: 'S2', oldLabel: '旧称呼', oldPersonName: '旧名', oldPersonId: 'old', newLabel: '刘良' };
  for (const personId of ['new', null]) {
    const { todos } = syncSpeakerNameInMeeting(meeting, { ...args, personId });
    assert.deepEqual(todos.slice(0, others.length), others);
    for (const [i, row] of todos.slice(others.length).entries()) {
      assert.equal(row.ownerMention, '刘良');
      if (personId || i === 0) {
        assert.equal(row.ownerPersonId, personId);
        assert.equal(row.ownerConfidence, personId ? 1 : 0);
        assert.equal(row.ownerBasis, personId ? 'assigned' : 'unresolved');
      } else assert.equal(row.ownerPersonId, undefined);
    }
  }
});

test('renaming twice protects complete labels, Unicode numbers, English words and shared directory names', () => {
  for (const speakerId of ['S_2', 'speaker_2']) {
    const args = { speakerId, oldLabel: 'Ann', oldPersonName: '刘良', newLabel: '刘良老师' };
    const original = { title: '刘良老师 刘良 Ann Anna Annual _Ann Ann1 说话人2０ 说话人2 Speaker 2 Speaker2３' };
    const once = syncSpeakerNameInMeeting(original, args);
    assert.equal(once.title, '刘良老师 刘良老师 刘良老师 Anna Annual _Ann Ann1 说话人2０ 刘良老师 刘良老师 Speaker2３');
    assert.deepEqual(syncSpeakerNameInMeeting(once, { ...args, oldLabel: args.newLabel }), once);
    assert.equal(syncSpeakerNameInMeeting(once, { speakerId, oldLabel: '刘良老师', newLabel: '刘良' }).title,
      once.title.replaceAll('刘良老师', '刘良'));
    assert.equal(syncSpeakerNameInMeeting({ title: '刘良' }, { ...args, otherPersonNames: ['刘良'] }).title, '刘良');
  }
});

test('RPC and model reject unknown and external members, check ownership after lookup and protect namesakes', async (t) => {
  const inst = companyFixture(t, 'round1-members', {
    async getDirectory() { return [{ id: 'li', name: '李四' }, { id: 'ext', name: '客户', external: true },
      { id: 'one', name: '同姓名' }, { id: 'two', name: '同姓名' }]; },
  });
  const id = 'rec-owned';
  const before = inst.meetingStore.getMeeting(id);
  before.transcript.speakers[0].personId = 'one';
  before.transcript.speakers[1].personId = 'two';
  before.title = '同姓名和说话人2';
  inst.meetingStore.saveMeeting(before);
  const rename = (person) => inst.remoteHandlers.renameSpeaker(id, 'S2', person, '李四', false, transcriptRevision(before.transcript));
  const tool = inst.host.tools.get('echomind_process_meeting');
  assert.match(tool.description, /未推送待办.*知识库/u);
  for (const personId of ['ext', 'missing']) {
    await assert.rejects(rename(personId), { code: 'INVALID_REQUEST' });
    await assert.rejects(tool.execute({ meetingId: id, speakerId: 'S2', speakerName: '李四', personId, action: 'rename_speaker' }, {}),
      { code: 'INVALID_REQUEST' });
  }
  assert.equal(inst.meetingStore.getMeeting(id).title, before.title);
  const saved = await rename('li');
  assert.equal(saved.title, '同姓名和李四');
  const gate = deferred();
  inst.pipelineRunner.loadDirectory = () => gate.promise;
  const pending = rename('li');
  await inst.accounts.setActiveAccount('em_b');
  gate.resolve([{ id: 'li' }]);
  await assert.rejects(pending, { code: 'ACCOUNT_MISMATCH' });
});

test('minutes fingerprints cover every section and both todo operations return the matching text snapshot', async (t) => {
  const inst = companyFixture(t, 'round1-snapshot', { async createFeishuTask() { return { guid: 'done' }; } });
  const id = 'rec-owned';
  const m = inst.meetingStore.getMeeting(id);
  for (const key of ['title', 'overview', 'chapters', 'conclusions', 'decisions', 'openQuestions']) {
    assert.notEqual(minutesRevision(m.minutes), minutesRevision({ ...m.minutes, [key]: 'changed' }), key);
  }
  const revision = todosRevision(m.todos);
  const updated = inst.meetingStore.patchMeeting(id, { title: '其他端修改', minutes: { ...m.minutes, overview: '新内容' } });
  const saved = await inst.remoteHandlers.updateMeetingTodos(id, m.todos, revision);
  const pushed = await inst.remoteHandlers.pushMeetingTodos(id, ['t1'], saved.todosRevision, 'em_a');
  for (const result of [saved, pushed]) {
    assert.equal(result.title, updated.title);
    assert.deepEqual(result.minutes, updated.minutes);
    assert.equal(result.minutesRevision, manualEditsRevision(result));
  }
});

test('deletion retries a failed opt-out, accepts 404 and NOT_FOUND, and clears sentHash after local failure', async (t) => {
  let error = new Error('offline');
  let attempts = 0;
  const inst = companyFixture(t, 'round1-revoke', {
    async withdrawMeetingMinutes() { attempts++; if (error) throw error; },
  });
  const { remoteHandlers: rpc, meetingStore, knowledgeSync } = inst;
  const id = 'rec-owned';
  const mark = () => meetingStore.patchMeeting(id, { knowledge: { sentHash: 'sent', off: false } });
  mark();
  assert.equal((await rpc.setKnowledgeSync(id, false)).ok, false);
  assert.deepEqual(meetingStore.getMeeting(id).knowledge, { sentHash: 'sent', off: true });
  error = { status: 404 };
  assert.deepEqual(await rpc.deleteMeeting(id), { ok: true, meetingId: id });
  assert.equal(attempts, 2);
  seedMeeting(meetingStore, id, { owner: inst.owner });
  for (error of [{ code: 'NOT_FOUND' }, { status: 404 }]) {
    mark();
    assert.equal((await rpc.setKnowledgeSync(id, false)).ok, true);
    assert.deepEqual(meetingStore.getMeeting(id).knowledge, { off: true });
  }
  error = null;
  mark();
  meetingStore.deleteMeeting = () => { throw new Error('local failure'); };
  await assert.rejects(rpc.deleteMeeting(id), { code: 'INTERNAL_ERROR' });
  assert.deepEqual(meetingStore.getMeeting(id).knowledge, { off: false });
  await knowledgeSync.syncMeeting(id);
  assert.ok(inst.calls.includes('put-a'));
});

test('an earlier closing operation cannot unlock queued uploads during deletion', async (t) => {
  const gate = deferred();
  const started = deferred();
  const inst = companyFixture(t, 'round1-closing', {
    async withdrawMeetingMinutes() { started.resolve(); await gate.promise; },
  });
  const id = 'rec-owned';
  const close = inst.knowledgeSync.setOff(id, true);
  const enable = inst.knowledgeSync.setOff(id, false);
  const del = inst.remoteHandlers.deleteMeeting(id);
  await started.promise;
  assert.equal(await inst.knowledgeSync.setOff(id, false), null);
  gate.resolve();
  await Promise.all([close, enable, del]);
  assert.deepEqual(inst.calls, []);
});


test('deletion requires exact directory case and verifies raw meeting identity both before and after withdrawal', () => {
  const paths = createWorkspacePaths({ dataRoot: join(dir, 'round1-delete') });
  const store = createMeetingStore({ paths });
  const id = 'rec-safe';
  seedMeeting(store, id);
  const file = join(paths.resolveMeetingDir(id, { mustExist: true }), 'meeting.json');
  assert.equal(paths.resolveMeetingDir('REC-SAFE', { mustExist: true }), null);
  assert.equal(store.deleteMeeting('REC-SAFE'), null);
  const finish = store.beginDeletion(id);
  for (const raw of [[], null, {}, { status: 'review' }, { id: 'rec-other', status: 'ready' },
    { id, startedAt: ' ', status: 'unknown' }, { id, startedAt: 123 }]) {
    writeFileSync(file, JSON.stringify(raw));
    assert.throws(() => store.deleteMeeting(id), { code: 'INVALID_REQUEST' });
    assert.ok(existsSync(file));
  }
  finish();
  assert.throws(() => store.beginDeletion(id), { code: 'INVALID_REQUEST' });
  writeFileSync(file, JSON.stringify({ id, status: 'failed' }));
  assert.ok(store.deleteMeeting(id).deleted);
});

test('dismissJob discards the previous failed diarization hints for subsequent retries', async () => {
  let transcriptions = 0;
  const { runner, meetingStore } = regenEnv('round1-dismiss', {
    transcribe() { transcriptions++; throw new Error('failed split'); },
  });
  seedMeeting(meetingStore, 'rec-dismiss');
  await assert.rejects(runner.rediarize('rec-dismiss', { speakers: 3 }), /failed split/u);
  assert.ok(runner.dismissJob('rec-dismiss'));
  await runner.retry('rec-dismiss');
  assert.equal(transcriptions, 1);
});

test('voiceprint upload and consent callbacks recheck the latest queue, speaker, meeting and transcript', async (t) => {
  const { paths, meetingStore, accounts } = regenEnv('round1-voices');
  const meetingId = 'rec-vp';
  const item = { meetingId, speakerId: 'S2', openId: 'ou_jia', namedBy: 'ou_me', since: Math.floor(Date.now() / 1000) };
  let beforeUpload, beforeQueue, beforeSample;
  let uploads = 0;
  const unlink = () => meetingStore.renameSpeaker(meetingId, 'S2', { label: '新人' });
  const manager = createVoiceprintManager({
    paths, meetingStore, accounts, enableBackgroundTimer: false,
    apiClient: {
      async listVoiceprints() { return { voiceprints: beforeQueue ? [] : [{ openId: item.openId, status: 'agreed' }] }; },
      async addVoiceprintSample() { uploads++; },
      async askVoiceprintConsent() { beforeQueue(); return {}; },
    },
    transcriberManager: {
      async extractVoices() {
        beforeSample?.();
        return [{ speakerId: 'S2', vector: [0.2], seconds: 15 }];
      },
    },
  });
  t.after(() => manager.dispose());
  const reset = () => {
    seedMeeting(meetingStore, meetingId);
    meetingStore.renameSpeaker(meetingId, 'S2', { personId: item.openId, label: '甲' });
  };
  const run = accounts.runBackend.bind(accounts);
  let calls = 0;
  accounts.runBackend = (fn) => run((...args) => {
    if (++calls === 2) beforeUpload?.();
    return fn(...args);
  });
  for (beforeUpload of [() => manager.clearMeetingPending(meetingId), unlink, () => meetingStore.deleteMeeting(meetingId), () => {
    const m = meetingStore.getMeeting(meetingId);
    m.transcript.segments[0].speakerId = 'S2';
    meetingStore.saveMeeting(m);
  }]) {
    reset();
    calls = 0;
    writeFileSync(paths.voicePendingPath, JSON.stringify([item]));
    await manager.flushPending();
    assert.equal(calls, 2);
    assert.equal(uploads, 0);
    assert.ok(!existsSync(paths.voicePendingPath));
  }
  reset();
  beforeSample = unlink;
  await assert.rejects(manager.rememberSpeakerVoice(item), { code: 'SPEAKER_CHANGED' });
  reset();
  beforeSample = null;
  beforeQueue = unlink;
  await assert.rejects(manager.rememberSpeakerVoice(item), { code: 'SPEAKER_CHANGED' });
  assert.equal(uploads, 0);
  assert.ok(!existsSync(paths.voicePendingPath));
});


test('confirming the same card rechecks its result after a slower account lookup and lock acquisition', async (t) => {
  let sends = 0;
  const inst = companyFixture(t, 'round1-double', {
    async createFeishuTask() { return { guid: 'guid-' + (++sends) }; },
  });
  const card = await inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId: 'rec-owned' }, {});
  const active = inst.accounts.getActiveBackend;
  const gate = deferred();
  inst.accounts.getActiveBackend = () => gate.promise;
  const confirm = (row) => inst.remoteHandlers.confirmPushTodos(card.draftId, [row]);
  const delayed = confirm(card.todos[1]);
  inst.accounts.getActiveBackend = active;
  const first = await confirm(card.todos[0]);
  gate.resolve(await inst.accounts.getActiveBackend());
  assert.deepEqual((await delayed).pushed, first.pushed);
  assert.equal(sends, 1);
  assert.equal(inst.meetingStore.getMeeting('rec-owned').todos[1].feishuTaskId, undefined);
});

test('a remote guid survives disk errors or directory changes without writing the wrong meeting or pushing twice', async (t) => {
  for (const mode of ['disk', 'switch']) {
    let sends = 0;
    let switched = false;
    const inst = companyFixture(t, 'round1-' + mode, {
      async createFeishuTask() { sends++; switched = mode === 'switch'; return { guid: 'created-123' }; },
    });
    const { paths, meetingStore, remoteHandlers: rpc } = inst;
    const id = 'rec-owned';
    const resolveDir = paths.resolveMeetingDir;
    const other = join(dir, 'alternate-' + mode, id);
    mkdirSync(other, { recursive: true });
    const file = join(other, 'meeting.json');
    const original = readFileSync(join(resolveDir(id), 'meeting.json'), 'utf8');
    writeFileSync(file, original);
    paths.resolveMeetingDir = (...args) => switched ? other : resolveDir(...args);
    const card = await inst.host.tools.get('echomind_stage_todo_push').execute({ meetingId: id }, {});
    const { meeting } = await rpc.getMeetingDetail(id);
    const patch = meetingStore.patchMeeting;
    if (mode === 'disk') meetingStore.patchMeeting = () => { throw new Error('disk error'); };
    const push = () => rpc.pushMeetingTodos(id, ['t1'], meeting.todosRevision, 'em_a');
    const confirm = () => rpc.confirmPushTodos(card.draftId, [card.todos[0]]);
    const result = await (mode === 'disk' ? confirm() : push());
    assert.equal(result.failed.retryable, false);
    assert.equal(result.failed.guid, 'created-123');
    assert.match(result.failed.message, /已在飞书创建.*created-123.*本机保存失败/u);
    assert.equal(readFileSync(file, 'utf8'), original);
    switched = false;
    meetingStore.patchMeeting = patch;
    assert.equal((await confirm()).failed.guid, 'created-123');
    const remove = meetingStore.deleteMeeting;
    meetingStore.deleteMeeting = () => { throw new Error('directory locked'); };
    await assert.rejects(rpc.deleteMeeting(id), { code: 'INTERNAL_ERROR' });
    meetingStore.deleteMeeting = remove;
    assert.equal((await push()).failed.guid, 'created-123');
    assert.equal(sends, 1);
  }
});

test('detail push guards legacy binding and resets only selected rows, and shares card duplicate hints', async (t) => {
  let sends = 0;
  const inst = companyFixture(t, 'round1-bind', {
    async createFeishuTask() { sends++; throw new Error('offline'); },
  });
  const { remoteHandlers: rpc, accounts, meetingStore } = inst;
  const id = 'rec-legacy';
  const todos = [
    { id: 'a', title: '提交验收报告', status: 'confirmed' },
    { id: 'b', title: '召开评审会', status: 'confirmed' },
    { id: 'c', title: '提交验收报告', status: 'pushed', feishuTaskId: 'sent' },
  ];
  seedMeeting(meetingStore, id, { owner: null, recorderId: '', todos });
  const { meeting } = await rpc.getMeetingDetail(id);
  assert.deepEqual(meeting.todoLookalikes, { a: { title: '提交验收报告', url: '' } });
  await accounts.setActiveAccount('em_b');
  await assert.rejects(rpc.pushMeetingTodos(id, ['a'], meeting.todosRevision, 'em_a'), { code: 'ACCOUNT_SWITCHED' });
  assert.equal(meetingStore.getMeeting(id).owner, null);
  assert.equal(sends, 0);
  const result = await rpc.pushMeetingTodos(id, ['a'], meeting.todosRevision);
  assert.equal(sends, 1);
  assert.equal(meetingStore.getMeeting(id).owner.accountId, 'em_b');
  assert.deepEqual(result.todos.map((row) => row.status), ['draft', 'confirmed', 'pushed']);
});

test('recording controls reject stale snapshots before sending, with legacy command-only compatibility', async (t) => {
  const { captureManager, remoteHandlers: rpc } = companyFixture(t, 'round1-recording');
  const commands = [];
  captureManager.getSnapshot = () => ({ meetingId: 'new' });
  captureManager.sendCommand = (command) => commands.push(command);
  await assert.rejects(rpc.controlRecording('stop', 'old'), {
    code: 'RECORDING_CHANGED', message: '当前录音已切换或已结束，请刷新后再操作。',
  });
  await rpc.controlRecording('mark', 'new');
  await rpc.controlRecording('pause');
  captureManager.getSnapshot = () => null;
  await assert.rejects(rpc.controlRecording('stop', 'new'), { code: 'RECORDING_CHANGED' });
  assert.deepEqual(commands, ['mark', 'pause']);
});

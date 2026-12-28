import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { applyTodosEdit, todosRevision } from './meeting-store.js';
import { RPC_METHOD_NAMES } from './remote-service.js';

const ROOT = fileURLToPath(new URL('./', import.meta.url));
const clientSource = readFileSync(join(ROOT, 'client.js'), 'utf8');
const remoteSource = readFileSync(join(ROOT, 'remote-service.js'), 'utf8');
const iconSource = readFileSync(join(ROOT, 'icon.svg'), 'utf8');

function loadClientModule(hooks = {}, globals = {}) {
  let loaded = null;
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useEffect() {},
    useRef(init) { return { current: init }; },
    ...hooks,
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) {
          loaded = def.factory((mod) => {
            if (mod === 'react') return fakeReact;
            throw new Error(`Unexpected require: ${mod}`);
          });
        },
      },
    },
    URL,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    RegExp,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    Blob,
    atob,
    ...globals,
  };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' });
  assert.ok(loaded, 'client.js did not call window.__ModuleLoader__.load');
  return loaded;
}

test('client.js icon matches icon.svg verbatim and exports required Cordis client bindings', () => {
  const mod = loadClientModule();
  assert.equal(mod.ICON_SVG, iconSource);
  assert.deepEqual([...mod.inject], ['slots', 'connection', 'uiConversation', 'sidebarRight']);
  assert.equal(typeof mod.apply, 'function');
  assert.equal(typeof mod.eventDefinition.match, 'function');
});

test('seam test 1: every callRpc(conn, method, { ... }) in client.js strictly matches remote-service.js method params', () => {
  const sigMap = new Map();
  for (const m of remoteSource.matchAll(/async\s+([A-Za-z0-9_]+)\(([^)]*)\)\s*\{/gu)) {
    const methodName = m[1];
    if (!RPC_METHOD_NAMES.includes(methodName)) continue;
    const params = m[2]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'signal');
    sigMap.set(methodName, params);
  }
  assert.equal(sigMap.size, RPC_METHOD_NAMES.length, 'Every RPC_METHOD_NAMES entry must have an async method in EchoMindService');

  const callMatches = [...clientSource.matchAll(/callRpc\([^,]+,\s*"([A-Za-z0-9_]+)"\s*,\s*\{([\s\S]*?)\}\s*(?:,|\))/gu)];
  assert.ok(callMatches.length >= 20, `Expected >=20 callRpc invocations in client.js, saw ${callMatches.length}`);

  for (const [, methodName, rawObj] of callMatches) {
    assert.ok(sigMap.has(methodName), `client.js calls unknown RPC method echomind/${methodName}`);
    const allowed = new Set(sigMap.get(methodName));
    // Extract top-level keys of the args literal (strip nested braces first)
    let depth = 0;
    let topLevel = '';
    for (const ch of rawObj) {
      if (ch === '{' || ch === '[') { depth += 1; continue; }
      if (ch === '}' || ch === ']') { depth -= 1; continue; }
      if (depth === 0) topLevel += ch;
    }
    const keys = [];
    for (const part of topLevel.split(',')) {
      const keyMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/u.exec(part);
      if (keyMatch) keys.push(keyMatch[1]);
    }
    for (const k of keys) {
      assert.ok(allowed.has(k), `client.js passes unknown arg "${k}" to echomind/${methodName} (allowed: ${[...allowed].join(', ')})`);
    }
  }
});

test('seam test 2: apply(ctx) works under strict Cordis Proxy and registers all 7 slots without touching uninjected props', () => {
  const mod = loadClientModule();
  const registered = [];
  const registeredEvents = [];

  const services = {
    slots: {
      inject(_name, fn) { return fn(); },
      register(meta, component) { registered.push({ meta, component }); return () => {}; },
    },
    connection: { rpc: { call: async () => ({ ok: true, value: { accounts: [] } }) } },
    uiConversation: { events: { register(def) { registeredEvents.push(def); } } },
    sidebarRight: {},
  };

  // Strict Cordis ReflectService Proxy: direct property read of unknown key throws!
  const strictCtx = new Proxy(
    {
      get(name) { return services[name]; },
      inject() {},
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    },
  );

  mod.apply(strictCtx);

  const slotNames = registered.map((r) => r.meta.name).sort();
  assert.deepEqual(slotNames, [
    'conversation.chat.turnTail',
    'plugins.bundle.config',
    'plugins.detail.actions',
    'plugins.detail.badge',
    'settings.section',
    'shell.overlay',
    'sidebar.footer.action',
  ]);
  assert.equal(registeredEvents.length, 1);

  // Verify plugin detail Entry components return null for foreign bundles without running Hooks
  const actionsEntry = registered.find((r) => r.meta.name === 'plugins.detail.actions').component;
  assert.equal(actionsEntry({ subject: { kind: 'bundle', pkg: { name: '@local/other' } } }), null);
  assert.ok(actionsEntry({ subject: { kind: 'bundle', pkg: { name: '@local/echomind' } } }));
});

test('eventDefinition projects real DSH tool/result events into TurnTail via turn.data.get("echomind")', () => {
  const mod = loadClientModule();
  const evDef = mod.eventDefinition;

  // Simulate exact DSH 0.2.2-rc.5 event shape: callId nested under message.source.callId,
  // JSON payload nested inside message.content[].text, surfaceOp: "append".
  const callEv = { type: 'tool/call', seq: 10, data: { turn: 3, callId: 'c1', name: 'echomind_stage_todo_push' } };
  assert.ok(evDef.match(callEv));
  let state = evDef.start({}, { event: callEv });

  const todoPayload = {
    kind: 'echomind-todo-draft',
    draftId: 'd1',
    meetingId: 'm1',
    meetingTitle: '开发任务安排',
    todos: [{ id: 't1', title: '完成接口联调', detail: '', ownerPersonId: 'ou_1', due: '2026-11-25' }],
    knowledge: { off: false, synced: true },
  };
  const resEv = {
    type: 'tool/result',
    seq: 11,
    surfaceOp: 'append',
    data: {
      turn: 3,
      message: {
        source: { callId: 'c1' },
        content: [{ type: 'text', text: JSON.stringify(todoPayload) }],
      },
    },
  };
  state = evDef.update({ state }, { event: resEv });
  assert.equal(state.value.todoDrafts.length, 1);
  assert.equal(state.value.todoDrafts[0].draftId, 'd1');

  const loc = evDef.buildLocationData({ state }, 'turn', null);
  assert.equal(loc.kind, 'turn');
  assert.equal(loc.key, 'echomind');
  assert.equal(loc.turn, 3);

  // Verify TurnTail reads turn.data.get("echomind") (DSH host contract) and renders non-null card!
  const turnData = new Map([[loc.key, loc.value]]);
  const rendered = mod.TurnTail({
    turn: { data: turnData },
    services: { connection: () => ({ rpc: { call: async () => ({ ok: true, value: {} }) } }) },
    store: { getSnapshot: () => ({ status: 'idle', state: null, error: '' }), subscribe: () => () => {} },
    liveStore: { getSnapshot: () => ({ recording: null, jobs: [] }), subscribe: () => () => {} },
  });
  assert.ok(rendered, 'TurnTail must render card when turn.data.get("echomind") has todoDrafts');

  // Persisted pushed record marks draft as pushed
  const pushedEv = {
    type: 'plugin:echomind/todos-pushed',
    seq: 12,
    data: { turn: 3, callSeq: 10, draftId: 'd1', meetingId: 'm1', status: 'pushed', pushedCount: 1 },
  };
  state = evDef.update({ state }, { event: pushedEv });
  assert.equal(state.value.pushedByDraft.d1.pushedCount, 1);

  // surfaceOp replace invalidates replaced seq range cleanly
  const replaceEv = {
    type: 'turn/replace',
    seq: 13,
    surfaceOp: { op: 'replace', startSeq: 10, endSeq: 12 },
    data: { turn: 3 },
  };
  const replaced = evDef.update({ state }, { event: replaceEv });
  assert.equal(replaced.value.todoDrafts.length, 0);
  assert.equal(replaced.value.pushedByDraft.d1, undefined);
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || !node.props) return [];
  return [node, ...elements(node.children), ...elements(node.props.body), ...elements(node.props.footer)];
}

function button(node, label) {
  const found = elements(node).find((el) => el.type === 'button' && el.children.includes(label));
  assert.ok(found, 'Missing button ' + label);
  return found.props;
}

// Minimal hook lifecycle for testing the plain client bundle without a DOM or a React dependency.
function mountClient(globals) {
  const slots = [];
  let index = 0;
  const effects = [];
  const mod = loadClientModule({
    useRef(value) {
      return slots[index++] ??= { current: value };
    },
    useState(value) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof value === 'function' ? value() : value;
      return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useEffect(effect, deps) {
      const i = index++;
      const prev = slots[i];
      if (prev && deps && deps.every((dep, j) => Object.is(dep, prev.deps[j]))) return;
      effects.push(() => {
        prev?.cleanup?.();
        slots[i] = { deps, cleanup: effect() };
      });
    },
  }, globals);
  return {
    mod,
    render(component, props) {
      index = 0;
      const tree = component(props);
      effects.splice(0).forEach((effect) => effect());
      return tree;
    },
    unmount() { slots.splice(0).forEach((slot) => slot?.cleanup?.()); },
  };
}

function mockServices(handler) {
  const connection = { rpc: { async call(_path, name, { args }) {
    return { ok: true, value: await handler(name.slice('echomind/'.length), args) };
  } } };
  return { connection: () => connection };
}

test('TurnTail keeps latest minutes per meeting by result sequence even when calls finish out of order', () => {
  const mod = loadClientModule();
  const def = mod.eventDefinition;
  const call = (seq, callId) => ({ type: 'tool/call', seq, data: { turn: 1, name: 'echomind_get_meeting', callId } });
  const result = (seq, callId, overview) => ({
    type: 'tool/result', seq, data: { turn: 1, callId, result: { kind: 'echomind-minutes-card', meetingId: 'm', minutes: { overview } } },
  });
  let state = def.start({}, { event: call(1, 'a') });
  for (const event of [call(2, 'b'), result(3, 'b', 'first'), result(4, 'a', 'second'), call(5, 'c'), result(6, 'c', 'latest')]) {
    state = def.update({ state }, { event });
    if (event.seq === 4) assert.equal(state.value.minutesCards[0].minutes.overview, 'second');
  }
  assert.equal(state.value.minutesCards.length, 1);
  const card = mod.TurnTail({ turn: { data: new Map([['echomind', state.value]]) } });
  assert.equal(card.props.item.minutes.overview, 'latest');
  const record = { type: 'plugin:echomind/minutes-presented', seq: 7, data: { turn: 1, meetingId: 'm', minutes: { overview: 'persisted' } } };
  state = def.update({ state }, { event: record });
  assert.equal(state.value.minutesCards[0].minutes.overview, 'persisted');
});

test('TurnTail replay locks cancelled todo drafts and hides confirm actions on reload', () => {
  const mod = loadClientModule();
  const def = mod.eventDefinition;
  for (const type of ['plugin:echomind/todo-cancelled', 'echomind/todo-cancelled']) {
    const draft = { type: 'plugin:echomind/todo-draft', seq: 2, data: { turn: 1, draftId: 'd', todos: [{ title: '工作' }] } };
    const cancelled = { type, seq: 3, data: { turn: 1, draftId: 'd' } };
    assert.ok(def.match(cancelled));
    const state = def.update({ state: def.start({}, { event: draft }) }, { event: cancelled });
    const card = mod.TurnTail({ turn: { data: new Map([['echomind', state.value]]) } });
    assert.equal(card.props.outcome.status, 'cancelled');
    const nodes = elements(card.type(card.props));
    assert.ok(nodes.some((n) => n.children.includes('已取消')));
    assert.ok(!nodes.some((n) => n.children.includes('确认并推送到飞书')));
  }
});

test('live store drops delayed idle responses, preserves fast polling and shares meeting status lookups', async () => {
  const delays = [];
  const pending = [];
  let details = 0;
  const mod = loadClientModule({}, { setTimeout(_fn, delay) { delays.push(delay); return 1; }, clearTimeout() {} });
  const store = mod.createLiveStore(mockServices((method) => {
    if (method === 'getMeetingDetail') {
      details++;
      return { meeting: { status: 'ready' } };
    }
    return new Promise((resolve) => pending.push(resolve));
  }).connection);
  const unsubscribe = store.subscribe(() => {});
  store.started({ meetingId: 'm', warnings: ['系统声音未开启'] });
  await flush();
  pending[1]({ recording: { meetingId: 'm', warnings: [] }, jobs: [] });
  await flush();
  pending[0]({ recording: null, jobs: [] });
  await flush();
  assert.equal(store.getSnapshot().recording.warnings[0], '系统声音未开启');
  assert.deepEqual(delays, [220]);
  store.poke();
  await flush();
  pending[2]({ recording: null, jobs: [] });
  await flush();
  assert.deepEqual(await Promise.all([store.meetingStatus('m'), store.meetingStatus('m')]), ['ready', 'ready']);
  assert.equal(details, 1);
  unsubscribe();
});

test('authorization explicitly sends a cleared code and cancels requests returned after unmount', async () => {
  const ui = mountClient();
  const calls = [];
  let finish;
  const props = { initialJoinCode: 'OLD', services: mockServices((method, args) => {
    calls.push([method, args]);
    if (method === 'startAuthorization') return new Promise((resolve) => { finish = resolve; });
  }) };
  const render = () => ui.render(ui.mod.AuthorizeDialog, props);
  elements(render()).find((el) => el.type === 'input').props.onChange({ target: { value: '' } });
  button(render(), '前往飞书授权').onClick();
  await flush();
  ui.unmount();
  finish({ requestId: 'late', verifyUrl: 'https://example.org/authorize' });
  await flush();
  assert.equal(calls[0][1].joinCode, '');
  assert.equal(calls[1][0], 'cancelAuthorization');
  assert.equal(calls[1][1].requestId, 'late');
});

test('account panel uses unsaved mirror overrides, offers forced repair and confirms server changes inline', async () => {
  const ui = mountClient();
  const calls = [];
  const store = ui.mod.createAccountStore(() => null);
  const state = { accounts: [{ id: 'a' }], activeAccountId: 'a', serverUrl: 'https://old.example', lastJoinCode: 'OLD' };
  store.applyState(state);
  let runtime = { binaries: { ready: true, transcribe: { ready: true } }, modelsError: '组件损坏' };
  const props = { store, services: mockServices((method, args) => {
    calls.push([method, args]);
    if (method === 'getRuntimeStatus') return runtime;
    if (method === 'saveSettings') return { accounts: [], serverUrl: args.patch.serverUrl };
    return {};
  }) };
  const render = () => ui.render(ui.mod.AccountPanel, props);
  const change = (id, value) => elements(render()).find((el) => el.props.id === id).props.onChange({ target: { value } });
  render();
  await flush();
  elements(render()).find((el) => el.props['aria-expanded'] && el.children[0].children.includes('高级设置（服务器与自定义镜像）')).props.onClick();
  change('emu-bin-mirror', ' https://custom.example/bin ');
  change('emu-model-mirror', ' https://custom.example/models ');
  change('emu-test-code', '');
  button(render(), '测试连接').onClick();
  await flush();
  assert.equal(calls.find(([method]) => method === 'testConnection')[1].joinCode, '');
  runtime = { binaries: { ready: false, transcribe: { ready: true } }, models: { ready: false } };
  button(render(), '重新安装/修复').onClick();
  await flush();
  button(render(), '安装缺失组件').onClick();
  await flush();
  button(render(), '下载模型').onClick();
  await flush();
  const installs = calls.filter(([method]) => method === 'installBinaries');
  assert.deepEqual(installs.map(([, args]) => args.force), [true, false]);
  assert.equal(installs[0][1].mirrorUrl, 'https://custom.example/bin');
  assert.equal(calls.find(([method]) => method === 'downloadModels')[1].modelMirrorUrl, 'https://custom.example/models');
  change('emu-server-url', 'https://new.example');
  button(render(), '保存配置').onClick();
  await flush();
  assert.ok(!calls.some(([method]) => method === 'saveSettings'));
  button(render(), '确认断开并保存').onClick();
  await flush();
  assert.equal(calls.find(([method]) => method === 'saveSettings')[1].patch.disconnectAccounts, true);
  ui.unmount();
});

test('local playback does not wait for directory and falls back once per seek, revoking replaced and unmounted blobs', async () => {
  const revoked = [];
  let count = 0;
  const ui = mountClient({ URL: {
    createObjectURL(blob) { assert.equal(blob.type, 'audio/wav'); return 'blob:' + (++count); },
    revokeObjectURL(url) { revoked.push(url); },
  } });
  const starts = [];
  const props = {
    meetingId: 'm', initialTab: 'transcript',
    services: mockServices((method, args) => {
      if (method === 'listDirectory') return new Promise(() => {});
      if (method === 'getMeetingDetail') return { meeting: { hasAudio: true, id: 'm' } };
      if (method === 'getPlaybackInfo') return { url: 'http://localhost/audio' };
      if (method === 'getTranscriptPage') return { segments: [{ id: 'seg-1', start: 34000 }, { id: 'seg-2', start: 70000 }] };
      if (method === 'getAudioSlice') {
        starts.push(args.startMs);
        return { base64: 'AQI=' };
      }
    }),
  };
  const render = () => elements(ui.render(ui.mod.MeetingDetailModal, props));
  render();
  await flush();
  const nodes = render();
  const audio = nodes.find((n) => n.type === 'audio').props;
  assert.equal(audio.src, 'http://localhost/audio');
  audio.ref.current = { play: () => Promise.reject(new Error('Range unavailable')) };
  const segments = nodes.filter((n) => n.props.className === 'emu-seg');
  segments[0].props.onClick();
  await flush();
  audio.onError({ currentTarget: audio.ref.current });
  assert.equal(render().find((n) => n.type === 'audio').props.src, 'blob:1');
  segments[1].props.onClick();
  await flush();
  assert.equal(render().find((n) => n.type === 'audio').props.src, 'blob:2');
  assert.deepEqual(starts, [34000, 70000]);
  assert.deepEqual(revoked, ['blob:1']);
  ui.unmount();
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
});

test('knowledge failure reports the returned error and retries the same intended change', async () => {
  const ui = mountClient();
  const calls = [];
  const services = mockServices((method, args) => {
    calls.push([method, args.enabled]);
    return { ok: calls.length > 1, off: true, error: calls.length === 1 ? '撤下失败' : null };
  });
  const card = ui.render(ui.mod.MeetingMinutesCard, { item: { meetingId: 'm' }, services });
  const toggle = elements(card).find((el) => el.type.name === 'KnowledgeToggle');
  ui.unmount();
  const render = () => ui.render(toggle.type, { ...toggle.props, onChange(kb) { toggle.props.knowledge = kb; } });
  elements(render()).find((el) => el.type === 'input').props.onChange({ target: { checked: false } });
  await flush();
  const failed = render();
  assert.ok(elements(failed).some((el) => el.children.includes('撤下失败')));
  button(failed, '重试').onClick();
  await flush();
  assert.deepEqual(calls, [['setKnowledgeSync', false], ['setKnowledgeSync', false]]);
  assert.ok(!elements(render()).some((el) => el.props.role === 'alert'));
  ui.unmount();
});

test('waiting banners show direct actions and snoozing leaves the backend job intact', async () => {
  for (const [step, action] of [['models', '下载模型并继续'], ['waiting_binary', '一键安装并继续'], ['auth', '连接飞书账户']]) {
    const ui = mountClient();
    const snapshot = { jobs: [{ meetingId: 'm', step }] };
    const store = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    const calls = [];
    const props = { liveStore: store, services: mockServices((method) => calls.push(method)) };
    const render = () => ui.render(ui.mod.FloatingRecorderBar, props);
    const view = render();
    assert.ok(button(view, action));
    button(view, '稍后处理').onClick();
    assert.equal(render(), null);
    await flush();
    assert.deepEqual(calls, []);
    assert.equal(snapshot.jobs.length, 1);
    ui.unmount();
  }
});

test('blocked auth links remain copyable and five failed polls stop with a retry action', async () => {
  const timers = new Map();
  let timerId = 0;
  const ui = mountClient({
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  });
  let polls = 0;
  const url = 'https://example.org/verify';
  const props = { services: mockServices((method) => {
    if (method === 'startAuthorization') {
      return { requestId: 'r', verifyUrl: url, expiresAt: new Date(Date.now() + 90000).toISOString() };
    }
    if (method === 'pollAuthorization') {
      polls++;
      throw new Error('offline');
    }
  }) };
  const render = () => ui.render(ui.mod.AuthorizeDialog, props);
  button(render(), '前往飞书授权').onClick();
  await flush();
  assert.ok(elements(render()).some((el) => el.type === 'input' && el.props.readOnly && el.props.value === url));
  for (let i = 0; i < 5; i++) {
    const [id, poll] = [...timers].find(([, timer]) => timer.delay <= 6000);
    timers.delete(id);
    poll.fn();
    await flush();
  }
  assert.equal(polls, 5);
  assert.equal(timers.size, 0);
  assert.ok(button(render(), '重试授权'));
  ui.unmount();
});

test('recording card replaces completed jobs with the persisted meeting status', async () => {
  const ui = mountClient();
  let snapshot = { jobs: [{ meetingId: 'm', label: '生成纪要' }] };
  let notify;
  const props = {
    item: { meetingId: 'm', action: 'started', message: '已开始双轨会议录音' },
    liveStore: { getSnapshot: () => snapshot, subscribe(fn) { notify = fn; return () => {}; } },
    services: mockServices(() => ({ meeting: { status: 'pushed' } })),
  };
  const render = () => elements(ui.render(ui.mod.RecordingProgressCard, props));
  assert.ok(render().some((el) => el.children.includes('生成纪要')));
  snapshot = { jobs: [] };
  notify();
  render();
  await flush();
  const done = render();
  assert.ok(done.some((el) => el.children.includes('已推送飞书')));
  assert.ok(!done.some((el) => el.children.includes(props.item.message)));
  ui.unmount();
});

test('stale directory results cannot populate another account’s todo owner list', async () => {
  const ui = mountClient();
  const store = ui.mod.createAccountStore(() => null);
  store.applyState({ activeAccountId: 'a' });
  const requests = [];
  const props = {
    store, item: { todos: [{ title: '工作' }] },
    services: mockServices(() => new Promise((resolve) => requests.push(resolve))),
  };
  const render = () => elements(ui.render(ui.mod.TodoConfirmCard, props));
  render();
  await flush();
  store.applyState({ activeAccountId: 'b' });
  render();
  await flush();
  requests[1]({ people: [{ id: 'b1', name: '新账户同事' }] });
  requests[0]({ people: [{ id: 'a1', name: '原账户同事' }] });
  await flush();
  const options = render().filter((el) => el.type === 'option');
  assert.ok(options.some((el) => el.props.value === 'b1'));
  assert.ok(!options.some((el) => el.props.value === 'a1'));
  ui.unmount();
});

async function mountTodoDetail(t, todos, overrides = {}) {
  const ui = mountClient();
  t.after(() => ui.unmount());
  const store = ui.mod.createAccountStore(() => null);
  store.applyState({ activeAccountId: 'a', activeAccount: { openId: 'ou_a' } });
  const view = {
    store, saves: [], loads: 0, requests: [],
    meeting: {
      id: 'm', ownerAccountId: 'a', title: '例会', status: 'review', speakers: [{ id: 'S1', label: '甲' }],
      minutes: { overview: '会上讨论了回款计划。', editedAt: '2026-12-01T00:00:00Z' },
      todos, todosRevision: todosRevision(todos), transcriptRevision: 'tr-1', ...overrides,
    },
  };
  const props = {
    store, meetingId: 'm',
    services: mockServices(async (method, args) => {
      view.requests.push([method, args]);
      if (method === 'listDirectory') {
        const people = store.getSnapshot().state.activeAccountId === 'a'
          ? [{ id: 'a1', name: '李四' }, { id: 'a2', name: '王五' }] : [{ id: 'b1', name: '其他公司成员' }];
        return { people: view.people || people };
      }
      if (method === 'renameSpeaker') return view.renameGate;
      if (method === 'updateMeetingMinutes') return view.minutesGate;
      if (method === 'getTranscriptPage') return { segments: [{ id: 'seg-0001', start: 400, text: '原话' }] };
      if (method === 'getMeetingDetail') {
        view.loads++;
        const meeting = view.meeting;
        if (view.refreshGate) await view.refreshGate;
        return { meeting };
      }
      if (method === 'updateMeetingTodos') {
        const request = structuredClone(args);
        view.saves.push(request);
        if (view.saveGate) await view.saveGate;
        const result = applyTodosEdit(view.meeting, request.todos, 'now', request.baseRevision);
        const saved = { ...result, meetingId: args.meetingId, todosRevision: todosRevision(result.todos),
          todosEditedAt: 'now', minutesRevision: 'rev|todos:now' };
        view.meeting = { ...view.meeting, ...saved };
        return saved;
      }
    }),
  };
  view.switchMeeting = async (meeting) => {
    props.meetingId = meeting.id;
    view.meeting = meeting;
    view.render();
    await flush();
  };
  view.render = () => ui.render(ui.mod.MeetingDetailModal, props);
  view.click = (label) => button(view.render(), label).onClick();
  view.field = (label, idx = 0) => elements(view.render()).filter((el) => el.props['aria-label'] === label)[idx].props;
  view.change = (label, value, idx) => view.field(label, idx).onChange({ target: { value } });
  view.hasText = (text) => elements(view.render()).some((el) => el.children.includes(text));
  view.render();
  await flush();
  return view;
}

test('MeetingDetailModal edits local todos inline, keeps pushed rows read-only and saves the opening revision', async (t) => {
  const pushed = {
    id: 'sent', title: '已提交的报告', ownerPersonId: 'a1', due: '2026-12-01', status: 'pushed',
    feishuTaskId: 'task1', feishuTaskUrl: 'https://example.org/task1',
  };
  const todos = [
    { id: 'd', title: '原事项', ownerMention: '小王', evidence: ['seg-0001'] },
    pushed, { id: 'remove', title: '待删除' },
  ];
  const view = await mountTodoDetail(t, todos);
  const { click, render, change, field, hasText } = view;
  click('重新生成纪要');
  assert.ok(hasText('仍然重新生成'));
  click('编辑待办');
  assert.ok(hasText('会上讨论了回款计划。'));
  assert.equal(render().props.dismissOnBackdrop, false);
  assert.equal(button(render(), '编辑纪要').disabled, true);
  assert.equal(button(render(), '重新生成纪要').disabled, true);
  assert.ok(!hasText('仍然重新生成'));
  assert.ok(hasText('待定（原提及：小王）'));
  const rows = elements(render()).filter((el) => el.props.className === 'emu-todo-row');
  assert.equal(rows.length, 3);
  assert.ok(elements(rows[1]).some((el) => el.children.includes('已推送飞书')));
  assert.ok(elements(rows[1]).some((el) => el.children.includes('负责人：李四 · 截止：2026-12-01')));
  assert.ok(button(rows[1], '打开飞书任务'));
  assert.ok(!elements(rows[1]).some((el) => ['input', 'select'].includes(el.type) || el.children.includes('删除')));
  button(rows[2], '删除').onClick();
  change('待办事项标题', '核实回款');
  change('负责人', 'a2');
  change('截止日期', '2026-12-28');
  change('补充说明', '核对流水');
  click('seg-0001');
  assert.ok(hasText('原话'));
  click('结构化纪要');
  assert.equal(field('待办事项标题').value, '核实回款');
  click('+ 添加待办');
  change('待办事项标题', '联系对方', 1);
  change('负责人', '__external__', 1);
  change('外部联系人', '刘经理');
  const save = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  view.saveGate = save.promise;
  view.refreshGate = refresh.promise;
  click('保存待办');
  await flush();
  assert.equal(button(render(), '正在保存…').disabled, true);
  assert.equal(field('待办事项标题').disabled, true);
  assert.deepEqual(view.saves, [{
    meetingId: 'm', baseRevision: todosRevision(todos),
    todos: [
      { id: 'd', title: '核实回款', ownerPersonId: 'a2', ownerMention: null, external: false, due: '2026-12-28', detail: '核对流水' },
      pushed,
      { title: '联系对方', ownerPersonId: null, ownerMention: '刘经理', external: true, due: null, detail: '' },
    ],
  }]);
  save.resolve();
  await flush();
  assert.equal(view.loads, 2);
  assert.ok(hasText('已保存待办修改。'));
  assert.ok(hasText('核实回款') && hasText('联系对方') && !hasText('待删除'));
  assert.equal(render().props.dismissOnBackdrop, true);
  assert.equal(button(render(), '编辑纪要').disabled, false);
  assert.equal(button(render(), '重新生成纪要').disabled, false);
  const savedRevision = view.meeting.todosRevision;
  click('编辑待办');
  view.refreshGate = null;
  change('截止日期', '');
  click('保存待办');
  await flush();
  assert.equal(view.saves[1].baseRevision, savedRevision);
  assert.equal(view.saves[1].todos[0].due, null);
  assert.equal(view.loads, 3);
  refresh.resolve(); // 第一次保存触发的刷新最后才回来，不能把刚清空的日期带回来。
  await flush();
  click('编辑待办');
  assert.equal(field('截止日期').value, '');
});

test('MeetingDetailModal supports the first todo, validates titles, and skips unchanged saves', async (t) => {
  const view = await mountTodoDetail(t, []);
  const { click, render, change, hasText } = view;
  assert.ok(hasText('待办（0）') && hasText('暂无待办事项'));
  click('编辑纪要');
  assert.equal(button(render(), '编辑待办').disabled, true);
  assert.equal(render().props.dismissOnBackdrop, false);
  click('取消');
  click('编辑待办');
  click('+ 添加待办');
  change('待办事项标题', '  ');
  click('保存待办');
  assert.ok(hasText('有待办标题为空，请填写或删除后再保存。'));
  click('删除');
  click('保存待办');
  assert.ok(hasText('待办没有改动。'));
  assert.ok(!hasText('有待办标题为空，请填写或删除后再保存。'));
  assert.equal(view.saves.length, 0);
  click('编辑待办');
  click('+ 添加待办');
  change('待办事项标题', '第一条');
  click('保存待办');
  await flush();
  assert.ok(hasText('待办（1）') && hasText('第一条'));
  assert.equal(view.saves[0].baseRevision, todosRevision([]));
});

test('MeetingDetailModal retains the draft on TODOS_CHANGED until cancel and refreshes the next edit', async (t) => {
  const view = await mountTodoDetail(t, [{ id: 'd', title: '原记录', evidence: ['seg-0001'] }]);
  const { click, render, change, field } = view;
  click('编辑待办');
  change('待办事项标题', '本机草稿');
  const newer = [{ id: 'd', title: '别人刚保存的内容' }];
  view.meeting = { ...view.meeting, todos: newer, todosRevision: todosRevision(newer), transcriptRevision: 'tr-2' };
  click('保存待办');
  await flush();
  assert.equal(view.loads, 2);
  assert.match(elements(render()).find((el) => el.props.role === 'alert').children[0], /更新过.*复制.*取消.*刷新/u);
  assert.equal(field('待办事项标题').value, '本机草稿');
  assert.equal(render().props.dismissOnBackdrop, false);
  const requests = view.requests.length;
  click('seg-0001');
  await flush();
  assert.ok(view.hasText('逐字稿已更新，原话出处可能已变化，请取消编辑并刷新后再查看。'));
  assert.equal(field('待办事项标题').value, '本机草稿');
  assert.equal(view.requests.length, requests);
  click('取消');
  click('编辑待办');
  assert.equal(field('待办事项标题').value, '别人刚保存的内容');
  assert.ok(!elements(render()).some((el) => el.props.role === 'alert'));
});

test('MeetingDetailModal keeps unsaved input across account switches and limits owner choices', async (t) => {
  const view = await mountTodoDetail(t, [{ id: 'd', title: '对账', ownerPersonId: 'a1', ownerMention: '小李' }]);
  const { click, render, change, field } = view;
  click('编辑待办');
  change('待办事项标题', '对账草稿');
  change('负责人', 'a2');
  view.store.applyState({ activeAccountId: 'b' });
  render();
  await flush();
  assert.equal(field('待办事项标题').value, '对账草稿');
  assert.equal(button(render(), '保存待办').disabled, true);
  const options = elements(render()).filter((el) => el.type === 'option' && !el.props.disabled);
  assert.deepEqual(options.map((el) => el.props.value), ['', '__external__', 'a1']);
  assert.ok(elements(render()).some((el) => el.children.join('').includes('请切回会议所属账户')));
  change('负责人', '');
  assert.equal(button(render(), '保存待办').disabled, false);
  click('保存待办');
  await flush();
  assert.equal(view.saves[0].todos[0].ownerPersonId, null);
  assert.equal(view.saves[0].todos[0].ownerMention, null);
});

test('MeetingDetailModal blocks legacy-account, signed-out, external and disappeared directory choices', async (t) => {
  const view = await mountTodoDetail(t, [
    { id: 'd', title: '内部待办' },
    { id: 'e', title: '外部待办', external: true, ownerPersonId: 'ext', ownerMention: '我' },
  ], { ownerAccountId: null, recorderId: 'ou_a' });
  const { click, render, change, store } = view;
  const options = () => elements(render()).filter((el) => el.type === 'option').map((el) => el.props.value);
  click('编辑待办');
  assert.ok(!options().includes('ext'));
  change('负责人', 'a2');
  for (const state of [{ activeAccountId: 'b', activeAccount: { openId: 'ou_b' } }, {}]) {
    store.applyState(state);
    render();
    await flush();
    assert.ok(!options().includes('b1') && !options().includes('a1'));
    assert.equal(button(render(), '保存待办').disabled, true);
  }
  view.people = [{ id: 'a1', name: '李四' }, { id: 'ext', external: true }];
  store.applyState({ activeAccountId: 'a', activeAccount: { openId: 'ou_a' } });
  render();
  await flush();
  assert.ok(options().includes('a1') && !options().includes('ext'));
  assert.equal(button(render(), '保存待办').disabled, true);
  change('负责人', 'a1');
  assert.equal(button(render(), '保存待办').disabled, false);
});

test('MeetingDetailModal confirms a todo-only overwrite with the latest revision before detail refresh', async (t) => {
  const view = await mountTodoDetail(t, [{ id: 'd', title: '待删除' }], { minutes: { overview: '未修订纪要' } });
  const refresh = Promise.withResolvers();
  view.refreshGate = refresh.promise;
  view.click('编辑待办');
  view.click('删除');
  view.click('保存待办');
  await flush();
  view.click('重新生成纪要');
  assert.ok(view.hasText('这场纪要或待办人工修订过，重新生成会覆盖这些修订（已推送飞书的待办会保留）。'));
  assert.ok(!view.requests.some(([method]) => method === 'regenerateMinutes'));
  view.click('仍然重新生成');
  await flush();
  const [, args] = view.requests.find(([method]) => method === 'regenerateMinutes');
  assert.equal(args.baseRevision, 'rev|todos:now');
  assert.equal(args.overwriteEdits, true);
  refresh.resolve();
});

test('MeetingDetailModal drops late rename callbacks, detail loads and stale draft handlers across meetings', async (t) => {
  const view = await mountTodoDetail(t, [{ id: 'a', title: '甲事项' }]);
  const { click, render, change } = view;
  const rename = Promise.withResolvers();
  view.renameGate = rename.promise;
  click('甲');
  click('保存');
  click('编辑待办');
  change('待办事项标题', '甲草稿');
  const staleSave = button(render(), '保存待办').onClick;
  const second = { ...view.meeting, id: 'b', title: '乙会议', todos: [], todosRevision: todosRevision([]) };
  await view.switchMeeting(second);
  rename.resolve({});
  staleSave();
  await flush();
  assert.equal(view.loads, 2);
  assert.equal(view.saves.length, 0);
  assert.equal(render().props.title, '乙会议');
  assert.ok(view.hasText('暂无待办事项'));
  const refresh = Promise.withResolvers();
  view.refreshGate = refresh.promise;
  click('甲');
  click('保存');
  await flush();
  assert.equal(view.loads, 3);
  view.refreshGate = null;
  await view.switchMeeting({ ...second, id: 'c', title: '丙会议' });
  refresh.resolve();
  await flush();
  assert.equal(render().props.title, '丙会议');
  assert.equal([...clientSource.matchAll(/h\(MeetingDetailModal,\s*\{\s*key:/gu)].length, 4);
});

test('MeetingDetailModal never applies a delayed minutes save to another meeting', async (t) => {
  const view = await mountTodoDetail(t, []);
  const gate = Promise.withResolvers();
  view.minutesGate = gate.promise;
  view.click('编辑纪要');
  elements(view.render()).find((el) => el.type === 'textarea').props.onChange({ target: { value: '甲修订' } });
  view.click('保存修订');
  await flush();
  assert.ok(view.requests.some(([method]) => method === 'updateMeetingMinutes'));
  await view.switchMeeting({ ...view.meeting, id: 'b', title: '乙会议', minutes: { overview: '乙概要' } });
  gate.resolve({ title: '甲会议', minutes: { overview: '甲修订' } });
  await flush();
  assert.equal(view.loads, 2);
  assert.equal(view.render().props.title, '乙会议');
  assert.ok(view.hasText('乙概要'));
});

test('live transfer progress reports real MB and keeps unknown totals indeterminate', () => {
  const mod = loadClientModule();
  const live = { jobs: [], binaryInstall: { kind: 'capture', received: 1500000, total: 3000000 }, modelDownload: { received: 5000000, total: 0 } };
  const tree = mod.FloatingRecorderBar({ liveStore: { getSnapshot: () => live } });
  const downloads = elements(tree).find((el) => el.type.name === 'DownloadProgress');
  const components = elements(downloads.type(downloads.props)).filter((el) => el.type.name === 'TransferProgress');
  const nodes = components.flatMap((el) => elements(el.type(el.props)));
  assert.ok(nodes.some((el) => el.children.includes('1.5 MB / 3.0 MB · 50%')));
  assert.ok(nodes.some((el) => el.children.includes('5.0 MB')));
  const bars = nodes.filter((el) => el.type === 'progress');
  assert.deepEqual(bars.map((el) => el.props.value), [1500000, undefined]);
});

test('speaker rename refreshes local speakers even if voiceprint storage fails', async () => {
  const ui = mountClient();
  let loads = 0;
  const props = {
    meetingId: 'm',
    services: mockServices((method) => {
      if (method === 'getMeetingDetail') {
        loads++;
        return { meeting: { speakers: [{ id: 'sp1', label: loads === 1 ? '说话人 1' : '李四' }] } };
      }
      if (method === 'renameSpeaker') return { voiceprintWarning: '声纹保存失败' };
      return {};
    }),
  };
  const render = () => ui.render(ui.mod.MeetingDetailModal, props);
  render();
  await flush();
  button(render(), '说话人 1').onClick();
  button(render(), '保存').onClick();
  await flush();
  const updated = render();
  assert.equal(loads, 2);
  assert.ok(button(updated, '李四'));
  assert.ok(elements(updated).some((el) => el.props.role === 'status' && el.children.join('').includes('声纹保存失败')));
  ui.unmount();
});

test('expired authorization never starts polling and provides a retry path', async () => {
  const ui = mountClient();
  const calls = [];
  const props = { services: mockServices((method) => {
    calls.push(method);
    return { requestId: 'r', verifyUrl: 'https://example.org/auth', expiresAt: new Date(0).toISOString() };
  }) };
  const render = () => ui.render(ui.mod.AuthorizeDialog, props);
  button(render(), '前往飞书授权').onClick();
  await flush();
  assert.deepEqual(calls, ['startAuthorization', 'cancelAuthorization']);
  assert.ok(button(render(), '重试授权'));
  ui.unmount();
});

test('launcher warns before recording and lists all recoverable meetings with resume actions', async () => {
  const ui = mountClient();
  const statuses = ['waiting_auth', 'waiting_binary', 'waiting_models', 'failed', 'ready'];
  const started = { meetingId: 'm', warnings: ['仅录麦克风'] };
  let published;
  const props = {
    liveStore: {
      getSnapshot: () => ({ jobs: [] }), subscribe: () => () => {},
      started(rec) { published = rec; },
    },
    services: mockServices((method) => {
      if (method === 'getRuntimeStatus') return { permissions: { systemAudio: 'denied' }, readiness: { account: { ok: false } } };
      if (method === 'listMeetings') return { meetings: statuses.map((status, id) => ({ id: String(id), status })) };
      if (method === 'startRecording') return started;
      return [];
    }),
  };
  const render = () => ui.render(ui.mod.SidebarRecorderTrigger, props);
  elements(render()).find((el) => el.props.className === 'emu-footer-btn').props.onClick();
  assert.equal(button(render(), '检查录音环境…').disabled, true);
  await flush();
  const launcher = render();
  const nodes = elements(launcher);
  assert.equal(nodes.filter((el) => el.children.includes('继续处理')).length, 4);
  assert.ok(nodes.some((el) => el.props.className?.includes('emu-note-warn') && el.children.join('').includes('尚未连接飞书')));
  assert.ok(nodes.some((el) => el.props.recording?.warnings[0].includes('远端参会人')));
  button(launcher, '开始双轨记录').onClick();
  await flush();
  assert.equal(published, started);
  ui.unmount();
});

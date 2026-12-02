import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const question = (index) => ({ id: `q${index}`, question: `问题 ${index}`, answer: index === 1 ? '原答案' : '', origin: index === 2 ? 'ai' : 'user', selected: true, queried: index === 1, sourceId: index === 2 ? 's2' : 's1', tableIds: index === 1 ? ['orders', 'users'] : [] });
const task = (status = 'running', result = null, kind = 'generalize') => ({ taskId: 'task-1', status, kind, sessionId: 'session-1', sessions: ['session-1', 'session-2', 'session-3'], progress: { phase: status === 'running' ? 'reading' : 'done', completed: result ? 2 : 0, total: 2, success: 1, failed: 1 }, result });
const result = () => ({ updates: [{ ...question(1), answer: '补答结果' }], candidates: [{ ...question(14), id: 'c1', question: '泛化问题', origin: 'ai', answer: '生成答案' }, { ...question(15), id: 'c2', error: 'SQL 查询失败' }] });
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

export async function mountClient(options = {}) {
  let current, dirty = false, tree, nextTimer = 0, rootElement, mounted = true;
  const instances = new Map(), timers = new Map(), effects = [], registrations = [], calls = [], listeners = new Map();
  const fixture = { items: Array.from({ length: 13 }, (_, index) => question(index + 1)), revision: 4, task: null, ...options };
  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) { return { type, props: { ...props, children: children.flat(Infinity) } }; },
    useState(initial) { const instance = current, index = instance.cursor++; if (!(index in instance.hooks)) instance.hooks[index] = typeof initial === 'function' ? initial() : initial; return [instance.hooks[index], (value) => { instance.hooks[index] = typeof value === 'function' ? value(instance.hooks[index]) : value; dirty = true; }]; },
    useRef(initial) { const instance = current, index = instance.cursor++; return instance.hooks[index] ||= { current: initial }; },
    useEffect(callback, deps) { const instance = current, index = instance.cursor++, old = instance.hooks[index]; if (!old || deps.some((value, offset) => value !== old.deps[offset])) { instance.hooks[index] = { deps }; effects.push(() => { old?.cleanup?.(); instance.hooks[index].cleanup = callback(); }); } },
  };
  const host = { showModal() {}, close() {}, focus() {} };
  const render = (element, path, used) => {
    if (!element || typeof element !== 'object') return element;
    if (typeof element.type === 'function') { const key = `${path}:${element.type.name}:${element.props.key || ''}`; let instance = instances.get(key); if (!instance) { instance = { hooks: [] }; instances.set(key, instance); } used.add(key); instance.cursor = 0; current = instance; return render(element.type(element.props), `${key}/result`, used); }
    if (element.props.ref && typeof element.props.ref === 'object') element.props.ref.current = host;
    const ref = {}; if (typeof element.props.ref === 'function') element.props.ref(ref);
    return { ...element, props: { ...element.props, indeterminate: ref.indeterminate, children: element.props.children.map((child, index) => render(child, `${path}/${child?.props?.key || index}`, used)) } };
  };
  const commit = () => { const used = new Set(); tree = render(rootElement, 'root', used); for (const [key, instance] of instances) if (!used.has(key)) { instance.hooks.forEach((hook) => hook?.cleanup?.()); instances.delete(key); } effects.splice(0).forEach((effect) => effect()); };
  const fetch = async (url, request) => {
    assert.ok(url.startsWith('/api/question-set/')); assert.equal(request.credentials, 'same-origin');
    const payload = request.body ? JSON.parse(request.body) : undefined, operation = url.slice('/api/question-set/'.length);
    calls.push({ operation, payload, request }); let value, status = 200;
    if (operation === 'questions') value = { revision: fixture.revision, questions: structuredClone(fixture.items) };
    else if (operation === 'sources') {
      if (fixture.sourcesGate) await fixture.sourcesGate.promise;
      if (fixture.sourcesError) { status = 503; value = { error: '数据源服务不可用' }; }
      else value = { items: ['s1', 's2'].map((id) => ({ id, name: id === 's1' ? '业务库' : '客户库', engine: 'postgres', enabled: true, queryable: true, revision: 1 })) };
    }
    else if (operation.startsWith('schema?')) { if (fixture.schemaGate) await fixture.schemaGate.promise; value = { sourceId: new URLSearchParams(operation.split('?')[1]).get('sourceId'), tables: fixture.schemaTables || [{ tableId: 'orders', name: '订单表', schema: 'public', fields: [], structureHash: 'a' }, { tableId: 'users', name: '用户表', schema: 'public', fields: [], structureHash: 'b' }] }; }
    else if (operation === 'prompt-settings') { fixture.settings ||= { prompt: '当前提示词', defaultPrompt: '默认提示词', protocol: '使用工具查询' }; if (payload) fixture.settings.prompt = payload.prompt; value = fixture.settings; }
    else if (operation.startsWith('ai-tasks?')) value = { task: structuredClone(fixture.task) };
    else if (operation === 'ai-tasks' || operation === 'ai-tasks/retry') { fixture.task = task('running', null, payload.kind || fixture.task?.kind); if (fixture.lostStart) { fixture.lostStart = false; throw new TypeError('response lost'); } value = { task: fixture.task }; }
    else if (operation === 'ai-tasks/cancel') { fixture.task = { ...fixture.task, status: 'cancelling' }; value = { task: fixture.task }; }
    else if (operation === 'results-discard') { fixture.task = null; value = { ok: true }; }
    else if (operation === 'results-apply') {
      const updates = fixture.task.result.updates.filter((item) => payload.updateIds.includes(item.id));
      const questions = [...fixture.items.map((item) => updates.find((update) => update.id === item.id) || item), ...fixture.task.result.candidates.filter((item) => payload.candidateIds.includes(item.id))];
      fixture.task = null; value = { revision: fixture.revision, questions, proofId: 'proof-1' };
    } else if (operation === 'save') {
      if (fixture.saveError) { status = 409; value = { error: '数据集已被修改，请重新加载' }; }
      else { fixture.items = payload.questions; fixture.revision++; value = { revision: fixture.revision, questions: structuredClone(fixture.items) }; }
    } else throw new Error(`Unexpected ${operation}`);
    return { ok: status === 200, status, json: async () => value };
  };
  const addEventListener = (name, fn) => { const set = listeners.get(name) || new Set(); set.add(fn); listeners.set(name, set); };
  const removeEventListener = (name, fn) => listeners.get(name)?.delete(fn);
  let loaded;
  const context = vm.createContext({ console, AbortController, encodeURIComponent, fetch, Date, Set, Map, crypto: { randomUUID }, document: { activeElement: host, addEventListener, removeEventListener }, addEventListener, removeEventListener, confirm: () => fixture.confirm !== false, location: { href: 'https://example.test/' } });
  context.window = context;
  context.setTimeout = (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; }; context.clearTimeout = (id) => timers.delete(id);
  context.setInterval = (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay, interval: true }); return id; }; context.clearInterval = (id) => timers.delete(id);
  context.__ModuleLoader__ = { load(value) { loaded = value; } }; vm.runInContext(source, context);
  const plugin = loaded.factory((name) => { assert.equal(name, 'react'); return React; }), sessions = [];
  plugin.apply({ slots: { inject(name, callback) { callback(); }, register(meta, component) { registrations.push({ meta, component }); } }, get: () => ({ openSession(id) { sessions.push(id); } }) });
  rootElement = React.createElement(registrations.find(({ meta }) => meta.name === 'main').component); dirty = true;
  const flush = async () => { for (let index = 0; index < 100; index++) { if (mounted && dirty) { dirty = false; commit(); } await Promise.resolve(); } };
  const nodes = () => { const all = []; const visit = (node) => { if (!node || typeof node !== 'object') return; all.push(node); node.props.children.forEach(visit); }; visit(tree); return all; };
  const text = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : node?.props?.children?.map(text).join('') || '';
  const control = (label) => nodes().find((node) => node.props['aria-label'] === label);
  const namedButton = (label, aria = false) => nodes().filter((node) => node.type === 'button' && (aria ? node.props['aria-label'] === label : text(node) === label)).at(-1);
  const click = async (label, aria = false) => { const node = namedButton(label, aria); assert.ok(node && !node.props.disabled, `Enabled ${label}`); node.props.onClick?.(); await flush(); };
  const change = async (label, value) => { const node = control(label); assert.ok(node && !node.props.disabled, `Enabled control ${label}`); node.props.onChange({ target: { value, checked: value } }); await flush(); };
  const advance = async () => { for (const [id, timer] of [...timers]) { if (!timer.interval) timers.delete(id); timer.callback(); } await flush(); };
  const unmount = () => { mounted = false; for (const instance of instances.values()) instance.hooks.forEach((hook) => hook?.cleanup?.()); instances.clear(); tree = null; };
  const submit = async () => { nodes().find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} }); await flush(); };
  const event = (name, value) => { for (const callback of listeners.get(name) || []) callback(value); };
  await flush(); return { fixture, calls, nodes, text, control, namedButton, click, change, flush, advance, unmount, submit, sessions, registrations, event, listeners, timers };
}
const calls = (ui, operation) => ui.calls.filter((call) => call.operation === operation);
const table = (ui) => ui.nodes().find((node) => node.props['data-testid'] === 'questions-table');

test('registers React page with Web columns, pagination and local-only selection', async (t) => {
  const ui = await mountClient(); t.after(ui.unmount);
  assert.equal(ui.registrations[0].meta.key, 'question-set');
  assert.match(ui.text(table(ui)), /问题答案来源数据源涉及表操作/); assert.doesNotMatch(ui.text(table(ui)), /评测/);
  assert.equal(ui.control('按数据源筛选').props.value, '');
  assert.equal(ui.control('选择问题 问题 1').props.checked, false);
  assert.equal(ui.control('选择问题 问题 11'), undefined);
  await ui.change('选择问题 问题 1', true); assert.equal(ui.namedButton('保存').props.disabled, true);
  await ui.click('下一页'); assert.ok(ui.control('选择问题 问题 11'));
  await ui.click('AI'); assert.ok(ui.control('选择问题 问题 2')); assert.equal(ui.control('选择问题 问题 1'), undefined);
  await ui.click('全部'); await ui.change('只看已选', true); assert.ok(ui.control('选择问题 问题 1')); assert.equal(ui.control('选择问题 问题 2'), undefined);
  assert.equal(calls(ui, 'save').length, 0); assert.equal(calls(ui, 'ai-tasks?latest=true').length, 1);
});

test('source service failure preserves loaded questions and permits editing unassociated drafts', async (t) => {
  const gate = deferred(), ui = await mountClient({ sourcesGate: gate, sourcesError: true, items: [{ ...question(1), sourceId: null, tableIds: [] }] }); t.after(ui.unmount);
  assert.equal(ui.namedButton('新增问答').props.disabled, true);
  gate.resolve(); await ui.flush(); assert.ok(ui.control('选择问题 问题 1'));
  assert.ok(ui.nodes().some((node) => node.props.role === 'alert' && ui.text(node).includes('数据源服务不可用')));
  assert.equal(ui.namedButton('AI 泛化').props.disabled, true);
  await ui.click('编辑 问题 1', true); await ui.change('问题', '源服务离线仍可编辑'); await ui.submit();
  assert.ok(ui.control('选择问题 源服务离线仍可编辑')); await ui.click('保存'); assert.equal(ui.fixture.items[0].question, '源服务离线仍可编辑');
});

test('edits source and searched multi-table selection in draft then PUT saves selected false', async (t) => {
  const ui = await mountClient(); t.after(ui.unmount);
  await ui.change('选择问题 问题 1', true); await ui.click('编辑 问题 1', true);
  await ui.change('问题', '新问题'); await ui.change('编辑数据源', 's2');
  assert.equal(ui.control('选择表 订单表').props.checked, false);
  await ui.change('搜索涉及表', '用户'); assert.equal(ui.control('选择表 订单表'), undefined); await ui.change('选择表 用户表', true);
  await ui.submit(); assert.equal(calls(ui, 'save').length, 0); assert.equal(ui.namedButton('AI 泛化').props.title, '请先保存未保存的修改');
  await ui.click('保存'); const request = calls(ui, 'save')[0]; assert.equal(request.request.method, 'PUT'); assert.equal(request.payload.revision, 4);
  assert.ok(request.payload.questions.every((item) => item.selected === false));
  assert.equal(request.payload.questions[0].question, '新问题'); assert.equal(request.payload.questions[0].sourceId, 's2'); assert.deepEqual(request.payload.questions[0].tableIds, ['users']);
  assert.equal(ui.control('选择问题 新问题').props.checked, true); assert.equal(ui.namedButton('保存').props.disabled, true);
});

test('batch deletion covers hidden selection and remains local until save', async (t) => {
  const ui = await mountClient(); t.after(ui.unmount);
  await ui.change('选择问题 问题 1', true); await ui.change('选择问题 问题 2', true); await ui.click('用户'); await ui.click('批量删除'); await ui.click('删除');
  assert.equal(ui.fixture.items.length, 13); assert.equal(calls(ui, 'remove').length, 0); await ui.click('保存');
  assert.equal(ui.fixture.items.length, 11); assert.ok(ui.fixture.items.every((item) => !['q1', 'q2'].includes(item.id)));
});

test('AI batch spans sources, restores, selects results, applies draft with proof then saves', async (t) => {
  const ui = await mountClient(); t.after(ui.unmount);
  await ui.change('选择问题 问题 1', true); await ui.change('选择问题 问题 2', true); await ui.click('批量重新查询');
  assert.deepEqual(calls(ui, 'ai-tasks')[0].payload, { kind: 'answer', revision: 4, questionIds: ['q1', 'q2'] });
  await ui.click('查看对话'); await ui.click('查看对话 2'); await ui.click('查看对话 3');
  assert.deepEqual(ui.sessions, ['session-1', 'session-2', 'session-3']);
  assert.equal(ui.namedButton('查看对话 4'), undefined);
  ui.fixture.task = task('succeeded', result(), 'answer'); await ui.advance(); await ui.click('查看结果');
  await ui.change('选择结果 泛化问题', false); assert.equal(ui.control('选择结果 问题 15').props.disabled, true);
  await ui.click('应用所选结果'); assert.equal(calls(ui, 'save').length, 0); assert.equal(ui.fixture.items[0].answer, '原答案');
  assert.deepEqual(calls(ui, 'results-apply')[0].payload, { taskId: 'task-1', candidateIds: [], updateIds: ['q1'] });
  await ui.click('保存'); assert.equal(calls(ui, 'save')[0].payload.proofId, 'proof-1'); assert.equal(ui.fixture.items[0].answer, '补答结果');
});

test('missing source blocks queries and queried flag labels requery', async (t) => {
  const ui = await mountClient({ items: [{ ...question(1), sourceId: null, answer: '', queried: true }] }); t.after(ui.unmount);
  assert.equal(ui.namedButton('重新查询 问题 1', true).props.disabled, true);
  assert.match(ui.namedButton('重新查询 问题 1', true).props.title, /关联数据源/);
});

test('explicit queried=false keeps manual answers labelled query; legacy fallback needs tables', async (t) => {
  const ui = await mountClient({ items: [{ ...question(1), queried: false }, { ...question(2), answer: '旧答案', queried: undefined, tableIds: ['orders'] }, { ...question(3), answer: '手填答案', queried: undefined, tableIds: [] }] }); t.after(ui.unmount);
  assert.ok(ui.namedButton('查询 问题 1', true)); assert.equal(ui.namedButton('重新查询 问题 1', true), undefined);
  assert.ok(ui.namedButton('重新查询 问题 2', true)); assert.ok(ui.namedButton('查询 问题 3', true));
});

test('failed and cancelled tasks expose retry and discard without persisting', async (t) => {
  const ui = await mountClient({ task: task('failed', result()) }); t.after(ui.unmount);
  await ui.click('查看结果'); assert.equal(ui.namedButton('应用所选结果').props.disabled, true); await ui.click('关闭');
  await ui.click('重试失败'); assert.deepEqual(calls(ui, 'ai-tasks/retry')[0].payload, { taskId: 'task-1' });
  await ui.click('取消操作'); assert.equal(calls(ui, 'ai-tasks/cancel').length, 1);
  ui.fixture.task = task('cancelled', result()); await ui.advance();
  await ui.click('查看结果'); assert.equal(ui.namedButton('应用所选结果').props.disabled, true); await ui.click('关闭'); await ui.click('丢弃');
  assert.equal(calls(ui, 'results-discard').length, 1); assert.equal(calls(ui, 'save').length, 0);
});

test('cancelled partial success without item errors can resume unfinished work', async (t) => {
  const cancelled = task('cancelled', { updates: [{ ...question(1), answer: '已完成答案' }, { ...question(2), answer: '', queried: false }], candidates: [] }, 'answer');
  cancelled.progress = { phase: 'answering', completed: 1, total: 2, success: 1, failed: 0 };
  const ui = await mountClient({ task: cancelled }); t.after(ui.unmount);
  assert.equal(ui.namedButton('重试失败'), undefined);
  await ui.click('查看结果'); assert.equal(ui.namedButton('应用所选结果').props.disabled, true); await ui.click('关闭');
  await ui.click('继续未完成项');
  assert.deepEqual(calls(ui, 'ai-tasks/retry')[0].payload, { taskId: 'task-1' });
  assert.ok(ui.namedButton('取消操作')); assert.equal(calls(ui, 'save').length, 0);
});

test('lost start response recovers latest task and failed save retains draft', async (t) => {
  const ui = await mountClient({ lostStart: true }); t.after(ui.unmount);
  await ui.change('选择问题 问题 1', true); await ui.click('AI 泛化'); await ui.advance(); assert.ok(ui.namedButton('取消操作'));
  ui.fixture.task = task('cancelled'); await ui.advance(); await ui.click('丢弃');
  await ui.click('编辑 问题 1', true); await ui.change('问题', '保存失败草稿'); await ui.submit(); ui.fixture.saveError = true; await ui.click('保存');
  assert.ok(ui.control('选择问题 保存失败草稿')); assert.equal(ui.namedButton('保存').props.disabled, false);
});

test('beforeunload and link navigation protect page and editor drafts; cleanup removes listeners', async () => {
  const ui = await mountClient(); let prevented = 0;
  ui.event('beforeunload', { preventDefault() { prevented++; } }); assert.equal(prevented, 0);
  await ui.click('新增问答'); await ui.change('问题', '未完成编辑'); ui.event('beforeunload', { preventDefault() { prevented++; } }); assert.equal(prevented, 1);
  ui.fixture.confirm = false; await ui.click('取消'); assert.ok(ui.control('问题'));
  ui.event('click', { target: { closest: () => ({ href: 'https://example.test/other', target: '', hasAttribute: () => false }) }, preventDefault() { prevented++; }, stopImmediatePropagation() {} }); assert.equal(prevented, 2);
  ui.fixture.confirm = true; await ui.click('取消'); ui.unmount(); assert.ok([...ui.listeners.values()].every((set) => set.size === 0)); assert.equal(ui.timers.size, 0);
});

test('table disclosure shows all linked tables; prompt settings keep existing protocol', async (t) => {
  const ui = await mountClient(); t.after(ui.unmount);
  await ui.click('查看涉及的 2 张表', true); assert.match(ui.text(ui.control('涉及表详情')), /订单表用户表/);
  await ui.click('泛化提示词'); await ui.click('恢复默认'); await ui.submit(); assert.equal(calls(ui, 'prompt-settings').at(-1).payload.prompt, '默认提示词');
});

test('schema requests are shared with editor and cancelled on page unmount', async () => {
  const gate = deferred(), ui = await mountClient({ schemaGate: gate });
  await ui.click('编辑 问题 1', true); const request = calls(ui, 'schema?sourceId=s1')[0];
  assert.equal(calls(ui, 'schema?sourceId=s1').length, 1);
  await ui.click('取消'); assert.equal(request.request.signal.aborted, false);
  ui.unmount(); assert.equal(request.request.signal.aborted, true); gate.resolve(); await ui.flush();
});

test('initial visible hash table IDs resolve to names once per source and cache across filters', async (t) => {
  const hash = '3fdc7c9bd5aa04a3', otherHash = '8544bd882f871db1';
  const items = Array.from({ length: 13 }, (_, index) => ({ ...question(index + 1), sourceId: index === 12 ? 'off-page' : index % 2 ? 's2' : 's1', tableIds: [index % 2 ? otherHash : hash] }));
  const ui = await mountClient({ items, schemaTables: [{ tableId: hash, name: '真实订单表' }, { tableId: otherHash, name: '真实客户表' }] }); t.after(ui.unmount);
  assert.match(ui.text(table(ui)), /真实订单表/); assert.match(ui.text(table(ui)), /真实客户表/);
  assert.doesNotMatch(ui.text(table(ui)), new RegExp(`${hash}|${otherHash}`));
  assert.equal(calls(ui, 'schema?sourceId=s1').length, 1); assert.equal(calls(ui, 'schema?sourceId=s2').length, 1);
  assert.equal(calls(ui, 'schema?sourceId=off-page').length, 0);
  await ui.click('下一页'); assert.equal(calls(ui, 'schema?sourceId=off-page').length, 1);
  await ui.click('上一页'); await ui.click('编辑 问题 1', true); await ui.click('取消');
  await ui.change('按数据源筛选', 's2'); await ui.change('按数据源筛选', '');
  assert.equal(calls(ui, 'schema?sourceId=s1').length, 1); assert.equal(calls(ui, 'schema?sourceId=s2').length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectEvents } from './event-projection.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(__dirname, 'client.js'), 'utf8');
const iconSvgSource = readFileSync(join(__dirname, 'icon.svg'), 'utf8');
const PACKAGE_NAME = '@local/kaneo';

function createRenderer() {
  const instances = new Map();
  let current = null;
  let cursor = 0;
  let effects = [];
  let dirty = false;
  let root = null;
  let tree = null;

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) };
    },
    useState(initial) {
      const inst = current;
      const i = cursor++;
      if (!(i in inst.hooks)) {
        const slot = { value: typeof initial === 'function' ? initial() : initial };
        slot.set = (next) => {
          const val = typeof next === 'function' ? next(slot.value) : next;
          if (!Object.is(val, slot.value)) {
            slot.value = val;
            dirty = true;
          }
        };
        inst.hooks[i] = slot;
      }
      return [inst.hooks[i].value, inst.hooks[i].set];
    },
    useEffect(fn, deps) {
      const inst = current;
      const i = cursor++;
      const slot = inst.hooks[i] || (inst.hooks[i] = { deps: undefined, cleanup: null, ran: false });
      const changed = !slot.ran || !deps || !slot.deps || deps.length !== slot.deps.length || deps.some((d, k) => !Object.is(d, slot.deps[k]));
      if (!changed) return;
      slot.ran = true;
      slot.deps = deps;
      effects.push(() => {
        if (typeof slot.cleanup === 'function') slot.cleanup();
        const cleanup = fn();
        slot.cleanup = typeof cleanup === 'function' ? cleanup : null;
      });
    },
    useRef(initial) {
      const inst = current;
      const i = cursor++;
      if (!(i in inst.hooks)) inst.hooks[i] = { current: initial };
      return inst.hooks[i];
    },
  };

  function renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((c, idx) => renderNode(c, `${path}[${idx}]`));
    if (typeof node.type === 'function') {
      const id = `${path}<${node.type.name || 'fn'}>`;
      let inst = instances.get(id);
      if (!inst || inst.type !== node.type) {
        inst = { type: node.type, hooks: [] };
        instances.set(id, inst);
      }
      const saved = [current, cursor];
      current = inst;
      cursor = 0;
      let out;
      try {
        out = node.type(node.props);
      } finally {
        [current, cursor] = saved;
      }
      return { type: node.type, props: node.props, children: [renderNode(out, id)] };
    }
    return {
      type: node.type,
      props: node.props,
      children: (node.children || []).map((c, idx) => renderNode(c, `${path}/${node.type}.${idx}`)),
    };
  }

  function flush() {
    for (let guard = 0; guard < 15; guard++) {
      dirty = false;
      effects = [];
      tree = renderNode(root, 'root');
      const run = effects.slice();
      effects = [];
      for (const fn of run) fn();
      if (!dirty) break;
    }
  }

  return {
    React,
    get tree() { return tree; },
    mount(element) {
      root = element;
      flush();
    },
    async settle() {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setImmediate(r));
        if (dirty) flush();
      }
    },
  };
}

function loadClientModule(React) {
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) {
          loaded = def.factory((id) => {
            if (id === 'react') return React;
            throw new Error(`unexpected require: ${id}`);
          });
        },
      },
      open() {},
    },
    URL,
    Date,
    Math,
    Promise,
    Set,
    Map,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' });
  assert.ok(loaded, 'client.js loaded via __ModuleLoader__');
  return loaded;
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  return (node.children || []).map(textContent).join('');
}

function collectNodes(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const c of node) collectNodes(c, pred, acc);
    return acc;
  }
  if (pred(node)) acc.push(node);
  for (const c of node.children || []) collectNodes(c, pred, acc);
  return acc;
}

function findButton(tree, label) {
  const btns = collectNodes(tree, (n) => n.type === 'button' && textContent(n).includes(label));
  assert.ok(btns.length > 0, `expected button "${label}" in:\n${textContent(tree)}`);
  return btns[0];
}

test('ICON_SVG 与 icon.svg 严格一致，且所有前端 callRpc 方法名和参数键与宿主 KaneoService 形参完全对齐', () => {
  const { React } = createRenderer();
  const mod = loadClientModule(React);
  assert.equal(mod.ICON_SVG, iconSvgSource);

  const remoteSource = readFileSync(join(__dirname, 'remote-service.js'), 'utf8');
  const classBody = remoteSource.slice(remoteSource.indexOf('class KaneoService'), remoteSource.indexOf('// 无额外选项的公开方法'));
  const hostMethods = Object.fromEntries(
    [...classBody.matchAll(/^ {4}async (\w+)\(([^)]*)\)/gmu)].map(([, name, params]) => [
      name,
      params.split(',').map((p) => p.trim()).filter((p) => p && p !== 'signal'),
    ]),
  );
  assert.equal(Object.keys(hostMethods).length, 11);

  const clientCalls = [...clientSource.matchAll(/callRpc\([^,]+, "(\w+)", \{([^}]*)\}/gu)].map(([, name, body]) => ({
    name,
    keys: [...body.matchAll(/(\w+):/gu)].map((m) => m[1]),
  }));
  assert.ok(clientCalls.length >= 11);
  for (const { name, keys } of clientCalls) {
    assert.ok(hostMethods[name], `KaneoService 缺少方法 ${name}`);
    assert.deepEqual(keys, hostMethods[name], `RPC ${name} 参数键不匹配`);
  }
  assert.deepEqual(
    [...new Set(clientCalls.map((c) => c.name))].sort(),
    [
      'cancelAction',
      'cancelAuthorization',
      'confirmAction',
      'connectWithApiKey',
      'disconnectAccount',
      'getState',
      'pollAuthorization',
      'saveSettings',
      'setActiveAccount',
      'startAuthorization',
      'testConnection',
    ],
  );
});

test('设置页测试连接、保存 GitHub 仓库映射与 API Key 直连交互正常', async () => {
  const renderer = createRenderer();
  const mod = loadClientModule(renderer.React);
  const rpcCalls = [];
  let state = {
    serverUrl: 'http://localhost:5178',
    githubApiUrl: 'https://api.github.com',
    hasGithubToken: false,
    githubTokenSource: 'none',
    repoMappings: [],
    activeAccountId: null,
    accounts: [],
    credentialStoreKind: 'dsh-credentials',
  };
  const connection = {
    rpc: {
      async call(_ep, method, req) {
        const name = method.replace(/^kaneo\//, '');
        rpcCalls.push({ name, args: req.args });
        if (name === 'getState') return { ok: true, value: state };
        if (name === 'testConnection') return { ok: true, value: { ok: true, serverUrl: req.args.serverUrl, changed: false } };
        if (name === 'connectWithApiKey') {
          const acc = { id: 'a1', userId: 'u1', name: '李四', email: 'li@test.com', authType: 'api-key', status: 'ok' };
          state = { ...state, activeAccountId: 'a1', accounts: [acc] };
          return { ok: true, value: { account: acc, state } };
        }
        if (name === 'saveSettings') {
          state = { ...state, repoMappings: req.args.patch.repoMappings || state.repoMappings };
          return { ok: true, value: { state, disconnected: false } };
        }
        return { ok: true, value: {} };
      },
    },
  };
  const services = { connection: () => connection };
  const store = mod.createAccountStore(() => connection);

  renderer.mount(renderer.React.createElement(mod.SettingsSection, { store, services }));
  await renderer.settle();
  assert.match(textContent(renderer.tree), /还没有连接 Kaneo 研发看板账户/);

  // 测试连接
  findButton(renderer.tree, '测试连接').props.onClick();
  await renderer.settle();
  assert.match(textContent(renderer.tree), /连接正常/);

  // 展开 API Key 连接并提交
  findButton(renderer.tree, '使用 API Key 连接').props.onClick();
  await renderer.settle();
  const keyInput = collectNodes(renderer.tree, (n) => n.type === 'input' && n.props['aria-label'] === 'Kaneo API Key')[0];
  keyInput.props.onChange({ target: { value: 'kaneo_secret_key' } });
  await renderer.settle();
  findButton(renderer.tree, '验证并连接').props.onClick();
  await renderer.settle();
  assert.match(textContent(renderer.tree), /已通过 API Key 连接：李四/);

  // 填写仓库映射并保存
  const repoInput = collectNodes(renderer.tree, (n) => n.type === 'textarea' && n.props['aria-label'] === '项目与 GitHub 仓库映射')[0];
  repoInput.props.onChange({ target: { value: 'MYF = shanzhi/lvyue @main' } });
  await renderer.settle();
  findButton(renderer.tree, '保存设置').props.onClick();
  await renderer.settle();
  assert.ok(rpcCalls.some((c) => c.name === 'saveSettings' && c.args.patch.repoMappings[0].repo === 'shanzhi/lvyue'));
});

test('PendingActionCard 点击「确认删除」调用 confirmAction 并更新状态', async () => {
  const renderer = createRenderer();
  const mod = loadClientModule(renderer.React);
  let calledId = '';
  const connection = {
    rpc: {
      async call(_ep, method, req) {
        assert.equal(method, 'kaneo/confirmAction');
        calledId = req.args.actionId;
        return { ok: true, value: { status: 'done', results: [{ id: 't-3', ok: true }] } };
      },
    },
  };
  const item = { actionId: 'kdel_1', title: '确认删除 1 条 Kaneo 任务', items: [{ id: 't-3', label: 'MYF-3 测试需求' }], skipped: [] };
  renderer.mount(renderer.React.createElement(mod.PendingActionCard, { item, services: { connection: () => connection } }));
  await renderer.settle();
  assert.match(textContent(renderer.tree), /待确认/);
  findButton(renderer.tree, '确认删除').props.onClick();
  await renderer.settle();
  assert.equal(calledId, 'kdel_1');
  assert.match(textContent(renderer.tree), /已从 Kaneo 看板永久删除/);
});

test('浏览器端事件投影与 Node 端 event-projection.js 完全一致，且隔离其他插件事件', () => {
  const { React } = createRenderer();
  const mod = loadClientModule(React);
  const def = mod.eventDefinition;
  const runClient = (events) => {
    let state = def.start({}, { event: events[1] });
    for (const ev of events.slice(2)) state = def.update({ state }, { event: ev });
    return def.buildLocationData({ state }, 'turn', null).value;
  };
  const evs = (payload) => [
    { type: 'turn/start', seq: 1, data: { turn: 5 } },
    { type: 'tool/call', seq: 2, data: { turn: 5, callId: 'c1', name: 'kaneo_tasks' } },
    { type: 'tool/result', seq: 3, surfaceOp: 'append', data: { turn: 5, callId: 'c1', content: [{ type: 'text', text: JSON.stringify(payload) }] } },
  ];

  // 其他插件的 auth-required 不触发
  assert.equal(runClient(evs({ kind: 'salesforge-auth-required', reason: 'no-account', message: 'x' })).authRequired, null);

  // 本插件的 auth-required 与 Node 投影一致
  const own = evs({ kind: 'kaneo-auth-required', reason: 'expired', message: '已过期', serverUrl: 'http://localhost:5178' });
  assert.deepEqual(JSON.parse(JSON.stringify(runClient(own))), projectEvents(own));
  assert.equal(def.kind, 'kaneo');
});

test('Cordis 客户端注册不触发未注入属性读取，且插件页外层入口对其他包直接返回 null', () => {
  const { React } = createRenderer();
  const mod = loadClientModule(React);
  const registeredSlots = [];
  const fakeSlots = {
    inject(_name, fn) { fn(); },
    register(meta, Component) { registeredSlots.push({ meta, Component }); },
  };
  const fakeConv = { events: { register() {} } };
  const strictCtx = new Proxy(
    {
      get(name) {
        if (name === 'slots') return fakeSlots;
        if (name === 'uiConversation') return fakeConv;
        return undefined;
      },
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      },
    },
  );
  mod.apply(strictCtx);
  const actionsSlot = registeredSlots.find((s) => s.meta.id === 'kaneo-actions');
  assert.ok(actionsSlot);
  assert.equal(actionsSlot.Component({ subject: { kind: 'bundle', pkg: { name: '@local/other' } } }), null);
  assert.ok(actionsSlot.Component({ subject: { kind: 'bundle', pkg: { name: PACKAGE_NAME } } }));
});

// Run: node test/client.browser.mjs --tools-dir <node_modules> [--width 1440] [--theme light|dark] [--browser <executable>] [--screenshot <png>]
// The browser uses synthetic API fixtures; no service is started and no real data is changed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index].replace(/^--/, ''), process.argv[index + 1]);
assert.ok(args.get('tools-dir'), 'Pass --tools-dir pointing to esbuild, playwright-core, react and react-dom');
const width = Number(args.get('width') || 1440), theme = args.get('theme') || 'light';
assert.ok(Number.isInteger(width) && width > 0, 'Width must be a positive integer');
assert.ok(['light', 'dark'].includes(theme), 'Theme must be light or dark');
const tools = resolve(args.get('tools-dir'));
const { build } = await import(pathToFileURL(join(tools, 'esbuild/lib/main.js')).href);
const { chromium } = await import(pathToFileURL(join(tools, 'playwright-core/index.mjs')).href);
const executablePath = [args.get('browser'), process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'), chromium.executablePath()].find((path) => path && existsSync(path));
assert.ok(executablePath, 'No installed Chromium browser');
const runtime = await build({ stdin: { contents: "import React from 'react';import {createRoot} from 'react-dom/client';window.React=React;window.createRoot=createRoot;", resolveDir: tools }, bundle: true, write: false, platform: 'browser', format: 'iife', alias: { react: join(tools, 'react'), 'react-dom': join(tools, 'react-dom') }, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' });
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width, height: 950 }, colorScheme: theme });
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => route.abort());
  const palette = theme === 'dark'
    ? { base: '#17181b', platform: '#1d1f23', layer: '#25272c', label: '#eeeef0', secondary: '#b2b5bd', border: '#40434b', input: '#202227', error: '#ff8d86' }
    : { base: '#fff', platform: '#fafafa', layer: '#fff', label: '#252525', secondary: '#666', border: '#ddd', input: '#fff', error: '#b42318' };
  await page.setContent(`<html lang="zh-CN"><meta charset="utf-8"><style>:root{color-scheme:${theme};--dsw-alias-bg-base:${palette.base};--dsw-alias-bg-module-platform:${palette.platform};--dsw-alias-bg-layer-1:${palette.layer};--dsw-alias-bg-layer-2:${palette.layer};--dsw-alias-label-primary:${palette.label};--dsw-alias-label-secondary:${palette.secondary};--dsw-alias-border-l2:${palette.border};--dsw-alias-border-l4:${palette.border};--dsw-specific-input-major:${palette.input};--dsw-alias-button-primary-fill:#2463eb;--dsw-alias-label-primary-foreground:#fff;--dsw-alias-state-error-primary:${palette.error}}body{margin:0}#root{height:100vh}</style><div id="root"></div></html>`);
  await page.addScriptTag({ content: runtime.outputFiles[0].text });
  await page.evaluate(() => {
    window.fixture = { revision: 3, questions: Array.from({ length: 13 }, (_, index) => ({ id: `q${index + 1}`, question: `问题 ${index + 1}`, answer: index === 0 ? '原答案' : '', origin: index === 1 ? 'ai' : 'user', sourceId: index === 1 ? 's2' : 's1', tableIds: index === 0 ? ['orders', 'users'] : [], queried: index === 0, selected: false })), task: null, calls: [] };
    window.fetch = async (url, request) => {
      const op = url.split('/api/question-set/')[1], body = request.body ? JSON.parse(request.body) : undefined, fixture = window.fixture;
      fixture.calls.push({ op, body, method: request.method }); let value;
      if (op === 'questions') value = { revision: fixture.revision, questions: fixture.questions };
      else if (op === 'sources') value = { items: [{ id: 's1', name: '业务库', queryable: true }, { id: 's2', name: '客户库', queryable: true }] };
      else if (op.startsWith('schema?')) value = { tables: [{ tableId: 'orders', name: '订单表', schema: 'public' }, { tableId: 'users', name: '用户表', schema: 'public' }] };
      else if (op.startsWith('ai-tasks?')) value = { task: fixture.task };
      else if (op === 'ai-tasks') { fixture.task = { taskId: 'task-browser', sessionId: 'session-1', sessions: ['session-1', 'session-2', 'session-3'], kind: body.kind, status: 'running', progress: { phase: 'reading', completed: 0, total: 1, success: 0, failed: 0 } }; value = { task: fixture.task }; }
      else if (op === 'results-apply') { value = { revision: fixture.revision, questions: fixture.questions.map((item) => item.id === 'q1' ? { ...item, answer: 'AI 查询答案' } : item), proofId: 'browser-proof' }; fixture.task = null; }
      else if (op === 'save') { fixture.questions = body.questions; value = { revision: ++fixture.revision, questions: fixture.questions }; }
      else throw new Error(`Unexpected API ${op}`);
      return { ok: true, json: async () => structuredClone(value) };
    };
    window.__ModuleLoader__ = { load(definition) { window.definition = definition; } };
  });
  await page.addScriptTag({ content: readFileSync(new URL('../client.js', import.meta.url), 'utf8') });
  await page.evaluate(() => {
    const plugin = window.definition.factory((name) => { if (name !== 'react') throw new Error(name); return window.React; });
    window.openedSessions = [];
    plugin.apply({ slots: { inject(name, callback) { callback(); }, register(meta, component) { if (meta.name === 'main') window.createRoot(document.getElementById('root')).render(window.React.createElement(component)); } }, get: () => ({ openSession(id) { window.openedSessions.push(id); } }) });
  });
  await page.getByRole('button', { name: '新增问答', exact: true }).waitFor();
  assert.equal(await page.locator('[data-testid="questions-table"] tbody tr').count(), 10);
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await page.getByLabel('选择问题 问题 1', { exact: true }).check();
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await page.waitForFunction(() => document.querySelector('button[aria-label="查看涉及的 2 张表"]')?.textContent.includes('订单表'));
  await page.getByRole('button', { name: '查看涉及的 2 张表' }).click(); await page.getByRole('region', { name: '涉及表详情' }).getByText('订单表', { exact: true }).waitFor();
  await page.getByRole('button', { name: '编辑 问题 1', exact: true }).click(); await page.getByLabel('问题', { exact: true }).fill('修改后的问题');
  await page.getByLabel('编辑数据源').selectOption('s2'); await page.getByLabel('搜索涉及表').fill('用户'); await page.getByLabel('选择表 用户表').check();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'AI 泛化', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => window.fixture.calls.some((call) => call.op === 'save'));
  assert.equal(await page.evaluate(() => window.fixture.calls.find((call) => call.op === 'save').body.questions.every((item) => item.selected === false)), true);
  await page.getByRole('button', { name: 'AI 泛化', exact: true }).click();
  await page.getByRole('button', { name: '查看对话', exact: true }).click();
  await page.getByRole('button', { name: '查看对话 2', exact: true }).click();
  await page.getByRole('button', { name: '查看对话 3', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.openedSessions), ['session-1', 'session-2', 'session-3']);
  assert.equal(await page.getByRole('button', { name: '查看对话 4', exact: true }).count(), 0);
  await page.evaluate(() => { window.fixture.task = { ...window.fixture.task, status: 'succeeded', progress: { phase: 'done', completed: 1, total: 1, success: 1, failed: 0 }, result: { updates: [{ ...window.fixture.questions[0], answer: 'AI 查询答案' }], candidates: [] } }; });
  await page.getByRole('button', { name: '查看结果', exact: true }).click({ timeout: 10000 });
  await page.getByRole('button', { name: '应用所选结果', exact: true }).click(); await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => window.fixture.calls.filter((call) => call.op === 'save').length === 2);
  assert.equal(await page.evaluate(() => window.fixture.calls.filter((call) => call.op === 'save').at(-1).body.proofId), 'browser-proof');
  assert.equal(await page.evaluate(() => window.fixture.questions[0].answer), 'AI 查询答案');
  const layout = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="question-set-page"]');
    const table = document.querySelector('[data-testid="questions-table"]').parentElement;
    table.scrollLeft = 100;
    return { width: root.getBoundingClientRect().width, pageWidth: document.documentElement.scrollWidth, rootWidth: root.clientWidth, rootScrollWidth: root.scrollWidth, tableWidth: table.clientWidth, tableScrollWidth: table.scrollWidth, scrollLeft: table.scrollLeft, colorScheme: getComputedStyle(root).colorScheme };
  });
  assert.equal(layout.width, width);
  assert.equal(layout.pageWidth, width, 'Table must not widen the document');
  assert.equal(layout.rootScrollWidth, layout.rootWidth, 'Table must not widen the page container');
  assert.equal(layout.colorScheme, theme);
  if (layout.tableScrollWidth > layout.tableWidth) assert.ok(layout.scrollLeft > 0, 'Overflow must scroll inside the table container');
  if (width === 800) assert.ok(layout.tableScrollWidth > layout.tableWidth, 'Narrow layout should contain the wide table in a scroll area');
  if (args.get('screenshot')) await page.screenshot({ path: resolve(args.get('screenshot')), fullPage: true });
  assert.deepEqual(errors, []); console.log(`Browser smoke passed (${width}px ${theme}): React mount, full width, contained table scroll, paging, draft edit, schema search, selected=false save, AI apply and proof save.`);
} finally { await browser.close(); }

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiClient } from './api-client.js';
import { assertLossless } from './assert-lossless.js';
import { createGithubClient } from './github-client.js';
import { setupKaneo } from './index.js';

const workDir = mkdtempSync(join(tmpdir(), 'kaneo-tools-'));
test.after(() => rmSync(workDir, { recursive: true, force: true }));

function createMockBackend() {
  const state = {
    requests: [],
    deletedTaskIds: [],
    nextTaskNum: 3,
    force401Paths: new Set(),
    activitiesByTask: {},
    workspaces: [{ id: 'ws-1', name: '善治研发', slug: 'shanzhi' }],
    members: [
      { id: 'u-1', name: '张三', email: 'zhangsan@corp.local', role: 'member' },
      { id: 'u-2', name: '李四', email: 'lisi@corp.local', role: 'admin' },
    ],
    projects: [{ id: 'p-1', name: '履约无忧', slug: 'MYF', description: '合同履约系统', workspaceId: 'ws-1' }],
    columns: [
      { id: 'c-1', slug: 'to-do', name: '待办', position: 0, isFinal: false },
      { id: 'c-2', slug: 'in-progress', name: '进行中', position: 1, isFinal: false },
      { id: 'c-3', slug: 'in-review', name: '审核中', position: 2, isFinal: false },
      { id: 'c-4', slug: 'done', name: '已完成', position: 3, isFinal: true },
    ],
    labels: [
      { id: 'lbl-ws-req', name: '需求', color: '#3B82F6', workspaceId: 'ws-1', taskId: null },
      { id: 'lbl-ws-bug', name: 'Bug', color: '#EF4444', workspaceId: 'ws-1', taskId: null },
      { id: 'lbl-t1', name: '需求', color: '#3B82F6', workspaceId: 'ws-1', taskId: 't-1' },
      { id: 'lbl-t2', name: 'Bug', color: '#EF4444', workspaceId: 'ws-1', taskId: 't-2' },
    ],
    tasks: [
      {
        id: 't-1',
        number: 1,
        projectId: 'p-1',
        title: '报表自定义导出列',
        description: '支持勾选导出列和拖拽排序',
        status: 'in-review',
        priority: 'high',
        position: 1000,
        userId: 'u-1',
        assigneeName: '张三',
        createdAt: '2026-12-01T08:00:00.000Z',
        updatedAt: '2026-12-06T10:00:00.000Z',
        dueDate: '2026-12-10T00:00:00.000Z',
      },
      {
        id: 't-2',
        number: 2,
        projectId: 'p-1',
        title: '修复列表翻页重复',
        description: '第2页数据与第1页重叠',
        status: 'done',
        priority: 'urgent',
        position: 2000,
        userId: 'u-2',
        assigneeName: '李四',
        createdAt: '2026-12-02T08:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
        dueDate: '2026-12-06T00:00:00.000Z',
      },
      {
        id: 't-sub-1',
        number: 10,
        projectId: 'p-1',
        title: '后端新增导出列配置接口',
        description: '',
        status: 'done',
        priority: 'high',
        position: 3000,
        userId: 'u-1',
        assigneeName: '张三',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-04T09:00:00.000Z',
      },
    ],
    relations: [
      { id: 'rel-1', sourceTaskId: 't-1', targetTaskId: 't-sub-1', relationType: 'subtask' },
    ],
    comments: [
      { id: 'cm-1', taskId: 't-1', content: '后端接口已联调', user: { name: '张三' }, createdAt: '2026-12-05T10:00:00.000Z' },
    ],
  };

  function json(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  }

  async function kaneoFetch(url, init = {}) {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const method = init.method || 'GET';
    state.requests.push({ method, path });
    assert.ok(!/^\/api\/admin(?:\/|$)/u.test(path), `插件绝不能访问管理端路径：${path}`);
    if (state.force401Paths.has(`${method} ${path}`) || state.force401Paths.has('*')) {
      return json({ message: 'Unauthorized' }, 401);
    }

    if (path === '/api/health') return json({ ok: true });
    if (path.startsWith('/s3/upload/') && method === 'PUT') {
      assert.equal(init.headers?.Authorization, undefined, '预签名对象存储 PUT 不能泄露 Kaneo Bearer 令牌');
      state.uploadedBlobs = state.uploadedBlobs || new Map();
      state.uploadedBlobs.set(path, Buffer.from(init.body));
      return new Response('', { status: 200 });
    }
    if (path.startsWith('/api/task/image-upload/') && path.endsWith('/finalize') && method === 'POST') {
      const body = JSON.parse(init.body);
      const id = `asset-${(state.assets?.length || 0) + 1}`;
      state.assets = state.assets || [];
      state.assets.push({ id, ...body });
      return json({ id, url: `http://kaneo.test/api/asset/${id}` });
    }
    if (path.startsWith('/api/task/image-upload/') && method === 'PUT') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const key = `workspace/ws-1/project/p-1/task/${tid}/${body.surface}s/${body.filename}`;
      return json({
        key,
        uploadUrl: `http://kaneo.test/s3/upload/${encodeURIComponent(key)}`,
        headers: { 'Content-Type': body.contentType },
      });
    }
    if (path.startsWith('/api/task/description/') && method === 'PUT') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const t = state.tasks.find((x) => x.id === tid);
      if (!t) return json({ message: 'not found' }, 404);
      t.description = body.description;
      return json(t);
    }
    if (path === '/progress-sync/api/projects/MYF/activity' && method === 'GET') {
      if (!state.enableProgressSync) return json({ message: 'not found' }, 404);
      return json({
        ok: true,
        found: true,
        hasRepos: true,
        project: { id: 'p-1', slug: 'MYF', name: '履约无忧' },
        repos: [
          {
            ok: true,
            provider: 'gitlab',
            repo: 'org/demo-service',
            baseBranch: 'dev',
            inspectedBranch: 'dev',
            totalBranches: 86,
            activeBranches: [{ name: 'feat/MYF-1-export', sha: 'abc12345' }],
            openPrs: [{ number: 12, title: 'feat(MYF-1): export', draft: false, headRef: 'feat/MYF-1-export', baseRef: 'dev' }],
            mergedPrs: [],
            recentCommits: [
              { sha: 'abc123456789', shortSha: 'abc12345', message: 'feat(MYF-1): 完成后端导出接口', author: '张三', date: '2026-12-08T02:00:00Z' },
            ],
          },
        ],
        cursors: [],
        snapshots: [],
      });
    }
    if (path === '/progress-sync/api/projects/MYF/diff' && method === 'GET') {
      if (!state.enableProgressSync) return json({ message: 'not found' }, 404);
      return json({
        ok: true,
        found: true,
        project: { id: 'p-1', slug: 'MYF', name: '履约无忧' },
        diffs: [
          {
            ok: true,
            provider: 'gitlab',
            repo: 'org/demo-service',
            baseRef: 'dev',
            headRef: parsed.searchParams.get('branch') || 'dev',
            allChangedFiles: ['backend/ExportController.java'],
            files: [{ filename: 'backend/ExportController.java', additions: 40, deletions: 2, patch: '+export()' }],
          },
        ],
      });
    }
    if (path === '/progress-sync/api/sync/run' && method === 'POST') {
      if (!state.enableProgressSync) return json({ message: 'not found' }, 404);
      return json({ ok: true, result: { runId: 9, updatedTickets: 1, checkedTickets: 1, skippedTickets: 0 } });
    }
    if (path === '/api/user/me') return json({ id: 'u-2', name: '李四', email: 'lisi@corp.local', role: 'admin' });
    if (path === '/api/auth/organization/list') return json(state.workspaces);
    if (path === '/api/workspace/ws-1/members') return json(state.members);
    if (path === '/api/project' && method === 'GET') return json(state.projects);
    if (path === '/api/project' && method === 'POST') {
      const body = JSON.parse(init.body);
      if (state.projects.some((p) => p.workspaceId === body.workspaceId && p.slug.toUpperCase() === String(body.slug || '').toUpperCase())) {
        return json({ message: 'Duplicate key' }, 409);
      }
      const created = {
        id: `p-${state.projects.length + 1}`,
        workspaceId: body.workspaceId,
        name: body.name,
        slug: body.slug,
        icon: body.icon || 'Layout',
        description: null,
        isPublic: false,
        includeSubtasks: true,
      };
      state.projects.push(created);
      return json(created);
    }
    if (path.startsWith('/api/project/') && method === 'GET') {
      const pid = path.split('/').pop();
      const found = state.projects.find((p) => p.id === pid);
      return found ? json(found) : json({ message: 'not found' }, 404);
    }
    if (path.startsWith('/api/project/') && method === 'PUT') {
      const pid = path.split('/').pop();
      const found = state.projects.find((p) => p.id === pid);
      if (!found) return json({ message: 'not found' }, 404);
      const body = JSON.parse(init.body);
      Object.assign(found, body);
      return json(found);
    }
    if (path.startsWith('/api/column/') && method === 'GET') return json(state.columns);
    if (path === '/api/label/workspace/ws-1' && method === 'GET') return json(state.labels);
    if (path.startsWith('/api/label/task/') && method === 'GET') {
      const tid = path.split('/').pop();
      return json(state.labels.filter((l) => l.taskId === tid));
    }
    if (path === '/api/label' && method === 'POST') {
      const body = JSON.parse(init.body);
      const created = { id: `lbl-${state.labels.length + 1}`, ...body };
      state.labels.push(created);
      return json(created);
    }
    if (path.startsWith('/api/label/') && method === 'DELETE') {
      const lid = path.split('/').pop();
      state.labels = state.labels.filter((l) => l.id !== lid);
      return json({ ok: true });
    }
    if (path.startsWith('/api/task/tasks/') && method === 'GET') {
      const pid = path.split('/').pop();
      const proj = state.projects.find((p) => p.id === pid);
      const cols = state.columns.map((c) => ({
        ...c,
        tasks: state.tasks
          .filter((t) => t.projectId === pid && t.status === c.slug)
          .map((t) => {
            const isSubtask = state.relations.some((r) => r.relationType === 'subtask' && r.targetTaskId === t.id);
            const subRels = state.relations.filter((r) => r.relationType === 'subtask' && r.sourceTaskId === t.id);
            const doneSubs = subRels.filter((r) => {
              const child = state.tasks.find((x) => x.id === r.targetTaskId);
              return child && state.columns.find((col) => col.slug === child.status)?.isFinal;
            }).length;
            return {
              ...t,
              isSubtask,
              labels: state.labels.filter((l) => l.taskId === t.id),
              subtaskCounts: { total: subRels.length, completed: doneSubs },
            };
          }),
      }));
      return json({
        data: { ...proj, columns: cols, plannedTasks: [], archivedTasks: [] },
        pagination: { total: state.tasks.length, page: 1, pageSize: 100, totalPages: 1 },
      });
    }
    if (path.startsWith('/api/task/by-ticket-id/') && method === 'GET') {
      const ticket = decodeURIComponent(path.split('/').pop());
      const num = Number(ticket.split('-').pop());
      const found = state.tasks.find((t) => t.number === num);
      return found ? json(found) : json({ message: 'not found' }, 404);
    }
    if (path.startsWith('/api/task/move/') && method === 'PUT') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const task = state.tasks.find((t) => t.id === tid);
      if (!task) return json({ message: 'not found' }, 404);
      task.projectId = body.destinationProjectId;
      if (body.destinationStatus) task.status = body.destinationStatus;
      task.number = state.nextTaskNum++;
      task.position = 9000;
      return json(task);
    }
    if (path.startsWith('/api/task/status/') && method === 'PUT') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const task = state.tasks.find((t) => t.id === tid);
      if (!task) return json({ message: 'not found' }, 404);
      task.status = body.status;
      return json(task);
    }
    if (path.startsWith('/api/task/') && method === 'GET') {
      const tid = path.split('/').pop();
      const found = state.tasks.find((t) => t.id === tid);
      return found ? json(found) : json({ message: 'not found' }, 404);
    }
    if (path.startsWith('/api/task/') && method === 'POST') {
      const pid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const num = state.nextTaskNum++;
      const assignee = state.members.find((m) => m.id === body.userId);
      const created = {
        id: `t-${num}`,
        number: num,
        projectId: pid,
        position: num * 1000,
        createdAt: '2026-12-07T08:00:00.000Z',
        updatedAt: '2026-12-07T08:00:00.000Z',
        assigneeName: assignee?.name || '',
        ...body,
      };
      state.tasks.push(created);
      return json(created);
    }
    if (path.startsWith('/api/task/') && method === 'PUT') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const idx = state.tasks.findIndex((t) => t.id === tid);
      if (idx === -1) return json({ message: 'not found' }, 404);
      const assignee = state.members.find((m) => m.id === body.userId);
      state.tasks[idx] = { ...state.tasks[idx], ...body, assigneeName: assignee?.name || '' };
      return json(state.tasks[idx]);
    }
    if (path.startsWith('/api/task/') && method === 'DELETE') {
      const tid = path.split('/').pop();
      state.deletedTaskIds.push(tid);
      state.tasks = state.tasks.filter((t) => t.id !== tid);
      return json({ ok: true });
    }
    if (path.startsWith('/api/task-relation/') && method === 'GET') {
      const tid = path.split('/').pop();
      const rels = state.relations
        .filter((r) => r.sourceTaskId === tid || r.targetTaskId === tid)
        .map((r) => {
          const src = state.tasks.find((t) => t.id === r.sourceTaskId);
          const dst = state.tasks.find((t) => t.id === r.targetTaskId);
          const isDone = (t) => Boolean(t && state.columns.find((c) => c.slug === t.status)?.isFinal);
          return {
            ...r,
            sourceTask: src ? { ...src, isCompleted: isDone(src) } : null,
            targetTask: dst ? { ...dst, isCompleted: isDone(dst) } : null,
          };
        });
      return json(rels);
    }
    if (path === '/api/task-relation' && method === 'POST') {
      const body = JSON.parse(init.body);
      const rel = { id: `rel-${state.relations.length + 1}`, ...body };
      state.relations.push(rel);
      return json(rel);
    }
    if (path.startsWith('/api/comment/') && method === 'GET') {
      const tid = path.split('/').pop();
      return json(state.comments.filter((c) => c.taskId === tid));
    }
    if (path.startsWith('/api/comment/') && method === 'POST') {
      const tid = path.split('/').pop();
      const body = JSON.parse(init.body);
      const cm = { id: `cm-${state.comments.length + 1}`, taskId: tid, content: body.content, user: { name: '李四' }, createdAt: '2026-12-07T09:00:00.000Z' };
      state.comments.push(cm);
      return json(cm);
    }
    if (path.startsWith('/api/activity/') && method === 'GET') {
      const tid = path.split('/').pop();
      if (state.activitiesByTask[tid]) return json(state.activitiesByTask[tid]);
      return json([{ type: 'status_changed', content: '移动到 审核中', createdAt: '2026-12-06T10:00:00.000Z' }]);
    }
    if (path === '/api/search') {
      const q = parsed.searchParams.get('q') || '';
      const matched = state.tasks.filter((t) => t.title.includes(q));
      return json({ results: matched.map((t) => ({ ...t, projectSlug: 'MYF', projectName: '履约无忧' })) });
    }
    return json({ message: `unhandled ${method} ${path}` }, 404);
  }

  async function githubFetch(url) {
    if (url.includes('/branches')) {
      return json([{ name: 'main', commit: { sha: '0000' } }, { name: 'feat/MYF-1', commit: { sha: '1111' } }]);
    }
    if (url.includes('/compare/main...feat/MYF-1')) {
      return json({
        status: 'ahead',
        ahead_by: 2,
        behind_by: 0,
        commits: [{ sha: 'abc12345', commit: { message: 'feat: custom export columns', author: { name: '张三', date: '2026-12-06T10:00:00Z' } } }],
        files: [
          { filename: 'package-lock.json', status: 'modified', additions: 200, deletions: 100, patch: 'noise' },
          { filename: 'frontend/ExportModal.tsx', status: 'modified', additions: 80, deletions: 10, patch: '+checkboxes' },
        ],
      });
    }
    return json({ message: 'not found' }, 404);
  }

  return { state, apiClient: createApiClient({ fetchImpl: kaneoFetch }), githubClient: createGithubClient({ fetchImpl: githubFetch }) };
}

function makeHarness(mock) {
  const toolMap = new Map();
  const pluginRecords = [];
  const configPath = join(workDir, `cfg-${Math.random().toString(16).slice(2)}.json`);
  const ctx = {
    tools: { register(def) { toolMap.set(def.name, def); } },
    get(name) { return name === 'tools' ? this.tools : undefined; },
    effect() {},
  };
  const instance = setupKaneo(ctx, {
    configPath,
    apiClient: mock.apiClient,
    githubClient: mock.githubClient,
    now: () => Date.parse('2026-12-07T08:00:00Z'),
    resolveSessionTurn: () => ({ session: 'sess-1', turn: 3 }),
    appendPluginRecord: (session, type, data) => pluginRecords.push({ session, type, data }),
    env: {},
  });
  const call = async (name, args = {}) => {
    const tool = toolMap.get(name);
    assert.ok(tool, `tool ${name} registered`);
    const out = await tool.execute(args, { callId: `call-${name}` });
    assertLossless(out, name);
    return out;
  };
  return { instance, call, toolMap, pluginRecords };
}

test('未连接账户时所有业务工具返回 kaneo-auth-required，kaneo_config 只读返回状态', async () => {
  const mock = createMockBackend();
  const { call, toolMap } = makeHarness(mock);
  assert.equal(toolMap.size, 11);
  const cfg = await call('kaneo_config');
  assert.equal(cfg.connected, false);
  const list = await call('kaneo_tasks');
  assert.equal(list.kind, 'kaneo-auth-required');
  assert.equal(list.reason, 'no-account');
  const createProj = await call('kaneo_create_project', { name: '测试', slug: 'TST' });
  assert.equal(createProj.kind, 'kaneo-auth-required');
  assert.equal(createProj.reason, 'no-account');
});

test('全套 8 个工具端到端：查询、录需求拆子任务、修改、删除物理隔离确认、进度与 GitHub Diff、周期统计', async () => {
  const mock = createMockBackend();
  const { instance, call, pluginRecords } = makeHarness(mock);
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');
  await instance.accounts.saveSettings({
    githubToken: 'ghp_test_tok',
    repoMappings: [{ projectKey: 'MYF', repo: 'shanzhi/lvyue', baseBranch: 'main' }],
  });

  // 1. profile & workspace
  const prof = await call('kaneo_config', { action: 'profile' });
  assert.equal(prof.user.name, '李四');
  assert.equal(prof.workspaceCount, 1);

  const wsProjects = await call('kaneo_workspace', { mode: 'projects' });
  assert.equal(wsProjects.projectCount, 1);
  assert.equal(wsProjects.projects[0].githubRepo, 'shanzhi/lvyue');

  const wsCols = await call('kaneo_workspace', { mode: 'columns', project: '履约无忧' });
  assert.equal(wsCols.columnCount, 4);

  // 2. 录需求（带中文状态列 + 自动打「需求」标签 + 一次性拆验收子任务）
  const created = await call('kaneo_create_task', {
    project: 'MYF',
    title: '支持导出 PDF 归档',
    description: '用户在合同详情页点击导出 PDF 归档。',
    itemType: 'requirement',
    status: '待办',
    assigneeName: '张三',
    subtasks: ['后端生成 PDF 接口', '前端导出按钮联调'],
  });
  assert.equal(created.created, true);
  assert.equal(created.task.ticketId, 'MYF-3');
  assert.equal(created.task.statusSlug, 'to-do');
  assert.deepEqual(created.task.labels, ['需求']);
  assert.equal(created.subtasks.length, 2);

  // 3. 修改需求（先读后写不丢原字段，中文列名解析，勾选子任务完成，加评论）
  const updated = await call('kaneo_update_task', {
    ticketId: 'MYF-3',
    status: '进行中',
    priority: 'urgent',
    completeSubtaskIds: [created.subtasks[0].ticketId],
    addComment: '已进入联调阶段',
  });
  assert.equal(updated.updated, true);
  assert.ok(updated.changes.some((c) => c.field === '状态' && c.after === 'in-progress'));
  assert.equal(updated.completedSubtasks.length, 1);
  assert.equal(updated.comment.content, '已进入联调阶段');
  // 确认未传的描述没有被 PUT 覆盖掉
  const detail = await call('kaneo_tasks', { mode: 'detail', ticketId: 'MYF-3' });
  assert.equal(detail.task.description, '用户在合同详情页点击导出 PDF 归档。');
  assert.equal(detail.subtaskSummary.total, 2);
  assert.equal(detail.subtaskSummary.completed, 1);

  // 4. 团队进展与催 PM 预警（子任务不干扰顶层待办队列：张三有审核中任务且无顶层待办，李四当前空闲且无待办 -> 均触发 pmAlerts）
  const teamProg = await call('kaneo_check_progress', { mode: 'team' });
  assert.equal(teamProg.pmAlertCount, 2);
  assert.ok(teamProg.pmAlerts.some((a) => a.assigneeName === '张三'));
  assert.ok(teamProg.pmAlerts.some((a) => a.assigneeName === '李四'));

  // 5. 单需求 GitHub Compare Diff 核验（自动按单号 MYF-1 匹配分支 feat/MYF-1 并过滤 lockfile）
  const taskProg = await call('kaneo_check_progress', { mode: 'task', ticketId: 'MYF-1' });
  assert.equal(taskProg.checklist.length, 1);
  assert.equal(taskProg.githubDiff.headBranch, 'feat/MYF-1');
  assert.equal(taskProg.githubDiff.filteredNoiseCount, 1);
  assert.equal(taskProg.githubDiff.files[0].filename, 'frontend/ExportModal.tsx');

  // 6. 周期统计（适配 ECharts columns + rows，且不重复统计已完成子任务）
  const stats = await call('kaneo_stats', { from: '2026-12-01', to: '2026-12-07', groupBy: 'assignee' });
  assert.deepEqual(stats.columns, ['负责人', '完成需求数', '修复Bug数', '其他完成数', '完成总数', '进行中', '待开始', '逾期数']);
  const lisiRow = stats.rows.find((r) => r['负责人'] === '李四');
  assert.equal(lisiRow['修复Bug数'], 1);
  const zhangRow = stats.rows.find((r) => r['负责人'] === '张三');
  assert.equal(zhangRow['完成总数'], 0, '已完成子任务不能重复计入父需求完成总数');

  // 7. 删除物理隔离：调工具绝不直接删除，只有宿主 RPC confirmAction 才删除
  const staged = await call('kaneo_delete_task', { ticketIds: ['MYF-3'] });
  assert.equal(staged.kind, 'kaneo-action-pending');
  assert.equal(mock.state.deletedTaskIds.length, 0, '模型工具绝不能直接删除任务');

  // 确认删除 via Host RPC
  const confirmed = await instance.remoteHandlers.confirmAction(staged.actionId);
  assert.equal(confirmed.status, 'done');
  assert.deepEqual(mock.state.deletedTaskIds, [created.task.id]);
  assert.equal(pluginRecords.length, 1);
  assert.equal(pluginRecords[0].type, 'plugin:kaneo/action-done');

  // 取消删除分支
  const staged2 = await call('kaneo_delete_task', { ticketIds: ['MYF-2'] });
  const cancelled = await instance.remoteHandlers.cancelAction(staged2.actionId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(mock.state.deletedTaskIds.includes('t-2'), false);
});

test('回归：sessions.get(sessionId) 持久化删除记录、401 不被吞掉、跨项目移动后不覆盖状态、无 updatedAt 时通过 activity 精确统计', async () => {
  const mock = createMockBackend();
  mock.state.projects.push({ id: 'p-2', name: '第二项目', slug: 'SEC', description: '', workspaceId: 'ws-1' });
  // 模拟真实 Kaneo 行为：get-tasks 不返回 updatedAt；一条 60 天前创建、今天完成的 Bug，以及一条 60 天前创建、目前仍进行中且逾期的需求
  mock.state.tasks = [
    {
      id: 't-old-done',
      number: 1,
      projectId: 'p-1',
      title: '老需求今天修复的 Bug',
      description: '',
      status: 'done',
      priority: 'high',
      position: 1000,
      userId: 'u-2',
      assigneeName: '李四',
      createdAt: '2026-10-01T08:00:00.000Z',
    },
    {
      id: 't-old-open',
      number: 2,
      projectId: 'p-1',
      title: '跨月仍在开发且逾期的需求',
      description: '',
      status: 'in-progress',
      priority: 'medium',
      position: 2000,
      userId: 'u-1',
      assigneeName: '张三',
      createdAt: '2026-10-01T08:00:00.000Z',
      dueDate: '2026-11-20T12:00:00.000Z',
    },
  ];
  mock.state.labels.push({ id: 'lbl-old-done', name: 'Bug', color: '#EF4444', workspaceId: 'ws-1', taskId: 't-old-done' });
  mock.state.activitiesByTask['t-old-done'] = [
    { type: 'status_changed', content: 'done', createdAt: '2026-12-06T09:00:00.000Z' },
  ];

  // 不传 resolveSessionTurn，直接验证真实 DSH 的 ctx.get('sessions').get(sessionId) + snapshotEvents() 路径
  const toolMap = new Map();
  const pluginRecords = [];
  const fakeSession = {
    id: 'real-sess-1',
    snapshotEvents: () => [{ type: 'tool/call', data: { callId: 'call-del-1', turn: 7 } }],
  };
  const ctx = {
    tools: { register(def) { toolMap.set(def.name, def); } },
    sessions: { get(id) { return id === 'real-sess-1' ? fakeSession : undefined; } },
    get(name) { return name === 'tools' ? this.tools : name === 'sessions' ? this.sessions : undefined; },
    effect() {},
  };
  const instance = setupKaneo(ctx, {
    configPath: join(workDir, `cfg-reg-${Math.random().toString(16).slice(2)}.json`),
    apiClient: mock.apiClient,
    githubClient: mock.githubClient,
    now: () => Date.parse('2026-12-07T08:00:00Z'),
    appendPluginRecord: (session, type, data) => pluginRecords.push({ session, type, data }),
    env: {},
  });
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');

  // 1. kaneo_stats：老任务今天完成应计入近 30 天修复Bug数，老未完成任务仍应计入进行中与逾期数
  const stats = await toolMap.get('kaneo_stats').execute({ from: '2026-11-08', to: '2026-12-07', groupBy: 'assignee' }, { callId: 'c-stats' });
  assertLossless(stats, 'kaneo_stats-regression');
  assert.equal(stats.completionTimeSource, 'activity_or_updated');
  const lisi = stats.rows.find((r) => r['负责人'] === '李四');
  assert.equal(lisi['修复Bug数'], 1, '无 updatedAt 时应从 activity status_changed 取真实完成时间');
  const zhang = stats.rows.find((r) => r['负责人'] === '张三');
  assert.equal(zhang['进行中'], 1, '跨周期仍在开发的活跃任务不能被漏统计');
  assert.equal(zhang['逾期数'], 1, '跨周期已逾期的活跃任务不能被漏统计');

  // 2. kaneo_update_task：同时 moveToProject + moveToStatus + priority 时不拿旧 status 覆盖目标列
  const moved = await toolMap.get('kaneo_update_task').execute(
    { taskId: 't-old-open', moveToProject: 'SEC', moveToStatus: '审核中', priority: 'urgent' },
    { callId: 'c-move' },
  );
  assertLossless(moved, 'kaneo_update_task-move');
  assert.ok(moved.ticketId.startsWith('SEC-'), `跨项目后应返回新项目单号，实际：${moved.ticketId}`);
  const movedTask = mock.state.tasks.find((t) => t.id === 't-old-open');
  assert.equal(movedTask.projectId, 'p-2');
  assert.equal(movedTask.status, 'in-review', '后续 PUT 不应把 moveToStatus 覆盖回旧状态');
  assert.equal(movedTask.priority, 'urgent');

  // 3. sessions.get(sessionId) 应正确定位 session 与 turn 并落盘 pluginRecord
  const staged = await toolMap.get('kaneo_delete_task').execute(
    { taskIds: ['t-old-done'] },
    { sessionId: 'real-sess-1', callId: 'call-del-1' },
  );
  assert.equal(staged.kind, 'kaneo-action-pending');
  const confirmed = await instance.remoteHandlers.confirmAction(staged.actionId);
  assert.equal(confirmed.status, 'done');
  assert.equal(pluginRecords.length, 1);
  assert.equal(pluginRecords[0].session, fakeSession);
  assert.equal(pluginRecords[0].data.turn, 7);

  // 4. 401 不得在 kaneo_delete_task 或 confirmAction 循环内被吞掉
  const stagedFor401 = await toolMap.get('kaneo_delete_task').execute(
    { taskIds: ['t-old-open'] },
    { sessionId: 'real-sess-1', callId: 'call-del-2' },
  );
  mock.state.force401Paths.add('DELETE /api/task/t-old-open');
  await assert.rejects(
    () => instance.remoteHandlers.confirmAction(stagedFor401.actionId),
    (e) => e.code === 'AUTH_REQUIRED',
  );
  assert.equal((await instance.accounts.getState()).accounts[0].status, 'expired');

  mock.state.force401Paths.clear();
  await instance.accounts.connectWithApiKey('kaneo_live_test_key_2');
  mock.state.force401Paths.add('GET /api/task/t-old-open');
  const del401 = await toolMap.get('kaneo_delete_task').execute({ taskIds: ['t-old-open'] }, { callId: 'call-del-3' });
  assert.equal(del401.kind, 'kaneo-auth-required');
  assert.equal(del401.reason, 'expired');
});

test('kaneo_create_project 与 kaneo_update_project：一次创建含描述的项目、先读后写更新、重复 slug 报错且全输出无损 JSON', async () => {
  const mock = createMockBackend();
  const { instance, call } = makeHarness(mock);
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');

  // 1. 一次创建带仓库链接描述的项目（POST /api/project + PUT /api/project/:id）
  const created = await call('kaneo_create_project', {
    name: '销售管理-生产端',
    slug: 'salp',
    description: 'https://git.corp.local/shanzhi/sales-system/-/tree/prod',
  });
  assert.equal(created.created, true);
  assert.equal(created.project.name, '销售管理-生产端');
  assert.equal(created.project.slug, 'SALP');
  assert.equal(created.project.icon, 'Layout');
  assert.equal(created.project.description, 'https://git.corp.local/shanzhi/sales-system/-/tree/prod');
  assert.equal(created.project.includeSubtasks, false, '新建项目默认应将子任务收拢在父任务内');

  // 2. 非法中文 slug 应给出自愈报错
  await assert.rejects(
    () => call('kaneo_create_project', { name: '测试', slug: '销售' }),
    (e) => e.code === 'INVALID_ARGUMENT',
  );

  // 3. 同工作区重复 slug 返回 409 冲突错误
  await assert.rejects(
    () => call('kaneo_create_project', { name: '另一个', slug: 'SALP' }),
    (e) => e.code === 'CONFLICT',
  );

  // 4. kaneo_update_project 先读后写，仅改 description 不丢名称/slug/icon，并返回 changes 对照
  const updated = await call('kaneo_update_project', {
    project: 'SALP',
    description: '仓库：https://git.corp.local/shanzhi/sales-system\n分支：weixins',
    isPublic: true,
  });
  assert.equal(updated.updated, true);
  assert.equal(updated.project.name, '销售管理-生产端');
  assert.equal(updated.project.slug, 'SALP');
  assert.equal(updated.project.isPublic, true);
  assert.equal(updated.changes.length, 2);
  assert.deepEqual(
    updated.changes.map((c) => c.field),
    ['项目描述', '公开看板'],
  );
  assert.equal(mock.state.projects.find((p) => p.slug === 'SALP').isPublic, true);
});

test('kaneo_check_progress 通过服务端 /progress-sync 直接读取私有 GitLab 提交动态与分支 Diff（免本机配 Token）', async () => {
  const mock = createMockBackend();
  mock.state.enableProgressSync = true;
  const { instance, call } = makeHarness(mock);
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');

  // 1. mode="repo" 直接拉取 GitLab dev 分支提交表、活跃分支和 MR，支持 triggerSync
  const repoAct = await call('kaneo_check_progress', { mode: 'repo', project: 'MYF', triggerSync: true });
  assert.equal(repoAct.syncAvailable, true);
  assert.equal(repoAct.hasRepos, true);
  assert.equal(repoAct.repos[0].provider, 'gitlab');
  assert.equal(repoAct.repos[0].baseBranch, 'dev');
  assert.equal(repoAct.rows.length, 1);
  assert.equal(repoAct.rows[0]['提交人'], '张三');
  assert.equal(repoAct.syncResult.runId, 9);

  // 2. mode="team" 指定项目时自动附带 repoActivity
  const team = await call('kaneo_check_progress', { mode: 'team', project: 'MYF' });
  assert.equal(team.repoActivity.repos[0].repo, 'org/demo-service');

  // 3. mode="task" 未配本机 GitHub 映射时，自动走 /progress-sync 拉取 GitLab 匹配分支 Diff
  const taskProg = await call('kaneo_check_progress', { mode: 'task', ticketId: 'MYF-1' });
  assert.equal(taskProg.repoDiffs[0].provider, 'gitlab');
  assert.equal(taskProg.repoDiffs[0].headRef, 'feat/MYF-1-export');
  assert.equal(taskProg.repoDiffs[0].allChangedFiles[0], 'backend/ExportController.java');
});

test('kaneo_create_task(attachments) 与 kaneo_upload_attachment：真实上传本地图片与附件并嵌入 Markdown，且不泄露令牌', async () => {
  const mock = createMockBackend();
  const { instance, call } = makeHarness(mock);
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');

  const pngPath = join(workDir, 'ui-preview.png');
  const pdfPath = join(workDir, 'spec-beta0.8.pdf');
  writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  writeFileSync(pdfPath, Buffer.from('%PDF-1.4\nhello'));

  // 1. 建任务时直接上传图片并嵌入描述
  const created = await call('kaneo_create_task', {
    project: 'MYF',
    title: '组织插件页面原型',
    description: '参见下方原型图',
    itemType: 'requirement',
    attachments: [pngPath],
  });
  assert.equal(created.attachments.length, 1);
  assert.equal(created.attachments[0].kind, 'image');
  assert.ok(created.task.description.includes('![ui-preview.png](http://kaneo.test/api/asset/asset-1)'));

  // 2. 给已有任务上传 PDF 附件到评论
  const uploaded = await call('kaneo_upload_attachment', {
    ticketId: created.task.ticketId,
    filePaths: [pdfPath],
    surface: 'comment',
    caption: '补充需求包附件',
  });
  assert.equal(uploaded.uploadedCount, 1);
  assert.equal(uploaded.appended, true);
  assert.equal(uploaded.uploaded[0].kind, 'attachment');
  assert.ok(uploaded.uploaded[0].markdown.includes('[📎 spec-beta0.8.pdf](http://kaneo.test/api/asset/asset-2)'));
  assert.equal(mock.state.uploadedBlobs.size, 2);
});

test('提 Bug 强制校验 5 项必填字段（缺失返回 kaneo-missing-fields 供反问），齐备后支持多图直接存储且支持 25 条需求功能清单入库', async () => {
  const mock = createMockBackend();
  const { instance, call } = makeHarness(mock);
  await instance.accounts.connectWithApiKey('kaneo_live_test_key');

  const initialTaskCount = mock.state.tasks.length;
  const img1 = join(workDir, 'bug-shot-1.png');
  const img2 = join(workDir, 'bug-shot-2.jpg');
  const logPdf = join(workDir, 'bug-log.pdf');
  const prdPdf = join(workDir, 'feature-prd.pdf');
  writeFileSync(img1, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]));
  writeFileSync(img2, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]));
  writeFileSync(logPdf, Buffer.from('%PDF-1.4\nerror-log'));
  writeFileSync(prdPdf, Buffer.from('%PDF-1.4\nprd-spec'));

  // 1. 缺全部 5 项时阻断创建并返回候选列表
  const missingAll = await call('kaneo_create_task', {
    itemType: 'bug',
    title: '列表报错',
  });
  assert.equal(missingAll.kind, 'kaneo-missing-fields');
  assert.equal(missingAll.created, false);
  assert.deepEqual(missingAll.missingFields, ['project', 'description', 'attachments', 'priority', 'assignee']);
  assert.equal(missingAll.availableProjects[0].slug, 'MYF');
  assert.equal(missingAll.availableMembers.length, 2);
  assert.equal(missingAll.availablePriorities.length, 4);
  assert.equal(mock.state.tasks.length, initialTaskCount, '缺少必填项时绝不能创建任务');

  // 2. priority="no-priority" 视为缺少有效优先级
  const missingPrio = await call('kaneo_create_task', {
    itemType: 'bug',
    project: 'MYF',
    title: '导出空白',
    description: '点击导出后页面空白',
    priority: 'no-priority',
    assigneeName: '张三',
    attachments: [img1],
  });
  assert.equal(missingPrio.kind, 'kaneo-missing-fields');
  assert.deepEqual(missingPrio.missingFields, ['priority']);
  assert.equal(mock.state.tasks.length, initialTaskCount);

  // 3. 附件不含图片（仅有 PDF）同样阻断
  const noImage = await call('kaneo_create_task', {
    itemType: 'bug',
    project: 'MYF',
    title: '导出空白',
    description: '点击导出后页面空白',
    priority: 'high',
    assigneeName: '张三',
    attachments: [logPdf],
  });
  assert.equal(noImage.kind, 'kaneo-missing-fields');
  assert.deepEqual(noImage.missingFields, ['attachments']);
  assert.equal(mock.state.tasks.length, initialTaskCount);

  // 4. 图片路径不存在时在创建任务前报错，不产生无图空 Bug
  await assert.rejects(
    () =>
      call('kaneo_create_task', {
        itemType: 'bug',
        project: 'MYF',
        title: '导出空白',
        description: '点击导出后页面空白',
        priority: 'high',
        assigneeName: '张三',
        attachments: [join(workDir, 'not-exist.png')],
      }),
    (e) => e.code === 'INVALID_ARGUMENT',
  );
  assert.equal(mock.state.tasks.length, initialTaskCount);

  // 5. 5 项齐备 + 多图上传：成功入库并全部嵌入任务描述
  const bugCreated = await call('kaneo_create_task', {
    itemType: 'bug',
    project: 'MYF',
    title: '审批页点击保存报错 500',
    description: '在审批详情页修改金额后点击保存，页面弹出 500 异常，见下方两张截图。',
    priority: 'urgent',
    assigneeName: '张三',
    attachments: [img1, img2],
  });
  assert.equal(bugCreated.created, true);
  assert.equal(bugCreated.task.priority, 'urgent');
  assert.equal(bugCreated.task.assigneeName, '张三');
  assert.deepEqual(bugCreated.task.labels, ['Bug']);
  assert.equal(bugCreated.attachments.length, 2);
  assert.ok(bugCreated.task.description.includes('![bug-shot-1.png](http://kaneo.test/api/asset/asset-1)'));
  assert.ok(bugCreated.task.description.includes('![bug-shot-2.jpg](http://kaneo.test/api/asset/asset-2)'));

  // 6. 需求文档提取 25 条功能清单 + 原文档归档一次入库
  const checklist = Array.from({ length: 25 }, (_, i) => `功能点 ${i + 1}`);
  const reqCreated = await call('kaneo_create_task', {
    itemType: 'requirement',
    project: 'MYF',
    title: '智能报表 2.0 需求',
    description: '根据需求文档提取的 25 项功能清单，原文档见下方附件。',
    subtasks: checklist,
    attachments: [prdPdf],
  });
  assert.equal(reqCreated.created, true);
  assert.equal(reqCreated.subtasks.length, 25);
  assert.equal(reqCreated.attachments.length, 1);
  assert.equal(reqCreated.attachments[0].kind, 'attachment');
});

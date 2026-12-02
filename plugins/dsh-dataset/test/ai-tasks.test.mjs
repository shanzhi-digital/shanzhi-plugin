import test from 'node:test';
import assert from 'node:assert/strict';
import { AiTasks } from '../ai-tasks.js';

function fixture(options = {}) {
  const pending = new Map();
  const tasks = new AiTasks({ identify: input => ({ kind: 'answer', questionIds: input.questionIds, sourceId: input.sourceId }), execute: (input, signal, report) => new Promise((resolve, reject) => {
    pending.set(input.questionIds[0], { resolve, report });
    signal.addEventListener('abort', () => reject(new Error('取消')), { once: true });
  }), ...options });
  return { tasks, pending };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('题目相交任务拒绝重复，不同问题即使同源也能并行，latest无参数取最新任务', async () => {
  const { tasks, pending } = fixture();
  const first = tasks.start({ questionIds: ['a', 'b'], sourceId: 'source' });
  assert.throws(() => tasks.start({ questionIds: ['b', 'c'], sourceId: 'other' }), error => error.status === 409 && error.taskId === first.taskId);
  const second = tasks.start({ questionIds: ['c'], sourceId: 'source' });
  assert.equal(tasks.latest().taskId, second.taskId);
  assert.equal(tasks.latest('source').taskId, second.taskId);
  await tick();
  pending.get('a').resolve({ updates: [] });
  pending.get('c').resolve({ updates: [] });
  await Promise.all([...tasks.tasks.values()].map(task => task.done));
  assert.equal(tasks.get(first.taskId).status, 'succeeded');
  const third = tasks.start({ questionIds: ['a'], sourceId: 'source' });
  assert.equal(tasks.get(third.taskId).status, 'running');
  await tick();
  await tasks.close();
});

test('状态快照与session列表隔离，取消释放题目执行权', async () => {
  const { tasks, pending } = fixture();
  const first = tasks.start({ questionIds: ['a'] });
  await tick();
  pending.get('a').report({ sessionId: 's2', sessions: ['s1', 's2'], progress: { phase: 'answering', completed: 1, total: 2, success: 1, failed: 0 } });
  const view = tasks.get(first.taskId);
  view.questionIds.push('poison'); view.sessions.push('poison'); view.progress.completed = 99;
  assert.deepEqual(tasks.latest().sessions, ['s1', 's2']);
  assert.equal(tasks.latest().sessionId, 's2');
  assert.equal(tasks.latest().progress.completed, 1);
  tasks.cancel(first.taskId);
  await tasks.tasks.get(first.taskId).done;
  assert.equal(tasks.get(first.taskId).status, 'cancelled');
  tasks.start({ questionIds: ['a'] });
  await tick();
  await tasks.close();
});

test('重试输入来自服务端原快照，失败与取消均可取，运行中拒绝', async () => {
  const { tasks, pending } = fixture();
  const input = { questionIds: ['a'], revision: 7, prompt: '原始提示词' };
  const first = tasks.start(input);
  input.prompt = '外部修改';
  assert.throws(() => tasks.retryInput(first.taskId), /等待/);
  await tick();
  tasks.cancel(first.taskId);
  await tasks.tasks.get(first.taskId).done;
  const retry = tasks.retryInput(first.taskId);
  assert.equal(retry.prompt, '原始提示词');
  retry.questionIds.push('b');
  assert.deepEqual(tasks.retryInput(first.taskId).questionIds, ['a']);
  assert.equal(Object.hasOwn(tasks.get(first.taskId), 'input'), false);
  const failed = new AiTasks({ identify: value => ({ kind: 'answer', questionIds: value.questionIds }), execute: async () => { throw new Error('初始化失败'); } });
  const second = failed.start({ questionIds: ['c'], revision: 9 });
  await failed.tasks.get(second.taskId).done;
  assert.equal(failed.get(second.taskId).status, 'failed');
  assert.deepEqual(failed.retryInput(second.taskId), { questionIds: ['c'], revision: 9 });
  await tasks.close(); await failed.close();
});

test('过期终态任务清理，latest返回剩余的最近任务', async () => {
  let now = 0;
  const tasks = new AiTasks({ identify: input => ({ kind: 'answer', questionIds: input.questionIds }), now: () => now, retentionMs: 10, execute: async () => ({ ok: true }) });
  const first = tasks.start({ questionIds: ['a'] });
  await tasks.tasks.get(first.taskId).done;
  now = 11;
  assert.equal(tasks.latest(), null);
  assert.throws(() => tasks.get(first.taskId), error => error.status === 404);
  await tasks.close();
});

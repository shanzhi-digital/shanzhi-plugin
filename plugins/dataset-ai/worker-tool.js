import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { snapshotToolDefinition } from './snapshot-tool-schema.js';

const routePattern = /^\/internal\/dataset-ai\/tasks\/([0-9a-f-]{36})\/executions\/([0-9a-f-]{36})$/i;
const MAX_RESPONSE = 1024 * 1024;

async function responseJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('AI 服务未返回回执。');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) throw new Error('AI 服务回执超过大小限制。');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createWorkerTool({ endpoint, receiptFile } = {}, request = fetch) {
  const url = new URL(endpoint);
  const route = routePattern.exec(url.pathname);
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash ||
      !route || !uuid.test(route[1]) || !uuid.test(route[2])) throw new Error('数据集 worker 执行绑定无效。');
  const definition = snapshotToolDefinition();
  let busy = false;
  let finished = false;
  return {
    ...definition,
    timeoutMs: 65000,
    async execute(args, execution) {
      if (finished) throw new Error('本次数据集执行已经完成。');
      if (busy) throw new Error('请等待当前数据集操作完成。');
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(key => !Object.hasOwn(definition.parameters.properties, key)) ||
          !definition.parameters.properties.operation.enum.includes(args.operation)) throw new Error('数据集操作参数无效。');
      const requestId = randomUUID();
      const body = JSON.stringify({ ...args, requestId });
      if (Buffer.byteLength(body) > MAX_RESPONSE) throw new Error('数据集操作超过大小限制。');
      const timeout = AbortSignal.timeout(60000);
      const signal = execution?.signal ? AbortSignal.any([timeout, execution.signal]) : timeout;
      busy = true;
      try {
        let response, reply;
        try {
          response = await request(`${url.href}/operations`, {
            method: 'POST', redirect: 'error', signal,
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body,
          });
          reply = await responseJson(response);
        } catch {
          throw new Error('未取得数据集操作回执，请检查 Web 任务状态；不要假定操作未执行。');
        }
        if (!response.ok || reply?.code !== 200 || reply.data?.runId !== route[1] ||
            reply.data?.executionId !== route[2] || reply.data?.requestId !== requestId || !Object.hasOwn(reply.data, 'result')) {
          // Web returns classified business failures; never forward arbitrary upstream errors or URLs.
          const message = typeof reply?.message === 'string' && reply.message.length <= 1000 ? reply.message : '数据集操作未获成功回执。';
          throw new Error(message);
        }
        if (args.operation === 'finish') {
          finished = true;
          if (receiptFile) writeFileSync(receiptFile, '', { mode: 0o600 });
        }
        return reply.data.result;
      } finally { busy = false; }
    },
  };
}

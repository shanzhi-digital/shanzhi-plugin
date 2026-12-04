import { createWorkerTool } from './worker-tool.js';

export const name = 'dsh-question-set-worker';
export const inject = ['tools'];

// Loaded only in the managed, one-execution DSH worker; no UI, PG or listener.
export function apply(ctx) {
  return ctx.tools.register(createWorkerTool({
    endpoint: process.env.AIREADY_DATASET_EXECUTION_URL,
    receiptFile: process.env.AIREADY_DATASET_RECEIPT,
  }));
}

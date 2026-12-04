import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSnapshotPromptCatalogue } from './snapshot-prompt-catalogue.js';
import { buildSnapshotPrompt } from './snapshot-prompts.js';

// A release copies these generated resources together with the exact worker tool files.
export function exportWorker(destination) {
  const target = resolve(destination);
  const source = dirname(fileURLToPath(import.meta.url));
  mkdirSync(target, { recursive: true });
  const prompts = [];
  for (const [kind, answerMode] of [['generalize', 'none'], ['generalize', 'query'], ['answer', 'query']]) {
    for (const planned of [false, true]) prompts.push({ kind, answerMode, planned,
      template: buildSnapshotPrompt({ kind, answerMode, planned, instructions: '${instructions}' }) });
  }
  writeFileSync(join(target, 'dataset-worker-prompts.json'), JSON.stringify(prompts, null, 2) + '\n');
  writeFileSync(join(target, 'dataset-prompt-catalogue.json'), JSON.stringify(createSnapshotPromptCatalogue(), null, 2) + '\n');
  for (const file of ['worker.js', 'worker-tool.js', 'snapshot-tool-schema.js']) copyFileSync(join(source, file), join(target, file));
  writeFileSync(join(target, 'package.json'), JSON.stringify({ private: true, type: 'module' }) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('请指定数据集 worker 发布目录。');
  exportWorker(process.argv[2]);
}

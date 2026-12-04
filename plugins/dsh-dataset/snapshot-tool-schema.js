export function snapshotToolDefinition() {
  const string = { type: 'string' };
  return {
    name: 'question_set_snapshot_task',
    description: 'Web快照任务：read分页读取结构，sample请求真实样本，plan生成候选，query请求Web只读查询，answer引用本题查询凭证，fail-item记录失败，finish结束。纯泛化禁用查询。',
    parameters: { type: 'object', additionalProperties: false, required: ['operation'], properties: {
      operation: { type: 'string', enum: ['read', 'sample', 'plan', 'query', 'answer', 'fail-item', 'finish'] },
      cursor: { type: 'integer', minimum: 0 }, tableId: string,
      candidates: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['question'], properties: { question: string, tableIds: { type: 'array', items: string } } } },
      reason: string, itemId: string, sql: string, answer: string, error: string,
      queryIds: { type: 'array', items: string }, queryRequestIds: { type: 'array', items: string },
    } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
  };
}

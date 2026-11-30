import { buildResultChart, canPresentResults, currentTurnText, numericMeasure, categoryDimension, cleanFollowUps, extractSqlResult } from './core.js';

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const scalar = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const cleanNumber = (value) => (Object.is(value, -0) ? 0 : value);
const TABLE_KEYS = ['data', 'rows'];
const CHART_TOOLS = new Set(['query_result_chart', 'datahub_chart']);

function compactText(value, limit) {
  const text = String(value).replace(/\s+/gu, ' ').trim();
  const chars = Array.from(text);
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : text;
}

function summarizeArguments(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return '';
    try { parsed = JSON.parse(raw); } catch { return compactText(raw, 160); }
  }
  if (!object(parsed)) return '';
  const entries = Object.entries(parsed).filter(([, value]) => value !== undefined);
  if (!entries.length) return '';
  const parts = [];
  for (const [key, value] of entries.slice(0, 8)) {
    let formatted = '';
    if (typeof value === 'string') formatted = `"${compactText(value, 60)}"`;
    else if (scalar(value)) formatted = String(cleanNumber(value));
    else {
      try { formatted = compactText(JSON.stringify(value) ?? '', 60); } catch { formatted = '[…]'; }
    }
    parts.push(`${key}=${formatted}`);
  }
  const suffix = entries.length > parts.length ? ', …' : '';
  return compactText(`${parts.join(', ')}${suffix}`, 240);
}

function summarizeFirstRow(table) {
  if (!table.data.length) return '';
  const row = table.data[0];
  const parts = [];
  for (const column of table.columns) {
    const value = row[column.name];
    if (value === null || value === undefined || value === '') continue;
    parts.push(`${column.title || column.name}=${compactText(value, 30)}`);
    if (parts.length === 4) break;
  }
  return compactText(parts.join(' | '), 160);
}

function presentedCallIds(active) {
  const chartCalls = new Set(active
    .filter(event => event.type === 'tool/call' && CHART_TOOLS.has(event.data?.name))
    .map(event => event.data.callId));
  const rendered = new Set();
  for (const event of active) {
    if (event.type !== 'tool/result' || event.surfaceOp !== 'append' || event.data?.error || event.data?.message?.isError) continue;
    const callId = event.data?.message?.source?.callId ?? event.data?.message?.toolCallId;
    if (!chartCalls.has(callId)) continue;
    for (const root of candidates(event.data.message)) {
      if (object(root) && Array.isArray(root.data) && Array.isArray(root.columns) && Array.isArray(root.measures) &&
        typeof root.source?.callId === 'string') {
        rendered.add(root.source.callId);
      }
    }
  }
  return rendered;
}

function assertSuccess(value) {
  if (object(value) && (value.isError === true || value.error || value.success === false || value.status === 'error')) {
    throw new Error('来源工具返回失败，未生成图表。');
  }
}

/** JSON pointer is an explicit selector, never code or a prototype traversal. */
function select(value, pointer) {
  if (pointer === undefined || pointer === '') return value;
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error('resultPath 必须是 JSON Pointer，例如 /result/rows。');
  let current = value;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (['__proto__', 'prototype', 'constructor'].includes(key) || !current || !own(current, key)) {
      throw new Error('resultPath 不存在或不是可读取的数据路径。');
    }
    current = current[key];
    assertSuccess(current);
  }
  return current;
}

function inferType(values) {
  const present = values.filter(value => value !== null && value !== undefined && value !== '');
  if (present.length && present.every(value => (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(value.trim()) && !/^0\d+/.test(value.trim())))) return 'number';
  return 'string';
}

/** Accept common tabular JSON formats; preserve raw cells and reject ambiguous/nested data. */
export function normalizeTable(value) {
  assertSuccess(value);
  const rowArrays = TABLE_KEYS.map(key => value?.[key]).filter(Array.isArray);
  if (rowArrays.length > 1) throw new Error('结果包含多个行数组，请用 resultPath 选择唯一表格或对象数组。');
  const rawRows = Array.isArray(value) ? value : rowArrays[0];
  const rawColumns = Array.isArray(value?.columns) ? value.columns : Array.isArray(value?.fields) ? value.fields : null;
  if (!rawRows) throw new Error('结果不是行列数据；支持对象数组或 columns/fields 与 data/rows。');
  if (rawRows.length > 1000) throw new Error('结果超过 1000 行，请先在来源工具中分页或汇总。');
  let columns = rawColumns?.map(column => {
    if (typeof column === 'string') return { name: column, title: column };
    if (!object(column) || typeof (column.name ?? column.field) !== 'string') throw new Error('查询列缺少 name。');
    return { name: column.name ?? column.field, title: column.title ?? column.label ?? column.name ?? column.field,
      type: typeof column.type === 'string' ? column.type : undefined };
  });
  if (!columns) {
    if (!rawRows.length) throw new Error('空结果缺少列定义，请保留 columns/fields。');
    if (!rawRows.every(object)) throw new Error('二维数组必须提供 columns/fields。');
    columns = [...new Set(rawRows.flatMap(row => Object.keys(row)))].map(name => ({ name, title: name }));
  }
  if (!columns.length || columns.length > 100 || columns.some(column => !column.name || typeof column.title !== 'string') ||
    new Set(columns.map(column => column.name)).size !== columns.length) throw new Error('列名为空、重复或列数超过 100。');
  const data = rawRows.map(row => {
    if (!object(row) && !Array.isArray(row)) throw new Error('结果中存在非数据行。');
    if (Array.isArray(row) && row.length !== columns.length) throw new Error('行列数量不一致。');
    const entries = columns.map((column, i) => {
      const cell = Array.isArray(row) ? row[i] : own(row, column.name) ? row[column.name] : null;
      if (!scalar(cell) || (typeof cell === 'number' && !Number.isFinite(cell))) throw new Error('单元格必须是文字、数值、布尔或 null。');
      return [column.name, cleanNumber(cell)];
    });
    return Object.fromEntries(entries);
  });
  columns = columns.map(column => ({ ...column, type: column.type || inferType(data.map(row => row[column.name])) }));
  const count = value?.rowCount ?? value?.total ?? data.length;
  const hasDatasourceId = value?.datasourceId !== undefined &&
    scalar(value.datasourceId) && !(typeof value.datasourceId === 'number' && !Number.isFinite(value.datasourceId));
  return { columns, data, rowCount: Number.isSafeInteger(count) && count >= data.length ? cleanNumber(count) : data.length,
    truncated: value?.truncated === true || count > data.length,
    offset: Number.isSafeInteger(value?.offset) && value.offset >= 0 ? cleanNumber(value.offset) : 0,
    limit: Number.isSafeInteger(value?.limit) && value.limit > 0 ? cleanNumber(value.limit) : data.length,
    ...(hasDatasourceId ? { datasourceId: cleanNumber(value.datasourceId) } : {}) };
}

function candidates(message) {
  const roots = [];
  for (const value of [message.structuredContent, message.value?.structuredContent, message.value]) {
    if (value !== undefined) roots.push(value);
  }
  for (const block of message.content ?? []) {
    if (block.type !== 'text') continue;
    try { roots.push(JSON.parse(block.text)); } catch { /* Plain prose is not table data. */ }
  }
  // Some MCP transports repeat the same structured JSON as a text block.
  return [...new Map(roots.map(value => [JSON.stringify(value), value])).values()];
}

function extractUniqueTable(message, resultPath) {
  const roots = candidates(message);
  const tables = [];
  for (const root of roots) {
    // Never salvage rows from an error envelope.
    assertSuccess(root);
    const selected = select(root, resultPath);
    try { tables.push({ root, raw: selected, table: normalizeTable(selected) }); } catch (error) {
      if (roots.length === 1) throw error;
    }
  }
  if (tables.length !== 1) throw new Error('未找到唯一的表格结果，请用 resultPath 指定实际数据路径。');
  return tables[0];
}

function buildCandidatesResult(eligible, active, givenId) {
  const rendered = presentedCallIds(active);
  const list = eligible.map(({ call, table }, index) => {
    const argsSummary = summarizeArguments(call.data.arguments);
    const firstRow = summarizeFirstRow(table);
    const columns = table.columns.slice(0, 8).map(column => column.title || column.name);
    return {
      index: index + 1,
      callId: call.data.callId,
      toolName: call.data.name,
      ...(argsSummary ? { arguments: argsSummary } : {}),
      rowCount: table.data.length,
      ...(table.rowCount > table.data.length ? { totalRowCount: table.rowCount } : {}),
      columns,
      ...(table.columns.length > columns.length ? { columnCount: table.columns.length } : {}),
      ...(firstRow ? { firstRow } : {}),
      ...(rendered.has(call.data.callId) ? { alreadyRendered: true } : {}),
    };
  });
  const prefix = givenId
    ? `sourceCallId「${givenId}」不是本轮的查询工具调用，`
    : `本轮有 ${list.length} 个可展示的表格来源，`;
  return {
    kind: 'query-result-chart-candidates',
    rendered: false,
    ...(givenId ? { invalidSourceCallId: givenId } : {}),
    message: `${prefix}尚未生成卡片。请根据下方候选的查询条件、行数、列名和首行预览，将目标结果的 callId 填入 sourceCallId 后立即重新调用 query_result_chart 完成展示（不要重复查询，未渲染成功前不要当作已展示）。`,
    candidates: list,
  };
}

/** Source must be a completed call committed in this session's active turn. */
export function chartFromEvents(args, events) {
  const replacements = events.filter(event => event.surfaceOp?.op === 'replace');
  const surfaceTypes = new Set(['system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result']);
  events = events.filter(event => !surfaceTypes.has(event.type) || !replacements.some(replacement =>
    replacement.seq > event.seq && event.seq >= replacement.surfaceOp.startSeq && event.seq <= replacement.surfaceOp.endSeq));
  if (!canPresentResults(events)) throw new Error('仅支持本轮未结束的查询结果，且用户未要求仅文字回答。');
  const start = events.findLastIndex(event => event.type === 'turn/start');
  const active = events.slice(start + 1);
  const callsFor = id => active.filter(event => event.type === 'tool/call' &&
    (event.data?.callId === id || event.data?.callId?.split('|')[0] === id));
  const realCall = id => {
    const found = callsFor(id);
    return found.length === 1 && !CHART_TOOLS.has(found[0].data.name);
  };
  const givenId = typeof args.sourceCallId === 'string' ? args.sourceCallId.trim() : '';
  // 没给 sourceCallId，或给的 ID 对不上本轮的查询调用：唯一来源自动选用；多个来源返回非报错候选清单供模型立即选定重试。
  if (!givenId || !realCall(givenId)) {
    const eligible = [];
    for (const call of active) {
      if (call.type !== 'tool/call' || CHART_TOOLS.has(call.data?.name)) continue;
      const callResults = active.filter(event => event.type === 'tool/result' && event.seq > call.seq && event.surfaceOp === 'append' &&
        (event.data?.message?.source?.callId ?? event.data?.message?.toolCallId) === call.data.callId);
      if (callResults.length !== 1 || callResults[0].data.error || callResults[0].data.message?.isError) continue;
      try {
        const extracted = extractUniqueTable(callResults[0].data.message, args.resultPath);
        eligible.push({ call, result: callResults[0], table: extracted.table });
      } catch { /* Not a valid single table source. */ }
    }
    if (eligible.length > 1) return buildCandidatesResult(eligible, active, givenId);
    if (eligible.length !== 1) throw new Error(givenId
      ? 'sourceCallId 必须引用当前回合的一个真实查询工具调用；本轮也没有可识别的已完成表格结果。'
      : '本轮没有唯一可识别的已完成表格结果，请先查询或指定 sourceCallId 与 resultPath。');
    args = { ...args, sourceCallId: eligible[0].call.data.callId };
  } else if (givenId !== args.sourceCallId) {
    args = { ...args, sourceCallId: givenId };
  }
  const calls = callsFor(args.sourceCallId);
  if (calls.length !== 1 || CHART_TOOLS.has(calls[0].data.name)) {
    throw new Error('sourceCallId 必须引用当前回合的一个真实查询工具调用。');
  }
  const call = calls[0];
  args = { ...args, sourceCallId: call.data.callId };
  const results = active.filter(event => event.type === 'tool/result' && event.seq > call.seq && event.surfaceOp === 'append' &&
    (event.data?.message?.source?.callId ?? event.data?.message?.toolCallId) === args.sourceCallId);
  if (results.length !== 1) throw new Error('来源工具尚未成功完成或结果不唯一。');
  const result = results[0];
  const message = result.data.message;
  if (message.isError || result.data.error) throw new Error('来源工具执行失败，未生成图表。');
  const extracted = extractUniqueTable(message, args.resultPath);
  const table = extracted.table;
  const byName = new Map(table.columns.map(column => [column.name, column]));
  if (args.dimension !== undefined && (!byName.has(args.dimension) || !categoryDimension(byName.get(args.dimension)))) {
    throw new Error('dimension 必须是存在的文字或时间列，不能是编号等标识列。');
  }
  if (args.measures !== undefined && (!Array.isArray(args.measures) || !args.measures.length ||
    args.measures.some(name => !byName.has(name) || !numericMeasure(byName.get(name)) || name === args.dimension))) {
    throw new Error('measures 必须是存在的数值指标列名，不能是标识列或维度。');
  }
  if (own(args, 'followUps') && cleanFollowUps(args.followUps).length !== 3) throw new Error('请提供 3 条不同且完整的跟问建议。');
  const chart = buildResultChart(args, table, currentTurnText(events));
  let input;
  try { input = typeof call.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call.data.arguments; } catch { input = {}; }
  if (call.data.name === 'mcp__datahub-ask-data__execute_semantic_sql') {
    const semantic = extractSqlResult({ value: extracted.root });
    if (typeof input?.sql !== 'string' || String(semantic.datasourceId) !== String(input?.datasourceId) || semantic.semanticSql !== input.sql) {
      throw new Error('返回数据源或 SQL 与 DataHub 查询请求不一致，未生成图表。');
    }
  }
  const sql = input?.sql ?? input?.query ?? extracted.raw?.semanticSql ?? extracted.raw?.sql;
  const source = { toolName: call.data.name, callId: args.sourceCallId, resultSeq: result.seq,
    ...(typeof sql === 'string' ? { sql } : {}) };
  return { ...chart, source };
}

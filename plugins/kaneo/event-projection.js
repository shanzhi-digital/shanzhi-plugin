// 会话事件投影（与 client.js 中浏览器端投影完全一致，单测用于核对一致）。
export const KEY = 'kaneo';
export const AUTH_REQUIRED_KIND = 'kaneo-auth-required';
export const ACTION_PENDING_KIND = 'kaneo-action-pending';
export const ACTION_RECORD_TYPE = 'plugin:kaneo/action-done';

const CARD_KINDS = [AUTH_REQUIRED_KIND, ACTION_PENDING_KIND];

const within = (seq, ranges) =>
  typeof seq === 'number' && ranges.some((range) => seq >= range.startSeq && seq <= range.endSeq);

const callIdentity = (event) =>
  event.data?.message?.source?.callId ?? event.data?.message?.toolCallId ?? event.data?.callId;

const failed = (value) =>
  Boolean(
    value &&
      typeof value === 'object' &&
      ((value.error != null && value.error !== false) || value.isError || failed(value.message) || failed(value.result)),
  );

function extractPayload(value) {
  if (typeof value === 'string') {
    if (!CARD_KINDS.some((kind) => value.includes(kind))) return null;
    try {
      return extractPayload(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || failed(value)) return null;
  if (CARD_KINDS.includes(value.kind)) return value;
  for (const key of ['structuredContent', 'value', 'result', 'message']) {
    if (value[key] != null) {
      const found = extractPayload(value[key]);
      if (found) return found;
    }
  }
  if (Array.isArray(value.content)) {
    for (const block of value.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const found = extractPayload(block.text);
        if (found) return found;
      }
    }
  }
  return null;
}

const valueOf = (state) => ({
  turn: state.turn,
  authRequired: state.authRequired,
  pendingActions: state.pendingActions,
  actionStatusById: state.actionStatusById,
});

function refresh(state) {
  let authRequired = null;
  const pendingActions = [];
  for (const [callId, call] of state.calls) {
    const result = state.results.get(callId);
    if (!result || result.failed || !result.payload) continue;
    const payload = result.payload;
    if (payload.kind === ACTION_PENDING_KIND) {
      if (typeof payload.actionId === 'string' && Array.isArray(payload.items) && payload.items.length) {
        pendingActions.push({
          seq: result.seq,
          callId,
          actionId: payload.actionId,
          action: 'delete',
          title: typeof payload.title === 'string' ? payload.title : '',
          items: payload.items.filter((item) => item && typeof item === 'object'),
          skipped: Array.isArray(payload.skipped) ? payload.skipped.filter((item) => item && typeof item === 'object') : [],
        });
      }
      continue;
    }
    if (!authRequired || (result.seq ?? 0) >= (authRequired.seq ?? 0)) {
      authRequired = {
        seq: result.seq,
        callId,
        toolName: call.name,
        reason: typeof payload.reason === 'string' ? payload.reason : 'no-account',
        message: typeof payload.message === 'string' ? payload.message : '',
        serverUrl: typeof payload.serverUrl === 'string' ? payload.serverUrl : '',
      };
    }
  }
  pendingActions.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const actionStatusById = {};
  for (const record of state.records) {
    if (record.type === ACTION_RECORD_TYPE) {
      if (typeof record.data?.actionId === 'string' && typeof record.data.status === 'string') {
        actionStatusById[record.data.actionId] = {
          status: record.data.status,
          results: Array.isArray(record.data.results) ? record.data.results : [],
        };
      }
    }
  }
  const next = { ...state, authRequired, pendingActions, actionStatusById };
  return { ...next, value: valueOf(next) };
}

function initial(turn) {
  const state = {
    turn,
    calls: new Map(),
    results: new Map(),
    records: [],
    invalidated: new Set(),
    replacedRanges: [],
    authRequired: null,
    pendingActions: [],
    actionStatusById: {},
  };
  return { ...state, value: valueOf(state) };
}

export function applyEvent(state, event) {
  if (!event || typeof event !== 'object') return state;
  const turn = event.data?.turn;
  if (state.turn != null && turn != null && turn !== state.turn) return state;

  if (event.type === 'tool/call') {
    const callId = callIdentity(event);
    if (!callId || state.invalidated.has(callId) || within(event.seq, state.replacedRanges)) return state;
    const calls = new Map(state.calls);
    calls.set(callId, {
      seq: event.seq ?? 0,
      name: event.data?.name ?? event.data?.message?.name ?? '',
    });
    return refresh({ ...state, calls });
  }

  if (event.type === 'tool/result') {
    const callId = callIdentity(event);
    if (!callId || state.invalidated.has(callId) || within(event.seq, state.replacedRanges)) return state;
    const results = new Map(state.results);
    const isErr = failed(event.data);
    results.set(callId, {
      seq: event.seq ?? 0,
      failed: isErr,
      payload: isErr ? null : extractPayload(event.data),
    });
    return refresh({ ...state, results });
  }

  if (event.type === 'plugin/record' || event.type === ACTION_RECORD_TYPE) {
    const recType = event.type === 'plugin/record' ? event.data?.type : event.type;
    const recData = event.type === 'plugin/record' ? event.data?.data : event.data;
    if (recType !== ACTION_RECORD_TYPE || !recData || typeof recData !== 'object') return state;
    const records = [...state.records, { type: recType, data: recData }];
    return refresh({ ...state, records });
  }

  if (event.type === 'turn/replace' && typeof event.data?.startSeq === 'number' && typeof event.data?.endSeq === 'number') {
    const replacedRanges = [...state.replacedRanges, { startSeq: event.data.startSeq, endSeq: event.data.endSeq }];
    const calls = new Map();
    const results = new Map();
    for (const [id, c] of state.calls) {
      if (!within(c.seq, replacedRanges)) calls.set(id, c);
    }
    for (const [id, r] of state.results) {
      if (!within(r.seq, replacedRanges)) results.set(id, r);
    }
    return refresh({ ...state, replacedRanges, calls, results });
  }

  return state;
}

export function projectEvents(events) {
  let state = initial(null);
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === 'turn/start' && event.data?.turn != null) {
      state = initial(event.data.turn);
      continue;
    }
    state = applyEvent(state, event);
  }
  return state.value;
}

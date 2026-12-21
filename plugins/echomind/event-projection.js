// 对话事件与尾部交互卡片投影常量与纯函数（index.js 与 client.js 共享协议）。

export const AUTH_REQUIRED_KIND = 'echomind-auth-required';
export const RECORDING_CARD_KIND = 'echomind-recording-card';
export const MINUTES_CARD_KIND = 'echomind-minutes-card';
export const TODO_DRAFT_KIND = 'echomind-todo-draft';

export const RECORDING_EVENT_RECORD_TYPE = 'plugin:echomind/recording-event';
export const MINUTES_PRESENTED_RECORD_TYPE = 'plugin:echomind/minutes-presented';
export const TODO_DRAFT_RECORD_TYPE = 'plugin:echomind/todo-draft';
export const TODO_CANCELLED_RECORD_TYPE = 'echomind/todo-cancelled';
export const TODO_PUSHED_RECORD_TYPE = 'plugin:echomind/todos-pushed';

export const ALL_RECORD_TYPES = Object.freeze([
  RECORDING_EVENT_RECORD_TYPE,
  MINUTES_PRESENTED_RECORD_TYPE,
  TODO_DRAFT_RECORD_TYPE,
  TODO_PUSHED_RECORD_TYPE,
  TODO_CANCELLED_RECORD_TYPE,
]);

export function parseToolPayload(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

// 按会话事件顺序重建指定回合的卡片。终态也独立记录，避免后到的工具输出复活旧草稿。
export function projectTurnEvents(events, turn) {
  const minutesMap = new Map();
  const drafts = new Map();
  const outcomes = new Map();
  for (const event of events) {
    const data = parseToolPayload(event.data);
    if (!data || (turn !== undefined && data.turn !== turn)) continue;
    const type = event.type?.replace(/^plugin:/u, '');
    const payload = parseToolPayload(data.output) || data;
    if ((event.type === MINUTES_PRESENTED_RECORD_TYPE || payload.kind === MINUTES_CARD_KIND) && payload.meetingId) {
      minutesMap.set(payload.meetingId, payload);
    }
    if (!payload.draftId) continue;
    if (type === TODO_CANCELLED_RECORD_TYPE) outcomes.set(payload.draftId, 'cancelled');
    else if (event.type === TODO_PUSHED_RECORD_TYPE) outcomes.set(payload.draftId, 'pushed');
    else if (event.type === TODO_DRAFT_RECORD_TYPE || payload.kind === TODO_DRAFT_KIND) drafts.set(payload.draftId, payload);
  }
  return {
    minutes: [...minutesMap.values()],
    drafts: [...drafts.values()].map((draft) => ({ ...draft, status: outcomes.get(draft.draftId) || draft.status || 'pending' })),
  };
}

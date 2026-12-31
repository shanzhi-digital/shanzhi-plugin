import { createHash } from 'node:crypto';
import { expectedOwner, ownerFor, ownsMeeting } from './accounts.js';
import { directoryCacheKey } from './meeting-store.js';
import { ApiError, defaultApiClient, safeErrorMessage } from './api-client.js';

// DataHub「会议纪要」知识库自动同步器（完整移植自 apps/desktop/src/lib/knowledge.ts）：
// - 只上传纪要正文与已确认（非 draft）待办，绝不上传逐字稿、原话出处 evidence 与待办完成态；
// - 用规范化 JSON 的 SHA-256 指纹写入 meeting.knowledge.sentHash，内容未变不重复上传；
// - 单会议串行队列（关闭撤回绝不超车上传），编辑防抖 3 秒，失败 5 分钟后台自动重试。

const SENDABLE_STATUSES = new Set(['review', 'ready', 'pushed']);
const SEND_AFTER_MS = 3000;
const RETRY_EVERY_MS = 5 * 60_000;

const cut = (text, max) => {
  const s = String(text || '');
  return s.length > max ? s.slice(0, max) : s;
};

const extractPointTexts = (points) =>
  (Array.isArray(points) ? points : []).slice(0, 200).map((p) => cut(p?.text || '', 5000)).filter(Boolean);

export function buildMinutesUpload(meeting, todos, lookupPerson, signedInName = '') {
  const minutes = meeting?.minutes;
  if (!minutes) return null;
  const nameOf = (id) => (id ? String(lookupPerson(id)?.name || '').trim() || undefined : undefined);
  const participants = [...new Set((meeting.participantIds || []).map(nameOf).filter(Boolean))];
  const todoList = Array.isArray(todos) ? todos : (Array.isArray(meeting.todos) ? meeting.todos : []);

  return {
    title: cut(String(meeting.title || '').trim() || String(minutes.title || '').trim() || '会议纪要', 200),
    source: meeting.source || 'other',
    startedAt: meeting.startedAt,
    durationMs: Math.max(0, Number(meeting.durationMs) || 0),
    recorder: cut(nameOf(meeting.recorderId) || String(signedInName || '').trim(), 100),
    participants: participants.slice(0, 200).map((n) => cut(n, 100)),
    overview: cut(minutes.overview || '', 20_000),
    chapters: (minutes.chapters || []).slice(0, 200).map((c) => ({
      title: cut(c.title || '', 200),
      summary: cut(c.summary || '', 20_000),
    })),
    conclusions: extractPointTexts(minutes.conclusions),
    decisions: extractPointTexts(minutes.decisions),
    openQuestions: extractPointTexts(minutes.openQuestions),
    todos: todoList
      .filter((t) => t && t.status !== 'draft')
      .slice(0, 200)
      .map((t) => {
        const detail = String(t.detail || '').trim();
        const owner = nameOf(t.ownerPersonId) || (t.external ? String(t.ownerMention || '').trim() || undefined : undefined);
        return {
          title: cut(t.title || '', 500),
          ...(detail ? { detail: cut(detail, 5000) } : {}),
          owner: owner ? cut(owner, 100) : null,
          external: Boolean(t.external),
          due: t.due || null,
          dueText: t.dueText ? cut(t.dueText, 100) : null,
        };
      }),
  };
}

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function fingerprintUpload(upload) {
  return createHash('sha256').update(stableJson(upload), 'utf8').digest('hex');
}

export function createKnowledgeSync({
  accounts,
  meetingStore,
  apiClient = defaultApiClient,
  debounceMs = SEND_AFTER_MS,
  retryIntervalMs = RETRY_EVERY_MS,
  enableBackgroundTimer = true,
} = {}) {
  const statuses = new Map();
  const turns = new Map();
  const closing = new Set();
  const deletingIds = new Set();
  const blocked = (id) => closing.has(id) || deletingIds.has(id);
  const debounceTimers = new Map();
  let retryTimer = null;
  let disposed = false;

  function setStatus(meetingId, next) {
    statuses.set(meetingId, next);
  }

  function getStatus(meetingId) {
    return statuses.get(meetingId) || {};
  }

  function inTurn(meetingId, work) {
    const prev = turns.get(meetingId) || Promise.resolve();
    const next = prev.then(work, work);
    turns.set(meetingId, next);
    void next.catch(() => {}).finally(() => {
      if (turns.get(meetingId) === next) turns.delete(meetingId);
    });
    return next;
  }

  const mismatchMessage = '该会议属于其他账户，切换回原账户后可继续同步。';
  const readMeeting = (id) => meetingStore.getMeeting(id, { includeTranscript: false });

  async function withOwner(meeting, fn) {
    const result = await accounts.runBackend((cfg, account) => {
      if (!ownsMeeting(meeting, account, cfg.serverUrl)) {
        throw new ApiError(mismatchMessage, { code: 'ACCOUNT_MISMATCH' });
      }
      const owner = meeting.owner || ownerFor(account, cfg.serverUrl);
      if (!meeting.owner && owner) {
        const bound = meetingStore.patchMeeting(meeting.id, { owner });
        if (!bound || !ownsMeeting(bound, account, cfg.serverUrl)) {
          throw new ApiError(mismatchMessage, { code: 'ACCOUNT_MISMATCH' });
        }
      }
      return fn(cfg, account, owner);
    }, expectedOwner(meeting.owner));
    if (!result.ok) throw new ApiError(result.mismatch ? mismatchMessage : result.authRequired.message);
    return result.value;
  }

  async function settleOne(meetingId, signal) {
    if (disposed || blocked(meetingId)) return getStatus(meetingId);
    const meeting = readMeeting(meetingId);
    if (!meeting) return getStatus(meetingId);
    const flags = meeting.knowledge || { off: false };
    if (flags.off) {
      if (flags.sentHash) return withdrawOne(meetingId, signal);
      return getStatus(meetingId);
    }
    if (!meeting.minutes || !SENDABLE_STATUSES.has(meeting.status)) return getStatus(meetingId);
    let withdraw = false;
    await withOwner(meeting, async (cfg, account, owner) => {
      const accountKey = directoryCacheKey(owner);
      const people = accountKey ? meetingStore.loadDirectoryCache({ allowStale: true, accountKey })?.people || [] : [];
      const upload = buildMinutesUpload(meeting, meeting.todos, (id) => people.find((p) => p.id === id), account?.name || '');
      const hash = fingerprintUpload(upload);
      if (hash === flags.sentHash) {
        setStatus(meetingId, { sync: getStatus(meetingId).sync || null });
        return;
      }
      if (blocked(meetingId) || readMeeting(meetingId)?.knowledge?.off) return;
      const reply = await apiClient.putMeetingMinutes(cfg, meetingId, upload, { signal });
      // 在途上传先记下 sentHash，关闭或删除操作在自己的队列位置统一撤回，避免重复调用和漏报警告。
      withdraw = Boolean(readMeeting(meetingId)?.knowledge?.off);
      meetingStore.patchMeeting(meetingId, { knowledge: { off: withdraw, sentHash: hash } });
      setStatus(meetingId, { sync: reply?.sync || null });
    });
    return withdraw ? withdrawOne(meetingId) : getStatus(meetingId);
  }

  async function withdrawOne(meetingId, signal, deleting = false) {
    const meeting = readMeeting(meetingId);
    await withOwner(meeting, async (cfg) => {
      let reply;
      try {
        reply = await apiClient.withdrawMeetingMinutes(cfg, meetingId, { signal });
      } catch (error) {
        if (error?.status !== 404 && error?.code !== 'NOT_FOUND') throw error;
      }
      if (deleting) return;
      meetingStore.patchMeeting(meetingId, { knowledge: { off: true } });
      setStatus(meetingId, { sync: reply?.sync || { meetingId, state: 'removed' } });
    });
    return getStatus(meetingId);
  }

  function scheduleSync(meetingId) {
    if (disposed || blocked(meetingId)) return;
    const old = debounceTimers.get(meetingId);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      debounceTimers.delete(meetingId);
      void syncMeeting(meetingId).catch(() => {});
    }, debounceMs);
    timer.unref?.();
    debounceTimers.set(meetingId, timer);
  }

  function cancelPendingSync(meetingId) {
    clearTimeout(debounceTimers.get(meetingId));
    debounceTimers.delete(meetingId);
    statuses.delete(meetingId);
  }

  function withdrawBeforeDelete(meetingId, signal) {
    cancelPendingSync(meetingId);
    deletingIds.add(meetingId);
    return inTurn(meetingId, async () => {
      try {
        const flags = readMeeting(meetingId)?.knowledge;
        if (flags?.sentHash) await withdrawOne(meetingId, signal, true);
        return { withdrawn: true, warning: '' };
      } catch {
        return { withdrawn: false, warning: '本地会议已删除，但未能从知识库撤回（可能未联网或已切换账户）。' };
      } finally {
        cancelPendingSync(meetingId);
        deletingIds.delete(meetingId);
      }
    });
  }

  function syncMeeting(meetingId) {
    if (blocked(meetingId)) return Promise.resolve(getStatus(meetingId));
    return inTurn(meetingId, async () => {
      try {
        return await settleOne(meetingId);
      } catch (error) {
        setStatus(meetingId, { ...getStatus(meetingId), error: safeErrorMessage(error, '没连上服务器，联网后会自动放进知识库。') });
        return getStatus(meetingId);
      }
    });
  }

  function resultFor(meetingId) {
    const status = getStatus(meetingId);
    return {
      ok: !status.error, off: Boolean(readMeeting(meetingId)?.knowledge?.off),
      sync: status.sync || null, error: status.error || null,
    };
  }

  function setOff(meetingId, off, signal) {
    if (deletingIds.has(meetingId)) return Promise.resolve(null);
    if (off) closing.add(meetingId);
    return inTurn(meetingId, async () => {
      if (off) closing.delete(meetingId);
      const meeting = readMeeting(meetingId);
      if (!meeting) return null;
      const previous = meeting.knowledge || {};
      meetingStore.patchMeeting(meetingId, { knowledge: { ...previous, off: Boolean(off) } });
      setStatus(meetingId, { sync: getStatus(meetingId).sync || null });
      try {
        if (!off) await settleOne(meetingId, signal);
        else if (previous.sentHash || !previous.off) await withdrawOne(meetingId, signal);
      } catch (error) {
        setStatus(meetingId, { ...getStatus(meetingId), error: safeErrorMessage(error, '知识库同步失败，请联网后重试。') });
      }
      return resultFor(meetingId);
    });
  }

  function refreshStatus(meetingId) {
    return inTurn(meetingId, async () => {
      const meeting = readMeeting(meetingId);
      if (!meeting) return { ok: false, off: false, sync: null, error: '找不到指定的会议记录。' };
      try {
        const sync = await withOwner(meeting, async (cfg) => {
          try {
            const reply = await apiClient.getMeetingMinutes(cfg, meetingId);
            return reply?.sync || null;
          } catch (error) {
            if (error?.status === 404 || error?.code === 'NOT_FOUND') return null;
            throw error;
          }
        });
        setStatus(meetingId, { sync });
      } catch (error) {
        setStatus(meetingId, { ...getStatus(meetingId), error: safeErrorMessage(error, '暂时查不到知识库状态。') });
      }
      return resultFor(meetingId);
    });
  }

  async function sendAll() {
    if (disposed) return;
    const meetings = meetingStore.listAllMeetings({ includeTranscript: false });
    for (const m of meetings) {
      if (disposed) break;
      if (m.minutes) {
        await syncMeeting(m.id);
      }
    }
  }

  if (enableBackgroundTimer && retryIntervalMs > 0) {
    retryTimer = setInterval(() => {
      void sendAll().catch(() => {});
    }, retryIntervalMs);
    retryTimer.unref?.();
  }

  function dispose() {
    disposed = true;
    if (retryTimer) {
      clearInterval(retryTimer);
      retryTimer = null;
    }
    for (const t of debounceTimers.values()) clearTimeout(t);
    debounceTimers.clear();
  }

  return {
    getStatus,
    scheduleSync,
    cancelPendingSync,
    withdrawBeforeDelete,
    syncMeeting,
    setOff,
    setKnowledgeOn: (meetingId, on, signal) => setOff(meetingId, !on, signal),
    refreshStatus,
    sendAll,
    dispose,
  };
}

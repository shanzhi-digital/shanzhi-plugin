import { ApiError, safeErrorMessage } from './api-client.js';
import { matchesOwner } from './accounts.js';
import { describeMarks, directoryCacheKey, manualEditsRevision, todosRevision, transcriptRevision } from './meeting-store.js';

// 宿主 RPC 服务「echomind」：
// 设置页、插件页、悬浮录音条、右侧栏会议详情播放器、待办确认卡片等前端 UI
// 均通过 connection.rpc.call("/api", "echomind/<方法>", { args }, signal) 调用这里的方法。
// 高危外部副作用操作（推飞书任务、知识库撤回/上传、声纹发卡/删除、公司管理）只挂在此 RPC 上，不暴露为模型工具。

export const REMOTE_SERVICE_NAME = 'echomind';
const INTERNAL_ERROR_MESSAGE = '操作失败，请稍后重试。';

export class EchoMindRemoteError extends Error {
  constructor(code, message) {
    super(message || INTERNAL_ERROR_MESSAGE);
    this.name = 'EchoMindRemoteError';
    this.code = code || 'INTERNAL_ERROR';
  }
}

function wrapError(error) {
  if (error instanceof EchoMindRemoteError) return error;
  if (error instanceof ApiError) {
    const code = typeof error.code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(error.code) ? error.code : 'API_ERROR';
    return new EchoMindRemoteError(code, safeErrorMessage(error, INTERNAL_ERROR_MESSAGE));
  }
  if (error?.name === 'CredentialStoreError') {
    return new EchoMindRemoteError(error.code || 'CREDENTIAL_ERROR', safeErrorMessage(error, INTERNAL_ERROR_MESSAGE));
  }
  return new EchoMindRemoteError('INTERNAL_ERROR', INTERNAL_ERROR_MESSAGE);
}

export const RPC_METHOD_NAMES = Object.freeze([
  'getState',
  'saveSettings',
  'testConnection',
  'startAuthorization',
  'pollAuthorization',
  'cancelAuthorization',
  'setActiveAccount',
  'disconnectAccount',
  'getRuntimeStatus',
  'installBinaries',
  'downloadModels',
  'checkPermissions',
  'requestPermission',
  'openPrivacySettings',
  'detectMeetings',
  'getLiveSnapshot',
  'startRecording',
  'controlRecording',
  'listMeetings',
  'getMeetingDetail',
  'deleteMeeting',
  'getTranscriptPage',
  'updateMeetingMinutes',
  'updateMeetingTodos',
  'pushMeetingTodos',
  'getPlaybackInfo',
  'getAudioSlice',
  'listDirectory',
  'renameSpeaker',
  'rediarizeMeeting',
  'regenerateMinutes',
  'retryMeeting',
  'dismissJob',
  'confirmPushTodos',
  'cancelTodoDraft',
  'setKnowledgeSync',
  'refreshKnowledgeStatus',
  'listVoiceprints',
  'askVoiceprintConsent',
  'deleteVoiceprint',
  'listCompanies',
  'addCompany',
  'checkCompany',
  'replaceCompanySecret',
  'toggleCompany',
]);

export function createEchoMindRemoteHandlers(deps = {}) {
  const {
    accounts,
    binaryManager,
    captureManager,
    transcriberManager,
    meetingStore,
    pipelineRunner,
    voiceprintManager,
    knowledgeSync,
    playbackServer,
    apiClient,
    confirmPushTodosFn,
    pushMeetingTodosFn,
    clearMeetingTodoDrafts,
    todoLookalikes,
    cancelTodoDraftFn,
    paths,
  } = deps;

  if (!accounts) {
    throw new TypeError('createEchoMindRemoteHandlers 需要 deps.accounts。');
  }

  const guard = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      throw wrapError(error);
    }
  };

  const unwrapBackend = (res) => {
    if (!res.ok) {
      throw new EchoMindRemoteError('UNAUTHORIZED', res.authRequired.message);
    }
    return res.value;
  };

  /** 流水线在跑（含启动阶段）、在等语音模型下载后续跑，或正在推送飞书任务。 */
  const isMeetingBusy = (meetingId) => {
    if (typeof pipelineRunner?.isBusy === 'function') return pipelineRunner.isBusy(meetingId);
    if (pipelineRunner?.isRunning?.(meetingId) || pipelineRunner?.isPushing?.(meetingId)) return true;
    const job = pipelineRunner?.getJob?.(meetingId);
    return Boolean(job && !job.error);
  };

  const requireNotRunning = (meetingId, deleting = false) => {
    try {
      if (captureManager?.getSnapshot?.()?.meetingId === meetingId) {
        throw new EchoMindRemoteError('RECORDING_ACTIVE', '正在录音，请先结束录音。');
      }
      pipelineRunner?.assertNotRecording?.(meetingId);
    } catch (error) {
      if (!deleting || error.code !== 'RECORDING_ACTIVE') throw error;
      throw new EchoMindRemoteError('RECORDING_ACTIVE', '正在录音，请先结束录音后再删除。');
    }
    if (pipelineRunner?.isRunning?.(meetingId) || pipelineRunner?.isPushing?.(meetingId)) {
      throw new EchoMindRemoteError('MEETING_BUSY', deleting
        ? '这场会议正在处理或推送待办，请等完成后再删除。'
        : '这场会议正在处理或推送待办，请等完成后再操作。');
    }
  };

  /**
   * 纪要人工修订过时，重新生成要用户在界面上确认过（overwriteEdits === true），而且确认的是现在这一版修订
   * （baseRevision 是确认框打开时的纪要版本）：确认之后纪要又被改过，就得重新确认。
   */
  const requireOverwriteConsent = (meetingId, overwriteEdits, baseRevision) => {
    const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: false });
    if (!meeting?.minutes?.editedAt && !meeting?.todosEditedAt) return;
    if (overwriteEdits === true && baseRevision === manualEditsRevision(meeting)) return;
    throw new EchoMindRemoteError('MINUTES_EDITED', '这场会议的纪要或待办人工修订过，重新生成会覆盖这些修订。');
  };

  const editableTodoMeeting = (meetingId) => {
    const current = meetingStore.getMeeting(meetingId, { includeTranscript: false });
    if (!current) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
    if (current.pendingProcess || current.status === 'recording' || current.status === 'transcribing'
      || String(current.status || '').startsWith('waiting_')) {
      throw new EchoMindRemoteError('MEETING_BUSY', '会议正在录音或等待自动处理，请等处理完成后再编辑待办。');
    }
    if (isMeetingBusy(meetingId)) {
      throw new EchoMindRemoteError('MEETING_BUSY', '这场会议正在处理（或在等语音模型下载、正在推送待办），等处理完再修改待办。');
    }
    requireNotRunning(meetingId);
    return current;
  };

  // 通讯录请求前后都核对账户，落盘前再次检查会议与流水线。
  const requireMembership = (meeting, owner, people, ids) => {
    const active = accounts.currentOwner?.();
    if (!owner || !matchesOwner(meeting, active) || active.accountId !== owner.accountId
      || active.serverOrigin !== owner.serverOrigin) {
      throw new EchoMindRemoteError('ACCOUNT_MISMATCH', '请切换回会议所属账户后再关联通讯录成员。');
    }
    if (ids) {
      const members = new Set(people.filter((p) => p?.id && !p.external).map((p) => p.id));
      if (ids.some((id) => !members.has(id))) {
        throw new EchoMindRemoteError('INVALID_REQUEST', '所选负责人不在当前账户的通讯录中，请刷新通讯录后重新选择。');
      }
    }
  };

  /** 覆盖许可连同确认时的纪要版本交给流水线，等模型下载后续跑时再核对一次。 */
  const consentOpts = (overwriteEdits, baseRevision) => (
    overwriteEdits === true
      ? { overwriteEdits: true, ...(typeof baseRevision === 'string' && baseRevision ? { consentRevision: baseRevision } : {}) }
      : { overwriteEdits: false }
  );

  return {
    getState() {
      return guard(() => accounts.getState());
    },
    saveSettings(patch) {
      return guard(() => accounts.saveSettings(patch));
    },
    testConnection(serverUrl, joinCode, signal) {
      return guard(() => accounts.testConnection(serverUrl, joinCode, signal));
    },
    startAuthorization(joinCode, signal) {
      return guard(() => accounts.startAuthorization({ joinCode }, signal));
    },
    pollAuthorization(requestId) {
      return guard(() => accounts.pollAuthorization(requestId));
    },
    cancelAuthorization(requestId) {
      return guard(() => accounts.cancelAuthorization(requestId));
    },
    setActiveAccount(accountId) {
      return guard(() => accounts.setActiveAccount(accountId));
    },
    disconnectAccount(accountId) {
      return guard(() => accounts.disconnectAccount(accountId));
    },

    getRuntimeStatus(signal) {
      return guard(async () => {
        const binaries = binaryManager.getStatus();
        let models = null;
        let modelsError = null;
        let permissions = null;
        let permissionsError = null;
        if (binaries.transcribe.ready) {
          try {
            models = await transcriberManager.checkModels(signal);
          } catch (error) {
            modelsError = safeErrorMessage(error, '无法检查语音模型，请重新安装转写组件。');
          }
        }
        if (binaries.capture.ready) {
          try {
            permissions = await captureManager.checkPermissions(signal);
          } catch (error) {
            permissionsError = safeErrorMessage(error, '无法检查录音权限，请检查录音组件。');
          }
        }
        const entry = (label, ok, reason) => ({ label, ok: Boolean(ok), reason: ok ? null : reason });
        let account;
        try {
          const active = await accounts.getActiveBackend();
          account = entry('飞书账户', active.ok && !active.account.feishuAuthExpired,
            active.authRequired?.message || '请重新连接飞书账户。');
        } catch (error) {
          account = entry('飞书账户', false, safeErrorMessage(error, '读取账户失败。'));
        }
        const permission = (key, label) => {
          const state = permissions?.[key];
          const ok = state === 'granted' || state === 'not_required' || state === 'notRequired' ||
            (key === 'systemAudio' && binaries.platform?.startsWith('win32-'));
          return entry(label, ok, permissionsError || (!binaries.capture.ready ? '请先安装录音组件。' : '请允许' + label + '权限。'));
        };
        return {
          binaries, models, modelsError,
          modelDownload: transcriberManager.getDownloadProgress(),
          permissions, permissionsError,
          readiness: {
            account,
            binaries: entry('本机组件', binaries.ready, binaries.supported ? '请安装缺少的本机组件。' : '当前平台暂不支持。'),
            models: entry('语音模型', models?.ready === true, modelsError || (binaries.transcribe.ready ? '请下载语音模型。' : '请先安装转写组件。')),
            microphone: permission('microphone', '麦克风'),
            systemAudio: permission('systemAudio', '系统录音'),
          },
          dataRoot: paths.dataRoot,
          recordingsDir: paths.resolveRecordingsDir(),
          meetingsCount: meetingStore.countMeetings(),
        };
      });
    },

    installBinaries(mirrorUrl, force, signal) {
      return guard(async () => {
        if (typeof mirrorUrl === 'string' && mirrorUrl.trim()) await accounts.saveSettings({ binaryMirrorUrl: mirrorUrl });
        const status = await binaryManager.installMissing({ mirrorUrl, force: Boolean(force), signal });
        const resumedMeetingIds = await pipelineRunner.resumeWaitingJobs('binary');
        return { ...status, resumedMeetingIds };
      });
    },

    downloadModels(modelMirrorUrl, signal) {
      return guard(async () => {
        if (typeof modelMirrorUrl === 'string' && modelMirrorUrl.trim()) await accounts.saveSettings({ modelMirrorUrl });
        let res = await transcriberManager.downloadModels({ signal });
        if (res?.ready !== true) res = await transcriberManager.checkModels(signal);
        if (res?.ready !== true) throw new ApiError('语音模型尚未下载完整，请重试。', { code: 'MODELS_INCOMPLETE' });
        const resumedMeetingIds = await pipelineRunner.resumeWaitingJobs('models');
        return { ...res, resumedMeetingIds };
      });
    },

    checkPermissions(signal) {
      return guard(() => captureManager.checkPermissions(signal));
    },

    requestPermission(kind, signal) {
      return guard(() => captureManager.requestPermission(kind, signal));
    },

    openPrivacySettings(kind) {
      return guard(() => captureManager.openPrivacySettings(kind));
    },

    detectMeetings(signal) {
      return guard(() => captureManager.detectMeetings(signal));
    },

    getLiveSnapshot() {
      return guard(async () => ({
        recording: captureManager.getSnapshot(),
        jobs: pipelineRunner.listJobs(),
        modelDownload: transcriberManager.getDownloadProgress(),
        binaryInstall: binaryManager.getStatus().installProgress,
      }));
    },

    startRecording(options, signal) {
      return guard(() => captureManager.startRecording({ ...(options && typeof options === 'object' ? options : {}), signal }));
    },

    controlRecording(command, meetingId) {
      return guard(() => {
        if (meetingId != null && captureManager.getSnapshot()?.meetingId !== meetingId) {
          throw new EchoMindRemoteError('RECORDING_CHANGED', '当前录音已切换或已结束，请刷新后再操作。');
        }
        return captureManager.sendCommand(command);
      });
    },

    listMeetings(query) {
      return guard(() => {
        const res = meetingStore.listMeetings(query && typeof query === 'object' ? query : {});
        return {
          total: res.total,
          meetings: res.meetings.map((m) => ({
            id: m.id,
            title: m.title,
            source: m.source,
            startedAt: m.startedAt,
            durationMs: m.durationMs || 0,
            status: m.status,
            pendingReason: m.pendingProcess?.reason || null,
            ownerAccountId: m.owner?.accountId || null,
            todosCount: Array.isArray(m.todos) ? m.todos.length : 0,
            hasMinutes: Boolean(m.minutes),
            hasAudio: meetingStore.hasLocalAudio(m.id),
            knowledgeOff: Boolean(m.knowledge?.off),
          })),
        };
      });
    },

    getMeetingDetail(meetingId) {
      return guard(() => {
        const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: true });
        if (!meeting) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        const knowledgeStatus = knowledgeSync ? knowledgeSync.getStatus(meetingId) : {};
        return {
          meeting: {
            id: meeting.id,
            title: meeting.title,
            source: meeting.source,
            startedAt: meeting.startedAt,
            durationMs: meeting.durationMs || 0,
            status: meeting.status,
            pendingReason: meeting.pendingProcess?.reason || null,
            ownerAccountId: meeting.owner?.accountId || null,
            recorderId: meeting.recorderId || '',
            participantIds: meeting.participantIds || [],
            minutes: meeting.minutes || null,
            minutesRevision: manualEditsRevision(meeting),
            todosEditedAt: meeting.todosEditedAt || null,
            todos: meeting.todos || [],
            todoLookalikes: todoLookalikes?.(meeting.todos) || {},
            todosRevision: todosRevision(meeting.todos),
            knowledge: meeting.knowledge || { off: false },
            scene: meeting.transcript?.scene || 'online',
            speakers: meeting.transcript?.speakers || [],
            // 纪要出处、重点标记和说话人列表都属于这一版逐字稿；前端拿它和逐字稿分页的版本比对。
            transcriptRevision: transcriptRevision(meeting.transcript),
            segmentsCount: Array.isArray(meeting.transcript?.segments) ? meeting.transcript.segments.length : 0,
            hasAudio: meetingStore.hasLocalAudio(meetingId),
            marks: describeMarks(meeting).map((m) => ({ atMs: m.atMs, segmentId: m.segmentId })),
          },
          job: pipelineRunner.getJob(meetingId),
          knowledgeStatus,
        };
      });
    },

    deleteMeeting(meetingId, signal) {
      return guard(async () => {
        const current = meetingStore.getMeeting(meetingId, { includeTranscript: false });
        if (!current) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        requireNotRunning(meetingId, true);
        // 撤回前先检查目录，实际删除时仓储会重新校验。等待下载或失败的任务可以删除。
        const finishDeletion = meetingStore.beginDeletion?.(meetingId);
        let release, result;
        try {
          release = pipelineRunner?.beginPush?.(meetingId);
          result = await knowledgeSync?.withdrawBeforeDelete?.(meetingId, signal);
          pipelineRunner?.dismissJob?.(meetingId);
          clearMeetingTodoDrafts?.(meetingId);
          voiceprintManager?.clearMeetingPending?.(meetingId);
          if (!meetingStore.deleteMeeting(meetingId)) {
            throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
          }
          return { ok: true, meetingId, ...(result?.warning ? { warning: result.warning } : {}) };
        } catch (error) {
          if (result?.withdrawn) {
            const surviving = meetingStore.getMeeting(meetingId, { includeTranscript: false });
            if (surviving?.knowledge?.sentHash) {
              const { sentHash, ...knowledge } = surviving.knowledge;
              meetingStore.patchMeeting(meetingId, { knowledge });
            }
          }
          throw error;
        } finally {
          finishDeletion?.();
          release?.();
        }
      });
    },

    getTranscriptPage(meetingId, offset, limit, speakerId, keyword, aroundSegmentId) {
      return guard(() => {
        const page = meetingStore.getTranscriptPage(meetingId, { offset, limit, speakerId, keyword, aroundSegmentId });
        if (!page) throw new EchoMindRemoteError('NOT_FOUND', '该会议还没有本地逐字稿。');
        return page;
      });
    },

    updateMeetingMinutes(meetingId, minutes, baseRevision) {
      return guard(async () => {
        if (isMeetingBusy(meetingId)) {
          throw new EchoMindRemoteError(
            'MEETING_BUSY',
            '这场会议正在处理（或在等语音模型下载、正在推送待办），等处理完再修改纪要。',
          );
        }
        // 必须带打开编辑器时的纪要版本，旧草稿才不会盖掉别处后来保存的修订。
        if (typeof baseRevision !== 'string' || !baseRevision) {
          throw new EchoMindRemoteError('INVALID_REQUEST', '缺少纪要版本号，请刷新会议详情后再修改。');
        }
        const saved = meetingStore.updateMinutes(meetingId, minutes, baseRevision);
        if (!saved) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        if (knowledgeSync) knowledgeSync.scheduleSync(meetingId);
        return {
          meetingId,
          title: saved.title,
          minutes: saved.minutes,
          minutesRevision: manualEditsRevision(saved),
        };
      });
    },

    updateMeetingTodos(meetingId, todos, baseRevision, signal) {
      return guard(async () => {
        const current = editableTodoMeeting(meetingId);
        if (typeof baseRevision !== 'string' || !baseRevision.trim()) {
          throw new EchoMindRemoteError('INVALID_REQUEST', '缺少待办版本号，请刷新会议详情后再修改。');
        }
        const existing = new Map((current.todos || []).map((t) => [t.id, t]));
        const assignments = (Array.isArray(todos) ? todos : []).filter((t) => {
          if (!t?.ownerPersonId) return false;
          const old = existing.get(t.id);
          if (t.external === true || (t.external === undefined && old?.external)) return false;
          return old?.external === true || t.ownerPersonId !== old?.ownerPersonId;
        });
        if (assignments.length) {
          const currentOwner = accounts.currentOwner?.();
          requireMembership(current, currentOwner);
          const people = await pipelineRunner.loadDirectory(false, signal, currentOwner);
          requireMembership(editableTodoMeeting(meetingId), currentOwner, people, assignments.map((t) => t.ownerPersonId));
        }
        const saved = meetingStore.updateTodos(meetingId, todos, baseRevision);
        if (!saved) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        if (knowledgeSync) knowledgeSync.scheduleSync(meetingId);
        return {
          title: saved.title, minutes: saved.minutes || null, todoLookalikes: todoLookalikes?.(saved.todos) || {},
          meetingId, todos: saved.todos, todosRevision: todosRevision(saved.todos), status: saved.status,
          todosEditedAt: saved.todosEditedAt, minutesRevision: manualEditsRevision(saved),
        };
      });
    },

    pushMeetingTodos(meetingId, todoIds, baseRevision, expectedAccountId, signal) {
      return guard(() => {
        editableTodoMeeting(meetingId);
        if (typeof pushMeetingTodosFn !== 'function') {
          throw new EchoMindRemoteError('NOT_CONFIGURED', '待办推送服务未初始化。');
        }
        return pushMeetingTodosFn({ meetingId, todoIds, baseRevision, expectedAccountId, signal });
      });
    },

    getPlaybackInfo(meetingId) {
      return guard(() => playbackServer.getPlaybackInfo(meetingId));
    },

    getAudioSlice(meetingId, startMs, durationMs) {
      return guard(() => playbackServer.getAudioSlice(meetingId, startMs, durationMs));
    },

    listDirectory(refresh, signal) {
      return guard(async () => {
        const people = await pipelineRunner.loadDirectory(Boolean(refresh), signal);
        return { people };
      });
    },

    renameSpeaker(meetingId, speakerId, personId, label, rememberVoice, revision, signal) {
      return guard(async () => {
        // 生成纪要时按当时的说话人认定待办负责人：处理中改名会让逐字稿和待办负责人对不上。
        if (pipelineRunner?.isRunning?.(meetingId) || pipelineRunner?.isPushing?.(meetingId)) {
          throw new EchoMindRemoteError('MEETING_BUSY', '这场会议正在处理，请等处理完再修改说话人。');
        }
        // 说话人编号只在同一版逐字稿里有意义：命名表单打开后重新分离过，同一个编号可能已经是另一个人。
        if (typeof revision !== 'string' || !revision) {
          throw new EchoMindRemoteError('INVALID_REQUEST', '缺少逐字稿版本号，请刷新会议详情后再命名。');
        }
        const readSpeakerMeeting = () => {
          const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: true });
          if (!meeting) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
          if (revision !== transcriptRevision(meeting.transcript)) {
            throw new EchoMindRemoteError('TRANSCRIPT_CHANGED', '逐字稿已经更新（可能重新区分过说话人），说话人编号可能变了，请重新选择要命名的说话人。');
          }
          return meeting;
        };
        let current = readSpeakerMeeting();
        const currentOwner = accounts.currentOwner?.();
        const accountKey = directoryCacheKey(currentOwner);
        const cached = accountKey && matchesOwner(current, currentOwner)
          ? meetingStore.loadDirectoryCache?.({ allowStale: true, accountKey })?.people || [] : [];
        let people = cached;
        if (personId) {
          requireMembership(current, currentOwner);
          people = await pipelineRunner.loadDirectory(false, signal, currentOwner);
          requireNotRunning(meetingId);
          current = readSpeakerMeeting();
          requireMembership(current, currentOwner, people, [personId]);
        }
        const speakers = current.transcript?.speakers || [];
        const previous = speakers.find((sp) => sp.id === speakerId);
        const names = new Map([...people, ...cached].map((p) => [p.id, p.name]));
        const oldPersonName = names.get(previous?.personId);
        const otherIds = new Set(speakers.filter((sp) => sp.id !== speakerId && sp.personId).map((sp) => sp.personId));
        const otherPersonNames = [...cached, ...people].filter((p) => otherIds.has(p.id)).map((p) => p.name);
        const updated = meetingStore.renameSpeaker(meetingId, speakerId, {
          personId: personId || null,
          label: label || '',
          oldPersonName, otherPersonNames,
          source: 'manual',
        });
        if (!updated) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议或说话人。');
        if (updated.minutes) knowledgeSync?.scheduleSync(meetingId);
        const renamed = {
          meetingId, speakers: updated.transcript?.speakers || [], voiceprint: null,
          title: updated.title, minutes: updated.minutes || null, todos: updated.todos || [],
          todoLookalikes: todoLookalikes?.(updated.todos) || {}, todosEditedAt: updated.todosEditedAt || null,
          todosRevision: todosRevision(updated.todos), minutesRevision: manualEditsRevision(updated),
        };
        if (rememberVoice && personId && voiceprintManager) {
          try {
            const owner = updated.owner || currentOwner;
            const remember = () => voiceprintManager.rememberSpeakerVoice(
              { meetingId, speakerId, openId: personId, meetingTitle: updated.title, revision }, signal,
            );
            const res = await (accounts.withOwner ? accounts.withOwner(owner, remember) : remember());
            if (!res.ok) throw new ApiError(res.authRequired.message);
            renamed.voiceprint = res.value;
          } catch (error) {
            return { ...renamed, voiceprintWarning: safeErrorMessage(error, '说话人名称已保存，声纹保存失败，请重试。') };
          }
        }
        return renamed;
      });
    },

    rediarizeMeeting(meetingId, scene, speakers, overwriteEdits, baseRevision, signal) {
      return guard(async () => {
        requireNotRunning(meetingId);
        requireOverwriteConsent(meetingId, overwriteEdits, baseRevision);
        void pipelineRunner
          .rediarize(meetingId, { scene, speakers: speakers || undefined }, { signal, ...consentOpts(overwriteEdits, baseRevision) })
          .catch(() => {});
        return { ok: true, meetingId, job: pipelineRunner.getJob(meetingId) };
      });
    },

    regenerateMinutes(meetingId, overwriteEdits, baseRevision, signal) {
      return guard(async () => {
        requireNotRunning(meetingId);
        // 没有逐字稿、或在等语音模型下载（不能顶掉排队的转写）时直接报错，不在后台静默失败。
        if (typeof pipelineRunner?.assertCanRegenerate === 'function') pipelineRunner.assertCanRegenerate(meetingId);
        requireOverwriteConsent(meetingId, overwriteEdits, baseRevision);
        void pipelineRunner.regenerateMinutes(meetingId, { signal, ...consentOpts(overwriteEdits, baseRevision) }).catch(() => {});
        return { ok: true, meetingId, job: pipelineRunner.getJob(meetingId) };
      });
    },

    retryMeeting(meetingId, overwriteEdits, baseRevision, signal) {
      return guard(async () => {
        requireNotRunning(meetingId);
        const meeting = meetingStore.getMeeting(meetingId, { includeTranscript: false });
        if (!meeting) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        requireOverwriteConsent(meetingId, overwriteEdits, baseRevision);
        void pipelineRunner.retry(meetingId, { signal, ...consentOpts(overwriteEdits, baseRevision) }).catch(() => {});
        return { ok: true, meetingId, job: pipelineRunner.getJob(meetingId) };
      });
    },

    dismissJob(meetingId) {
      return guard(async () => ({
        ok: true,
        meetingId,
        dismissed: Boolean(pipelineRunner.dismissJob?.(meetingId)),
      }));
    },

    confirmPushTodos(draftId, editedTodos, signal) {
      return guard(async () => {
        if (typeof draftId !== 'string' || !draftId) {
          throw new EchoMindRemoteError('INVALID_REQUEST', '缺少待办推送草稿标识。');
        }
        if (typeof confirmPushTodosFn !== 'function') {
          throw new EchoMindRemoteError('NOT_CONFIGURED', '待办推送服务未初始化。');
        }
        return confirmPushTodosFn({ draftId, editedTodos, signal });
      });
    },

    cancelTodoDraft(draftId) {
      return guard(async () => {
        if (typeof draftId !== 'string' || !draftId) {
          throw new EchoMindRemoteError('INVALID_REQUEST', '缺少待办推送草稿标识。');
        }
        if (typeof cancelTodoDraftFn !== 'function') {
          throw new EchoMindRemoteError('NOT_CONFIGURED', '待办取消服务未初始化。');
        }
        return cancelTodoDraftFn({ draftId });
      });
    },

    setKnowledgeSync(meetingId, enabled, signal) {
      return guard(async () => {
        const st = await knowledgeSync.setOff(meetingId, !enabled, signal);
        if (!st) throw new EchoMindRemoteError('NOT_FOUND', '找不到指定的会议记录。');
        return st;
      });
    },

    refreshKnowledgeStatus(meetingId) {
      return guard(() => knowledgeSync.refreshStatus(meetingId));
    },

    listVoiceprints(signal) {
      return guard(async () => {
        const raw = unwrapBackend(await voiceprintManager.listVoiceprints(signal));
        const list = Array.isArray(raw?.voiceprints) ? raw.voiceprints : [];
        let people = [];
        try {
          people = await pipelineRunner.loadDirectory(false, signal);
        } catch {
          people = [];
        }
        const byOpenId = new Map();
        for (const p of people) {
          if (p?.id) byOpenId.set(p.id, p);
          if (p?.feishuOpenId) byOpenId.set(p.feishuOpenId, p);
        }
        const state = await accounts.getState();
        const meOpenId = state?.activeAccount?.openId || '';
        const voiceprints = list.map((vp) => {
          const person = byOpenId.get(vp.openId) || null;
          return {
            ...vp,
            name: person?.name || '',
            department: person?.department || '',
            title: person?.title || '',
            isSelf: Boolean(meOpenId && vp.openId === meOpenId),
          };
        });
        const colleagues = people
          .filter((p) => p && !p.external && p.id)
          .map((p) => ({
            id: p.id,
            name: p.name || p.id,
            department: p.department || '',
            title: p.title || '',
            isSelf: Boolean(meOpenId && p.id === meOpenId),
          }));
        return { voiceprints, colleagues };
      });
    },

    askVoiceprintConsent(openId, meetingTitle, signal) {
      return guard(async () => unwrapBackend(await voiceprintManager.askConsent(openId, meetingTitle, signal)));
    },

    deleteVoiceprint(openId, signal) {
      return guard(async () => unwrapBackend(await voiceprintManager.deleteVoiceprint(openId, signal)));
    },

    listCompanies(signal) {
      return guard(async () => unwrapBackend(await accounts.runBackend((cfg) => apiClient.listCompanies(cfg, { signal }))));
    },

    addCompany(appId, appSecret, signal) {
      return guard(async () =>
        unwrapBackend(await accounts.runBackend((cfg) => apiClient.addCompany(cfg, { appId, appSecret }, { signal }))),
      );
    },

    checkCompany(companyId, signal) {
      return guard(async () =>
        unwrapBackend(await accounts.runBackend((cfg) => apiClient.checkCompany(cfg, companyId, { signal }))),
      );
    },

    replaceCompanySecret(companyId, appSecret, signal) {
      return guard(async () =>
        unwrapBackend(
          await accounts.runBackend((cfg) => apiClient.replaceCompanySecret(cfg, companyId, appSecret, { signal })),
        ),
      );
    },

    toggleCompany(companyId, enabled, signal) {
      return guard(async () =>
        unwrapBackend(
          await accounts.runBackend((cfg) => apiClient.toggleCompany(cfg, companyId, Boolean(enabled), { signal })),
        ),
      );
    },
  };
}

/**
 * 宿主提供 @deepseek-ai/dsh-typert-protocol 时注册 TypertRemoteService（"echomind"）。
 */
export function registerEchoMindRemote(ctx, deps = {}) {
  const { TypertRemoteService, Remote, RemoteError } = deps;
  const handlers = createEchoMindRemoteHandlers(deps);

  if (!TypertRemoteService || !Remote || !RemoteError || typeof ctx?.plugin !== 'function') {
    return { serviceClass: null, handlers };
  }

  const toRemoteError = (error) => {
    const safe = wrapError(error);
    return new RemoteError(safe.code, safe.message, {});
  };

  const initializers = [];
  class EchoMindService extends TypertRemoteService {
    constructor(serviceCtx) {
      super(serviceCtx, REMOTE_SERVICE_NAME);
      for (const init of initializers) init.call(this);
    }

    // RPC 方法形参名即 args 键名；严禁使用默认值、解构或剩余参数，最后一个形参命名 signal。
    async getState(signal) { try { return await handlers.getState(); } catch (e) { throw toRemoteError(e); } }
    async saveSettings(patch, signal) { try { return await handlers.saveSettings(patch); } catch (e) { throw toRemoteError(e); } }
    async testConnection(serverUrl, joinCode, signal) { try { return await handlers.testConnection(serverUrl, joinCode, signal); } catch (e) { throw toRemoteError(e); } }
    async startAuthorization(joinCode, signal) { try { return await handlers.startAuthorization(joinCode, signal); } catch (e) { throw toRemoteError(e); } }
    async pollAuthorization(requestId, signal) { try { return await handlers.pollAuthorization(requestId); } catch (e) { throw toRemoteError(e); } }
    async cancelAuthorization(requestId, signal) { try { return await handlers.cancelAuthorization(requestId); } catch (e) { throw toRemoteError(e); } }
    async setActiveAccount(accountId, signal) { try { return await handlers.setActiveAccount(accountId); } catch (e) { throw toRemoteError(e); } }
    async disconnectAccount(accountId, signal) { try { return await handlers.disconnectAccount(accountId); } catch (e) { throw toRemoteError(e); } }

    async getRuntimeStatus(signal) { try { return await handlers.getRuntimeStatus(signal); } catch (e) { throw toRemoteError(e); } }
    async installBinaries(mirrorUrl, force, signal) { try { return await handlers.installBinaries(mirrorUrl, force, signal); } catch (e) { throw toRemoteError(e); } }
    async downloadModels(modelMirrorUrl, signal) { try { return await handlers.downloadModels(modelMirrorUrl, signal); } catch (e) { throw toRemoteError(e); } }
    async checkPermissions(signal) { try { return await handlers.checkPermissions(signal); } catch (e) { throw toRemoteError(e); } }
    async requestPermission(kind, signal) { try { return await handlers.requestPermission(kind, signal); } catch (e) { throw toRemoteError(e); } }
    async openPrivacySettings(kind, signal) { try { return await handlers.openPrivacySettings(kind); } catch (e) { throw toRemoteError(e); } }
    async detectMeetings(signal) { try { return await handlers.detectMeetings(signal); } catch (e) { throw toRemoteError(e); } }

    async getLiveSnapshot(signal) { try { return await handlers.getLiveSnapshot(); } catch (e) { throw toRemoteError(e); } }
    async startRecording(options, signal) { try { return await handlers.startRecording(options, signal); } catch (e) { throw toRemoteError(e); } }
    async controlRecording(command, meetingId, signal) { try { return await handlers.controlRecording(command, meetingId); } catch (e) { throw toRemoteError(e); } }

    async listMeetings(query, signal) { try { return await handlers.listMeetings(query); } catch (e) { throw toRemoteError(e); } }
    async getMeetingDetail(meetingId, signal) { try { return await handlers.getMeetingDetail(meetingId); } catch (e) { throw toRemoteError(e); } }
    async deleteMeeting(meetingId, signal) { try { return await handlers.deleteMeeting(meetingId, signal); } catch (e) { throw toRemoteError(e); } }
    async getTranscriptPage(meetingId, offset, limit, speakerId, keyword, aroundSegmentId, signal) { try { return await handlers.getTranscriptPage(meetingId, offset, limit, speakerId, keyword, aroundSegmentId); } catch (e) { throw toRemoteError(e); } }
    async updateMeetingMinutes(meetingId, minutes, baseRevision, signal) { try { return await handlers.updateMeetingMinutes(meetingId, minutes, baseRevision); } catch (e) { throw toRemoteError(e); } }
    async updateMeetingTodos(meetingId, todos, baseRevision, signal) { try { return await handlers.updateMeetingTodos(meetingId, todos, baseRevision, signal); } catch (e) { throw toRemoteError(e); } }
    async pushMeetingTodos(meetingId, todoIds, baseRevision, expectedAccountId, signal) { try { return await handlers.pushMeetingTodos(meetingId, todoIds, baseRevision, expectedAccountId, signal); } catch (e) { throw toRemoteError(e); } }
    async getPlaybackInfo(meetingId, signal) { try { return await handlers.getPlaybackInfo(meetingId); } catch (e) { throw toRemoteError(e); } }
    async getAudioSlice(meetingId, startMs, durationMs, signal) { try { return await handlers.getAudioSlice(meetingId, startMs, durationMs); } catch (e) { throw toRemoteError(e); } }
    async listDirectory(refresh, signal) { try { return await handlers.listDirectory(refresh, signal); } catch (e) { throw toRemoteError(e); } }
    async renameSpeaker(meetingId, speakerId, personId, label, rememberVoice, revision, signal) { try { return await handlers.renameSpeaker(meetingId, speakerId, personId, label, rememberVoice, revision, signal); } catch (e) { throw toRemoteError(e); } }
    async rediarizeMeeting(meetingId, scene, speakers, overwriteEdits, baseRevision, signal) { try { return await handlers.rediarizeMeeting(meetingId, scene, speakers, overwriteEdits, baseRevision, signal); } catch (e) { throw toRemoteError(e); } }
    async regenerateMinutes(meetingId, overwriteEdits, baseRevision, signal) { try { return await handlers.regenerateMinutes(meetingId, overwriteEdits, baseRevision, signal); } catch (e) { throw toRemoteError(e); } }
    async retryMeeting(meetingId, overwriteEdits, baseRevision, signal) { try { return await handlers.retryMeeting(meetingId, overwriteEdits, baseRevision, signal); } catch (e) { throw toRemoteError(e); } }
    async dismissJob(meetingId, signal) { try { return await handlers.dismissJob(meetingId); } catch (e) { throw toRemoteError(e); } }

    async confirmPushTodos(draftId, editedTodos, signal) { try { return await handlers.confirmPushTodos(draftId, editedTodos, signal); } catch (e) { throw toRemoteError(e); } }
    async cancelTodoDraft(draftId, signal) { try { return await handlers.cancelTodoDraft(draftId); } catch (e) { throw toRemoteError(e); } }
    async setKnowledgeSync(meetingId, enabled, signal) { try { return await handlers.setKnowledgeSync(meetingId, enabled, signal); } catch (e) { throw toRemoteError(e); } }
    async refreshKnowledgeStatus(meetingId, signal) { try { return await handlers.refreshKnowledgeStatus(meetingId); } catch (e) { throw toRemoteError(e); } }

    async listVoiceprints(signal) { try { return await handlers.listVoiceprints(signal); } catch (e) { throw toRemoteError(e); } }
    async askVoiceprintConsent(openId, meetingTitle, signal) { try { return await handlers.askVoiceprintConsent(openId, meetingTitle, signal); } catch (e) { throw toRemoteError(e); } }
    async deleteVoiceprint(openId, signal) { try { return await handlers.deleteVoiceprint(openId, signal); } catch (e) { throw toRemoteError(e); } }

    async listCompanies(signal) { try { return await handlers.listCompanies(signal); } catch (e) { throw toRemoteError(e); } }
    async addCompany(appId, appSecret, signal) { try { return await handlers.addCompany(appId, appSecret, signal); } catch (e) { throw toRemoteError(e); } }
    async checkCompany(companyId, signal) { try { return await handlers.checkCompany(companyId, signal); } catch (e) { throw toRemoteError(e); } }
    async replaceCompanySecret(companyId, appSecret, signal) { try { return await handlers.replaceCompanySecret(companyId, appSecret, signal); } catch (e) { throw toRemoteError(e); } }
    async toggleCompany(companyId, enabled, signal) { try { return await handlers.toggleCompany(companyId, enabled, signal); } catch (e) { throw toRemoteError(e); } }
  }

  // 无选项方法直接以二元装饰器调用 Remote(method, context)，严禁传 Remote({})。
  for (const methodName of RPC_METHOD_NAMES) {
    Remote(EchoMindService.prototype[methodName], {
      kind: 'method',
      name: methodName,
      static: false,
      private: false,
      addInitializer(init) {
        initializers.push(init);
      },
    });
  }

  ctx.plugin(EchoMindService);
  return { serviceClass: EchoMindService, handlers };
}

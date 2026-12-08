// Kaneo REST API 客户端（零外部依赖，纯原生 fetch）。
// 仅调用业务与认证接口，禁止访问 /api/admin/** 管理端路径；对外错误统一返回固定安全文案。

export const DEFAULT_TIMEOUT_MS = 15_000;
export const TASK_PRIORITIES = Object.freeze(['no-priority', 'low', 'medium', 'high', 'urgent']);
export const KANEO_DEVICE_CLIENT_ID = 'kaneo-mcp';

const ADMIN_PATH_PATTERN = /^\/api\/admin(?:\/|$)/iu;

export class ApiError extends Error {
  constructor(message, { status = null, code = 'API_ERROR' } = {}) {
    super(message || '请求 Kaneo 失败，请稍后重试。');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function safeErrorMessage(error, fallback = '操作失败，请稍后重试。') {
  if (error instanceof ApiError && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

export function normalizeServerUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ApiError('服务器地址不能为空。', { code: 'INVALID_URL' });
  }
  const cleaned = raw.trim().replace(/\/+$/u, '').replace(/\/api$/iu, '');
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new ApiError('服务器地址格式不正确，需要以 http:// 或 https:// 开头。', { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ApiError('服务器地址需要以 http:// 或 https:// 开头。', { code: 'INVALID_URL' });
  }
  if (parsed.username || parsed.password) {
    throw new ApiError('服务器地址不能包含账号或密码。', { code: 'INVALID_URL' });
  }
  const pathname = parsed.pathname.replace(/\/+$/u, '').replace(/\/api$/iu, '');
  return `${parsed.origin}${pathname}`;
}

export function isTaskPriority(value) {
  return TASK_PRIORITIES.includes(value);
}

/** 构造 PUT /api/task/:id 的完整请求体，保留未改动字段，防止全量 PUT 覆盖丢失。 */
export function buildFullTaskUpdateBody(existing, patch = {}) {
  const positionRaw = patch.position !== undefined ? patch.position : existing?.position;
  const position = typeof positionRaw === 'number' ? positionRaw : typeof positionRaw === 'string' ? Number(positionRaw) : Number.NaN;
  if (!Number.isFinite(position)) {
    throw new ApiError('无法更新任务：原任务缺少排序位置（position）。', { code: 'INVALID_STATE' });
  }
  const title = patch.title !== undefined ? patch.title : typeof existing?.title === 'string' ? existing.title : '';
  if (!title) {
    throw new ApiError('无法更新任务：缺少任务标题。', { code: 'INVALID_ARGUMENT' });
  }
  const description =
    patch.description !== undefined
      ? patch.description === null
        ? ''
        : String(patch.description)
      : existing?.description == null
        ? ''
        : String(existing.description);
  const status = patch.status !== undefined ? patch.status : typeof existing?.status === 'string' ? existing.status : '';
  if (!status) {
    throw new ApiError('无法更新任务：缺少任务状态。', { code: 'INVALID_STATE' });
  }
  const priority = patch.priority !== undefined ? patch.priority : typeof existing?.priority === 'string' ? existing.priority : 'no-priority';
  if (!isTaskPriority(priority)) {
    throw new ApiError(`优先级必须是 ${TASK_PRIORITIES.join('、')} 之一。`, { code: 'INVALID_ARGUMENT' });
  }
  const projectId = patch.projectId !== undefined ? patch.projectId : typeof existing?.projectId === 'string' ? existing.projectId : '';
  if (!projectId) {
    throw new ApiError('无法更新任务：缺少所属项目。', { code: 'INVALID_STATE' });
  }

  const formatDate = (value) => {
    if (value === null || value === undefined || value === '') return undefined;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
    if (typeof value === 'string') return value;
    return undefined;
  };

  const userId =
    patch.userId !== undefined
      ? patch.userId === null
        ? ''
        : String(patch.userId)
      : typeof existing?.userId === 'string'
        ? existing.userId
        : undefined;

  const startDate = formatDate(patch.startDate !== undefined ? patch.startDate : existing?.startDate);
  const dueDate = formatDate(patch.dueDate !== undefined ? patch.dueDate : existing?.dueDate);

  const body = { title, description, status, priority, projectId, position };
  if (startDate !== undefined) body.startDate = startDate;
  if (dueDate !== undefined) body.dueDate = dueDate;
  if (userId !== undefined) body.userId = userId;
  return body;
}

/** 构造 PUT /api/project/:id 的完整请求体，保留未改动字段，防止全量 PUT 覆盖丢失。 */
export function buildFullProjectUpdateBody(existing, patch = {}) {
  const name = patch.name !== undefined ? patch.name : typeof existing?.name === 'string' ? existing.name : '';
  if (!name) {
    throw new ApiError('无法更新项目：缺少项目名称。', { code: 'INVALID_ARGUMENT' });
  }
  const slug = patch.slug !== undefined ? patch.slug : typeof existing?.slug === 'string' ? existing.slug : '';
  if (!slug) {
    throw new ApiError('无法更新项目：缺少项目代号（slug）。', { code: 'INVALID_ARGUMENT' });
  }
  const icon =
    patch.icon !== undefined
      ? patch.icon
      : typeof existing?.icon === 'string' && existing.icon.trim()
        ? existing.icon.trim()
        : 'Layout';
  const description =
    patch.description !== undefined
      ? patch.description === null
        ? ''
        : String(patch.description)
      : existing?.description == null
        ? ''
        : String(existing.description);
  const isPublic =
    patch.isPublic !== undefined ? Boolean(patch.isPublic) : Boolean(existing?.isPublic);
  const body = { name, icon, slug, description, isPublic };
  const includeSubtasks =
    patch.includeSubtasks !== undefined
      ? patch.includeSubtasks
      : typeof existing?.includeSubtasks === 'boolean'
        ? existing.includeSubtasks
        : undefined;
  if (typeof includeSubtasks === 'boolean') body.includeSubtasks = includeSubtasks;
  return body;
}

function combineSignals(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

function mapHttpError(status) {
  if (status === 401) return new ApiError('Kaneo 授权已过期或无效，请重新连接账户。', { status, code: 'UNAUTHORIZED' });
  if (status === 403) return new ApiError('当前 Kaneo 账户没有执行这项操作的权限。', { status, code: 'FORBIDDEN' });
  if (status === 404) return new ApiError('在 Kaneo 里没有找到对应的项目、任务或资源。', { status, code: 'NOT_FOUND' });
  if (status === 409) return new ApiError('操作存在冲突（例如重复的标识或状态已变化），请刷新后重试。', { status, code: 'CONFLICT' });
  if (status === 429) return new ApiError('Kaneo 请求过于频繁，请稍后再试。', { status, code: 'RATE_LIMITED' });
  if (status === 400 || status === 422) return new ApiError('Kaneo 拒绝了这次请求参数，请检查字段值后重试。', { status, code: 'BAD_REQUEST' });
  if (status >= 500) return new ApiError('Kaneo 服务暂时不可用，请稍后重试。', { status, code: 'SERVER_ERROR' });
  return new ApiError(`Kaneo 返回了异常状态（HTTP ${status}），请稍后重试。`, { status, code: 'API_ERROR' });
}

export function createApiClient({ fetchImpl = globalThis.fetch } = {}) {
  async function requestRaw(serverUrl, path, { method = 'GET', token = null, body, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
    const base = normalizeServerUrl(serverUrl);
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    if (ADMIN_PATH_PATTERN.test(normalizedPath)) {
      throw new ApiError('插件不允许访问 Kaneo 系统管理接口。', { status: 403, code: 'FORBIDDEN_ADMIN_PATH' });
    }
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(`${base}${normalizedPath}`, {
        method,
        headers,
        body: payload,
        signal: combineSignals(signal, timeoutMs),
      });
    } catch (error) {
      if (signal?.aborted) throw new ApiError('请求已取消。', { code: 'ABORTED' });
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ApiError('连接 Kaneo 超时，请检查服务器地址和网络。', { code: 'TIMEOUT' });
      }
      throw new ApiError('无法连接到 Kaneo 服务器，请检查服务器地址是否可访问。', { code: 'NETWORK_ERROR' });
    }

    const text = await response.text().catch(() => '');
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    return { status: response.status, ok: response.ok, data: parsed };
  }

  async function requestJson(cfg, path, options = {}) {
    const res = await requestRaw(cfg.serverUrl, path, {
      ...options,
      token: cfg.token || null,
    });
    if (!res.ok) throw mapHttpError(res.status);
    return res.data;
  }

  return {
    async probeHealth(serverUrl, opts = {}) {
      const res = await requestRaw(serverUrl, '/api/health', { method: 'GET', timeoutMs: opts.timeoutMs ?? 8000, signal: opts.signal });
      if (!res.ok) {
        if (res.status === 404) throw new ApiError('目标地址不是有效的 Kaneo 服务（未找到 /api/health）。', { status: 404, code: 'NOT_KANEO' });
        throw mapHttpError(res.status);
      }
      return { ok: true, status: res.status };
    },

    async requestDeviceCode(serverUrl, clientId = KANEO_DEVICE_CLIENT_ID, opts = {}) {
      const res = await requestRaw(serverUrl, '/api/auth/device/code', {
        method: 'POST',
        body: { client_id: clientId },
        timeoutMs: opts.timeoutMs ?? 10_000,
        signal: opts.signal,
      });
      if (!res.ok) {
        if (res.status === 404) {
          throw new ApiError('该 Kaneo 服务器不支持浏览器设备授权，可以改用 API Key 连接。', { status: 404, code: 'DEVICE_AUTH_UNSUPPORTED' });
        }
        throw mapHttpError(res.status);
      }
      const data = res.data;
      if (!data || typeof data.device_code !== 'string' || typeof data.user_code !== 'string' || typeof data.verification_uri !== 'string') {
        throw new ApiError('Kaneo 返回的授权信息不完整，请重试。', { code: 'INVALID_RESPONSE' });
      }
      return data;
    },

    async pollDeviceToken(serverUrl, clientId = KANEO_DEVICE_CLIENT_ID, deviceCode, opts = {}) {
      const res = await requestRaw(serverUrl, '/api/auth/device/token', {
        method: 'POST',
        body: {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: deviceCode,
          client_id: clientId,
        },
        timeoutMs: opts.timeoutMs ?? 10_000,
        signal: opts.signal,
      });
      const data = res.data && typeof res.data === 'object' ? res.data : {};
      if (res.ok && typeof data.access_token === 'string' && data.access_token) {
        return { status: 'approved', accessToken: data.access_token };
      }
      if (data.error === 'authorization_pending') return { status: 'pending' };
      if (data.error === 'slow_down') return { status: 'slow_down' };
      if (data.error === 'access_denied') return { status: 'denied' };
      if (data.error === 'expired_token') return { status: 'expired' };
      throw mapHttpError(res.status);
    },

    async getCurrentUser(cfg, opts = {}) {
      if (cfg.authType === 'api-key') {
        const user = await requestJson(cfg, '/api/user/me', { method: 'GET', ...opts });
        if (!user || typeof user.id !== 'string') {
          throw new ApiError('无法识别当前 Kaneo 账户，请检查 API Key 是否有效。', { status: 401, code: 'UNAUTHORIZED' });
        }
        return user;
      }
      const session = await requestJson(cfg, '/api/auth/get-session', { method: 'GET', ...opts });
      if (session?.user && typeof session.user.id === 'string') return session.user;
      // 某些令牌形态下回退 /api/user/me。
      const fallback = await requestJson(cfg, '/api/user/me', { method: 'GET', ...opts });
      if (!fallback || typeof fallback.id !== 'string') {
        throw new ApiError('Kaneo 授权已过期或无效，请重新连接账户。', { status: 401, code: 'UNAUTHORIZED' });
      }
      return fallback;
    },

    listWorkspaces(cfg, opts = {}) {
      return requestJson(cfg, '/api/auth/organization/list', { method: 'GET', ...opts });
    },

    listWorkspaceMembers(cfg, workspaceId, projectId, opts = {}) {
      const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      return requestJson(cfg, `/api/workspace/${encodeURIComponent(workspaceId)}/members${qs}`, { method: 'GET', ...opts });
    },

    listProjects(cfg, workspaceId, includeArchived = false, opts = {}) {
      const qs = new URLSearchParams({ workspaceId });
      if (includeArchived) qs.set('includeArchived', 'true');
      return requestJson(cfg, `/api/project?${qs.toString()}`, { method: 'GET', ...opts });
    },

    getProject(cfg, projectId, opts = {}) {
      return requestJson(cfg, `/api/project/${encodeURIComponent(projectId)}`, { method: 'GET', ...opts });
    },

    createProject(cfg, body, opts = {}) {
      return requestJson(cfg, '/api/project', { method: 'POST', body, ...opts });
    },

    updateProject(cfg, projectId, body, opts = {}) {
      return requestJson(cfg, `/api/project/${encodeURIComponent(projectId)}`, { method: 'PUT', body, ...opts });
    },

    listColumns(cfg, projectId, opts = {}) {
      return requestJson(cfg, `/api/column/${encodeURIComponent(projectId)}`, { method: 'GET', ...opts });
    },

    listTasks(cfg, projectId, query = {}, opts = {}) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      const suffix = qs.toString();
      return requestJson(cfg, `/api/task/tasks/${encodeURIComponent(projectId)}${suffix ? `?${suffix}` : ''}`, { method: 'GET', ...opts });
    },

    getTask(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/task/${encodeURIComponent(taskId)}`, { method: 'GET', ...opts });
    },

    getTaskByTicketId(cfg, ticketId, query = {}, opts = {}) {
      const qs = new URLSearchParams();
      if (query.workspaceId) qs.set('workspaceId', query.workspaceId);
      if (query.projectId) qs.set('projectId', query.projectId);
      const suffix = qs.toString();
      return requestJson(cfg, `/api/task/by-ticket-id/${encodeURIComponent(ticketId)}${suffix ? `?${suffix}` : ''}`, { method: 'GET', ...opts });
    },

    createTask(cfg, projectId, body, opts = {}) {
      return requestJson(cfg, `/api/task/${encodeURIComponent(projectId)}`, { method: 'POST', body, ...opts });
    },

    updateTask(cfg, taskId, body, opts = {}) {
      return requestJson(cfg, `/api/task/${encodeURIComponent(taskId)}`, { method: 'PUT', body, ...opts });
    },

    updateTaskDescription(cfg, taskId, description, opts = {}) {
      return requestJson(cfg, `/api/task/description/${encodeURIComponent(taskId)}`, {
        method: 'PUT',
        body: { description },
        ...opts,
      });
    },

    createTaskImageUpload(cfg, taskId, body, opts = {}) {
      return requestJson(cfg, `/api/task/image-upload/${encodeURIComponent(taskId)}`, {
        method: 'PUT',
        body,
        ...opts,
      });
    },

    finalizeTaskImageUpload(cfg, taskId, body, opts = {}) {
      return requestJson(cfg, `/api/task/image-upload/${encodeURIComponent(taskId)}/finalize`, {
        method: 'POST',
        body,
        ...opts,
      });
    },

    async uploadAssetBytes(uploadUrl, headers, buffer, opts = {}) {
      let parsed;
      try {
        parsed = new URL(String(uploadUrl || '').trim());
      } catch {
        throw new ApiError('Kaneo 返回的上传地址无效。', { code: 'INVALID_URL' });
      }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new ApiError('Kaneo 返回的上传地址不安全。', { code: 'INVALID_URL' });
      }
      const cleanHeaders = {};
      if (headers && typeof headers === 'object') {
        for (const [k, v] of Object.entries(headers)) {
          if (typeof v === 'string' && k.toLowerCase() !== 'authorization') {
            cleanHeaders[k] = v;
          }
        }
      }
      let response;
      try {
        response = await fetchImpl(parsed.href, {
          method: 'PUT',
          headers: cleanHeaders,
          body: buffer,
          signal: combineSignals(opts.signal, opts.timeoutMs ?? 60_000),
        });
      } catch (error) {
        if (opts.signal?.aborted) throw new ApiError('文件上传已取消。', { code: 'ABORTED' });
        throw new ApiError('上传文件到对象存储失败，请检查网络和存储服务状态。', { code: 'UPLOAD_ERROR' });
      }
      if (!response.ok) {
        throw new ApiError(`上传文件到对象存储失败（HTTP ${response.status}）。`, {
          status: response.status,
          code: 'UPLOAD_ERROR',
        });
      }
      return { ok: true, status: response.status };
    },

    updateTaskStatus(cfg, taskId, status, opts = {}) {
      return requestJson(cfg, `/api/task/status/${encodeURIComponent(taskId)}`, { method: 'PUT', body: { status }, ...opts });
    },

    updateTaskAssignee(cfg, taskId, userId, opts = {}) {
      return requestJson(cfg, `/api/task/assignee/${encodeURIComponent(taskId)}`, { method: 'PUT', body: { userId }, ...opts });
    },

    updateTaskDueDate(cfg, taskId, dueDate, opts = {}) {
      return requestJson(cfg, `/api/task/due-date/${encodeURIComponent(taskId)}`, {
        method: 'PUT',
        body: dueDate === undefined ? {} : { dueDate },
        ...opts,
      });
    },

    moveTask(cfg, taskId, destinationProjectId, destinationStatus, opts = {}) {
      const body = { destinationProjectId };
      if (destinationStatus !== undefined) body.destinationStatus = destinationStatus;
      return requestJson(cfg, `/api/task/move/${encodeURIComponent(taskId)}`, { method: 'PUT', body, ...opts });
    },

    deleteTask(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/task/${encodeURIComponent(taskId)}`, { method: 'DELETE', ...opts });
    },

    listLabels(cfg, workspaceId, opts = {}) {
      return requestJson(cfg, `/api/label/workspace/${encodeURIComponent(workspaceId)}`, { method: 'GET', ...opts });
    },

    listTaskLabels(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/label/task/${encodeURIComponent(taskId)}`, { method: 'GET', ...opts });
    },

    createLabel(cfg, body, opts = {}) {
      return requestJson(cfg, '/api/label', { method: 'POST', body, ...opts });
    },

    attachLabelToTask(cfg, labelId, taskId, opts = {}) {
      return requestJson(cfg, `/api/label/${encodeURIComponent(labelId)}/task`, { method: 'PUT', body: { taskId }, ...opts });
    },

    detachLabelFromTask(cfg, labelId, opts = {}) {
      return requestJson(cfg, `/api/label/${encodeURIComponent(labelId)}/task`, { method: 'DELETE', ...opts });
    },

    deleteLabel(cfg, labelId, opts = {}) {
      return requestJson(cfg, `/api/label/${encodeURIComponent(labelId)}`, { method: 'DELETE', ...opts });
    },

    getTaskRelations(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/task-relation/${encodeURIComponent(taskId)}`, { method: 'GET', ...opts });
    },

    createTaskRelation(cfg, body, opts = {}) {
      return requestJson(cfg, '/api/task-relation', { method: 'POST', body, ...opts });
    },

    listComments(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/comment/${encodeURIComponent(taskId)}`, { method: 'GET', ...opts });
    },

    createComment(cfg, taskId, content, opts = {}) {
      return requestJson(cfg, `/api/comment/${encodeURIComponent(taskId)}`, { method: 'POST', body: { content }, ...opts });
    },

    listActivity(cfg, taskId, opts = {}) {
      return requestJson(cfg, `/api/activity/${encodeURIComponent(taskId)}`, { method: 'GET', ...opts });
    },

    search(cfg, query = {}, opts = {}) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      return requestJson(cfg, `/api/search?${qs.toString()}`, { method: 'GET', ...opts });
    },

    async getProjectRepoActivity(cfg, projectKey, query = {}, opts = {}) {
      const qs = new URLSearchParams();
      if (query.branch) qs.set('branch', String(query.branch));
      if (query.commitLimit) qs.set('commitLimit', String(query.commitLimit));
      const suffix = qs.toString();
      const res = await requestRaw(
        cfg.serverUrl,
        `/progress-sync/api/projects/${encodeURIComponent(projectKey)}/activity${suffix ? `?${suffix}` : ''}`,
        { method: 'GET', token: cfg.token || null, timeoutMs: opts.timeoutMs ?? 20_000, signal: opts.signal },
      );
      if (res.status === 401) throw mapHttpError(401);
      if (res.status === 403) throw mapHttpError(403);
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        return { available: false, status: res.status };
      }
      return { available: true, ...res.data };
    },

    async getProjectBranchDiff(cfg, projectKey, query = {}, opts = {}) {
      const qs = new URLSearchParams();
      if (query.branch) qs.set('branch', String(query.branch));
      if (query.repo) qs.set('repo', String(query.repo));
      const suffix = qs.toString();
      const res = await requestRaw(
        cfg.serverUrl,
        `/progress-sync/api/projects/${encodeURIComponent(projectKey)}/diff${suffix ? `?${suffix}` : ''}`,
        { method: 'GET', token: cfg.token || null, timeoutMs: opts.timeoutMs ?? 25_000, signal: opts.signal },
      );
      if (res.status === 401) throw mapHttpError(401);
      if (res.status === 403) throw mapHttpError(403);
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        return { available: false, status: res.status };
      }
      return { available: true, ...res.data };
    },

    async triggerProgressSync(cfg, body = {}, opts = {}) {
      const res = await requestRaw(cfg.serverUrl, '/progress-sync/api/sync/run', {
        method: 'POST',
        token: cfg.token || null,
        body,
        timeoutMs: opts.timeoutMs ?? 45_000,
        signal: opts.signal,
      });
      if (res.status === 401) throw mapHttpError(401);
      if (res.status === 403) throw mapHttpError(403);
      if (!res.ok || !res.data || typeof res.data !== 'object') {
        return { available: false, status: res.status };
      }
      return { available: true, ...res.data };
    },
  };
}

export const defaultApiClient = createApiClient();

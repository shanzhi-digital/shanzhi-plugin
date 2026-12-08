import { ApiError, safeErrorMessage } from './api-client.js';

// 宿主 RPC 服务「kaneo」：设置页、插件页、对话授权卡片和删除确认卡片通过
// connection.rpc.call("/api", "kaneo/<方法>", { args }, signal) 调用。
export const REMOTE_SERVICE_NAME = 'kaneo';

const INTERNAL_ERROR_MESSAGE = '操作失败，请稍后重试。';

export class KaneoRemoteError extends Error {
  constructor(code, message) {
    super(message || INTERNAL_ERROR_MESSAGE);
    this.name = 'KaneoRemoteError';
    this.code = code || 'INTERNAL_ERROR';
  }
}

function wrapError(error) {
  if (error instanceof KaneoRemoteError) return error;
  if (error instanceof ApiError) {
    const code = typeof error.code === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(error.code) ? error.code : 'API_ERROR';
    return new KaneoRemoteError(code, safeErrorMessage(error, INTERNAL_ERROR_MESSAGE));
  }
  return new KaneoRemoteError('INTERNAL_ERROR', INTERNAL_ERROR_MESSAGE);
}

export function createKaneoRemoteHandlers(deps = {}) {
  const accounts = deps.accounts;
  if (!accounts) {
    throw new TypeError('createKaneoRemoteHandlers 需要 deps.accounts（账户管理器）。');
  }
  const confirmAction = deps.confirmAction;
  const cancelAction = deps.cancelAction;
  const needActionId = (actionId) => {
    if (typeof actionId !== 'string' || !actionId) throw new KaneoRemoteError('INVALID_REQUEST', '缺少操作标识。');
  };
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      throw wrapError(error);
    }
  };

  return {
    getState() {
      return guard(() => accounts.getState());
    },
    saveSettings(patch) {
      return guard(() => accounts.saveSettings(patch));
    },
    testConnection(serverUrl, signal) {
      return guard(() => accounts.testConnection(serverUrl, signal));
    },
    startAuthorization(signal) {
      return guard(() => accounts.startAuthorization(signal));
    },
    pollAuthorization(requestId) {
      return guard(() => accounts.pollAuthorization(requestId));
    },
    cancelAuthorization(requestId) {
      return guard(() => accounts.cancelAuthorization(requestId));
    },
    connectWithApiKey(apiKey, signal) {
      return guard(() => accounts.connectWithApiKey(apiKey, signal));
    },
    setActiveAccount(accountId) {
      return guard(() => accounts.setActiveAccount(accountId));
    },
    disconnectAccount(accountId) {
      return guard(() => accounts.disconnectAccount(accountId));
    },
    confirmAction(actionId, signal) {
      return guard(() => {
        needActionId(actionId);
        if (typeof confirmAction !== 'function') throw new KaneoRemoteError('NOT_CONFIGURED', '删除确认服务未初始化。');
        return confirmAction({ actionId, signal });
      });
    },
    cancelAction(actionId) {
      return guard(() => {
        needActionId(actionId);
        if (typeof cancelAction !== 'function') throw new KaneoRemoteError('NOT_CONFIGURED', '删除确认服务未初始化。');
        return cancelAction({ actionId });
      });
    },
  };
}

export function registerKaneoRemote(ctx, deps = {}) {
  const { TypertRemoteService, Remote, RemoteError } = deps;
  const handlers = createKaneoRemoteHandlers(deps);

  if (!TypertRemoteService || !Remote || !RemoteError || typeof ctx?.plugin !== 'function') {
    return { serviceClass: null, handlers };
  }

  const toRemoteError = (error) => {
    const safe = wrapError(error);
    return new RemoteError(safe.code, safe.message, {});
  };

  const initializers = [];
  class KaneoService extends TypertRemoteService {
    constructor(serviceCtx) {
      super(serviceCtx, REMOTE_SERVICE_NAME);
      for (const init of initializers) init.call(this);
    }

    // RPC 方法形参名即 args 键名；不用默认值、解构、剩余参数，最后一个形参叫 signal。
    async getState(signal) {
      try {
        return await handlers.getState();
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async saveSettings(patch, signal) {
      try {
        return await handlers.saveSettings(patch);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async testConnection(serverUrl, signal) {
      try {
        return await handlers.testConnection(serverUrl, signal);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async startAuthorization(signal) {
      try {
        return await handlers.startAuthorization(signal);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async pollAuthorization(requestId, signal) {
      try {
        return await handlers.pollAuthorization(requestId);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async cancelAuthorization(requestId, signal) {
      try {
        return await handlers.cancelAuthorization(requestId);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async connectWithApiKey(apiKey, signal) {
      try {
        return await handlers.connectWithApiKey(apiKey, signal);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async setActiveAccount(accountId, signal) {
      try {
        return await handlers.setActiveAccount(accountId);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async disconnectAccount(accountId, signal) {
      try {
        return await handlers.disconnectAccount(accountId);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async confirmAction(actionId, signal) {
      try {
        return await handlers.confirmAction(actionId, signal);
      } catch (error) {
        throw toRemoteError(error);
      }
    }

    async cancelAction(actionId, signal) {
      try {
        return await handlers.cancelAction(actionId);
      } catch (error) {
        throw toRemoteError(error);
      }
    }
  }

  // 无额外选项的公开方法必须直接二元调用 Remote(method, context)，严禁传 Remote({})。
  for (const methodName of [
    'getState',
    'saveSettings',
    'testConnection',
    'startAuthorization',
    'pollAuthorization',
    'cancelAuthorization',
    'connectWithApiKey',
    'setActiveAccount',
    'disconnectAccount',
    'confirmAction',
    'cancelAction',
  ]) {
    Remote(KaneoService.prototype[methodName], {
      kind: 'method',
      name: methodName,
      static: false,
      private: false,
      addInitializer(init) {
        initializers.push(init);
      },
    });
  }

  ctx.plugin(KaneoService);
  return { serviceClass: KaneoService, handlers };
}

import { check, safeError, TemplateError, MASTER_LIMIT, sha256 } from './lib/common.js';
export { safeError };
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const unwrap = value => (value && typeof value === 'object' ? (value[CORDIS_ORIGINAL] ?? value) : value);
const root = '/api/client/gongwen-templates';
const errors = {
  400:'模板参数无效或个人模板数量已达上限。', 401:'请重新登录小智办公。', 403:'当前账号无权限。',
  404:'模板或版本不存在。', 409:'名称重复或版本已变更，请刷新后核对。', 413:'模板或描述超过容量限制。',
  415:'上传格式不受支持。', 503:'模板服务暂不可用，请稍后重试。'
};
const switched = () => new TemplateError('ACCOUNT_CHANGED','账号或环境已切换，请重新开始。');
function pathId(id) {
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  return '/' + id;
}
function version(v) {
  check(Number.isSafeInteger(v) && v > 0);
  return String(v);
}
async function limited(response, limit) {
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= limit,'LIMIT','模板服务返回数据超出大小限制。');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
function validateOrigin(origin, allowTestHttp) {
  let url;
  try { url = new URL(origin); } catch {}
  check(url && url.origin === origin && !url.username && !url.password &&
    (url.protocol === 'https:' || (allowTestHttp && url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname))),
  'BAD_ORIGIN','请检查小智办公的 HTTPS 服务地址。');
  return origin;
}

// 每次操作临时取 grant。状态与返回结果中均不保留 bearer。
export function createApiClient(ctx, { allowTestHttp = false, fetchImpl = fetch, invalidate = () => {} } = {}) {
  let account, accountRaw, unsubscribe, controller = new AbortController(), issuer, owner;
  function reset() {
    controller.abort(switched());
    controller = new AbortController();
    issuer = owner = undefined;
    invalidate();
  }
  function connect() {
    const current = ctx.get('deepseekAccount');
    // Cordis 每次读取可能返回新代理，订阅跟随底层服务，调用使用最新代理。
    const currentRaw = unwrap(current);
    if (currentRaw !== accountRaw) {
      if (accountRaw) reset();
      if (typeof unsubscribe === 'function') unsubscribe();
      unsubscribe = undefined;
      accountRaw = currentRaw;
      if (typeof current?.onAiReadyAccountChange === 'function') unsubscribe = current.onAiReadyAccountChange(reset);
    }
    account = current;
    check(typeof account?.getAiReadyDeviceGrant === 'function' &&
      typeof account?.verifyAiReadyDeviceGrant === 'function' &&
      typeof account?.onAiReadyAccountChange === 'function','AUTH','请登录小智办公。');
  }
  async function open(signal) {
    connect();
    const lifecycle = controller.signal;
    const abort = AbortSignal.any([lifecycle,AbortSignal.timeout(60000),...(signal ? [signal] : [])]);
    const verify = () => {
      if (lifecycle.aborted) throw switched();
      check(!abort.aborted,'CANCELLED','请求已取消或超时。');
    };
    let grant;
    try {
      grant = await account.getAiReadyDeviceGrant(abort);
      verify();
      check(grant && typeof grant.token === 'string' && grant.token && await account.verifyAiReadyDeviceGrant(grant) !== false, 'AUTH','请登录小智办公。');
      verify();
    } catch (e) {
      verify();
      if (e instanceof TemplateError) throw e;
      throw new TemplateError('NETWORK','无法连接在线模板库，请检查网络后重试。');
    }
    const origin = validateOrigin(grant.origin, allowTestHttp);
    const identity = grant.issuer || origin;
    const environment = JSON.stringify([identity,origin]);
    if (issuer && issuer !== environment) { reset(); throw switched(); }
    issuer = environment;
    async function request(path, method = 'GET', body, pin) {
      try {
        verify();
        const response = await fetchImpl(origin + root + path, {
          method, signal:abort, redirect:'error', cache:'no-store',
          headers:{ Authorization:'Bearer ' + grant.token }, ...(body ? {body} : {})
        });
        verify();
        if (!response.ok) {
          await response.body?.cancel();
          throw new TemplateError('HTTP_' + response.status, errors[response.status] || '模板服务请求失败。');
        }
        const bytes = await limited(response, pin ? MASTER_LIMIT : 2*1024*1024);
        verify();
        if (pin) {
          check(response.headers.get('X-Template-Version') === String(pin.version)
            && response.headers.get('X-Template-Clean-Hash') === pin.cleanHash && sha256(bytes) === pin.cleanHash,
          'HASH_MISMATCH','母版版本或哈希不匹配。');
          return bytes;
        }
        const { code, data } = JSON.parse(bytes.toString('utf8'));
        check(code === 200 || code === 0, 'API_ERROR',errors[code] || '模板服务返回错误。');
        if (method !== 'DELETE') {
          check(['number','string'].includes(typeof data?.accountId) && String(data.accountId).length, 'BAD_ACCOUNT','服务未返回账号标识。');
          if (owner && owner !== String(data.accountId)) { reset(); throw switched(); }
          owner = String(data.accountId);
        }
        return data;
      } catch (error) {
        verify();
        if (error instanceof TemplateError) throw error;
        throw new TemplateError('NETWORK','无法连接在线模板库，请检查网络后重试。');
      }
    }
    return {
      origin, issuer:identity, verify, signal:abort,
      list:query => request(query ? '?q='+encodeURIComponent(query) : ''),
      detail:(id,v) => request(pathId(id) + (v == null ? '' : '?version='+version(v))),
      download:(id,v,hash) => request(pathId(id)+'/versions/'+version(v)+'/clean-docx','GET',null,{version:v,cleanHash:hash}),
      delete:(id,v) => request(pathId(id)+'?expectedVersion='+version(v),'DELETE'),
      save(id,metadata,bytes) {
        check(bytes.length <= MASTER_LIMIT && sha256(bytes) === metadata.cleanHash,'HASH_MISMATCH','请重新预览并确认模板。');
        const { clientRequestId,name,docType,summary,cleanHash,manifest,bindings,prototypes } = metadata;
        const json = JSON.stringify({clientRequestId,name,docType,summary,cleanHash,manifest,bindings,prototypes,
          ...(id ? { expectedVersion:Number(version(metadata.expectedVersion)) } : {})});
        check(Buffer.byteLength(JSON.stringify(manifest)) <= 262144 && Buffer.byteLength(JSON.stringify(bindings)) <= 524288 &&
          typeof prototypes === 'string' && Buffer.byteLength(prototypes) <= 524288 && Buffer.byteLength(json)+bytes.length+1024 <= 6291456,
          'LIMIT','模板或样式描述过大，请精简后重试。');
        const form = new FormData();
        form.set('metadata',json);
        form.set('cleanDocx',new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),'clean.docx');
        return request(id ? pathId(id) : '', id ? 'PUT' : 'POST', form);
      }
    };
  }
  return { open, dispose() {
    reset();
    if (typeof unsubscribe === 'function') unsubscribe();
    account = accountRaw = unsubscribe = undefined;
  } };
}

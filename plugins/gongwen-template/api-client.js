import { check, isObject, safeError, TemplateError, MASTER_LIMIT, sha256 } from './lib/common.js';
export { safeError };
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const unwrap = value => (value && typeof value === 'object' ? (value[CORDIS_ORIGINAL] ?? value) : value);
const root = '/api/client/gongwen-templates';
// 到用户服务器的连接偶尔建不起来，早点放弃、换一条新连接比死等有效。逐次放宽，照顾慢网络。
const WAITS = [4000,8000,20000], PAUSES = [300,1000];
// 传输中途多久没有新内容算断了；一次尝试最多多久；失败的等待累计多久后不再重试。
const STALL = 10000, LONGEST = 120000, PATIENCE = 40000;
const MESSAGES = {
  400:'模板服务没有接受这次请求，请刷新后重试。', 401:'登录已过期，请在小智办公里重新登录后再试。',
  403:'当前账号不能使用在线模板库，请联系管理员开通。', 404:'这份模板已经不在了，可能在别处被删除。请刷新模板库后重新选择。',
  409:'这份模板刚在别处更新过，请刷新后再操作。', 413:'模板太大，服务没有接受。请少保留几张图片后重试。',
  415:'模板服务不认识这种上传格式，请升级小智办公后重试。', 429:'操作太频繁，请过一会儿再试。'
};
// 查列表和新建时还没选模板，这时的 404 是服务器没有这个功能。
const ABSENT = '在线模板库还没有开通，或者服务器版本太旧。请联系管理员。';
const TASKS = {
  list:{ 404:ABSENT },
  create:{ 404:ABSENT, 400:'模板服务没有接受这份模板。每人最多存 50 份，如果已经满了，请先删除不用的再保存。',
    409:'已经有同名的模板。请改一个名称；想替换原来那份，请在「模板详情与保存方式」里选择升级它。' },
  update:{ 404:'要升级的模板已经不在了。请点「刷新」，再把保存方式改为新建个人模板。',
    409:'没有保存：要升级的模板刚在别处更新过，或者名称和另一份模板重复。请点「刷新」后重新核对。' }
};
const switched = () => new TemplateError('ACCOUNT_CHANGED','账号或服务地址已切换，请重新开始。');
const offline = () => new TemplateError('NETWORK','无法连接在线模板库，已自动重试仍未成功。请检查网络后再试。');
const silent = () => new TemplateError('TIMEOUT','在线模板库一直没有回应，可能是网络太慢。请稍后再试。');
const garbled = () => new TemplateError('BAD_RESPONSE','在线模板库返回的内容不对。如果当前网络需要先登录（例如单位或酒店的 Wi-Fi），请先完成网络登录，否则请稍后再试。');
const mismatched = () => new TemplateError('HASH_MISMATCH','下载到的模板和保存时的不一致，没有使用它。请稍后再试，一直这样请重新导入单位的文件。');
const refused = (status, task) => new TemplateError('HTTP_'+status,TASKS[task]?.[status] || MESSAGES[status] ||
  (status >= 500 ? '模板服务暂时出错，请过几分钟再试。' : '模板服务没有完成这次请求，请稍后再试。'));
/** 换一次连接或过一会儿可能就好的故障。保存遇到这类故障时，服务器有没有存上是不确定的。 */
export const transient = error => /^(?:NETWORK|TIMEOUT|BAD_RESPONSE|HTTP_(?:408|429|5\d\d))$/.test(error?.code);
/** 宿主和运行时不一定理会取消信号。信号一到就不再等，原来的结果作废。 */
export function until(signal, promise) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    Promise.resolve(promise).then(resolve,reject).finally(() => signal.removeEventListener('abort',stop));
    if (signal.aborted) stop();
    else signal.addEventListener('abort',stop,{once:true});
  });
}
function pathId(id) {
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  return '/' + id;
}
function version(v) {
  check(Number.isSafeInteger(v) && v > 0);
  return String(v);
}
async function limited(response, limit, signal, progress) {
  const parts = [], reader = response.body?.getReader();
  let size = 0;
  try {
    while (reader) {
      progress();
      const { done, value } = await until(signal,reader.read());
      if (done) break;
      size += value.length;
      check(size <= limit,'LIMIT','模板服务返回的内容太大，已停止接收。请联系管理员。');
      parts.push(value);
    }
  } finally { reader?.cancel().catch(() => {}); }
  return Buffer.concat(parts);
}
function validateOrigin(origin, allowTestHttp) {
  let url;
  try { url = new URL(origin); } catch {}
  check(url && url.origin === origin && !url.username && !url.password &&
    (url.protocol === 'https:' || (allowTestHttp && url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname))),
  'BAD_ORIGIN','小智办公的服务地址不是安全的 HTTPS 地址，请在登录设置里检查，或联系管理员。');
  return origin;
}

// 每次操作临时取 grant。状态与返回结果中均不保留 bearer。
export function createApiClient(ctx, { allowTestHttp = false, fetchImpl = fetch, invalidate = () => {}, waits = WAITS, pauses = PAUSES, stallMs = STALL } = {}) {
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
    // 这里不设总时限：每次尝试各自计时，本机的编译和版式检查不占用网络的时间。
    const abort = signal ? AbortSignal.any([lifecycle,signal]) : lifecycle;
    const verify = () => {
      if (lifecycle.aborted) throw switched();
      check(!abort.aborted,'CANCELLED','已取消，没有继续处理。需要时请重新操作。');
    };
    let wasted = 0;
    /** 重试只用于重复执行也安全的步骤。extra 是按上传大小多给的时间。 */
    async function persist(run, extra = 0) {
      for (let i = 0;; i++) {
        const slow = new AbortController(), started = Date.now();
        let timer;
        const progress = (ms = stallMs) => {
          clearTimeout(timer);
          timer = setTimeout(() => slow.abort(),Math.max(1,Math.min(ms,started+LONGEST+extra-Date.now())));
        };
        progress(waits[i]+extra);
        try {
          verify();
          return await run(AbortSignal.any([abort,slow.signal]),progress,i);
        } catch (error) {
          verify();
          const failure = slow.signal.aborted ? silent() : error instanceof TemplateError ? error : offline();
          wasted += Date.now()-started;
          if (!transient(failure) || i+1 >= waits.length || wasted > PATIENCE+extra) throw failure;
        } finally {
          clearTimeout(timer);
          slow.abort();
        }
        await until(abort,new Promise(resolve => setTimeout(resolve,pauses[i]))).catch(verify);
      }
    }
    // 宿主在这一步连服务器核对登录，空闲后的第一条连接多半建在这里，所以也要重试。
    const grant = await persist(async live => {
      const value = await until(live,account.getAiReadyDeviceGrant(live));
      verify();
      check(value && typeof value.token === 'string' && value.token && await until(live,account.verifyAiReadyDeviceGrant(value)) !== false,'AUTH','请登录小智办公。');
      verify();
      return value;
    });
    const origin = validateOrigin(grant.origin, allowTestHttp);
    const identity = grant.issuer || origin;
    const environment = JSON.stringify([identity,origin]);
    if (issuer && issuer !== environment) { reset(); throw switched(); }
    issuer = environment;
    function request(path, { method = 'GET', task, body, pin, extra } = {}) {
      return persist(async (live, progress, tries) => {
        const response = await until(live,fetchImpl(origin + root + path, {
          method, signal:live, redirect:'error', cache:'no-store',
          headers:{ Authorization:'Bearer ' + grant.token }, ...(body ? {body} : {})
        }));
        verify();
        if (!response.ok) {
          response.body?.cancel().catch(() => {});
          // 上一次其实已经删掉，只是没收到回音。
          if (method === 'DELETE' && response.status === 404 && tries) return null;
          throw refused(response.status,task);
        }
        const bytes = await limited(response,pin ? MASTER_LIMIT : 2*1024*1024,live,progress);
        verify();
        if (pin) {
          // 连版本号都没带，说明应答的不是模板服务，多半是网络登录页。
          if (!response.headers.get('X-Template-Version')) throw garbled();
          if (response.headers.get('X-Template-Version') !== String(pin.version)
            || response.headers.get('X-Template-Clean-Hash') !== pin.cleanHash || sha256(bytes) !== pin.cleanHash) throw mismatched();
          return bytes;
        }
        let answer;
        try { answer = JSON.parse(bytes.toString('utf8')); } catch { throw garbled(); }
        const { code, data } = isObject(answer) ? answer : {};
        if (code !== 200 && code !== 0) throw code >= 400 && code < 600 ? refused(code,task) : garbled();
        if (method !== 'DELETE') {
          if (!['number','string'].includes(typeof data?.accountId) || !String(data.accountId).length) throw garbled();
          if (owner && owner !== String(data.accountId)) { reset(); throw switched(); }
          owner = String(data.accountId);
        }
        return data;
      },extra);
    }
    return {
      origin, issuer:identity, verify, signal:abort,
      // 这次操作结束以后还能接着用的那一半：只看账号有没有切换，不联网，也不受这次操作的取消影响。
      account:{ signal:lifecycle, verify() {
        connect();
        if (lifecycle.aborted) throw switched();
      } },
      async list(query) {
        const data = await request(query ? '?q='+encodeURIComponent(query) : '',{task:'list'});
        if (!Array.isArray(data.items) || !data.items.every(isObject)) throw garbled();
        return data;
      },
      async detail(id,v) {
        const data = await request(pathId(id) + (v == null ? '' : '?version='+version(v)));
        if (!isObject(data.manifest) || !/^[a-f0-9]{64}$/.test(data.cleanHash)) throw garbled();
        if (data.id !== id || !Number.isSafeInteger(data.version) || data.version < 1 || v != null && data.version !== v) throw mismatched();
        return data;
      },
      download:(id,v,hash) => request(pathId(id)+'/versions/'+version(v)+'/clean-docx',{pin:{version:v,cleanHash:hash}}),
      delete:(id,v) => request(pathId(id)+'?expectedVersion='+version(v),{method:'DELETE'}),
      // 服务器按账号和 clientRequestId 去重，同一份内容重发只会得到原来的结果，所以保存也可以重试。
      async save(id,metadata,bytes) {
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
        // 上传要等整份传完才有回应，按每秒 50 KB 的慢网络多给时间。
        const saved = await request(id ? pathId(id) : '',{ method:id ? 'PUT' : 'POST', task:id ? 'update' : 'create', body:form, extra:Math.ceil((json.length+bytes.length)/50) });
        // 说存好了，却不是这一份、不是该有的那一版的，不当作已经存好，草稿留着。新建的是第 1 版，升级的正好加一版。
        if (typeof saved?.id !== 'string' || !saved.id || id && saved.id !== id || (saved.version ?? saved.currentVersion) !== (id ? Number(metadata.expectedVersion)+1 : 1)) throw garbled();
        return saved;
      }
    };
  }
  return { open, dispose() {
    reset();
    if (typeof unsubscribe === 'function') unsubscribe();
    account = accountRaw = unsubscribe = undefined;
  } };
}

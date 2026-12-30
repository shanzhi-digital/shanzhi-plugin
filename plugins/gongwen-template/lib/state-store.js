import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { constants, unlinkSync } from 'node:fs';
import { open, realpath, mkdir, lstat, readdir, unlink } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, basename, extname, isAbsolute } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createApiClient, transient, until } from '../api-client.js';
import { toToolOutput } from '../tool-output.js';
import { check, isObject, safeError, sha256, TemplateError } from './common.js';
import { INPUT_LIMIT } from './zip.js';
import { parseDocx, fingerprints, MAIN, LEGACY_MESSAGE } from './ooxml-parser.js';
import { flowEligible } from './blocks.js';
import { compileTemplate } from './ooxml-compiler.js';
import { answer, awaiting, clearable, imageNotes, openDoubts, overview, pick, pickList } from './review.js';
import { change } from './edit.js';
import { createLayoutChecker, DAMAGED, isDamaged } from './layout.js';
import { unsaid } from './ledger.js';
import { paintSample } from './paint.js';
import { checkTemplate, judge, nameNotes, paintProduct, placeSample } from './verify.js';
import { plainHead } from './kept.js';
import { blankClosing, bodyNotes, contentNotes } from './content.js';
import { levelGuide } from './numbers.js';
import { schema, missingFields, checkLines, bodyLines, previewCopy, previewDocument, renderDocument, sampleValueForSlot, plain } from './ooxml-renderer.js';

// 相同预览重复确认使用相同 UUID，变更账号、会话、草稿或内容均生成新键。
function requestId(d,hash) {
  const bytes = createHash('sha256').update(JSON.stringify([d.issuer,d.accountId,d.sessionId,d.draftId,d.draftRevision,hash])).digest();
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex',0,16);
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
const timestamp = updatedAt => typeof updatedAt === 'string' && updatedAt ? {updatedAt} : {};
const summary = ({ id,name,docType,summary,currentVersion,slotCount,updatedAt }) =>
  ({ id,name,docType,summary,currentVersion,slotCount,...timestamp(updatedAt) });
const edition = ({id,currentVersion}) => id+'@'+currentVersion;
const conflict = (expected, actual) => check(expected === actual,'REVISION_CONFLICT','内容已更新，请刷新核对卡，当前修订号为 ' + actual + '。');
// 刚发现上次其实已经存好、替用户选了升级对象时，修订号也变了，要说清是这件事，不能只说内容已更新。
function sameDraft(d, expected) {
  if (expected !== d.draftRevision && d.earlier?.draftRevision === d.draftRevision) throw new TemplateError('SAVED_EARLIER',d.earlier.notice+d.earlier.next);
  conflict(expected,d.draftRevision);
}
const outdated = (expected, actual) => check(expected === actual,'REVISION_CONFLICT','这份模板刚在别处更新过，现在是第 ' + actual + ' 版。请刷新后再操作。');
const stale = ok => check(ok,'NOT_FOUND','这张卡片已经失效，可能是超过 30 分钟没有操作、换了账号或对话，或者重启过小智办公。请重新导入文件，或重新开始写作。');
const idle = x => check(!x.busy,'BUSY','上一步还在处理，请等几秒再点。');
const unsaved = d => check(!d.saved,'SAVED','这份模板已经保存好了，请点「刷新」查看。');
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const sameRef = (a,b) => Boolean(a && b) && (a === b || (a[CORDIS_ORIGINAL] ?? a) === (b[CORDIS_ORIGINAL] ?? b));
// 插件生成的成品文件名，重启后也能据此认出，不依赖仍在内存里的写作任务。
const productName = /^公文-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.docx$/;
const previewName = /^gwt-(?:preview|output-preview|tpl-preview)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.docx$/;
const launch = promisify(execFile);
// 网络盘和虚拟盘上，系统可能给不出真实路径，这时按原路径使用。
const located = path => realpath(path).catch(e => { if (/^(?:ENOENT|ENOTDIR|EACCES|EPERM|ELOOP)$/.test(e.code)) throw e; return path; });
// 从 Word 或网页粘贴会带进看不见的控制字符，写进文档会让整份成品打不开。
const tidy = (text, breaks = true) => text.replace(/\r\n?|[\v\u2028\u2029]/g,breaks ? '\n' : '').replace(/[\x00-\x08\f\x0e-\x1f\ufffe\uffff]|\p{Cs}/gu,'');
function fieldsOf(manifest) {
  try { return schema(manifest); }
  catch { throw new TemplateError('BAD_TEMPLATE','这份模板的内容不完整，没法使用。请在模板库里删除它，再重新导入单位的文件。'); }
}
function readable(sample) {
  try { return parseDocx(sample); }
  catch (e) {
    if (e instanceof TemplateError && !['INVALID_XML','INVALID_ARGUMENT'].includes(e.code)) throw e;
    throw new TemplateError('BAD_FILE','这个文件的内部格式不规范，读不出来。请用 Word 或 WPS 打开，另存为新的 .docx 后再导入。');
  }
}
// 生成时会去掉标题里手写的编号，只有编号的标题去掉后什么都不剩。
const bareNumber = /^(?:第[一二三四五六七八九十百\d]+(?:部分|[篇编章节条款])|[一二三四五六七八九十百]+、|[（(][一二三四五六七八九十百\d]+[）)]|\d+(?:、|[.．]))\s*$/;
// 模板本身坏了时报错都是内部说法，用户能做的只有重新导入。
const broken = error => ['INVALID_XML','INVALID_ZIP','INVALID_ARGUMENT','BAD_BINDINGS','BAD_SCHEMA'].includes(error.code) ?
  new TemplateError('BAD_TEMPLATE','这份模板的内容有问题，没法生成公文。请重新导入单位的文件，并选择升级这份模板。') : error;
// 网络出错时说明手头的内容还在；要重新登录时说明会清空，免得用户白填。
function reassure(error, note) {
  if (['AUTH','HTTP_401'].includes(error?.code)) return new TemplateError(error.code,error.message+'重新登录后，没保存的导入和写作会清空，请先记下填好的内容。');
  return transient(error) || /^FILE_/.test(error?.code) ? new TemplateError(error.code,error.message+note) : error;
}
function openExternally(filePath) {
  const options = {timeout:10000,windowsHide:true};
  if (process.platform === 'win32') return launch('rundll32.exe',['url.dll,FileProtocolHandler',filePath],options);
  return launch(process.platform === 'darwin' ? 'open' : 'xdg-open',[filePath],options);
}
/** 单位＋文种＋「模板」。不用原文件名，里面常有具体的人和事，会跟着模板一起上传。红头看不出是单位名的，可能是谁的名字，也不用。 */
function templateName({blocks,docType}) {
  const clean = s => s.length >= 2 && s.length <= 40 && !fingerprints(s).length && !/[{}⟦⟧]/.test(s);
  const type = docType && docType !== '公文' ? docType : '';
  const head = blocks.find(b => b.role === 'red_head' && b.disposition === 'KEEP')?.text.replace(/\s+/g,'') || '';
  if (head && plainHead(head)) {
    const name = (type ? head.replace(/文件$/,'') : head) + (head.endsWith(type) ? '' : type) + '模板';
    if (clean(name)) return name;
  }
  return type ? type+'模板' : '新公文模板';
}
function draftSummary(blocks) {
  let reviewCount = 0, blankCount = 0, flowCount = 0, keepCount = 0, removeCount = 0;
  const fieldSummary = [], fields = new Map();
  for (const b of blocks) {
    if (b.disposition === 'REVIEW') reviewCount++;
    if (b.disposition === 'FLOW') flowCount++;
    if (b.disposition === 'REMOVE') removeCount++;
    if (b.disposition === 'KEEP') {
      if (!String(b.text || '').trim() && !b.slots?.length && !b.readOnly) blankCount++;
      else keepCount++;
    }
    if (b.disposition === 'FIELD') {
      for (const {key,label,required,policy,policyLocked} of b.slots) {
        // 与编译器一致，首次出现决定编号，最后一次定义决定展示值。
        const index = fields.get(key)?.index ?? fields.size+1;
        fields.set(key,{index,sample:sampleValueForSlot({key,label})});
        fieldSummary.push({id:b.id,key,label,required:!!required,policy,index,...(policyLocked ? {policyLocked:true} : {})});
      }
    }
  }
  for (const field of fieldSummary) field.sample = fields.get(field.key).sample;
  return {reviewCount,blankCount,flowCount,keepCount,removeCount,fieldSummary};
}
function reviewBlock(block) {
  const {node,...data} = block;
  delete data.original;
  return {...data,flowEligible:flowEligible(block),...(data.disposition === 'REVIEW' ? {clearable:clearable(block)} : {})};
}
function remove(path) {
  if (!path) return;
  try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
async function readSample(path) {
  const valid = (ok, message = '请选择本机上的 .docx 文件。') => check(ok,'BAD_FILE',message);
  function validateExtension(name) {
    const ext = extname(name).toLowerCase();
    check(ext !== '.doc' && ext !== '.wps', 'BAD_FILE', LEGACY_MESSAGE);
    valid(ext === '.docx');
  }
  valid(typeof path === 'string');
  // Windows 的「复制文件地址」会带上引号。
  path = path.trim().replace(/^["“](.*)["”]$/,'$1');
  validateExtension(path);
  const file = await located(path);
  validateExtension(file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    valid(stat.isFile());
    valid(stat.size > 0,'这个文件是空的，可能没有下载完整。请重新获取后再导入。');
    valid(stat.size <= INPUT_LIMIT,'文件超过 20 MiB，太大了。请删掉不需要的图片，另存后再导入。');
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const {bytesRead} = await handle.read(data,offset,data.length-offset,offset);
      valid(bytesRead,changing);
      offset += bytesRead;
    }
    valid((await handle.stat()).size === data.length,changing);
    return data;
  } finally { await handle.close(); }
}
const changing = '文件正在被修改。请等它保存完，再重新导入。';
const conflicting = '这样改和其他内容有冲突，没有生效。请换一段，或在「逐段查看和修改」里直接设置。';
function edit(d, patch, items, discard) {
  check(isObject(patch));
  const meta = {...d.meta};
  for (const [key,limit] of Object.entries({name:120,docType:64,summary:500})) {
    if (!Object.hasOwn(patch,key)) continue;
    const value = patch[key];
    check(typeof value === 'string' && value.trim().length <= limit && (key === 'summary' || value.trim()),'INVALID_ARGUMENT','请检查模板名称、文种与摘要。');
    meta[key] = value.trim();
  }
  if (Object.hasOwn(patch,'overwriteTemplateId')) {
    const target = items.find(t => t.id === patch.overwriteTemplateId);
    check(!patch.overwriteTemplateId || target,'NOT_FOUND','要升级的模板已经不在了。请点「刷新」后重新选择。');
    if (target && patch.expectedVersion != null) outdated(patch.expectedVersion,target.currentVersion);
    meta.overwriteTemplateId = target?.id || null;
    meta.expectedVersion = target?.currentVersion || null;
  }
  let parsed = d.parsed, changes = patch.blocks || [];
  if (patch.answer != null || patch.pick != null) {
    check(!patch.blocks?.length && !(patch.answer && patch.pick));
    let found;
    if (patch.pick != null) {
      const {item,ids} = patch.pick;
      check(isObject(patch.pick) && typeof item === 'string' && Array.isArray(ids) && ids.every(id => typeof id === 'string'));
      found = pick(parsed,item,ids);
      check(found,'INVALID_ARGUMENT','选中的段落不能用在这一项，请重新选择。');
    } else {
      const {id,choice} = patch.answer;
      check(isObject(patch.answer) && typeof id === 'string' && (choice === null || Number.isSafeInteger(choice)));
      found = answer(parsed,id,choice);
      check(found,'NOT_FOUND','这处疑问已经变化，请刷新核对卡。');
    }
    check(!found.failed,'INVALID_ARGUMENT',conflicting);
    if (found.changes) changes = found.changes;
    else parsed = {...parsed,...found};
    if (meta.docType === d.parsed.docType) meta.docType = parsed.docType;
  }
  const images = parsed.images.slice();
  if (changes.length) parsed = change(parsed,changes);
  for (const change of patch.images || []) {
    const i = images.findIndex(n => n.id === change.id);
    check(i >= 0 && (!change.keep || images[i].supported));
    images[i] = {...images[i],keep:change.keep === true};
  }
  discard(d.preview?.previewPath);
  d.preview = null;
  d.meta = meta;
  d.parsed = {...parsed,images};
  d.draftRevision++;
}
function mergeFields(job, input, human) {
  const fields = {...job.fields}, locked = new Set(job.locked), seen = new Set();
  check(isObject(input));
  const slots = schema(job.manifest);
  for (let [alias,value] of Object.entries(input)) {
    if (value === null) continue;
    // 键写对了就认键。另一个字段的名称碰巧和它一样时，不算重名。
    const exact = slots.filter(s => s.key === alias), matches = exact.length ? exact : slots.filter(s => s.label === alias);
    check(matches.length === 1 && !seen.has(matches[0].key),'UNKNOWN_FIELD','请使用唯一字段键，可选 ' + slots.map(s => s.key).join('、'));
    const {key,label,policy,kind} = matches[0];
    seen.add(key);
    check(human || (policy !== 'user_only' && !locked.has(key)), 'USER_ONLY','该字段只允许用户在核对卡中填写。');
    // 单行字段里真的换了行要报错，粘贴带来的软回车直接去掉。
    if (typeof value === 'string') value = tidy(value,kind !== 'single' || /[\r\n]/.test(value));
    check(typeof value === 'string' && value.length <= (kind === 'single' ? 500 : 8000)
      && !(kind === 'single' && /[\r\n]/.test(value)) && !/⟦GWT:|\{\{/.test(value),'BAD_VALUE',
      '字段「'+label+'」不符合要求（单行上限 500 字且不可换行，多行上限 8000 字，且不可含模板标记）。');
    checkLines(label,value);
    fields[key] = human ? value : plain(value);
    if (human) locked.add(key);
  }
  return {fields,locked,given:seen};
}
/** 核对卡上的六项，加上不会出现在新公文里的那几行。 */
const reviewed = parsed => ({...overview(parsed),unsaid:unsaid(parsed)});
// 超过八页左右的，不必先试着画全部页。
const lengthy = ({blocks}) => blocks.reduce((sum,b) => sum+b.text.length,0) > 6000;
const UNSURE = '这份模板没能查完，说不准来样里的旧内容是不是都清掉了。请用 Word 打开来样另存一份再导入；还是这样的，请换一份来样';
function attempt(run, fallback) { try { return run(); } catch { return fallback; } }
export function createStore(ctx, options = {}) {
  const drafts = new Map(), jobs = new Map(), previews = new Set();
  // 最近一次联网核对过的账号和模板列表。
  let recent;
  const spent = new Set(), savedPreviews = new Map(), productPreviews = new Map(), previewing = new Map(), activeOpens = new Map();
  const layout = createLayoutChecker(ctx,options);
  const ttl = options.ttlMs ?? 30*60*1000;
  // 来样只为测量短暂留在内存。草稿保存、取消、过期或账号切换时立即中止并释放。
  function endMeasuring(d) { d.measuring?.abort(Error('草稿已结束')); }
  // 账号换过几次。做预览的途中变了，就不留下副本。
  let epoch = 0;
  function clearPreview(path) {
    if (!previews.has(path)) return true;
    try { remove(path); } catch { return false; }
    previews.delete(path);
    spent.delete(path);
    return true;
  }
  // 预览正在 Word 里开着时，Windows 不让删。这不该拦住修改、取消和保存，记下来等定时清理再删。
  function discard(path) { if (path && !clearPreview(path)) spent.add(path); }
  /** 预览副本写到系统临时目录，只有本人可读。写到一半出错或取消时一并删掉。 */
  async function writePreview(kind, bytes, client) {
    const path = join(await located(options.tempDir || tmpdir()),'gwt-'+kind+'-'+randomUUID()+'.docx');
    const file = await open(path,'wx',0o600);
    previews.add(path);
    try {
      try { await file.writeFile(bytes,client ? {signal:client.signal} : {}); } finally { await file.close(); }
      return path;
    } catch (e) {
      discard(path);
      client?.verify();
      throw e;
    }
  }
  // 上次被强制退出时没来得及删的预览。只删一天以前的，不碰另一个正在运行的小智办公。
  async function sweep() {
    const dir = options.tempDir || tmpdir();
    for (const name of await readdir(dir)) if (previewName.test(name)) try {
      const path = join(dir,name), stat = await lstat(path);
      if (stat.isFile() && Date.now()-stat.mtimeMs > 24*60*60*1000) await unlink(path);
    } catch { /* 别人的文件或仍被占用，下次再试 */ }
  }
  sweep().catch(() => {});
  function clear() {
    epoch++;
    recent = undefined;
    for (const d of drafts.values()) endMeasuring(d);
    drafts.clear();
    jobs.clear();
    savedPreviews.clear();
    productPreviews.clear();
    layout.clear();
    for (const path of previews) discard(path);
  }
  const api = createApiClient(ctx, {...options,invalidate:clear});
  const timer = setInterval(() => {
    for (const map of [drafts,jobs]) for (const [id,x] of map) {
      if (!x.busy && Date.now() > x.expires) {
        map.delete(id);
        endMeasuring(x);
        discard(x.preview?.previewPath);
        for (const path of x.outputs?.values() ?? []) dropProduct(path);
      }
    }
    for (const path of spent) clearPreview(path);
  },Math.min(30000,options.ttlMs || 30000));
  timer.unref();
  process.on('exit',clear);
  function dispose() {
    clearInterval(timer);
    api.dispose();
    // NaN 和谁都不相等，卸载以后不再做预览。
    epoch = NaN;
    // 还有删不掉的预览时，留到软件退出再删一次。
    if (!previews.size) process.off('exit',clear);
  }
  async function online(signal,query) {
    const client = await api.open(signal);
    const { accountId,items } = await client.list(query);
    const env = {client,items,accountId:String(accountId),issuer:client.issuer};
    // 按名称查出来的不是全部模板，不留。
    if (!query) recent = {...env,client:client.account,until:Date.now()+(options.recentMs ?? 10*60_000)};
    return env;
  }
  function bind(env,exec) {
    const sessionId = exec.agent?.id || exec.sessionId;
    stale(typeof sessionId === 'string' && sessionId);
    const session = ctx.get('sessions')?.get(sessionId);
    const events = session?.snapshotEvents?.() || [];
    const turn = events.findLast(e => e.type === 'tool/call' && e.data?.callId === exec.callId)?.data?.turn
      ?? events.findLast(e => e.type === 'turn/start')?.data?.turn ?? null;
    return { sessionId, session, turn, callId:exec.callId || null, accountId:env.accountId,issuer:env.issuer,
      expires:Date.now()+ttl };
  }
  function validateSession(x,sessionId) {
    const sessions = ctx.get('sessions');
    const current = typeof sessions?.currentSessionId === 'function' ? sessions.currentSessionId() : sessions?.currentSessionId;
    const identities = [sessionId, options.currentSessionId?.(), sessions?.activeSessionId, current].filter(id => id != null);
    for (const id of identities) stale(id === x.sessionId);
    if (x.session) stale(sameRef(sessions?.get(x.sessionId), x.session));
    if (!identities.length && sessions) stale(x.session);
  }
  function validate(x,env,sessionId) {
    env.client.verify();
    stale(x && x.expires > Date.now() && x.issuer === env.issuer && x.accountId === env.accountId);
    validateSession(x,sessionId);
    // 有效期从最近一次操作算起，正在核对或改稿时不会中途失效。
    x.expires = Date.now()+ttl;
  }
  function record(x,result) {
    try {
      if (x.session) options.appendPluginRecord?.(x.session,'plugin:gongwen-template/completion',
        toToolOutput({ turn:x.turn,callId:x.callId,...result }));
    } catch { /* 已生成或保存的结果仍可直接查看 */ }
  }
  async function locked(x,env,run) {
    validate(x,env);
    idle(x);
    x.busy = true;
    try { return await run(); } finally { x.busy = false; }
  }
  async function stage({filePath},exec) {
    const env = await online(exec.signal);
    // 读文件之前先查一次，免得白等。助手可能同时导入几份，放进草稿之前还要再查。
    const room = () => check([...drafts.values()].filter(d => d.parsed).length < 5,'LIMIT','已经有 5 份导入还没处理完。请先在它们的核对卡上保存或取消，再导入新的。');
    room();
    const sample = await readSample(filePath);
    const parsed = readable(sample);
    check(parsed.blocks.some(b => b.text.trim() && (b.part === MAIN || b.slots.length)),'BAD_FILE','文档正文里没有文字，可能是空白文件或扫描件。请换成能编辑文字的 .docx 后再导入。');
    env.client.verify();
    room();
    const draftId = randomUUID(), draftRevision = 1;
    const meta = {name:templateName(parsed),docType:parsed.docType,summary:'',overwriteTemplateId:null,expectedVersion:null};
    // 后台量好来样里每一段的位置，草稿里只留下测量数字。
    const measuring = new AbortController(), painted = attempt(() => paintSample(parsed),null);
    drafts.set(draftId,{ ...bind(env,exec),draftId,draftRevision,meta,parsed,measuring,sent:new Map(),order:painted?.order,
      sampleLook:painted && layout.measure(painted.docx,measuring.signal,{long:lengthy(parsed)}) });
    // 助手会照着数字转告用户，只给用户真正要处理的数量，不给段落总数。
    const outline = reviewed(parsed), {items,doubts,cleared,unsaid:absent} = outline, asked = awaiting(parsed), doubtCount = doubts.length, hintCount = items.filter(x => x.hint && x.status !== 'ask').length, imageCount = parsed.images.filter(img => img.supported).length;
    const pendingCount = parsed.blocks.filter(b => b.disposition === 'REVIEW' && !asked.has(b.id)).length;
    const todo = [doubtCount && '有 '+doubtCount+' 处需要点选',pendingCount && '有 '+pendingCount+' 段待确认',imageCount && '有 '+imageCount+' 张图片要决定是否保留'].filter(Boolean);
    // 默认清除的旧内容不用用户处理，只说一声有这回事。
    const swept = cleared.map(x => ({contents_text:'旧目录',body_text:'旧正文里的表格',appendix_text:'旧附件'})[x.id]).join('和');
    return {kind:'gongwen-template-review',draftId,draftRevision,doubtCount,hintCount,pendingCount,imageCount,
      hint:'请转告用户：核对卡上'+(todo.length ? todo.join('，') : '没有需要点选的地方')+'。'+(hintCount ? '有 '+hintCount+' 项标着「建议看一眼」，不影响保存。' : '')+(swept && swept+'已默认清除，需要时可在卡上改为逐段处理。')+(absent.total > absent.open ? '卡上列出了不会出现在新公文里的 '+(absent.total-absent.open)+' 行，请用户看一眼有没有要留的。' : '')+(parsed.blocks.some(b => b.toc) ? '旧目录已去掉，需要时请在成品里重新插入。' : '')+'看一眼六项识别结果，认错的点「改」指给它看，预览后自行保存。'};
  }
  async function prepare({templateId,templateName},exec) {
    const env = await online(exec.signal);
    const matches = env.items.filter(i => templateId ? i.id === templateId : i.name === templateName);
    if (matches.length !== 1) return {status:'SELECT_TEMPLATE', candidates:env.items.map(summary)};
    const item = matches[0];
    const detail = await env.client.detail(item.id,item.currentVersion);
    env.client.verify();
    const {manifest,version,cleanHash} = detail;
    const fields = fieldsOf(manifest), jobId = randomUUID(), jobRevision = 1;
    const prototypes = typeof detail.prototypes === 'string' ? attempt(() => JSON.parse(detail.prototypes),{}) : detail.prototypes;
    const maxHeadingLevel = manifest.flow ? ([0,1,2,3].includes(manifest.maxHeadingLevel) ? manifest.maxHeadingLevel : 2) : 0;
    const levels = manifest.flow && levelGuide(prototypes), pin = {jobId,jobRevision,templateId:item.id,version};
    check(jobs.size < 100,'LIMIT','同时进行的写作太多了。请先用完已经开始的，或者过半小时再试。');
    jobs.set(jobId,{...bind(env,exec),...pin,templateName:item.name,cleanHash,workspace:exec.agent?.cwd,
      manifest:{fields,flow:!!manifest.flow,maxHeadingLevel},fields:{},bodyMarkdown:'',locked:new Set(),outputs:new Map()});
    return {...pin,fields,bodyGuide:{outline:manifest.flow ? '缘由、事项、要求' : '仅填字段',tone:'正式、准确、简洁',
      maxHeadingLevel,hasBody:!!manifest.flow,availableStyles:Object.keys(prototypes || {}),maxParagraphs:2000,...(levels && {levels}),
      modelFields:fields.filter(f=>f.policy === 'model').map(f=>f.key),
      userOnlyFields:fields.filter(f=>f.policy === 'user_only').map(f=>f.key)}};
  }
  // 版式比对只是附加检查。引擎太慢时放弃比对，不能拖垮预览和生成。
  async function timed(signal, run) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(Error('版式比对太久')),options.layoutLimitMs ?? 45000);
    try { return await run(AbortSignal.any([signal,stop.signal])); } finally { clearTimeout(timer); }
  }
  /** 量好的几份稿子逐份看，有问题时各自再量一遍确认。look(sure) 返回 [[稿子, 位置]…]，没查成的位置是 null。 */
  async function examine(signal, look) {
    try {
      return await timed(signal,async live => {
        const run = async sure => {
          const {sample,papers} = await look(live,sure);
          return { done:papers.length > 0 && papers.every(([,look]) => look) && sample !== null, ends:papers.some(([,look]) => look?.pages.length < look?.count), issues:papers.flatMap(([paper,look]) => look ? judge({...paper,look},sample || undefined) : []) };
        };
        const first = await run(false);
        return first.issues.length ? run(true) : first;
      });
    } catch { return { done:false, issues:[] }; }
  }
  // 三种结论分清楚：没问题、有问题、没查成。有别的问题要说时，版式没查成也要带上（unfinished）；太长只看了头尾几页的，记在 ends 里。
  const verdict = (issues, {done,ends}, stops = []) => {
    const status = stops.length ? 'stop' : issues.length ? 'review' : done ? 'ok' : 'unchecked';
    return { status, issues:[...new Map([...stops,...issues].map(({place,...x}) => [place ?? x.text,x])).values()], ...(!done && status !== 'unchecked' ? {unfinished:true} : {}), ...(ends ? {ends:true} : {}) };
  };
  const again = (d, live, sure) => layout.measure(paintSample(d.parsed).docx,live,{sure,long:lengthy(d.parsed)});
  /**
   * 只有把来样画出来才知道、编译又要用的事：版记在不在页底。没量成就不说，照文件里写的走。
   * 引擎偶尔会画错，真要改动母版的，量两次一样才算数。
   */
  async function measuredFacts(d,signal) {
    try {
      const at = look => !!look && placeSample(look,d.order,d.parsed.blocks).atBottom, facts = {imprintAtBottom:true};
      if (!at(await until(signal,Promise.resolve(d.sampleLook))) || compileTemplate(d.parsed,facts).cleanHash === compileTemplate(d.parsed).cleanHash) return {};
      return at(await again(d,signal,true)) ? facts : {};
    } catch { return {}; }
  }
  /** 保存前按正式写作的路径试写几份，再渲染其中两份（选填全空的、全部填满的），和来样比。只在本机进行。 */
  async function checkMaster(d,compiled,signal) {
    // 检查本身出了错，旧内容清没清干净就说不准：照样能预览，不让存。
    const { stops, notes, papers } = attempt(() => (options.checkTemplate ?? checkTemplate)(d.parsed,compiled),{stops:[{text:UNSURE}],notes:[],papers:{}}), known = [...(isDamaged(compiled.cleanDocx) ? [DAMAGED] : []),...compiled.notes].map(text => ({text}));
    const seen = await examine(signal,async (live,sure) => {
      const list = Object.values(papers);
      // 导入时没量成的，这时再试一次。
      const [look,...found] = await Promise.all([sure ? again(d,live,true) : until(live,Promise.resolve(d.sampleLook)).then(look => look || again(d,live)),...list.map(p => layout.measure(p.docx,live,{sure}))]);
      return { sample:look && placeSample(look,d.order,d.parsed.blocks), papers:list.map((p,i) => [p,found[i]]) };
    });
    return verdict([...known,...notes,...seen.issues],seen,stops);
  }
  /** 成品没有来样可比，只看它自己。旧版母版丢失的位置直接从文件结构判断。 */
  async function checkProduct(template,fields,bodyMarkdown,signal) {
    const paper = attempt(() => paintProduct(template,fields,bodyMarkdown),null), known = [...(isDamaged(template.cleanDocx) ? [{text:DAMAGED}] : []),...(paper?.notes || [])];
    if (!paper || known[0]?.text === DAMAGED) return verdict(known,{});
    const seen = await examine(signal,async (live,sure) => ({ papers:[[paper,await layout.measure(paper.docx,live,{sure})]] }));
    return verdict([...known,...seen.issues],seen);
  }
  // 断网时反复点也算在操作，别让内容过期被清掉。已经过期的，不能再说内容还在。
  function keep(x, error, note) {
    if (!x || x.expires <= Date.now()) return error;
    if (transient(error)) x.expires = Date.now()+ttl;
    return reassure(error,note);
  }
  // 内容没问题、只是还没生成出来时，先收进任务，重试不用重填。修订号照常加一，并记下是哪一版改了哪几项。真的加了才返回新修订号。
  function hold(job, next) {
    const changed = Object.keys(next.fields).filter(key => next.fields[key] !== job.fields[key]);
    if (next.bodyMarkdown !== job.bodyMarkdown) changed.push('bodyMarkdown');
    if (changed.length) {
      job.unseen ||= {since:job.jobRevision,at:new Map()};
      job.jobRevision++;
      for (const key of changed) job.unseen.at.set(key,job.jobRevision);
    }
    Object.assign(job,next);
    return changed.length ? job.jobRevision : null;
  }
  /** 核对修订号，把这次交来的字段和正文并到任务已有的内容上。有一处不合格就整个不收，任务不变。 */
  function merge(job, args, human) {
    const known = args.expectedRevision ?? (human ? undefined : 1), {unseen} = job;
    // 上次没生成成功的一方手里还是旧修订号，把收进任务的内容重新交一遍就接着做。没交全说明没看过，要先刷新，免得混进成品。
    const resumed = unseen && known >= unseen.since && known < job.jobRevision;
    if (!resumed) conflict(known,job.jobRevision);
    const {given,...edits} = mergeFields(job,args.fields ?? {},human);
    if (args.bodyMarkdown !== undefined) given.add('bodyMarkdown');
    if (resumed && [...unseen.at].some(([key,revision]) => revision > known && !given.has(key))) conflict(known,job.jobRevision);
    if (args.bodyMarkdown !== undefined) check(human || !job.locked.has('bodyMarkdown'),'USER_ONLY','用户手填的正文受保护。');
    if (human && args.bodyMarkdown !== undefined) edits.locked.add('bodyMarkdown');
    const written = typeof args.bodyMarkdown === 'string' ? tidy(args.bodyMarkdown) : args.bodyMarkdown;
    const bodyMarkdown = written === undefined ? job.bodyMarkdown : human || typeof written !== 'string' ? written : plain(written);
    if (bodyMarkdown || args.bodyMarkdown !== undefined) {
      check(job.manifest.flow, 'NO_FLOW','此模板仅支持填写字段。');
      check(!bodyLines(bodyMarkdown,job.manifest.maxHeadingLevel).some(line => line.level && bareNumber.test(line.value)),
        'BAD_BODY','正文里有一个标题只有编号，没有文字。请补上文字，或删掉这一行。');
    }
    // 落款和日期空着时先请本人核对一次，本人提交过核对卡后不再拦。
    return {...edits,bodyMarkdown,confirmed:human || job.confirmed === true};
  }
  async function render(args,exec,human = false) {
    // 目录填错要在联网之前说，不让用户白等。
    const chosen = human && typeof args.outputDir === 'string' ? args.outputDir.trim().replace(/^["“](.*)["”]$/,'$1') : '';
    check(!chosen || isAbsolute(chosen),'BAD_FOLDER','保存目录要填完整的路径，请从盘符或根目录写起，例如 '+(process.platform === 'win32' ? 'D:\\公文' : '/Users/我的名字/Documents')+'。');
    const sessionId = exec.agent?.id || exec.sessionId, own = human ? jobs.get(args.jobId) : null;
    // 本人填的先收进任务再联网。断了网、刷新了都不会丢，助手也改不了。
    let reserved = null, held;
    // 已经点了取消的，一个字也不收。
    check(!exec.signal?.aborted,'CANCELLED','已取消，没有继续处理。需要时请重新操作。');
    if (own && own.expires > Date.now()) {
      stale(typeof sessionId === 'string' && sessionId.trim());
      validateSession(own,sessionId);
      idle(own);
      // 空着的日期算不算本人看过，等真的往下走了才记。
      const {confirmed,...kept} = merge(own,args,true);
      reserved = hold(own,kept);
      held = own.jobRevision;
      // 收下就算操作过一次，等联网的工夫不会过期。
      own.expires = Date.now()+ttl;
    }
    let env;
    try { env = await online(exec.signal); } catch (e) { throw keep(jobs.get(args.jobId),e,human ? '填好的内容都还在，稍后再点一次即可。' : ''); }
    stale(typeof sessionId === 'string' && sessionId.trim());
    const candidates = [...jobs.values()].filter(j => j.sessionId === sessionId && j.expires > Date.now());
    if (!args.jobId && !human && candidates.length !== 1) return {status:'SELECT_JOB',candidates:candidates.map(({jobId,templateName,jobRevision}) => ({jobId,templateName,jobRevision}))};
    // 本人提交的要说清是哪一份，不替他挑。
    const job = args.jobId || human ? jobs.get(args.jobId) : candidates[0];
    validate(job,env,sessionId);
    return locked(job,env,async () => {
      // 联网的工夫别的窗口又交了新的，以后交的为准，不拿这一次的盖回去。
      if (held !== undefined) conflict(held,job.jobRevision);
      const merged = merge(job,args,human), {bodyMarkdown,confirmed,...edits} = merged;
      const {jobId,templateId,version,cleanHash} = job;
      // 刚才收进任务时已经加过修订号的，不再加一次。
      const pin = {jobId,jobRevision:reserved === job.jobRevision ? reserved : job.jobRevision+1,templateId,version};
      const missing = missingFields(job.manifest,edits.fields,bodyMarkdown);
      if (!confirmed) missing.push(...blankClosing(job.manifest,edits.fields));
      const next = {...merged,jobRevision:pin.jobRevision,unseen:null};
      function commit() {
        if (!human) {
          const source = bind(env,exec);
          job.turn = source.turn;
          job.callId = source.callId;
        }
        Object.assign(job,next);
      }
      if (missing.length) {
        commit();
        // 正文的问题现在就告诉助手，免得用户补完字段、生成出来才发现要重写。这一次没交正文的不再催。
        const found = human || args.bodyMarkdown === undefined ? [] : bodyNotes({manifest:job.manifest,fields:edits.fields,bodyMarkdown,bodyLocked:edits.locked.has('bodyMarkdown')});
        return {...pin,kind:'gongwen-draft-supplement',status:'WAITING_USER',draftPreserved:true,missing,...(found.length ? {contentNotes:found} : {}),
          hint:found.length ? '草稿已保留。请先按 contentNotes 改好正文，把 expectedRevision 填 '+pin.jobRevision+' 再调用一次，只改一次；核对后确实没有问题就不用改。然后等待用户在核对卡补充，停止重复调用。' :
            '草稿已保留，请等待用户在核对卡补充，停止重复调用。'};
      }
      let sound = true, outputPath, audit;
      try {
        const detail = await env.client.detail(templateId,version);
        check(detail.cleanHash === cleanHash,'HASH_MISMATCH','这份模板的内容和开始写作时不一样了，请重新开始写作。');
        const cleanDocx = await env.client.download(templateId,version,cleanHash);
        validate(job,env,sessionId);
        const template = {...detail,cleanDocx};
        sound = false;
        const product = renderDocument({...template,fields:edits.fields,bodyMarkdown});
        sound = true;
        audit = product.audit;
        audit.layout = await checkProduct(template,edits.fields,bodyMarkdown,env.client.signal);
        audit.notes = contentNotes({docType:detail.docType,manifest:job.manifest,fields:edits.fields,bodyMarkdown,bodyLocked:edits.locked.has('bodyMarkdown')});
        const dir = [chosen,options.outputDir,job.workspace].find(path => typeof path === 'string' && isAbsolute(path)) || join(homedir(),'Documents','小智办公');
        await mkdir(dir,{recursive:true});
        outputPath = join(await located(dir),'公文-'+randomUUID()+'.docx');
        validate(job,env,sessionId);
        const handle = await open(outputPath,'wx',0o600);
        try {
          try { await handle.writeFile(product.docx,{signal:env.client.signal}); } finally { await handle.close(); }
          validate(job,env,sessionId);
        } catch (error) { attempt(() => remove(outputPath)); throw error; }
      } catch (e) {
        env.client.verify();
        const error = safeError(e);
        if (!sound) throw broken(error);
        if (jobs.get(jobId) !== job) throw error;
        hold(job,merged);
        throw keep(job,error,human ? '填好的内容都还在，稍后再点一次即可。' : '本次的字段和正文已暂存，请把 expectedRevision 填 '+job.jobRevision+' 再调用一次，不用重发正文。');
      }
      commit();
      job.outputPath = outputPath;
      job.outputs.set(job.jobRevision,outputPath);
      const result = {...pin,kind:'gongwen-generated-result',status:'GENERATED',outputPath,audit};
      if (human) record(job,result);
      return result;
    });
  }
  // editing 表示用户这次带着新的修改来。
  // quick 的几步只用本机的草稿，十分钟内核对过账号的不再联网，免得每点一下都等网络。切换账号时宿主会通知，草稿和核对结果一起作废。
  // 保存没等到回音的除外，要先看模板库里是不是已经有了。
  async function draftAction(id,signal,run,{quick,editing} = {}) {
    let env;
    if (quick && recent && Date.now() < recent.until && !drafts.get(id)?.sent?.size) env = recent;
    else try { env = await online(signal); }
    catch (e) { throw keep(drafts.get(id),e,'核对卡上做过的修改都还在。'); }
    const d = drafts.get(id);
    return locked(d,env,async () => {
      try { await settle(d,env,editing); } catch (e) { throw keep(d,e,'核对卡上做过的修改都还在。'); }
      return run(d,env);
    });
  }
  function finish(d,saved) {
    d.saved = {draftId:d.draftId,kind:'gongwen-template-saved',status:'SAVED',...summary(saved),version:saved.version ?? saved.currentVersion,cleanHash:saved.cleanHash};
    endMeasuring(d);
    discard(d.preview?.previewPath);
    for (const key of ['sent','parsed','sampleLook','order','preview']) delete d[key];
    record(d,d.saved);
    return d.saved;
  }
  // 保存没等到回音的，先看模板库里是不是已经有了，免得改名再存又多出一份。
  async function settle(d,env,editing) {
    for (const [key,{draftRevision,target,version,content,before}] of d.sent ?? []) {
      const item = env.items.find(t => !before.has(edition(t)) && t.cleanHash === content.cleanHash && t.name === content.name && t.currentVersion === version && (!target || t.id === target));
      if (!item) continue;
      // 同名同版式的也可能是以前存的，或别的窗口刚升级的。取回来逐项对过，全都一样才算是这一份。
      const detail = await env.client.detail(item.id,version);
      if (!isDeepStrictEqual(Object.fromEntries(Object.keys(content).map(name => [name,detail[name]])),content)) continue;
      if (draftRevision === d.draftRevision && !editing) return finish(d,detail);
      // 后来又改过，存好的就不是现在这份。保存方式没动过的，替用户选好升级那一份，看过再存。
      const chosen = d.meta.overwriteTemplateId === target;
      if (chosen) d.meta = {...d.meta,overwriteTemplateId:item.id,expectedVersion:version};
      discard(d.preview?.previewPath);
      d.preview = null;
      d.draftRevision++;
      d.earlier = {name:item.name,draftRevision:d.draftRevision,notice:'上次已经存好了，名称是「'+item.name+'」。这次的修改还没存，要更新请选择升级那一份。',
        next:chosen ? '已经替您选好，请重新预览后再保存。' : '请核对保存方式，重新预览后再保存。'};
      d.sent.delete(key);
    }
  }
  async function savedDetail(templateId,version,signal) {
    check(typeof templateId === 'string' && templateId.trim());
    check(version == null || (Number.isSafeInteger(version) && version > 0));
    const env = await online(signal);
    return {env,detail:await env.client.detail(templateId,version ?? undefined)};
  }
  function dropProduct(outputPath) {
    discard(productPreviews.get(outputPath)?.path);
    productPreviews.delete(outputPath);
  }
  /** 成品的预览副本。同一份成品只留最新一份，总共最多留 20 份。 */
  async function makePreview(outputPath, bytes, hash, current) {
    const path = await writePreview('output-preview',previewCopy(bytes));
    // 写的过程中切换了账号、退出或者任务过期了，不留下这份副本。
    try { current(); } catch (e) { discard(path); throw e; }
    for (const output of [...productPreviews.keys()]) if (output === outputPath || productPreviews.size >= 20) dropProduct(output);
    productPreviews.set(outputPath,{hash,path});
    return {previewPath:path};
  }
  async function isPreview(path) {
    return previews.has(path) && extname(path) === '.docx' && await lstat(path).then(s=>s.isFile(),()=>false);
  }
  async function savedPreview(env,detail,mode) {
    const {client,issuer,accountId} = env;
    const {id,version,cleanHash} = detail;
    const key = [issuer,accountId,id,version,cleanHash,mode].join('\0');
    const cached = savedPreviews.get(key);
    if (cached && await isPreview(cached) && savedPreviews.get(key) === cached) {
      savedPreviews.delete(key);
      savedPreviews.set(key,cached);
      return cached;
    }
    client.verify();
    if (cached && savedPreviews.get(key) === cached) {
      discard(cached);
      savedPreviews.delete(key);
    }
    const cleanDocx = await client.download(id,version,cleanHash);
    client.verify();
    const bytes = previewDocument({...detail,cleanDocx},mode);
    const path = await writePreview('tpl-preview',bytes,client);
    try {
      client.verify();
      // 另一窗口可能在下载期间已完成同一版本的预览。
      if (savedPreviews.has(key)) {
        discard(path);
        return savedPreviews.get(key);
      }
      for (const [oldest,oldPath] of savedPreviews) {
        if (savedPreviews.size < 20) break;
        if (activeOpens.has(oldPath) || !clearPreview(oldPath)) continue;
        savedPreviews.delete(oldest);
      }
      savedPreviews.set(key,path);
      return path;
    } catch (e) { discard(path); throw e; }
  }
  const remote = {
    async getStatus(signal) {
      try {
        const env = await online(signal);
        return {connected:true,origin:env.client.origin,accountId:env.accountId,items:env.items.map(summary)};
      } catch (error) { return {connected:false,origin:null,accountId:null,items:[],message:safeError(error).message}; }
    },
    async listTemplates(query,signal) { return (await online(signal,query)).items.map(summary); },
    async getTemplateDetail(templateId,version,signal) {
      const {detail} = await savedDetail(templateId,version,signal);
      const {id,name,docType,summary,manifest,updatedAt} = detail;
      return {id,name,docType,summary:summary ?? '',version:detail.version,hasBody:!!manifest?.flow,
        fields:fieldsOf(manifest),...timestamp(updatedAt)};
    },
    async previewTemplate(templateId,version,mode,openExternal,signal) {
      check(mode == null || mode === 'annotated' || mode === 'clean');
      check(openExternal == null || typeof openExternal === 'boolean');
      const {env,detail} = await savedDetail(templateId,version,signal);
      const previewMode = mode ?? 'annotated';
      const previewPath = await savedPreview(env,detail,previewMode);
      env.client.verify();
      check(previews.has(previewPath),'NOT_FOUND','预览已失效，请重新预览。');
      if (openExternal === true) {
        activeOpens.set(previewPath,(activeOpens.get(previewPath) || 0)+1);
        try {
          const real = await located(previewPath).catch(()=>null);
          check(real === previewPath && await isPreview(previewPath),'NOT_FOUND','预览已失效，请重新预览。');
          env.client.verify();
          try { await (options.openExternal || openExternally)(real); }
          catch { throw new TemplateError('OPEN_FAILED','未能唤起本机 Word/WPS，请使用右侧预览或手动打开文件路径。'); }
        } finally {
          const remaining = activeOpens.get(previewPath)-1;
          if (remaining) activeOpens.set(previewPath,remaining);
          else activeOpens.delete(previewPath);
        }
        env.client.verify();
      }
      return {templateId:detail.id,version:detail.version,mode:previewMode,previewPath,opened:openExternal === true};
    },
    async deleteTemplate(templateId,expectedVersion,signal) {
      const env = await online(signal);
      const item = env.items.find(i => i.id === templateId);
      // 已经不在了就是删除成功，可能是上次删完没收到回音。
      if (item) {
        outdated(expectedVersion,item.currentVersion);
        await env.client.delete(templateId,expectedVersion);
        recent = undefined;
      }
      return {deleted:true};
    },
    getImportDraft(draftId,page,pageSize,quick) {
      return draftAction(draftId,null,(d,env) => {
        if (d.saved) return d.saved;
        const {blocks,warnings} = d.parsed, asked = awaiting(d.parsed), notes = imageNotes(d.parsed), images = d.parsed.images.map(img => notes[img.id] ? {...img,note:notes[img.id]} : img);
        check(Number.isSafeInteger(page) && page>0 && Number.isSafeInteger(pageSize) && pageSize>0 && pageSize<=100);
        return {draftId,draftRevision:d.draftRevision,...d.meta,...(d.earlier ? {notice:d.earlier.notice} : {}),templates:env.items.map(summary),total:blocks.length,images,warnings,
          ...draftSummary(blocks),askedCount:asked.size,outline:reviewed(d.parsed),metaNotes:nameNotes(d.meta),
          blocks:blocks.slice((page-1)*pageSize,page*pageSize).map(b => ({...reviewBlock(b),...(asked.has(b.id) ? {asked:true} : {})}))};
      },{quick:quick === true});
    },
    listPickLines(draftId,item,from,query) {
      return draftAction(draftId,null,d => {
        unsaved(d);
        check(typeof item === 'string' && (from == null || Number.isSafeInteger(from) && from >= 0) && (query == null || typeof query === 'string' && query.length <= 100));
        const list = pickList(d.parsed,item,{from:from ?? undefined,query:query ?? ''});
        check(list);
        return {draftRevision:d.draftRevision,...list};
      },{quick:true});
    },
    updateImportDraft(draftId,expectedRevision,patch) {
      return draftAction(draftId,null,(d,env) => {
        unsaved(d);
        sameDraft(d,expectedRevision);
        edit(d,patch,env.items,discard);
        return {draftId,draftRevision:d.draftRevision};
      },{quick:true,editing:true});
    },
    previewImportDraft(draftId,expectedRevision,mode) {
      return draftAction(draftId,null,async (d,env) => {
        unsaved(d);
        sameDraft(d,expectedRevision);
        check(mode == null || mode === 'annotated' || mode === 'clean');
        const previewMode = mode === 'clean' ? 'clean' : 'annotated';
        // 等来样的位置也算在这次检查的时限里。
        const [facts,compiled,checked] = await timed(env.client.signal,async live => {
          const facts = await measuredFacts(d,live), compiled = compileTemplate(d.parsed,facts);
          return [facts,compiled,await checkMaster(d,compiled,live)];
        });
        const bytes = previewDocument(compiled,previewMode);
        const previewPath = await writePreview('preview',bytes,env.client);
        try { validate(d,env); } catch (e) { discard(previewPath); throw e; }
        discard(d.preview?.previewPath);
        d.preview = {previewPath,draftRevision:d.draftRevision,cleanHash:compiled.cleanHash,compileAudit:compiled.compileAudit};
        // 保存时要照预览用的同一个事实编译，否则存的和看到的不是一份。
        d.facts = facts;
        d.stop = checked.status === 'stop' ? checked.issues[0].text : '';
        return {...d.preview,mode:previewMode,layout:checked};
      },{quick:true});
    },
    // 只读本机文件，不联网。每次都看成品现在的内容，没改过就沿用上次的副本。
    async previewOutput(outputPath) {
      // 重启后或者任务早已过期的，没有所属的任务，照样能看。
      const started = epoch, owner = [...jobs.values()].find(j => [...j.outputs.values()].includes(outputPath));
      const current = () => stale(started === epoch && (!owner || jobs.get(owner.jobId) === owner));
      const found = ok => check(ok,'NOT_FOUND','成品文件已不在原位置，请重新生成。');
      found(typeof outputPath === 'string' && isAbsolute(outputPath) && productName.test(basename(outputPath)));
      const exists = await lstat(outputPath).then(stat => stat.isFile(), () => false);
      current();
      found(exists);
      const bytes = await readSample(outputPath);
      current();
      const hash = sha256(bytes), known = productPreviews.get(outputPath), ready = known?.hash === hash && await isPreview(known.path);
      current();
      if (ready) return {previewPath:known.path};
      // 两个窗口同时打开同一份成品时，只做一份预览。
      const key = [started,owner?.jobId,outputPath,hash].join('\n'), making = previewing.get(key) || makePreview(outputPath,bytes,hash,current).finally(() => previewing.delete(key));
      previewing.set(key,making);
      const made = await making;
      current();
      return made;
    },
    async openDocument(kind,targetId,revision,sessionId,signal) {
      check(kind === 'preview' || kind === 'output');
      check(typeof targetId === 'string' && targetId.trim());
      stale(typeof sessionId === 'string' && sessionId.trim());
      const env = await online(signal);
      const record = kind === 'preview' ? drafts.get(targetId) : jobs.get(targetId);
      // 重启后写作记录没了，但成品还在原处，别让用户以为要重做。
      check(record || kind === 'preview','NOT_FOUND','这次写作的记录已经失效，不能从这里打开。成品文件不受影响，请按卡片上的路径直接打开。');
      validate(record,env,sessionId);
      const pinned = kind === 'output' && revision != null;
      const found = ok => check(ok,'NOT_FOUND',pinned ? '该版本的成品文件已失效，请重新生成或查看最新版本。' : '请先生成预览或成品文档。');
      if (kind === 'preview' && revision != null) found(revision === record.preview?.draftRevision);
      if (pinned) found(Number.isSafeInteger(revision));
      const resolvePath = () => kind === 'preview' ? record.preview?.previewPath :
        pinned ? record.outputs.get(revision) : record.outputPath;
      const targetPath = resolvePath();
      found(typeof targetPath === 'string' && isAbsolute(targetPath) && extname(targetPath).toLowerCase() === '.docx');
      if (kind === 'preview') found(previews.has(targetPath));
      const real = await located(targetPath).catch(() => null);
      found(real && extname(real).toLowerCase() === '.docx');
      // 生成的文件应仍是普通文件，拒绝被替换为软链接的记录。
      found(await lstat(targetPath).then(stat => stat.isFile(), () => false));
      validate(record,env,sessionId);
      found(resolvePath() === targetPath && (kind !== 'preview' || previews.has(targetPath)));
      try {
        await (options.openExternal || openExternally)(real);
      } catch {
        throw new TemplateError('OPEN_FAILED','未能唤起本机 Word/WPS，请使用右侧预览或手动打开文件路径。');
      }
      return {opened:true,path:real};
    },
    confirmImportDraft(draftId,expectedRevision,expectedCleanHash,sessionId,signal) {
      return draftAction(draftId,signal,async (d,env) => {
        stale(typeof sessionId === 'string' && sessionId.trim() && sessionId === d.sessionId);
        sameDraft(d,expectedRevision);
        check(expectedCleanHash && expectedCleanHash === (d.saved?.cleanHash || d.preview?.cleanHash),'HASH_MISMATCH','请重新预览当前版本。');
        if (d.saved) return d.saved;
        const open = openDoubts(d.parsed).length;
        check(!open,'DOUBTS','还有 '+open+' 处识别没有把握，请先在核对卡上方逐项确认。');
        check(!d.stop,'VERIFY','这份模板还不能保存。'+d.stop+'。');
        const compiled = compileTemplate(d.parsed,d.facts);
        check(expectedCleanHash === compiled.cleanHash,'HASH_MISMATCH','预览已变化，请重新核对。');
        const {name,docType,summary:description,overwriteTemplateId,expectedVersion} = d.meta;
        const {manifest,bindings,prototypes,cleanHash,cleanDocx} = compiled;
        const clientRequestId = requestId(d,cleanHash);
        validate(d,env,sessionId);
        const content = {name,docType,summary:description,manifest,bindings,prototypes,cleanHash};
        // 第一次发出去之前库里就有的，不会是这次存的。
        const before = d.sent.get(clientRequestId)?.before ?? new Set(env.items.map(edition));
        d.sent.set(clientRequestId,{before,draftRevision:d.draftRevision,target:overwriteTemplateId,version:overwriteTemplateId ? expectedVersion+1 : 1,content:JSON.parse(JSON.stringify(content))});
        let saved;
        try {
          saved = await env.client.save(overwriteTemplateId,{clientRequestId,expectedVersion,...content},cleanDocx);
        } catch (e) {
          if (transient(e)) throw new TemplateError(e.code,e.message+'模板可能已经存好，再点一次保存即可，不会存成两份。');
          if (e.code !== 'CANCELLED') d.sent.delete(clientRequestId);
          throw reassure(e,'');
        }
        env.client.verify();
        recent = undefined;
        check(saved.cleanHash === cleanHash,'HASH_MISMATCH','服务器返回的模板和刚保存的不一致，请到模板库里预览核对这一份。');
        // 已经存进模板库了。这时即使切到了别的对话，也要记成已保存，免得再存一遍。
        return finish(d,saved);
      });
    },
    async cancelImportDraft(draftId) {
      const d = drafts.get(draftId);
      stale(d);
      unsaved(d);
      check(!d.busy,'BUSY','上一步还在处理，请等几秒再取消。');
      // 取消仅销毁本机内容，断网时也应能立即清理。
      validateSession(d);
      discard(d.preview?.previewPath);
      drafts.delete(draftId);
      endMeasuring(d);
      const note = d.sent.size ? '本机草稿已取消；刚才那次保存可能已经成功，请到模板库里看一下。' :
        d.earlier && '本机草稿已取消；上次存好的「'+d.earlier.name+'」还在模板库里。';
      const result = {kind:'gongwen-template-cancelled',draftId,status:'CANCELLED',...(note ? {note} : {})};
      record(d,result);
      return result;
    },
    async getWritingJob(jobId) {
      let env;
      try { env = await online(); } catch (e) { throw keep(jobs.get(jobId),e,'填好的内容都还在。'); }
      const j = jobs.get(jobId);
      validate(j,env);
      return {jobId,jobRevision:j.jobRevision,templateId:j.templateId,templateName:j.templateName,version:j.version,
        hasBody:!!j.manifest.flow,bodyMarkdown:j.bodyMarkdown,
        fields:{...j.fields},slots:schema(j.manifest),protected:[...j.locked],missing:missingFields(j.manifest,j.fields,j.bodyMarkdown),
        unconfirmed:j.confirmed ? [] : blankClosing(j.manifest,j.fields).map(s => s.key)};
    },
    submitSupplementAndRender(jobId,expectedRevision,userFields,outputDir,sessionId,signal) {
      check(isObject(userFields));
      const {bodyMarkdown,...fields} = userFields;
      return render({jobId,expectedRevision,fields,bodyMarkdown,outputDir},{sessionId,signal},true);
    }
  };
  return {stage,prepare,render,remote,dispose};
}

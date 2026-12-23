import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { constants, unlinkSync } from 'node:fs';
import { open, realpath, mkdir, lstat } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, basename, extname, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { createApiClient } from '../api-client.js';
import { toToolOutput } from '../tool-output.js';
import { check, isObject, safeError, sha256, TemplateError } from './common.js';
import { INPUT_LIMIT } from './zip.js';
import { parseDocx, fingerprints, MAIN, LEGACY_MESSAGE } from './ooxml-parser.js';
import { flowEligible } from './blocks.js';
import { compileTemplate } from './ooxml-compiler.js';
import { answer, awaiting, clearable, openDoubts, overview, pick, pickList } from './review.js';
import { change } from './edit.js';
import { checkSample } from './sample-check.js';
import { createLayoutChecker, hasPageNumber, isDamaged, refill, sampleDocument, withoutControls } from './layout.js';
import { blankClosing, contentNotes } from './content.js';
import { schema, missingFields, bodyLines, previewCopy, previewDocument, renderDocument, sampleValueForSlot, plain } from './ooxml-renderer.js';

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
const conflict = (expected, actual) => check(expected === actual,'REVISION_CONFLICT','内容已更新，请刷新核对卡，当前修订号为 ' + actual + '。');
const stale = ok => check(ok,'NOT_FOUND','任务已失效或不属于当前账号与会话。');
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const sameRef = (a,b) => Boolean(a && b) && (a === b || (a[CORDIS_ORIGINAL] ?? a) === (b[CORDIS_ORIGINAL] ?? b));
// 插件生成的成品文件名，重启后也能据此认出，不依赖仍在内存里的写作任务。
const productName = /^公文-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.docx$/;
const launch = promisify(execFile);
function openExternally(filePath) {
  const options = {timeout:10000,windowsHide:true};
  if (process.platform === 'win32') return launch('rundll32.exe',['url.dll,FileProtocolHandler',filePath],options);
  return launch(process.platform === 'darwin' ? 'open' : 'xdg-open',[filePath],options);
}
function templateName(filePath, {blocks,docType}) {
  const clean = s => s.length >= 2 && s.length <= 40 && !fingerprints(s).length && !/[{}⟦⟧]/.test(s);
  let stem = basename(filePath,extname(filePath)).normalize('NFKC').replace(/\s+/g,'')
    .replace(/(?:19|20)\d{2}版|[(（]\d{1,3}[）)]$/g,'');
  for (const mark of fingerprints(stem)) stem = stem.replace(mark,'');
  stem = stem.replace(/(?:19|20)\d{2}(?:[-._年]?\d{1,2}(?:[-._月]?\d{1,2}日?)?月?)?年?|\d+号/g,'')
    .replace(/[()[\]【】〔〕《》「」]/g,'')
    .replace(/(?:v(?:ersion)?\d+(?:\.\d+)*|第?\d+版|最终版|修订版|定稿版?|副本|[-_.])+$/i,'')
    .replace(/^[-_.]+|[-_.]+$/g,'').replace(/[-_.]{2,}/g,'-');
  if (clean(stem)) return stem;
  const type = docType && docType !== '公文' ? docType : '';
  const head = blocks.find(b => b.role === 'red_head' && b.disposition === 'KEEP')?.text.replace(/\s+/g,'') || '';
  if (head) {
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
  const valid = ok => check(ok,'BAD_FILE','请选择不超过 20 MiB 的本地 .docx 文件。');
  function validateExtension(name) {
    const ext = extname(name).toLowerCase();
    check(ext !== '.doc' && ext !== '.wps', 'BAD_FILE', LEGACY_MESSAGE);
    valid(ext === '.docx');
  }
  valid(typeof path === 'string');
  validateExtension(path);
  const file = await realpath(path);
  validateExtension(file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    valid(stat.isFile() && stat.size > 0 && stat.size <= INPUT_LIMIT);
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const {bytesRead} = await handle.read(data,offset,data.length-offset,offset);
      valid(bytesRead);
      offset += bytesRead;
    }
    valid((await handle.stat()).size === data.length);
    return data;
  } finally { await handle.close(); }
}
const conflicting = '这样改和其他内容有冲突，没有生效。请换一段，或在「逐段查看和修改」里直接设置。';
function edit(d, patch, items, clearPreview) {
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
    check(!patch.overwriteTemplateId || target);
    if (target && patch.expectedVersion != null) conflict(patch.expectedVersion,target.currentVersion);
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
  clearPreview(d.preview?.previewPath);
  d.preview = null;
  d.meta = meta;
  d.parsed = {...parsed,images};
  d.draftRevision++;
}
function mergeFields(job, input, human) {
  const fields = {...job.fields}, locked = new Set(job.locked), seen = new Set();
  check(isObject(input));
  const slots = schema(job.manifest);
  for (const [alias,value] of Object.entries(input)) {
    if (value === null) continue;
    const matches = slots.filter(s => s.key === alias || s.label === alias);
    check(matches.length === 1 && !seen.has(matches[0].key),'UNKNOWN_FIELD','请使用唯一字段键，可选 ' + slots.map(s => s.key).join('、'));
    const {key,label,policy,kind} = matches[0];
    seen.add(key);
    check(human || (policy !== 'user_only' && !locked.has(key)), 'USER_ONLY','该字段只允许用户在核对卡中填写。');
    check(typeof value === 'string' && value.length <= (kind === 'single' ? 500 : 8000)
      && !(kind === 'single' && /[\r\n]/.test(value)) && !/⟦GWT:|\{\{/.test(value),'BAD_VALUE',
      '字段「'+label+'」不符合要求（单行上限 500 字且不可换行，多行上限 8000 字，且不可含模板标记）。');
    fields[key] = human ? value : plain(value);
    if (human) locked.add(key);
  }
  return {fields,locked};
}
export function createStore(ctx, options = {}) {
  const drafts = new Map(), jobs = new Map(), previews = new Set();
  const savedPreviews = new Map(), productPreviews = new Map(), previewing = new Map(), activeOpens = new Map();
  const layout = createLayoutChecker(ctx,options);
  const ttl = options.ttlMs ?? 30*60*1000;
  // 来样只为测量短暂留在内存。草稿保存、取消、过期或账号切换时立即中止并释放。
  function endMeasuring(d) { d.measuring?.abort(Error('草稿已结束')); }
  function clearPreview(path) {
    if (!previews.has(path)) return;
    remove(path);
    previews.delete(path);
  }
  function clear() {
    for (const d of drafts.values()) endMeasuring(d);
    drafts.clear();
    jobs.clear();
    savedPreviews.clear();
    productPreviews.clear();
    layout.clear();
    for (const path of previews) {
      try { clearPreview(path); } catch { /* 下次清理重试 */ }
    }
  }
  const api = createApiClient(ctx, {...options,invalidate:clear});
  const timer = setInterval(() => {
    for (const map of [drafts,jobs]) for (const [id,x] of map) {
      if (!x.busy && Date.now() > x.expires) {
        map.delete(id);
        endMeasuring(x);
        try { clearPreview(x.preview?.previewPath); } catch { /* 退出时重试 */ }
      }
    }
  },Math.min(30000,options.ttlMs || 30000));
  timer.unref();
  process.on('exit',clear);
  function dispose() {
    clearInterval(timer);
    api.dispose();
    process.off('exit',clear);
  }
  async function online(signal,query) {
    const client = await api.open(signal);
    const { accountId,items } = await client.list(query);
    client.verify();
    check(Array.isArray(items));
    return {client,items,accountId:String(accountId),issuer:client.issuer};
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
    check(!x.busy,'BUSY','正在处理，请稍后刷新。');
    x.busy = true;
    try { return await run(); } finally { x.busy = false; }
  }
  async function stage({filePath},exec) {
    const env = await online(exec.signal);
    const sample = await readSample(filePath);
    const parsed = parseDocx(sample);
    env.client.verify();
    check([...drafts.values()].filter(d => d.parsed).length < 5,'LIMIT','请先处理已有导入草稿。');
    const draftId = randomUUID(), draftRevision = 1;
    const meta = {name:templateName(filePath,parsed),docType:parsed.docType,summary:'',overwriteTemplateId:null,expectedVersion:null};
    // 后台量好来样的红线和页码位置，草稿里只留下测量数字。
    const measuring = new AbortController();
    drafts.set(draftId,{ ...bind(env,exec),draftId,draftRevision,meta,parsed,measuring,numbered:hasPageNumber(sample),
      sampleLayout:layout.measure(withoutControls(sample),AbortSignal.any([measuring.signal,AbortSignal.timeout(ttl)]),{sure:true}) });
    // 助手会照着数字转告用户，只给用户真正要处理的数量，不给段落总数。
    const {items,doubts,cleared} = overview(parsed), asked = awaiting(parsed), doubtCount = doubts.length, hintCount = items.filter(x => x.hint).length, imageCount = parsed.images.filter(img => img.supported).length;
    const pendingCount = parsed.blocks.filter(b => b.disposition === 'REVIEW' && !asked.has(b.id)).length;
    const todo = [doubtCount && '有 '+doubtCount+' 处需要点选',pendingCount && '有 '+pendingCount+' 段待确认',imageCount && '有 '+imageCount+' 张图片要决定是否保留'].filter(Boolean);
    // 默认清除的旧内容不用用户处理，只说一声有这回事。
    const swept = cleared.map(x => ({contents_text:'旧目录',body_text:'旧正文里的表格',appendix_text:'旧附件'})[x.id]).join('和');
    return {kind:'gongwen-template-review',draftId,draftRevision,doubtCount,hintCount,pendingCount,imageCount,
      hint:'请转告用户：核对卡上'+(todo.length ? todo.join('，') : '没有需要点选的地方')+'。'+(hintCount ? '有 '+hintCount+' 项标着「建议看一眼」，不影响保存。' : '')+(swept && swept+'已默认清除，需要时可在卡上改为逐段处理。')+'看一眼六项识别结果，认错的点「改」指给它看，预览后自行保存。'};
  }
  async function prepare({templateId,templateName},exec) {
    const env = await online(exec.signal);
    const matches = env.items.filter(i => templateId ? i.id === templateId : i.name === templateName);
    if (matches.length !== 1) return {status:'SELECT_TEMPLATE', candidates:env.items.map(summary)};
    const item = matches[0];
    const detail = await env.client.detail(item.id,item.currentVersion);
    env.client.verify();
    const {manifest,version,cleanHash} = detail;
    check(detail.id === item.id && version === item.currentVersion && /^[a-f0-9]{64}$/.test(cleanHash));
    const fields = schema(manifest), jobId = randomUUID(), jobRevision = 1;
    const prototypes = typeof detail.prototypes === 'string' && detail.prototypes ? JSON.parse(detail.prototypes) : detail.prototypes;
    const maxHeadingLevel = manifest.flow ? ([0,1,2,3].includes(manifest.maxHeadingLevel) ? manifest.maxHeadingLevel : 2) : 0;
    const pin = {jobId,jobRevision,templateId:item.id,version};
    check(jobs.size < 100,'LIMIT','写作任务数量已达上限。');
    jobs.set(jobId,{...bind(env,exec),...pin,templateName:item.name,cleanHash,workspace:exec.agent?.cwd,
      manifest:{fields,flow:!!manifest.flow,maxHeadingLevel},fields:{},bodyMarkdown:'',locked:new Set(),outputs:new Map()});
    return {...pin,fields,bodyGuide:{outline:manifest.flow ? '缘由、事项、要求' : '仅填字段',tone:'正式、准确、简洁',
      maxHeadingLevel,hasBody:!!manifest.flow,availableStyles:Object.keys(prototypes || {}),maxParagraphs:2000,
      modelFields:fields.filter(f=>f.policy === 'model').map(f=>f.key),
      userOnlyFields:fields.filter(f=>f.policy === 'user_only').map(f=>f.key)}};
  }
  // 导入时把来样内容填回母版，与来样比对，只在本机进行。按填回后的内容缓存，切换预览模式不重复渲染。
  async function checkMaster(d,compiled,signal) {
    const rest = {damaged:isDamaged(compiled.cleanDocx),notes:[...compiled.notes,...checkSample(compiled,d.parsed)],numbered:d.numbered,
      removed:d.parsed.blocks.some(b => b.part === MAIN && b.disposition === 'REMOVE' && b.text.trim() && !b.readOnly)};
    try {
      const docx = refill(compiled,d.parsed.blocks);
      return await layout.compare(() => d.sampleLayout,sure => layout.measure(docx,signal,{cache:true,sure}),rest);
    } catch { return layout.verdict(null,null,rest); }
  }
  // 来样不留存，生成时改与母版的示例稿比对。旧版母版丢失的位置直接从文件结构判断。
  async function checkProduct(template,docx,signal) {
    if (isDamaged(template.cleanDocx)) return layout.verdict(null,null,{damaged:true});
    try {
      const reference = sampleDocument(template);
      return await layout.compare(sure => layout.measure(reference,signal,{cache:true,sure}),sure => layout.measure(docx,signal,{sure}),
        {firstPageLines:true,numbered:hasPageNumber(template.cleanDocx)});
    } catch { return layout.verdict(null,null); }
  }
  async function render(args,exec,human = false) {
    const env = await online(exec.signal);
    const sessionId = exec.agent?.id || exec.sessionId;
    stale(typeof sessionId === 'string' && sessionId.trim());
    const candidates = [...jobs.values()].filter(j => j.sessionId === sessionId && j.expires > Date.now());
    if (!args.jobId && !human && candidates.length !== 1) return {status:'SELECT_JOB',candidates:candidates.map(({jobId,templateName,jobRevision}) => ({jobId,templateName,jobRevision}))};
    const job = args.jobId ? jobs.get(args.jobId) : candidates[0];
    validate(job,env,sessionId);
    return locked(job,env,async () => {
      if (human || args.expectedRevision != null || job.jobRevision !== 1) conflict(args.expectedRevision,job.jobRevision);
      const edits = mergeFields(job,args.fields ?? {},human);
      if (args.bodyMarkdown !== undefined) check(human || !job.locked.has('bodyMarkdown'),'USER_ONLY','用户手填的正文受保护。');
      if (human && args.bodyMarkdown !== undefined) edits.locked.add('bodyMarkdown');
      const bodyMarkdown = args.bodyMarkdown === undefined ? job.bodyMarkdown :
        human || typeof args.bodyMarkdown !== 'string' ? args.bodyMarkdown : plain(args.bodyMarkdown);
      if (bodyMarkdown || args.bodyMarkdown !== undefined) {
        check(job.manifest.flow, 'NO_FLOW','此模板仅支持填写字段。');
        bodyLines(bodyMarkdown,job.manifest.maxHeadingLevel);
      }
      const {jobId,templateId,version,cleanHash} = job;
      const pin = {jobId,jobRevision:job.jobRevision+1,templateId,version};
      const missing = missingFields(job.manifest,edits.fields,bodyMarkdown);
      // 落款和日期空着时先请本人核对一次，本人提交过核对卡后不再拦。
      const confirmed = human || job.confirmed === true;
      if (!confirmed) missing.push(...blankClosing(job.manifest,edits.fields));
      const next = { ...edits,bodyMarkdown,confirmed,jobRevision:pin.jobRevision };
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
        return {...pin,kind:'gongwen-draft-supplement',status:'WAITING_USER',draftPreserved:true,missing,
          hint:'草稿已保留，请等待用户在核对卡补充，停止重复调用。'};
      }
      const detail = await env.client.detail(templateId,version);
      check(detail.id === templateId && detail.version === version && detail.cleanHash === cleanHash,'HASH_MISMATCH','模板版本已变化。');
      const cleanDocx = await env.client.download(templateId,version,cleanHash);
      validate(job,env,sessionId);
      const template = {...detail,cleanDocx};
      const {docx,audit} = renderDocument({...template,fields:edits.fields,bodyMarkdown});
      audit.layout = await checkProduct(template,docx,env.client.signal);
      audit.notes = contentNotes({docType:detail.docType,manifest:job.manifest,fields:edits.fields,bodyMarkdown,bodyLocked:edits.locked.has('bodyMarkdown')});
      const dir = (human && args.outputDir) || options.outputDir || job.workspace || join(homedir(),'Documents','小智办公');
      check(typeof dir === 'string' && isAbsolute(dir));
      await mkdir(dir,{recursive:true});
      const outputPath = join(await realpath(dir),'公文-'+randomUUID()+'.docx');
      validate(job,env,sessionId);
      const handle = await open(outputPath,'wx',0o600);
      try {
        try { await handle.writeFile(docx,{signal:env.client.signal}); } finally { await handle.close(); }
        validate(job,env,sessionId);
      } catch (error) { remove(outputPath); throw error; }
      commit();
      job.outputPath = outputPath;
      job.outputs.set(job.jobRevision,outputPath);
      const result = {...pin,kind:'gongwen-generated-result',status:'GENERATED',outputPath,audit};
      if (human) record(job,result);
      return result;
    });
  }
  async function draftAction(id,signal,run) {
    const env = await online(signal);
    const d = drafts.get(id);
    return locked(d,env,() => run(d,env));
  }
  async function savedDetail(templateId,version,signal) {
    check(typeof templateId === 'string' && templateId.trim());
    check(version == null || (Number.isSafeInteger(version) && version > 0));
    const env = await online(signal);
    const detail = await env.client.detail(templateId,version ?? undefined);
    env.client.verify();
    check(detail.id === templateId && Number.isSafeInteger(detail.version) && detail.version > 0 &&
      (version == null || detail.version === version),'HASH_MISMATCH','模板版本已变化。');
    return {env,detail};
  }
  /** 成品的预览副本。同一份成品只留最新一份，总共最多留 20 份。 */
  async function makePreview(outputPath, bytes, hash) {
    const path = join(await realpath(options.tempDir || tmpdir()),'gwt-output-preview-'+randomUUID()+'.docx');
    const file = await open(path,'wx',0o600);
    previews.add(path);
    try {
      try { await file.writeFile(previewCopy(bytes)); } finally { await file.close(); }
      for (const [output,old] of [...productPreviews]) if (output === outputPath || productPreviews.size >= 20) {
        clearPreview(old.path);
        productPreviews.delete(output);
      }
      productPreviews.set(outputPath,{hash,path});
      return {previewPath:path};
    } catch (e) { clearPreview(path); throw e; }
  }
  async function isPreview(path) {
    return previews.has(path) && extname(path) === '.docx' && await lstat(path).then(s=>s.isFile(),()=>false);
  }
  async function savedPreview(env,detail,mode) {
    const {client,issuer,accountId} = env;
    const {id,version,cleanHash} = detail;
    check(typeof cleanHash === 'string' && /^[a-f0-9]{64}$/.test(cleanHash),'HASH_MISMATCH','模板校验值无效。');
    const key = [issuer,accountId,id,version,cleanHash,mode].join('\0');
    const cached = savedPreviews.get(key);
    if (cached && await isPreview(cached) && savedPreviews.get(key) === cached) {
      savedPreviews.delete(key);
      savedPreviews.set(key,cached);
      return cached;
    }
    client.verify();
    if (cached && savedPreviews.get(key) === cached) {
      clearPreview(cached);
      savedPreviews.delete(key);
    }
    const cleanDocx = await client.download(id,version,cleanHash);
    client.verify();
    const bytes = previewDocument({...detail,cleanDocx},mode);
    const path = join(await realpath(options.tempDir || tmpdir()),'gwt-tpl-preview-'+randomUUID()+'.docx');
    const file = await open(path,'wx',0o600);
    previews.add(path);
    try {
      try { await file.writeFile(bytes,{signal:client.signal}); } finally { await file.close(); }
      client.verify();
      // 另一窗口可能在下载期间已完成同一版本的预览。
      if (savedPreviews.has(key)) {
        clearPreview(path);
        return savedPreviews.get(key);
      }
      for (const [oldest,oldPath] of savedPreviews) {
        if (savedPreviews.size < 20) break;
        if (activeOpens.has(oldPath)) continue;
        try { clearPreview(oldPath); } catch { continue; }
        savedPreviews.delete(oldest);
      }
      savedPreviews.set(key,path);
      return path;
    } catch (e) { clearPreview(path); throw e; }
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
        fields:schema(manifest),...timestamp(updatedAt)};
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
          const real = await realpath(previewPath).catch(()=>null);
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
      conflict(expectedVersion,env.items.find(i => i.id === templateId)?.currentVersion);
      await env.client.delete(templateId,expectedVersion);
      return {deleted:true};
    },
    getImportDraft(draftId,page,pageSize) {
      return draftAction(draftId,null,(d,env) => {
        if (d.saved) return d.saved;
        const {blocks,images,warnings} = d.parsed, asked = awaiting(d.parsed);
        check(Number.isSafeInteger(page) && page>0 && Number.isSafeInteger(pageSize) && pageSize>0 && pageSize<=100);
        return {draftId,draftRevision:d.draftRevision,...d.meta,templates:env.items.map(summary),total:blocks.length,images,warnings,
          ...draftSummary(blocks),askedCount:asked.size,outline:overview(d.parsed),
          blocks:blocks.slice((page-1)*pageSize,page*pageSize).map(b => ({...reviewBlock(b),...(asked.has(b.id) ? {asked:true} : {})}))};
      });
    },
    listPickLines(draftId,item,from,query) {
      return draftAction(draftId,null,d => {
        stale(!d.saved);
        check(typeof item === 'string' && (from == null || Number.isSafeInteger(from) && from >= 0) && (query == null || typeof query === 'string' && query.length <= 100));
        const list = pickList(d.parsed,item,{from:from ?? undefined,query:query ?? ''});
        check(list);
        return {draftRevision:d.draftRevision,...list};
      });
    },
    updateImportDraft(draftId,expectedRevision,patch) {
      return draftAction(draftId,null,(d,env) => {
        stale(!d.saved);
        conflict(expectedRevision,d.draftRevision);
        edit(d,patch,env.items,clearPreview);
        return {draftId,draftRevision:d.draftRevision};
      });
    },
    previewImportDraft(draftId,expectedRevision,mode) {
      return draftAction(draftId,null,async (d,env) => {
        stale(!d.saved);
        conflict(expectedRevision,d.draftRevision);
        check(mode == null || mode === 'annotated' || mode === 'clean');
        const previewMode = mode === 'clean' ? 'clean' : 'annotated';
        const compiled = compileTemplate(d.parsed);
        const bytes = previewDocument(compiled,previewMode);
        const checked = await checkMaster(d,compiled,env.client.signal);
        const previewPath = join(options.tempDir || tmpdir(),'gwt-preview-'+randomUUID()+'.docx');
        const file = await open(previewPath,'wx',0o600);
        previews.add(previewPath);
        try {
          try { await file.writeFile(bytes,{signal:env.client.signal}); } finally { await file.close(); }
          validate(d,env);
          clearPreview(d.preview?.previewPath);
          d.preview = {previewPath,draftRevision:d.draftRevision,cleanHash:compiled.cleanHash,compileAudit:compiled.compileAudit};
          return {...d.preview,mode:previewMode,layout:checked};
        } catch (e) { clearPreview(previewPath); throw e; }
      });
    },
    // 只读本机文件，不联网。每次都看成品现在的内容，没改过就沿用上次的副本。
    async previewOutput(outputPath) {
      const found = ok => check(ok,'NOT_FOUND','成品文件已不在原位置，请重新生成。');
      found(typeof outputPath === 'string' && isAbsolute(outputPath) && productName.test(basename(outputPath)));
      found(await lstat(outputPath).then(stat => stat.isFile(), () => false));
      const bytes = await readSample(outputPath), hash = sha256(bytes), known = productPreviews.get(outputPath);
      if (known?.hash === hash && await isPreview(known.path)) return {previewPath:known.path};
      // 两个窗口同时打开同一份成品时，只做一份预览。
      const key = outputPath+'\n'+hash, making = previewing.get(key) || makePreview(outputPath,bytes,hash).finally(() => previewing.delete(key));
      previewing.set(key,making);
      return making;
    },
    async openDocument(kind,targetId,revision,sessionId,signal) {
      check(kind === 'preview' || kind === 'output');
      check(typeof targetId === 'string' && targetId.trim());
      stale(typeof sessionId === 'string' && sessionId.trim());
      const env = await online(signal);
      const record = kind === 'preview' ? drafts.get(targetId) : jobs.get(targetId);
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
      const real = await realpath(targetPath).catch(() => null);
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
        conflict(expectedRevision,d.draftRevision);
        check(expectedCleanHash && expectedCleanHash === (d.saved?.cleanHash || d.preview?.cleanHash),'HASH_MISMATCH','请重新预览当前版本。');
        if (d.saved) return d.saved;
        const open = openDoubts(d.parsed).length;
        check(!open,'DOUBTS','还有 '+open+' 处识别没有把握，请先在核对卡上方逐项确认。');
        const compiled = compileTemplate(d.parsed);
        check(expectedCleanHash === compiled.cleanHash,'HASH_MISMATCH','预览已变化，请重新核对。');
        const {name,docType,summary:description,overwriteTemplateId,expectedVersion} = d.meta;
        const {manifest,bindings,prototypes,cleanHash,cleanDocx} = compiled;
        const clientRequestId = requestId(d,cleanHash);
        validate(d,env,sessionId);
        const saved = await env.client.save(overwriteTemplateId,{clientRequestId,name,docType,summary:description,expectedVersion,
          manifest,bindings,prototypes,cleanHash},cleanDocx);
        validate(d,env,sessionId);
        check(saved.cleanHash === cleanHash,'HASH_MISMATCH','服务返回的模板校验值不一致。');
        d.saved = {draftId,kind:'gongwen-template-saved',status:'SAVED',...summary(saved),version:saved.version,cleanHash};
        delete d.parsed;
        endMeasuring(d);
        delete d.sampleLayout;
        clearPreview(d.preview.previewPath);
        delete d.preview;
        record(d,d.saved);
        return d.saved;
      });
    },
    async cancelImportDraft(draftId) {
      const d = drafts.get(draftId);
      stale(d && !d.saved);
      check(!d.busy,'BUSY','正在处理，请稍后再取消。');
      // 取消仅销毁本机内容，断网时也应能立即清理。
      validateSession(d);
      clearPreview(d.preview?.previewPath);
      drafts.delete(draftId);
      endMeasuring(d);
      const result = {kind:'gongwen-template-cancelled',draftId,status:'CANCELLED'};
      record(d,result);
      return result;
    },
    async getWritingJob(jobId) {
      const env = await online();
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

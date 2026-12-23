import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, sep } from 'node:path';
import { check, isObject, safeError } from './lib/common.js';
import { createStore } from './lib/state-store.js';
import { registerRemote } from './remote-service.js';
import { toToolOutput } from './tool-output.js';

const session = await import('@deepseek-ai/dsh-session').catch(() => ({}));
const typert = await import('@deepseek-ai/dsh-typert-protocol').catch(() => ({}));
export const name = '@local/gongwen-template';
export const description = '小智办公 · 公文模板写作';
export const inject = ['tools'];
const skill = 'gongwen-template-writing';
const directory = fileURLToPath(new URL('./skills/' + skill, import.meta.url));
const path = join(directory,'SKILL.md');

export function createSkillProvider() {
  async function read() {
    const raw = await readFile(path,'utf8');
    const header = /^---\r?\nname: ([^\r\n]+)\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n/.exec(raw);
    check(header?.[1] === skill);
    return {description:header[2],content:raw.slice(header[0].length).trim()};
  }
  return {
    name,
    async list() {
      const {description} = await read();
      return { complete:true, candidates:[{name:skill,description,path,provider:name,rank:600,source:'bundled',locator:path,
        invocation:{modelInvocable:true,userInvocable:true},resourceBase:{kind:'directory',path:directory.split(sep).join('/')}}] };
    },
    async get(candidate) {
      if (candidate.name !== skill) return;
      const {rank,locator,...meta} = candidate;
      return {...meta,...await read()};
    }
  };
}
const string = {type:'string'};
export function setupGongwenTemplate(ctx, deps = {}) {
  const store = createStore(ctx,{appendPluginRecord:session.appendPluginRecord,...deps});
  const tools = ctx.get('tools'), disposers = [store.dispose];
  function register(tool, description, properties, execute, required = []) {
    const dispose = tools.register({
      name:tool,description,parameters:{type:'object',properties,required,additionalProperties:false},
      output:{schema:{type:'object',additionalProperties:true},render:(_args,value) => [{type:'text',text:JSON.stringify(value)}]},
      async execute(args = {},exec = {}) {
        try {
          check(isObject(args) && Object.keys(args).every(k => Object.hasOwn(properties,k)) &&
            required.every(k => args[k]), 'INVALID_ARGUMENT','请核对参数，可用参数为 '+ Object.keys(properties).join('、'));
          return toToolOutput(await execute(args,exec));
        } catch (e) {
          const {code,message} = safeError(e);
          return toToolOutput({status:'ERROR',code,message});
        }
      }
    });
    if (typeof dispose === 'function') disposers.push(dispose);
  }
  register('gwt_import','仅在用户指定来样时导入本地 .docx，生成核对卡后等待用户操作。',{filePath:string},store.stage,['filePath']);
  register('gwt_list','在线列出个人公文模板，可按关键词筛选。',{query:string},async ({query},exec) =>
    ({items:await store.remote.listTemplates(query,exec.signal)}));
  register('gwt_prepare','按模板 ID 或准确名称开始写作，返回任务编号、字段和正文指引。',{templateId:string,templateName:string},store.prepare);
  register('gwt_render','生成或修改公文。改稿必须传最新修订号。缺项时停止，等待用户在核对卡补充。',{
    jobId:string,expectedRevision:{type:'integer',minimum:1},
    fields:{type:'object',additionalProperties:{type:['string','null']},description:'字段键或唯一中文标签。省略或 null 沿用之前值。禁止填写 user_only。纪实字段照用户的原话写：只改正明显的错别字和标点，不扩写、不润色、不补充用户没说的内容。'},
    bodyMarkdown:{type:'string',maxLength:60000,description:'完整替换正文，省略则保留。仅普通段落和 # 至 ### 标题，最高一级标题用 #，标题不带编号。条目直接用「1.」「（1）」开头，不用列表符号、表格和 ** 加粗。不重复标题、主送，不写落款和日期。有附件时在最后列附件说明，第一行写「附件：1.名称」，以后每行写「2.名称」。'}
  },store.render);
  registerRemote(ctx,store.remote,deps.typert || typert);
  const registerSkills = c => {
    const dispose = c.get('skills')?.registerProvider(createSkillProvider);
    if (typeof dispose === 'function') disposers.push(dispose);
  };
  if (typeof ctx.inject === 'function') ctx.inject(['skills'],registerSkills);
  else registerSkills(ctx);
  const dispose = () => { for (const fn of disposers.splice(0)) fn(); };
  ctx.effect?.(() => dispose,name);
  return {remoteHandlers:store.remote,dispose};
}
export function apply(ctx) { return setupGongwenTemplate(ctx); }

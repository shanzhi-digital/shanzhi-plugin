import {join,relative} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {setupGongwenTemplate,inject,createSkillProvider} from './index.js';

const dir='skills/gongwen-template-writing/';
const raw=readFileSync(dir+'SKILL.md','utf8');
const files=readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>
  relative(dir,join(e.parentPath,e.name)).replaceAll('\\','/'));
test('safe YAML description, bundled provider summary and skill loading',async ()=>{
  const match=/^---\nname: gongwen-template-writing\ndescription: ([^\n]+)\n---\n/.exec(raw);
  assert.ok(match && match[1].length<500);
  assert.doesNotMatch(match[1],/: | #|^[-?:,[\]{}#&*!|>'"%@\x60]/);
  const provider=createSkillProvider();
  const {candidates:[c]}=await provider.list();
  assert.equal(c.rank,600);
  assert.equal(c.source,'bundled');
  assert.equal(c.description,match[1]);
  assert.ok((await provider.get(c)).content.startsWith('# '));
});
test('all markdown snake names match registered tools, optional skills injection',()=>{
  assert.deepEqual(inject,['tools']);
  let provider;
  const names=new Set(), seen=new Set();
  const instance=setupGongwenTemplate({get:()=>({register:def=>names.add(def.name)}),
    inject(deps,fn){assert.deepEqual(deps,['skills']);fn({get:()=>({registerProvider:create=>{provider=create();}})});}});
  instance.dispose();
  assert.equal(provider.name,'@local/gongwen-template');
  for (const file of files.filter(s=>s.endsWith('.md'))) {
    for (const [,tool] of readFileSync(dir+file,'utf8').matchAll(/\x60([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:\(.*?\))?\x60/g)) {
      assert.ok(names.has(tool),tool);
      seen.add(tool);
    }
  }
  assert.equal(names.size,4);
  assert.deepEqual(seen,names);
});
test('references and templates exist in both directions',()=>{
  assert.ok(files.includes('SKILL.md'));
  const listed=new Set([...raw.matchAll(/\x60((?:references|templates)\/[^\x60]+)\x60/g)].map(m=>m[1]));
  assert.deepEqual(listed,new Set(files.filter(f=>f!=='SKILL.md')));
});

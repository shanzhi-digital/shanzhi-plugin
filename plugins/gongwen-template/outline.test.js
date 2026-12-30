import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { outline } from './lib/outline.js';

// 只在测试副本里导出求解器，生产模块保持单一入口。
const source = readFileSync(new URL('./lib/outline.js',import.meta.url),'utf8')
  .replace(/'\.\/([\w-]+\.js)'/g,(_,name) => JSON.stringify(new URL('./lib/'+name,import.meta.url).href));
const { decode } = await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport { decode };').toString('base64'));

test('global optimum and every constrained score match exhaustive search', () => {
  let seed = 296;
  function draw(n) {
    seed = (Math.imul(1664525,seed)+1013904223) >>> 0;
    return (seed >>> 8)%n;
  }
  const names = ['title','body','signer'];
  const row = () => Object.fromEntries(names.map(r => [r,draw(17)-8]));
  for (let sample = 0; sample < 360; sample++) {
    const rows = Array.from({length:1+draw(6)},row);
    const links = { null:row(),title:row(),body:row(),signer:row() };
    const link = (a,b) => links[a][b];
    const limits = { title:1+draw(4),signer:1+draw(3) };
    const conditioned = rows.map(() => Object.fromEntries(names.map(r => [r,-Infinity])));
    let best = -Infinity;
    function visit(path,value,run) {
      const i = path.length, last = path.at(-1) ?? null;
      if (i === rows.length) {
        best = Math.max(best,value);
        path.forEach((r,j) => { conditioned[j][r] = Math.max(conditioned[j][r],value); });
        return;
      }
      for (const role of names) {
        const count = role === last ? run+1 : 1;
        if (count > limits[role]) continue;
        visit([...path,role],value+link(last,role)+rows[i][role],count);
      }
    }
    visit([],0,0);
    const plan = decode(rows,limits,link);
    assert.equal(plan.score,best);
    assert.ok(plan.score <= decode(rows,{},link).score);
    const value = path => path.reduce((v,r,i) => v+link(path[i-1] ?? null,r)+rows[i][r],0);
    assert.equal(value(plan.path),best);
    for (const [i,expected] of conditioned.entries()) {
      for (const role of names) {
        const values = plan.states.map((r,j) => role === r ? plan.scores[i*plan.states.length+j] : -Infinity);
        assert.equal(Math.max(...values),expected[role]);
        const path = plan.trace(i*plan.states.length+values.indexOf(expected[role]));
        assert.equal(path[i],role);
        assert.equal(value(path),expected[role]);
      }
    }
  }
});

const line = (text,align='left',size=16) => ({
  text,align,size,bold:false,red:false,indent:0,font:'',gap:0,rule:false,newPage:false,cell:false,
});
const title = text => line(text,'center',22);
const right = text => line(text,'right');
const subject = title('示例市关于组织春季观测的通知');
const body = line('请各观测站在下周三前整理记录，按时送交某某局。');
const signature = right('示例市某某局');
const date = right('2026年11月');
const roles = (lines,pins) => outline(lines,{pins}).lines.map(x => x.role);

test('blank serials and issue numbers survive either title order', () => {
  for (const text of ['示发〔2026〕　号','某发〔　〕×号','〔２０ＸＸ〕＿号','第18期','（第　期）']) {
    assert.deepEqual(roles([line(text),subject,body]),['doc_no','title','body']);
  }
  assert.deepEqual(roles([title('示例市观测简报'),line('第18期','center'),body]),['title','doc_no','body']);
});

test('incomplete dates and placeholder calendars close a letter', () => {
  for (const t of ['　年　月　日','XX年×月×日','２０＊＊年＿月＿日','二○二六年十二月廿日','2026年11月']) {
    assert.deepEqual(roles([subject,body,signature,right(t)]),['title','body','signer','date']);
  }
});

test('a title can wrap across two or three paragraphs', () => {
  const lines = [title('示例市某某局'),title('关于建设观测站'),title('有关事项的通知'),line('各观测站：'),body];
  assert.deepEqual(roles(lines),['title','title','title','addressee','body']);
  assert.deepEqual(roles(lines.slice(1)),['title','title','addressee','body']);
});

test('a subtitle, author and date between title and prose stay together', () => {
  const lines = [subject,line('（征求意见稿）','center'),line('示例市某某局','center'),line('2026年3月','center'),body];
  assert.deepEqual(roles(lines),['title','subtitle','subtitle','subtitle','body']);
});

test('visual centering and a plain left aligned title both work', () => {
  for (const first of [line('　　　观星之夜','center',21),line('示例市观测工作报告')]) {
    assert.deepEqual(roles([first,body,signature,date]),['title','body','signer','date']);
  }
});

test('contact lines do not absorb the following joint signature', () => {
  const lines = [subject,body,line('承办人：某某'),line('电话：0000-00000000'),signature,right('某某研究院'),date];
  assert.deepEqual(roles(lines),['title','body','aux','aux','signer','signer','date']);
  assert.deepEqual(roles([subject,body,signature,date,line('（联系人：某某）'),line('（此件公开）'),line('抄送：各站。')]),
    ['title','body','signer','date','aux','note','imprint']);
});

test('shared paragraphs have separate original text offsets', () => {
  const lines = [line('　示发〔２０２６〕 号　 签发人：某某'),subject,body,right(' 某某局　 ２０２６ 年 １ 月 ２ 日 ')];
  const result = outline(lines);
  const parts = i => result.lines[i].parts.map(p => [p.role,lines[i].text.slice(p.start,p.end)]);
  assert.deepEqual(parts(0),[['doc_no','示发〔２０２６〕 号'],['issuer_person','签发人：某某']]);
  assert.deepEqual(parts(3),[['signer','某某局'],['date','２０２６ 年 １ 月 ２ 日']]);
  assert.deepEqual(result.lines.map(x => x.role),['doc_no','title','body','signer']);
  assert.deepEqual(parts(1),[]);
});

test('only the first document in a bundle receives roles', () => {
  const lines = [subject,body,signature,date,title('示例市冬季观测计划'),body,signature,date];
  assert.equal(outline(lines).kind,'multiple');
  assert.deepEqual(roles(lines),['title','body','signer','date','unknown','unknown','unknown','unknown']);
});

test('questions and answers, tables and uncertain prose have distinct kinds', () => {
  const qa = [title('观测须知'),line('问：何时报到？'),line('答：明早。'),line('问：在哪集合？'),line('答：北门。')];
  assert.equal(outline(qa).kind,'other');
  assert.equal(outline(qa.map(x => ({...x,cell:true}))).kind,'form');
  const unclear = outline([line('春天的第一场观测刚刚结束，我们正在整理记录，打算在下个月再次启程。')]);
  assert.equal(unclear.kind,'unsure');
  assert.equal(unclear.doubts[0].item,'kind');
});

test('an attachment list is body and a separate appendix has its own contents', () => {
  const lines = [subject,body,line('附件：1. 观测计划'),signature,date,{...line('附件1'),newPage:true},title('观测计划'),body];
  assert.deepEqual(roles(lines),['title','body','body','signer','date','appendix','appendix','appendix']);
});

test('table cells cannot become prose or a closing, and prose continues after the table', () => {
  const lines = [subject,body,...[signature,date,body].map(x => ({...x,cell:true})),body,signature,date];
  const d = outline(lines);
  assert.deepEqual(d.lines.map(x => x.role),['title','body','unknown','unknown','unknown','body','signer','date']);
});

test('empty input and a long document keep exact boundaries', () => {
  assert.deepEqual(outline([]),{kind:'other',lines:[],doubts:[]});
  for (const n of [402,10000]) {
    const lines = [subject,...Array(n-3).fill(body),signature,date];
    assert.deepEqual(roles(lines),['title',...Array(n-3).fill('body'),'signer','date']);
  }
});

test('a single ambiguous line of a title can be changed and pinned', () => {
  const lines = [subject,line('观测工作新安排','center'),body,signature,date];
  const d = outline(lines);
  const doubt = d.doubts.find(x => x.item === 'title');
  assert.ok(doubt);
  const {pins} = doubt.alternatives[0];
  assert.deepEqual(Object.keys(pins),['1']);
  assert.notEqual(pins[1],d.lines[1].role);
  const answer = outline(lines,{pins});
  assert.equal(answer.lines[1].role,pins[1]);
  assert.ok(!answer.doubts.some(x => x.item === 'title'));
  assert.deepEqual(outline(lines),d);
});

test('a missing signer is checked even at the very end of a long document', () => {
  const lines = [subject,...Array(400).fill(body),line('示例市某某局')];
  const doubt = outline(lines).doubts.find(x => x.item === 'signer');
  assert.deepEqual(doubt.lines,[]);
  assert.deepEqual(doubt.alternatives,[{pins:{401:'signer'},at:[401]}]);
  assert.equal(roles(lines,doubt.alternatives[0].pins).at(-1),'signer');
});

test('a question lists several distinct placements, and limits are obeyed', () => {
  const lines = [subject,body,body,line('示例市某某局'),line('某某中心'),line('某某处')], d = outline(lines).doubts.find(x => x.item === 'signer');
  assert.deepEqual([d.lines,d.alternatives.map(a => a.at)],[[],[[5],[4]]]);
  const only = outline(lines,{only:{title:new Set([1]),signer:new Set([3])},settled:new Set(['title','signer'])});
  assert.ok(only.lines.every((x,i) => (x.role !== 'signer' || i === 3) && (x.role !== 'title' || i === 1)));
  assert.ok(!only.doubts.some(x => ['title','signer'].includes(x.item)));
});

test('pinning the date changes the adjacent author without pinning that line', () => {
  const lines = [subject,line('示例市某某局','center'),line('2026年11月','center'),body];
  assert.equal(roles(lines)[1],'subtitle');
  const answer = outline(lines,{pins:{2:'date'}});
  assert.equal(answer.lines[1].role,'signer');
  assert.equal(answer.lines[2].role,'date');
  assert.ok(!answer.doubts.some(x => x.item === 'date'));
});

test('a number and addressee can precede prose without any title', () => {
  const lines = [line('示发〔2026〕号'),line('各站：'),body,signature,date];
  assert.deepEqual(roles(lines),['doc_no','addressee','body','signer','date']);
});

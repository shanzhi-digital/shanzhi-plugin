// 识别看到的文字：Word 的制表符、软换行看得见；一段话再长、再怎么重复，也不会让打开来样卡住。
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,ns,p} from './fixtures.js';
import {parseDocx} from './lib/ooxml-parser.js';
import {compileTemplate} from './lib/ooxml-compiler.js';
import {change} from './lib/edit.js';
import {openDoubts,pick} from './lib/review.js';
import {unsaid} from './lib/ledger.js';
import {numberLevels} from './lib/levels.js';
import {readZip} from './lib/zip.js';
import {brief,onFile,whole} from './lib/sight.js';
import {namesByLayout,signLine} from './lib/columns.js';
const centre='<w:pPr><w:jc w:val="center"/></w:pPr>', side='<w:pPr><w:jc w:val="right"/></w:pPr>', long='各单位要按照有关规定认真办理，具体办法结合实际另行制定，并及时上报。';
const head=p('关于开展示例工作的通知',centre)+p('各示例单位：'), body=p(long)+p(long), closing=p('示例市办公室',side)+p('2026年6月1日',side);
const parse=(x,files)=>parseDocx(fixture(x,files)), t=x=>'<w:t xml:space="preserve">'+x+'</w:t>', tab='<w:tab/>', turn='<w:br/>', line=(...x)=>'<w:p><w:r>'+x.map(y=>y.startsWith('<')?y:t(y)).join('')+'</w:r></w:p>';
const last=q=>q.blocks.at(-1), parts=b=>b.slots.map(s=>[s.label,b.text.slice(s.start,s.end)]);
// 母版最后一段：→ 是制表符，↵ 是换行，_ 是要填的位置。
const foot=q=>[...readZip(compileTemplate(q).cleanDocx).get('word/document.xml').toString().matchAll(/<w:p[ >].*?<\/w:p>/gs)].at(-1)[0].replace(/<w:pPr>.*?<\/w:pPr>/gs,'').replace(/<w:tab\/>/g,'→').replace(/<w:br\/>/g,'↵').replace(/<[^>]*>/g,'').replace(/⟦[^⟧]*⟧/g,'_');
const spent=run=>{const from=process.cpuUsage(); run(); const {user,system}=process.cpuUsage(from); return (user+system)/1000;};

test('用制表符、软换行隔开的几栏各填各的，后一栏的栏目名不丢',()=>{
  for(const [gap,mark] of [[tab,'→'],[turn,'↵'],[tab+tab,'→→']]){
    const q=parse(head+body+closing+line('联系人：陈晴',gap,'联系电话：13856789123'));
    assert.deepEqual(parts(last(q)),[['联系人','陈晴'],['联系电话','13856789123']],mark); assert.equal(foot(q),'联系人：_'+mark+'联系电话：_');
  }
  // 分页符不是字；段落里的制表位设置也叫 w:tab，不算。
  const page=parse(head+body+closing+'<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="400"/></w:tabs></w:pPr><w:r>'+t('联系人：陈晴')+'<w:br w:type="page"/></w:r></w:p>'); assert.equal(last(page).text,'联系人：陈晴');
});
test('空着的一栏后面是制表符的，填的字放在制表符前面，不和下一栏粘在一起',()=>{
  const q=parse(head+body+closing+line('经办人：',tab,'电话：13856789123')); assert.deepEqual(parts(last(q)),[['经办人',''],['电话','13856789123']]); assert.equal(foot(q),'经办人：_→电话：_');
  const apart=parse(head+body+closing+'<w:p><w:r>'+t('经办人：')+'</w:r><w:r>'+tab+'</w:r><w:r>'+t('电话：')+'</w:r></w:p>'); assert.equal(foot(apart),'经办人：_→电话：_');
});
test('同一份草稿连着编译两次，母版一模一样，草稿自己不变',()=>{
  // 预览和保存各编译一次。第一次换算过的位置、为空栏补的放字的地方，都不能留在草稿里。
  for(const [mark,gap] of [['制表符',tab],['软换行',turn]]){
    const q=parse(head+body+closing+line('经办人：',gap,'联系电话：13856789123')+line(gap,'联系人：陈晴',gap,'传真：')), before=JSON.stringify([q.blocks,[...q.docs]]);
    const [one,two]=[compileTemplate(q),compileTemplate(q)]; assert.ok(one.cleanDocx.equals(two.cleanDocx),mark); assert.deepEqual(one.manifest,two.manifest,mark);
    assert.equal(JSON.stringify([q.blocks,[...q.docs]]),before,mark); assert.equal(foot(q),(gap===tab?'→':'↵')+'联系人：_'+(gap===tab?'→':'↵')+'传真：_');
  }
});
test('手改过的一栏，位置照样对得上；改回原来的几栏也不串',()=>{
  const q=parse(head+body+closing+line(tab,'联系人：陈晴',tab,'联系电话：13856789123')), b=last(q);
  const next=change(q,[{id:b.id,disposition:'FIELD',slots:[{key:b.slots[1].key,label:'值班电话',required:true}]}]);
  assert.deepEqual(last(next).slots.map(s=>[s.label,s.required]),[['联系人',false],['值班电话',true]]); assert.equal(foot(next),'→联系人：_→联系电话：_');
  const back=change(change(q,[{id:b.id,disposition:'REMOVE'}]),[{id:b.id,disposition:'FIELD'}]); assert.equal(foot(back),'→联系人：_→联系电话：_');
});
test('很长的一段只看两头，字段的位置、留在底稿里的原文仍是全文',()=>{
  const words='各单位要认真落实各项要求，及时反馈办理情况。'.repeat(60), q=parse(head+p('（一）加强领导。'+words)+body+closing+p('联系人：陈晴。'+words)+p('{{补充说明}}'+words+'{{结尾说明}}'));
  const flow=q.blocks.find(b=>b.text.startsWith('（一）')); assert.equal(flow.text.length,words.length+8); assert.equal(flow.role,'h2');
  assert.deepEqual(parts(last(q)),[['补充说明','{{补充说明}}'],['结尾说明','{{结尾说明}}']]);
  assert.ok(q.blocks.every(b=>b.full===undefined&&b.slots.every(s=>s.whole===undefined)));
  // 靠几十个空格排开几栏的一行，字数是空格凑出来的，中间几栏照样各填各的。
  const gap=' '.repeat(110), row=['被处罚单位：示例公司','统一社会信用代码：91000000MA0ABC','地址：示例路2号','法定代表人：陈晴','联系电话：0000-1234567','邮编：000000'], wide=parse(head+body+closing+p(row.join(gap)));
  assert.deepEqual(parts(last(wide)),row.map(x=>x.split('：'))); assert.equal(last(wide).text,row.join(gap));
  // 缺的条号挤在一段话的中间，段落再长也找得到。
  const rows=['第一条　'+long,'第二条　'+long+words+'第三条、第四条、第五条、第六条另有规定。'+words,'第七条　'+long]; const main=rows.map(text=>({text,disposition:'FLOW',role:'body',node:{name:'w:p',children:[]}})); numberLevels(main,new Map()); assert.deepEqual(main.map(b=>b.role),['h1','h1','h1']);
});
test('认的时候一段最多看四百个字，认完位置和全文都换回来',()=>{
  const long='甲'.repeat(290)+'头二十个字在这里等着被认出来的那一栏'+'乙'.repeat(50000)+'末尾一栏'+'丙'.repeat(20), at=long.indexOf('末尾一栏'), b={text:long,slots:[{key:'a',start:at,end:at+4},{key:'b',start:200,end:40000}]};
  brief([b]); assert.equal(b.text.length,400); assert.ok(long.startsWith(b.text.slice(0,300))&&long.endsWith(b.text.slice(300))); assert.equal(b.text.slice(b.slots[0].start,b.slots[0].end),'末尾一栏');
  // 没动过的一栏回到原处；认出来的一栏按两头各自的位置放回；两头都留空的，中间也留空。
  b.slots.push({key:'c',start:300,end:304},{key:'d',start:290,end:300}); const again={...b,slots:[],text:' '.repeat(400)}; whole([b],x=>x);
  assert.equal(b.text,long); assert.deepEqual(b.slots.map(s=>[s.start,s.end]),[[at,at+4],[200,40000],[long.length-100,long.length-96],[290,300]]);
  whole([again],x=>' '.repeat(x.length)); assert.equal(again.text,' '.repeat(long.length));
});
const control=(name,x='<w:r><w:t></w:t></w:r>')=>'<w:sdt><w:sdtPr><w:alias w:val="'+name+'"/></w:sdtPr><w:sdtContent>'+x+'</w:sdtContent></w:sdt>', part=(...x)=>'<w:p>'+x.map(y=>/^<w:(?:tab|br)\//.test(y)?'<w:r>'+y+'</w:r>':y).join('')+'</w:p>', words=x=>'<w:r>'+t(x)+'</w:r>';
// 母版里的各段，要填的位置写成字段名。
const lines=q=>{const c=compileTemplate(q), name=k=>c.manifest.fields.find(f=>f.key===k)?.label||k; return [...readZip(c.cleanDocx).get('word/document.xml').toString().matchAll(/<w:p>(?:(?!<w:p[ >]).)*?<\/w:p>/gs)].map(m=>m[0].replace(/<w:pPr>.*?<\/w:pPr>/gs,'').replace(/<w:tab\/>/g,'→').replace(/<w:br\/>/g,'↵').replace(/<[^>]*>/g,'').replace(/⟦GWT:(\w+)⟧/g,(_,k)=>'〔'+name(k)+'〕'));};
test('断开两边都是空的内容控件，各填在自己那一边',()=>{
  const made=(...x)=>lines(parse(p('{{标题}}')+part(...x)+p('{{正文}}')))[1], a=control('姓名'), b=control('电话');
  assert.equal(made(a,tab,b),'〔姓名〕→〔电话〕'); assert.equal(made(a,turn,b),'〔姓名〕↵〔电话〕');
  assert.equal(made(a,tab,b,tab,control('地址')),'〔姓名〕→〔电话〕→〔地址〕'); assert.equal(made(a,tab,b,tab),'〔姓名〕→〔电话〕→');
  // 两个都在同一边的，不拆开；前面只有一截空字的，不算控件。
  assert.equal(made(a,b,tab),'〔姓名〕〔电话〕→'); assert.equal(made('<w:r><w:t></w:t></w:r>',tab,b),'→〔电话〕');
});
const drawn=(a,b)=>'<w:p><w:r><mc:AlternateContent>'+[['Choice Requires="wps"',a],['Fallback',b]].map(([n,x])=>'<mc:'+n+'><w:pict><v:shape style="width:200pt;height:33pt"><v:textbox><w:txbxContent>'+x+'</w:txbxContent></v:textbox></v:shape></w:pict></mc:'+n.split(' ')[0]+'>').join('')+'</mc:AlternateContent></w:r></w:p>';
test('文本框存着两种画法、断开的地方不一样的，每一份按自己的位置换，不留下旧内容的一两个字',()=>{
  const one=control('姓名',words('林海峰')), two=control('部门',words('办公室甲组')), made=(a,b)=>lines(parse(drawn(part(...a),part(...b))+p('{{标题}}')+p('{{正文}}'))).slice(0,2);
  for(const n of [0,1,2,3]){ const gap=Array(n).fill(tab); assert.deepEqual(made([...gap,one],[one]),['→'.repeat(n)+'〔姓名〕','〔姓名〕'],String(n)); assert.deepEqual(made([one],[...gap,one]),['〔姓名〕','→'.repeat(n)+'〔姓名〕'],String(n)); }
  assert.deepEqual(made([one,tab,two],[turn,one,tab,tab,two]),['〔姓名〕→〔部门〕','↵〔姓名〕→→〔部门〕']);
  // 自动拆出来的几栏、超过四百字的一段、手改过名称的，也一样。
  const row=['联系人：陈晴',tab,'联系电话：13856789123'].map(x=>x.startsWith('<')?x:words(x)); assert.deepEqual(made(row,[tab,...row]),['联系人：〔联系人〕→联系电话：〔联系电话〕','→联系人：〔联系人〕→联系电话：〔联系电话〕']);
  const wide=' '.repeat(460), far=[words('联系人：'+wide+'陈晴'),tab,words('联系电话：13856789123')]; assert.deepEqual(made(far,[tab,tab,...far]).map(x=>x.replace(wide,'…')),['联系人：…〔联系人〕→联系电话：〔联系电话〕','→→联系人：…〔联系人〕→联系电话：〔联系电话〕']);
  // 正本刚好不到四百字、旧画法多几个制表符就超过的，照样对得上。
  const near=' '.repeat(376), edge=[words('联系人：'+near+'陈晴'),tab,words('联系电话：13856789123')]; for(const n of [0,3,9]) assert.deepEqual(made(edge,[...Array(n).fill(tab),...edge]).map(x=>x.replace(near,'…')),['联系人：…〔联系人〕→联系电话：〔联系电话〕','→'.repeat(n)+'联系人：…〔联系人〕→联系电话：〔联系电话〕'],String(n));
  const q=parse(drawn(part(one,tab,two),part(tab,one,tab,two))+p('{{标题}}')+p('{{正文}}')), b=q.blocks.find(b=>b.slots.length>1), next=change(q,[{id:b.id,disposition:'FIELD',slots:[{key:b.slots[1].key,label:'所在部门'}]}]);
  assert.deepEqual(lines(next).slice(0,2),['〔姓名〕→〔所在部门〕','→〔姓名〕→〔所在部门〕']);
});
test('记着的文字和文件里的对不上，不照位置去改：旧画法那一份整段不要，别的停下来',()=>{
  const one=control('姓名',words('林海峰')), q=parse(drawn(part(one),part(one))+p('{{标题}}')+p('经办人：陈晴')+p('{{正文}}')), old=b=>b.node.children.flatMap(function f(n){return n.name==='w:t'?[n]:(n.children||[]).flatMap(f)})[0];
  assert.ok(q.blocks.every(onFile));
  const twin=structuredClone(q); old(twin.blocks.find(b=>b.twin)).children[0].value='老林海峰'; assert.equal(onFile(twin.blocks.find(b=>b.twin)),false); assert.doesNotMatch(lines(twin).join(),/老|林|海|峰/);
  const plain=structuredClone(q); old(plain.blocks.find(b=>/经办/.test(b.text))).children[0].value='本次经办人：陈晴'; assert.throws(()=>compileTemplate(plain),{code:'BAD_SLOT'});
});
test('先留空的几栏，改别处以后位置不变，改之前的那份草稿也不变',()=>{
  const many=Array.from({length:11},(_,i)=>p('{{项目'+(i+1)+'}}')).join(''), q=parse(p('{{标题}}')+p('{{正文}}')+many+line('联系人：'+' '.repeat(460)+'吴丹',tab,'电话：554433')), spare=x=>last(x).spare.map(s=>[s.label,s.start,s.end]), was=[['联系人',464,466],['电话',470,476]];
  assert.deepEqual(spare(q),was); const before=JSON.stringify([q.blocks,[...q.manual||[]]]);
  const next=change(q,q.blocks.filter(b=>/项目[12]}/.test(b.text)).map(b=>({id:b.id,disposition:'REMOVE'}))); assert.deepEqual(spare(next),was); assert.equal(JSON.stringify([q.blocks,[...q.manual||[]]]),before);
  // 留空的几栏在新草稿里重新编了号，原来那份不跟着改。
  const list=parse(p('{{标题}}')+p('{{正文}}')+Array.from({length:15},(_,i)=>p('联系人：'+'陈林周吴郑王冯许何吕张孔曹严'[i%14]+'晴'+'一二三四五六七八九十甲乙丙丁戊'[i])).join('')), told=()=>JSON.stringify(list.blocks.map(b=>[b.slots,b.spare])), first=told(), empty=x=>x.blocks.flatMap(b=>(b.spare||[]).map(s=>s.label));
  const fewer=change(list,[{id:list.blocks.find(b=>/联系人/.test(b.text)).id,disposition:'REMOVE'}]); assert.ok(empty(list).length); assert.notDeepEqual(empty(fewer),empty(list)); assert.equal(told(),first);
  // 改回要填的以后，两栏各在各的位置；再改一次别处，记着的手改也不跟着变。
  const back=change(next,[{id:last(q).id,disposition:'FIELD'}]), kept=JSON.stringify([...back.manual]); assert.deepEqual(last(back).slots.map(s=>[s.label,s.start,s.end]),was); change(back,[{id:back.blocks[0].id,disposition:'FIELD',label:'公文标题'}]); assert.equal(JSON.stringify([...back.manual]),kept);
});
test('中间夹着看不见的字的一大段，不会当成页码、栏目名原样留下',()=>{
  const foot=x=>parseDocx(fixture(p('{{标题}}')+p('{{正文}}')+'<w:sectPr><w:footerReference w:type="default" r:id="f1"/></w:sectPr>',{'word/footer1.xml':'<w:ftr '+ns+'>'+p(x)+'</w:ftr>'},'<Relationship Id="f1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>')), gap=n=>' 　'.repeat(n);
  for(const x of [gap(150)+'周云清'+gap(50)+'1','1'+gap(300)+'周云清',gap(200)+'周云清'+gap(200)+'第1页']){ const q=foot(x); assert.deepEqual([last(q).disposition,last(q).role],['REVIEW','body']); assert.equal(unsaid(q).open,1); }
  const page=foot(gap(300)+'1'); assert.deepEqual([last(page).disposition,last(page).role],['KEEP','page']); compileTemplate(page);
  // 编译再看一遍全文，说是页码的里面有别的字就停下来。
  const forged={...page,blocks:page.blocks.map(b=>b.role==='page'?{...b,text:b.text.replace(/^.{3}/,'周云清')}:b)}; assert.throws(()=>compileTemplate(forged),{code:'RESIDUE'});
  // 来样写了标记、控件的，中间没看见的原文也要用户看过。
  const words='各单位要认真落实各项要求，及时反馈办理情况。'.repeat(60); for(const x of ['{{补充说明}}'+words+'{{结尾说明}}','申请人签字：'+gap(160)+'周云清'+gap(60)+'日期：']){ const q=parse(p('{{标题}}')+p('{{正文}}')+p(x)); assert.equal(last(q).disposition,'REVIEW',x.slice(0,8)); assert.equal(unsaid(q).open,1); }
  const sign=parse(p('{{标题}}')+p('{{正文}}')+p('申请人签字：'+gap(260)+'日期：')); assert.equal(last(sign).disposition,'KEEP');
});
// 每一种位置塞各种长串。不是只防哪一条写法：以后新加的规则写得再不小心，这里也会报出来。
const fill=(w,n)=>w.repeat(Math.ceil(n/w.length)).slice(0,n);
const strings=n=>({一个字:fill('局',n),词重复:fill('姓名',n),词重复接别的字:fill('姓名',n)+'甲：某人',几个栏目词:fill('联系人电话单位名称签字盖章',n)+'甲：某人',空格:'同意'+fill(' ',n)+'陈晴',数字:fill('1',n),全角数字:'本法'+fill('第２条',n)+'。',横线:fill('_',n)+'甲',括号:fill('（',n),盖章:fill('（盖章）',n),冒号:fill('：',n),栏目:fill('联系人：陈晴　　',n),年月日:fill('年 月 日 ',n)+'号',书名号:fill('《关于',n),标记:fill('{{',n),单位:fill('某某局、',n)+'：'});
const numbering='<w:numbering '+ns+'><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const grid=(...rows)=>'<w:tbl>'+rows.map(r=>'<w:tr>'+r.map(x=>'<w:tc>'+p(x)+'</w:tc>').join('')+'</w:tr>').join('')+'</w:tbl>';
const places={标题上:s=>[p(s)+head+body+closing],标题:s=>[p(s,centre)+body+closing],标题下:s=>[head+p(s)+body+closing],正文:s=>[head+p('第一条　'+long)+p(s)+p('第三条　'+long)+closing],落款后:s=>[head+body+closing+p(s)],版记:s=>[head+body+closing+p('抄送：某某局。')+p(s)+p('示例市办公室　　　　2026年6月2日印发')],页眉:s=>[head+body+closing,{'word/header1.xml':'<w:hdr '+ns+'>'+p(s)+'</w:hdr>'}],
  格子:s=>[head+body+closing+grid(['审批意见',s],['姓名',s],[s,'陈晴'],['备注：'+s])],自动编号:s=>[head+p(s,'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>')+body+closing,{'word/numbering.xml':numbering}],制表符:s=>[head+body+closing+line('联系人：',tab,s,turn,'电话：')]};
test('哪个位置写着多长的一串怪字，打开来样都不会卡住',()=>{
  for(const [n,limit,only] of [[20000,1000],[60000,3000,/^(?:词重复接别的字|空格|全角数字|年月日)$/]]) for(const [where,make] of Object.entries(places)) for(const [name,s] of Object.entries(strings(n))) if(!only||only.test(name)){
    const file=fixture(...make(s)), ms=spent(()=>{const q=parseDocx(file); openDoubts(q); unsaid(q);}); assert.ok(ms<limit,[where,name,n,Math.round(ms)].join(' '));
  }
});
test('几十个字的栏目词重复，不会越认越慢',()=>{
  for(const n of [12,19]) assert.ok(spent(()=>parse(head+body+closing+p('姓名'.repeat(n)+'甲：某人')+p('联系电话负责人'.repeat(5)+'甲（盖章）')))<300,String(n));
});
test('一段话里提到几千次「第２条」，查缺的条号只走一遍',()=>{
  const file=fixture(head+p('第一条　'+long)+p('本法'+'第２条'.repeat(20000)+'。')+p('第三条　'+long)+closing); assert.ok(spent(()=>parseDocx(file))<1500);
});
test('几千段删除修订只走一遍',()=>{
  let id=0; const gone=()=>'<w:p><w:pPr><w:rPr><w:del w:id="'+(++id)+'" w:author="a"/></w:rPr></w:pPr><w:del w:id="'+(++id)+'" w:author="a"><w:r><w:delText>旧</w:delText></w:r></w:del></w:p>';
  const cut=fixture(head+Array.from({length:6500},gone).join('')+body+closing); assert.ok(spent(()=>assert.equal(parseDocx(cut).blocks.length,6))<1000);
});
test('几千个残缺的页码域只走一遍，每个都在自己的页码后面补上结束标记',()=>{
  const field='<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>', broken=fixture(head+body+closing+'<w:p>'+field.repeat(3000)+'</w:p>'); assert.ok(spent(()=>parseDocx(broken))<1000);
  const few=parse(head+body+closing+'<w:p>'+field.repeat(3)+'</w:p>'), kinds=[]; const look=n=>{if(n.name==='w:fldChar')kinds.push(n.attrs['w:fldCharType'][0]); if(n.name==='w:t'&&n.children[0]?.value==='1')kinds.push('1'); n.children?.forEach(look);}; look(last(few).node); assert.equal(kinds.join(''),'bs1e'.repeat(3));
});
test('很长的一段全是签字栏的词，打开、列清单都不反复去试',()=>{
  const q=parse(p('{{标题}}')+p('{{正文}}')+p('申请人'.repeat(9600)+'笺')); assert.ok(spent(()=>{parse(p('{{标题}}')+p('{{正文}}')+p('申请人'.repeat(9600)+'笺')); unsaid(q);})<500);
  // 横线再长也是签字栏。
  assert.ok(signLine.test('申请人签字:'+'_'.repeat(120)+'日期:')); assert.ok(!signLine.test('申请人'.repeat(30)+'签字'));
});
test('同一个栏目名写了几千行、正文又很长的，全文只扫一遍；单位的字号照样认得出来',()=>{
  const note=control('备注',p('示例'.repeat(300000))), many=fixture(p('{{标题}}')+p('{{正文}}')+note+p('授课时间：周三').repeat(2000)); assert.ok(spent(()=>parseDocx(many))<2500);
  const cells=fixture(p('{{标题}}')+p('{{正文}}')+note+grid(...Array.from({length:3000},()=>['授课年度：周三','甲']))); assert.ok(spent(()=>parseDocx(cells))<2500);
  const names=whole=>namesByLayout([{text:'光谱范围：一'},{text:'评价年度：二'}],whole); assert.deepEqual(names('见光谱中心，不是单位名'),['光谱范围','评价年度']); assert.deepEqual(names('光谱中心医院'),['评价年度']); assert.deepEqual(names(''),['光谱范围','评价年度']);
});
test('几百段同名栏目，指定正文开头也只走一遍',()=>{
  const same=parse(p('关于开展示例工作的通知',centre)+p('地点：晴原').repeat(480)+body+closing), at=same.blocks.find(b=>b.text===long).id; assert.ok(spent(()=>assert.ok(pick(same,'body_start',[at])))<1000);
});

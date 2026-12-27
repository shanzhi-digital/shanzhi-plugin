import test from 'node:test';
import assert from 'node:assert/strict';
import {createFormatter,describeLines} from './lib/format.js';
import {all,parseXml} from './lib/xml.js';
import {ns,run} from './fixtures.js';

// 正文样式是五号（10.5 磅），这一段的字是三号（16 磅），两种算法差得出来。
const size=n=>'<w:rPr><w:sz w:val="'+n+'"/></w:rPr>',style=(id,inner,more='')=>'<w:style w:type="paragraph" '+more+'w:styleId="'+id+'"><w:name w:val="'+id+'"/>'+inner+'</w:style>',ind=x=>'<w:pPr><w:ind '+x+'/></w:pPr>',on='<w:basedOn w:val="a"/>';
const styles=parseXml('<w:styles '+ns+'>'+style('a',size(21),'w:default="1" ')+style('big',on+size(32))+style('indented',on+ind('w:firstLineChars="200" w:firstLine="420"'))+style('hung',on+ind('w:hangingChars="200" w:hanging="420"'))+style('Date',on+ind('w:leftChars="2500" w:left="100"'))+'</w:styles>');
const node=(props,text=run('三号的字',size(32)))=>all(parseXml('<w:document '+ns+'><w:body><w:p>'+(props.startsWith('<')?'<w:pPr>'+props+'</w:pPr>':ind(props))+text+'</w:p></w:body></w:document>'),'w:p')[0];
const read=(...args)=>{const f=createFormatter(styles).paragraph(node(...args));return [f.left,f.first,f.right,f.byChars.join()];};

test('indents written in characters: first line and hanging follow the paragraph, left and right follow the body style',()=>{
  assert.deepEqual(read('w:firstLineChars="200"'),[0,640,0,'first']);
  assert.deepEqual(read('w:hangingChars="200"'),[0,-640,0,'first']);
  assert.deepEqual(read('w:leftChars="1000"'),[2100,0,0,'left']);
  assert.deepEqual(read('w:rightChars="400"'),[0,0,840,'right']);
  // 段落用的样式自己是三号的，左右仍按正文样式。
  assert.deepEqual(read('<w:pStyle w:val="big"/><w:ind w:startChars="1000" w:endChars="400"/>'),[2100,0,840,'left,right']);
  // 左缩进里含着悬挂，悬挂写成磅值的也含。
  assert.deepEqual(read('w:leftChars="100" w:hangingChars="200"'),[850,-640,0,'first,left']);
  assert.deepEqual(read('w:leftChars="100" w:hanging="300"'),[510,-300,0,'left']);
  // 按第一个 run 的字号，空的也算，不看哪种字最多。
  const small='<w:r>'+size(21)+'<w:br/></w:r>';
  assert.deepEqual(read('w:firstLineChars="200"',small+run('后面三号的字更多',size(32))),[0,420,0,'first']);
});
test('characters win over the points stored beside them, and zero characters mean points',()=>{
  // 磅值是改了字号没更新的旧数，首行写着能写的最大值，「日期」样式写着 25 个字、100 磅值，都看字数。
  for(const points of [420,654,31680]) assert.deepEqual(read('w:firstLineChars="200" w:firstLine="'+points+'"'),[0,640,0,'first'],points+'');
  assert.deepEqual(read('<w:pStyle w:val="Date"/>'),[5250,0,0,'left']);
  assert.deepEqual(read('w:leftChars="0" w:left="640" w:firstLineChars="0" w:firstLine="300" w:right="200"'),[640,300,200,'']);
  assert.deepEqual(read('w:start="640" w:end="200"'),[640,0,200,'']);
  // 往纸边伸出去的：左边照实，右边不小于 0。
  assert.deepEqual(read('w:left="-176" w:firstLine="176" w:right="-335"'),[-176,176,0,'']);
});
test('a nearer setting replaces the style one, first line and hanging being the same setting',()=>{
  assert.deepEqual(read('<w:pStyle w:val="indented"/>'),[0,640,0,'first']);
  // Word 要字数也写 0 才盖得住样式里的字数。
  assert.deepEqual(read('<w:pStyle w:val="indented"/><w:ind w:firstLine="0"/>'),[0,640,0,'first']);
  assert.deepEqual(read('<w:pStyle w:val="indented"/><w:ind w:firstLineChars="0" w:firstLine="0"/>'),[0,0,0,'']);
  assert.deepEqual(read('<w:pStyle w:val="hung"/><w:ind w:firstLineChars="100" w:firstLine="320"/>'),[0,320,0,'first']);
  assert.deepEqual(read('<w:pStyle w:val="hung"/><w:ind w:firstLineChars="0" w:firstLine="300"/>'),[0,300,0,'']);
});
test('the alignment a reader sees uses the same numbers',()=>{
  const see=(props,text)=>describeLines([{id:'b',part:'word/document.xml',node:node(props,run(text,size(32))),text}],new Map([['word/styles.xml',styles],['word/document.xml',parseXml('<w:document '+ns+'/>')]]))[0];
  // 左缩进 8 个字的一行，按本段字号算会被当成居中。
  const line=see('w:leftChars="800" w:left="1680"','关于示例的通知关于示例的通知');
  assert.deepEqual([line.align,line.indent],['left',1680]);
  assert.equal(see('w:firstLineChars="500" w:firstLine="31680"','三个字').align,'left');
});

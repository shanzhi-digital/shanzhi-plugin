import test from 'node:test';
import assert from 'node:assert/strict';
import {parseXml,serializeXml,textOf,all} from './lib/xml.js';

test('mixed XML preserves order, QName, entities, whitespace, PI and attributes',()=>{
  const input = '<?xml version="1.0"?><?p ok?><w:p xmlns:w="urn:w" xmlns:a="urn:a"><w:t xml:space="preserve"> &lt; &amp; &#x4E00; </w:t><!--x--><a:b id="a&gt;b"/><![CDATA[<ok>]]></w:p>';
  const out = serializeXml(parseXml(input));
  assert.match(out,/^<\?xml version="1.0"\?><\?p ok\?>/);
  assert.equal(textOf(parseXml(out)),' < & 一 <ok>');
  assert.equal(all(parseXml(out),'a:b')[0].attrs.id,'a>b');
  assert.match(out,/xml:space="preserve".*<!--x--><a:b/);
  assert.equal(serializeXml(parseXml(out)),out);
});
test('XXE, undeclared prefixes, attribute duplicates and malformed XML rejected, control characters dropped',()=>{
  for(const s of ['<!DOCTYPE x><x/>','<!ENTITY e SYSTEM "file"><x/>','<x>&bad;</x>','<a><b></a>','<a/><b/>','<w:x/>','<a a="1" a="2"/>','<a b="<"/>','<x>R&D</x>','<a>'.repeat(600)+'</a>'.repeat(600)]) assert.throws(()=>parseXml(s),s.slice(0,30));
  assert.equal(textOf(parseXml('<x>一&#0;\u0007二</x>')),'一二');
});
test('常用前缀被别的标记占着时给它换名，先占后占都一样，保存后还能读回',()=>{
  const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main', A='http://schemas.openxmlformats.org/drawingml/2006/main';
  for(const source of [
    '<a:p xmlns:a="urn:other" a:k="1"><q:t xmlns:q="'+A+'" a:k="2"/></a:p>',
    '<q:t xmlns:q="'+A+'"><a:p xmlns:a="urn:other" a:k="1" q:k="2"/></q:t>',
    '<xa:p xmlns:xa="urn:one"><a:p xmlns:a="urn:two"><q:t xmlns:q="'+A+'" a:k="1" xa:k="2"/></a:p></xa:p>',
    '<w:p xmlns:w="urn:other"><p xmlns="'+W+'" w:k="1"/></w:p>'
  ]){
    const once=serializeXml(parseXml(source));
    assert.deepEqual(once.match(/urn:\w+/g),source.match(/urn:\w+/g));
    parseXml(once);
    // 每个前缀在用到的地方都指着原来的那套标记。
    const names=[];
    (function visit(n,ns){
      if(!n.attrs) return n.children?.forEach(c=>visit(c,ns));
      const own={...ns};
      for(const [k,v] of Object.entries(n.attrs)) if(k.startsWith('xmlns')) own[k.slice(6)]=v;
      for(const k of [n.name,...Object.keys(n.attrs)]) if(!k.startsWith('xmlns')&&(k===n.name||k.includes(':'))) names.push(own[k.includes(':')?k.split(':')[0]:'']+' '+k.split(':').at(-1));
      n.children.forEach(c=>visit(c,own));
    })(parseXml(source).children[0],{});
    const expected=source.includes('urn:one')?['urn:one p','urn:two p',A+' t','urn:two k','urn:one k']:source.startsWith('<a')?['urn:other p','urn:other k',A+' t','urn:other k']:source.startsWith('<q')?[A+' t','urn:other p','urn:other k',A+' k']:['urn:other p',W+' p','urn:other k'];
    assert.deepEqual(names,expected,source);
  }
});

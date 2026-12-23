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

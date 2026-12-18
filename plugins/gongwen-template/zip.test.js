import test from 'node:test';
import assert from 'node:assert/strict';
import {readZip,writeZip,INPUT_LIMIT} from './lib/zip.js';

for (const method of [0,8]) test('ZIP STORE/DEFLATE deterministic '+method,()=>{
  const files = new Map([['word/中文',Buffer.from('天空')],['empty',Buffer.alloc(0)]]);
  const a = writeZip(files,method);
  assert.deepEqual(readZip(a),files);
  assert.deepEqual(writeZip(files,method),a);
  a[41] ^= 1;
  assert.throws(()=>readZip(a));
});
test('paths and duplicate central names',()=>{
  for (const path of ['../a','w/../a','C:/x','/a','a\\b','w//x','./x','a\0']) assert.throws(()=>writeZip({[path]:''}));
  const zip = writeZip({abc:'1',xyz:'2'});
  for (let i=zip.indexOf('xyz');i>=0;i=zip.indexOf('xyz')) zip.write('abc',i);
  assert.throws(()=>readZip(zip));
});
test('input, count and output budgets enforced, even with forged size',()=>{
  assert.throws(()=>readZip(Buffer.alloc(INPUT_LIMIT+1)));
  assert.throws(()=>writeZip(Object.fromEntries(Array.from({length:501},(_,i)=>['f'+i,'']))));
  assert.throws(()=>writeZip({large:Buffer.alloc(50*1024*1024+1)}));
  for (const size of [1,51*1024*1024]) {
    const bomb = writeZip({bomb:Buffer.alloc(100000)});
    bomb.writeUInt32LE(size,22);
    bomb.writeUInt32LE(size,bomb.indexOf('PK\x01\x02')+24);
    assert.throws(()=>readZip(bomb));
  }
});
test('encrypted, truncated and unsupported ZIP rejected',()=>{
  const zip = writeZip({x:'1'});
  assert.throws(()=>readZip(zip.subarray(0,-1)));
  for (const [offset,val] of [[8,1],[10,12]]) {
    const b = Buffer.from(zip);
    b.writeUInt16LE(val,b.indexOf('PK\x01\x02')+offset);
    assert.throws(()=>readZip(b));
  }
});

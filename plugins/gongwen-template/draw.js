// 测试用的小画板：照文档里真实写着的内容画出简单的页面，代替渲染引擎。每个字画成一个色块，颜色、对齐、缩进、线和分页都照原样。
import {deflateSync} from 'node:zlib';
import {MAIN} from './lib/blocks.js';
import {all,child,parseXml,textOf,walk} from './lib/xml.js';
import {readZip} from './lib/zip.js';

// 按 PNG 规范编码，逐行轮换五种过滤方式。
export function png(width,height,paint,channels=3){
  const stride=width*channels,pixels=Buffer.alloc(stride*height,255);
  paint((x,y,color)=>{if(x>=0&&x<width&&y>=0&&y<height) for(let c=0;c<channels;c++) pixels[y*stride+x*channels+c]=color[c] ?? 255;});
  const raw=Buffer.alloc((stride+1)*height);
  for(let y=0;y<height;y++){
    const filter=raw[y*(stride+1)]=y%5;
    for(let x=0;x<stride;x++){
      const at=(px,py)=>px<0||py<0?0:pixels[py*stride+px];
      const a=at(x-channels,y),b=at(x,y-1),c=x<channels?0:at(x-channels,y-1);
      const q=a+b-c,[pa,pb,pc]=[a,b,c].map(v=>Math.abs(q-v));
      raw[y*(stride+1)+1+x]=pixels[y*stride+x]-[0,a,b,(a+b)>>1,pa<=pb&&pa<=pc?a:pb<=pc?b:c][filter];
    }
  }
  return pack(width,height,channels===4?6:2,raw);
}
export function pack(width,height,color,raw,level=6){
  const chunk=(type,data)=>{const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4,'latin1');data.copy(b,8);return b;};
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=color;
  const data=deflateSync(raw,{level}),half=data.length>>1;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',data.subarray(0,half)),chunk('IDAT',data.subarray(half)),chunk('IEND',Buffer.alloc(0))]);
}
export const px=mm=>Math.round(mm*120/25.4),W=px(210),H=px(297);
export const fill=(set,left,top,right,bottom,color)=>{for(let y=px(top);y<=px(bottom);y++) for(let x=px(left);x<=px(right);x++) set(x,y,color);};
const rgb=(text,none=[20,20,20])=>/^[\da-f]{6}$/i.test(text)?[0,2,4].map(i=>parseInt(text.slice(i,i+2),16)):none;
const twip=v=>(Number(v) || 0)*25.4/1440;
/** 返回每一页要画的色块 [左,上,右,下,颜色]。 */
export function pagesOf(docx){
  const files=readZip(docx),pages=[[]],body=child(child(parseXml(files.get(MAIN)),'w:document'),'w:body');
  let y=37;
  const put=(...box)=>pages.at(-1).push(box),turn=()=>{pages.push([]);y=37;},rule=(at,color)=>put(28,at,182,at+0.4,color);
  function paragraph(p){
    const props=child(p,'w:pPr'),border=child(props,'w:pBdr'),align=child(props,'w:jc')?.attrs['w:val'],indent=child(props,'w:ind')?.attrs || {},chars=[];
    if(child(props,'w:pageBreakBefore') || all(p,'w:br').some(n=>n.attrs['w:type']==='page')) turn();
    y+=twip(child(props,'w:spacing')?.attrs['w:before']);
    if(y>250) turn();
    if(child(border,'w:top')) rule(y-3,[20,20,20]);
    walk(p,n=>{
      if(n!==p && n.name==='w:p') return false;
      // 位置丢失时线落在段落起点，与真实引擎的表现一致。
      if(n.name==='w:drawing') rule(y+(Number(all(child(all(n,'wp:anchor')[0],'wp:positionV'),'wp:posOffset').map(textOf)[0]) || 0)/36000,[255,0,0]);
      if(n.name==='w:r') for(const ch of all(n,'w:t').map(textOf).join('')) chars.push([ch,rgb(child(child(n,'w:rPr'),'w:color')?.attrs['w:val'])]);
    });
    const first=indent['w:firstLineChars'] ? Number(indent['w:firstLineChars'])*0.053 : twip(indent['w:firstLine']),rows=[];
    for(let i=0,room=Math.floor((154-first)/5.3);i<chars.length;i+=room,room=29) rows.push(chars.slice(i,i+room));
    for(const [i,row] of (rows.length ? rows : [[]]).entries()){
      if(i && y>250) turn();
      const width=row.length*5.3,left=align==='center'?105-width/2:align==='right'?182-width:28+(i?0:first);
      row.forEach(([ch,color],k)=>{if(ch.trim()) put(left+k*5.3,y,left+k*5.3+3.6,y+4.5,color);});
      y+=10;
    }
    if(child(border,'w:bottom')) rule(y-3,[20,20,20]);
  }
  for(const n of body.children){
    if(n.name==='w:p') paragraph(n);
    if(n.name==='w:tbl'){
      // 贴着页底的表格不占正文的地方。
      const rows=all(n,'w:tr'),resume=all(n,'w:tblpPr').some(x=>x.attrs['w:tblpYSpec']==='bottom') && y;
      if(resume) y=255-10*rows.length;
      for(const row of rows){ rule(y-3,[20,20,20]); for(const p of all(row,'w:p')) paragraph(p); }
      rule(y-3,[20,20,20]);
      if(resume) y=resume;
    }
  }
  const footer=[...files].find(([part])=>/^word\/footer\d*\.xml$/.test(part));
  if(footer) for(const page of pages) for(const p of all(parseXml(footer[1]),'w:p')){
    const align=child(child(p,'w:pPr'),'w:jc')?.attrs['w:val'],run=all(p,'w:r')[0];
    if(textOf(p).trim()) page.push([align==='center'?103:align==='right'?175:28,272,(align==='center'?103:align==='right'?175:28)+6,275,rgb(child(child(run,'w:rPr'),'w:color')?.attrs['w:val'])]);
  }
  return pages;
}
// 整页的不轮换过滤方式，压得也粗，快得多。
export function paintPage(boxes){
  const raw=Buffer.alloc((W*3+1)*H,255);
  for(let y=0;y<H;y++) raw[y*(W*3+1)]=0;
  for(const [l,t,r,b,color] of boxes) fill((x,y)=>{if(x>=0&&x<W&&y>=0&&y<H) for(let c=0;c<3;c++) raw[y*(W*3+1)+1+x*3+c]=color[c];},l,t,r,b);
  return pack(W,H,2,raw,1);
}
/** 和真引擎同样的规矩：不传页码画全部，页数超过上限或页码越界时报错。alter(页, 第几份文档, 第几次) 可以改画出来的内容。 */
export function drawing(alter=pages=>pages){
  const seen=[],counts=new Map();
  return {seen,counts,async renderImages(request,signal){
    const {bytes}=await request.source.read(signal,1e8),{version}=request.source;
    counts.set(version,(counts.get(version) || 0)+1);
    seen.push({request,bytes});
    const pages=alter(pagesOf(bytes),[...counts.keys()].indexOf(version),counts.get(version),bytes),fail=code=>{throw Object.assign(Error(code),{code});};
    if(!request.pages && pages.length>request.maxImages) fail('output-too-large');
    if(request.pages?.some(n=>n>pages.length)) fail('invalid-request');
    const wanted=request.pages || pages.map((_,i)=>i+1);
    return {images:wanted.map(n=>({page:n,png:paintPage(pages[n-1])})),pageCount:pages.length};
  }};
}

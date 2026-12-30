import { writeZip } from './lib/zip.js';
export const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"';
export const run = (t,fmt='') => '<w:r>'+fmt+'<w:t>'+t+'</w:t></w:r>';
export const p = (t,props='') => '<w:p>'+props+run(t)+'</w:p>';
const rel = (id,type,target) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/'+type+'" Target="'+target+'"/>';
const links = body => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+body+'</Relationships>';
const types = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
// 页眉页脚要有一节引用才会显示。用例只给了内容的，补上关系和引用，和真实文件一样。
function furniture(body,extra,rels) {
  const refs = [];
  let more = '';
  for (const kind of ['header','footer']) {
    const part = Object.keys(extra).find(name => name.startsWith('word/'+kind) && name.endsWith('.xml'));
    if (!part) continue;
    let id = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0]).find(r => new RegExp('Target="(?:\\/?word\\/)?'+part.slice(5).replace('.','\\.')+'"').test(r))?.match(/ Id="([^"]*)"/)?.[1];
    if (!id) more += rel(id = kind === 'header' ? 'hd' : 'ft',kind,part.slice(5));
    if (!body.includes('<w:'+kind+'Reference')) refs.push('<w:'+kind+'Reference w:type="default" r:id="'+id+'"/>');
  }
  return { refs:refs.join(''), more };
}
export function fixture(body,extra={},rels='') {
  const { refs, more } = furniture(body,extra,rels);
  return writeZip({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
      Object.entries({document:'document.main',styles:'styles',...Object.fromEntries(Object.keys(extra).filter(k=>/^word\/(header|footer|comments)/.test(k)).map(k=>[k.slice(5,-4),k.slice(5).split(/[.\d]/)[0]]))})
        .map(([file,type]) => '<Override PartName="/word/'+file+'.xml" ContentType="'+types+type+'+xml"/>').join('')+'</Types>',
    '_rels/.rels':links(rel('rId1','officeDocument','word/document.xml')),
    'word/document.xml':'<w:document '+ns+'><w:body>'+body+'<w:sectPr>'+refs+'<w:pgMar w:top="2222"/></w:sectPr></w:body></w:document>',
    'word/styles.xml':'<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="Local"><w:name w:val="Local"/><w:rPr><w:sz w:val="36"/></w:rPr></w:style></w:styles>',
    'word/_rels/document.xml.rels':links(rel('styles','styles','styles.xml')+rels+more),...extra
  });
}
export const trackA = () => fixture(
  '<w:p><w:bookmarkStart w:id="0" w:name="mark"/>'+run('主题：{{公','<w:rPr><w:b/></w:rPr>')+run('文标题}}')+'<w:bookmarkEnd w:id="0"/></w:p>'+
  '<w:sdt><w:sdtPr><w:tag w:val="日期"/></w:sdtPr><w:sdtContent>'+p('2020年1月1日')+'</w:sdtContent></w:sdt>'+p('{{正文}}'));
const image = id => '<w:p><w:r><w:pict><v:shape id="'+id+'" style="width:12pt;height:12pt"><v:imagedata r:id="'+id+'"/></v:shape></w:pict></w:r></w:p>';
const logo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=','base64');
const box = '<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent>'+p('{{标题}}')+'</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>';
const cell = t => '<w:tc>'+p(t)+'</w:tc>';
export const trackB = () => fixture(
  '<w:p>'+run('某市人民政府文件','<w:rPr><w:color w:val="FF0000"/></w:rPr>')+'</w:p>'+
  p('市办〔2023〕17号')+'<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:color="FF0000"/></w:pBdr></w:pPr></w:p>'+
  p('关于历史事项的通知')+p('各旧单位：')+p('一、旧部署','<w:pPr><w:pStyle w:val="Local"/></w:pPr>')+p('（一）旧措施')+
  '<w:p><w:commentRangeStart w:id="0"/><w:ins w:author="旧作者">'+run('旧联系人王五联系电话13800001111。')+'</w:ins><w:del>'+run('旧修订')+'</w:del>'+
  run('旧隐私','<w:rPr><w:vanish/></w:rPr>')+'<w:commentRangeEnd w:id="0"/></w:p>'+
  p('旧办公室')+p('2023年12月3日')+image('seal')+'<w:tbl><w:tr>'+cell('旧办公室印发')+'</w:tr></w:tbl>',
  { 'word/header1.xml':'<w:hdr '+ns+'>'+image('logo')+'<mc:AlternateContent><mc:Choice Requires="wps">'+box+'</mc:Choice><mc:Fallback>'+box+'</mc:Fallback></mc:AlternateContent></w:hdr>',
    'word/_rels/header1.xml.rels':links(rel('logo','image','media/logo.png')),
    'word/media/logo.png':logo,'word/media/seal.png':logo,'word/comments.xml':'<w:comments '+ns+'>旧批注</w:comments>',
    'docProps/core.xml':'<properties>旧作者</properties>' },
  rel('hd','header','header1.xml')+rel('seal','image','media/seal.png')+rel('c','comments','comments.xml'));
export const trackC = () => fixture('<w:tbl><w:tr>'+cell('姓名')+cell('旧姓名')+'</w:tr><w:tr>'+cell('审核意见')+cell('旧审批意见')+'</w:tr><w:tr>'+cell('领导签字')+cell('旧领导')+'</w:tr></w:tbl>');

export const hiddenSample = () => fixture(
  '<w:tbl><w:tblPr><w:tblDescription w:val="联系人13800001111"/><w:tblCaption w:val="旧表名"/></w:tblPr>'+
  '<w:tr><w:tc>'+p('{{标题}}')+'</w:tc></w:tr></w:tbl>'+
  '<w:p><w:pPr><w:pStyle w:val="Nested"/></w:pPr><w:ins>'+run('旧联系人王五')+
  '<w:hyperlink>'+run('旧地址')+'</w:hyperlink><w:sdt><w:sdtContent>'+run('旧内容{{标题}}')+
  '</w:sdtContent></w:sdt></w:ins></w:p>'+
  '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '+
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'+
  '<wp:docPr id="1" name="旧图名" descr="旧作者" title="旧标题" wp:descr="旧描述"/>'+
  '<pic:cNvPr id="2" name="旧图片" descr="旧图注" pic:title="旧图题"/></w:drawing></w:r></w:p>',
  {'word/styles.xml':'<w:styles '+ns+'><w:style w:type="paragraph" w:styleId="Private"><w:rPr><w:vanish/></w:rPr></w:style>'+
    '<w:style w:type="paragraph" w:styleId="Nested"><w:basedOn w:val="Private"/></w:style></w:styles>'});
/** 这个进程用掉的处理器时间，毫秒。判断一步快不快用它，不用墙上时间，机器忙的时候不误报。 */
export const cpu = () => { const {user,system} = process.cpuUsage(); return (user+system)/1000; };
/** 标记旁边说不清的字，识别时先放着等用户看。这里替用户点「字段」，照原样留下。 */
export const agree = q => ({...q,blocks:q.blocks.map(b => b.disposition === 'REVIEW' && b.slots.length ? {...b,disposition:'FIELD'} : b)});

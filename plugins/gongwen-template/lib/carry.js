import { all, child, walk } from './xml.js';
import { fingerprints } from './blocks.js';
import { cleanImage, imageKind } from './media.js';

// 正文以外也会带出旧内容：图片的附带信息、编辑权限里的邮箱、样式和编号的名字。这些地方用户在核对卡上看不到，编译时一并清干净。

const val = n => n?.attrs?.['w:val'];
const han = /[\u3400-\u9fff]/;
const drop = (doc, gone) => walk(doc,n => { if (n.children) n.children = n.children.filter(c => !gone(c)); });

const permission = /^w:perm(?:Start|End)$/, person = /^w:(?:author|initials|ed|edGrp)$/;
// 离开关系编号就没有意义的元素。所指的部件不带走时整个去掉，留着空壳不合规范。
export const linked = /^(?:w:(?:printerSettings|altChunk|subDoc|control|movie|embed(?:Regular|Bold|Italic|BoldItalic)|(?:header|footer)Reference)|a:hlink\w+|c:chart|dgm:relIds|o:OLEObject|w14:contentPart)$/;
/** 编辑权限记着谁能改哪一段，修订编号能看出改过几次，都和版式无关。打印机设置、图片的修图记录所指的部件不带走，元素也去掉。 */
export function dropMarks(doc) {
  walk(doc,n => {
    if (n.children) n.children = n.children.filter(c => !permission.test(c.name) && c.name !== 'w:printerSettings' && c.name !== 'a14:imgProps');
    for (const key of Object.keys(n.attrs || {})) if (/^w:rsid|^w14:(?:paraId|textId)$/.test(key) || person.test(key) || n.name.startsWith('v:') && /^(?:class|target)$/.test(key)) delete n.attrs[key];
  });
}
export const personal = n => permission.test(n.name) || Object.keys(n.attrs || {}).some(key => person.test(key));

/** 勾选保留的图片：去掉附带信息，换成没有含义的文件名。读不通的不在其中。返回原路径到新文件的对照。 */
export function keptMedia(parsed) {
  const media = new Map();
  for (const {keep,supported,path,format} of parsed.images) {
    if (keep !== true || !supported || media.has(path)) continue;
    // 扩展名和实际格式对不上的，照实际的来。
    const kind = imageKind(parsed.files.get(path)), bytes = cleanImage(parsed.files.get(path),kind);
    if (bytes) media.set(path,{ path:'word/media/image'+(media.size+1)+'.'+(kind === 'jpeg' && format === 'jpg' ? format : kind), bytes });
  }
  return media;
}
/** 一处图形可以同时引用好几张图，核对卡上各列一张。逐个引用核对，没勾选、没列出来的去掉，编号改记留下的那张。 */
export function grantImages(docs, parsed, approved) {
  for (const [part,doc] of docs) {
    const links = parsed.rels.get(part), image = value => links?.get(value)?.type === 'image';
    if (links) walk(doc,n => {
      const refs = Object.keys(n.attrs || {}).filter(key => /^r:|^o:relid$/.test(key) && image(n.attrs[key]));
      if (!refs.length) return;
      const kept = Object.entries(n.imageIds || {}).filter(([,id]) => approved.has(id));
      if (!kept.length) return;
      n.imageIds = Object.fromEntries(kept);
      n.imageId = kept.at(-1)[1];
      for (const key of refs) if (!n.imageIds[key]) delete n.attrs[key];
    });
  }
}

// 样式名只用到这些排版用词的是普通样式名，不动。拼不出来的多半夹着单位、人名或旧标题。
const words = ['模板','正文','标题','文本','文字','文档','文件','文章','文书','文头','文种','公文','内容','内文','表格','表头','表名','表文','表单','表注','表题','图表','图片','图题','图标题','图注','图','表','段落','段','样式','格式','字符','字元','字体','字母','默认','缺省','普通','网站','缩进','首行','悬挂','左侧','右侧','居中','居左','居右','左对齐','右对齐','两端对齐','分散对齐','对齐','行距','间距','段前','段后','固定值','最小值','多倍','单倍','倍','磅','厘米','毫米','字行','行','页眉','页脚','页码','页边','页','眉','脚','目录','目次','索引','手动','自动','批注框','批注','主题词','主题','修订','引用','明显','不明显','强调','参考','列出','列表','列项','列','纯','脚注','尾注','题注','注释','注','备注','称呼','结束语','结束','日期','时间','签名','署名','落款','电子邮件','地址','预设','结构','宏','超级','链接','超链接','访问过的','未处理','提及','无间隔','间隔','书籍','副','附','大','小','主','章','节','条','款','项','目','编','篇','部分','级','层','第','附件','附录','附表','附注','附图','前言','引言','序言','序','封面','封底','扉页','书眉','书脚','奇数','偶数','标准','名称','名','英文','中文','西文','数字','符号','编号','号','代替','信息','文稿','类别','一致性','程度','标识','编辑','称谓','其他','发布','实施','部门','单位','机关','术语','示例','例','说明','要点','论文','报告','方案','通知','公告','简报','供稿','编印','报尾','期号','期','印发','印数','印','主送','抄送','抄报','报送','分送','对象','密级','保密','秘密','紧急','缓急','份号','发文','文号','字号','字','红头','红线','版头','版记','终结线','线型','线','网格','型','窗体','顶端','底端','栏','订制','定制','自定义','一般','常规','特殊','新','旧','无','空','的','下','上','左','右','中','和','与','及','或','仿宋','宋体','宋','黑体','黑','楷体','楷','隶书','等线','雅黑','微软','华文','方正','小标宋','标宋','简体','简','繁体','加粗','粗体','粗','斜体','下划线','红色','黑色','蓝色','色','全文','全','内','一','二','三','四','五','六','七','八','九','十','两','首','标','样','版','稿',
  '公','文','正','抄','送','头','框','块','前','后','等','及','参考文献','文献','分类','摘要','题目','消息','着色','浅色','深色','彩色','清单','正常','通用','常用','手册','预案','汇编','步骤','公式','制表','标志','版本','条目','方框','抬头','后续','续','条文','来源','替换','提示','大写','小写','罗马','缩略语','个人','答复','撰写','风格','字距','调整','隐藏','注解','函','引文','起草人','破折号','性质'];
/** 能不能只用这些词从头到尾拼出来。逐字往后推，不用会来回试的正则：名字再长、重复再多也不慢。 */
export function spelled(text, list) {
  const reach = new Set([0]), most = Math.max(...[...list].map(w => w.length));
  for (let i = 0; i < text.length; i++) if (reach.delete(i)) for (let n = 1; n <= most; n++) if (list.has(text.slice(i,i+n))) reach.add(i+n);
  return !text || reach.has(text.length);
}
const vocabulary = new Set(words);
const suspicious = name => {
  const parts = name.match(/[\u3400-\u9fff]+/g) || [];
  return parts.some(t => !spelled(t,vocabulary)) || /\d{7}|@/.test(name) || fingerprints(name).length > 0;
};
// 软件自带的样式名都由这些词组成。没有用到的自带样式也列在样式表里，名字对不上的去掉。
const builtIn = new Set(('accent accronym acronym address annotation authorities balloon bibliography block body book bottom bullet caption cite classic closing code colorful columns contemporary continue d dark date default definition document e effects elegant emphasis endnote envelope error figures ' +
  'first followedhyperlink font footer footnote form grid hashtag header heading html hyperlink indent index intense keyboard light line link list macro mail map medium mention message no normal note number of outline page paragraph placeholder plain preformatted professional quote reference return revision ' +
  'salutation sample shading signature simple smart spacing strong subject subtitle subtle table text theme title toa toc top typewriter unresolved variable web').split(' '));
const usualName = name => (name.toLowerCase().match(/[a-z]+|\d+|[^\x00-\x7f]+/g) || []).every(word => builtIn.has(word) || /^\d\d?$/.test(word));
/** 来样正文里用过哪些英文词。名字里的英文常连着写，逐段取出来看有没有这些词。 */
export function quoter(source) {
  const said = new Set(source.toLowerCase().match(/[a-z]{4,}/g));
  return text => said.size > 0 && (text.toLowerCase().match(/[a-z]{4,}/g) || []).some(run => {
    for (let i = 0; i+4 <= run.length; i++) for (let n = 4; n <= 30 && i+n <= run.length; n++) if (said.has(run.slice(i,i+n))) return true;
    return false;
  });
}
const styleRef = /^w:(?:pStyle|rStyle|tblStyle|basedOn|next|link|numStyleLink|styleLink)$/;
/** 自己建的样式，名字和编号里夹着单位、人名、号码，或者用了来样原文里的英文词的，换成没有含义的名字，引用它的地方一起改。别名没有用处，一律去掉。 */
export function plainStyles(docs, quoted) {
  const styles = docs.get('word/styles.xml'), list = all(styles,'w:style'), ids = new Set(list.map(n => n.attrs['w:styleId'])), names = new Set(list.map(n => val(child(n,'w:name')))), renamed = new Map();
  let count = 0;
  const fresh = (taken, make) => { let name; do name = make(++count); while (taken.has(name)); taken.add(name); return name; };
  drop(styles,n => n.name === 'w:aliases' || n.name === 'w:lsdException' && !usualName(n.attrs['w:name'] || ''));
  for (const n of list) {
    const id = n.attrs['w:styleId'], name = child(n,'w:name'), own = /^(?:1|true|on)$/.test(n.attrs['w:customStyle']), odd = text => suspicious(text) || own && quoted(text);
    if (id && odd(id)) renamed.set(id,fresh(ids,i => 'GwtStyle'+i));
    if (name && odd(val(name) || '')) name.attrs['w:val'] = fresh(names,i => '模板样式 '+i);
  }
  for (const n of list) if (renamed.has(n.attrs['w:styleId'])) n.attrs['w:styleId'] = renamed.get(n.attrs['w:styleId']);
  if (renamed.size) for (const doc of docs.values()) walk(doc,n => { if (styleRef.test(n.name) && renamed.has(val(n))) n.attrs['w:val'] = renamed.get(val(n)); });
}

// 自动编号里除了数字，只该有这些字。
const counting = new Set([...'第章节条款项目编篇卷回讲课步附件录则表图注例问题答号之其〇零一二三四五六七八九十百甲乙丙丁戊己庚辛壬癸','单元','部分','阶段','步骤','示例','案例','任务','措施','目标','专题','专栏','方案','序号']);
const plainEnglish = /\b(?:table|figure|chapter|section|part|annex|appendix|article|step|note|example|item|question|unit)\b/gi;
const ahead = /(?:第|附件|附录|附表|附图|步骤|示例|[表图注例])$/, behind = /^(?:部分|单元|阶段|[章节条款项目编篇卷步级])/;
/** 去掉编号里夹着的旧文字，只留编号本身、标点和紧挨着编号的「第」「条」这类字。没有旧文字时原样返回。 */
function plainLevel(text, quoted) {
  const bare = text.replace(/%\d/g,' '), old = (bare.match(/[\u3400-\u9fff]+/g) || []).some(t => !spelled(t,counting)) || /\d{5}|@/.test(bare) || fingerprints(bare).length > 0 || quoted(bare.replace(plainEnglish,''));
  if (!old) return text;
  return text.replace(/%\d|[\u3400-\u9fff]+|[\w@][\w@.-]*/g,(t,at) => {
    if (/^%\d$/.test(t)) return t;
    return (text[at+t.length] === '%' ? ahead.exec(t)?.[0] : '') || (/%\d$/.test(text.slice(0,at)) ? behind.exec(t)?.[0] : '') || '';
  }).replace(/[（(【《「〔\[]\s*[）)】》」〕\]]/g,'').trim();
}
/** 只留用得到的编号定义，编号里夹着的旧文字去掉。返回去掉了哪些文字。protos 是正文样板，里面也会用到编号。 */
export function plainNumbering(docs, protos, quoted) {
  const root = child(docs.get('word/numbering.xml'),'w:numbering'), found = new Set();
  if (!root) return [];
  const used = new Set([...docs.values()].flatMap(doc => all(doc,'w:numPr')).map(n => val(child(n,'w:numId'))).concat([...protos.matchAll(/<w:numId\b[^>]* w:val="(\d+)"/g)].map(m => m[1])));
  const nums = root.children.filter(n => n.name === 'w:num' && used.has(n.attrs['w:numId'])), kinds = new Set(nums.map(n => val(child(n,'w:abstractNumId'))));
  root.children = root.children.filter(n => n.name === 'w:num' ? nums.includes(n) : n.name === 'w:abstractNum' ? kinds.has(n.attrs['w:abstractNumId']) : true);
  const dots = new Set(all(root,'w:lvlPicBulletId').map(val));
  root.children = root.children.filter(n => n.name !== 'w:numPicBullet' || dots.has(n.attrs['w:numPicBulletId']));
  for (const n of root.children) if (n.name === 'w:abstractNum') n.children = n.children.filter(c => c.name !== 'w:name');
  for (const n of all(root,'w:lvlText')) {
    const text = val(n) || '', kept = plainLevel(text,quoted);
    if (kept === text) continue;
    found.add(text.replace(/%\d/g,'').trim().slice(0,30));
    n.attrs['w:val'] = kept;
  }
  return [...found];
}
/** 字体表只留用得到的字体。来样里各种字体的名字，有的是单位自己起的。别名用来在缺字体时找替代，不像字体名的去掉。 */
const fontName = name => !/\d{6}|@/.test(name) && (!han.test(name) || /[宋黑楷仿隶圆体體线雅魏方明书笔]/.test(name));
export function plainFonts(docs, protos) {
  const root = child(docs.get('word/fontTable.xml'),'w:fonts'), used = new Set();
  if (!root) return;
  for (const doc of docs.values()) walk(doc,n => {
    if (n.name === 'w:sym') used.add(n.attrs['w:font']);
    if (n.name === 'w:rFonts') for (const value of Object.values(n.attrs)) used.add(value);
    if (n.attrs?.typeface) used.add(n.attrs.typeface);
  });
  for (const m of protos.matchAll(/<w:rFonts ([^>]*)>/g)) for (const [,value] of m[1].matchAll(/="([^"]*)"/g)) used.add(value);
  root.children = root.children.filter(n => n.name !== 'w:font' || used.has(n.attrs['w:name']));
  drop(root,n => n.name === 'w:altName' && !fontName(val(n) || ''));
}
const themeName = /^(?:Office|WPS|Default|Office Theme|Office 主题|Default Theme|)$/;
/** 主题和配色方案的名字也能随便起。 */
export function plainTheme(docs) {
  for (const [part,doc] of docs) if (part.startsWith('word/theme/')) {
    drop(doc,n => /:themeFamily$/.test(n.name));
    walk(doc,n => { if (/^a:(?:theme|\w+Scheme|custClr)$/.test(n.name) && !themeName.test(n.attrs.name ?? '')) n.attrs.name = 'Office'; });
  }
}

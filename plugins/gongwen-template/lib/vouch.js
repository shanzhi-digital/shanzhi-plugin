import { wordsIn } from './columns.js';
import { attributes, builtInStyles, choices, elements } from './ooxml-names.js';

// 母版里的每一个名字、每一个值，都要说得出是什么：格式规定的取值、数字、颜色、我们自己起的编号、认识的样式名和字体名、编号的骨架。
// 源头上照这里清，保存前照这里再查一遍，用的是同一套。只写「是什么才放行」，说不清的一律不放行。

/** 能不能只用这些词从头到尾拼出来。逐字往后推，不用会来回试的正则：名字再长、重复再多也不慢。 */
export function spelled(text, list) {
  const reach = new Set([0]), most = Math.max(...[...list].map(w => w.length));
  for (let i = 0; i < text.length; i++) if (reach.delete(i)) for (let n = 1; n <= most; n++) if (list.has(text.slice(i,i+n))) reach.add(i+n);
  return !text || reach.has(text.length);
}
const wordsOf = text => text.trim().split(/\s+/);
const OPEN = 'http://schemas.openxmlformats.org/', MS = 'http://schemas.microsoft.com/office/', chart = MS+'drawing/';
/** 声明命名空间的前缀和网址，成对的才算。 */
export const spaces = {
  w:OPEN+'wordprocessingml/2006/main', r:OPEN+'officeDocument/2006/relationships', m:OPEN+'officeDocument/2006/math', wp:OPEN+'drawingml/2006/wordprocessingDrawing',
  a:OPEN+'drawingml/2006/main', pic:OPEN+'drawingml/2006/picture', mc:OPEN+'markup-compatibility/2006', sl:OPEN+'schemaLibrary/2006/main',
  v:'urn:schemas-microsoft-com:vml', o:'urn:schemas-microsoft-com:office:office', w10:'urn:schemas-microsoft-com:office:word', mv:'urn:schemas-microsoft-com:mac:vml', mo:MS+'mac/office/2008/main',
  wps:MS+'word/2010/wordprocessingShape', wpg:MS+'word/2010/wordprocessingGroup', wpc:MS+'word/2010/wordprocessingCanvas', wpi:MS+'word/2010/wordprocessingInk', wp14:MS+'word/2010/wordprocessingDrawing',
  wne:MS+'word/2006/wordml', w14:MS+'word/2010/wordml', w15:MS+'word/2012/wordml', w16se:MS+'word/2015/wordml/symex', w16cid:MS+'word/2016/wordml/cid', w16:MS+'word/2018/wordml', w16cex:MS+'word/2018/wordml/cex',
  w16sdtdh:MS+'word/2020/wordml/sdtdatahash', w16du:MS+'word/2023/wordml/word16du', w16sdtfl:MS+'word/2024/wordml/sdtformatlock', w16cei:MS+'word/2026/wordml/cei',
  a14:chart+'2010/main', a16:chart+'2014/main', asvg:chart+'2016/SVG/main', aink:chart+'2016/ink', am3d:chart+'2017/model3d', oel:MS+'2019/extlst',
  cx:chart+'2014/chartex', cx1:chart+'2015/9/8/chartex', cx2:chart+'2015/10/21/chartex', cx3:chart+'2016/5/9/chartex', cx4:chart+'2016/5/10/chartex', cx5:chart+'2016/5/11/chartex', cx6:chart+'2016/5/12/chartex', cx7:chart+'2016/5/13/chartex', cx8:chart+'2016/5/14/chartex',
  wpsCustomData:'http://www.wps.cn/officeDocument/2013/wpsCustomData'
};
const packages = ['relationships','content-types'].map(name => OPEN+'package/2006/'+name), places = new Set([...Object.values(spaces),MS+'word']);
const named = new Set(Object.entries(elements).flatMap(([prefix,list]) => wordsOf(list).map(name => prefix+':'+name)));
const keyed = new Set(Object.entries(attributes).flatMap(([prefix,list]) => wordsOf(list).map(name => prefix === 'plain' ? name : prefix+':'+name)));
/** 格式里有没有这个元素。 */
export const knownElement = name => named.has(name);
const choice = new Set(wordsOf(choices));

// ---- 样式名 ----
const builtIn = new Set(builtInStyles.split('|').map(name => name.trim().toLowerCase()).concat(['normal table','table normal','no list','default']));
/** 软件自带的样式名，一字不差才算。 */
export const isBuiltIn = name => builtIn.has(String(name).toLowerCase());
/** 样式名、字体名里的数字，中文的也算，合起来最多这么多。「仿宋_GB18030」有五个，电话号码写不进来。 */
const MOST = 6;
/** 一截文字里写了几个数字，中文数字也算。「一三九一二三……」就是电话号码。 */
const figures = text => (text.normalize('NFKC').match(/[\d〇零一二三四五六七八九十百]/g) || []).length;
// 自建样式的名字里，常见的排版用词。都是两个字以上的普通词，单字一个不收：单字里有不少是姓氏。
const layout = new Set(wordsOf(`模板 正文 标题 文本 文字 文档 文件 文章 文书 文头 文种 公文 内容 内文 表格 表头 表名 表文 表单 表注 表题 图表 图片 图题 图注 图名 段落 样式 格式 字符 字元 字体 字母 默认 缺省 普通 网站 缩进 首行 悬挂 左侧 右侧 居中 居左 居右
  左对齐 右对齐 两端对齐 分散对齐 对齐 行距 间距 段前 段后 固定值 最小值 多倍 单倍 字行 页眉 页脚 页码 页边 目录 目次 索引 手动 自动 批注框 批注 主题词 主题 修订 引用 明显 不明显 强调 参考 列出 列表 列项 纯文本 脚注 尾注 题注 注释 备注 称呼 结束语 日期 时间 签名 署名 落款
  电子邮件 地址 预设 结构 文档结构图 宏文本 超级链接 超链接 链接 访问过的 未处理 未处理的提及 提及 无间隔 间隔 书籍 副标题 大标题 小标题 总标题 主标题 附标题 章标题 节标题 条标题 款标题 项标题 图标题 表标题 附件 附录 附表 附注 附图 前言 引言 序言 封面 封底 扉页 书眉 奇数 偶数 奇数页 偶数页
  标准 名称 英文 中文 西文 数字 符号 编号 代替 信息 文稿 类别 一致性 标识 编辑 称谓 其他 发布 实施 部门 单位 机关 术语 示例 说明 要点 论文 报告 方案 通知 公告 简报 供稿 编印 报尾 期号 印发 印数 主送 抄送 抄报 报送 分送 对象 密级 保密 秘密 紧急 缓急 份号 发文 文号 字号 红头 红线 版头 版记
  终结线 线型 网格 网格型 网格表 窗体 顶端 底端 自定义 常规 特殊 仿宋 宋体 黑体 楷体 隶书 等线 雅黑 微软雅黑 华文仿宋 华文中宋 华文楷体 方正仿宋 方正小标宋 小标宋 标宋 简体 繁体 加粗 粗体 斜体 下划线 红色 黑色 蓝色 全文 一级 二级 三级 四级 五级 六级 七级 八级 九级 初号 小初 一号 小一 二号 小二 三号 小三 四号 小四 五号 小五 六号
  参考文献 文献 分类 摘要 题目 消息 着色 浅色 深色 彩色 清单 清单表 正常 通用 常用 手册 预案 汇编 步骤 公式 制表 标志 版本 条目 方框 抬头 后续 条文 来源 替换 提示 大写 小写 罗马 缩略语 答复 撰写 字距 调整 隐藏 注解 函件 引文 破折号 性质 无标题 无列表 倍行距 厘米 毫米 固定 宋体字 页眉和页脚 页眉或页脚`));
const decoration = /^(?:[\s_\-—–+()（）【】\[\].,:：，、/*#×&!！]+|\d{1,2}(?!\d)|[一二三四五六七八九十]{1,3}|[级条章节段图表项页号磅倍字的]|TOC|HTML|WPSOffice|New|Char|pt|GB2312|GBK|GB)/;
/** 样式名认不认识：软件自带的，或者整个由排版用词、数字、标点拼成的。 */
export function knownStyle(name) {
  if (name.length > 80) return false;
  const base = name.replace(/(?:\s+(?:Char|字符))+\d{0,2}$/,'').trim();
  if (isBuiltIn(base) || isBuiltIn(base.replace(/\s?\d{1,2}$/,''))) return true;
  // 「章小一」「项小三」单字后面只跟着字号、级别的，更像一个人的名字。
  if (figures(name) > MOST || /^[级条章节段图表项页号磅倍字的](?:初号|小初|小?[一二三四五六]号?|[一二三四五六七八九]级)$/.test(name)) return false;
  let rest = name, words = 0, loose = 0;
  // 单字和标点夹在排版用词中间才算，连着写两个单字就说不清了。
  while (rest) {
    const n = [6,5,4,3,2].find(n => layout.has(rest.slice(0,n)));
    if (n) { words++; loose = 0; rest = rest.slice(n); continue; }
    const mark = decoration.exec(rest)?.[0];
    if (!mark || /^[\u3400-\u9fff]/.test(mark) && ++loose > 1) return false;
    rest = rest.slice(mark.length);
  }
  return words > 0;
}

// ---- 字体名 ----
const maker = '方正|华文|东文|文鼎|汉仪|文星|CESI|国标|长城|创艺|经典|微软|金山|汉鼎|永中|华康|荣耀|思源|文泉驿|腾祥|锐字|冬青|苹方|Adobe ?';
const face = '仿宋|标宋|书宋|中宋|报宋|博雅宋|楷体|楷書|黑体|黑體|宋体|宋體|隶书|隸書|魏碑|行楷|行书|雅黑|等线|中等线|幼圆|细圆|圆体|舒体|姚体|综艺|明體|正黑|微米黑|兰亭黑|兰亭|君黑|旗黑|新魏|准圆|宋三|平安行|苹方|细黑|粗黑|中黑|大黑|粗宋|大宋', style = '公文|标题|超|特|大|小|粗|细|中|新|准|标楷|S';
// 后缀里的数字先都换成 0 再比，写几位在这里定死。
const script = '[-—]?超大字符集(?:扩|\\(SIP\\))?|_YS|二|简体|繁体|體|体|简|繁|_?GB(?:K|0000|00000)?|_gb0000|[-_]GB/?T? ?(?:0000|00000)|[- ]?00[SJWK]?|KW|CS|B0| ?(?:CN|SC|TC|UI|Std|Light|Regular|Medium|Bold|Heavy|[LRBM])|-';
const words = (...lists) => new Set(lists.flatMap(wordsIn).filter(Boolean)), fontWords = { maker:words(maker), made:words(style,'CS|圆|简'), face:words(face), short:words(face,'宋|黑|楷|圆[AB]|仿'), styled:words(style,'宋|黑',script), style:words(style), script:words(script) };
/** 从 from 里的每个位置往后走一个词能到哪里。many 是想走几个就走几个，走过的位置不再走第二遍。 */
const next = (text, from, list) => { const to = new Set(); for (const i of from) for (let n = 1; n <= 12 && i+n <= text.length; n++) if (list.has(text.slice(i,i+n))) to.add(i+n); return to; };
const many = (text, from, list) => { const all = new Set(from); for (let now = all; now.size;) { now = new Set([...next(text,now,list)].filter(i => !all.has(i))); for (const i of now) all.add(i); } return all; };
/** 中文字体名：厂商、字形、后缀一个词一个词往前走，「简体」写多少遍都不慢。 */
function chinese(name) {
  const t = name.replace(/\d/g,'0'), w = fontWords, start = new Set([0]);
  return many(t,next(t,many(t,next(t,start,w.maker),w.made),w.short),w.styled).has(t.length) || many(t,next(t,many(t,start,w.style),w.face),w.script).has(t.length);
}
const latin = new Set(`Times New Roman|Times New Roman PS|Times New Roman (正文 CS 字体)|Times New Roman (标题 CS 字体)|Times|Arial|Arial Unicode MS|Arial Narrow|Arial Black|Arial Rounded MT|Calibri|Cambria|Cambria Math|CambriaMath|Candara|Consolas|Constantia|Corbel|Courier|Courier New|Tahoma|Verdana|Georgia|Garamond|Helvetica|Helvetica Neue|Helvetica LT Pro|Impact
  |Palatino|Palatino Linotype|Book Antiqua|Bookman Old Style|URW Bookman|Century|Century Gothic|Century Schoolbook|Franklin Gothic|Franklin Gothic Book|Franklin Gothic Medium|Gill Sans MT|Lucida Sans|Lucida Sans Unicode|Lucida Console|Trebuchet MS|Segoe UI|Segoe UI Symbol|Segoe UI Emoji|Segoe UI Variable Display|Segoe Print|Aptos|Aptos Display|Aptos Narrow|Ebrima|Leelawadee UI
  |Symbol|Wingdings|Wingdings 2|Wingdings 3|Webdings|Marlett|MT Extra|Standard Symbols PS|MathJax_Vector|Copperplate Gothic|Arno Pro|Letter Gothic|Luxi Sans|C059|Mangal|Latha|Mongolian Baiti|Microsoft Himalaya|Microsoft Uighur|Microsoft Yi Baiti
  |SimSun|SimSun-ExtB|SimSun-ExtG|NSimSun|SimHei|SimKai|SimFang|FangSong|FangSong_GB2312|KaiTi|KaiTi_GB2312|LiSu|YouYuan|DengXian|Microsoft YaHei|Microsoft YaHei UI|MicrosoftYaHei|Microsoft JhengHei|Microsoft JhengHei UI|MingLiU|MingLiU_HKSCS|PMingLiU|PMingLiU-ExtB|DFKai-SB
  |STSong|STFangsong|STKaiti|STHeiti|STXihei|STZhongsong|STXinwei|STLiti|STXingkai|STHupo|STCaiyun|Songti SC|Heiti SC|Kaiti SC|PingFang SC|PingFang TC|Hiragino Sans GB|FZXiaoBiaoSong-B05|FZXiaoBiaoSong-B05S|FZFangSong-Z02|FZHei-B01|FZKai-Z03|FZShuSong-Z01|NEU-BZ|NEU-BZ-S92|HYb2gj|Adobe Heiti Std|Adobe Song Std|Adobe Fangsong Std|Adobe Kaiti Std|AdobeHeitiStd
  |Source Han Sans CN|Source Han Sans SC|SourceHanSansCN|Source Han Serif CN|Source Han Serif SC|Noto Sans|Noto Serif|Noto Sans CJK SC|Noto Serif CJK SC|Noto Sans SC|Noto Serif SC|Noto Sans Mono|Noto Naskh Arabic|Noto Sans Lao|noto sans thai|Noto Music|Droid Sans|Droid Sans Fallback|HarmonyOS Sans|HarmonyOS Sans SC|WenQuanYi Micro Hei|WenQuanYi Zen Hei
  |맑은 고딕|新細明體|標楷體|Estrangelo Edessa|Nyala|Vrinda|Shruti|Tunga|Raavi|Euphemia|Plantagenet Cherokee|MV Boli|Gautami|Kalinga|Kartika|DaunPenh|DokChampa|MoolBoran|Iskoola Pota|Sylfaen|Cordia New|Angsana New|Browallia New|Javanese Text|Myanmar Text|Nirmala UI|Phagspa|Microsoft New Tai Lue|Microsoft Tai Le|Microsoft PhagsPa
  |Liberation Sans|Liberation Serif|Liberation Mono|DejaVu Sans|DejaVu Serif|DejaVu Sans Mono|DejaVu Math TeX Gyre|FreeSans|FreeSerif|FreeMono|Nimbus Roman No9 L|Nimbus Sans L|Ubuntu|Bitstream Vera Sans|Lohit Devanagari|OpenSymbol
  |MS Gothic|MS PGothic|MS Mincho|MS PMincho|MS UI Gothic|ＭＳ 明朝|ＭＳ Ｐ明朝|ＭＳ ゴシック|ＭＳ Ｐゴシック|Yu Gothic|Yu Mincho|游明朝|游明朝 Light|游ゴシック|游ゴシック Light|メイリオ|ヒラギノ角ゴ Pro W3|ヒラギノ明朝 Pro W3|Meiryo|Malgun Gothic|Malgun Gothic Semilight|Batang|Gulim|Dotum|Gungsuh|sans-serif|serif|monospace|+西文正文|+中文正文|+西文标题|+中文标题|+mn-ea|+mn-lt|+mn-cs|+mj-ea|+mj-lt|+mj-cs`.split('|').map(name => name.trim().toLowerCase()));
const founder = /^FZ[A-Z]{2,5}K?(?:JW)?--GBK?1-0$/, weight = /(?:[- ]?(?:Regular|Bold|Italic|Light|Medium|Semibold|Black|MT|PSMT|W\d))+\d?$|-Identity-H$/;
const oneFont = name => { const own = name.trim(), low = own.toLowerCase(); return own.length <= 40 && (latin.has(low) || latin.has(low.replace(/^@/,'')) || latin.has(own.replace(weight,'').toLowerCase()) || own === 'TimesNewRomanPSMT' || founder.test(own) || chinese(own.replace(/^@/,''))); };
/** 字体名里认识的部分。几种字体用分号隔开的逐个看；子集字体前面有六个随便起的字母，去掉。一个都不认识的返回空。 */
export const knownFont = value => { if (!fonts.has(value)) { if (fonts.size > 5000) fonts.clear(); fonts.set(value,fontsIn(value)); } return fonts.get(value); };
const fonts = new Map(), fontsIn = value => { const kept = value.split(/[;,]/).map(name => name.trim().replace(/^[A-Z]{6}\+/,'')).filter(oneFont).join(';'); return figures(kept) > MOST ? '' : kept; };

// ---- 编号的骨架 ----
const han = '〇零一二三四五六七八九十百', ahead = new Set('附件|附录|附表|附图|步骤|示例|案例|专栏|专题|问题|单元|阶段|任务|措施|目标|方案|第|附|录|问|答|例|注|表|图'.split('|').concat([...han])), behind = '部分|单元|阶段|课时|步骤|示例|章|节|条|款|项|目|编|篇|卷|步|级|课|讲|回|注'.split('|'), english = /^(?:tables?|figures?|fig|chapter|section|part|annex|appendix|article|step|note|example|item|question|unit)$/i;
// 都是一个词一个词往前走，不用「(?:附|录|附录)+」这样会来回试的正则：同一个词重复几十遍也不慢。
const tail = text => behind.find(w => text.startsWith(w)) || '', front = text => [...ahead].filter(w => text.endsWith(w)).sort((a,b) => b.length-a.length)[0] || '';
const leading = text => spelled(text,ahead), after = text => behind.some(w => text.startsWith(w) && spelled(text.slice(w.length),ahead));
const pieces = /%\d|[\u3400-\u9fff]+|[A-Za-z]+|\d+|\p{Sc}+|[^\u3400-\u9fffA-Za-z\d%\p{Sc}]+|%/gu, marks = /^[\p{P}\p{Sm}\p{Sk}\p{So}\p{Z}\p{Co}\s]+$/u;
/** 编号文字里哪几截不是骨架。骨架是数字的位置、标点，紧挨着数字的「第」「条」这类字、通用的「Table」「附录」，和单个的字母、小数字。写死的数字连中文的一起最多三个，「￥」这类金额符号不算标点。 */
function odd(text) {
  const list = text.match(pieces) || [];
  let letters = 0, digits = 0;
  return list.map((t,i) => {
    if (/^%\d$/.test(t) || t === '%') return { t, bad:false };
    const last = list.slice(0,i).findLast(x => x.trim()), beside = last && /^%\d$/.test(last);
    if (/^[A-Za-z]+$/.test(t)) return { t, bad:!(english.test(t) || t.length === 1 && ++letters <= 2) };
    if (/^\d+$/.test(t)) return { t, bad:t.length > 2 || (digits += t.length) > 3 };
    if (/^[\u3400-\u9fff]+$/.test(t) && (digits += figures(t)) > 3) return { t, bad:true, beside, leads:/^%\d$/.test(list[i+1] || '') };
    if (/^[\u3400-\u9fff]+$/.test(t)) return { t, bad:!(leading(t) || beside && after(t)), beside, leads:/^%\d$/.test(list[i+1] || '') };
    return { t, bad:!marks.test(t) && !(/^\p{L}$/u.test(t.trim()) && t.trim().charCodeAt(0) < 256 && ++letters <= 2) };
  });
}
export const isSkeleton = text => text.length <= 60 && !odd(text).some(x => x.bad);
/** 去掉编号里不是骨架的字，紧挨着数字的「第」「条」留下。 */
export function skeletonOf(text) {
  if (isSkeleton(text)) return text;
  // 夹过旧文字的，旁边零星的字母、数字也说不清是谁的，一起去掉。
  const kept = odd(text.slice(0,200)).map(({t,bad,beside,leads}) => !bad ? (/^(?:[a-z]|\d)/i.test(t) && !english.test(t) ? '' : t) : /^[\u3400-\u9fff]/.test(t) ? (beside && tail(t) || '')+(leads && !figures(front(t)) && front(t) || '') : '').join('')
    .replace(/[（(【《「〔\[][\s,，、.．:：\-—–]*[)）】》」〕\]]/g,'').replace(/^[\s,，.．:：;；、\-—–]+(?=[^%]*%)/,'').trim();
  return isSkeleton(kept) ? kept : '';
}
/** 样板里记的编号写法，数字写成「一」或「1」。整串都得是骨架。 */
export const isMark = mark => typeof mark === 'string' && (/^(?:无|\(\)|[.．、] ?)$/.test(mark) || mark.length <= 24 && figures(mark) <= MOST && isSkeleton(mark.replace(/[一1]/g,'%1')));

// ---- 值 ----
/** 小数点后面最多四位，再细也看不出来；多出来的位数里写得下一个电话号码。 */
export const trimmed = value => value.replace(/(\.\d{4})\d+/g,'$1');
const number = '[-+]?(?:\\d{1,10}(?:\\.\\d{0,4})?|\\.\\d{1,4})', measure = new RegExp('^'+number+'(?:pt|in|cm|mm|px|pc|pi|em|ex|fd|f|%)?$'), short = /^[-+]?(?:\d{1,6}(?:\.\d{0,4})?|\.\d{1,4})%?$/;
const colour = /^#(?:[\da-fA-F]{6}|[\da-fA-F]{3})(?: ?\[\d{1,5}\])?$/, tinted = /^([a-zA-Z]+) ?\[\d{1,5}\]$/, reference = /^[#@]\d{1,3}$/;
const plain = value => value === '' || measure.test(value) || choice.has(value);
/** 图形里几个数写在一起的，用逗号、分号或者空格隔开。 */
const several = value => value.length < 20000 && /[,;\s]/.test(value) && value.split(/[,;\s]+/).every(x => !x || measure.test(x) || reference.test(x) || /^(?:center|left|right|top|bottom|topLeft|bottomRight|x|y)$/.test(x));
const drawn = value => plain(value) || several(value) || reference.test(value) || colour.test(value) || choice.has(tinted.exec(value)?.[1]);
const steps = /^(?:val|sum|prod|product|mid|abs|min|max|if|mod|atan2|sin|cos|cosatan2|sinatan2|sqrt|sumangle|ellipse|tan|\*\/|\+-|\+\/|\?:|at2|cat2|pin|sat2)$/, inputs = /^(?:width|height|lineDrawn|pixel(?:LineWidth|Width|Height)|emu(?:Width|Height)2?|[xy](?:center|limo|range))$/;
const guide = /^(?:[whltrbn]|hc|vc|ls|ss|ssd\d{1,3}|wd\d{1,3}|hd\d{1,3}|\d?cd\d|adj\d{0,2}|connsite[XY]\d{1,4}|gwt\d{1,4}|[xy]\d{1,3})$/, fixedPoint = value => plain(value) || guide.test(value);
/** 图形的算式：第一个词是算法，后面是数、别的算式的编号，或者规定好的几个量。 */
const formula = value => { const [op,...rest] = value.trim().split(/\s+/); return value.length < 200 && steps.test(op) && rest.every(x => measure.test(x) || reference.test(x) || inputs.test(x) || guide.test(x)); };
const pathStep = /(?:n[fs]|a[etlr]|w[ar]|q[xyb]|h[a-i]|[mlcxetrv])/gi;
const outline = value => /^\s*m/i.test(value) && !/\d{11}|\.\d{5}/.test(value) && /[\d,]/.test(value) && !/[a-z]{5}/i.test(value) && /^[\d\s,.@#+-]*$/.test(value.replace(pathStep,''));
const looks = /^(?:position|left|top|right|bottom|width|height|margin(?:-(?:left|top|right|bottom))?|z-index|flip|rotation|visibility|text-align|direction|v-text-(?:anchor|align)|layout-flow|o:allow(?:incell|overlap)|mso-(?:wrap-(?:style|edited|mode|distance-(?:left|top|right|bottom))|position-(?:horizontal|vertical)(?:-relative)?|(?:width|height|left|top)-(?:percent|relative)|fit-(?:shape-to-text|text-to-shape)|layout-flow-alt|rotate|direction-alt))$/;
const lookWords = new Set(wordsOf(`absolute relative static inherit visible hidden auto left right top bottom center inside outside middle top-center middle-center bottom-center top-baseline bottom-baseline margin page text char line paragraph column
  square none tight through topAndBottom horizontal vertical vertical-ideographic horizontal-ideographic bottom-to-top top-to-bottom left-margin-area right-margin-area top-margin-area bottom-margin-area inner-margin-area outer-margin-area justify x y t f true false`));
// 有的软件把取值截断了写，「margin」写成「mar」，开头对得上的也算。
const cut = value => value.length > 0 && [...lookWords].some(word => word.startsWith(value));
/** 图形样式串里的一项，像「margin-left:9pt」。 */
export function knownLook(item) {
  const at = item.indexOf(':',item.trimStart().startsWith('o:') ? item.indexOf('o:')+2 : 0), key = item.slice(0,at).trim(), value = item.slice(at+1).trim();
  return !item.trim() || at > 0 && looks.test(key) && (!value || measure.test(value) || value.split(/\s+/).every(cut));
}
const tongue = /^(?:x-none|(?:zh|en|ja|ko|fr|de|es|it|pt|ru|ar|he|th|vi|hi|sa|ug|bo|mn|ii|za|lo|km|my|id|ms|tr|fa|ur|kk|ky|uz|tg|bn|ta|te|mr|ne|si|nl|pl|sv|da|nb|nn|no|fi|cs|sk|hu|ro|bg|uk|be|el|hr|sr|sl|et|lv|lt|ca|la)(?:-(?:Hans|Hant|Cyrl|Latn|Mong|Arab|Tibt))?(?:-[A-Z]{2})?(?:_tradnl)?)$/;
const scripts = new Set(wordsOf('Arab Armn Beng Bopo Bugi Cans Cher Deva Ethi Geor Gujr Guru Hang Hans Hant Hebr Java Jpan Khmr Knda Laoo Lisu Mlym Mong Mymr Nkoo Olck Orya Osma Phag Sinh Sora Syre Syrj Syrn Syrc Tale Talu Taml Telu Tfng Thaa Thai Tibt Uigh Viet Yiii'));
const codeWords = /\b(?:PAGE|NUMPAGES|SECTIONPAGES|IF|INT|MOD|ROUND|ABS|MIN|MAX|AND|OR|NOT|MERGEFORMAT|CHARFORMAT|ArabicDash|Arabic|roman|alphabetic|Ordinal|OrdText|CardText|Hex|CHINESENUM\d|DBNUM\d|DBCHAR|SBCHAR|GB\d|CIRCLENUM)\b/gi;
/** 页码的指令：只有页码、算式和写法。 */
export const isPageCode = code => { const rest = code.replace(codeWords,''); return code.length <= 200 && /^[\s\d\\*#@=<>+\-/(),;.%"“”—–－·第共页]*$/.test(rest) && (rest.match(/\d/g) || []).length <= 4 && figures(code) <= MOST; };
export const ours = { style:/^GwtStyle\d{1,5}$/, link:/^Gwt(?:Image|Part|Settings)\d{0,5}$/, mark:/^GwtMark\d{1,5}$/, shape:/^(?:GwtShape\d{1,6}|_x0000_t\d{1,3})$/ };
const hex = { 2:/^[\da-fA-F]{2}$/, 4:/^[\da-fA-F]{4}$/, 6:/^[\da-fA-F]{6}$/, 8:/^[\da-fA-F]{8}$/, 20:/^[\da-fA-F]{20}$/ };
const hexOr = sizes => value => plain(value) || sizes.some(n => hex[n].test(value));

// 每一处「元素@属性」归哪一条规则管，前面的先看。没写在这里的，按「数字、规定的取值」看。
const rules = [
  [/@xmlns(?::|$)/, (value,{key}) => key === 'xmlns' ? packages.includes(value) : spaces[key.slice(6)] === value],
  [/@xml:space$/, value => value === 'preserve' || value === 'default'],
  [/@(?:mc:(?:Ignorable|MustUnderstand|ProcessContent)|Requires)$/, value => value.split(/\s+/).every(prefix => !prefix || Object.hasOwn(spaces,prefix))],
  // 关系编号到打包时才换成我们的，换好以后才查。
  [/@(?:r:\w+|o:relid)$/, (value,{links}) => !links || ours.link.test(value) && links.has(value)],
  [/^w:(?:pStyle|rStyle|tblStyle|basedOn|next|link|numStyleLink|styleLink)@w:val$/, (value,{styles}) => ours.style.test(value) && styles.has(value)],
  [/^w:style@w:styleId$/, value => ours.style.test(value)],
  [/^w:name@w:val$/, value => knownStyle(value) || /^模板样式 \d{1,5}$/.test(value)],
  [/^w:lsdException@w:name$/, isBuiltIn],
  [/^w:rFonts@w:(?:ascii|hAnsi|eastAsia|cs)$|^w:font@w:name$|^w:altName@w:val$|^w:sym@w:font$|@typeface$/, value => !value || knownFont(value) === value],
  [/^w:lvlText@w:val$/, isSkeleton],
  [/^w:(?:lang|themeFontLang)@w:\w+$|@(?:lang|altLang)$/, value => tongue.test(value)],
  [/@(?:w:)?uri$/, value => places.has(value)],
  [/^w:compatSetting@w:name$/, value => /^(?:compatibilityMode|overrideTableStyleFontSizeAndJustification|enableOpenTypeFeatures|doNotFlipMirrorIndents|differentiateMultirowTableHeaders|useWord2013TrackBottomHyphenation|allowHyphenationAtTrackBottom|allowTextAfterFloatingTableBreak)$/.test(value)],
  [/^v:\w+@style$/, value => value.split(';').every(knownLook)],
  [/^v:(?:shape|shapetype)@path$/, outline],
  [/^v:f@eqn$|^a:gd@fmla$/, formula],
  [/^a:gd@name$/, value => guide.test(value)],
  [/^a:(?:pt|pos|arcTo|rect|cxn|ahXY|ahPolar)@/, fixedPoint],
  [/^(?:v:\w+|o:\w+)@id$/, value => ours.shape.test(value)],
  [/^v:\w+@type$/, value => plain(value) || value[0] === '#' && ours.shape.test(value.slice(1))],
  [/^w:bookmarkStart@w:name$/, value => ours.mark.test(value)],
  [/@name$/, value => value === '' || value === 'Picture' || value === 'Office'],
  [/^a:font@script$/, value => scripts.has(value)],
  [/^w:fldSimple@w:instr$/, isPageCode],
  [/^w:cnfStyle@w:val$/, value => /^[01]{12}$/.test(value)],
  [/^w:numFmt@w:format$/, value => /^0{0,4}1, 0{0,4}2, 0{0,4}3, \.\.\.$/.test(value)],
  [/^w:charset@w:characterSet$/, value => /^(?:GBK?|GB2312|GB18030|Big5|UTF-8|ISO-8859-\d{1,2}|windows-\d{4}|shift_jis)$/i.test(value)],
  [/^w:sym@w:char$/, hexOr([4])], [/^w:panose1@w:val$|@panose$/, hexOr([20])], [/^w:sig@w:/, hexOr([8])], [/^w:tblLook@w:val$/, hexOr([4])],
  [/^w:\w+@w:theme(?:Fill)?(?:Tint|Shade)$|^w:charset@w:val$/, hexOr([2])], [/@(?:w:)?(?:color|fill|lastClr)$|^(?:w:color@w:|a:srgbClr@|w14:srgbClr@w14:)val$/, value => hexOr([6])(value) || drawn(value)],
  [/^(?:v|o|w10):\w+@|^w:(?:drawing|pict)@/, drawn],
  // 文字、表格、段落上的数都不到七位，再长就不像尺寸了。
  [/^w:\w+@w:/, value => value === '' || short.test(value) || choice.has(value)]
];
const found = new Map(), passed = new Map();
const ruleOf = at => { if (!found.has(at)) { const [prefix,key] = [at.slice(0,at.indexOf('@')),at.slice(at.indexOf('@')+1)], own = key.startsWith('xmlns') || key === 'xml:space' || /^mc:(?:Ignorable|MustUnderstand|ProcessContent)$/.test(key) || keyed.has(key); found.set(at,own && prefix ? rules.find(([where]) => where.test(at))?.[1] ?? plain : null); } return found.get(at); };
/** 这个属性的值说不说得清。context 里的 styles 是样式表里有的编号，links 是关系表里有的编号（还没打包时不给）。 */
export function knownValue(name, key, value, context) {
  const rule = ruleOf(name+'@'+key);
  if (!rule) return false;
  // 同一个值会出现几万次，看过的记下来。和这份文件自己有关的几条不记。
  if (rule.length > 1) return rule(value,{...context,key});
  let seen = passed.get(rule);
  if (!seen) passed.set(rule,seen = new Map());
  let ok = seen.get(value);
  if (ok === undefined) { if (seen.size > 5000) seen.clear(); seen.set(value,ok = rule(value)); }
  return ok;
}
/** 写在元素之间的文字。正文的字不归这里管，页码的指令、图形的位置才归。 */
export const knownText = (name, value) => !value.trim() || (name === 'w:instrText' ? isPageCode(value) : /^(?:wp:(?:posOffset|align)|wp14:pct\w+)$/.test(name) && plain(value.trim()));

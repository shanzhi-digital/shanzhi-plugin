// 只认「栏目：姓名」这种确定的写法，两字姓名中间常空一格。单独出现的人名无法可靠识别，仍需用户核对。
const column = '(姓名|申请人|经办人|联系人|签发人|签署人|审批人|审核人|负责人|检查人|填表人|填报人|拟稿人|校对人?|承办人)\\s*:\\s*';
const surname = '[王李张刘陈杨黄赵吴周徐孙马朱胡郭何林高罗郑梁谢宋唐许韩冯邓曹彭曾肖田董潘袁蔡蒋余于杜叶程魏苏吕丁任卢姚沈钟姜崔谭陆范汪廖石金韦贾夏付方邹熊白孟秦邱侯江尹薛闫段雷龙黎史陶贺毛郝顾龚邵万覃武钱戴严莫孔向常汤]';
// 栏目后面紧跟的如果还是栏目词，就不是姓名。
const wording = '意见|签字|签名|签章|电话|手机|盖章|部门|单位|职务|日期|年月';
const separate = new RegExp(column+'(?!(?:见|详见|同上|无|年|月|日)|[\\u4e00-\\u9fa5]*(?:'+wording+'))[\\u4e00-\\u9fa5·](?: ?[\\u4e00-\\u9fa5·]){1,3}(?! ?[\\u4e00-\\u9fa5:])');
// 姓名和下一个栏目连写，如「联系人：张三电话」，靠常见姓氏区分。
const joined = new RegExp(column+surname+' ?[\\u4e00-\\u9fa5]{1,2} ?(?='+wording+')');
/** 文字里有「栏目：姓名」时返回栏目名，没有时返回空串。 */
export function personIn(text) {
  const plain = text.normalize('NFKC');
  return (separate.exec(plain) || joined.exec(plain))?.[1] || '';
}
export const isSurname = char => new RegExp('^'+surname+'$').test(char || '');
/** 开头是不是常见姓氏，含复姓。 */
export const startsWithSurname = text => new RegExp('^(?:'+surname+'|欧阳|司马|上官|诸葛|皇甫|尉迟|公孙|慕容|令狐|司徒|夏侯)').test(text || '');
// 上面只收了最常见的姓氏。这里补上较少见、又很少用来开头组词的，只用来多拦一些，不影响识别。
const rarer = /^[邢樊葛庞颜倪庄聂鲁岳翟殷詹耿焦俞柳甘舒阮柯梅凌裴霍涂苗翁冉骆辛靳柴鲍喻祁蒲滕屈饶牟尤穆卓缪芦褚娄窦戚岑卜晏柏瞿佟臧闵苟邬卞姬栾隋刁寇桑郎甄丛虞敖巩佘苑邝]/;
/** 开头像不像姓氏，少见的也算。 */
export const named = t => startsWithSurname(t) || rarer.test(t);

import { retainsCollection } from './memory-residency.js';

type Intent = 'lookup' | 'evaluate' | 'reject' | 'mention' | 'unknown';

interface Operation {
  start: number;
  end: number;
  action: string;
  object: string;
  scope: 'whole' | 'incremental' | 'bounded' | 'unknown';
  residence: 'eager' | 'accumulate' | 'release' | 'unknown';
  attitude: Intent;
}

// Split before normalization so offsets refer to the original query (NFKC can change its length).
const boundary = /(?<=读取|读入|加载|载入|分页|分批|游标|流式)(?=改(?:用|为|成)(?:全量|一次|分批|流式|分页|按需|分块|游标))|[,，;；。!！?？\n]|[.](?=\s|$)|但是?|然而|而是|然后|(?:之后|后|(?<!不)再|并且|并)(?=逐|分批|流式|按需|分页|排除|取消|评估|查|找|翻|回顾|(?:全部|都)?追加|(?:不|别)(?!释放))|\s+(?:and|then)\s+(?=process|write|output|serialize|export|review|find)/giu;
const lookup = /(?:查|找|翻|回顾)历史$|(?:(?<!排|检|调)查|找|回顾|回溯|翻|看|调出|复盘).{0,16}(?:事故|故障|原文|历史记录|上次|教训|旧记录)|(?:上次|以前|^之前|当时).{0,16}(?:为什么|怎么|发生|记录|事故|教训|故障)|\b(?:look up|find|recall|review)\b.{0,36}\b(?:history|incident|postmortem)\b/iu;
const noLookup = /(?:不必|不用|不要|别|无需|禁止)(?:再)?(?:查|找|回顾|翻|看)|\b(?:not|never|don't) (?:look up|find|recall|review)\b/iu;

const read = /读成|读全|读(?=全量)|读(?:进来|进|入|取|到|出)|加载|载入|导入(?!器)|装入|装载|预载|拉取|缓冲(?!区)|\b(?:fetchall|readall(?:bytes)?|readfile|readlines|toarray|tolist|collect|array\.from|read_bytes|(?:pre)?load(?:ing|ed)?|read(?:ing)?|buffer(?:ing|ed)?|fetch(?:ing|ed)?|materializ(?:e|ing))\b/iu;
const memory = /字符串|撤销栈|数组|列表|集合|堆[里上]|内存|显存|进程里|矩阵|队列|状态树|浏览器里|全局|缓存|字典|\b(?:buffer|ndarray|list|map|ram|memory|heap|driver|jvm)\b/iu;
const retain = /拼[成进到]|留住|留着|添一|复制进|加到|拉回|取回|取到|解到|进内存|留在|保留|常驻|驻留|存入|存进|存起|存在|保存|放置|放[在进到入]?|挂[到在]|塞[进到入]?|拉到|搬[到进]|装[进到]|堆在|留一|副本|快照|解码|解成帧|缓存|展开|捞到|转成|拷贝|\b(?:keep|store|cach(?:e|ing)|decod(?:e|ing))\b/iu;
const collect = /往.{0,10}(?:里加|里添|里堆|里存|后面接)|一直扩|拼进|攒|追加|收集|积累|累积|堆积|\b(?:append|push)\b/iu;
const delayed = /不设上限|无限增长|不清空|不释放|不淘汰|才释放|才清空|一直保留/u;
const bulk = /各页|各批|整[组年]|全量|一次性|一次(?=把|将|全|读|加载|载入)|一口气|一股脑|一把|全部|全都|统统|通通|整体|一并|所有|一整|整[个批份段套包库表本场盘站张卷幅]|完整|全[表库套集站数]|每一|历年|每[个帧条份卷].{0,18}都|[百千万亿]|[都全](?=要|先|在|读|存|放|转|留|解|载|攒|塞|搬|挂|进|装|追加|加载)|\d+\s*[gmt]b?\b|\b(?:all|everything|whole|entire|at once|in one go|in a single pass)\b/iu;
const incremental = /逐[个条行张帧块页]|流式|分页|分块|分批|按需|分段|按[页行块]|游标|懒加载|依次|边读边|\b(?:streaming|batches|chunks|incrementally|one at a time|on demand)\b/iu;
const bounded = /一次只|只(?:读|取|加载|保留|需|看)|仅(?:读|取|看|加载|保留)|(?:读入|读取|加载|载入)(?:单|一个|一张|一条|一行)|前[十几两\d]+(?:条|张|行)|[一二三四五六七八九十\d]+\s*(?:个)?(?:字节|比特|bit|字符|像素|小图|样本|文件头)|固定大小|小批量/iu;
const release = /(?:每|逐|就|立即|马上|随即|用完|读完).{0,12}(?:释放|写盘|落盘|清空|丢弃)/u;
const wording = /(?:统计|计算|数).{0,14}(?:字数|几个字|汉字)|这(?:个词|几个字|行字|句话|四个字|条提示)|那句话|反义词|英文(?:怎么|翻译)|翻译成|换.{0,4}颜色|图标.{0,3}(?:改|做大|移动)|短语|词性|错字|(?<!坐)标点|加粗|日志格式|提示语|改名|措辞|引号|读音|拼写|拼音|字样|章节名|文件名|字幕(?:位置|时间轴)|的文案|(?:加载|读入|读取)(?:的)?(?:次数|耗时.{0,6}指标)|的(?:日志|告警)(?:只|发|换|改)|\b(?:proofread|rename|translate|wording|button)\b/iu;
const refusal = /反对|避免|禁止|禁用|关掉|(?<!会话|窗口|程序)关闭|没(?:打算|让|同意|有)|用不着|不(?:走|能|让|同意|允许|赞成|支持|要|必|用|准|再|把|是|需要|会|做|想|敢|考虑|采用|打算|加载|读|载入)|无需|并非|未(?:采用|启用|使用|执行)|从未|未曾|(?<!识|区|分|差|类|特)别|勿|\b(?:avoid|without|never|not|don't|no)\b/iu;
const withdrawn = /否掉|取消|否决|放弃|废弃|撤销(?!栈)|撤回|撤掉|排除|弃用|拒绝|免了|到此为止|收回|作废|旧(?:设计|方案)|旧版|不行的|不采纳|不可行|驳回|下线|不用了|错误选项|(?:方案|就)算了/u;

function operation(part: string, start: number, end: number): Operation | undefined {
  const accumulation = delayed.exec(part) ?? (memory.test(part) ? collect.exec(part) : null);
  const action = accumulation ?? read.exec(part) ??
    (memory.test(part) || /常驻|驻留/u.test(part) ? retain.exec(part) : null) ??
    (/一次|一口气|一把|内存|脚本|程序/u.test(part) ? /读完|全读了(?!一遍)/u.exec(part) : null);
  if (!action) return;
  const prefix = part.slice(0, action.index);
  const suffix = part.slice(action.index + action[0].length);
  const left = prefix.replace(/^.*(?:把|将)/u, '').replace(/(?:一次性?|全量|全部|都|先|全|直接|不再)+$/u, '');
  const right = suffix.replace(/^(?:了|所有|全部|全量)/u, '').split(/^(?:到|在|进|至)|内存|后|再|会|吗|[“”"]/u)[0]!;
  const object = (right || left).trim();
  // A negation inside the object can describe pending data rather than the action.
  const actionPrefix = prefix.replace(/没有(?:写|读|处理|发送|保存|消费)完的/gu, '');
  const denied = refusal.test(actionPrefix) || withdrawn.test(prefix + suffix) ||
    /^(?:了|的方案)?(?:已经?|并)?(?:被)?(?:禁用|(?<!会话|窗口|程序)关闭|关掉|未采用|未启用|不行|算了)/u.test(suffix);
  const mention = wording.test(part) || /(?:^|的)(?:按钮|菜单|文案)(?:颜色|改|换|移动|重新|$)/u.test(suffix) ||
    /(?:提到|全文搜索|翻译)\s*[“「《"]?(?:全量|全部|一次性)?$/u.test(prefix) ||
    (/[“「《"][^”」》"]*$/u.test(prefix) && /[”」》"]/u.test(suffix) && !/风险|可行|内存够|可以吗/u.test(suffix));
  const unrelated = /载荷|额定负荷|液压|压力表|牛顿|装车|磁盘缓存|朗读|\b(?:truck|pallets?|cargo)\b/iu.test(part) ||
    /^(?:的是)?一次性(?:口令|密码|凭证|授权码|验证码)/u.test(suffix);
  const releases = !delayed.test(part) && release.test(part);
  const streamed = incremental.test(prefix) || /\b(?:in batches|in chunks|incrementally|one at a time|on demand)\b/iu.test(suffix) || releases;
  const whole = retainsCollection(part) || bulk.test(part) || /\b(?:fetchall|readallbytes)\b/iu.test(part);
  const retained = memory.test(part) && retain.test(part) &&
    /每[段块轮张步]|依次.{0,8}(?:放进|存入|拼到|拼进)/u.test(part);
  const scope = bounded.test(part) ? 'bounded' : streamed && !retained ? 'incremental' :
    whole || retained ? 'whole' : 'unknown';
  const residence = releases ? 'release' : accumulation ? 'accumulate' : scope === 'whole' ? 'eager' : 'unknown';
  const attitude = mention ? 'mention' : denied || unrelated || scope === 'bounded' ? 'reject' :
    residence === 'accumulate' || residence === 'eager' ? 'evaluate' : streamed ? 'reject' : 'unknown';
  return { start, end, action: action[0], object, scope, residence, attitude };
}

// An explicit replacement can revoke a prior choice. A different object or a later
// processing step (e.g. batched output) cannot revoke an already materialized input.
function supersede(operations: Operation[], part: string, op?: Operation) {
  const stopsAccumulation = /^(?:每.{0,6})?(?:立即清空|立即释放|最多保留|只保留最近)/u.test(part);
  const last = operations.at(-1);
  if (stopsAccumulation && last?.residence === 'accumulate') last.attitude = 'reject';
  if (/^(?:别|不要|不用)(?:这么|这样)做了?$|^(?:现在)?改(?:成|为|用)?按片读/u.test(part)) {
    const previous = operations.findLast(item => item.attitude === 'evaluate');
    if (previous) previous.attitude = 'reject';
  }
  const denied = op?.attitude === 'reject' && (withdrawn.test(part) || refusal.test(part));
  const alternative = /^(?:那|这|刚才那|上面那)(?:一)?(?:条|步|个|句)(?:请求|提议|问题|操作)?(?:已)?(?:取消|撤回|作废)$|^(?:取消|撤回|放弃)(?:这|那)(?:一)?(?:步|条|个请求|个方案)$|^(?:不|算了|(?:后来)?(?:已经?)?(?:取消|放弃|否决|撤销)了?)$|(?:改用|改为|改成|现在|决定).{0,6}(?:分页|按需|分块|分批|游标|流式|只取|只读)|只(?:取|保留|读)(?:一|头|首)|取消(?:这个|该)?方案/u.test(part) &&
    !/(?:写出|输出|序列化|写入|写盘|导出|展示)/u.test(part) && !refusal.test(part);
  if (!denied && !alternative) return;
  const target = denied ? part : part.match(/^(.+?)(?:也)?(?:改用|改成|改为)/u)?.[1]?.replace(/^.*(?:后来|决定|最终|现在)/u, '');
  const prior = operations.findLast(item => item.attitude === 'evaluate' &&
    (!target || !item.object || target.includes(item.object)));
  if (prior) prior.attitude = 'reject';
}

export function parseMemoryIntent(query: string) {
  // Quoted punctuation must not split an instruction to copy or edit text.
  // Replace only the quoted span, preserving UTF-16 offsets for other actions.
  const original = query.slice(0, 2000);
  const text = original.replace(/[“「《"][^”」》"\n]{1,300}[”」》"]/gu, (span, offset) => {
    const around = original.slice(Math.max(0, offset - 24), offset) + original.slice(offset + span.length, offset + span.length + 24);
    return /错别字|间接引语|标题|抄|复制|转发|摘要|字数|缩短|改写|校对|翻译|引用|原样|排版/u.test(around) ? ' '.repeat(span.length) : span;
  });
  const operations: Operation[] = [];
  const historyParts: string[] = [];
  let correction = false;
  let start = 0;
  for (const separator of text.matchAll(boundary)) {
    inspect(separator.index);
    start = separator.index + separator[0].length;
  }
  inspect(text.length);

  function inspect(end: number) {
    const part = text.slice(start, end).normalize('NFKC').trim()
      .replace(/会不会|能不能|可不可以|要不要|是不是|有没有|\bwhy\s+not\b/giu, '')
      .replace(/(?:不再|不走|不用|别|不想做|不)(?:分批|流式|分页|分块|游标|懒加载)/gu, '');
    if (!part) return;
    if (lookup.test(part)) {
      if (!noLookup.test(part)) historyParts.push(part);
      return;
    }
    // In “取消的不是 A，是 B”, the cancellation applies to the second choice.
    const corrected = correction && /^是/u.test(part);
    correction = /(?:取消|放弃|反对|排除|否决)的不是/u.test(part);
    const op = operation(correction ? part.split('的不是')[1]! : part, start, end);
    if (op && /^包括/u.test(part) && /(?:作废|取消|撤回)[,，]$/u.test(text.slice(0, start))) op.attitude = 'reject';
    if (corrected && op) op.attitude = 'reject';
    supersede(operations, part, op);
    if (op) operations.push(op);
  }

  const history = historyParts.length > 0;
  const intent: Intent = operations.some(item => item.attitude === 'evaluate') ? 'evaluate' :
    history ? 'lookup' : operations.at(-1)?.attitude ?? 'unknown';
  return { operations, history, historyParts, intent };
}

export function bulkIntent(text: string): Intent {
  return parseMemoryIntent(text).intent;
}

export function asksAboutBulkLoad(text: string): boolean {
  return bulkIntent(text) === 'evaluate';
}

export function requestsHistory(text: string): boolean {
  return parseMemoryIntent(text).history;
}

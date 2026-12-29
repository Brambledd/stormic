// Shared lexical evidence only. Intent, negation and observed failure are
// decided independently by the question parser and the incident classifier.
const destination = /进程里|进程内|常驻|内存|堆[里上]|列表|数组|集合|缓存|\b(?:ram|memory|heap|array|list)\b/iu;
const retention = /拼[进入成]|推入|添[一入]|加到|留住|留着|塞进|常驻|驻留|保留|缓存|存[在入进放]|放[在入进]|留[在下一]|保存|堆[在入进]|追加|积[累攒]|累[积加]|收集|攒在|副本|快照|\b(?:retain|keep|append|store|cache)\b/iu;
const repeated = /每.{1,5}一(?:张|条|份|个)|每(?:一|次|轮|笔|毫秒|秒|分(?:钟)?|小时|时|周|月|年|项|条|份|帧|个|页|批|版|步|天|日|当)|每[块张]|历次|逐[行页条]|所有|全部|全都|持续|不断|一直|(?:都|全)(?:在|存|放|堆|留|缓存|保留|常驻|攒|追加)|\b(?:every|each|all|indefinitely)\b/iu;
const evict = /只(?:保留|保存|缓存|存|留)|(?:最近|最新|最多)[一二三四五六七八九十\d]+|(?:立即|随即|马上|及时|就)(?:释放|淘汰|清理|清空)|\bonly\b/iu;

export function retainsCollection(text: string) {
  return destination.test(text) && retention.test(text) && repeated.test(text) && !evict.test(text);
}

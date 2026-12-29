import { retainsCollection } from './memory-residency.js';

// A question can suggest a risk. Indexing requires an observation in the entry itself.
export type IncidentEvidence = 'supported' | 'excluded' | 'insufficient' | 'unrelated';

const revoked = /错误归因|误报|误判|误写|无关|更正|实际(?:是|原因)|真正原因|排除了|撤回|证伪|另有原因|不成立|已澄清|(?:已|后来|复核|最终)排除|排除.{0,16}(?:根因|归因|引起|导致)|并非|从未|未曾|\b(?:unrelated|retracted|misdiagnosed)\b/iu;
const uncertain = /[?？]|是否|会不会|可能|假设|如果|一旦|预计|计划|推测|怀疑|猜测|假如|建议|风险评估|若|尚未|草稿|待验证|未开测|未复现|不能证明|并未|未(?:见|发生|出现|导致|触发|造成|超)|没有|不会|无需|避免|禁止|不(?:再|要|应|采用|允许)|独立(?:作业|任务|项目)|(?:OOM|内存超限|内存溢出)\s*(?:告警|报警|阈值|文案|提示语)|未启用|不曾|另(?:一|外)|\b(?:if|might|could|would|may|plan|avoid|not|never|no|without|hypothetical|unverified)\b/iu;
const bulk = /整盘|整段|全量|一次性|一口气|一把|一次(?:把|将|全|读|加载)|全部|所有|整(?:个|批|份|套|表|库)|全[库表]|完整|每(?:个|批|条).{0,8}都|\b(?:all|entire|whole|everything)\b/iu;
const load = /读成|解开到内存|灌进数组|拼进.{0,6}内存|读(?:进|入|取|完|到|出)|加载|载入|装入|装载|导入|预载|拉取|解码|缓冲|(?:放|留|存|塞|搬|攒|堆|追加|收集|缓存|转成).{0,8}(?:内存|RAM|堆上|数组|集合|列表)|\b(?:load|read|buffer|fetch|materializ|preload)\w*\b/iu;
const fault = /堆撑爆|内存(?:占用)?(?:超限|溢出|不足|耗尽|爆了|超出|超标|爆掉|暴涨|飙升|打满|撑爆)|(?:超出|超过|突破|撑爆|挤爆|打爆|占满|耗尽)内存|爆内存|\b(?:oom(?:killer)?|out[ -]of[ -]memory|memory (?:overflow|exhaustion|spike))\b/iu;
const peak = /峰值内存|内存峰值|\b(?:peak memory|memory limit)\b/iu;
const observed = /超|突破|暴涨|增长|升|翻|(?:过|太|偏|很|极)高|高[出了得]|飙|冲到|推到|耗尽|(?:达|到|至|为)了?\s*\d+(?:\.\d+)?\s*[kmgt]i?b|\b(?:high|exceeded|reached|rose)\b/iu;
const anotherCause = /(?:循环引用|线程泄漏|递归不止|句柄泄漏).{0,12}(?:导致|触发|引起|内存|OOM)|(?:原因|根因|归因|由于|源自).{0,10}(?:循环引用|泄漏|死锁|定时器|递归)/iu;

export function hasMemorySignal(text: string) {
  return peak.test(text) || fault.test(text);
}

export function hasBulkSignal(text: string) {
  return retainsCollection(text) || (bulk.test(text) && load.test(text)) || /\b(?:fetchall|readallbytes)\b/iu.test(text);
}

function hasFailure(text: string) {
  if (fault.test(text)) return true;
  // A quota exceeded on a disk or network is not evidence of a RAM peak.
  return text.split(/[,;。]/u).some(part =>
    peak.test(part) && observed.test(part) && !/正常|下降|降低|回落|未超|未增长/.test(part));
}

const glossary = /术语表|词条|词典释义|字样|示例文案/u;
const differentEvent = /另(?:一|外)|独立|其他(?:任务|进程|服务)|新任务|无关|监控服务/u;
const growth = /越(?:积|存|堆|攒)越多|不断累积|持续增长/u;
const continuation = /^(?:实测)?(?:它|这(?:一)?步|因此|由此)|同时驻留|一直占着内存/u;

export function incidentEvidence(content: string, reason = ''): IncidentEvidence {
  const text = content.normalize('NFKC');
  const cause = reason.normalize('NFKC');
  const whole = text + '\n' + cause;
  if (revoked.test(whole) || anotherCause.test(whole)) return 'excluded';
  if (!hasBulkSignal(whole) && !hasMemorySignal(whole)) return 'unrelated';
  // Keep different events separate. A structured reason can supply the other half
  // of the same observation, including the cause when the body reports the failure.
  if (uncertain.test(cause)) return 'insufficient';
  const statements = text.split(/,(?=(?:建议|后来|应改|可改|后续改))|[。；;！\n]|(?<=[.!?？])\s+/u);
  for (const [i, sentence] of statements.entries()) {
    if (!sentence.trim() || uncertain.test(sentence) || glossary.test(sentence)) continue;
    // Adjacent observations need an explicit causal reference or continuing growth.
    const previous = statements[i - 1];
    if (previous && !uncertain.test(previous) && !glossary.test(previous) &&
        !differentEvent.test(sentence) && !differentEvent.test(previous)) {
      if (hasBulkSignal(previous) && hasFailure(sentence) && (continuation.test(sentence) || growth.test(sentence))) return 'supported';
      if (hasFailure(previous) && hasBulkSignal(sentence) &&
          (/^(?:复盘|调查|排查)?(?:确认|查明)?(?:原因|根因|起因)是/u.test(sentence) ||
           (/复现|实测/u.test(previous) && growth.test(sentence)))) return 'supported';
    }
    if ((hasBulkSignal(sentence) && (hasFailure(sentence) || hasFailure(cause))) ||
        (hasFailure(sentence) && hasBulkSignal(cause))) return 'supported';
  }
  return 'insufficient';
}

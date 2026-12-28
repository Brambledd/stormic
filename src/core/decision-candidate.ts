// Recognize a draft only. Leave the subject, scope and authority to confirmation.
const exclusions = [
  /假如|如果|假设|比如|例子|示例|举例|转述|原话|翻译|这句话|这句删|^引用[：:]|听说|他说|她说|说过|说.{0,32}改为|是(?:旧|之前的|上次的|去年的|引用|他的话)/,
  /建议|考虑|(?<!不再)讨论|没定|没拍板|未定|暂缓|先别|等等|待确认|还没|先试试|只是(?:设想|提案|备选)|不算|决定权/,
  /不要记|不用记|无需记|别记|不要把.*记|不要保存这段|不想|不同意|没决定|不决定|未决定|[不没]确定|不改为|别改为/,
  /是否|是不是|能不能|好不好|行不行|可否|如何|怎么样|可不可以|是真是假|哪个|怎么做|有啥|有什么|还是(?!改走|改用|改为)|拍板(?:了没|之前|前)|吗|[么呢嘛][，,。！! ]*$/,
  /^(?:他|她|有人|你|据|之前|上次|我没|不|别)|(?:就按|就用|就选|按)(?:这个|那个|上面|之前|刚才|它|此办)/,
];

const cues = [
  /^(?:最终(?:采用|选用|确定)|已决定|方案定了[，,：:]|就这么定[，,：:]|就按|就用|就选)/,
  /^(?:这次|这就|就这么|就这样|最终|我|我们)?(?:拍板|敲定|决定|定稿|定了|确定了|确定采用|确认采用|确认.{1,30}改为)(?:了)?[，,:： ]*/,
  /^(?:经过测试[，,])?还是(?:改走|改用|改为)/,
  /^(?:以后|今后|从今天起|从现在起).{0,32}?(?:统一|默认|都要|一律|取消|改用|改走|改为)/,
  /^[^，。！：,]{1,32}?(?:以后统一|今后统一|最终选|确定采用|确定为|定为|改为|就按|就用|就选)/,
];

export function decisionCandidate(raw: string): string | undefined {
  const text = raw.trim();
  if (text.length > 300 || /[\r\n?？>「“”『《"\x60]|代码块/.test(text)) return;
  const line = text.replace(/^(?:@\S+\s+)?(?:请)?/u, '').trim();
  if (exclusions.some(pattern => pattern.test(line))) return;

  const body = line.replace(/^(?:记住|把这条记下来)[：:，, ]*/, '').trim();
  if (body !== line) return body.length >= 4 ? body : undefined;
  if (/^.{4,}[，,]就这么定了?[。！!]?$/.test(line)) return line;

  for (const cue of cues) {
    const matched = cue.exec(line);
    if (matched && line.slice(matched[0].length).replace(/[，。！,.!：:\s]/g, '').length >= 2) return line;
  }
}

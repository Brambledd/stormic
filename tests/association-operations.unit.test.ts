import { expect, it } from 'vitest';
import { asksAboutBulkLoad, bulkIntent, parseMemoryIntent, requestsHistory } from '../src/core/memory-intent.js';

it.each([
  ['为每次重算都在内存里保留一份结果', '每次重算只在内存里保留最新一份结果'],
  ['每轮结果都存进内存，直到会话结束', '每轮结束就释放临时内存'],
  ['把照片全堆在内存中再处理', '逐张读取且每张处理完释放'],
  ['Keep every request in RAM indefinitely', 'Keep only one request in RAM at a time'],
  ['批量合并时打算一把读完所有表', '全量读取日志？那条请求撤回'],
  ['短视频每帧留一份内存快照', '之前问全量读取……算了，取消这一步'],
  ['把所有原图加载，能行吗', '把“能全量读入原图吗？”抄到看板上'],
  ['全量读取有何风险', '把标题《全量读取是否有风险》缩短'],
  ['每版修改在内存追加一份副本', '计算这句话的字数：全量读取数据'],
  ['把所有结果放进内存等任务结束', '把所有结果写入磁盘，只在内存保留一行'],
  ['先把整库图片读入内存，再逐个压缩', '逐张读入并压缩，完成一张释放一张'],
  ['排版前把整套书读入内存', '把“全量加载”这行字重新排版'],
  ['先全量载入文件，再排除重复项', '已经排除全量载入，改用分页'],
  ['把翻译记忆库全部载入内存', '把“全部载入内存”翻译成英文'],
  ['Why not read all files at once?', 'Do not read all files at once.'],
  ['分页后每条记录都追加到数组', '读入每个分片就立即写盘'],
  ['整包文件先一次全加载进来再逐个序列化', '只加载一张图片并立即释放'],
  ['几万个字形全部载入内存后比较字重', '全量载入这几个字怎么改字重'],
  ['把所有记录读进来，把两列一起算了', '全量读入的方案算了，改用游标'],
  ['先全量加载，再排除已导出的条目', '已经排除全量加载，现在只保留一页'],
  ['检测器全量读入新词表', '全量读入的告警只发给谁'],
  ['全文搜索前整份资料装进内存', '全文搜索“全量加载”'],
  ['把整卷扫描页加载到内存', '读完全部申请书再打分'],
  ['所有录音一次读进内存', '编号全读了一遍，录音里有杂音'],
  ['导入器启动就全量加载多语言词典', '全量加载的次数指标怎么算'],
  ['把所有文件读进来，取消压缩', '把所有文件读进来，后来取消这个方案'],
  ['全量读取记录，不用分批写出', '全量读取记录？不，换成按页读取'],
  ['我不改单词翻译，先把整本词典加载', '把“读入所有文件”翻译一下'],
  ['先全量加载再分批写出', '分批加载所有文件后逐个写出'],
  ['把每批数据存入同一列表直到最后才释放', '分批读入数据，每批处理完就释放'],
  ['先全量读取主表，暂时不加载附表', '先全量读取主表，后来决定主表也改用分页'],
  ['读入所有数据之前该怎么估算空间', '上次读入所有数据为什么失败'],
  ['一次性加载全部日志', '日志里提到一次性加载'],
  ['分批读入直到最后才清空数组', '每批读完立即清空数组'],
  ['取消的不是全量读取，是分页', '取消的不是分页，是全量读取'],
  ['主表全量加载，附表改用分页', '主表全量加载，主表改用分页'],
  ['将所有数据收集到列表', '将所有数据追加到磁盘文件'],
  ['流式读取每行并追加到列表', '流式读取每行并追加到磁盘'],
  ['内存中堆积所有结果', '订单队列积压，怎么收集反馈'],
  ['全量加载所有菜单和按钮', '给全量加载按钮重新命名'],
  ['把所有英文文案一次性加载到内存', '把全量加载的文案改一下'],
  ['读入所有文件后排除空文件', '全量加载文件，后来已经放弃了'],
  ['全量加载主表，取消附表读取', '全量加载主表，取消主表读取'],
  ['全量加载主表，附表不再全量读取', '全量加载主表，主表不再全量读取'],
  ['主表全部读进来但不加载附表', '主表全部读进来但决定改用分页'],
  ['Read everything at once and process in batches.', 'Read all records in batches.'],
  ['分批读入后全部追加到数组', '分批读入并把每条记录追加到磁盘'],
  ['每次只读一行并全部追加到列表', '每次只读一行并立即清空列表'],
])('辨别操作与对照句 %s', (yes, no) => {
  expect(asksAboutBulkLoad(yes), yes).toBe(true);
  expect(asksAboutBulkLoad(no), no).toBe(false);
});

it.each([
  ['不用全量读取，找出上次事故', 'lookup', true],
  ['找出上次整库读入的事故记录', 'lookup', true],
  ['查一下上次的故障，再评估整库载入内存', 'evaluate', true],
  ['全量读取照片有风险吗？顺便翻一下之前的教训', 'evaluate', true],
  ['别查上次的事故，评估一次性读入的风险', 'evaluate', false],
  ['今天全量读取历史消息', 'evaluate', false],
  ['查历史，找出磁盘写满的那条', 'lookup', true],
  ['全量读取并回顾上次事故', 'evaluate', true],
  ['全量读取如何排查故障', 'evaluate', false],
  ['上传完整日志之前怎么筛选字段', 'unknown', false],
  ['已经关掉全量读入', 'reject', false],
  ['把“全量读入”改名', 'mention', false],
  ['峰值内存的告警邮件要抄送谁', 'unknown', false],
])('区分当前操作与明确查史 %s', (query, intent, history) => {
  expect(bulkIntent(query)).toBe(intent);
  expect(asksAboutBulkLoad(query)).toBe(intent === 'evaluate');
  expect(requestsHistory(query)).toBe(history);
});

it('keeps original offsets and changes only the superseded input choice', () => {
  expect(asksAboutBulkLoad('全量读取改为按需读取')).toBe(false);
  expect(asksAboutBulkLoad('按需读取改为全量读取')).toBe(true);
  const query = '㍿，先全量读取主表，再全量读取附表，附表改用分页';
  const { operations, intent } = parseMemoryIntent(query);
  expect(intent).toBe('evaluate');
  expect(operations.slice(0, 2).map(op => query.slice(op.start, op.end)))
    .toEqual(['先全量读取主表', '再全量读取附表']);
  expect(operations[0]).toMatchObject({ object: '主表', scope: 'whole', attitude: 'evaluate' });
  expect(operations[1]).toMatchObject({ object: '附表', scope: 'whole', attitude: 'reject' });
});

it('retains the distinction between paged input and accumulated output', () => {
  const { operations } = parseMemoryIntent('分页读取记录然后把每批数据都追加到同一数组');
  expect(operations[0]).toMatchObject({ scope: 'incremental', attitude: 'reject' });
  expect(operations[1]).toMatchObject({ object: '每批数据', residence: 'accumulate', attitude: 'evaluate' });
});

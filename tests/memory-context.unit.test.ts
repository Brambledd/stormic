import { it, expect } from 'vitest';
import { incidentEvidence } from '../src/core/memory-evidence.js';
import { asksAboutBulkLoad } from '../src/core/memory-intent.js';

it.each([
  '渲染时内存溢出。复盘确认原因是所有素材解开到内存。',
  '每批图元都追加到数组。结果越积越多，最终内存超限。',
  '所有日志读成一块缓冲区，导致 OOM。',
  '每轮结果都拼进内存字符串，导致内存耗尽。',
])('links a supported observation %s', text => expect(incidentEvidence(text)).toBe('supported'));

it.each([
  '每批都保留在内存。另一个进程越存越多导致 OOM。',
  '全量读取后成功。其他服务因此内存溢出。',
  '每批追加到内存数组，最多保留三条，后来发生 OOM。',
  '全量加载素材。独立任务的结果越积越多，导致 OOM。',
  '所有日志读入内存。监控服务 OOM。',
  '术语表新增“全量加载”和“内存溢出”两个词条。',
  '全量加载素材。结果可能导致 OOM。',
  '每页都追加到数组。结果越积越多导致 OOM。后来排除了此原因。',
])('rejects unrelated or uncertain observations %s', text => expect(incidentEvidence(text)).not.toBe('supported'));

it.each([
  '把没有处理完的图片一直往内存里堆', '把所有片段依次拼到内存',
  '将所有编辑快照复制进撤销栈', '每段音频都塞进内存队列',
  '缓冲一直往内存里堆', '把采样坐标点全部攒在内存',
  '直到窗口关闭都不释放', '把整年的日志一次拉回内存',
  '把整表拉回本地内存', '所有图块一次读全', '每轮都往常驻字典里添一项',
  '把全部像素读成一个数组', '先把所有记录一把读到进程里，再排序',
  '每条数据都拼进内存字符串', '原来按页处理，现在把全部结果依次放进内存列表',
])('identifies retained input %s', text => expect(asksAboutBulkLoad(text)).toBe(true));

it.each([
  '没有把数据一直往内存里堆', '所有片段依次写出，每次用完立即释放',
  '每轮只往数组追加最多三条并立即清空', '每轮读取一行',
  '每次追加到内存列表，最多保留两条', '撤销全量读入方案',
  '每轮只读一个样本，然后清空缓存',
  '全量读取订单，别这么做了', '原定全量加载，现在改按片读取，每片立即释放',
  '之前的方案作废，包括全量读入文档', '挑错别字：“把全部图像读入内存，然后压缩。”',
  '每轮往数组追加，最多保留三条', '每条数据都拼进内存字符串，每轮立即清空',
])('respects cancellation, quotation and limits %s', text => expect(asksAboutBulkLoad(text)).toBe(false));

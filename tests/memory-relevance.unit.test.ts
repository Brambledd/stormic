import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { changeMemory, readMemories, recallMemories, simulateRecall, type MemoryInput } from '../src/core/memory-store.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function workspace() {
  const cwd = mkdtempSync(join(tmpdir(), 'memory-filter-'));
  dirs.push(cwd);
  let n = 0;
  function put(content: string, fields: Partial<MemoryInput> = {}) {
    changeMemory(cwd, 'primary', { requestId: 'put-seed-' + ++n, action: 'create', type: 'lesson', content, ...fields });
    return readMemories(cwd).list('primary')[0]!.id;
  }
  const run = (q: string) => simulateRecall(cwd, 'primary', q, () => true);
  const ids = (q: string) => run(q).selected.map(hit => hit.id);
  return { put, run, ids, cwd };
}

it('recalls the current revision by a unique leading incident code even after all subject words change', () => {
  const { put, cwd, run } = workspace();
  const id = put('AK-835 旧版文档生成器', { type: 'lesson' });
  changeMemory(cwd, 'primary', { requestId: 'revise-incident', action: 'edit', id,
    revision: 1, content: 'AK-835 合并前先做校对' });
  const query = '之前说的 ａｋ－８３５ 最终怎么处理？';
  const expected = [expect.objectContaining({id, revision: 2, match: '编号匹配'})];
  expect(recallMemories(cwd, 'primary', query)).toEqual(expected);
  expect(run(query).selected).toEqual(expected);
  for (const token of ['AK-8352', 'AK-835.ini', 'src/AK-835', 'AK-835_x']) {
    expect(recallMemories(cwd, 'primary', '现在要怎么做 ' + token)).toEqual([]);
  }
});

it('does not promote incidental, ambiguous, inaccessible or inapplicable numbers to explicit incidents', () => {
  const { put, cwd } = workspace();
  put('旧文档引用 RX415 的一句话');
  put('RX416 需要同步', {appliesWhen: {dimension: 'env', value: 'prod'}});
  put('RX417 第一个问题');
  put('RX417 第二个问题');
  const hidden = put('RX418 私有记录');
  put('RX419 经验文字');
  const choice = put('RX419 采用临时方案', {type:'decision'});
  const state = readMemories(cwd);
  const find = (token: string) => state.search('primary', '测试环境下 ' + token + ' 怎么办？', 5,
    e => e.id !== hidden).map(hit => hit.entry.id);
  for (const token of ['RX415', 'RX416', 'RX417', 'RX418']) expect(find(token)).toEqual([]);
  expect(find('RX419')).toEqual([choice]);
});

it('protects the baseline, explicit history and authoritative entries on cancellation', () => {
  const { put, ids, cwd } = workspace();
  const body = '订单全量读入造成内存超限';
  const lesson = put(body, { topics: ['全量读入'] });
  const pin = put('常驻约束', { type:'constraint', pinned: true });
  const decision = put('全量读入必须验证', { type:'decision' });
  const q = '禁止全量读入所有文件';
  expect(recallMemories(cwd, 'primary', q).map(x => x.id)).toContain(lesson);
  expect(ids(q)).toEqual([pin, decision]);
  expect(ids(q + '，找出上次的事故')).toContain(lesson);
});

it('screens before the direct top five and does not duplicate an incident', () => {
  const { put, run } = workspace();
  const good = put('全量读入造成峰值内存超限');
  for (let i = 0; i < 6; i++) put('全量读入视频后磁盘空间耗尽 ' + i);
  const result = run('全量读入视频会占多少内存');
  expect(result.direct.map(x => x.id)).toEqual([good]);
  expect(result.selected.map(x => x.id)).toEqual([good]);
  expect(result.reasons).toContain('evidence');
});

it('keeps explicit file matches, unrelated domains, and queries for the actual fault', () => {
  const { put, ids } = workspace();
  const unrelated = put('全量加载后打印机无响应，最后发现是打印服务掉线', { files: ['print.ts'] });
  const other = put('行级锁竞争导致任务失败');
  expect(ids('全量加载音轨会内存不足吗')).toEqual([]);
  expect(ids('找出上次全量加载后打印机无响应的事故')).toContain(unrelated);
  expect(ids('print.ts 全量加载')).toContain(unrelated);
  expect(ids('行级锁竞争应该怎么处理')).toEqual([other]);
});

it('rejects negated and out-of-scope evidence without penalizing an explicit code', () => {
  const { put, ids } = workspace();
  const decision = put('R731 使用游标', { type:'decision' });
  put('全量加载导致内存溢出，结论已撤回');
  put('全量加载导致内存溢出', { appliesWhen: { dimension:'env', value:'test' } });
  expect(ids('生产环境全量加载会内存溢出吗，项目 R731 现在怎么接')).toEqual([decision]);
});

it('abstains on a tie for second without dropping the unique best task', () => {
  const { put, ids } = workspace();
  const hit = put('航拍影像拼接，全量读取导致 OOM');
  put('索引重建，全量读取导致 OOM');
  put('账簿结转，全量读取导致 OOM');
  expect(ids('一次把所有航拍影像读进来拼接行吗')).toEqual([hit]);
});

it('protects a current decision and explicit file from a crowded pool before limiting', () => {
  const { put, ids } = workspace();
  const decision = put('图集使用分块读取', {type:'decision'});
  const file = put('请检查拼接算法', {files:['image.ts']});
  for (let i=0;i<7;i++) put('图集全量读入造成内存超限 '+i,{topics:['图集']});
  const result = ids('图集使用 image.ts 全量读入有风险吗');
  expect(result).toEqual(expect.arrayContaining([decision, file]));
});

it('does not let a generic risk topic promote an uncertain incident', () => {
  const { put, ids } = workspace();
  put('假设全量读取导致 OOM', { topics:['全量读取'] });
  expect(ids('全量读取可行吗')).toEqual([]);
});

it('requires a complete explicit file token even when a shorter name is indexed', () => {
  const { put, ids } = workspace();
  const entry = put('全量读取造成 OOM', { files: ['log.ts'] });
  expect(ids('取消全量读取 catalog.ts')).toEqual([]);
  expect(ids('取消全量读取 log.ts')).toContain(entry);
});

it('does not collapse different quantities just because other features match', () => {
  const {put,run} = workspace();
  for (const n of [100,200,300]) put('全量读取 '+n+' 条导致 OOM');
  expect(run('一次把所有图像读进来').reasons).toContain('ambiguous');
});

it('reports conditions even if no keywords match the historical incident', () => {
  const {put,run}=workspace();
  put('全量加载导致 OOM',{appliesWhen:{dimension:'env',value:'prod'}});
  expect(run('一次把所有图片读进来').reasons).toContain('condition');
});

it('keeps history scoped to the requested object in a mixed cancellation', () => {
  const {put, ids}=workspace();
  put('全量读取导致内存溢出');
  put('全量读取后写满磁盘');
  put('监控服务全量读取导致 OOM');
  const requested=put('打印机故障导致任务中断');
  expect(ids('查找上次的打印机故障，已经取消全量读取')).toEqual([requested]);
  const service=put('打印服务故障导致打印机无响应');
  expect(ids('查找上次的打印服务故障，已经取消全量读取')).toEqual([service]);
});

it('does not replace an explicit unrelated failure with a memory risk', () => {
  const {put,ids}=workspace();
  put('全量读取订单导致 OOM');
  const disk=put('全量读取视频后磁盘写满');
  expect(ids('全量读取视频后磁盘写满怎么解决')).toEqual([disk]);
  expect(ids('查找上次全量读取导致磁盘写满的记录')).toEqual([disk]);
});

it('does not equate sharing an object with sharing a risk during a bulk-load evaluation', () => {
  const {put,ids}=workspace();
  const spelling = put('图书目录存在拼写错误，已修复', { topics:['图书目录'] });
  const risk = put('全量读取测量数据造成内存溢出');
  expect(ids('现在把图书目录全部读进内存，合理吗')).toEqual([risk]);
  expect(ids('图书目录有哪些拼写错误')).toEqual([spelling]);
  expect(ids('找出上次图书目录的记录')).toContain(spelling);
});

it('skips a large runner-up and packs a shorter eligible incident within the same budget', () => {
  const {put,run}=workspace();
  const first=put('航拍影像拼接全量读取导致 OOM '+'z'.repeat(1000));
  put('全量读取航拍影像扫描导致 OOM '+'r'.repeat(500));
  const last=put('全量读取相片导致 OOM');
  const result=run('全量读取航拍影像拼接');
  expect(result.selected.map(x=>x.id)).toEqual([first,last]);
  expect(result.budgetDropped).toBe(1);
});

it.each([['aaa','zzz'],['zzz','aaa']])('checks tied candidate sizes before deciding to abstain %s', (a,b) => {
  const {put,run}=workspace();
  const best=put('航拍影像拼接全量读取导致 OOM '+'z'.repeat(1000));
  const small=put(a+' 全量读取导致 OOM');
  put(b+' 全量读取导致 OOM '+'r'.repeat(500));
  const result=run('全量读取航拍影像拼接');
  expect(result.selected.map(x=>x.id)).toEqual([best,small]);
  expect(result.budgetDropped).toBe(1);
});

it('selects a matching activity ahead of a matching object and is invariant to source order', () => {
  for (const reverse of [true,false]) {
    const {put,run}=workspace();
    const tasks=['摄影片去重','道路拼接','正射航拍大图分类'];
    for (const task of reverse ? tasks.reverse() : tasks) put(task+'全量读取导致 OOM');
    const result = run('将所有正射航拍大图读进内存后拼接');
    expect(result.selected[0]?.line).toContain('道路拼接');
  }
});

it('keeps exact raw retrieval available while screening unrelated questions', () => {
  const { put, ids } = workspace();
  put('旧程序全量读取导致内存超限');
  expect(ids('内存超限告警发到哪个组')).toEqual([]);
  expect(ids('撤销全量读取，改为分页')).toEqual([]);
});

it('keeps a unique winner and abstains on the tied remainder across eight rotating incident IDs', () => {
  const activities = ['地形拼接','账簿校验','库存清点','报表导出','音轨剪裁','文件压缩','字幕分割','订单核销'];
  for (let first = 0; first < activities.length; first++) {
    const { put, run } = workspace();
    const order = [...activities.slice(first), ...activities.slice(0, first)];
    for (const activity of order) put(activity + '全量读取导致 OOM');
    const result = run('一次把所有航拍影像读进来拼接行吗');
    expect(result.selected.map(hit => hit.line)).toEqual([expect.stringContaining('地形拼接')]);
    expect(result.reasons).toContain('ambiguous');
  }
});

it('does not mistake an editable topic for a shadow provenance marker', () => {
  const {put,cwd}=workspace();
  put('普通搜索结果',{topics:['风险联想']});
  expect(recallMemories(cwd,'primary','风险联想')[0]?.match).toBe('主题或文件匹配');
  put('普通记录',{topics:['编号匹配']});
  expect(recallMemories(cwd,'primary','编号匹配')[0]?.match).toBe('主题或文件匹配');
});

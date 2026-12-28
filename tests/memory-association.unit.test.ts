import { it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeMemory, readMemories, memoryLog, recallMemories, evidence } from '../src/core/memory-store.js';
import { SessionStore } from '../src/core/store.js';
import * as memoryQuery from '../src/core/memory-query.js';
import { MemoryState } from '../src/core/memory-store.js';
import { RiskIndex } from '../src/core/memory-association.js';

const dirs: string[] = [];
function temp() {
  const cwd = mkdtempSync(join(tmpdir(), 'association-'));
  dirs.push(cwd);
  return cwd;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true}); });

// Frozen development matrix. Variants within a row are correlated, not a blind sample.
const objects = ['图片','音轨','视频帧','压缩包','训练集','文档','附件','地图瓦片','传感器数据','日志文件'];
const queries = [
  '一次把所有@读进来可以吗','能全量加载@吗','把@全部读入如何','@能一次性加载吗',
  '要把全部@载入内存吗','能一次读完所有@吗','把@一口气全读进来呢','一次性读取@行吗',
];
const negatives = [
  '把所有@改名','@加载失败','把@分批读入','不要全量加载@','@全部下载到硬盘',
  '如何避免一次性加载@','@峰值内存怎么测','今天下雨，想看@',
];
const content = '订单全量读入造成峰值内存超限';

it.each([
  ['若一次性加载图集后内存超限，记录日志','尚未测试'],
  ['全量加载了订单，性能正常','另一台机器内存超限'],
  ['全量导入运行完成','OOM 与这次操作无关'],
  ['全量读取造成内存超限。该结论已被撤回。',''],
  ['全量读取过去被认为导致 OOM，现已证伪',''],
  ['全量读入后没有内存超限。',''],
])('does not index counterfactual or unrelated evidence: %s',(body,reason)=>{
  const cwd=temp();
  changeMemory(cwd,'primary',{action:'create',requestId:'counterfact',type:'lesson',content:body,reason});
  expect(observe(cwd,'全量读取图片')).toEqual([]);
});

it.each(['对试验台一次性加载到最大载荷','全量加载的次数统计在哪看','一次性加载是错误选项',
  '把全量加载耗时这个指标换个名字','禁用一次性加载','请读取一次性授权码','全量加载并未启用'])(
  'separates measurements, physical loads and text from data loading: %s',query=>{
    const cwd=temp(); seed(cwd);
    expect(observe(cwd,query)).toEqual([]);
  });

it.each(['lesson','dead_end'] as const)('keeps explicit conditions on %s across edits, replacement and replay',type=>{
  const cwd=temp();
  changeMemory(cwd,'primary',{action:'create',type,requestId:'prod-only',content,
    appliesWhen:{dimension:'env',value:'prod'}});
  const item=readMemories(cwd).list('primary')[0]!;
  changeMemory(cwd,'primary',{action:'edit',requestId:'edit-one',id:item.id,revision:1,reason:'重试失败'});
  changeMemory(cwd,'primary',{action:'replace',requestId:'replace-one',id:item.id,revision:2,content:content+'两次'});
  const file=memoryLog(cwd);
  writeFileSync(file,readFileSync(file,'utf8')+'\n');
  expect(observe(cwd,'全量加载图片')).toEqual([]);
  expect(observe(cwd,'全量加载图片 env=test')).toEqual([]);
  expect(observe(cwd,'全量加载图片，生产环境')).toHaveLength(1);
  expect(recallMemories(cwd,'primary','订单全量读入 env=test')).toEqual([]);
});

it('stops cold backfill at its deadline without exposing a partial index, then resumes',()=>{
  const state=new MemoryState();
  for (const id of ['z','c','a','b']) state.apply({request:id,signature:id,entries:[{
    id,revision:1,root:'primary',type:'lesson',status:'active',content,reason:'',files:[],topics:[],updatedAt:1,pinned:false,
  }]});
  const advance=vi.spyOn(performance,'now').mockReturnValueOnce(0).mockReturnValueOnce(1).mockReturnValue(60);
  const update=vi.spyOn(RiskIndex.prototype,'update');
  try {
    expect(state.associations('primary','全量加载图片',()=>true)).toEqual([]);
    expect(update).toHaveBeenCalledTimes(1);
  } finally {
    advance.mockRestore(); update.mockRestore();
  }
  expect(state.associations('primary','全量加载图片',()=>true).map(c=>c.id)).toEqual(['a','b']);
});

it.each([
  '能不能一次性加载图片？','要不要把照片整个放到内存里？','把整份音频都读到内存里会不会很占空间？',
  '能把所有帧一起放进 RAM 吗？','将全套物料一次性放入内存是否可行？',
  '能把所有文件一股脑儿都读进来吗','直接将全部样本驻留在内存里怎么样？',
  'Can we read the entire archive into RAM?', 'What about loading all the textures at once?',
])('recognizes questions about bulk loading: %s', query=>{
  const cwd=temp(); seed(cwd);
  expect(observe(cwd,query)).toHaveLength(1);
});

it.each(['一次只读取一张图片','每次只加载一张，所有图片分开处理','全量加载图片的按钮颜色',
  '索引全部更新后再加载一条记录','全量读取的英文怎么说','Do not load all thumbnails at once'])(
  'does not connect an incidental phrase to a risk: %s', query=>{
    const cwd=temp(); seed(cwd);
    expect(observe(cwd,query)).toEqual([]);
  });

it('recognizes a failed attempt even when the next sentence describes the remedy',()=>{
  const cwd=temp();
  changeMemory(cwd,'primary',{action:'create',requestId:'remedied',type:'dead_end',
    content:'全量加载订单导致内存溢出。后来改用流式读取。'});
  expect(observe(cwd,'全量读取图片')).toHaveLength(1);
});

it.each(['全量读入没有导致 OOM','不能证明全量加载会造成内存超限','全量读取订单。另一个项目发生内存溢出。',
  '全量读取正常，未见内存超限','全量读入后内存并未超限','全量读入会导致内存溢出吗？'])(
  'requires both facts about the same incident: %s', text=>{
    const cwd=temp();
    changeMemory(cwd,'primary',{action:'create',requestId:'uncertain',type:'lesson',content:text});
    expect(observe(cwd,'能全量加载图片吗')).toEqual([]);
  });

it('keeps the original question separate from inferred concepts and ignores generated plans', () => {
  const query = memoryQuery.buildGoalMemoryQuery({title:'相册', goal:'全量加载图片', plan:'生产环境', summary:'env=prod'});
  expect(memoryQuery.buildAssociationQuery(query)).toEqual({
    original:query, explicit:['load.all'], inferred:['memory.peak'],
  });
});

it('filters scope, source, explicit conditions and direct duplicates before the stable top two', () => {
  const state = new MemoryState();
  for (const id of ['z','c','b','a','direct','1','0']) {
    state.apply({request:id,signature:id,entries:[{
      id, revision:1,root:'primary',type:'lesson',status:'active',content,reason:'',files:[],topics:[],
      updatedAt:1,pinned:false,
      ...(id==='0'?{appliesWhen:{dimension:'env',value:'prod'}}:{}),
      ...(id==='1'?{source:{sessionId:'private',messageId:'x',seq:1,hash:'x'}}:{}),
    }]});
  }
  const lookup = (query:string)=>state.associations('primary',query,()=>false,new Set(['direct','b']));
  expect(lookup('全量加载图片')).toEqual([{id:'a',revision:1},{id:'c',revision:1}]);
  expect(lookup('生产环境全量加载图片')).toEqual([{id:'0',revision:1},{id:'a',revision:1}]);
});

it('does not transfer an old risk to the new revision or index a pending lesson', () => {
  const cwd=temp(), {id}=seed(cwd), query='全量加载图片';
  expect(observe(cwd,query)).toHaveLength(1);
  changeMemory(cwd,'primary',{action:'edit',requestId:'edit-root',id,revision:1,content:'全量读入',reason:'OOM'});
  expect(observe(cwd,query)).toEqual([{id, revision:2}]);
  changeMemory(cwd,'primary',{action:'replace',requestId:'replace-root',id,revision:2,content:'全量加载成功'});
  changeMemory(cwd,'primary',{action:'propose',requestId:'propose-root',type:'lesson',content});
  expect(observe(cwd,query)).toEqual([]);
});

it.each(['你还单身吗','今天想怀旧','全量加载的反义词','仅加载一个文件','不打算一次读完所有文件','全量加载图标的文案'])(
  'stays silent outside the pilot: %s', query=>{
    const cwd=temp(); seed(cwd);
    expect(observe(cwd,query)).toEqual([]);
  });
function seed(cwd:string) {
  changeMemory(cwd,'primary',{action:'create',type:'lesson',requestId:'seed-order',content});
  return readMemories(cwd).list('primary')[0]!;
}
function observe(cwd:string,query:string,root='primary',allow=(_id:string)=>true) {
  return readMemories(cwd).associations(root,query,allow);
}
const variants = (rows:string[]) => objects.flatMap(o=>rows.map(q=>q.replace('@',o)));
it.each(variants(queries))('shared risk %s',query=>{
  const dir=temp(), item=seed(dir);
  expect(observe(dir,query)).toEqual([{id:item.id,revision:item.revision}]);
});
it.each(variants(negatives))('unrelated or negated %s',query=>{
  const dir=temp(); seed(dir);
  expect(observe(dir,query)).toEqual([]);
});

const codes=['R731','JOB920','VLT882','D041','DATA591','CTRL009','ARCHIVE','NEBULA','ORCHID','BLUEBIRD'];
it.each(codes.flatMap(code=>[0,1,2,3].map(mode=>[code,mode] as const)))('identifier %s variant %i',(code,mode)=>{
  const dir=temp();
  changeMemory(dir,'primary',{action:'create',requestId:'old-code',content:mode===0?code:'旧方案 '+code+' 走蓝线',
    appliesWhen:{dimension:'env',value:'prod'}});
  const {id,revision}=readMemories(dir).list('primary')[0]!;
  if(mode>=2) changeMemory(dir,'primary',{action:'replace',requestId:'new-code',id,revision,content:'改走绿线'});
  const hits=(s:string)=>recallMemories(dir,'primary',s);
  const ask=mode===3?code.toLowerCase()+'现在怎么接？生产环境':code+' 现在怎么接 env=prod';
  expect(hits(ask)).toHaveLength(1);
  expect(hits(ask)[0]!.line).toContain('当前有效');
  expect(hits(ask)[0]!.line).not.toContain('负责人已确认');
  if(mode>=2) expect(hits(ask)[0]!.line).not.toMatch(/蓝线/);
  expect(hits(code+'0 现在怎么接 env=prod')).toHaveLength(0);
  expect(hits(code+' 现在怎么接 env=test')).toHaveLength(0);
});

it.each(objects.flatMap(o=>['root','retire','edit','permission'].map(op=>[o,op] as const)))('boundary %s %s',(obj,op)=>{
  const dir=temp(), query='全量加载'+obj;
  const msg={id:'a',role:'user' as const,seq:1,senderId:'u',senderName:'user',timestamp:1,content};
  new SessionStore(dir).appendMessage('room',msg);
  changeMemory(dir,'primary',{action:'create',requestId:'seed-root',type:'lesson',content},evidence('room',msg));
  const {id,revision}=readMemories(dir).list('primary')[0]!;
  expect(observe(dir,query)).toHaveLength(1);
  if(op==='retire'||op==='edit') changeMemory(dir,'primary',{action:op,id,revision,requestId:'update-event',content:'已更新'});
  expect(observe(dir,query,op==='root'?'other':'primary',()=>op!=='permission')).toEqual([]);
});

it('replays without mutating the journal, limits to two and leaves direct recall intact',()=>{
  const dir=temp(), query='一次把所有图片读进来';
  for(let i=0;i<4;i++) changeMemory(dir,'primary',{action:'create',requestId:'seed-order-'+i,type:'lesson',content:content+i});
  const file=memoryLog(dir), raw=readFileSync(file,'utf8');
  writeFileSync(file,raw+'\n');
  const before=recallMemories(dir,'primary',query);
  expect(observe(dir,query)).toHaveLength(2);
  expect(observe(dir,query)).toEqual(observe(dir,query));
  expect(recallMemories(dir,'primary',query)).toEqual(before);
  expect(readFileSync(file,'utf8')).toBe(raw+'\n');
});

it('does not infer risks from a decision, a negation, or a weak match',()=>{
  const dir=temp();
  for(const [i,text] of [content,'避免全量读入造成内存超限','全量读入成功','全量读入没有内存超限'].entries())
    changeMemory(dir,'primary',{action:'create',requestId:'weak-match-'+i,type:i?'lesson':'decision',content:text});
  expect(observe(dir,'全量加载图片')).toEqual([]);
});

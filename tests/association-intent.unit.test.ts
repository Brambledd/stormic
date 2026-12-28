import { it, expect } from 'vitest';
import { MemoryState } from '../src/core/memory-store.js';
import { asksAboutBulkLoad } from '../src/core/memory-association.js';

it.each([
  '视频全解成帧存数组，最后统一编码','全量加载所有图片会不会爆内存','不走流式了，全量加载附件',
  '不再分批，而是一次性读入整个表','几百万条消息先在内存里攒着','所有快照都保留在堆里',
  '先将全部文档加载到内存，再做去重','整份快照直接 readFile 可以吗','先把全部音频解码到内存中','把全部数据留在内存再分批写盘',
])('bulk operation %s',q=>expect(asksAboutBulkLoad(q)).toBe(true));

it.each([
  '把全量加载这四个字加粗','不要全量加载照片','全量加载按钮换个位置','全量加载是不行的，改为分页',
  '已经放弃全量加载','全文搜索“全量加载”','禁止把所有附件放内存','全量加载？不，按需展示',
  '读入所有文件后逐个释放，每次只保留一个','一次性加载的英文翻译','全量加载是旧设计','每次只读一行',
  '全部文件分批加载到内存','只在文档里提到全量加载','现在不需要全量加载','全量加载已经被否决','所有用户都有内存限制','全部数据没有读进内存',
])('not a proposed bulk operation %s',q=>expect(asksAboutBulkLoad(q)).toBe(false));

it.each(['ABC','ACB','BAC','BCA','CAB','CBA'])('ranks the shared activity first %s',order=>{
  const state=new MemoryState();
  for (const id of order) {
    const topic=({A:'报表',B:'字典',C:'无人机正射影像拼接'} as Record<string,string>)[id];
    state.apply({request:id,signature:id,entries:[{id,root:'primary',status:'active',revision:1,
      type:'lesson',content:topic+'全量读入造成内存超限',files:[],topics:[],reason:'',pinned:false,updatedAt:1}]});
  }
  expect(state.associations('primary','航拍图拼接时能全量加载吗',()=>true).map(x=>x.id)).toEqual(['C','A']);
});

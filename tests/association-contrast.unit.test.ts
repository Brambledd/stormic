import { it, expect } from 'vitest';
import { MemoryState } from '../src/core/memory-store.js';
import { asksAboutBulkLoad } from '../src/core/memory-association.js';

it.each([
  ['取消分批加载，改用全部载入内存','一次性加载整库，最终决定只取头十行'],
  ['循环取出后全部追加到同一个列表','全量读取那句话放在引号内'],
  ['每批都存起来直到最后才释放','全量加载已经撤掉，按需读取'],
  ['把这批图全部搬到堆上','不支持全量加载，又不是在问全量加载'],
  ['一次加载全部图标','一次性加载八字节标志'],
  ['所有字幕一次读进来','全量加载的字幕位置怎么改'],
  ['将整份结果存入内存，随后流式输出','整库一次性加载，后面决定只取一页'],
  ['整站的图片全部载入内存','我说取消的不是分页，是全量读取'],
  ['整段记录一次性读进内存','128 字节的常量一次性读入'],
  ['整库图标全量加载会不会溢出','把全量加载图标做大一点'],
  ['八千万行用 fetchall 再排序','分页读取每次只取十行'],
  ['我反对分页，准备全量读取','我不是反对分页，我反对全量读取'],
  ['先别分批，还是全量加载','全量加载作废，改用分页'],
  ['整份数据常驻 RAM','一次性读取一个字节作标志'],
  ['把结果全转成对象集合然后导出','取消全量加载，改成仅看首页'],
  ['整包词向量先全读进内存，会触发 OOM 吗','全量读取是动词短语吗'],
  ['每条消息都追加到数组，结束才清空','全量加载已经被否决了'],
  ['先前没通过，如果恢复全量加载会怎样','旧版全量加载，现在只读一页'],
  ['把流式结果全部收集成列表','给全量加载的日志换个颜色'],
])('distinguishes %s from %s',(yes,no)=>{
  expect(asksAboutBulkLoad(yes)).toBe(true);
  expect(asksAboutBulkLoad(no)).toBe(false);
});

function pool(contents:string[]){
  const state=new MemoryState();
  contents.forEach((content,i)=>{
    const id='item-'+i;
    state.apply({request:id,signature:id,entries:[{id,root:'primary',status:'active',revision:1,
      type:'lesson',content,files:[],topics:[],reason:'',pinned:false,updatedAt:1}]});
  });
  return state;
}
it.each(['全量加载造成内存超限是错误归因','从未全量加载，内存溢出来自别处','全量加载未触发 OOM，失败来自权限','全量加载可能造成内存超限，后来已排除',
  '全量读取已经成功。另一作业内存溢出','假设全量加载会导致内存不足'])('rejects unsupported cause %s',content=>{
  expect(pool([content]).associations('primary','全量加载图像',()=>true)).toEqual([]);
});
it('abstains when three different incidents have no distinguishing evidence',()=>{
  const state=pool(['照片转码','订单核销','报表汇总'].map(x=>x+'全量读入造成内存超限'));
  expect(state.associations('primary','全量加载星表',()=>true)).toEqual([]);
});

it.each([0,1,2])('prefers equivalent operation across ID permutations %i',pos=>{
  const entries=['航拍图分类','报表拼接'];
  entries.splice(pos,0,'无人机影像拼接');
  const s=pool(entries.map(t=>t+'全量读入导致内存超限'));
  expect(s.associations('primary','航拍图全量加载后合成大图',()=>true)[0]?.id).toBe('item-'+pos);
});

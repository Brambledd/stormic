import { it, expect } from 'vitest';
import { MemoryState } from '../src/core/memory-store.js';
it('keeps direct history, pins and decisions independent of shadow filtering',()=>{
  const state=new MemoryState();
  for(const type of ['lesson','decision','constraint'] as const) {
    state.apply({request:type,signature:type,entries:[{id:type,type,content:'订单全量读入造成内存超限',root:'primary',
      status:'active',pinned:type==='constraint',revision:1,reason:'',topics:[],files:[],updatedAt:1}]});
  }
  const hits=(q:string)=>state.search('primary',q).map(h=>h.entry.id);
  expect(hits('禁止把所有文件读入内存')).toEqual(expect.arrayContaining(['constraint','decision','lesson']));
  expect(hits('禁止把所有文件读入内存，找出上次的事故')).toContain('lesson');
});
it('distinguishes an explicit short project code from an acronym definition',()=>{
  const s=new MemoryState();
  s.apply({request:'doc',signature:'doc',entries:[{id:'doc',type:'decision',content:'F6 使用 HTTP 传输',root:'primary',
    status:'active',pinned:false,revision:1,reason:'',topics:[],files:[],updatedAt:1}]});
  expect(s.search('primary','F6 现在怎么接')).toHaveLength(1);
  expect(s.search('primary','F6')).toHaveLength(1);
  expect(s.search('primary','请查 F6')).toHaveLength(1);
  expect(s.search('primary','HTTP 是什么意思')).toHaveLength(0);
  expect(s.search('primary','HTTP 项目选型是什么')).toHaveLength(1);
});
it('does not suppress a full registered project code in a definition query',()=>{
  const s=new MemoryState();
  s.apply({request:'route',signature:'route',entries:[{id:'route',type:'decision',content:'R731 走红线',root:'primary',
    status:'active',pinned:false,revision:1,reason:'',topics:[],files:[],updatedAt:1}]});
  expect(s.search('primary','R731 是什么')).toHaveLength(1);
});

import { it, expect, afterEach, vi } from 'vitest';
import { WorkspaceRuntime } from '../src/web/workspace-runtime.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeMemory, recallMemories, evidence, readMemories } from '../src/core/memory-store.js';
import { BrainstormRoom } from '../src/core/room.js';
import { SessionStore } from '../src/core/store.js';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { loadConfig } from '../src/core/config.js';
import type { AgentAdapter } from '../src/core/types.js';

const dirs:string[]=[];
function temp(){
  const dir=mkdtempSync(join(tmpdir(),'shadow-'));
  dirs.push(dir);
  return dir;
}
afterEach(()=>{for(const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true});});

it('rechecks live source permissions after the shadow index is warm',async()=>{
  const cwd=temp();
  const runtime=new WorkspaceRuntime({
    record:{id:'test',name:'test',rootPath:cwd,isStartup:true,addedAt:1,fsIdentity:{dev:'1',ino:'1'},
      preferences:{permissionMode:'read-only',fallbackTarget:'last-responder',maxAutoHops:1}},
    config:{...DEFAULT_CONFIG,associationMode:'shadow'},adapters:new Map(),newSession:true,
    roomCloseTimeoutMs:100,isRemote:false,worktreeRegistryDir:join(cwd,'registry'),
    callbacks:{onRoomEvent(){},onGitChanged(){},onActivityChanged(){},onRoomSettled(){},onGetVisibleRooms:()=>new Set()},
  });
  try {
    const source=runtime.selected, room=runtime.createRoom(), sid=source.sessionId;
    const msg={id:'msg',seq:1,role:'user' as const,senderId:'u',senderName:'U',timestamp:1,content:'全量读取订单导致内存超限'};
    runtime.store.appendMessage(sid,msg);
    changeMemory(cwd,'primary',{action:'create',requestId:'room-source',type:'lesson',content:msg.content},evidence(sid,msg));
    const lookup=()=>readMemories(cwd).associations('primary','全量加载图片',id=>room.canAccessMemorySource(id));
    expect(lookup()).toHaveLength(1);
    runtime.deleting.add(sid);
    expect(lookup()).toEqual([]);
    runtime.deleting.delete(sid);
    const blind=vi.spyOn(source,'strictBlind','get').mockReturnValue(true);
    expect(lookup()).toEqual([]);
    blind.mockRestore();
    expect(lookup()).toHaveLength(1);
    source.seal();
    expect(lookup()).toEqual([]);
  } finally {await runtime.dispose();}
});

it.each([['pilot','off'],['shadow','shadow'],[true,'off'],[undefined,'off']])(
  'only enables explicit shadow configuration: %s',(mode,expected)=>{
    const cwd=temp();
    writeFileSync(join(cwd,'brainstormic.config.json'),JSON.stringify({...DEFAULT_CONFIG,associationMode:mode}));
    expect(loadConfig(cwd).config.associationMode).toBe(expected);
    expect(DEFAULT_CONFIG.goalMemoryMode).toBe('off');
  });

it('does not promote ordinary English words or ambiguous identifiers',()=>{
  const cwd=temp();
  for (const [i,content] of ['R731 采用蓝线','R731 采用绿线','the build is slow'].entries())
    changeMemory(cwd,'primary',{action:'create',requestId:'collision-'+i,content});
  expect(recallMemories(cwd,'primary','R731 现在怎么接')).toEqual([]);
  expect(recallMemories(cwd,'primary','R731')).toEqual([]);
  expect(recallMemories(cwd,'primary','build 现在怎么接')).toEqual([]);
});

it('observes each turn once across topic changes and native retries, and skips disabled memory',async()=>{
  const cwd=temp(), calls:string[]=[];
  changeMemory(cwd,'primary',{action:'create',requestId:'prior-failure',type:'lesson',content:'PROBE_X 全量读入导致内存超限'});
  const adapter:AgentAdapter={
    kind:'codex',capabilities:{supportsNativeResume:true,supportsReadOnly:true},
    async checkAvailable(){return {ok:true};},
    async *invoke(req){
      calls.push(req.prompt);
      if (req.sessionId && calls.length===2) {yield {type:'error',message:'session not found'}; return;}
      yield {type:'session_init',sessionId:'native-'+calls.length};
      yield {type:'text_delta',text:'ok'};
      yield {type:'done',finalText:'ok'};
    },
  };
  const room=new BrainstormRoom({cwd,store:new SessionStore(cwd),adapters:new Map([[adapter.kind,adapter]]),
    config:{...DEFAULT_CONFIG,nativeContextDedup:true,associationMode:'shadow',
      agents:[{id:'one',name:'one',role:'review',aliases:['@one'],enabled:true,adapter:adapter.kind}]}});
  await room.sendUserMessage('@one 先核对标题');
  await room.sendUserMessage('@one 一次把所有图片读进来可以吗');
  expect(calls).toHaveLength(3);
  expect(room.getAssociationStats()).toEqual({queries:2,candidates:1});
  await room.sendUserMessage('@one 改聊天气');
  room.setProjectMemoryEnabled(false);
  await room.sendUserMessage('@one 一次把所有图片读进来可以吗');
  expect(room.getAssociationStats()).toEqual({queries:3,candidates:1});
  expect(calls.join('')).not.toContain('PROBE_X');
});

it('checks evidence after indexing and does not return a replaced incident',()=>{
  const cwd=temp(), store=new SessionStore(cwd), content='全量读入导致内存超限';
  const msg={id:'msg',seq:1,role:'user' as const,senderId:'u',senderName:'U',timestamp:1,content};
  store.appendMessage('origin',msg);
  changeMemory(cwd,'primary',{action:'create',type:'lesson',requestId:'seed-msg',content},evidence('origin',msg));
  const lookup=()=>readMemories(cwd).associations('primary','全量加载图片',()=>true);
  const first=lookup()[0]!;
  expect(first).toBeDefined();
  writeFileSync(store.getSessionPath('origin'),'');
  expect(lookup()).toEqual([]);
  changeMemory(cwd,'primary',{action:'replace',...first,requestId:'replace-msg',type:'lesson',content:'手工核对'});
  expect(lookup()).toEqual([]);
});

it.each(['off','shadow'] as const)('lead %s keeps association out of both prompt formats',async mode=>{
  const cwd=temp(), calls:string[]=[];
  changeMemory(cwd,'primary',{action:'create',requestId:'sample-order',type:'lesson',content:'PROBE_X 全量读入导致内存超限'});
  const adapter:AgentAdapter={
    kind:'openai-api',capabilities:{supportsNativeResume:false,supportsReadOnly:true},
    async checkAvailable(){return {ok:true};},
    async *invoke(req){
      calls.push(req.prompt,JSON.stringify(req.structuredPrompt));
      yield {type:'text_delta',text:'完成<team-ops>{"tasks":[],"decision":{"action":"complete","reason":"ok"}}</team-ops>'};
      yield {type:'done'};
    },
  };
  const room=new BrainstormRoom({cwd,store:new SessionStore(cwd),adapters:new Map([[adapter.kind,adapter]]),
    config:{...DEFAULT_CONFIG,goalMemoryMode:'lead',associationMode:mode,agents:['lead','worker'].map(id=>({
      id,name:id,role:id,aliases:['@'+id],enabled:true,adapter:adapter.kind,
    }))}});
  await room.startGoal({title:'相册',goal:'一次把所有图片读进来可以吗',leadId:'lead',memberIds:['worker'],allowWrite:false,maxTurns:3});
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.join('')).not.toContain('PROBE_X');
  expect(room.getAssociationStats()).toEqual({queries:mode==='off'?0:1,candidates:mode==='off'?0:1});
});

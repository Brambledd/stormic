import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeMemory, readMemories, evidence } from '../src/core/memory-store.ts';
import { DEFAULT_CONFIG } from '../src/core/config.ts';
import { BrainstormRoom } from '../src/core/room.ts';
import { SessionStore } from '../src/core/store.ts';
const results=[];
for(const late of [false,true]){
const cwd=mkdtempSync(join(tmpdir(),'aliascheck-')),store=new SessionStore(cwd);
try{
const msg={id:'m1',role:'user',senderId:'u',senderName:'U',seq:1,timestamp:1,content:'R731 BLUE_ONLY'};
store.appendMessage('alpha',msg);
changeMemory(cwd,'primary',{action:'create',requestId:'alpha-old',content:msg.content,type:'decision'},evidence('alpha',msg));
const old=readMemories(cwd).list('primary')[0];
changeMemory(cwd,'primary',{action:'propose',requestId:'alpha-new',content:'GREEN_ONLY',type:'decision',decisionKey:old.decisionKey});
const draft=readMemories(cwd).list('primary').find(x=>x.status==='candidate');
changeMemory(cwd,'primary',{action:'resolveDecision',requestId:'alpha-sup',resolution:'supersede',targetId:old.id,targetRevision:old.revision,id:draft.id,revision:draft.revision});
let count=0;
const calls=[];
const adapter={kind:'codex',capabilities:{supportsNativeResume:true,supportsReadOnly:true},async checkAvailable(){return {ok:true}},async *invoke(req){calls.push([req.prompt.includes('GREEN_ONLY'),Boolean(req.sessionId)]);yield {type:'session_init',sessionId:'s_test'};yield {type:'text_delta',text:'ok'};yield {type:'done',finalText:'ok'}}};
let allowed=true;
const room=new BrainstormRoom({cwd,store,canReadMemorySource:()=>{count++;return late ? count===1 : allowed},config:{...DEFAULT_CONFIG,nativeContextDedup:true,agents:[{id:'one',name:'one',aliases:['@one'],role:'review',enabled:true,adapter:'codex'}]},adapters:new Map([['codex',adapter]])});
await room.sendUserMessage('@one R731');
allowed=false;
if(!late)await room.sendUserMessage('@one R731');
console.log({late,count,calls});results.push(late ? !calls[0][0] : calls[0][0]&&!calls[1][0]&&!calls[1][1]);
}finally{rmSync(cwd,{recursive:true,force:true})}}
if(!results.every(Boolean)) throw Error('Alias chain not revalidated before dispatch or native resume');

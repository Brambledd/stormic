import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../src/core/store.js';
import { changeMemory, evidence, readMemories, inspectExperience } from '../src/core/memory-store.js';

it('revalidates every source and distinguishes a prompt hit from adoption', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'experience-'));
  try {
    const store = new SessionStore(cwd);
    for (const id of ['first','second']) {
      const message = {id, seq:1, senderId:'u', senderName:'user', role:'user', content:id, timestamp:1} as const;
      store.appendMessage(id, message);
      changeMemory(cwd,'root',{action:'create', type:'lesson', requestId:'create-'+id, content:id}, evidence(id,message));
    }
    const refs = readMemories(cwd).list('root').map(({id,revision}) => ({id,revision}));
    expect(refs).toHaveLength(2);
    const check = (sources = refs, allowed = true, root = 'root') =>
      inspectExperience(cwd, root, '', sources, id => allowed || id !== 'second', refs);
    expect(check()).toEqual({sourceCount:2, promptMatches:2, adoption:'unknown', outcome:'unknown'});
    expect(check([...refs,refs[0]!])).toEqual(check());
    expect(check([],true)).toBeUndefined();
    expect(check(refs,false)).toBeUndefined();
    expect(check(refs,true,'other')).toBeUndefined();
    expect(check([refs[0]!,{...refs[1]!,revision:99}])).toBeUndefined();
    expect(inspectExperience(cwd,'root','',refs,()=>true,[])).toMatchObject({promptMatches:0});
    expect(inspectExperience(cwd,'root','',refs,()=>{throw Error('offline');},refs)).toBeUndefined();
    const entry = readMemories(cwd).list('root')[0]!;
    changeMemory(cwd,'root',{action:'edit',id:entry.id,revision:entry.revision,requestId:'edit-first',content:'updated'});
    expect(check()).toBeUndefined();
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

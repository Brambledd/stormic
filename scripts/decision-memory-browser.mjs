// node --import tsx scripts/decision-memory-browser.mjs
import { withFixture, runBrowser } from './e2e-fixture.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { changeMemory, memoryLog, readMemories, recallMemories } from '../src/core/memory-store.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

await withFixture('decision-memory', async ({dir, shotsDir}) => {
  const cwd = dir('repo');
  const entries = () => readMemories(cwd).list('primary');
  function seed(action, content, decisionKey) {
    changeMemory(cwd, 'primary', {action, requestId:randomUUID(), type:'decision', content, decisionKey});
    return entries().find(e => e.content === content);
  }
  for (const value of ['prod','legacy']) {
    changeMemory(cwd,'primary',{action:'create', requestId:randomUUID(), type:'decision',
      content:'日志归档 '+value, decisionKey:'archive', appliesWhen:{dimension:'env',value}});
  }
  const log = memoryLog(cwd);
  writeFileSync(log,readFileSync(log,'utf8').replace('"value":"legacy"','"value":"生产"'));
  const outdated = entries().find(e=>e.content==='日志归档 legacy');
  const retained = entries().find(e=>e.content==='日志归档 prod');
  const blue = seed('create', '订单导入走蓝线');
  const green = seed('propose', '订单导入走绿线', blue.decisionKey);
  const test = seed('create', '部署用甲');
  const prod = seed('propose', '部署用乙');
  await runBrowser({cwd, registry:dir('registry'), shotsDir, readOnly:true, agents:[
    {id:'alpha',name:'alpha',aliases:['@alpha'],role:'test',enabled:true,adapter:'custom-cli',
      command:process.execPath,extraArgs:['-e','console.log("ok")']},
  ]}, async ({page,url}) => {
    await page.goto(url);
    await page.locator('#msg-input').waitFor();
    const open = () => page.evaluate(async () => (await import('/modules/inspector.js')).openInspectorTab('panel-memory'));
    const input = page.locator('#msg-input');
    await input.fill('@alpha 这就定了，通知改用邮件。');
    await input.press('Enter');
    await page.locator('.md-body').filter({hasText:'通知改用邮件'}).first().waitFor();
    const natural = entries().find(e=>e.content.includes('邮件'));
    assert(natural?.source && natural.status==='candidate');
    const inaccessible = '不可访问的候选';
    changeMemory(cwd,'primary',{action:'propose',type:'decision',content:inaccessible,requestId:randomUUID()},
      {...natural.source, sessionId:randomUUID()});
    const payload = await page.evaluate(async ()=>(await import('/modules/state.js')).apiFetch('/api/memory/entries'));
    assert.equal(payload.entries.find(e=>e.id===natural.id)?.stale,false,'candidate must locate original source');
    assert(!JSON.stringify(payload).includes(inaccessible),'inaccessible source leaked in list');
    const denied = entries().find(e=>e.content===inaccessible);
    const status = await page.evaluate(async denied=>{
      const {state,apiFetch}=await import('/modules/state.js');
      try {
        await apiFetch('/api/memory/entries',{method:'POST',body:JSON.stringify({
          action:'confirm',id:denied.id,revision:denied.revision,requestId:crypto.randomUUID(),
          sessionId:state.sessionId,workspaceId:state.workspaceId,root:state.executionRootId,
        })});
      } catch (err) {return err.status;}
    },denied);
    assert.equal(status,409);
    await open();
    const item = e => page.locator('[data-memory-id="' + e.id + '"]');
    const conflict = /待裁决|recall paused/;
    await item(retained).filter({hasText:conflict}).waitFor();
    assert.equal(recallMemories(cwd,'primary','日志归档 env=prod').length,0);
    page.once('dialog',d=>d.accept());
    await item(outdated).locator('button').last().click();
    await item(retained).filter({hasNotText:conflict}).waitFor();
    assert.deepEqual(recallMemories(cwd,'primary','日志归档 env=prod').map(e=>e.id),[retained.id]);
    console.log('Legacy conflict suspended and manually resolved');
    const form = page.locator('#memory-form');
    const field = name => form.locator('[name="' + name + '"]');
    const submit = form.locator('[type=submit]');
    const review = async e => {
      await item(e).locator('button').first().click();
      await field('decisionTarget').selectOption(e === green ? blue.id : test.id, {timeout:2500});
    };
    await item(natural).locator('button').first().click();
    await item(natural).locator('pre').filter({hasText:'通知改用邮件'}).waitFor();
    await item(natural).locator('button').nth(1).click();
    await field('decisionTarget').selectOption('new');
    await submit.click();
    await form.waitFor({state:'hidden'});
    assert.equal(entries().find(e=>e.id===natural.id).status,'active');
    const retry = page.locator('[data-reeval]');
    await retry.waitFor({timeout:3000});
    page.once('dialog',d=>d.dismiss());
    await retry.selectOption('alpha');
    assert.equal(await retry.inputValue(),'');
    page.once('dialog',d=>d.accept());
    const response = page.waitForResponse(res=>res.url().endsWith('/api/memory/reeval'));
    await retry.selectOption('alpha');
    assert((await response).ok());
    await page.locator('.msg-card .md-body').filter({hasText:'ok'}).nth(1).waitFor();
    await review(green);
    assert(await submit.isDisabled());
    await field('resolution').selectOption('supersede');
    await page.route('**/api/memory/entries', r => r.fulfill({status:409,json:{error:'刷新后重试'}}), {times:1});
    await submit.click();
    await form.locator('[role=alert]').filter({hasText:'刷新后重试'}).waitFor();
    assert.equal(await field('content').inputValue(),green.content);
    await submit.click();
    await form.waitFor({state:'hidden'});
    assert.equal(entries().find(e=>e.id===blue.id).replacedBy,green.id);
    await review(prod);
    await field('resolution').selectOption('coexist');
    await page.setViewportSize({width:390,height:844});
    await field('oldValue').fill('测试');
    await field('newValue').fill('测试');
    assert(await submit.isDisabled());
    await field('newValue').fill('生产');
    assert(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await submit.click();
    await form.waitFor({state:'hidden'});
    assert.equal(entries().find(e=>e.id===test.id).appliesWhen.value,'测试');
    assert.equal(entries().find(e=>e.id===prod.id).appliesWhen.value,'生产');
    await page.setViewportSize({width:1440,height:900});
    const prior = await page.evaluate(async () => {
      const {apiFetch,state} = await import('/modules/state.js');
      const previous = state.sessionId;
      await apiFetch('/api/sessions/new',{method:'POST',body:JSON.stringify({
        memberIds:['alpha'], targetWorkspaceId:state.workspaceId, directoryMode:'primary', requestId:crypto.randomUUID()
      })});
      return previous;
    });
    await page.waitForFunction(async prev => {
      const {state} = await import('/modules/state.js');
      return state.sessionId && state.sessionId !== prev;
    },prior);
    await page.reload();
    await page.locator('#msg-input').waitFor();
    await open();
    await item(prod).filter({hasText:'生产'}).waitFor();
    await item(blue).locator('button[data-chain]').click();
    await item(blue).locator('ol').filter({hasText:green.content}).waitFor({timeout:2000});
    await item(blue).locator('button[data-history]').click();
    await item(green).waitFor();
    await page.locator('#memory-search').evaluate((node,id) => {
      if (node.value !== id) throw Error('History did not navigate');
    },green.id);
    await page.evaluate(async id => {
      const {state} = await import('/modules/state.js');
      const {renderTimelineFull} = await import('/modules/timeline.js');
      state.messages = ['failed','completed'].map((memoryStatus,i)=>({
        role:'agent', id:crypto.randomUUID(), senderName:'Alpha', senderId:'alpha', content:'test', seq:i+1,
        timestamp:Date.now(), meta:{diagnostics:{promptSummary:{memoryStatus,memoryHits:[{id,revision:1,match:'topic'}]}}}
      }));
      renderTimelineFull();
    },blue.id);
    const refs = page.locator('[data-memory-ref]');
    assert.equal(await refs.count(),1);
    await refs.click();
    await page.waitForFunction(id=>document.querySelector('#memory-search').value===id,blue.id);
    await item(blue).waitFor();
    await item(blue).locator('button[data-history]').click();
    await item(green).locator('[data-correct]').click();
    await field('content').fill('订单导入走紫线');
    await submit.click();
    await form.waitFor({state:'hidden'});
    const purple = entries().find(e=>e.content==='订单导入走紫线');
    assert.equal(purple.replaces,green.id);
    await item(green).locator('[data-chain]').click();
    await item(green).locator('ol').filter({hasText:purple.content}).waitFor();
    await page.route('**/api/memory/entries?*', r=>r.fulfill({json:{total:1,entries:[{...blue,stale:true}]}}));
    await page.evaluate(async ()=>(await import('/modules/memory.js')).refreshMemories(true));
    await item(blue).waitFor();
    await item(blue).locator('p').waitFor({state:'detached'});
    assert(!(await item(blue).textContent()).includes(blue.content));
    console.log('Decision UI: natural proposal, source, denied confirmation, re-evaluation, mobile, retry, replacement, coexistence, new room, reload, history, references and stale source passed');
  });
});

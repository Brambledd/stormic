import { withFixture, runBrowser } from './e2e-fixture.mjs';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

await withFixture('analytics', async ({dir, shotsDir}) => {
  const cwd=dir('repo'), registry=dir('registry'), sessions=dir('repo/.stormic/sessions');
  const agents=['alpha','beta'].map((id,i)=>({id,name:i?'乙方':'甲方',aliases:['@'+id],enabled:true,
    adapter:'custom-cli',command:process.execPath}));
  const now=Date.now();
  for (const id of ['sample','other']) {
    const meta={id,createdAt:now,updatedAt:now,cwd,title:'Room '+id};
    const rows=Array.from({length:35},(_,i)=>({type:'message',message:{seq:i+1,id:id+i,role:'agent',
      senderId:'alpha',senderName:'甲方',timestamp:now-i*3600000,content:'sample',
      meta:i===0 ? {diagnostics:{command:'agy'}, model:'gemini-4-neon',usage:{totalTokens:100,inputTokens:70,outputTokens:30,cachedInputTokens:3000}}
        : {model:'GLM-5.4',usage:{totalTokens:100,inputTokens:70,outputTokens:30,cachedInputTokens:30,cacheAccounting:'included'}}}}));
    if (id==='other') {
      for (const [i,model] of ['GPT-6.3-Astra','gpt-6.3-astra','older-only'].entries()) {
        rows.push({type:'message',message:{seq:36+i,id:'beta'+i,role:'agent',senderId:'beta',senderName:'乙方',
          timestamp:now-(i===2?14:0)*86400000,content:'sample',meta:{model,usage:{totalTokens:100}}}});
      }
    }
    await writeFile(join(sessions,id+'.jsonl'),[{type:'meta',meta},...rows].map(x=>JSON.stringify(x)).join('\n')+'\n');
  }
  await runBrowser({cwd,registry,shotsDir,agents},async({page,url})=>{
    await page.goto(url);
    await page.waitForFunction(async()=>!!(await import('/modules/state.js')).state.workspaceId);
    const input=page.locator('#msg-input'),dialog=page.locator('#analytics-dialog');
    await input.fill('draft');
    await page.locator('#btn-analytics').click();
    await dialog.locator('[data-agent="alpha"]').waitFor();
    assert.equal(await dialog.locator('.an-cards strong').first().textContent(),'13,200');
    const cells = dialog.locator('tr:has([data-agent="alpha"]) td');
    assert.equal(await cells.nth(1).textContent(),'13,000');
    assert.equal(await cells.nth(2).textContent(),'7,000');
    assert.equal(await cells.nth(3).textContent(),'8,040');
    assert.equal(await dialog.locator('[data-agent]').count(),2);
    await page.screenshot({path:join(shotsDir,'overview.png')});
    const model=dialog.locator('select[name=model]'),member=dialog.locator('select[name=agentId]');
    const total=dialog.locator('.an-cards strong').first();
    const loaded=()=>page.waitForFunction(()=>!document.querySelector('#analytics-dialog .an-notice').textContent.includes('正在汇总'));
    const choose=async (loc,value)=>{ await loc.selectOption(value); await loaded(); };
    assert.deepEqual((await model.locator('option').allTextContents()).filter(m=>m.toLowerCase()==='gpt-6.3-astra'),['gpt-6.3-astra']);
    await choose(member,'alpha');
    await choose(model,'GLM-5.4');
    assert.equal(await member.inputValue(),'alpha');
    await choose(model,'gpt-6.3-astra');
    assert.equal(await member.inputValue(),'');
    assert.equal(await total.textContent(),'200');
    assert.match(await dialog.locator('.an-notice').textContent(),/清除成员/);
    await choose(member,'alpha');
    assert.equal(await model.inputValue(),'');
    assert.equal(await total.textContent(),'13,000');
    await choose(model,'older-only');
    await dialog.locator('[data-action="clear"]').click();
    await loaded();
    assert.equal(await member.inputValue(),'');
    assert.equal(await model.inputValue(),'');
    assert.equal(await total.textContent(),'13,300');
    await choose(dialog.locator('select[name=period]'),'7d');
    await choose(model,'older-only');
    await dialog.locator('[data-action="all-time"]').click();
    await loaded();
    assert.equal(await total.textContent(),'100');
    assert.equal(await model.inputValue(),'older-only');
    await dialog.locator('[data-action="reset"]').click();
    await loaded();
    await dialog.locator('[data-agent="alpha"]').click();
    await dialog.locator('.an-heat').waitFor();
    assert.equal(await dialog.locator('tbody tr').count(),30);
    await choose(model,'gpt-6.3-astra');
    assert.equal(await member.inputValue(),'');
    assert.equal(await dialog.locator('tbody tr').count(),2);
    await choose(dialog.locator('select[name=split]'),'model');
    assert.equal(await dialog.locator('.an-legend span').count(),1);
    await choose(member,'alpha');
    assert.equal(await model.inputValue(),'');
    await dialog.locator('[data-action="chart"]').click();
    assert.equal(await dialog.locator('polyline').count(),2);
    const download=page.waitForEvent('download');
    await dialog.locator('[data-action="csv"]').click();
    assert.equal((await download).suggestedFilename(),'stormic-usage.csv');
    await dialog.locator('.an-heat [data-day]').last().click();
    await dialog.locator('input[name=from]').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.equal(await input.inputValue(),'draft');
    await page.locator('#btn-token-breakdown').click();
    await page.locator('[data-open-analytics]').click();
    await dialog.locator('[data-tab="sessions"]').click();
    await dialog.locator('.an-rank').first().waitFor();
    const current=await page.evaluate(async()=>(await import('/modules/state.js')).state.sessionId);
    const target=current==='sample'?'other':'sample';
    await dialog.locator('[data-room="'+target+'"]').first().click();
    await page.waitForFunction(async id=>(await import('/modules/state.js')).state.sessionId===id,target);
    await page.evaluate(()=>{localStorage.setItem('stormic.language','en');localStorage.setItem('stormic.theme','dark');});
    await page.reload();
    await page.waitForFunction(async()=>!!(await import('/modules/state.js')).state.workspaceId);
    await page.setViewportSize({width:390,height:820});
    await page.locator('#btn-analytics').click();
    await dialog.locator('[data-agent="alpha"]').waitFor();
    assert.equal(await dialog.locator('h2').textContent(),'Activity and usage');
    await page.screenshot({path:join(shotsDir,'mobile.png')});
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
    await page.route('**/api/analytics/summary?*', async route=>{
      const response=await route.fetch();
      const data=await response.json();
      delete data.totals.reportedTokens;
      for (const a of data.byAgent) delete a.reportedTokens;
      data.filters.models.unshift('GPT-6.3-Astra');
      await route.fulfill({response,json:data});
    });
    await dialog.locator('[data-action="refresh"]').click();
    await dialog.getByText(/Legacy totals/).waitFor();
    assert.equal(await total.textContent(),'13,200');
    assert.equal(await model.locator('option').filter({hasText:/gpt-6.3-astra/i}).count(),1);
    await model.selectOption('gpt-6.3-astra');
    await dialog.locator('.an-cards strong').filter({hasText:/^200$/}).waitFor();
    console.log('PASS analytics overview, filters, chart, CSV, drilldown, draft, navigation and mobile English');
  });
});

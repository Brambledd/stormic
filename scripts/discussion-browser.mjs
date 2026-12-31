import assert from 'node:assert/strict';
import { withFixture, runBrowser } from './e2e-fixture.mjs';

await withFixture('discussion', async ({ dir, shotsDir }) => {
  const agents = ['alpha', 'beta'].map(id => ({
    id, name: id, aliases: ['@' + id], enabled: true, adapter: 'custom-cli', command: process.execPath,
    extraArgs: ['-e', "const text=require('node:fs').readFileSync(0,'utf8');console.log(text.includes('各提炼成一条') ? JSON.stringify({steps:[2,3,5].map(seq=>({seq,task:'复用步骤'+seq,agentId:'alpha'}))}) : '" + id + " 观点与证据'.repeat(40))"],
  }));
  await runBrowser({ shotsDir, cwd: dir('repo'), registry: dir('registry'), readOnly: true, agents },
    async ({ page, url }) => {
      await page.goto(url);
      const loc = selector => page.locator(selector);
      const input = loc('#msg-input');
      const state = () => page.evaluate(async () => (await import('/modules/state.js')).state.sessionId);
      async function send(text, count) {
        await input.fill(text);
        await input.press('Enter');
        await loc('.role-agent').nth(count - 1).waitFor({ timeout: 20000 });
        await loc('#live-bay').waitFor({ state: 'hidden', timeout: 20000 });
      }
      await send('@alpha @beta 分别提出方案', 2);
      const original = await state();
      let requests = 0;
      page.on('request', req => { if (req.url() === url + '/api/message') requests++; });
      await loc('#discussion-density').selectOption('milestones');
      assert.ok(await loc('.role-agent > .md-body').first().isHidden());
      await loc('#discussion-track').selectOption('beta');
      await loc('#track-next').click();
      assert.ok(await loc('.role-agent.tracked > .md-body').isVisible());
      await loc('#discussion-density').selectOption('brief');
      await loc('#discussion-density').selectOption('full');
      await loc('.role-agent .pass-handle').first().click();
      await loc('#pass-picker').getByText('引用到输入框').click();
      await loc('#composer-quote').waitFor();
      assert.equal(requests, 0);
      assert.equal(await input.inputValue(), '');
      const response = page.waitForResponse(url + '/api/message');
      await send('@alpha 补充验证步骤', 3);
      assert.equal((await response).status(), 202);
      assert.equal(requests, 1);
      assert.equal(await loc('.role-agent').count(), 3);
      console.log('PASS 成员轨迹、时间线密度和引用追问');
      await loc('.role-agent [data-hover=fork]').last().click();
      await loc('.session-item.active').filter({ hasText: '分支 #' }).waitFor();
      assert.notEqual(await state(), original);
      assert.equal(await loc('#discussion-track').inputValue(), '');
      assert.equal(await loc('[data-hover=return]').count(), 0);
      await send('@beta 验证结论', 4);
      await loc('[data-hover=return]').click();
      assert.equal(await loc('#mail-to').inputValue(), original);
      assert.ok(await loc('#mail-to').isDisabled());
      assert.ok(await loc('#mail-mode').isDisabled());
      await loc('#mail-text').fill('验证结果 · 仅回传此结论 @all');
      await loc('#mail-send').click();
      await loc('#mail-list').getByText(/分支结论/).first().waitFor();
      await loc('#mail-close').click();
      await loc('[data-pass-room="' + original + '"]').click();
      await loc('.mail-receipts summary').filter({ hasText: '分支结论' }).click();
      await loc('.mail-receipts button').click();
      assert.match(await loc('#composer-quote-body').innerText(), /仅回传此结论/);
      await loc('#btn-clear-quote').click();
      assert.equal(await loc('.role-agent').count(), 3);
      assert.equal(await loc('#discussion-track').inputValue(), 'beta');
      assert.equal(requests, 2);
      console.log('PASS 分支结论回传、按会话恢复轨迹、无自动唤醒');
      await loc('#btn-settings').click();
      await loc('#btn-workflows').click();
      await loc('#wf-extract').click();
      await loc('#wf-outline').waitFor();
      assert.equal(await loc('#wf-sources input:checked').count(), 3);
      await loc('#wf-restore').click();
      // The follow-up depends on one reply. The other branch joins at a local collector.
      assert.equal(await loc('#wf-nodes .wf-card').count(), 4);
      assert.equal(await loc('#wf-sources label').filter({ hasText: '←' }).count(), 1);
      assert.equal(await loc('#wf-member').inputValue(), '');
      assert.ok(await loc('#wf-save').isDisabled());
      assert.ok(await loc('#wf-run').isDisabled());
      assert.equal(await loc('#wf-topic').inputValue(), '');
      await loc('#wf-draft').click();
      await loc('#wf-extract').click();
      await loc('#wf-outline summary').click();
      await loc('#wf-abstract').click();
      assert.equal(requests, 2);
      assert.match(await input.inputValue(), /各提炼成一条/);
      await send('@alpha ' + await input.inputValue(), 4);
      await loc('#btn-settings').click();
      await loc('#btn-workflows').click();
      await loc('#wf-extract').click();
      await loc('#wf-suggestions').selectOption({ index: 1 });
      assert.match(await loc('#wf-suggestion-preview').innerText(), /复用步骤2/);
      await loc('#wf-apply-suggestion').click();
      assert.equal(await loc('#wf-task').inputValue(), '复用步骤2');
      assert.equal(await loc('#wf-member').inputValue(), '');
      assert.equal(requests, 3);
      await loc('#wf-close').click();
      console.log('PASS 工作流结构还原、未绑定草稿、可选 AI 提炼仅导入文本');

      await loc('#btn-toggle-right').click();
      await loc('#panel-rules').waitFor();
      await loc('#workspace').evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
      assert.ok(await loc('#panel-rules').evaluate(node => node.scrollHeight <= node.clientHeight));
      for (const [button, limit] of [['hops-less', 0], ['hops-more', 20]]) {
        const saved = page.waitForResponse(r => r.url() === url + '/api/config' &&
          r.request().method() === 'PATCH' && r.request().postDataJSON().maxAutoHops === limit);
        await loc('#' + button).evaluate(node => {
          for (let i = 0; i < 23; i++) node.click();
        });
        assert.ok((await saved).ok());
        assert.equal((await (await page.request.get(url + '/api/state')).json()).config.maxAutoHops, limit);
        assert.ok(await loc('#' + button).isDisabled());
        assert.equal(await loc('#cfg-hops-val').textContent(), limit ? '20 次' : '关闭');
      }
      assert.equal(requests, 3);
      console.log('PASS 讨论面板高度、连续调整接力上限与 0 / 20 边界');

      const contextLabel = loc('#brief-trigger-label');
      const trigger = loc('#btn-brief-trigger');
      assert.equal(await trigger.getAttribute('title'), null);
      await trigger.click();
      const historyOptions = loc('#tray-history-options');
      const historySize = size => loc('#tray-history-budget').getByText(new RegExp('/ ' + size + ' 字符')).waitFor();
      await historyOptions.getByText('96K').click();
      await historySize('96,000');
      await historyOptions.getByText('自定义').click();
      await historyOptions.locator('input').fill('80000');
      await historyOptions.getByText('保存').click();
      await historySize('80,000');
      await page.reload();
      await trigger.click();
      await historySize('80,000');
      await historyOptions.getByText('自动').click();
      await historySize('24,000');
      assert.match(await loc('#tray-window-meta').textContent(), /达到 80% 后空闲时自动压缩/);
      await page.keyboard.press('Escape');
      console.log('PASS 上下文入口无悬停说明、历史窗口预设、自定义、刷新恢复及还原默认值');
      const measure = (usedTokens, droppedMessages) => page.evaluate(async ({ usedTokens, droppedMessages }) => {
        const { state } = await import('/modules/state.js');
        const { renderContextTray } = await import('/modules/composer.js');
        const { renderContextRibbon } = await import('/modules/timeline.js');
        state.nativeSessions.alpha = { bound: true, cumulativeTokens: 23858941 };
        // Context pressure comes from the health snapshot, independently of billed usage.
        state.contextHealth = {
          history: { ...state.contextHealth?.history, projectedDropped: droppedMessages, needsCompaction: droppedMessages >= 8 },
          agents: [{ agentId: 'alpha', slot: 'primary', bound: true, confidence: 'measured', cumulativeTokens: 23858941,
            usedTokens: usedTokens * 1000, windowTokens: 100000, usageRatio: usedTokens / 100, sampledAt: Date.now(),
            codexWindow: { maxTokens: 872000, compactAtTokens: 80000 } },
            { agentId: 'beta', slot: 'primary', bound: true, confidence: 'unknown',
              lastWindowSample: { usedTokens: 95000, windowTokens: 100000, sampledAt: Date.now() - 3600000 } }],
          needsAttention: usedTokens >= 78 || droppedMessages >= 8,
          attentionReason: usedTokens >= 78 ? 'window' : droppedMessages >= 8 ? 'history' : null,
        };
        renderContextTray();
        renderContextRibbon();
      }, { usedTokens, droppedMessages });
      await measure(33, 0);
      assert.equal(await contextLabel.textContent(), '33%');
      assert.ok(await loc('#brief-trigger-dot').isHidden());
      const ribbon = loc('#context-ribbon');
      await measure(79, 0);
      assert.equal(await contextLabel.textContent(), '79%');
      assert.ok(await ribbon.isHidden(), await ribbon.textContent());
      await measure(79, 8);
      assert.match(await ribbon.textContent(), /已省略 8 条消息/);
      await measure(78, 0);
      assert.ok(await ribbon.isHidden(), await ribbon.textContent());
      assert.equal(await contextLabel.textContent(), '78%');
      assert.equal(await trigger.getAttribute('title'), null);
      await loc('#btn-brief-trigger').click();
      assert.match(await loc('.tray-thread-card .tray-meta').first().textContent(), /达到 80% 时自动压缩/);
      assert.equal(await loc('.tray-thread-bar').first().evaluate(el => el.style.getPropertyValue('--threshold')), '80%');
      assert.ok(await loc('#tray-threads-sec').getByText('872K').isVisible());
      assert.equal(await loc('#tray-threads-sec').getByText('1M').count(), 0);
      assert.match(await loc('.tray-thread-usage').first().innerText(), /78,000 \/ 100,000 tokens/);
      assert.match(await loc('.tray-thread-usage').first().innerText(), /剩余 22,000/);
      assert.match(await loc('#tray-history-budget').innerText(), /字符/);
      assert.equal(await loc('.tray-thread-status').last().textContent(), '上次 95%');
      const originalSize = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 720 });
      assert.ok(await contextLabel.isVisible());
      assert.ok(await loc('#tray-context').evaluate(node => node.scrollWidth === node.clientWidth));
      await page.setViewportSize(originalSize);
      await page.evaluate(async () => {
        const { state } = await import('/modules/state.js');
        const { renderContextTray } = await import('/modules/composer.js');
        state.contextHealth.agents[0].sampleExpiresAt = Date.now() + 100;
        renderContextTray();
      });
      await loc('#brief-trigger-dot').waitFor({ state: 'hidden' });
      assert.equal(await contextLabel.textContent(), '上次 95%');
      assert.equal(await loc('.tray-thread-status').first().textContent(), '上次 78%');
      await measure(33, 8);
      assert.match(await loc('#tray-window-meta').textContent(), /省略 8 条/);
      assert.ok(await loc('#brief-trigger-dot').isVisible());
      await loc('#tray-compact').click();
      await loc('.msg-card-compaction').waitFor();
      await loc('#brief-trigger-dot').waitFor({ state: 'hidden' });
      assert.ok(await contextLabel.isHidden());
      assert.ok(await loc('#btn-brief-trigger .context-ring').isVisible());
      assert.match(await loc('#btn-brief-trigger').getAttribute('aria-label'), /房间上下文/);
      assert.ok(await loc('#brief-trigger-dot').isHidden());
      await loc('#btn-brief-trigger').click();
      assert.ok((await loc('.tray-thread-status').allTextContents()).every(label => label === '未建线程'));
      assert.match(await loc('#tray-window-meta').textContent(), /里程碑截至 #\d+/);
      console.log('PASS 累计用量与窗口占用分离、省略告警、压缩后即时清理旧线程');
    });
});

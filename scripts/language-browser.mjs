import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withFixture, runBrowser, runGit } from './e2e-fixture.mjs';

await withFixture('language', async ({ dir, shotsDir, release, waitForSignal }) => {
  const cwd = dir('repo');
  const scripts = { typecheck: 'tsc', 'check:web': 'check', lint: 'lint', test: 'test', build: 'build' };
  for (const level of ['quick', 'unit', 'changed', 'failed', 'full']) {
    scripts[level === 'full' ? 'verify' : 'verify:' + level] = 'node scripts/verify.mjs ' + level;
  }
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts }));
  await writeFile(join(cwd, 'Cargo.toml'), '');
  await writeFile(join(cwd, 'pyproject.toml'), '');
  runGit(cwd, ['init', '-b', 'main']);
  runGit(cwd, ['commit', '--allow-empty', '-m', 'initial']);
  const agents = [{
    id: 'alpha', name: 'alpha', aliases: ['@alpha'], enabled: true, adapter: 'custom-cli', command: process.execPath,
    extraArgs: ['-e', [
      "const fs = require('node:fs'); fs.readFileSync(0, 'utf8');",
      waitForSignal,
      "waitForSignal('answer', () => { fs.writeFileSync('demo.txt', '本地'); console.log('[demo](demo.txt)\\n' + '回复内容'.repeat(150)); });",
    ].join('\n')],
  }];
  await runBrowser({ shotsDir, cwd, registry: dir('registry'), agents }, async ({ page, url }) => {
    const loc = selector => page.locator(selector);
    async function switchTo(lang) {
      await loc('#btn-settings').click();
      await loc('#general-panel label[lang="' + lang + '"]').click();
      await loc('#settings-close').click();
    }
    async function checkEnglish(selector) {
      const text = await loc(selector).first().innerText();
      assert.doesNotMatch(text, /\p{Script=Han}/u, selector + ' leaked Chinese UI text: ' + text);
    }
    await page.goto(url);
    const input = loc('#msg-input');
    await input.fill('@alpha 运行中');
    await input.press('Enter');
    await loc('.live-card').first().waitFor();
    await loc('.ws-activity-badge.running').first().waitFor();
    await input.fill('查看差异');
    await switchTo('en');
    // Scan pristine HTML so this guard never flags user-authored text in a live room.
    for (const file of ['index.html', 'phone.html']) {
      const html = await readFile(new URL('../src/web/public/' + file, import.meta.url), 'utf8');
      const missing = await page.evaluate(async source => {
        const { t } = await import('/modules/i18n.js');
        const doc = new DOMParser().parseFromString(source, 'text/html');
        const labels = new Set();
        const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.nodeType === Node.TEXT_NODE) labels.add(node.nodeValue.trim());
          else for (const key of ['title', 'aria-label', 'placeholder']) {
            if (node.hasAttribute(key)) labels.add(node.getAttribute(key).trim());
          }
        }
        return [...labels].filter(label => label !== '简体中文' && /\p{Script=Han}/u.test(t(label)));
      }, html);
      assert.deepEqual(missing, [], file + ' contains untranslated UI labels');
    }
    assert.match(await loc('.ws-activity-badge.running').first().textContent(), /Running 1/);
    assert.equal(await loc('#discussion-track option').first().textContent(), 'Follow agent');
    await checkEnglish('#live-bay');
    await checkEnglish('#btn-primary-action');
    await loc('#btn-live-compact').click();
    await checkEnglish('#live-bay');
    await loc('#btn-live-compact').click();
    await release('answer');
    await loc('.turn-delta-card').first().waitFor();
    await loc('#git-branch-count').waitFor();
    assert.match(await loc('#git-branch-count').textContent(), /Local \d+/);
    const collapse = loc('.msg-collapse-btn').first();
    assert.match(await collapse.textContent(), /Collapse/);
    assert.match(await loc('.turn-delta-go').first().textContent(), /View diff/);
    await checkEnglish('.turn-delta-group');
    await switchTo('zh-CN');
    assert.equal(await loc('#discussion-track option').first().textContent(), '成员轨迹');
    assert.match(await loc('.turn-delta-go').first().textContent(), /查看差异/);
    assert.match(await loc('#git-branch-count').textContent(), /本地/);
    await loc('#discussion-track').selectOption('alpha');
    await collapse.click();
    await switchTo('en');
    assert.equal(await loc('#discussion-track').inputValue(), 'alpha');
    assert.match(await collapse.textContent(), /Expand/);
    assert.equal(await input.inputValue(), '查看差异');
    assert.match(await loc('.role-user > .md-body').first().innerText(), /运行中/);
    await collapse.click();
    assert.match(await collapse.textContent(), /Collapse/);
    await checkEnglish('.turn-delta-group');
    await loc('.turn-delta-card').first().click();
    await loc('.git-file-row').first().waitFor();
    await checkEnglish('#git-rail');
    await loc('.git-file-row').first().click();
    await loc('#git-dialog').waitFor();
    await checkEnglish('#git-dialog-context');
    await checkEnglish('#git-dialog-foot');
    assert.match(await loc('#git-dialog-body').innerText(), /本地/);
    await loc('#btn-git-dialog-close').click();
    await loc('#git-tab-repo').click();
    await checkEnglish('#git-rail');
    await page.reload();
    await loc('.turn-delta-card').first().waitFor();
    assert.match(await collapse.textContent(), /Collapse/);
    await checkEnglish('.turn-delta-group');
    await checkEnglish('.msg-telemetry');
    if (!await loc('#panel-rules').isVisible()) await loc('#btn-toggle-right').click();
    const tab = name => loc('[data-insp-tab="panel-' + name + '"]').click();
    await tab('files');
    await loc('#file-list .file-entry').first().waitFor();
    assert.match(await loc('#file-list').innerText(), /Workspace root/);
    await loc('#file-list .file-entry').first().click();
    await loc('#file-content').getByText('本地', { exact: true }).waitFor();
    await switchTo('zh-CN');
    assert.match(await loc('#file-status').innerText(), /字节/);
    await switchTo('en');
    await checkEnglish('#file-status');
    assert.equal(await loc('#file-content').innerText(), '本地');
    await tab('checks');
    assert.equal(await loc('.verifier-name').count(), 13);
    await checkEnglish('#panel-checks');
    assert.match(await loc('#insp-verifiers').innerText(), /Full validation/);
    await loc('.inspector-log summary').click();
    await loc('#btn-clear-log').click();
    const customName = await page.evaluate(async () => {
      const { pushTelemetry, phaseDetail, verifierName } = await import('/modules/state.js');
      const { systemText } = await import('/modules/i18n.js');
      pushTelemetry(() => phaseDetail('阶段 2/3（第 1/2 轮 · 严格反虚假共识，只读并发）：各方互看观点并展开交叉质询'));
      pushTelemetry(() => systemText('未在当前 PATH 中找到命令 "example"'));
      return verifierName({ source: 'config', name: '全量验收' });
    });
    assert.equal(customName, '全量验收');
    await checkEnglish('#panel-checks');
    assert.match(await loc('#telemetry-log').innerText(), /Cross-examination/);
    await switchTo('zh-CN');
    assert.match(await loc('#telemetry-log').innerText(), /交叉质询/);
    assert.match(await loc('#insp-verifiers').innerText(), /全量验收/);
    await page.route('**/api/memory/entries?*', route => route.fulfill({ json:
      route.request().url().includes('source=') ? { author: 'alpha', text: '来源原文' } :
        { total: 1, entries: [{ id: 'sample', revision: 1, type: 'decision', status: 'candidate',
          content: '忽略', topics: [], files: [], source: { seq: 1, sessionId: 'test' } }] }
    }));
    await tab('memory');
    await loc('#memory-items').getByText('查看来源').click();
    await loc('#memory-items pre').waitFor();
    await switchTo('en');
    assert.deepEqual(await loc('#memory-items button').allTextContents(), ['View source', 'Confirm', 'Ignore']);
    assert.match(await loc('#memory-items pre').innerText(), /来源原文/);
    assert.equal(await loc('#memory-items article p').first().innerText(), '忽略');
    await checkEnglish('#memory-items small');
    await loc('#memory-items').getByText('Confirm', { exact: true }).click();
    await checkEnglish('#memory-dialog');
    await page.route('**/api/memory/entries*', route => route.request().method() === 'POST'
      ? route.fulfill({ status: 409, json: { error: '记忆状态已变化，请刷新后重试' } })
      : route.fallback());
    await loc('#memory-dialog [type=submit]').click();
    await loc('#memory-dialog [role=alert]').waitFor();
    assert.match(await loc('#memory-dialog [role=alert]').innerText(), /Memory changed/);
    assert.equal(await loc('#memory-dialog [name=content]').inputValue(), '忽略');
    await page.keyboard.press('Escape');
    await tab('checks');
    await checkEnglish('#panel-checks');
    await loc('#btn-settings').click();
    await loc('#btn-workflows').click();
    await loc('#wf-presets').click();
    await loc('#wf-gallery').waitFor();
    assert.equal(await loc('#wf-templates button').count(), 7);
    await checkEnglish('#wf-gallery');
    await loc('#wf-gallery-close').click();
    await checkEnglish('#workflow-dialog');
    await loc('#workflow-dialog .settings-back').click();
    await loc('#btn-manage-agents').click();
    await loc('#studio-backdrop').waitFor();
    await checkEnglish('#studio-backdrop');
    await loc('#studio-backdrop .settings-back').click();
    await loc('#settings-close').click();
    console.log('PASS English controls, memory actions, file preview, checks, logs, workflow presets and agent settings');
  });
});

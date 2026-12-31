import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { comparisonFixture } from './cordis-fixture.ts';

process.env.STORMIC_CORDIS_COMPARISON = '1';
const app = await comparisonFixture();
const shots = join(process.cwd(), '.dev-notes', 'cordis-p2');
if (process.argv.includes('--serve')) {
  console.log('Stormic P2', app.url);
  const stop = async () => { await app.close(); process.exit(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else {
  let browser;
  try {
    await mkdir(shots, { recursive: true });
    browser = await chromium.launch(process.env.E2E_BROWSER_PATH
      ? { executablePath: process.env.E2E_BROWSER_PATH }
      : process.platform === 'win32' ? { channel: 'msedge' } : {});
    const page = await browser.newPage({ viewport: { width: 1340, height: 1160 }, hasTouch: true });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => new URL(route.request().url()).origin === app.url ? route.continue() : route.abort());
    const screenshot = name => page.screenshot({ path: join(shots, name + '.png') });
    const select = page.locator('.reply-view-mode');
    const source = page.locator('.reply-view-source');
    const topic = page.locator('.reply-comparison > strong').first();
    const compare = page.getByRole('button', { name: '只看分歧', exact: true });
    try {
      await page.goto(app.url);
      await page.locator('.session-item[data-pass-room=a]').click();
      await page.locator('.session-item.active[data-pass-room=a]').waitFor();
      await compare.click();
      assert.equal(await select.inputValue(), 'off');
      assert.equal(await topic.textContent(), '共同点');
      await screenshot('01-original');
      const draft = page.locator('#msg-input');
      await draft.fill('保留我的草稿');
      await page.locator('.reply-position').first().tap();
      await select.focus();
      await select.press('End');
      await page.locator('.reply-view-badge').waitFor();
      assert.equal(await select.inputValue(), 'ab');
      assert.equal(await topic.textContent(), '何时重试');
      assert.equal(await page.locator('.reply-view-badge').textContent(), '2');
      assert.match(await source.textContent(), /B@1.*A@1/);
      assert.equal(await page.locator('.reply-position[aria-pressed=true]').count(), 1);
      await screenshot('02-plugins');
      await draft.focus();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: '拼写中', selectionStart: 3, selectionEnd: 3 });
      await select.evaluate(el => { el.value = 'b'; el.dispatchEvent(new Event('change')); });
      await page.waitForFunction(() => document.querySelector('.reply-view-source')?.textContent.includes('B@1'));
      assert.equal(await draft.evaluate(el => el === document.activeElement), true);
      assert.match(await draft.inputValue(), /拼写中/);
      await cdp.send('Input.insertText', { text: '拼写中' });
      const route = await page.locator('#draft-target').textContent();
      await page.locator('.reply-apply').tap();
      assert.match(await draft.inputValue(), /保留我的草稿/);
      assert.match(await draft.inputValue(), /恢复连接后自动重试/);
      assert.match(await draft.inputValue(), /＠alpha/);
      assert.doesNotMatch(await draft.inputValue(), /@alpha/);
      assert.equal(await page.locator('#draft-target').textContent(), route);
      await page.route('**/api/compare-replies/view', route => route.fulfill({ json: { ok: true, presentationFailed: true } }), { times: 1 });
      await select.selectOption('a');
      await page.getByText('插件不可用，已显示原版').waitFor();
      assert.equal(await topic.textContent(), '共同点');
      await screenshot('03-recovery');
      await select.selectOption('ab');
      await page.locator('.reply-view-badge').waitFor();
      const pluginMode = page.locator('#plugins-mode');
      await page.locator('#btn-plugins').click();
      assert.equal(await pluginMode.inputValue(), 'ab');
      await pluginMode.selectOption('shadow');
      assert.deepEqual(await page.locator('.plugin-status').allTextContents(), ['仅观察', '仅观察']);
      await pluginMode.selectOption('b');
      assert.deepEqual(await page.locator('.plugin-status').allTextContents(), ['已关闭', '已启用']);
      await page.keyboard.press('Escape');
      assert.equal(await select.inputValue(), 'ab'); // Existing results keep their own choice.
      assert.equal(app.calls.length, 1);
      await page.locator('.session-item[data-pass-room=b]').click();
      await page.locator('.session-item.active[data-pass-room=b]').waitFor();
      await compare.click();
      assert.equal(await select.inputValue(), 'off');
      assert.equal(await topic.textContent(), '共同点');
      await screenshot('04-other-room');
      await page.locator('.session-item[data-pass-room=a]').click();
      await page.locator('.session-item.active[data-pass-room=a]').waitFor();
      await compare.click();
      await page.locator('.reply-view-badge').waitFor();
      assert.equal(await select.inputValue(), 'b');
      assert.equal(await topic.textContent(), '共同点');
      await page.setViewportSize({ width: 390, height: 844 });
      await select.selectOption('off');
      assert.equal(await topic.textContent(), '共同点');
      assert.equal(await page.locator('.reply-view-badge').count(), 0);
      await select.scrollIntoViewIfNeeded();
      await screenshot('05-disabled');
      // Leaving a room can evict its cache. Compare A → B → A with plugins disabled.
      const withPlugins = app.calls.length;
      await page.goto('about:blank');
      await page.setViewportSize({ width: 1340, height: 1160 });
      delete process.env.STORMIC_CORDIS_COMPARISON;
      await app.restart();
      await page.goto(app.url);
      for (const id of ['a', 'b', 'a']) {
        await page.locator('.session-item[data-pass-room=' + id + ']').click();
        await page.locator('.session-item.active[data-pass-room=' + id + ']').waitFor();
        await compare.click();
        await topic.waitFor();
        assert.equal(await select.count(), 0);
      }
      const withoutPlugins = app.calls.length - withPlugins;
      assert.equal(withPlugins, withoutPlugins);
      for (const id of ['a','b']) assert.equal(app.store.loadSession(id).messages.length, 3);
      assert.deepEqual(errors, []);
      console.log('PASS', shots, { withPlugins, withoutPlugins });
    } catch (error) {
      await screenshot('failure');
      console.error(errors);
      throw error;
    }
  } finally {
    await browser?.close();
    await app.close();
  }
}

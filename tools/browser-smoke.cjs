// Run with Node.js >=20 and Playwright on NODE_PATH: node tools/browser-smoke.cjs
// Defaults to installed Chrome. Use SHIYI_BROWSER=chromium for Playwright's bundled browser.
'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { createServer } = require('../server/server.js');

const action = (page, name) => page.locator('[data-act="' + name + '"]:visible').first();
const click = (page, name) => action(page, name).click();
const read = page => page.evaluate(() => JSON.parse(localStorage.getItem('shiyi-db-v2')));
async function download(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), click(page, name)]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  await file.delete();
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function exercise(context, origin) {
  const page = await context.newPage();
  const go = async route => {
    await page.goto(origin + '/#/' + route);
    await page.waitForFunction(r => S.route === r, route.split('/')[0]);
    await page.locator('main').waitFor();
  };
  await go('home');
  await page.waitForFunction(() => capabilities.ready);
  const empty = await read(page);
  assert.deepEqual([empty.cards.length, empty.captures.length, empty.reviewLog.length], [0, 0, 0]);
  assert.ok(await page.locator('[data-act=readMode][data-mode=ai]').isDisabled());
  await click(page, 'sampleNote');
  assert.match(await page.locator('#heroGoal').inputValue(), /一致性哈希.*哪些键需要迁移/);
  await click(page, 'heroSubmit');
  await page.waitForURL('**#/report/**');
  const locate = () => page.locator('.evidence-panel [data-act=capSnap]').first().click();
  await locate();
  assert.match(await page.locator('.split-reader .snap-b.hit mark').innerText(), /21 到 50.*先遇到的节点/);
  await page.locator('.example-jumps button').first().click();
  assert.match(await page.locator('.split-reader .snap-b.hit mark').innerText(), /更容易扩展/);
  await page.locator('.example-jumps button').last().click();
  assert.match(await page.locator('.split-reader .snap-b.hit mark').innerText(), /21 到 50/);
  await click(page, 'exampleQuiz');
  await page.locator('#overlay .transfer button').nth(1).click();
  assert.match(await page.locator('#overlay [role=status]').innerText(), /答对/);
  await page.keyboard.press('Escape');
  const sample = await read(page);
  assert.equal(sample.reviewLog.length, 0);
  assert.equal(sample.cards.length, 1);
  assert.equal(sample.cards[0].demo, true);
  assert.deepEqual(sample.captures[0].evidence.map(r=>r.blockId), ['b4','b3','b5']);
  assert.equal(sample.captures[0].cardId, sample.cards[0].id);
  console.log('✓ 首次空库、无密钥摘读、原文精确定位');

  await go('review');
  await click(page, 'flip');
  await page.locator('.transfer button').first().click();
  assert.match(await page.locator('.transfer [role=status]').innerText(), /仍由 A/);
  await page.locator('.transfer button').nth(1).click();
  assert.match(await page.locator('.transfer [role=status]').innerText(), /答对.*21 到 60/);
  assert.equal((await read(page)).reviewLog.length, 0);
  // Two same-turn events reach the delegated handler, even when the first disables the button.
  await page.locator('[data-f=good]').evaluate(button => {
    for (let i = 0; i < 2; i++) button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.locator('.done-card').waitFor();
  await page.reload();
  await action(page, 'reviewPractice').waitFor();
  const graded = await read(page);
  assert.deepEqual([graded.cards[0].reviews, graded.reviewLog.length, graded.cards[0].due], [1, 1, false]);
  await go('insights');
  const demoStats = await download(page, 'statsExport');
  assert.deepEqual([demoStats.schema, demoStats.cards, demoStats.answers], ['shiyi-study-1', 0, 0]);
  console.log('✓ 双击只计一次、刷新后到期状态、示例隔离');

  await go('home');
  const title = '回归检查 · 什么是对照条件？';
  await click(page, 'newCardOpen');
  await page.locator('#ncTitle').fill(title);
  await page.locator('#ncPoints').fill('用于比较干预效果的参照条件。');
  await click(page, 'newCardSave');
  await page.locator('#overlay.open').waitFor({ state: 'hidden' });
  await click(page, 'leaveDemo');
  assert.deepEqual((await read(page)).cards.map(c => c.title), [title]);
  await go('palace');
  await page.locator('.place-list [data-room=atelier]').click();
  await page.locator('.place-line select').selectOption('living');
  await page.reload();
  await page.locator('.place-list [data-room=living]').click();
  assert.match(await page.locator('.place-line').innerText(), /对照条件/);
  await page.locator('[data-act=tour][data-room=living]').click();
  await page.locator('.tour-strip').waitFor();
  await page.keyboard.press('Space');
  await page.locator('[data-f=forgot]').waitFor();
  await page.keyboard.press('1');
  await page.locator('.review-head').filter({hasText:'作答 1 次'}).waitFor();
  await go('library');
  await go('review');
  await page.reload();
  assert.match(await page.locator('.tour-strip').innerText(), /咖啡馆/);
  assert.match(await page.locator('.review-head').innerText(), /作答 1 次.*已续接/);
  await click(page, 'flip');
  await page.locator('[data-f=good]').click();
  await page.locator('.done-card').waitFor();
  assert.deepEqual((await read(page)).reviewLog.map(e => e.feedback), ['forgot','good']);
  console.log('✓ 个人卡保留、地点持久化、遗忘重排、跨页刷新续答');

  await go('insights');
  await page.locator('[data-act=studyPeriod][data-days="30"]').click();
  const stats = await download(page, 'statsExport');
  assert.deepEqual([stats.days, stats.cards, stats.answers, stats.scheduledFirstAnswers, stats.scheduledFirstGood],
    [30, 1, 2, 1, 0]);
  assert.ok(!JSON.stringify(stats).includes(title));
  await click(page, 'pilot');
  assert.equal(await page.locator('[data-act=sendPilot]').count(), 0);
  for (const [field, value] of Object.entries({task:'review', completed:'true', rating:'4'})) {
    await page.locator('#pilotForm [name=' + field + ']').selectOption(value);
  }
  assert.deepEqual(await download(page, 'savePilot'), {task:'review', completed:true, rating:4});
  await page.keyboard.press('Escape');
  console.log('✓ 30 天汇总、首次自评口径、仅下载三项反馈');

  await go('library');
  await click(page, 'dataModalOpen');
  const backup = await download(page, 'dataExport');
  assert.equal(backup.data.cards[0].title, title);
  await page.keyboard.press('Escape');
  const peer = await context.newPage();
  await peer.goto(origin + '/#/library');
  await peer.locator('.kcard').waitFor();
  await page.locator('.kcard').click();
  await click(page, 'cardDelete');
  assert.equal((await read(page)).cards.length, 1);
  await click(page, 'cardDelete');
  await page.locator('#libGrid .empty').waitFor();
  await peer.locator('#libGrid .empty').waitFor();
  await peer.close();
  await click(page, 'dataModalOpen');
  const accepted = page.waitForEvent('dialog').then(async d => {
    if (d.type() === 'confirm' && d.message().includes('导入')) await d.accept();
    else { await d.dismiss(); throw Error('Unexpected dialog: ' + d.message()); }
  });
  await page.locator('#backupFileInput').setInputFiles({
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))
  });
  await accepted;
  await page.locator('.kcard').waitFor();
  await page.reload();
  assert.equal(await page.locator('.kcard h3').innerText(), title);
  const recovered = await read(page);
  assert.deepEqual(recovered.reviewLog, backup.data.reviewLog);
  assert.equal(recovered.cards[0].palaceRoom, 'living');
  console.log('✓ 确认删除、多标签同步、JSON 导出与恢复');

  await go('home');
  await click(page, 'sampleNote');
  await click(page, 'heroSubmit');
  await page.waitForURL('**#/report/**');
  const newReport = page.url().split('#/')[1];
  await page.setViewportSize({width:390, height:844});
  await page.reload(); // Measure a mobile load, not a desktop-to-phone CSS transition.
  async function checkWidth(route) {
    const width = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return document.documentElement.scrollWidth;
    });
    assert.ok(width <= 390, route + ' overflows at 390px: ' + width);
  }
  await checkWidth(newReport);
  await locate();
  assert.match(await page.locator('#overlay .snap-b.hit mark').innerText(), /21 到 50.*先遇到的节点/);
  await checkWidth('原文弹窗');
  await page.keyboard.press('Escape');
  for (const route of ['home', 'library', 'palace', 'insights', 'toolbox', 'review']) {
    await go(route);
    await checkWidth(route);
  }
  await click(page, 'flip');
  await checkWidth('翻面');
  console.log('✓ 390px 窄屏原文核对、主要页面与复习翻面无横向溢出');

  const tail = '材料结尾的判据是保持参照条件一致。';
  const source = '这是课堂记录中的一个独立段落。\n'.repeat(2000) + tail;
  for (let i = 0; i < 2; i++) {
    await go('home');
    await page.locator('#heroFileInput').setInputFiles({
      name:'record.md', mimeType:'text/markdown', buffer: Buffer.from(source)
    });
    await action(page, 'heroFileClear').waitFor();
    await page.locator('#heroGoal').fill('材料结尾的判据是什么？');
    await click(page, 'heroSubmit');
    await page.waitForURL('**#/report/**');
    await page.locator('.evidence-panel').waitFor();
  }
  const result = await read(page);
  const docs = result.captures.filter(c => c.raw === source);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].blocks.at(-1).text, tail);
  assert.equal(result.cards.filter(c => c.captureId === docs[0].id).length, 1);
  assert.ok(docs[0].evidence.some(ref => ref.quote === tail));
  console.log('✓ 长文导入保留末段，重复提交只生成一张卡');

  await go('library');
  await click(page, 'newCardOpen');
  await page.locator('#ncTitle').fill('断写后重试');
  await page.locator('#ncPoints').fill('保留草稿');
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key !== 'shiyi-db-v2') return set.call(this, key, value);
      Storage.prototype.setItem = set;
      throw new DOMException('Offline smoke', 'QuotaExceededError');
    };
  });
  await click(page, 'newCardSave');
  await page.locator('#toast').filter({hasText:'保存失败'}).waitFor();
  assert.equal(await page.locator('#ncTitle').inputValue(), '断写后重试');
  assert.equal((await read(page)).cards.length, result.cards.length);
  await click(page, 'newCardSave');
  await page.locator('#libGrid .kcard h3').filter({hasText:'断写后重试'}).waitFor();
  await page.reload();
  assert.equal((await read(page)).cards.filter(c => c.title === '断写后重试').length, 1);
  console.log('✓ 写入失败不报成功，草稿保留且可重试');
}

async function portableTest(browser,errors) {
  const url = require('node:url').pathToFileURL(require('node:path').resolve(__dirname,'../build/shiyi-offline.html')).href;
  const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Network request in portable mode')});
  await page.context().setOffline(true);
  await page.goto(url+'#/home');
  await page.locator('#heroGoal').fill('保留我原来的问题');
  page.once('dialog', d=>d.dismiss());
  await click(page,'sampleNote');
  assert.equal(await page.locator('#heroGoal').inputValue(),'保留我原来的问题');
  await page.locator('#heroGoal').fill('');
  await click(page,'sampleNote');
  await click(page,'heroClearText');
  assert.equal(await page.locator('#heroGoal').inputValue(),'');
  await click(page,'sampleNote');
  await click(page,'heroSubmit');
  await page.waitForURL('**#/report/**');
  assert.equal((await read(page)).cards.length,1);
  await page.reload();
  await page.locator('.evidence-panel').waitFor();
  await page.goto(url+'#/lab');
  await click(page,'verifyClaims');
  assert.match(await page.locator('.check-hit').innerText(), /第 4 段/);
  assert.match(await page.locator('.check-warn').innerText(), /30%/);
  assert.match(await page.locator('#checkResult').innerText(), /未逐字命中/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#checkClaims').fill('第一句');
  assert.equal(await page.locator('#checkResult').innerText(),'');
  await page.goto(url+'#/palace');
  await page.locator('.map-figure').waitFor();
  assert.ok(await page.locator('.map-figure').evaluate(el=>getComputedStyle(el).backgroundImage.includes('data:image/webp')));
  await page.locator('[data-place]').first().selectOption({index:2});
  await page.reload();
  assert.equal((await read(page)).cards[0].palaceRoom,'commute');
  await page.locator('[data-act=tour][data-room=all]').click();
  await click(page,'flip');
  await page.locator('.transfer button').last().click();
  assert.match(await page.locator('.transfer [role=status]').innerText(), /70 顺时针/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('[data-f=good]').click();
  await page.locator('.done-card').waitFor();
  await page.goto(url+'#/home');
  await click(page,'sampleNote');
  await page.locator('#heroGoal').fill('为什么不一定要搬三成数据？');
  await click(page,'heroSubmit');
  await page.waitForURL('**#/report/**');
  await page.locator('.report-card').waitFor();
  assert.equal(await page.locator('.example-guide, [data-act=exampleQuiz]').count(),0);
  assert.equal((await read(page)).cards[0].demo,false);
  await click(page,'leaveDemo');
  assert.deepEqual((await read(page)).cards.map(c=>c.title),['为什么不一定要搬三成数据？']);
  await page.close();
  console.log('✓ 单文件断网运行、原文校验、改地点后刷新、漫游与评分');
}

async function main() {
  const errors = [];
  const deny = async () => { errors.push('Unexpected upstream call'); throw Error('Offline smoke test'); };
  // Never inherit a developer's model key, production settings, browser data or feedback folder.
  const server = createServer({ env:{}, request:deny, loadArticle:deny });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const channel = process.env.SHIYI_BROWSER || 'chrome';
    browser = await chromium.launch({
      channel: channel === 'chromium' ? undefined : channel, headless: true,
      args: ['--disable-background-networking']
    });
    const context = await browser.newContext({
      viewport: {width:1440,height:940}, locale:'zh-CN', reducedMotion:'reduce', serviceWorkers:'block'
    });
    context.setDefaultTimeout(8000);
    context.on('page', p => p.on('pageerror', e => errors.push(e.stack || e.message)));
    context.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
    await context.route('**/*', route => {
      const req = route.request();
      if (new URL(req.url()).origin === origin && req.method() === 'GET') return route.continue();
      errors.push('Unexpected request: ' + req.method() + ' ' + req.url());
      return route.abort();
    });
    await exercise(context, origin);
    await context.close();
    if (process.argv.includes('--portable')) await portableTest(browser,errors);
    assert.deepEqual(errors, []);
    console.log('Browser smoke passed · ' + browser.version());
  } finally {
    await browser?.close();
    server.close();
    server.closeAllConnections();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

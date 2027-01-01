'use strict';

/* 浏览器业务链的本地模拟，不依赖真实模型、外网或用户存档。 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const templates = require('../app/prompts.js');
const source = ['mock.js', 'schedule.js', 'prompts.js', 'evidence.js', 'api.js']
  .map(f => readFileSync(join(__dirname, '../app', f), 'utf8')).join('\n');

function storage() {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k)
  };
}
function page(reply, localStorage = storage(), sessionStorage = storage(), reload = false) {
  const calls = [];
  async function fetch(path, options) {
    const body = JSON.parse(options.body);
    calls.push({ path, body });
    if (path === '/api/llm') {
      assert.ok(Object.values(templates).includes(body.messages[0].content));
      assert.ok(body.messages[1].content.length <= 28000);
      assert.ok(Buffer.byteLength(options.body, 'utf8') <= 131072);
    }
    const response = await reply?.(path, body);
    return { ok: true, json: async () => response };
  }
  const env = {
    localStorage, sessionStorage, URL, AbortController, setTimeout, clearTimeout, fetch,
    performance: { getEntriesByType: () => [{ type: reload ? 'reload' : 'navigate' }] },
    window: { addEventListener() {} },
    esc: value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  };
  const exports = vm.runInNewContext(source + '\n;({api, DB, numbersBound, buildBlocks, readingPlan, ' +
    'matchSourceQuote, evidencePanelHTML, recoverReadings, groundGoal, limitSourceText})', env);
  return { ...exports, calls, localStorage, sessionStorage };
}
const article = '回忆练习可以帮助发现遗漏的知识。复习前先合上书，尝试主动复述。';
const result = {
  title: '主动回忆', value: 'worth', reason: '有可操作步骤', contentType: '学习方法',
  excerpt: '复习前先合上书', points: ['先合上书再回忆'],
  evidence: [{ blockId: 'b1', quote: '复习前先合上书，尝试主动复述。' }]
};
const model = data => ({ ok: true, content: JSON.stringify(data) });

test('超长段、emoji、短行与未被服务端分段的正文完整保存在同一份快照中', () => {
  const { buildBlocks, readingPlan, limitSourceText } = page();
  const text = '甲'.repeat(699) + '🌱' + '结尾'.repeat(200) + '\n短\n末尾';
  const blocks = buildBlocks(['段落缺字'], text);
  assert.equal(blocks.map(b => b.text).join(''), text.replace(/\n/g, ''));
  assert.ok(blocks.every(b => b.text.length <= 700 && b.text.isWellFormed()));
  assert.equal(readingPlan(blocks, '').scope.coverage, 'full');
  assert.equal(readingPlan(blocks, '', true).scope.coverage, 'partial');
  assert.equal(readingPlan([], '').scope.coverage, 'none');
  assert.throws(() => limitSourceText('甲'.repeat(120001)), /超过/);
});

test('两种提示词发送同一选段，首尾和目标相关段均能保留，报告如实标明部分覆盖', async () => {
  const p = page((_, body) => body.messages[0].content === templates.AI_SYSTEM_PROMPT
    ? model(result) : model({ verdict: 'read_full', points: [{ gist: '结论', quote: '越界原文', blockId: 'b1' }] }));
  const value = Array.from({ length: 160 }, (_, i) => (i === 71 ? '声学偏差' : '') + '材料'.repeat(210)).join('\n');
  const r = await p.api.abTest({ kind: 'text', value, goal: '声学偏差' });
  assert.equal(r.coverage, 'partial');
  assert.equal(r.scope.totalBlocks, 160);
  assert.equal(r.v1.ok, true);
  assert.equal(r.v4.ok, true);
  assert.equal(r.v4.verdict, 'insufficient');
  assert.equal(r.v4.points.length, 0);
  assert.equal(r.blocks[0].id, 'b1');
  assert.equal(r.blocks.at(-1).id, 'b160');
  assert.ok(r.blocks.some(b => b.id === 'b72'));
  const [a, b] = p.calls.map(c => JSON.parse(c.body.messages[1].content));
  assert.deepEqual(a.blocks, b.blocks);
  assert.equal(a.coverage, 'partial');
  assert.equal(p.DB.captures.length, 0);
  assert.equal(p.DB.cards.length, 0);
});

test('数值的词边界、中文单位、区间、近似量、百分数及最早时间一并检查', () => {
  const { numbersBound, matchSourceQuote } = page();
  for (const [claim, text] of [
    ['1天', '11天'], ['两周', '只有两个雨天'], ['2027年', '最快在2027年'],
    ['0.68', '0.68到0.70'], ['增长12%', '增长约12%'], ['80毫秒', '80秒'],
    ['增长5', '增长5%'], ['3.1', '3.14'], ['3天', '3至5天'], ['5天', '3至5天'],
    ['五天', '三至五天'], ['百分之十', '百分之十五'], ['10℃', '10°F'], ['3%', '±3%']
  ]) assert.equal(numbersBound(claim, text), false, claim);
  assert.equal(numbersBound('最快在2027年', '据预测，最快在 2027 年完成。'), true);
  assert.equal(numbersBound('3至5天', '一般需要3至5天。'), true);
  assert.equal(matchSourceQuote('括号（.*）\n A B C', '（.*）ABC'), '（.*）\n A B C');
  assert.equal(matchSourceQuote('只出现正确引文', '改写引文'), null);
});

test('原文摘读只保留原句，优先匹配问题，重复提交与并发处理产生一张个人卡', async () => {
  const p = page();
  const input = { kind: 'text', value: article, goal: '主动复述', mode: 'offline' };
  const [cap, again] = await Promise.all([p.api.submitCapture(input), p.api.submitCapture(input)]);
  assert.equal(cap.id, again.id);
  const [a, b] = await Promise.all([p.api.offlineCard(cap.id), p.api.offlineCard(cap.id)]);
  assert.equal(a.card.id, b.card.id);
  assert.equal((await p.api.offlineCard(again.id)).duplicate, true);
  assert.equal(p.DB.cards.length, 1);
  assert.equal(p.DB.captures.length, 1);
  assert.equal(a.card.demo, false);
  assert.equal(cap.offline, true);
  assert.equal(cap.realAI, false);
  assert.equal(a.card.points[0], '复习前先合上书，尝试主动复述。');
  assert.ok(a.card.points.every(s => article.includes(s)));
  assert.equal(p.calls.length, 0);
  assert.match(p.evidencePanelHTML(cap), /data-act="capSnap"/);
  assert.match(p.evidencePanelHTML(cap), /本地摘读/);
  assert.equal((await p.api.reviewFeedback(a.card.id, 'good')).status, 'learning');
});

test('示例与用户输入分离，手动保留及深挖继承示例标记，移除示例不丢个人卡', async () => {
  const p = page(() => model({ ...result, value: 'not' }));
  const input = { kind: 'text', value: article, demo: true };
  const demo = await p.api.submitCapture(input);
  assert.equal(demo.id, (await p.api.submitCapture(input)).id);
  const user = await p.api.submitCapture({ ...input, demo: false });
  assert.notEqual(demo.id, user.id);
  await p.api.analyzeCapture(demo.id);
  assert.equal(demo.status, 'awaiting');
  const a = await p.api.decideCapture(demo.id, 'keep');
  assert.equal(a.card.demo, true);
  assert.equal(demo.verdict.value, 'not');
  assert.equal((await p.api.decideCapture(demo.id, 'keep')).duplicate, true);
  assert.equal((await p.api.deepDive(demo.id, 'reverse', '回忆')).demo, true);
  await p.api.offlineCard(user.id);
  p.DB.startFresh();
  assert.equal(p.DB.cards.length, 1);
  assert.equal(p.DB.cards[0].demo, false);
});

test('模型失败保留快照，受限链接可补录，摘读已抓取材料不会再访问网络', async () => {
  const p = page(path => path === '/api/fetch'
    ? { ok: true, text: article.repeat(4), title: '练习', truncated: true }
    : { ok: false, error: '模型不可用' });
  const cap = await p.api.submitCapture({ kind: 'link', value: 'https://example.org' });
  assert.ok((await p.api.analyzeCapture(cap.id)).failed);
  assert.equal(p.DB.dueCards().length, 0);
  assert.match(p.evidencePanelHTML(cap), /data-act="offlineCard"/);
  assert.equal((await p.api.offlineCard(cap.id)).card.offline, true);
  assert.equal(cap.scope.coverage, 'partial');
  assert.equal(p.calls.length, 2);
  const q = page(() => ({ ok: false, error: 'HTTP 403' }));
  const link = await q.api.submitCapture({ kind: 'link', value: 'https://example.org' });
  assert.ok((await q.api.offlineCard(link.id)).restricted);
  assert.equal(q.DB.cards.length, 0);
  Object.assign(link, { raw: article, replenished: true, status: 'processing' });
  assert.equal((await q.api.offlineCard(link.id)).card.captureId, link.id);
  assert.equal(q.calls.length, 1);
});

test('AI 部分数字失配移除要点，全部失配拒绝制卡，摘录错配不表示逐字引用', async () => {
  const p = page(() => model({ ...result, points: ['约9次', article], title: '练习99次', excerpt: '不是原句' }));
  const cap = await p.api.submitCapture({ kind: 'text', value: article });
  const { card } = await p.api.analyzeCapture(cap.id);
  assert.equal(card.points.length, 1);
  assert.equal(card.excerptVerbatim, false);
  assert.equal(card.title, cap.title);
  assert.equal(cap.removedPoints, 1);
  const q = page(() => model({ ...result, points: ['练习9次'] }));
  const other = await q.api.submitCapture({ kind: 'text', value: article });
  assert.ok((await q.api.analyzeCapture(other.id)).failed);
  assert.equal(q.DB.cards.length, 0);
});

test('目标服务失败保留主结果，跨页重试和刷新恢复不重复制卡', async () => {
  const p = page((_, body) => body.messages[0].content === templates.AI_SYSTEM_PROMPT
    ? model(result) : { ok: false, error: '故障' });
  const cap = await p.api.submitCapture({ kind: 'text', value: article, goal: '回忆' });
  assert.equal(page(null, p.localStorage).DB.captures[0].status, 'processing');
  const q = page((_, body) => body.messages[0].content === templates.AI_SYSTEM_PROMPT
    ? model(result) : { ok: false, error: '故障' }, p.localStorage, p.sessionStorage, true);
  assert.equal(q.DB.captures[0].status, 'failed');
  await q.api.retryCapture(cap.id);
  const { card } = await q.api.analyzeCapture(cap.id);
  assert.ok(card);
  assert.equal(q.DB.captures[0].goalUnavailable, true);
  assert.equal(q.DB.captures[0].evidence[0].blockId, 'b1');
  assert.equal((await p.api.analyzeCapture(cap.id)).duplicate, true);
  assert.equal(p.calls.length, 0);
});

test('课例中的因果问题优先定位原因句，删除后可从报告重新制卡而不重复调用服务', async () => {
  const p = page();
  const value = '比较不同方法需要控制变量。\n先后顺序可能影响学习表现，因为存在练习与疲劳效应。\n交换两组的实验顺序。';
  const cap = await p.api.submitCapture({ kind: 'text', value, goal: '为什么顺序会影响结果？', mode: 'offline' });
  const { card } = await p.api.offlineCard(cap.id);
  assert.equal(cap.evidence[0].blockId, 'b2');
  assert.equal(card.points[0], value.split('\n')[1]);
  await p.api.deleteCard(card.id);
  assert.equal(p.DB.pendingCaptures().length, 0);
  assert.match(p.evidencePanelHTML(cap), /重新制卡/);
  const replaced = await p.api.decideCapture(cap.id, 'keep');
  assert.notEqual(replaced.card.id, card.id);
  assert.equal(replaced.card.offline, true);
  assert.equal(replaced.card.reviews, 0);
  assert.equal(p.calls.length, 0);
});

test('短网页不会在重试时绕过正文门槛，用户仍可主动选择摘录已保留的原文', async () => {
  const p = page(() => ({ ok: true, text: article }));
  const cap = await p.api.submitCapture({ kind: 'link', value: 'https://example.org/short' });
  for (let i = 0; i < 2; i++) {
    await p.api.retryCapture(cap.id);
    assert.equal((await p.api.analyzeCapture(cap.id)).failed, true);
    assert.equal(p.DB.cards.length, 0);
  }
  assert.equal((await p.api.offlineCard(cap.id)).card.offline, true);
  assert.ok(p.calls.every(call => call.path === '/api/fetch'));
});

test('目标引文须在指定段落内，跨句拼接和引用错位不会变成精确跳转', async () => {
  const p = page((_, request) => request.messages[0].content === templates.AI_SYSTEM_PROMPT
    ? model(result)
    : model({ verdict: 'read_parts', points: [
      { gist: '先回忆', blockId: 'b1', quote: '复习前先合上书' },
      { gist: '错段', blockId: 'b2', quote: '复习前先合上书' },
      { gist: '跨句拼接', blockId: 'b1', quote: '回忆练习主动复述' }
    ] }));
  const cap = await p.api.submitCapture({ kind: 'text', value: article + '\n也可以先做自测。', goal: '先做什么' });
  await p.api.analyzeCapture(cap.id);
  assert.equal(cap.v4.points.length, 1);
  assert.equal(cap.v4.points[0].gist, '先回忆');
  cap.evidence[0].quote = '<引用已失效>';
  assert.doesNotMatch(p.evidencePanelHTML(cap), /引用已失效/);
});


test('保存失败回滚新建、改写、归档与删除，原文关联及其他标签的卡片仍在', async () => {
  const disk = storage();
  const p = page(null, disk);
  const cap = await p.api.submitCapture({ kind: 'text', value: article, mode: 'offline' });
  const { card } = await p.api.offlineCard(cap.id);
  const peer = page(null, disk);
  const other = await peer.api.createCard({ title: '另一标签', points: ['确认保留'] });
  const previous = disk.getItem('shiyi-db-v2');
  const write = disk.setItem;
  disk.setItem = () => { throw Error('QuotaExceededError'); };
  for (const change of [
    () => p.api.createCard({ title: '新增', points: ['测试'] }),
    () => p.api.submitCapture({ kind: 'text', value: article + '新增' }),
    () => p.api.updateCard(card.id, { title: '改写', excerpt: '无关内容' }),
    () => p.api.setCardStatus(card.id, 'archived'),
    () => p.api.deleteCard(card.id)
  ]) {
    await assert.rejects(change, {name: 'StorageWriteError'});
    assert.equal(disk.getItem('shiyi-db-v2'), previous);
    assert.equal(p.DB.cards.length, 2);
    assert.equal(p.DB.captures.length, 1);
    assert.equal(p.DB.cardById(other.id).title, '另一标签');
    assert.equal(p.DB.cardById(card.id).title, cap.title);
    assert.equal(p.DB.cardById(card.id).status, 'learning');
    assert.equal(p.DB.captureById(cap.id).cardId, card.id);
  }
  disk.setItem = write;
  await p.api.updateCard(card.id, { title: '重新提交' });
  const fresh = page(null, disk);
  assert.equal(fresh.DB.cards.length, 2);
  assert.equal(fresh.DB.cardById(card.id).title, '重新提交');
});

test('原文入库后写不下结果，保留待重试材料，不留下孤立卡片', async () => {
  const p = page();
  const cap = await p.api.submitCapture({ kind: 'text', value: article, mode: 'offline' });
  const write = p.localStorage.setItem;
  p.localStorage.setItem = (key, value) => {
    if (JSON.parse(value).cards.length) throw Error('QuotaExceededError');
    write(key, value);
  };
  await assert.rejects(p.api.offlineCard(cap.id), {name:'StorageWriteError'});
  const fresh = page(null, p.localStorage);
  assert.equal(fresh.DB.cards.length, 0);
  assert.equal(fresh.DB.captureById(cap.id).raw, article);
  assert.equal(fresh.DB.captureById(cap.id).status, 'failed');
  p.localStorage.setItem = write;
  const { card } = await fresh.api.offlineCard(cap.id);
  assert.equal(fresh.DB.cards.length, 1);
  assert.equal(fresh.DB.captureById(cap.id).cardId, card.id);
});

test('按问题摘读优先给出原文中的回答，只有问句时保留摘录能力', async () => {
  const p = page();
  const goal = '写入缓存后为什么还要等待确认？';
  const answer = '因为缓存中的内容还没有持久化。';
  for (const [value, expected] of [[goal + '\n' + answer, answer], [goal, goal]]) {
    const cap = await p.api.submitCapture({kind: 'text', value, goal, mode: 'offline'});
    const {card} = await p.api.offlineCard(cap.id);
    assert.deepEqual(Array.from(card.points), [expected]);
  }
});

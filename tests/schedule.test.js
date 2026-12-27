'use strict';

// node --test tests/schedule.test.js
// 无网络、磁盘存档或第三方依赖。每个 vm 上下文模拟同一来源的一个独立标签页。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = ['mock.js', 'schedule.js'].map(f =>
  readFileSync(join(__dirname, '../app', f), 'utf8')).join('\n');
const key = 'shiyi-db-v2';
const roundKey = 'shiyi-review-v1';
const chatKey = 'shiyi-tb-chat-v1';

function storage() {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null,
    setItem(k,v) {
      if (this.fail === k) throw new Error('写入失败');
      data.set(k, String(v));
    },
    removeItem: k => data.delete(k)
  };
}

function page(localStorage = storage(), navigator = {}) {
  let now = new Date(2026, 11, 28, 9).getTime();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const listeners = {};
  const events = [];
  const window = {
    addEventListener: (name, fn) => { listeners[name] = fn; },
    dispatchEvent: e => events.push(e)
  };
  class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts.detail; } }
  const tab = vm.runInNewContext(source + '\n;({DB, grade: applyReviewFeedback, seedDB, startOfTodayMs})',
    { window, localStorage, CustomEvent, Date: Clock, navigator });
  tab.advance = days => { now = tab.startOfTodayMs(days) + 9 * 3600000; listeners.focus(); };
  tab.refresh = () => listeners.storage({ key, newValue: localStorage.getItem(key) });
  return { ...tab, events, localStorage };
}

function addCard(db, overrides = {}) {
  const c = { id: db.nextId('card'), title: '测试笔记', points: ['要点'], tags: [],
    status: 'learning', stage: 0, reviews: 0, due: true, ...overrides };
  db.cards.unshift(c);
  return c;
}

test('空白初始库，演示不计入连续天数，切换示例保留个人笔记与补录', async () => {
  const { DB, grade, localStorage } = page();
  assert.equal(DB.hasDemo(), false);
  assert.equal(DB.cards.length + DB.captures.length + DB.profile.streakDays, 0);
  const c = addCard(DB, { memo: '真实备注', palaceRoom: 'study' });
  DB.save();
  DB.resetToSeed();
  assert.equal(DB.hasDemo(), true);
  assert.equal(DB.dueCards().length, 6);
  await grade('card-01', 'good');
  assert.equal(DB.profile.streakDays, 0);
  assert.equal(DB.reviewLog[0].demo, true);
  await grade(c.id, 'good', { elapsedMs: 3420 });
  DB.cardById('card-04').memo = '我的理解';
  Object.assign(DB.captureById('cap-05'), { raw: '用户自行录入的正文', replenished: true });
  DB.save();
  DB.startFresh();
  const d = page(localStorage).DB;
  assert.equal(d.hasDemo(), false);
  assert.equal(d.cardById(c.id).palaceRoom, 'study');
  assert.equal(d.cardById('card-04').memo, '我的理解');
  assert.equal(d.captureById('cap-05').raw, '用户自行录入的正文');
  assert.equal(d.profile.streakDays, 1);
  assert.equal(d.reviewLog.length, 1);
  assert.equal(d.reviewLog[0].elapsedMs, 3420);
});

test('v1、v2 老档案原位迁移，不丢真实卡，不把演示连续天数当实测', () => {
  for (const v of [1,2]) {
    const s = storage();
    const data = page().seedDB();
    for (const item of [...data.cards, ...data.captures]) delete item.demo;
    delete data.meta.scheduleMode;
    data.meta.seedVersion = v;
    data.profile.streakDays = 12;
    data.cards.push({ ...data.cards[0], title: '旧用户笔记', id: 'card-102', captureId: null });
    s.setItem('shiyi-db-v' + v, JSON.stringify(data));
    const { DB } = page(s);
    assert.equal(DB.meta.scheduleMode, 'fixed');
    assert.equal(DB.profile.streakDays, 0);
    assert.equal(DB.cardById('card-01').demo, true);
    DB.startFresh();
    assert.equal(page(s).DB.cards[0].title, '旧用户笔记');
  }
});

test('固定间隔从每次答题的当地日期起算，掌握后加练遗忘重新进入到期池', async () => {
  const { DB, grade, advance, startOfTodayMs } = page();
  DB.setScheduleMode('fixed');
  const c = addCard(DB);
  for (const days of [1,3,7,14,30]) {
    const result = await grade(c.id, 'good');
    assert.equal(result.intervalDays, days);
    assert.equal(c.dueAt, startOfTodayMs(days));
    assert.equal(DB.dueCards().length, 0);
    advance(days);
    assert.equal(DB.dueCards()[0].id, c.id);
  }
  await grade(c.id, 'good');
  assert.equal(c.status, 'mastered');
  assert.equal(c.dueAt, null);
  await grade(c.id, 'forgot', { practice: true });
  assert.equal(c.stage, 0);
  assert.equal(c.status, 'learning');
  assert.equal(DB.dueCards()[0].id, c.id);
  await grade(c.id, 'vague');
  assert.equal(c.stage, 0);
  assert.equal(c.dueAt, startOfTodayMs(1));
  assert.equal(DB.reviewLog.at(-2).practice, true);
});

test('自适应对近两次反馈可解释，提前加练答对不会跳过计划', async () => {
  const { DB, grade, advance, localStorage } = page();
  assert.equal(DB.meta.scheduleMode, 'adaptive');
  const c = addCard(DB);
  await grade(c.id, 'good');
  const due = c.dueAt;
  await grade(c.id, 'good', { practice: true });
  assert.equal(c.dueAt, due);
  assert.equal(c.stage, 1);
  advance(1);
  assert.equal((await grade(c.id, 'good')).intervalDays, 4);
  assert.equal(DB.profile.streakDays, 2);
  advance(4);
  assert.equal(DB.profile.streakDays, 0);
  await grade(c.id, 'vague');
  advance(1);
  assert.equal((await grade(c.id, 'good')).intervalDays, 6);
  await grade(c.id, 'forgot');
  await grade(c.id, 'good');
  advance(1);
  assert.equal((await grade(c.id, 'good')).intervalDays, 2);
  const next = c.dueAt;
  DB.setScheduleMode('fixed');
  const d = page(localStorage).DB;
  assert.equal(d.meta.scheduleMode, 'fixed');
  assert.equal(d.cardById(c.id).dueAt, next);
  assert.match(d.scheduleDescription(), /固定|30/);
});

test('双击只提交一次，其他标签的过期评分会被拒绝', async () => {
  const a = page();
  const c = addCard(a.DB);
  a.DB.save();
  const b = page(a.localStorage);
  const p = await Promise.allSettled([a.grade(c.id, 'good'), a.grade(c.id, 'good')]);
  assert.equal(p.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(b.grade(c.id, 'forgot', { expectedReviews: 0 }), /其他页面/);
  assert.equal(b.DB.reviewLog.length, 1);
  assert.equal(c.reviews, 1);
  assert.equal(c.stage, 1);
});

test('多标签同时分配新编号可合并，删除不会被旧页无关修改复活', () => {
  const a = page();
  const b = page(a.localStorage);
  const c1 = addCard(a.DB);
  const c2 = addCard(b.DB);
  assert.notEqual(c1.id, c2.id);
  a.DB.save();
  b.DB.save();
  a.refresh();
  assert.equal(a.DB.cards.length, 2);
  assert.equal(a.DB.meta.idSeq, 102);
  a.DB.cards = a.DB.cards.filter(c => c.id !== c1.id);
  a.DB.save();
  b.DB.cardById(c2.id).memo = '另一标签的备注';
  b.DB.save();
  a.refresh();
  assert.equal(a.DB.cardById(c1.id), undefined);
  assert.equal(a.DB.cardById(c2.id).memo, '另一标签的备注');
});

test('备份恢复轮次、个人日志和工具箱，拒绝损坏或重复的卡片', async () => {
  const a = page();
  const c = addCard(a.DB);
  await a.grade(c.id,'forgot');
  const round = { queue: [c.id, c.id], idx: 1, done: 0, answers: 1, total: 1, practice: false };
  const chat = { x: { started: true, values: {}, msgs: [{ role: 'user', content: '草稿' }] } };
  a.localStorage.setItem(roundKey, JSON.stringify(round));
  a.localStorage.setItem(chatKey, JSON.stringify(chat));
  const backup = a.DB.exportJSON();
  const b = page();
  b.DB.importJSON(backup);
  assert.equal(b.DB.reviewLog[0].feedback, 'forgot');
  assert.deepEqual(JSON.parse(b.localStorage.getItem(roundKey)), round);
  assert.deepEqual(JSON.parse(b.localStorage.getItem(chatKey)), chat);
  const old = b.localStorage.getItem(key);
  const bad = JSON.parse(backup);
  bad.data.cards.push(c);
  assert.throws(() => b.DB.importJSON(JSON.stringify(bad)), /重复/);
  assert.throws(() => b.DB.importJSON('{"cards":[null],"captures":[]}'), /无效/);
  assert.equal(b.localStorage.getItem(key), old);
});

test('写入失败时提示并回滚评分和导入，损坏的旧库不被覆盖', async () => {
  const { DB, grade, localStorage, events } = page();
  const c = addCard(DB);
  DB.save();
  const old = localStorage.getItem(key);
  const before = DB.exportJSON();
  localStorage.setItem(chatKey, '{"keep":true}');
  localStorage.fail = key;
  await assert.rejects(grade(c.id, 'good'), /保存失败/);
  assert.equal(c.reviews, 0);
  assert.equal(DB.reviewLog.length, 0);
  assert.equal(DB.profile.streakDays, 0);
  assert.equal(events.at(-1).type, 'shiyi-storage-error');
  assert.throws(() => DB.importJSON(before), /保存失败/);
  assert.equal(localStorage.getItem(key), old);
  assert.equal(localStorage.getItem(chatKey), '{"keep":true}');
  delete localStorage.fail;
  assert.equal(DB.save(), true);
  assert.equal(DB.storageError, '');
  localStorage.setItem(key, '{bad');
  const d = page(localStorage).DB;
  assert.equal(d.save(), false);
  assert.match(d.storageError, /暂停覆盖/);
  assert.equal(localStorage.getItem(key), '{bad');
});

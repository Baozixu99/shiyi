/* 复习调度。阶段标签是基准，实际间隔保存在卡片和逐次记录里。 */
DB.scheduleDescription = function (mode = DB.meta.scheduleMode) {
  return mode === 'fixed'
    ? '记住后依次间隔 1、3、7、14、30 天。模糊明天再看，忘记回到今天。'
    : '按 1、3、7、14、30 天递进。记住时回看前两次反馈，有忘记缩短 40%，有模糊缩短 20%，两次都记住延长 20%。四舍五入，最少 1 天。模糊明天再看，忘记回到今天。';
};

DB.setScheduleMode = function (mode) {
  if (!['adaptive', 'fixed'].includes(mode)) throw new Error('不支持该调度模式');
  DB.sync();
  const before = DB.meta.scheduleMode;
  DB.meta.scheduleMode = mode;
  if (!DB.save()) {
    DB.meta.scheduleMode = before;
    throw new Error(DB.storageError);
  }
  return mode;
};

const applyReviewFeedback = (() => {
  const inFlight = new Set();

  function chooseInterval(card, stage) {
    const base = STAGE_DAYS[stage];
    if (DB.meta.scheduleMode === 'fixed') return { days: base, reason: '固定间隔 ' + base + ' 天' };
    const recent = [];
    for (let i = DB.reviewLog.length - 1; i >= 0 && recent.length < 2; i--) {
      const e = DB.reviewLog[i];
      if (e.cardId === card.id && e.demo === !!card.demo) recent.push(e.feedback);
    }
    let factor = 1;
    let why = '历史不足两次';
    if (recent.includes('forgot')) { factor = 0.6; why = '近期有遗忘'; }
    else if (recent.includes('vague')) { factor = 0.8; why = '近期有模糊'; }
    else if (recent.length === 2) { factor = 1.2; why = '前两次均记住'; }
    const days = Math.max(1, Math.round(base * factor));
    return { days, reason: why + '，基准 ' + base + ' 天 × ' + factor + '，安排 ' + days + ' 天后复习' };
  }

  function plan(card, feedback, practice) {
    if (feedback === 'forgot') return { stage: 0, days: 0, reason: '遗忘后重学，本轮稍后再答' };
    if (feedback === 'vague') return { stage: Math.min(card.stage, 5), days: 1, reason: '记忆模糊，明天再看' };
    if (practice && card.dueAt > Date.now() && card.stage < 6) {
      // 不能靠同一天不断加练跳过间隔，提前答对不推迟正式复习。
      return { stage: card.stage, days: Math.max(1, Math.round((card.dueAt - startOfTodayMs()) / DAY_MS)),
        dueAt: card.dueAt, reason: '提前加练，保留原到期日' };
    }
    if (card.stage >= 5) return { stage: 6, days: null, reason: '已完成全部间隔' };
    return { stage: card.stage + 1, ...chooseInterval(card, card.stage + 1) };
  }

  function commit(cardId, feedback, opts, expected) {
    DB.sync();
    const c = DB.cardById(cardId);
    if (!c || c.status === 'archived') throw new Error('卡片已删除或归档，请重新开始复习');
    if (expected != null && expected !== c.reviews) throw new Error('这张卡已在其他页面作答，请刷新复习队列');
    const before = { ...c };
    const at = Date.now();
    const practice = !!opts.practice;
    const p = plan(c, feedback, practice);
    const mastered = p.stage === 6;
    const dueAt = mastered ? null : p.dueAt ?? startOfTodayMs(p.days);
    const nextLabel = mastered ? '已巩固' : !p.days ? '今日到期' : p.days === 1 ? '明天到期' : p.days + ' 天后到期';
    const event = {
      id: DB.nextId('rev'), cardId, at, date: dateKeyFromOffset(0), feedback, practice,
      elapsedMs: Number.isFinite(opts.elapsedMs) ? Math.max(0, Math.round(opts.elapsedMs)) : null,
      demo: !!c.demo, mode: DB.meta.scheduleMode, fromStage: c.stage, toStage: p.stage,
      intervalDays: p.days, dueAt, reason: p.reason
    };
    Object.assign(c, {
      status: mastered ? 'mastered' : 'learning', stage: p.stage, dueAt, due: p.days === 0,
      nextLabel, reviews: (c.reviews || 0) + 1, intervalDays: p.days, lastReviewedAt: at,
      scheduleReason: p.reason
    });
    DB.reviewLog.push(event);
    DB.recordStudyDay();
    if (!DB.save()) {
      // 未写入时允许原题重试，不能重复计次或让轮次前进。
      for (const key of Object.keys(c)) if (!Object.hasOwn(before, key)) delete c[key];
      Object.assign(c, before);
      DB.reviewLog = DB.reviewLog.filter(x => x.id !== event.id);
      DB.recordStudyDay();
      throw new Error(DB.storageError);
    }
    const label = stage => STAGE_SHORT[stage] || '已巩固';
    return {
      from: label(before.stage), to: label(c.stage), status: c.status,
      nextLabel: feedback === 'forgot' ? '今天稍后再次出现' : nextLabel,
      intervalDays: p.days, reason: p.reason
    };
  }

  return async function applyReviewFeedback(cardId, feedback, opts = {}) {
    if (!['forgot', 'vague', 'good'].includes(feedback)) throw new Error('无效的复习反馈');
    if (inFlight.has(cardId)) throw new Error('这张卡正在保存，请勿重复作答');
    const expected = opts.expectedReviews ?? DB.cardById(cardId)?.reviews;
    inFlight.add(cardId);
    try {
      const write = () => commit(cardId, feedback, opts, expected);
      // 各标签共用同一个主库存档，支持 Web Locks 时串行提交评分。
      const locks = globalThis.navigator?.locks;
      return await (locks?.request ? locks.request('shiyi-review-write', write) : Promise.resolve().then(write));
    } finally {
      inFlight.delete(cardId);
    }
  };
})();

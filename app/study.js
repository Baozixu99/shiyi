/* 阅读、空间记忆、学习统计与自愿反馈。网络能力按服务状态逐项开放。 */
const capabilities = { aiAvailable: false, feedbackEnabled: false, fetchAvailable: false, ready: false };
let readMode = 'offline', periodDays = 7;
const portable = location.protocol === 'file:' || !!window.SHIYI_PORTABLE;
function coverPath(name) {
  if (typeof name !== 'string' || !/^assets\/cover-[a-z0-9-]+\.jpg$/.test(name)) return '';
  return window.SHIYI_PORTABLE ? window.SHIYI_PORTABLE[name] || '' : name;
}
function refreshCapabilities() {
  if (portable) { capabilities.ready=true; return; }
  fetch('/api/status', {cache:'no-store'}).then(r => r.ok ? r.json() : {}).catch(()=>({})).then(info => {
    Object.assign(capabilities, {ready:true, aiAvailable:info.aiAvailable === true, feedbackEnabled:info.feedbackEnabled === true, fetchAvailable:info.fetchAvailable===true});
    // 用户主动选择后才向模型提交材料，迟到的状态响应不可切换模式。
    if (S.route==='home') applyMode();
    if (S.route==='toolbox' || S.route==='lab') {
      document.querySelectorAll('.needs-ai').forEach(n=>{n.hidden=capabilities.aiAvailable;});
    }
  });
}
function applyMode() {
  const ai=readMode==='ai';
  document.querySelectorAll('[data-act="readMode"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===readMode)));
  const action=$('[data-act="heroSubmit"]');
  if (action) action.innerHTML=ic(ai?'spark':'book')+(ai?'开始研读':'提取原文卡');
  const h=$('#modeHelp');
  if (portable && $('#heroInput')) $('#heroInput').placeholder='粘贴文章正文或你想读懂的段落…';
  if(h) h.textContent=portable?'单文件版 · 仅在本机摘读。请粘贴正文，用完记得导出备份。':ai?'模型会收到正文和问题，给出读法建议并标注依据。':'按问题摘取原句。文本留在本机，网页由服务端读取。';
  const b=$('[data-mode="ai"][data-act="readMode"]');
  if(b) {b.disabled=!capabilities.aiAvailable;b.title=b.disabled?'服务未配置模型，可直接摘读原文':'结合阅读目标分析并制卡';}
}
function introHero() {
  return `<div class="intro"><div><h2>这篇文章，值得细读吗？</h2><p>先找出回答你问题的段落，再合上原文，试着自己讲清楚。</p></div>
    <button class="sample-link" data-act="sampleNote">${ic('filetext')}试读示例 · 一致性哈希 ${ic('chevr')}</button></div>`;
}
function todayCards() {
  const due=DB.dueCards().length, pending=DB.pendingCaptures().length, count=DB.cards.filter(c=>!c.demo&&c.status!=='archived').length;
  return `<section class="today-next">
    <div class="sectionhead"><h3>今日学习</h3><button class="link-btn" data-act="nav" data-nav="insights">学习记录 ${ic('chevr')}</button></div>
    <div class="today-line"><div class="today-rows"><button data-act="goReview"><b>${due}</b><span>待复习</span></button><button data-act="nav" data-nav="confirm"><b>${pending}</b><span>待确认</span></button><button data-act="nav" data-nav="library"><b>${count}</b><span>个人在用卡</span></button></div>
    <button class="btn primary" data-act="${due?'goReview':'newCardOpen'}">${ic(due?'calcheck':'plus')}${due?'开始复习':'手动建卡'}</button>
    </div></section>`;
}
function demoBanner() {
  if(DB.hasDemo())return `<div class="demo-note"><span>包含示例卡，示例练习不计入个人统计。</span><button data-act="leaveDemo">移除示例</button></div>`;
  return '';
}
const PLACES = [
  {id:'study',name:'图书馆',x:15,y:48,hint:'在书架旁，回忆概念和原理。',match:['分布式','后端','算法','网络','技术解读']},
  {id:'living',name:'咖啡馆',x:39,y:61,hint:'坐在窗边，试着把原理讲给朋友听。',match:['思维模型','效率方法','经验分享']},
  {id:'commute',name:'湖心桥',x:62,y:48,hint:'走上桥，回想论据和结论的联系。',match:['认知科学','学习方法','研究解读']},
  {id:'atelier',name:'实验室',x:84,y:58,hint:'在实验台前，回忆条件和操作步骤。',match:[]}
];
function placeFor(c) {
  return PLACES.find(r=>r.id===c.palaceRoom) || PLACES.find(r=>r.match.some(t=>(c.tags||[]).includes(t))) || PLACES[3];
}
function placeSelect(c,short) {
  return `<label class="room-select">${short?'':'记忆地点'}<select aria-label="选择记忆地点" data-place="${esc(c.id)}">${PLACES.map(p=>`<option value="${p.id}"${p.id===placeFor(c).id?' selected':''}>${p.name}</option>`).join('')}</select></label>`;
}
function renderPalace() {
  const pool=DB.cards.filter(c=>c.status!=='archived');
  const members=r=>pool.filter(c=>placeFor(c)===r);
  const current=PLACES.find(p=>p.id===S.palaceRoom)||PLACES.find(p=>members(p).length)||PLACES[0];
  const cards=members(current);
  const due=DB.dueCards().length;
  return shell('记忆宫殿',`<div class="sectionhead tourhead"><div><h2>校园漫游</h2><p>为每张卡选一个地点，在熟悉的路线上回想。</p></div>
    <button class="btn primary" data-act="tour" data-room="all" ${pool.length?'':'disabled'}>${ic('landmark')}${due?'漫游复习 · '+due+' 张':'全程加练'}</button></div>
    <div class="map-figure" role="group" aria-label="校园地图，选择一个地点">
      ${PLACES.map((r,i)=>`<button data-act="palaceRoom" data-room="${r.id}" style="left:${r.x}%;top:${r.y}%" aria-pressed="${current===r}"><span>${i+1}</span><b>${r.name}</b></button>`).join('')}
    </div>
    <div class="place-list">${PLACES.map((r,i)=>`<button data-act="palaceRoom" data-room="${r.id}" aria-pressed="${current===r}"><small>0${i+1}</small>${r.name} <b>${members(r).length}</b></button>`).join('')}</div>
    <section class="place-panel"><div class="sectionhead"><div><h3>${current.name} · ${cards.length} 张</h3><p>${current.hint}</p></div>
      ${cards.length?`<button class="btn sm" data-act="tour" data-room="${current.id}">${cards.some(c=>c.due&&c.status==='learning')?'复习本站':'本站加练'}</button>`:''}</div>
    ${cards.map(c=>`<div class="place-line"><button data-act="openCard" data-id="${esc(c.id)}">${esc(c.title)}<small>${c.demo?'示例 · ':''}${esc(c.nextLabel||'学习中')}</small></button>${placeSelect(c,true)}</div>`).join('')||
    `<p class="place-empty">这里还没有卡片。可在卡片详情选择「${current.name}」作为记忆地点。</p><button class="btn sm" data-act="nav" data-nav="library">去卡片库</button>`}
    </section>${!pool.length?'<button class="sample-link" data-act="loadDemo">载入示例卡体验漫游</button>':''}`);
}
function startTour(room) {
  const places=PLACES.filter(p=>p.id===room||room==='all');
  const dueSet=new Set(DB.dueCards().map(c=>c.id));
  let pool=places.flatMap(p=>DB.cards.filter(c=>c.status!=='archived'&&placeFor(c)===p));
  const scheduled=pool.filter(c=>dueSet.has(c.id));
  if(!pool.length)return;
  if(S.review.busy)return;
  if(!S.review.finished&&S.review.queue.length&&!confirm('切换为漫游复习？已评分的记录会保留，当前队列将替换为所选路线。'))return;
  pool=scheduled.length?scheduled:pool.slice(0,20);
  S.review={queue:pool.map(c=>c.id),idx:0,flipped:false,total:pool.length,answers:0,done:0,forgot:0,finished:false,practice:!scheduled.length,tour:room};
  saveReviewRound();go('review');
}
function tourHeading(card) {
  const p=placeFor(card);
  return `<div class="tour-strip"><div style="background-position:${p.x}% ${p.y}%"></div><span>${p.name}<small>${p.hint}</small></span><button class="link-btn" data-act="nav" data-nav="palace">地图</button></div>`;
}
function dayLabel(t){const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function learningSummary(days) {
  const dates=Array.from({length:days},(_,i)=>{let d=new Date();d.setDate(d.getDate()+i-days+1);return dayLabel(d);});
  const logs=(DB.reviewLog||[]).filter(e=>!e.demo&&dates.includes(e.date));
  const daily=dates.map(d=>logs.filter(e=>e.date===d).length);
  const regular=logs.filter(e=>!e.practice);
  const first=new Map();
  for(const e of regular.slice().sort((a,b)=>a.at-b.at)){
    const k=e.date+'|'+e.cardId;if(!first.has(k))first.set(k,e);
  }
  const firstGood=[...first.values()].filter(e=>e.feedback==='good').length;
  const personal=DB.cards.filter(c=>!c.demo);
  const counts=['good','vague','forgot'].map(f=>logs.filter(e=>e.feedback===f).length);
  const stats={days, from:dates[0],to:dates.at(-1),reviewedCards:new Set(logs.map(e=>e.cardId)).size,
    answers:logs.length,daysActive:daily.filter(Boolean).length,scheduledFirstAnswers:first.size,scheduledFirstGood:firstGood,
    remembered:counts[0],uncertain:counts[1],forgotten:counts[2],practiceAnswers:logs.length-regular.length,
    cards:personal.length,mastered:personal.filter(c=>c.status==='mastered').length};
  return {stats,logs,dates,daily,counts,personal};
}
function renderInsights() {
  const {stats:m,logs,dates,daily,counts,personal}=learningSummary(periodDays);
  const peak=Math.max(1,...daily), percent=m.scheduledFirstAnswers?Math.round(100*m.scheduledFirstGood/m.scheduledFirstAnswers)+'%':'—';
  const mode=DB.meta.scheduleMode||'adaptive';
  const weak=new Map();
  logs.filter(l=>l.feedback!=='good').forEach(l=>weak.set(l.cardId,(weak.get(l.cardId)||0)+1));
  const repeat=[...weak].sort((a,b)=>b[1]-a[1]).filter(([id])=>personal.some(c=>c.id===id&&c.status==='learning')).slice(0,3);
  return shell('学习记录',`<div class="sectionhead log-title"><div><h2>我的学习足迹</h2><p>只统计这台设备的个人记录，排除示例卡。</p></div>
     <div class="choice">${[7,30].map(n=>`<button data-act="studyPeriod" data-days="${n}" aria-pressed="${periodDays===n}">近 ${n} 天</button>`).join('')}</div></div>
    <section class="stat-panel"><div class="stat-line">${[['学习天数',m.daysActive+' 天'],['复习卡片',m.reviewedCards+' 张'],['作答次数',m.answers+' 次'],['首答记住率',percent]].map(([k,v])=>`<div><small>${k}</small><b>${v}</b></div>`).join('')}</div>
    <p class="stats-explain">首答记住率只看每天每张到期卡的首次自评，排除加练。共 ${m.scheduledFirstAnswers} 次首答，${m.scheduledFirstGood} 次选择「记住」。</p>
    <div class="bar-frame" role="img" aria-label="每日作答次数 ${daily.join('，')}">${daily.map((n,i)=>`<div title="${dates[i]} · ${n} 次"><b>${n||''}</b><i style="height:${Math.max(1,n/peak*79)}%"></i><small>${periodDays===7||i%5===0||i===daily.length-1?dates[i].slice(5).replace('-','/'):'&nbsp;'}</small></div>`).join('')}</div>
    <div class="stat-key">${['记住','模糊','忘记'].map((k,i)=>`<span>${k} ${counts[i]}</span>`).join('')}<span>含加练 ${m.practiceAnswers} 次</span></div></section>
    <section class="stat-panel"><div class="sectionhead"><h3>复习节奏</h3><div class="choice">${[['adaptive','个性化'],['fixed','固定间隔']].map(([v,t])=>`<button data-act="schedule" data-mode="${v}" aria-pressed="${mode===v}">${t}</button>`).join('')}</div></div>
      <p>${esc(DB.scheduleDescription(mode))} 切换后从下一次评分生效。</p>
      <p>共 ${m.cards} 张个人卡，已巩固 ${m.mastered} 张。未来一周内有 ${personal.filter(c=>c.status==='learning'&&c.dueAt>startOfTodayMs()&&c.dueAt<=startOfTodayMs()+7*86400000).length} 张待复习。</p></section>
    <section class="stat-panel"><div class="sectionhead"><h3>可以再看一遍</h3><button class="link-btn" data-act="goReview">今日复习 ${ic('chevr')}</button></div>
    ${repeat.map(([id,n])=>`<button class="weak" data-act="openCard" data-id="${esc(id)}">${esc(DB.cardById(id).title)}<small>模糊或忘记 ${n} 次</small></button>`).join('')||'<p>完成复习后，这里会列出近期选过「模糊」或「忘记」的学习中卡片。</p>'}</section>
    <div class="row-actions"><button class="btn" data-act="statsExport">${ic('download')}导出匿名统计</button><button class="btn" data-act="pilot">提交试用反馈</button></div>`);
}
function downloadStudyJSON(value,name) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  link.download=name+'-'+dayLabel(Date.now())+'.json';
  link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}
function pilotModal(){
  const online=capabilities.feedbackEnabled;
  openOverlay(`<div class="modal-head"><h3>试用反馈</h3><button class="icon-btn" data-act="overlayClose" aria-label="关闭">${ic('x')}</button></div>
  <p class="hint-line">自愿参加，随时可以退出。仅记录下方三项，不包含原文、卡片或账号信息。${online?'提交后将保存到本次试用的服务器。':'当前没有启用在线收集，你可下载反馈后自行交给组织者。'}</p>
  <form id="pilotForm"><label class="fl">刚才尝试的任务<select class="input" name="task" required><option value="">请选择</option><option value="capture">摘读与核对原文</option><option value="review">复习或漫游</option><option value="toolbox">工具箱</option><option value="other">其他</option></select></label>
  <label class="fl">你完成任务了吗？<select class="input" name="completed" required><option value="">请选择</option><option value="true">完成</option><option value="false">未完成</option></select></label>
  <label class="fl">这次使用是否顺手？<select class="input" name="rating" required><option value="">请选择</option>${['很不顺手','不太顺手','一般','比较顺手','很顺手'].map((k,i)=>`<option value="${i+1}">${i+1} · ${k}</option>`).join('')}</select></label>
  <div class="modal-foot"><button class="btn" type="button" data-act="savePilot">仅下载反馈</button>${online?'<button type="button" class="btn primary" data-act="sendPilot">同意并提交</button>':''}</div></form>`);
}
async function deliverPilot(el,send) {
  const form=$('#pilotForm'); if(!form || !form.reportValidity() || el.disabled)return;
  const data=new FormData(form);
  const payload={task:data.get('task'),completed:data.get('completed')==='true',rating:Number(data.get('rating'))};
  if(!send){downloadStudyJSON(payload,'shiyi-feedback');return;}
  el.disabled=true;
  try{
    const r=await fetch('/api/feedback',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
    if(!r.ok || !(await r.json()).ok)throw Error();
    if(form.isConnected)closeOverlay(); toast('已收到反馈，谢谢你的时间。',true);
  }catch(e){el.disabled=false;toast('未确认提交成功，可先下载反馈。',false);}
}
function resetActiveRound() {
  clearReviewRound(); S.review={queue:[],idx:0,finished:false,flipped:false}; S.batch.clear();
  S.replenishFor=null; if(S.route==='review')initReview(false);
}
function loadExamples(leave) {
  try{
    if(leave)DB.startFresh();else DB.resetToSeed();
    resetActiveRound(); closeOverlay(); render();
    toast(leave?'已移除示例，个人内容保留。':'已载入示例，可在顶部移除。',true);
  }catch(e){toast(e.message,false);}
}
function reminderStatus(){
  const due=DB.dueCards().length;
  openOverlay(`<div class="modal-head"><h3>复习提醒</h3><button class="icon-btn" data-act="overlayClose" aria-label="关闭">${ic('x')}</button></div>
    <p>今天还有 ${due} 张卡片待复习。</p><p class="hint-line">页面打开期间，若当天有卡片到期，将在首次检查时发送一次浏览器提醒。关闭页面后不运行。</p>
    <div class="modal-foot"><button class="btn" data-act="alertSwitch">${localStorage.getItem('shiyi-notify')==='on'?'关闭提醒':'开启浏览器提醒'}</button>
    <button class="btn primary" data-act="goReview">今日复习</button></div>`);
}
function checkAlerts() {
  try{
    if(!('Notification' in window)||Notification.permission!=='granted'||localStorage.getItem('shiyi-notify')!=='on')return;
    const day=dayLabel(Date.now()),n=DB.dueCards().filter(c=>!c.demo).length;
    if(!n||localStorage.getItem('shiyi-notified')===day)return;
    const msg=new Notification('拾忆 · 今日复习',{body:'今天有 '+n+' 张卡片等你回想。',tag:'shiyi-'+day});
    msg.onclick=()=>{window.focus();go('review');msg.close();};
    localStorage.setItem('shiyi-notified',day);
  }catch(e){/* 不支持系统通知时仍可使用站内提醒。 */}
}
// 只有完整示例及其默认问题才显示手写的导读。个人文章始终走普通摘读流程。
function isHashExample(cap) {
  return cap?.demo && cap.raw === HASH_ARTICLE && cap.goal === HASH_GOAL &&
    cap.blocks?.length === HASH_PARAGRAPHS.length &&
    cap.blocks.every((b, i) => b.id === 'b'+(i+1) && b.text === HASH_PARAGRAPHS[i]);
}

function exampleGuide(cap) {
  const jump = (index, label) => {
    const b = cap.blocks[index];
    return `<button class="link-btn" data-act="capSnap" data-id="${esc(cap.id)}"
      data-block="${b.id}" data-quote="${esc(b.text)}" data-label="${label}">第 ${index+1} 段 · ${label} ${ic('chevr')}</button>`;
  };
  return `<section class="example-guide">
    <div><h3>示例导读 · 哪一段值得细读？</h3>
      <p>第 2 段只说能减少迁移。第 4 段解释了哪些键会搬走，以及为什么。点开两段，对照原文。</p>
      <div class="example-jumps">${jump(1,'看结论')}${jump(3,'看推导')}</div>
    </div>
    <svg viewBox="0 0 184 148" role="img" aria-label="从顶部 0 顺时针编号，A 在 20，B 在 80。新节点 C 在 50，迁移区间从 21 到 50。">
      <circle cx="92" cy="68" r="46" fill="none" stroke="var(--accent-border)" stroke-width="3"/>
      <path d="M135.75 53.79A46 46 0 0 1 92 114" fill="none" stroke="currentColor" stroke-width="5"/>
      <path d="M128 85l4 6 7-2" fill="none" stroke="currentColor" stroke-width="2"/>
      <g fill="var(--surface)" stroke="currentColor" stroke-width="2.5"><circle cx="135.75" cy="53.79" r="4"/><circle cx="48.25" cy="53.79" r="4"/><circle cx="92" cy="114" r="5" fill="currentColor"/></g>
      <g fill="currentColor" font-size="13" font-weight="600" text-anchor="middle"><text x="92" y="15">0</text><text x="161" y="57">A 20</text><text x="23" y="57">B 80</text><text x="92" y="138">C 50</text><text x="92" y="73">B → C</text></g>
    </svg>
  </section>`;
}

function transferExercise() {
  return `<section class="transfer">
    <h3>换个条件，试试你能不能推出来</h3>
    <p>A 在 20，B 在 80。如果这次把新节点 C 放在 60，位置 20、30、55、70 的键中，哪些要从 B 迁到 C？</p>
    <div role="group" aria-label="选择需要迁移的键">
      ${['20、30、55','30、55','55、70'].map((label, i) =>
        `<button type="button" data-act="tryTransfer" data-choice="${i}" aria-pressed="false">${label}</button>`).join('')}
    </div>
    <p role="status" aria-live="polite"></p>
  </section>`;
}

const STUDY_ACTIONS={
  exampleQuiz(el,id) {
    const cap = DB.captureById(id);
    if (!isHashExample(cap)) return;
    openOverlay(`<div class="modal-head"><h3>一致性哈希 · 自测</h3>
      <button class="icon-btn" data-act="overlayClose" aria-label="关闭">${ic('x')}</button></div>
      ${transferExercise()}<p class="hint-line">试着解释每个键的去向。这次自测不改变复习进度。</p>`);
  },
  tryTransfer(el) {
    const section=el.closest('.transfer');
    section.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===el)));
    section.querySelector('[role="status"]').textContent=[
      '再想想左端点。位置 20 正好落在 A 上，仍由 A 负责。',
      '答对了。迁移范围是 21 到 60。30 和 55 先遇到 C，20 仍归 A，70 仍归 B。',
      '从 70 顺时针走，先遇到的是 80 的 B。再看看 30 会遇到谁。'
    ][Number(el.dataset.choice)];
  },
  verifyClaims(){runLocalCheck();},
  readMode(el){if(!el.disabled){readMode=el.dataset.mode;applyMode();}},
  sampleNote(){
    const ta=$('#heroInput');
    if ((ta.value.trim() || S.heroFileObj || $('#heroGoal').value.trim() || S.replenishFor) &&
        !confirm('载入示例会替换当前材料和问题，并退出补录。继续吗？')) return;
    S.replenishFor=null;
    S.heroFile='';S.heroFileObj=null;
    ta.value=HASH_ARTICLE;
    $('#heroGoal').value=HASH_GOAL;
    autoResizeHero(ta);updateHeroHint();ta.focus();ta.setSelectionRange(0,0);ta.scrollTop=0;
    toast('已填入示例文章和问题，示例练习不计入个人统计。');
  },
  schedule(el){try{DB.setScheduleMode(el.dataset.mode);render();toast('新的复习节奏将在下次评分时生效。',true);}catch(e){toast(e.message,false);}},
  studyPeriod(el){periodDays=Number(el.dataset.days);render();},
  statsExport(){const stats=learningSummary(periodDays).stats;downloadStudyJSON({schema:'shiyi-study-1',...stats},'shiyi-study');toast('仅导出汇总数字和日期，不含原文和个人信息。');},
  tour(el){startTour(el.dataset.room);},
  loadDemo(){loadExamples(false);},
  leaveDemo(){loadExamples(true);},
  pilot(){pilotModal();},savePilot(el){deliverPilot(el,false);},sendPilot(el){deliverPilot(el,true);},
  async offlineCard(el,id){
    el.disabled=true;
    try{const result=await api.offlineCard(id);render();toast(result.card?'已从原文摘录制卡。':result.cap.failReason,!!result.card);}
    catch(e){toast(e.message,false);}finally{el.disabled=false;}
  },
  async alertSwitch(){
    try{
      if(localStorage.getItem('shiyi-notify')==='on'){localStorage.removeItem('shiyi-notify');closeOverlay();toast('提醒已关闭');return;}
      if(!('Notification' in window)||!window.isSecureContext||await Notification.requestPermission()!=='granted')throw Error();
      localStorage.setItem('shiyi-notify','on');checkAlerts();closeOverlay();toast('浏览器提醒已开启',true);
    }catch(e){toast('当前浏览器未授权或不支持系统通知，仍可使用站内提醒。',false);}
  }
};
document.addEventListener('change',e=>{
  const id=e.target.dataset?.place;
  if(!id)return;
  const c=DB.cardById(id),p=PLACES.find(r=>r.id===e.target.value);
  if(!c||!p)return;
  const prev=c.palaceRoom;c.palaceRoom=p.id;
  if(!DB.save()){c.palaceRoom=prev;toast('地点未保存，请检查可用空间。',false);return;}
  S.palaceRoom=p.id;render();toast('已放到'+p.name,true);
});
window.addEventListener('shiyi-storage-error',e=>{
  const n=document.querySelector('#storageNotice');if(n){n.hidden=false;n.textContent=e.detail;}
});


// 两个输入框均留在当前页面。与 AI 研读共用段落定位和数量短语校验。
function localCheckHTML() {
  return `<section class="stat-panel local-check">
    <div class="sectionhead"><h2>原文校验</h2><button class="btn primary" data-act="verifyClaims">逐条核对</button></div>
    <p>哪一句是原话？哪个数字缺少依据？换成自己的材料也能试。仅本地比对，不调用模型，也不写入卡片库。</p>
    <div class="check-fields">
      <label>原文<textarea class="input" id="checkSource" rows="6" maxlength="120000">${esc(HASH_ARTICLE)}</textarea></label>
      <label>待核对的说法 · 每行一句<textarea class="input" id="checkClaims" rows="6" maxlength="5000">${esc(HASH_PARAGRAPHS[3])}
扩容后一定有 30% 的数据需要迁移。
新节点只接管顺时针先遇到它的那些键。</textarea></label>
    </div>
    <div id="checkResult" role="status" aria-live="polite"></div>
    <p class="hint-line">按段匹配原句，忽略空白差异。数量、单位与范围仅作文字比对，无法判定事实真伪。长句跨段时请分句核对。</p>
  </section>`;
}
function runLocalCheck() {
  const source=$('#checkSource').value.trim(), claims=$('#checkClaims').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const target=$('#checkResult');
  if(!source || !claims.length){target.textContent='请填写原文和至少一句待核对的说法。';return;}
  if(claims.length>20 || claims.some(c=>c.length>700)){target.textContent='请分批核对，每次最多 20 句，每句最多 700 字。';return;}
  const blocks=buildBlocks(null,source);
  const available=new Set(quantities(source));
  target.innerHTML=claims.map(claim=>{
    const hit=locateSource(blocks,claim);
    const missing=[...new Set(quantities(claim).filter(q=>!available.has(q)))];
    const result=missing.length ? '缺少数值依据 · '+missing.join('、') : hit ? '原句命中 · 第 '+hit.blockId.slice(1)+' 段' : '未逐字命中 · 请对照上下文';
    return '<div class="check-row"><strong class="'+(missing.length?'check-warn':hit?'check-hit':'')+'">'+esc(result)+'</strong><span>'+esc(claim)+'</span></div>';
  }).join('');
}
document.addEventListener('input',e=>{
  if(e.target.id==='checkSource'||e.target.id==='checkClaims') $('#checkResult').textContent='';
});

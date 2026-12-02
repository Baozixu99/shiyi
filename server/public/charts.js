/* ============================================================
 * 拾忆 · ECharts 数据可视化大屏引擎 — charts.js
 * 直接消费单一数据源 DB（mock.js），绝不破坏原有数据逻辑。
 * 包含三大可视化模块：
 *   1. 知识图谱能力雷达图（#chartRadar）：
 *      - 青色→透明 径向渐变填充（RadialGradient）
 *      - 青色发光描边 + 极坐标 effectScatter 数据点脉冲涟漪动画
 *   2. AI 价值分流环形图（#chartMix）：
 *      - 高饱和青/品红/紫扇区，动态统计收藏分流态势
 *   3. 艾宾浩斯遗忘曲线与间隔分布图（#chartCurve）：
 *      - D0/D1/D3/D7/D14/D30/已巩固 真实卡片计数柱状图 + 留存曲线
 *   4. 左右栏 KPI 指标同步 + 今日到期调度舱 + 实时脉冲日志流
 * ============================================================ */
(function (global) {
  'use strict';

  const instances = {};

  function getChart(id) {
    if (typeof global.echarts === 'undefined') return null;
    const dom = document.getElementById(id);
    if (!dom) return null;
    if (!instances[id]) {
      instances[id] = global.echarts.init(dom, null, { renderer: 'canvas' });
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => {
          try { instances[id] && instances[id].resize(); } catch (e) {}
        }).observe(dom);
      }
    }
    return instances[id];
  }

  function getDB() {
    if (typeof DB !== 'undefined') return DB;
    if (typeof global.DB !== 'undefined') return global.DB;
    return null;
  }

  /* 根据 DB.cards 聚合 6 维认知雷达指标 */
  function computeRadarData() {
    const db = getDB();
    const cards = (db && Array.isArray(db.cards)) ? db.cards : [];
    const axes = [
      { name: '架构后端', keys: ['分布式', '后端', '架构', '技术解读'] },
      { name: '认知科学', keys: ['认知科学', '学习方法', '研究解读'] },
      { name: '算法网络', keys: ['算法', '网络'] },
      { name: '思维模型', keys: ['思维模型', '方法论'] },
      { name: '实战经验', keys: ['经验分享', '效率方法', '用户保留'] },
      { name: '巩固留存', keys: ['__mastery__'] }
    ];

    const masteryValues = [];
    const dueHeatValues = [];

    axes.forEach(ax => {
      if (ax.keys[0] === '__mastery__') {
        const total = cards.length || 1;
        const avgStage = cards.reduce((sum, c) => sum + Math.min(c.stage || 0, 6), 0) / total;
        const score = Math.min(100, Math.round((avgStage / 6) * 85 + 15));
        const dueRatio = Math.round((cards.filter(c => c.due && c.status === 'learning').length / total) * 100);
        masteryValues.push(score);
        dueHeatValues.push(Math.max(25, Math.min(95, dueRatio + 20)));
        return;
      }
      const matched = cards.filter(c => Array.isArray(c.tags) && c.tags.some(t => ax.keys.includes(t)));
      if (!matched.length) {
        masteryValues.push(28);
        dueHeatValues.push(18);
      } else {
        const avgStage = matched.reduce((s, c) => s + Math.min(c.stage || 0, 6), 0) / matched.length;
        const volumeBoost = Math.min(25, matched.length * 10);
        const masteryScore = Math.min(100, Math.round((avgStage / 6) * 70 + volumeBoost + 12));
        const dueCount = matched.filter(c => c.due && c.status === 'learning').length;
        const heatScore = Math.min(100, Math.round((dueCount / matched.length) * 75 + 22));
        masteryValues.push(masteryScore);
        dueHeatValues.push(heatScore);
      }
    });

    return {
      indicators: axes.map(a => ({ name: a.name, max: 100 })),
      names: axes.map(a => a.name),
      masteryValues,
      dueHeatValues
    };
  }

  /* 1. 知识图谱雷达图（青色径向渐变填充 + 发光边框 + effectScatter 数据点脉冲） */
  function renderRadarChart() {
    const chart = getChart('chartRadar');
    if (!chart) return;
    const echarts = global.echarts;
    const data = computeRadarData();

    // 青色 → 透明 径向渐变填充
    const cyanRadialFill = new echarts.graphic.RadialGradient(0.5, 0.5, 0.85, [
      { offset: 0, color: 'rgba(0, 240, 255, 0.62)' },
      { offset: 0.55, color: 'rgba(0, 240, 255, 0.24)' },
      { offset: 1, color: 'rgba(0, 240, 255, 0.02)' }
    ]);

    const magentaRadialFill = new echarts.graphic.RadialGradient(0.5, 0.5, 0.85, [
      { offset: 0, color: 'rgba(255, 0, 110, 0.34)' },
      { offset: 0.7, color: 'rgba(168, 85, 247, 0.12)' },
      { offset: 1, color: 'rgba(255, 0, 110, 0.01)' }
    ]);

    // 将雷达图 6 个数据顶点映射至同中心同起始角度（90°, 逆时针）的极坐标，叠加脉冲散点
    const pulsePoints = data.masteryValues.map((val, idx) => [val, idx]);

    chart.setOption({
      animationDuration: 900,
      animationEasing: 'cubicOut',
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(10, 14, 26, 0.92)',
        borderColor: '#00f0ff',
        borderWidth: 1,
        textStyle: { color: '#eaf4ff', fontFamily: 'Share Tech Mono, Rajdhani, sans-serif', fontSize: 12 }
      },
      radar: {
        center: ['50%', '53%'],
        radius: '64%',
        startAngle: 90,
        splitNumber: 4,
        shape: 'polygon',
        indicator: data.indicators,
        axisName: {
          color: '#9cb3d6',
          fontSize: 11.5,
          fontFamily: 'Rajdhani, PingFang SC, sans-serif',
          fontWeight: 600
        },
        splitLine: { lineStyle: { color: ['rgba(0, 240, 255, 0.12)', 'rgba(0, 240, 255, 0.18)', 'rgba(139, 92, 246, 0.2)', 'rgba(0, 240, 255, 0.28)'] } },
        splitArea: { areaStyle: { color: ['rgba(0, 240, 255, 0.03)', 'rgba(13, 19, 38, 0.2)'] } },
        axisLine: { lineStyle: { color: 'rgba(0, 240, 255, 0.25)' } }
      },
      polar: {
        center: ['50%', '53%'],
        radius: '64%'
      },
      angleAxis: {
        type: 'category',
        data: data.names,
        startAngle: 90,
        clockwise: false,
        show: false
      },
      radiusAxis: {
        min: 0,
        max: 100,
        show: false
      },
      series: [
        {
          name: '认知态势雷达',
          type: 'radar',
          symbol: 'circle',
          symbolSize: 6,
          data: [
            {
              value: data.masteryValues,
              name: '知识掌握深度',
              lineStyle: {
                color: '#00f0ff',
                width: 2.4,
                shadowBlur: 14,
                shadowColor: '#00f0ff'
              },
              itemStyle: {
                color: '#00f0ff',
                borderColor: '#ffffff',
                borderWidth: 1.5,
                shadowBlur: 10,
                shadowColor: '#00f0ff'
              },
              areaStyle: { color: cyanRadialFill }
            },
            {
              value: data.dueHeatValues,
              name: '待复习热度',
              lineStyle: {
                color: '#ff006e',
                width: 1.8,
                type: 'dashed',
                shadowBlur: 10,
                shadowColor: '#ff006e'
              },
              itemStyle: { color: '#ff006e' },
              areaStyle: { color: magentaRadialFill }
            }
          ]
        },
        {
          // 顶点脉冲涟漪层（data point pulse animation）
          name: '脉冲焦点',
          type: 'effectScatter',
          coordinateSystem: 'polar',
          zlevel: 2,
          rippleEffect: {
            period: 2.6,
            scale: 4.4,
            brushType: 'stroke'
          },
          symbolSize: 7,
          itemStyle: {
            color: '#00f0ff',
            shadowBlur: 14,
            shadowColor: '#00f0ff'
          },
          tooltip: { show: false },
          data: pulsePoints
        }
      ]
    }, true);
  }

  /* 2. AI 内容价值分流环形图 */
  function renderMixChart() {
    const chart = getChart('chartMix');
    if (!chart) return;
    const db = getDB();
    const caps = (db && Array.isArray(db.captures)) ? db.captures : [];

    const analyzed = caps.filter(c => c.status === 'analyzed').length;
    const awaiting = caps.filter(c => c.status === 'awaiting').length;
    const restricted = caps.filter(c => c.status === 'restricted' || c.status === 'failed' || c.status === 'processing').length;
    const dropped = caps.filter(c => c.status === 'dropped').length;

    const totalTag = document.getElementById('mixTotalTag');
    if (totalTag) totalTag.textContent = caps.length + ' ITEMS';

    chart.setOption({
      animationDuration: 850,
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(10, 14, 26, 0.92)',
        borderColor: '#ff006e',
        borderWidth: 1,
        textStyle: { color: '#eaf4ff', fontSize: 12 }
      },
      legend: {
        orient: 'vertical',
        right: 4,
        top: 'middle',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: '#9cb3d6', fontSize: 11.5, fontFamily: 'Rajdhani, PingFang SC, sans-serif' }
      },
      series: [{
        name: '收藏价值分流',
        type: 'pie',
        radius: ['52%', '76%'],
        center: ['33%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: {
          borderRadius: 5,
          borderColor: '#0a0e1a',
          borderWidth: 2,
          shadowBlur: 12,
          shadowColor: 'rgba(0, 240, 255, 0.25)'
        },
        label: {
          show: true,
          position: 'center',
          formatter: () => '{n|' + caps.length + '}\n{t|CAPTURES}',
          rich: {
            n: { fontSize: 22, fontWeight: 700, fontFamily: 'Share Tech Mono, monospace', color: '#ffffff', lineHeight: 24 },
            t: { fontSize: 9.5, fontFamily: 'Orbitron, sans-serif', color: '#00f0ff', letterSpacing: 1 }
          }
        },
        labelLine: { show: false },
        data: [
          { value: analyzed, name: '高价值转化', itemStyle: { color: '#00f0ff' } },
          { value: awaiting, name: '低价值待审', itemStyle: { color: '#ff006e' } },
          { value: restricted, name: '受限/处理中', itemStyle: { color: '#a855f7' } },
          { value: dropped, name: '回收站归档', itemStyle: { color: '#475569' } }
        ]
      }]
    }, true);
  }

  /* 3. 艾宾浩斯遗忘曲线与间隔分布图 */
  function renderCurveChart() {
    const chart = getChart('chartCurve');
    if (!chart) return;
    const echarts = global.echarts;
    const db = getDB();
    const cards = (db && Array.isArray(db.cards)) ? db.cards : [];

    const labels = ['D0', 'D1', 'D3', 'D7', 'D14', 'D30', '巩固'];
    const counts = [0, 0, 0, 0, 0, 0, 0];
    cards.forEach(c => {
      if (c.status === 'mastered' || c.stage >= 6) counts[6] += 1;
      else if (c.status !== 'archived') {
        const s = Math.max(0, Math.min(5, Number(c.stage) || 0));
        counts[s] += 1;
      }
    });

    // 艾宾浩斯理论强化留存趋势 (%)
    const retention = [54, 68, 77, 84, 90, 95, 99];

    chart.setOption({
      animationDuration: 900,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(10, 14, 26, 0.92)',
        borderColor: '#00f0ff',
        borderWidth: 1,
        textStyle: { color: '#eaf4ff', fontSize: 12 }
      },
      grid: { left: 28, right: 34, top: 22, bottom: 26 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: 'rgba(0, 240, 255, 0.25)' } },
        axisLabel: { color: '#9cb3d6', fontSize: 11, fontFamily: 'Share Tech Mono, monospace' }
      },
      yAxis: [
        {
          type: 'value',
          minInterval: 1,
          splitLine: { lineStyle: { color: 'rgba(120, 160, 255, 0.1)', type: 'dashed' } },
          axisLabel: { color: '#647aa3', fontSize: 10.5, fontFamily: 'Share Tech Mono, monospace' }
        },
        {
          type: 'value',
          min: 40,
          max: 100,
          splitLine: { show: false },
          axisLabel: { color: '#ff69a8', fontSize: 10, formatter: '{value}%', fontFamily: 'Share Tech Mono, monospace' }
        }
      ],
      series: [
        {
          name: '卡片数',
          type: 'bar',
          barWidth: '42%',
          itemStyle: {
            borderRadius: [5, 5, 0, 0],
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#00f0ff' },
              { offset: 0.65, color: '#6d5dfc' },
              { offset: 1, color: 'rgba(139, 92, 246, 0.25)' }
            ]),
            shadowBlur: 12,
            shadowColor: 'rgba(0, 240, 255, 0.35)'
          },
          data: counts
        },
        {
          name: '记忆留存率',
          type: 'line',
          yAxisIndex: 1,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: {
            color: '#ff006e',
            width: 2.2,
            shadowBlur: 12,
            shadowColor: '#ff006e'
          },
          itemStyle: {
            color: '#ff006e',
            borderColor: '#ffffff',
            borderWidth: 1.5
          },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(255, 0, 110, 0.26)' },
              { offset: 1, color: 'rgba(255, 0, 110, 0)' }
            ])
          },
          data: retention
        }
      ]
    }, true);
  }

  /* 4. 更新左右栏数字指标（驱动 GSAP Count-Up）+ 今日队列 + 实时脉搏流 */
  function syncTelemetry() {
    const db = getDB();
    if (!db) return;
    const dueCards = db.dueCards();
    const pendingCaps = db.pendingCaptures();
    const cards = db.cards || [];
    const caps = db.captures || [];
    const activeCaps = caps.filter(c => c.status !== 'dropped');
    const analyzedCaps = activeCaps.filter(c => c.status === 'analyzed');
    const masteredCount = cards.filter(c => c.status === 'mastered').length;
    const convRate = activeCaps.length ? Math.round((analyzedCaps.length / activeCaps.length) * 100) : 0;

    const setMetric = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.setAttribute('data-countup', String(val));
    };

    setMetric('kpiDue', dueCards.length);
    setMetric('kpiPending', pendingCaps.length);
    setMetric('kpiCards', cards.length);
    setMetric('kpiRate', convRate);

    const mSub = document.getElementById('kpiMasteredSub');
    if (mSub) mSub.textContent = '已巩固 ' + masteredCount + ' 张';
    const cSub = document.getElementById('kpiCapSub');
    if (cSub) cSub.textContent = analyzedCaps.length + ' / ' + activeCaps.length + ' 条已转化';

    const streakB = document.querySelector('#hudStreak b');
    if (streakB) streakB.setAttribute('data-countup', String((db.profile && db.profile.streakDays) || 0));

    // 右栏：今日待复习快捷调度舱（复用原有 openCard 弹窗交互）
    const qList = document.getElementById('quickDueList');
    if (qList) {
      if (!dueCards.length) {
        qList.innerHTML = '<div class="hint-line">今日队列已清空 · 下批卡片将在次日到期</div>';
      } else {
        qList.innerHTML = dueCards.slice(0, 3).map(c => {
          const st = (typeof STAGE_SHORT !== 'undefined' && STAGE_SHORT[c.stage]) ? STAGE_SHORT[c.stage] : 'D0';
          const title = typeof esc === 'function' ? esc(c.title) : c.title;
          return '<button class="quick-due-item" data-act="openCard" data-id="' + c.id + '">' +
            '<span class="qd-stage">' + st + '</span>' +
            '<span class="qd-title">' + title + '</span>' +
          '</button>';
        }).join('') +
        (dueCards.length > 3 ? '<div class="hint-line">另有 ' + (dueCards.length - 3) + ' 张待复习卡排队中</div>' : '');
      }
    }

    // 右栏：实时事件脉搏流（由真实 DB.captures 生成，点击直达分析报告）
    const feed = document.getElementById('telemetryFeed');
    if (feed) {
      const recent = activeCaps.slice(0, 5);
      feed.innerHTML = recent.map(c => {
        const cls = c.status === 'analyzed' ? 'ok' : (c.status === 'awaiting' || c.status === 'failed' || c.status === 'restricted') ? 'warn' : '';
        const tag = c.status === 'analyzed' ? '沉淀卡片' : c.status === 'awaiting' ? '待裁决' : c.status === 'processing' ? '分析中' : '受限/异常';
        const title = typeof esc === 'function' ? esc(c.title) : c.title;
        return '<div class="feed-row ' + cls + '" data-act="viewReport" data-id="' + c.id + '" style="cursor:pointer">' +
          '<span class="feed-time">' + (typeof esc === 'function' ? esc(c.collectedAt || '刚刚') : c.collectedAt) + '</span>' +
          '<div class="feed-msg"><b>[' + tag + ']</b> ' + title + '</div>' +
        '</div>';
      }).join('');
    }

    if (global.ShiyiFX) {
      global.ShiyiFX.animateCounters(document.getElementById('dashLeft'));
      global.ShiyiFX.animateCounters(document.getElementById('hudStreak'));
      global.ShiyiFX.animateCounters(document.getElementById('app'));
    }
  }

  function sync(sameRoute) {
    syncTelemetry();
    renderRadarChart();
    renderMixChart();
    renderCurveChart();
    if (global.ShiyiFX) global.ShiyiFX.animateView(sameRoute);
  }

  global.ShiyiDashboard = { sync };
})(window);

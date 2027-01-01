/* ============================================================
 * 拾忆 · 浏览器数据仓库和首次体验示例
 * 实体：Capture（收藏内容）→ Card（知识卡片）→ 复习计划（内嵌于 Card.stage）
 * Capture.status: processing 处理中 | analyzed 已转化 | awaiting 待确认
 *                 | failed 待重试 | restricted 抓取受限 | dropped 已丢弃
 * Card.status:    learning 学习中 | mastered 已巩固 | archived 已归档
 * Card.stage:     0..5 对应基础间隔 D0/1/3/7/14/30，6 = 已巩固
 * 实际到期日保存在 dueAt，调度规则见 schedule.js。
 * ============================================================ */

const STAGE_LABELS = ['D0 · 今天', 'D1 · 明天', 'D3', 'D7', 'D14', 'D30'];
const STAGE_SHORT  = ['D0', 'D1', 'D3', 'D7', 'D14', 'D30'];
const STAGE_DAYS   = [0, 1, 3, 7, 14, 30];
const DAY_MS       = 86400000;

function startOfTodayMs(offsetDays = 0) {
  const now = new Date();
  // 按当地日历加天，跨夏令时时一天不一定有 24 小时。
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays).getTime();
}
function dateKeyFromOffset(offsetDays) {
  const d = new Date(startOfTodayMs(offsetDays || 0));
  const pad = n => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

const STORE_KEY = 'shiyi-db-v2'; // 沿用原键，旧版用户无需重新导入
const SEED_VERSION = 3;

// 首次试读、原文核对和示例库使用同一篇短文。段落编号与阅读器一致。
const HASH_GOAL = '一致性哈希：A 在 20，B 在 80，新增 C（50）后哪些键需要迁移？为什么？';
const HASH_PARAGRAPHS = [
  '一致性哈希如何减少扩容时的数据迁移？',
  '分布式缓存常用一致性哈希来减少扩容时的数据搬迁，让系统更容易扩展。',
  '在编号 0 到 99 的哈希环上，节点 A 在 20，B 在 80，每个键只存一份，从键的哈希位置起顺时针遇到的第一个节点负责它。',
  '在位置 50 新增节点 C 后，只有哈希位置在 21 到 50 的键需要从 B 迁移到 C，因为它们顺时针先遇到的节点从 B 变成了 C。',
  '位置 20 的键仍归 A，位置 50 的键恰好落在 C 上，位置 51 的键仍归 B。',
  '这段区间占环的三成，但实际搬多少数据取决于键的分布。'
];
const HASH_ARTICLE = HASH_PARAGRAPHS.join('\n');

// 仅用于识别旧备份里未经修改的演示卡，避免把它记成个人学习数据。
const LEGACY_HASH_CARD = {
  title: '一致性哈希如何将节点增减的数据迁移量从「全量」降到「1/N」',
  points: [
    '哈希环：节点与数据映射到同一 [0, 2^32) 环上，顺时针归属第一个节点',
    '节点上下线只影响环上相邻区间的数据，迁移量从全量降为 1/N',
    '虚拟节点（每物理节点 100~200 个）打散热点，解决数据倾斜',
    '代价：全局有序遍历困难，需要额外维护路由表'
  ],
  excerpt: '「仅 1/N 的数据需要迁移」——这是缓冲层、分库分表、CDN 调度共用的同一把钥匙。',
  tags: ['分布式', '后端']
};
function seedDB() {
const data = {
  meta: { idSeq: 100, seedVersion: SEED_VERSION, scheduleMode: 'adaptive' },
  profile: { name: '阿拾', streakDays: 0, lastStudyDate: null },
  reviewLog: [],

  /* ---------------- 收藏内容 ---------------- */
  captures: [
    {
      id: 'cap-01', type: 'text', title: HASH_PARAGRAPHS[0],
      sourceName: '技术文章示例', sourceUrl: null, raw: HASH_ARTICLE, goal: HASH_GOAL,
      collectedAt: '今天 09:12', cover: 'assets/cover-hashring.jpg',
      status: 'analyzed', snapshot: true, offline: true, mode: 'offline',
      verdict: { value: 'worth', contentType: '原文摘录', reason: '示例原句，可回到原文核对。' },
      cardId: 'card-01',
      blocks: HASH_PARAGRAPHS.map((text, i) => ({ id: 'b' + (i + 1), text })),
      evidence: [3, 2, 4].map((i, j) => ({ point: j + 1, blockId: 'b' + (i + 1), quote: HASH_PARAGRAPHS[i] })),
      scope: { readBlocks: HASH_PARAGRAPHS.length, totalBlocks: HASH_PARAGRAPHS.length,
        readChars: HASH_PARAGRAPHS.join('').length, coverage: 'full' }
    },
    {
      id: 'cap-02', type: 'link',
      title: '震惊！99% 的人都不知道的效率神器',
      sourceName: '效率工具铺', sourceUrl: 'https://mp.weixin.qq.com/s/abc123',
      collectedAt: '今天 10:47', cover: null,
      status: 'awaiting', snapshot: true,
      verdict: { value: 'not', contentType: '营销推广',
        reason: '全文围绕一款课程的限时优惠展开，缺乏可提炼的方法或事实，核心诉求是引导购买。' },
      cardId: null
    },
    {
      id: 'cap-03', type: 'text',
      title: '检索练习：为什么「测试自己」比「重复阅读」更有效',
      sourceName: '粘贴文本', sourceUrl: null,
      collectedAt: '昨天 21:30', cover: 'assets/cover-memory.jpg',
      status: 'analyzed', snapshot: true,
      verdict: { value: 'worth', contentType: '研究解读',
        reason: '引用了认知科学领域的对照实验数据，结论可直接用于改进学习方法，信息密度高。' },
      cardId: 'card-02',
      raw: '2011 年，Karpicke 与 Blunt 在《Science》上发表了一组对照实验：把大学生分成两组学习同一段科普材料，一组反复阅读（repeated reading），一组做检索练习（retrieval practice，即不看原文主动回忆作答）。一周后的测试中，检索练习组的平均保持率比反复阅读组高出约 50%。\n\n为什么「测试自己」这么有效？核心机制是「必要难度」（desirable difficulty）：回忆是一个重建记忆痕迹的过程，每次主动提取都会强化提取路径；而重读产生的是流利感错觉——文字越看越眼熟，大脑误以为已经掌握，实际上只是识别（recognition）变强，提取（recall）并没有变强。\n\n研究者还测了另一个变量：画概念图（concept mapping）。结果出乎意料，画概念图组的表现甚至不如反复阅读组——因为学生在看原文的基础上整理图示，全程没有离开材料，检索没有真正发生。关键不在于工具形式，而在于有没有「离开原文主动回忆」这个动作。\n\n实验的适用边界也很明确：材料是事实性较强的科普段落；延迟测试间隔一周；被试缺乏相关背景知识。对复杂程序性技能（如编程）的迁移效果，文中并未验证，不应过度外推。\n\n落地建议：把复习题安排在学习当天、隔天、一周后各做一轮；题目要逼自己「写出答案」而不是「看着选项觉得眼熟」；答错的题目不要沮丧——错误暴露恰恰说明检索发生了，修正它的收益最大。',
      blocks: [
        { id: 'b1', text: '2011 年，Karpicke 与 Blunt 在《Science》上发表了一组对照实验：把大学生分成两组学习同一段科普材料，一组反复阅读（repeated reading），一组做检索练习（retrieval practice，即不看原文主动回忆作答）。一周后的测试中，检索练习组的平均保持率比反复阅读组高出约 50%。' },
        { id: 'b2', text: '为什么「测试自己」这么有效？核心机制是「必要难度」（desirable difficulty）：回忆是一个重建记忆痕迹的过程，每次主动提取都会强化提取路径；而重读产生的是流利感错觉——文字越看越眼熟，大脑误以为已经掌握，实际上只是识别（recognition）变强，提取（recall）并没有变强。' },
        { id: 'b3', text: '研究者还测了另一个变量：画概念图（concept mapping）。结果出乎意料，画概念图组的表现甚至不如反复阅读组——因为学生在看原文的基础上整理图示，全程没有离开材料，检索没有真正发生。关键不在于工具形式，而在于有没有「离开原文主动回忆」这个动作。' },
        { id: 'b4', text: '实验的适用边界也很明确：材料是事实性较强的科普段落；延迟测试间隔一周；被试缺乏相关背景知识。对复杂程序性技能（如编程）的迁移效果，文中并未验证，不应过度外推。' },
        { id: 'b5', text: '落地建议：把复习题安排在学习当天、隔天、一周后各做一轮；题目要逼自己「写出答案」而不是「看着选项觉得眼熟」；答错的题目不要沮丧——错误暴露恰恰说明检索发生了，修正它的收益最大。' }
      ]
    },
    {
      /* 演示示例：没营养的文章被 AI 检测为「不推荐阅读」，进入待确认（取代旧的抓取失败示例） */
      id: 'cap-04', type: 'text',
      title: 'AI 时代你必须养成的十个习惯',
      sourceName: '粘贴文本', sourceUrl: null,
      collectedAt: '昨天 20:15', cover: null,
      status: 'awaiting', snapshot: false,
      verdict: { value: 'not', contentType: 'AI 水文',
        reason: '全文为 AI 生成的泛化清单，无具体案例、数据或个人经验，信息密度低，要点彼此重复。' },
      cardId: null
    },
    {
      id: 'cap-05', type: 'link',
      title: '万字长文：Netflix 微服务演进史（付费专栏）',
      sourceName: 'InfoQ 付费专栏', sourceUrl: 'https://www.infoq.example.com/paid/netflix-history',
      collectedAt: '昨天 11:20', cover: null,
      status: 'restricted', snapshot: false,
      verdict: null, cardId: null
    },
    {
      id: 'cap-06', type: 'link',
      title: '我把「复习」搬进了每天通勤的 40 分钟里',
      sourceName: '小红书 · 一颗计划表', sourceUrl: 'https://www.xiaohongshu.example.com/explore/6f2a',
      collectedAt: '今天 08:40', cover: 'assets/cover-desk.jpg',
      status: 'analyzed', snapshot: true,
      verdict: { value: 'worth', contentType: '经验分享',
        reason: '来自真实使用者的完整方法复盘，含可复制的执行步骤与踩坑总结，有个人实践细节支撑。' },
      cardId: 'card-09',
      blocks: [
        { id: 'b1', text: '我通勤单程 40 分钟，地铁上人挤人，掏手机打字不现实。试过听课、试过播客，最后发现最合适的是「只动眼睛和脑子」的复习：打开拾忆的今日复习队列，看卡面回忆答案，心里默答一遍再翻面核对。' },
        { id: 'b2', text: '第一个踩过的坑是队列太长。有一阵到期卡片堆到 30 多张，一节车厢晃 40 分钟根本过不完，后半程就开始敷衍乱翻。后来我给自己定了硬规则：队列超过 15 张就顺延一部分，宁可少复习，也不在晃动的车厢里假装努力。' },
        { id: 'b3', text: '第二个坑是「模糊」卡片的处理。以前模糊的卡我会安慰自己「下次注意」，结果它永远模糊。现在模糊的卡片我会单独标记，周末固定花半小时做二次加工：把要点改写成我自己的话，补一个我生活里的例子。改写过的卡片下次几乎都记得住。' },
        { id: 'b4', text: '最反直觉的发现是打卡心态。我曾经因为漏了一天就整轮重头再来，结果中断率越来越高。后来改成「顺延制」：漏掉的卡片顺延到下一次通勤，连续记录不清零。中断率从每月三四次降到基本没有——规则简单到不会中途放弃，「记住」就前进一天，「模糊」就原地停一天，「忘记」就回到当天。' },
        { id: 'b5', text: '一个月下来的效果：14 张卡里 9 张进入稳定巩固状态，剩下 5 张是本来就偏难的。通勤 40 分钟从刷短视频变成复习，最大的收益其实不是记住了多少卡，而是「学习这件事不再需要专门腾时间」——它就发生在每天的缝隙里。' }
      ],
      scenario: {
        value: 'worth', contentType: '经验分享',
        reason: '来自真实使用者的完整方法复盘，含可复制的执行步骤与踩坑总结，有个人实践细节支撑。',
        title: '把复习搬进通勤的 40 分钟：一套可复制的碎片时间学习法',
        points: [
          '把「待复习卡片」绑定到固定通勤时段，用场景触发代替意志力',
          '复习队列控制在 15 张以内，超出的顺延，避免当日过载',
          '「模糊」的卡片单独标记，周末集中做一次二次加工（改写要点）',
          '连续打卡不是目的：漏掉一天后允许「顺延」而非重新开始，中断率反而下降'
        ],
        excerpt: '「记住」就前进一天，「模糊」就原地停一天，「忘记」就回到当天——规则简单到不会中途放弃。'
      }
    }
  ],

  /* ---------------- 知识卡片 ---------------- */
  cards: [
    {
      id: 'card-01', captureId: 'cap-01',
      title: HASH_GOAL, points: [3, 2, 4].map(i => HASH_PARAGRAPHS[i]),
      excerpt: HASH_PARAGRAPHS[3], excerptVerbatim: true, offline: true,
      sourceName: '技术文章示例', sourceUrl: null,
      tags: ['分布式', '后端'], status: 'learning', stage: 2,
      reviews: 2, due: true, shared: false, cover: 'assets/cover-hashring.jpg',
      createdAt: '今天 09:12'
    },
    {
      id: 'card-02', captureId: 'cap-03',
      title: '检索练习为什么比重复阅读更能形成长期记忆',
      points: [
        '「提取」本身就是一次记忆强化，效果远优于再次输入',
        '对照实验：测试组的周后留存率约为重复阅读组的 2 倍',
        '提取难度越高（合上书回忆 vs 看着笔记读），记忆增益越大',
        '落地形式：自问自答、空白页默写、间隔重复测试'
      ],
      excerpt: 'R = Retrieval。记忆的强度不取决于输入次数，而取决于提取次数。',
      sourceName: '粘贴文本', sourceUrl: null,
      tags: ['认知科学', '学习方法'], status: 'learning', stage: 0,
      reviews: 0, due: true, shared: false, cover: 'assets/cover-memory.jpg',
      createdAt: '昨天 21:30'
    },
    {
      id: 'card-03', captureId: null,
      title: '费曼技巧的完整闭环：以教代学，暴露理解缺口',
      points: [
        '第一步：用一张白纸把概念讲给「想象中的外行」听',
        '卡壳的地方 = 理解缺口，回到原始材料定点补齐',
        '简化与类比是检验：说不出类比，说明只背住了术语',
        '完整闭环：讲授 → 缺口 → 回源 → 再简化'
      ],
      excerpt: '如果你不能用简单的语言解释它，说明你还没有真正理解它。',
      sourceName: '收藏补充', sourceUrl: null,
      tags: ['学习方法'], status: 'learning', stage: 3,
      reviews: 3, due: true, shared: false, cover: 'assets/cover-desk.jpg',
      createdAt: '3 天前'
    },
    {
      id: 'card-04', captureId: null,
      title: 'TCP 三次握手：每一步各自确认了什么',
      points: [
        'SYN：客户端确认「自己能发」，等待对方确认收',
        'SYN + ACK：服务端确认「自己能收也能发」',
        'ACK：客户端确认「服务端能收能发」，双方信道全部打通',
        '为什么要三次而不是两次：防止历史失效连接请求突然到达造成资源浪费'
      ],
      excerpt: '两次握手的缺陷：服务端无法确认「自己发的包对方收到了」。',
      sourceName: '面试八股文合集', sourceUrl: null,
      tags: ['网络', '后端'], status: 'learning', stage: 4,
      reviews: 4, due: false, dueAt: startOfTodayMs(1), nextLabel: '明天到期', shared: false, cover: null,
      createdAt: '5 天前'
    },
    {
      id: 'card-05', captureId: null,
      title: '番茄工作法的实证边界：它对哪类任务有效',
      points: [
        '对启动困难型任务有效：25 分钟承诺降低了进入门槛',
        '对深度创作型任务有干扰：固定中断会打断心流',
        '改进变体：以「任务块」为单位，番茄钟只做提醒不做强制中断',
        '关键不是 25 分钟，而是「开始」与「记录」两个动作'
      ],
      excerpt: '番茄钟的本质是一个「启动装置」，而不是计时器。',
      sourceName: '效率手册', sourceUrl: null,
      tags: ['效率方法'], status: 'mastered', stage: 6,
      reviews: 6, due: false, shared: false, cover: null,
      createdAt: '2 周前'
    },
    {
      id: 'card-06', captureId: null,
      title: '二叉树的四种遍历：一个统一递归框架',
      points: [
        '前/中/后序只是「访问根」的时机不同：前-根、中-根、后-根',
        '统一框架：递归函数里三个位置放 print，即为三种遍历',
        '迭代实现统一用栈，中序需要「一路向左压栈」',
        '层序是 BFS，用队列而非栈'
      ],
      excerpt: '别背三种遍历，记住「根在哪个位置被访问」就够了。',
      sourceName: '算法图解', sourceUrl: null,
      tags: ['算法'], status: 'archived', stage: 1,
      reviews: 1, due: false, shared: false, cover: null,
      createdAt: '1 周前'
    },
    {
      id: 'card-07', captureId: null,
      title: '间隔重复的实证效果：复习间隔应该如何递增',
      points: [
        '遗忘在最初 24 小时内最快，首次复习应安排在 1 天内',
        '间隔按 1 → 3 → 7 → 14 → 30 天递增，复习次数最少、留存最高',
        '每次成功提取都会拉长下一次的「遗忘临界点」',
        '「模糊」比「忘记」更适合安排在间隔中段，反馈信息更细'
      ],
      excerpt: '复习不是重复输入，而是在遗忘临界点附近的一次精准提取。',
      sourceName: '认知科学笔记', sourceUrl: null,
      tags: ['认知科学', '学习方法'], status: 'learning', stage: 1,
      reviews: 1, due: true, shared: false, cover: 'assets/cover-memory.jpg',
      createdAt: '昨天 08:00'
    },
    {
      id: 'card-08', captureId: null,
      title: '复利思维的三个被误解的边界条件',
      points: [
        '复利成立的前提是「本金不回撤」：中断一次即按新起点计算',
        '个人成长中的复利来自可积累的资产（技能/信誉），而非重复劳动',
        '收益率比本金重要：选「坡道长」的领域比「起点高」更重要',
        '时间维度上，复利曲线前期平坦——大多数放弃发生在拐点之前'
      ],
      excerpt: '复利的前半段是「看不到的」，这正是它被低估的原因。',
      sourceName: '思维模型集', sourceUrl: null,
      tags: ['思维模型'], status: 'learning', stage: 5,
      reviews: 5, due: false, dueAt: startOfTodayMs(3), nextLabel: '3 天后到期', shared: false, cover: null,
      createdAt: '2 周前'
    },
    {
      id: 'card-09', captureId: 'cap-06',
      title: '把复习搬进通勤的 40 分钟：一套可复制的碎片时间学习法',
      points: [
        '把「待复习卡片」绑定到固定通勤时段，用场景触发代替意志力',
        '复习队列控制在 15 张以内，超出的顺延，避免当日过载',
        '「模糊」的卡片单独标记，周末集中做一次二次加工（改写要点）',
        '连续打卡不是目的：漏掉一天后允许「顺延」而非重新开始，中断率反而下降'
      ],
      excerpt: '「记住」就前进一天，「模糊」就原地停一天，「忘记」就回到当天——规则简单到不会中途放弃。',
      sourceName: '小红书 · 一颗计划表', sourceUrl: 'https://www.xiaohongshu.example.com/explore/6f2a',
      tags: ['经验分享'], status: 'learning', stage: 0,
      reviews: 0, due: true, shared: false, cover: 'assets/cover-desk.jpg',
      createdAt: '今天 08:40'
    }
  ],

  /* 用户提交新内容时的 canned 分析结果（仅作旧数据兼容，正式链路不再使用演示兜底） */
  canned: {
    lowA: {
      value: 'not', contentType: 'AI 水文',
      reason: '全文为 AI 生成的泛化清单，无具体案例、数据或个人经验，信息密度低，要点彼此重复。',
      title: 'AI 时代你必须养成的十个习惯',
      points: [], excerpt: ''
    },
    lowB: {
      value: 'not', contentType: '营销推广',
      reason: '核心诉求是引导购买付费课程，正文为卖点罗列，缺乏可提炼的方法或事实。',
      title: '这篇公众号文章里藏着一个「限时优惠」',
      points: [], excerpt: ''
    },
    highA: {
      value: 'worth', contentType: '研究解读',
      reason: '引用认知科学对照实验数据，结论可直接用于改进学习与工作方式，信息密度高。',
      title: '为什么「收藏了」不等于「学会了」：检索练习的实证研究',
      points: [
        '「提取」（合上书回忆）本身是一次记忆强化，效果优于重复输入',
        '对照实验：测试组一周后留存率约为重复阅读组的 2 倍',
        '提取难度越高，记忆增益越大——难度是特性而非缺陷',
        '落地：自问自答、空白页默写、在遗忘临界点安排复习'
      ],
      excerpt: '记忆强度不取决于输入次数，而取决于提取次数。'
    },
    highB: {
      value: 'worth', contentType: '方法论',
      reason: '给出了完整可执行的方法闭环与反例边界，属于高信息密度的实践内容。',
      title: '费曼技巧不是「讲一遍」：完整闭环的四个步骤',
      points: [
        '讲授：用一张白纸把概念讲给「想象中的外行」',
        '暴露：卡壳处即理解缺口，逐一记录',
        '回源：只针对缺口回到原始材料定点补齐',
        '简化：能产出类比才算真正理解'
      ],
      excerpt: '说不出类比，说明只背住了术语。'
    }
  }
};
for (const row of [...data.captures, ...data.cards]) row.demo = true;
return data;
}

/* 新用户从空白档案开始，示例由用户主动载入。演示标记独立于 realAI，离线创建的笔记也属于个人内容。 */
const DB = (() => {
  const ROUND = 'shiyi-review-v1';
  const CHATS = 'shiyi-tb-chat-v1';
  const seed = seedDB();
  const json = JSON.stringify;
  const clone = value => JSON.parse(json(value));
  const indexed = items => new Map(items.map(x => [x.id, x]));
  function emptyData() {
    return { profile: { ...seed.profile }, meta: { ...seed.meta }, cards: [], captures: [], reviewLog: [] };
  }
  const sampleCaps = indexed(seed.captures);
  const sampleCards = indexed(seed.cards);
  const db = { storageError: '' };
  let baseline = null;
  let blocked = false;
  let unsavedInitial = null;

  function storageFailure(error) {
    db.storageError = blocked
      ? '原存档无法读取，已暂停覆盖。请检查浏览器存储权限或从备份恢复。'
      : '本地保存失败，修改可能在刷新后丢失。请立即导出备份，检查存储空间和浏览器权限。';
    if (typeof CustomEvent === 'function' && window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('shiyi-storage-error', { detail: db.storageError }));
    }
    return new Error(db.storageError, { cause: error });
  }
  db.noteStorageFailure = storageFailure;

  function nonce() {
    if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }
  // 序号只用于排序提示，唯一性不依赖两个标签对 localStorage 做原子自增。
  db.nextId = function (prefix) {
    this.meta.idSeq += 1;
    return prefix + '-' + this.meta.idSeq + '-' + nonce();
  };

  function markOwnership(data) {
    const demoCaps = new Set();
    for (const c of data.captures) {
      const original = sampleCaps.get(c.id);
      if (c.demo == null) c.demo = !!original && (original.title === c.title ||
        (c.id === 'cap-01' && c.title === '深入浅出一致性哈希：为什么仅 1/N 的数据需要迁移'));
      if (c.replenished || (original && c.raw && c.raw !== original.raw)) c.demo = false;
      if (c.demo) demoCaps.add(c.id);
    }
    for (const c of data.cards) {
      const original = c.id === 'card-01' && c.title === LEGACY_HASH_CARD.title
        ? LEGACY_HASH_CARD : sampleCards.get(c.id);
      if (c.demo == null) c.demo = !!original || demoCaps.has(c.captureId);
      // 用户改写过的内置笔记属于个人内容，移除示例时不可删除。
      if (c.demo && (c.memo || (original && ['title', 'points', 'tags', 'excerpt'].some(k => json(c[k]) !== json(original[k]))))) {
        c.demo = false;
      }
    }
  }

  function normalize(src) {
    const invalid = name => { throw new Error('备份格式无效，请检查' + name); };
    if (!src || !Array.isArray(src.captures) || !Array.isArray(src.cards)) invalid('收藏和卡片列表');
    const rows = { captures: src.captures, cards: src.cards, reviewLog: src.reviewLog ?? [] };
    const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id);
    const strings = a => Array.isArray(a) && a.every(x => typeof x === 'string');
    for (const [key, list] of Object.entries(rows)) {
      const seen = new Set();
      if (!Array.isArray(list)) invalid(key);
      for (const row of list) {
        if (!row || !validId(row.id) || seen.has(row.id)) invalid(key + ' 的编号或重复项');
        seen.add(row.id);
        if (key === 'reviewLog') {
          if (!validId(row.cardId) || !['good','vague','forgot'].includes(row.feedback) ||
              !Number.isFinite(row.at) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) invalid('复习记录');
          continue;
        }
        if (typeof row.title !== 'string' || (row.sourceUrl && !/^https?:\/\//i.test(row.sourceUrl))) invalid('标题或来源链接');
        if (key === 'cards') {
          if (!['learning','mastered','archived'].includes(row.status) || !strings(row.points) ||
              !strings(row.tags) || !Number.isInteger(row.stage) || row.stage < 0 || row.stage > 6) invalid('知识卡片');
          if (row.status === 'mastered') row.stage = 6;
          if (row.stage === 6 && row.status === 'learning') row.status = 'mastered';
          if (!Number.isSafeInteger(row.reviews) || row.reviews < 0) row.reviews = 0;
        } else if (row.blocks != null && (!Array.isArray(row.blocks) ||
                   row.blocks.some(b => !b || !validId(b.id) || typeof b.text !== 'string'))) invalid('原文快照');
      }
    }
    const meta = { ...src.meta, seedVersion: SEED_VERSION };
    if (!Number.isSafeInteger(meta.idSeq) || meta.idSeq < 0) meta.idSeq = 100;
    if (!['fixed','adaptive'].includes(meta.scheduleMode)) {
      // 旧用户延续原来的固定间隔，切换模式只会影响下次作答。
      meta.scheduleMode = 'fixed';
    }
    const profile = { ...src.profile };
    if (typeof profile.name !== 'string') profile.name = '阿拾';
    const d = { ...rows, profile, meta };
    markOwnership(d);
    return d;
  }

  function payload() {
    const { profile, meta, cards, captures, reviewLog } = db;
    return { profile, meta, cards, captures, reviewLog };
  }

  // 仅根据确有记录的个人学习日期计算连续天数。旧版预置的连续天数不作历史证据。
  function updateStreak() {
    const dates = new Set(db.reviewLog.filter(e => !e.demo).map(e => e.date));
    const offset = dates.has(dateKeyFromOffset(0)) ? 0 : -1;
    let n = 0;
    while (dates.has(dateKeyFromOffset(offset - n))) n++;
    db.profile.streakDays = n;
    db.profile.lastStudyDate = n ? dateKeyFromOffset(offset) : null;
  }
  db.recordStudyDay = updateStreak;

  function load() {
    let data;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const old = raw == null ? localStorage.getItem('shiyi-db-v1') : null;
      data = raw == null && old == null ? emptyData() : normalize(JSON.parse(raw ?? old));
      baseline = raw;
    } catch (e) {
      // 即使 JSON 损坏也绝不以示例覆盖原件。
      blocked = true;
      storageFailure(e);
      data = emptyData();
    }
    Object.assign(db, data);
    updateStreak();
    if (!blocked && (baseline == null || JSON.parse(baseline).meta?.seedVersion !== SEED_VERSION)) {
      try {
        const raw = json(payload());
        localStorage.setItem(STORE_KEY, raw);
        baseline = raw;
      } catch (e) { unsavedInitial = json(payload()); storageFailure(e); }
    }
  }
  load();

  // 三方合并：以最后一次读到的磁盘版本为基线。任一方已删除的旧 ID 都不能再被旧标签写回。
  // 保留本地对象引用，避免异步分析完成时把结果写到已从数组中换掉的对象上。
  function mergeRows(previous, local, remote) {
    const base = indexed(previous);
    const disk = indexed(remote);
    const result = [];
    for (const row of local) {
      const before = base.get(row.id);
      const other = disk.get(row.id);
      disk.delete(row.id);
      if (!other && before) continue;
      if (other && before && json(other) !== json(before)) {
        for (const field of new Set([...Object.keys(before), ...Object.keys(other)])) {
          if (json(row[field]) !== json(before[field])) continue;
          if (Object.hasOwn(other, field)) row[field] = other[field];
          else delete row[field];
        }
      }
      result.push(row);
    }
    for (const row of disk.values()) if (!base.has(row.id)) result.push(row);
    return result;
  }

  db.sync = function () {
    if (blocked) return false;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw === baseline) return false;
      if (raw == null) {
        blocked = true; // 另一标签清空了整库，不允许旧页自动重建。
        throw new Error('存档已移除，请刷新');
      }
      const remote = normalize(JSON.parse(raw));
      const old = baseline ? JSON.parse(baseline) : { meta: {}, cards: [], captures: [], reviewLog: [] };
      if (old.meta.datasetId !== remote.meta.datasetId) {
        // 另一标签刚执行了明确的备份恢复。
        Object.assign(db, remote);
      } else {
        for (const key of ['cards','captures','reviewLog']) db[key] = mergeRows(old[key] || [], db[key], remote[key]);
        db.reviewLog.sort((a,b) => a.at - b.at);
        const pending = Math.max(0, db.meta.idSeq - (old.meta.idSeq || 100));
        db.meta.idSeq = Math.max(db.meta.idSeq, remote.meta.idSeq + pending);
        if (old.meta.scheduleMode === db.meta.scheduleMode) db.meta.scheduleMode = remote.meta.scheduleMode;
        if (old.profile?.name === db.profile.name) db.profile.name = remote.profile.name;
      }
      baseline = raw;
      updateStreak();
      return true;
    } catch (e) {
      blocked = true;
      storageFailure(e);
      return false;
    }
  };

  db.save = function () {
    this.sync();
    markOwnership(db);
    if (blocked) return false;
    try {
      const raw = json(payload());
      localStorage.setItem(STORE_KEY, raw);
      baseline = raw;
      db.storageError = '';
      return true;
    } catch (e) {
      storageFailure(e);
      return false;
    }
  };

  // 只回滚本次修改的行。以 save 合并后的磁盘基线为准，保留其他标签的新数据、
  // 正在异步分析的对象引用，以及首次迁移因空间不足而尚未写入的旧库内容。
  db.commit = function ({ card, cap, deleting = false }) {
    if (db.save()) {
      if ((card && !deleting && !db.cards.includes(card)) || (cap && !db.captures.includes(cap))) {
        throw new Error('内容已在其他页面变化，请刷新后重试');
      }
      return;
    }
    const saved = normalize(JSON.parse(baseline || unsavedInitial || json(emptyData())));
    function undo(key, row) {
      if (!row) return;
      const i = saved[key].findIndex(x => x.id === row.id);
      const j = db[key].findIndex(x => x.id === row.id);
      if (i < 0) {
        if (j >= 0) db[key].splice(j, 1);
      } else {
        const prior = saved[key][i];
        const target = j >= 0 ? db[key][j] : row;
        for (const field of Object.keys(target)) if (!Object.hasOwn(prior, field)) delete target[field];
        Object.assign(target, prior);
        if (j < 0) db[key].splice(i, 0, target);
      }
    }
    undo('cards', card);
    undo('captures', cap);
    db.refreshDueSchedule();
    const error = new Error(db.storageError || '本地保存失败，请检查浏览器存储空间');
    error.name = 'StorageWriteError';
    throw error;
  };

  db.refreshDueSchedule = function () {
    const today = startOfTodayMs();
    let changed = false;
    for (const c of db.cards) {
      if (c.status !== 'learning' || c.stage > 5) continue;
      const due = !Number.isFinite(c.dueAt) || Date.now() >= c.dueAt;
      const days = due ? 0 : Math.max(1, Math.round((c.dueAt - today) / DAY_MS));
      const label = due ? '今日到期' : days === 1 ? '明天到期' : days + ' 天后到期';
      if (c.due !== due || c.nextLabel !== label) {
        c.due = due;
        c.nextLabel = label;
        changed = true;
      }
    }
    return changed;
  };
  db.dueCards = function () {
    db.refreshDueSchedule();
    return db.cards.filter(c => c.status === 'learning' && c.stage <= 5 && c.due);
  };
  db.pendingCaptures = () => db.captures.filter(c => c.status === 'awaiting');
  db.cardById = id => db.cards.find(c => c.id === id);
  db.captureById = id => db.captures.find(c => c.id === id);
  db.hasDemo = () => db.cards.some(c => c.demo) || db.captures.some(c => c.demo);

  function readSidecar(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch (e) { storageFailure(e); return null; }
  }

  db.exportJSON = function () {
    db.sync();
    return JSON.stringify({
      app: 'shiyi', version: SEED_VERSION, exportedAt: new Date().toISOString(),
      data: { ...payload(), reviewRound: readSidecar(ROUND), chatDrafts: readSidecar(CHATS) }
    }, null, 2);
  };

  // 先验证，再写入辅助数据，最后提交主库。失败时恢复原辅助数据，主库和内存不变。
  function replace(data, sidecars) {
    const saved = new Map();
    const raw = json(data);
    try {
      for (const [key, value] of sidecars) {
        saved.set(key, localStorage.getItem(key));
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, json(value));
      }
      localStorage.setItem(STORE_KEY, raw);
    } catch (e) {
      for (const [key, value] of saved) {
        try {
          if (value == null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch (_) { /* 主库仍保留，下面明确提示保存失败 */ }
      }
      throw storageFailure(e);
    }
    baseline = raw;
    blocked = false;
    db.storageError = '';
    Object.assign(db, data);
    updateStreak();
    db.refreshDueSchedule();
    return { captures: db.captures.length, cards: db.cards.length };
  }

  db.importJSON = function (text) {
    const parsed = JSON.parse(text);
    if ((parsed?.app && parsed.app !== 'shiyi') || parsed?.version > SEED_VERSION) {
      throw new Error('备份来源或版本不受支持');
    }
    const src = parsed?.data || parsed;
    const data = normalize(src);
    const round = src.reviewRound;
    const chats = src.chatDrafts;
    if (round && (!Array.isArray(round.queue) || !round.queue.every(id => typeof id === 'string') ||
        !Number.isInteger(round.idx) || round.idx < 0 || round.idx > round.queue.length)) {
      throw new Error('备份中的复习轮次无效');
    }
    if (chats && (typeof chats !== 'object' || Array.isArray(chats) ||
        Object.values(chats).some(d => !d || !Array.isArray(d.msgs) ||
          d.msgs.some(m => !m || !['user','assistant'].includes(m.role) || typeof m.content !== 'string')))) {
      throw new Error('备份中的工具箱草稿无效');
    }
    data.meta.datasetId = nonce();
    const aux = [[ROUND, round]];
    if (Object.hasOwn(src, 'chatDrafts')) aux.push([CHATS, chats]);
    return replace(data, aux);
  };

  function changeExamples(show) {
    db.sync();
    if (blocked) throw new Error(db.storageError);
    const data = clone(payload());
    markOwnership(data);
    for (const key of ['captures','cards','reviewLog']) data[key] = data[key].filter(x => !x.demo);
    if (show) {
      const examples = seedDB();
      for (const key of ['captures','cards']) {
        const personal = indexed(data[key]);
        data[key].push(...examples[key].filter(x => !personal.has(x.id)));
      }
    }
    // 恢复演示同时保留实际内容、个人统计及工具箱草稿。
    const round = readSidecar(ROUND);
    const personalIds = new Set(data.cards.filter(c => !c.demo).map(c => c.id));
    const keep = Array.isArray(round?.queue) && round.queue.every(id => personalIds.has(id));
    return replace(data, keep ? [] : [[ROUND, null]]);
  }
  db.startFresh = () => changeExamples(false);
  db.resetToSeed = () => changeExamples(true);

  db.refreshDueSchedule();
  window.addEventListener('storage', e => {
    if (e.key !== STORE_KEY && e.key !== null) return;
    if (db.sync() && typeof render === 'function') render();
  });
  window.addEventListener('focus', () => {
    const changed = db.sync();
    const previous = db.profile.streakDays;
    updateStreak();
    if ((db.refreshDueSchedule() || changed || previous !== db.profile.streakDays) && typeof render === 'function') render();
  });
  return db;
})();

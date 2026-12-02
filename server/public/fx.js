/* ============================================================
 * 拾忆 · 空间视觉与动效引擎 — fx.js
 * 实现清单：
 *   1. Canvas 2D 全屏粒子网络（constellation）：
 *      - 约 150 个粒子缓慢随机漂移
 *      - 间距 < 120px 绘制连线，连线透明度随距离平滑衰减
 *      - 鼠标移动产生 150px 半径斥力物理场（repulsion radius 150px）
 *   2. Three.js + WebGL 3D 线框背景：
 *      - 双层缓慢旋转线框二十面体（外框青色 + 内核品红）
 *      - 紫色能量点云球壳 + 倾斜轨道环 + 3D 贝塞尔飞线脉冲弧
 *      - 鼠标视差联动增强 z-depth 空间纵深感
 *   3. GSAP 编排引擎：
 *      - 精确 cubic-bezier(0.16, 1, 0.3, 1) 缓动求解器
 *      - 卡片交错入场（staggered animation，0.6-1.2s）
 *      - 数据指标卡 Count-Up 数字滚动动画
 * ============================================================ */
(function (global) {
  'use strict';

  const reducedMotion = () =>
    global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------- 1. 精确三次贝塞尔缓动求解器 cubic-bezier(0.16, 1, 0.3, 1) ---------------- */
  function createCubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = t => ((ax * t + bx) * t + cx) * t;
    const sampleY = t => ((ay * t + by) * t + cy) * t;
    const sampleDerivX = t => (3 * ax * t + 2 * bx) * t + cx;
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 6; i++) {
        const dx = sampleX(t) - x;
        const d = sampleDerivX(t);
        if (Math.abs(dx) < 1e-5 || Math.abs(d) < 1e-6) break;
        t -= dx / d;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
      }
      return sampleY(t);
    };
  }

  const EASE_EXPO_CYBER = createCubicBezier(0.16, 1, 0.3, 1);

  /* ---------------- 2. Canvas 2D 全屏粒子网络 + 150px 鼠标斥力 ---------------- */
  function initParticleNetwork() {
    const canvas = document.getElementById('particle-bg');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const PARTICLE_COUNT = 150;       // 约 150 个星辰节点
    const LINK_DIST = 120;            // 间距 < 120px 绘制连线
    const LINK_DIST_SQ = LINK_DIST * LINK_DIST;
    const REPULSE_RADIUS = 150;       // 鼠标斥力作用半径 150px
    const REPULSE_RADIUS_SQ = REPULSE_RADIUS * REPULSE_RADIUS;
    const PALETTE = [
      { r: 0, g: 240, b: 255 },       // 青色 #00f0ff
      { r: 255, g: 0, b: 110 },       // 品红 #ff006e
      { r: 168, g: 85, b: 247 }       // 紫色 #a855f7
    ];

    let w = 0, h = 0, dpr = 1;
    const pointer = { x: -9999, y: -9999, active: false };
    const particles = [];

    function resize() {
      dpr = Math.min(global.devicePixelRatio || 1, 2);
      w = global.innerWidth;
      h = global.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function seedParticles() {
      particles.length = 0;
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 0.16 + Math.random() * 0.36;
        const col = i % 5 === 0 ? PALETTE[1] : i % 3 === 0 ? PALETTE[2] : PALETTE[0];
        particles.push({
          x: Math.random() * (w || 1440),
          y: Math.random() * (h || 900),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          baseVx: Math.cos(angle) * speed,
          baseVy: Math.sin(angle) * speed,
          r: 1.2 + Math.random() * 1.9,
          col,
          phase: Math.random() * Math.PI * 2
        });
      }
    }

    resize();
    seedParticles();
    global.addEventListener('resize', resize);

    global.addEventListener('pointermove', function (e) {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    }, { passive: true });

    global.addEventListener('pointerleave', function () {
      pointer.active = false;
      pointer.x = -9999;
      pointer.y = -9999;
    });

    function frame() {
      ctx.clearRect(0, 0, w, h);
      const motion = !reducedMotion();

      // 更新位置与鼠标 150px 斥力物理场
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (motion) {
          if (pointer.active) {
            const dx = p.x - pointer.x;
            const dy = p.y - pointer.y;
            const dSq = dx * dx + dy * dy;
            if (dSq > 0.001 && dSq < REPULSE_RADIUS_SQ) {
              const dist = Math.sqrt(dSq);
              // 斥力强度随距离线性+平方增强，确保靠近鼠标的粒子被平滑推开
              const force = ((REPULSE_RADIUS - dist) / REPULSE_RADIUS);
              const accel = force * force * 2.2;
              p.vx += (dx / dist) * accel;
              p.vy += (dy / dist) * accel;
            }
          }
          // 阻尼回归缓慢随机漂移速度
          p.vx += (p.baseVx - p.vx) * 0.035;
          p.vy += (p.baseVy - p.vy) * 0.035;

          // 限速避免斥力过强飞出屏幕
          const spd = Math.hypot(p.vx, p.vy);
          if (spd > 4.5) {
            p.vx = (p.vx / spd) * 4.5;
            p.vy = (p.vy / spd) * 4.5;
          }

          p.x += p.vx;
          p.y += p.vy;

          // 柔和边界环绕
          if (p.x < -12) p.x = w + 12;
          else if (p.x > w + 12) p.x = -12;
          if (p.y < -12) p.y = h + 12;
          else if (p.y > h + 12) p.y = -12;
        }
        p.phase += 0.025;
      }

      // 绘制间距 < 120px 的星辰连线（透明度随距离衰减）
      ctx.lineWidth = 0.85;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < LINK_DIST_SQ) {
            const dist = Math.sqrt(dSq);
            const fade = Math.pow(1 - dist / LINK_DIST, 1.35);
            const alpha = (fade * 0.46).toFixed(3);
            const r = (a.col.r + b.col.r) >> 1;
            const g = (a.col.g + b.col.g) >> 1;
            const bl = (a.col.b + b.col.b) >> 1;
            ctx.strokeStyle = 'rgba(' + r + ',' + g + ',' + bl + ',' + alpha + ')';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // 绘制鼠标斥力力场柔光环（仅在指针激活时淡入）
      if (pointer.active && motion) {
        const grad = ctx.createRadialGradient(pointer.x, pointer.y, 4, pointer.x, pointer.y, REPULSE_RADIUS);
        grad.addColorStop(0, 'rgba(0, 240, 255, 0.08)');
        grad.addColorStop(0.55, 'rgba(139, 92, 246, 0.03)');
        grad.addColorStop(1, 'rgba(0, 240, 255, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, REPULSE_RADIUS, 0, Math.PI * 2);
        ctx.fill();
      }

      // 绘制粒子节点发光核心
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const pulse = 0.72 + Math.sin(p.phase) * 0.28;
        const c = p.col;
        ctx.fillStyle = 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + (0.78 * pulse).toFixed(2) + ')';
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (motion) requestAnimationFrame(frame);
    }

    frame();
  }

  /* ---------------- 3. Three.js + WebGL 3D 线框二十面体与知识飞线 ---------------- */
  function initWebGLScene() {
    const canvas = document.getElementById('webgl-bg');
    if (!canvas || typeof global.THREE === 'undefined') return;
    const THREE = global.THREE;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      return; // 无 WebGL 上下文时安全降级
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, global.innerWidth / global.innerHeight, 0.1, 100);
    camera.position.set(0, 0.1, 9.2);

    renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
    renderer.setSize(global.innerWidth, global.innerHeight);
    renderer.setClearColor(0x0a0e1a, 0);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    // 外层：青色发光线框二十面体（细分度 1）
    const outerGeo = new THREE.IcosahedronGeometry(3.25, 1);
    const outerEdges = new THREE.EdgesGeometry(outerGeo);
    const outerMat = new THREE.LineBasicMaterial({
      color: 0x00f0ff,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending
    });
    const outerWire = new THREE.LineSegments(outerEdges, outerMat);
    rootGroup.add(outerWire);

    // 内层：品红逆向旋转线框二十面体（细分度 0）
    const innerGeo = new THREE.IcosahedronGeometry(1.95, 0);
    const innerEdges = new THREE.EdgesGeometry(innerGeo);
    const innerMat = new THREE.LineBasicMaterial({
      color: 0xff006e,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending
    });
    const innerWire = new THREE.LineSegments(innerEdges, innerMat);
    rootGroup.add(innerWire);

    // 紫色倾斜轨道光环（模拟空间坐标轴）
    const ringGeo = new THREE.TorusGeometry(4.05, 0.015, 8, 96);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xa855f7,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI * 0.38;
    ring.rotation.y = Math.PI * 0.14;
    rootGroup.add(ring);

    // 3D 球面飞线弧（模拟知识卡片与大脑节点跨维流动）
    const flyArcs = [];
    const arcCount = 7;
    function randomSpherePoint(radius) {
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      return new THREE.Vector3(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi)
      );
    }

    for (let i = 0; i < arcCount; i++) {
      const p1 = randomSpherePoint(3.22);
      const p2 = randomSpherePoint(3.22);
      const mid = p1.clone().add(p2).multiplyScalar(0.5).normalize().multiplyScalar(4.45);
      const curve = new THREE.QuadraticBezierCurve3(p1, mid, p2);
      const pts = curve.getPoints(36);
      const arcGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const isCyan = i % 2 === 0;
      const arcMat = new THREE.LineBasicMaterial({
        color: isCyan ? 0x00f0ff : 0xff006e,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending
      });
      const line = new THREE.Line(arcGeo, arcMat);
      rootGroup.add(line);

      // 沿飞线曲线流动的光子脉冲头
      const pulseGeo = new THREE.SphereGeometry(0.055, 8, 8);
      const pulseMat = new THREE.MeshBasicMaterial({
        color: isCyan ? 0x67f7ff : 0xff69a8,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending
      });
      const pulseMesh = new THREE.Mesh(pulseGeo, pulseMat);
      rootGroup.add(pulseMesh);
      flyArcs.push({ curve, mesh: pulseMesh, progress: Math.random(), speed: 0.004 + Math.random() * 0.004 });
    }

    // 3D 星尘微粒云（丰富 z-depth 景深层次）
    const starCount = 260;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const p = randomSpherePoint(3.6 + Math.random() * 4.5);
      starPos[i * 3] = p.x;
      starPos[i * 3 + 1] = p.y;
      starPos[i * 3 + 2] = p.z;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0x8b5cf6,
      size: 0.045,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending
    });
    const starField = new THREE.Points(starGeo, starMat);
    rootGroup.add(starField);

    let targetMouseX = 0, targetMouseY = 0;
    global.addEventListener('pointermove', function (e) {
      targetMouseX = (e.clientX / global.innerWidth - 0.5) * 0.9;
      targetMouseY = (e.clientY / global.innerHeight - 0.5) * 0.6;
    }, { passive: true });

    global.addEventListener('resize', function () {
      camera.aspect = global.innerWidth / global.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(global.innerWidth, global.innerHeight);
    });

    function animate() {
      const motion = !reducedMotion();
      if (motion) {
        outerWire.rotation.y += 0.0016;
        outerWire.rotation.x += 0.0007;
        innerWire.rotation.y -= 0.0028;
        innerWire.rotation.z += 0.0014;
        ring.rotation.z += 0.0018;
        starField.rotation.y -= 0.0006;

        // 更新每条飞线上奔涌的光子脉冲
        for (let i = 0; i < flyArcs.length; i++) {
          const arc = flyArcs[i];
          arc.progress = (arc.progress + arc.speed) % 1;
          const pt = arc.curve.getPoint(arc.progress);
          arc.mesh.position.copy(pt);
        }

        // 平滑鼠标空间视差
        camera.position.x += (targetMouseX - camera.position.x) * 0.03;
        camera.position.y += (-targetMouseY - camera.position.y) * 0.03;
        camera.lookAt(0, 0, 0);
      }
      renderer.render(scene, camera);
      if (motion) requestAnimationFrame(animate);
    }

    animate();
  }

  /* ---------------- 4. GSAP 交错入场动画 & Count-Up 数字滚动 ---------------- */
  let panelsAnimated = false;

  function animatePanelsOnce() {
    if (panelsAnimated || reducedMotion() || typeof global.gsap === 'undefined') return;
    panelsAnimated = true;
    const panels = document.querySelectorAll('.stagger-panel');
    if (!panels.length) return;
    global.gsap.fromTo(
      panels,
      { opacity: 0, y: 26, scale: 0.965 },
      {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.85,              // 0.6 - 1.2s 动效时长区间
        stagger: 0.09,
        ease: EASE_EXPO_CYBER,       // cubic-bezier(0.16, 1, 0.3, 1)
        clearProps: 'transform'
      }
    );
  }

  function animateView(sameRoute) {
    animatePanelsOnce();
    if (sameRoute || reducedMotion() || typeof global.gsap === 'undefined') return;
    const targets = document.querySelectorAll(
      '#app .view-topbar, #app .holo-core-banner, #app .hero, #app .ov-card, #app .card, #app .kcard, #app .lab-col, #app .palace-room, #app .verdict, #app .report-card, #app .flash, #app .empty'
    );
    if (!targets.length) return;
    global.gsap.fromTo(
      targets,
      { opacity: 0, y: 22, scale: 0.975 },
      {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.72,
        stagger: 0.065,
        ease: EASE_EXPO_CYBER,
        clearProps: 'transform'
      }
    );
  }

  /* Count-Up 数字滚动动画：对带 data-countup 的数字节点平滑递增 */
  function animateCounters(root) {
    const scope = root || document;
    const els = scope.querySelectorAll('[data-countup]');
    els.forEach(function (el) {
      const target = Number(el.getAttribute('data-countup')) || 0;
      const prev = el.dataset.prevCount !== undefined ? Number(el.dataset.prevCount) : 0;
      if (el.dataset.prevCount !== undefined && prev === target) {
        el.textContent = String(target);
        return;
      }
      el.dataset.prevCount = String(target);
      if (reducedMotion() || typeof global.gsap === 'undefined') {
        el.textContent = String(target);
        return;
      }
      const proxy = { val: prev };
      global.gsap.to(proxy, {
        val: target,
        duration: 0.85,
        ease: EASE_EXPO_CYBER,
        onUpdate: function () {
          el.textContent = String(Math.round(proxy.val));
        }
      });
    });
  }

  /* 启动时钟遥测（顶部 HUD 实时数字跳动） */
  function startHudClock() {
    const el = document.getElementById('hudClock');
    if (!el) return;
    const tick = () => {
      const d = new Date();
      const pad = n => (n < 10 ? '0' + n : '' + n);
      el.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    };
    tick();
    setInterval(tick, 1000);
  }

  document.addEventListener('DOMContentLoaded', function () {
    initWebGLScene();
    initParticleNetwork();
    startHudClock();
  });

  global.ShiyiFX = {
    animateView,
    animateCounters,
    EASE_EXPO_CYBER
  };
})(window);

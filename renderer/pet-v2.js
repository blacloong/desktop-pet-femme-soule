'use strict';
/* 桌宠 v2 · 渲染进程
 * 两套精灵：head（巡游/站立）+ body（拖拽/坠落/停稳前的拉伸压扁动画）
 * 方向规则：脸永远朝行进方向 —— dir 与镜像由 setDir() 统一维护
 */
(() => {
  const bridge = window.petBridge;

  const State = Object.freeze({
    FALL: 'fall',
    WALK: 'walk',
    TURN: 'turn',
    DRAG: 'drag',
    SNAP: 'snap',
    SETTLE: 'settle'
  });

  const STEP = 1 / 120;
  const TURN_DUR = 0.18;
  const SNAP_DUR = 0.15;
  const SETTLE_DUR = 0.3;
  const ATTACH_DIST = 100;
  const LOOK_R = 300;
  const LOOK_HYST = 60;
  const LOOK_DEADBAND = 40;
  const LOOK_COOLDOWN = 0.8;
  const MASK_W = 96;
  const MASK_H = 72;
  const EDGE_ANGLE = { bottom: 0, left: 90, top: 180, right: 270 };
  const BODY_RATIO = 1.7; // body 画布高度 / head 显示高度（按圆团帧看起来一样大）

  const el = document.getElementById('sprite');
  const bodyEl = document.body;

  let cfg = {
    speed: 100,
    scale: 1,
    restitution: 0.35,
    randomReverse: false,
    lookAtMouse: true,
    paused: false,
    heightPx: null
  };

  let sprites = null;
  let curKey = 'head';
  let curFrame = -1;
  let frameClock = 0;

  let W = 0;
  let H = 0;
  let physW = 0;
  let physH = 0;
  let cssW = -1;
  let cssH = -1;

  const work = { left: 0, top: 0, right: 0, bottom: 0 };
  const A = { x: 0, y: 0 };
  let vx = 0;
  let vy = 0;
  let angle = 0;
  let mirror = false;

  let state = State.FALL;
  let edge = 'bottom';
  let dir = -1;
  let pendingEdge = 'left';

  let walkDist = 0;
  let reverseAt = 700;
  let settleT = 0;
  let snapT = 0;
  let turnT = 0;
  let animFrom = { ax: 0, ay: 0, ang: 0 };
  let animTo = { ax: 0, ay: 0, ang: 0 };
  let turnInward = { x: 1, y: -1 };
  let turnBulge = 40;

  let dragging = false;
  let dragOffset = { x: 0, y: 0 };
  let samples = [];

  const mouse = { x: -9999, y: -9999 };
  let hitInside = false;
  let lookNear = false;
  let lookHold = 0;
  let lookCooldown = 0;
  let debugCtl = false;

  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const isHoriz = (e) => e === 'bottom' || e === 'top';
  const canonicalDir = (e) => (e === 'bottom' || e === 'left' ? -1 : 1);
  const norm360 = (a) => ((a % 360) + 360) % 360;

  function nearestAngle(cur, target) {
    const d = (((target - cur) % 360) + 540) % 360 - 180;
    return cur + d;
  }

  /* ---------------- 几何 / 尺寸 ---------------- */

  function applyGeometry(geo) {
    const b = geo.bounds;
    const w = geo.work;
    work.left = w.x - b.x;
    work.top = w.y - b.y;
    work.right = work.left + w.width;
    work.bottom = work.top + w.height;
  }

  function computeSizes() {
    const baseH = cfg.heightPx || Math.max(150, Math.min(320, (work.bottom - work.top) * 0.18));
    const headH = Math.max(20, Math.round(baseH * (cfg.scale || 1)));
    const hc = sprites.head.content;
    sprites.head.w = Math.max(8, Math.round((headH * hc.w) / hc.h));
    sprites.head.h = headH;
    const bh = Math.round(headH * BODY_RATIO);
    const bc = sprites.body.content;
    sprites.body.w = Math.max(8, Math.round((bh * bc.w) / bc.h));
    sprites.body.h = bh;
    applySpriteSize();
  }

  function applySpriteSize() {
    const s = sprites[curKey];
    W = s.w;
    H = s.h;
    physW = curKey === 'head' ? s.w : Math.round((s.w * s.phys.w) / s.content.w);
    physH = curKey === 'head' ? s.h : Math.round((s.h * s.phys.h) / s.content.h);
  }

  function setSprite(key) {
    if (key === curKey || !sprites[key]) return;
    curKey = key;
    applySpriteSize();
    curFrame = -1;
    frameClock = 0;
    bridge.mask(Array.from(sprites[key].unionMask));
    el.src = sprites[key].frames[0];
  }

  /* ---------------- 方向（脸即方向） ---------------- */

  function faceVec() {
    const th = (angle * Math.PI) / 180;
    return [-Math.cos(th), -Math.sin(th)];
  }

  function travelVec() {
    return isHoriz(edge) ? [dir, 0] : [0, dir];
  }

  function setDir(d) {
    if (d !== dir) {
      dir = d;
      walkDist = 0;
    }
    const f = faceVec();
    const t = travelVec();
    mirror = f[0] * t[0] + f[1] * t[1] < 0;
  }

  /* ---------------- 初始化 ---------------- */

  async function prepareArt() {
    for (const key of ['head', 'body']) {
      const s = sprites[key];
      s.unionMask = new Uint8Array(MASK_W * MASK_H);
      s.masks = [];
      for (const url of s.frames) {
        const img = new Image();
        img.src = url;
        try {
          await img.decode();
        } catch (_) {
          /* ignore */
        }
        const c = document.createElement('canvas');
        c.width = MASK_W;
        c.height = MASK_H;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.clearRect(0, 0, MASK_W, MASK_H);
        g.drawImage(img, 0, 0, MASK_W, MASK_H);
        const data = g.getImageData(0, 0, MASK_W, MASK_H).data;
        const m = new Uint8Array(MASK_W * MASK_H);
        for (let i = 0; i < m.length; i++) {
          const on = data[i * 4 + 3] > 32 ? 1 : 0;
          m[i] = on;
          if (on) s.unionMask[i] = 1;
        }
        s.masks.push(m);
      }
    }
    curFrame = 0;
    el.src = sprites.head.frames[0];
    bridge.mask(Array.from(sprites.head.unionMask));
  }

  function initPosition() {
    A.x = (work.left + work.right) / 2;
    A.y = clamp(work.bottom - (work.bottom - work.top) * 0.4, work.top + physH, work.bottom);
    vx = 0;
    vy = 0;
    angle = 0;
    edge = 'bottom';
    dir = -1;
    mirror = false;
    setSprite('body'); // 开局也是"掉下来"，用坠落模型
    state = State.FALL;
  }

  /* ---------------- 物理 ---------------- */

  const gravity = () => 2400 * ((work.bottom - work.top) / 1440);
  const terminalVy = () => 3400 * ((work.bottom - work.top) / 1440);

  function stepFall(dt) {
    const e = cfg.restitution;
    vy += gravity() * dt;
    if (vy > terminalVy()) vy = terminalVy();
    vx *= Math.exp(-1.2 * dt);

    A.x += vx * dt;
    A.y += vy * dt;

    const half = physW / 2;
    if (A.x - half < work.left) {
      A.x = work.left + half;
      if (vx < 0) vx = -vx * e;
    }
    if (A.x + half > work.right) {
      A.x = work.right - half;
      if (vx > 0) vx = -vx * e;
    }
    // 向上甩：撞屏幕顶边反弹
    if (A.y - physH < work.top) {
      A.y = work.top + physH;
      if (vy < 0) vy = -vy * e;
    }
    if (A.y > work.bottom) {
      A.y = work.bottom;
      if (vy > 0) {
        vy = -vy * e;
        vx *= 0.86;
        if (Math.abs(vy) < 90 && Math.abs(vx) < 40) {
          vy = 0;
          vx = 0;
          edge = 'bottom';
          angle = 0;
          setDir(-1);
          state = State.SETTLE;
          settleT = 0;
        }
      }
    }
  }

  function stepSettle(dt) {
    settleT += dt;
    if (settleT >= SETTLE_DUR) startWalk(edge, dir);
  }

  function startWalk(newEdge, direction) {
    edge = newEdge;
    dir = direction;
    angle = EDGE_ANGLE[newEdge];
    setSprite('head');
    const half = physW / 2;
    if (isHoriz(newEdge)) {
      A.y = newEdge === 'bottom' ? work.bottom : work.top;
      A.x = clamp(A.x, work.left + half, work.right - half);
    } else {
      A.x = newEdge === 'left' ? work.left : work.right;
      A.y = clamp(A.y, work.top + half, work.bottom - half);
    }
    setDir(direction);
    state = State.WALK;
    walkDist = 0;
    reverseAt = rand(400, 900);
  }

  function stepWalk(dt) {
    const sp = cfg.speed;
    const d = dir * sp * dt;
    if (isHoriz(edge)) A.x += d;
    else A.y += d;
    walkDist += sp * dt;

    const half = physW / 2;
    if (isHoriz(edge)) {
      const lo = work.left + half;
      const hi = work.right - half;
      if (dir < 0 && A.x <= lo) {
        A.x = lo;
        beginTurn('low');
        return;
      }
      if (dir > 0 && A.x >= hi) {
        A.x = hi;
        beginTurn('high');
        return;
      }
      A.x = clamp(A.x, lo, hi);
    } else {
      const lo = work.top + half;
      const hi = work.bottom - half;
      if (dir < 0 && A.y <= lo) {
        A.y = lo;
        beginTurn('low');
        return;
      }
      if (dir > 0 && A.y >= hi) {
        A.y = hi;
        beginTurn('high');
        return;
      }
      A.y = clamp(A.y, lo, hi);
    }

    if (cfg.randomReverse && walkDist >= reverseAt) {
      reverseAt = rand(400, 900);
      walkDist = 0;
      if (Math.random() < 0.5) setDir(-dir);
    }
  }

  /* ---------------- 转角 ---------------- */

  function beginTurn(side) {
    const e0 = edge;
    let newEdge;
    let C;

    if (e0 === 'bottom') {
      if (side === 'low') {
        newEdge = 'left';
        C = { x: work.left, y: work.bottom };
        A.x = work.left + physW / 2;
      } else {
        newEdge = 'right';
        C = { x: work.right, y: work.bottom };
        A.x = work.right - physW / 2;
      }
      A.y = work.bottom;
    } else if (e0 === 'top') {
      if (side === 'high') {
        newEdge = 'right';
        C = { x: work.right, y: work.top };
        A.x = work.right - physW / 2;
      } else {
        newEdge = 'left';
        C = { x: work.left, y: work.top };
        A.x = work.left + physW / 2;
      }
      A.y = work.top;
    } else if (e0 === 'left') {
      if (side === 'low') {
        newEdge = 'top';
        C = { x: work.left, y: work.top };
        A.y = work.top + physW / 2;
      } else {
        newEdge = 'bottom';
        C = { x: work.left, y: work.bottom };
        A.y = work.bottom - physW / 2;
      }
      A.x = work.left;
    } else {
      if (side === 'high') {
        newEdge = 'bottom';
        C = { x: work.right, y: work.bottom };
        A.y = work.bottom - physW / 2;
      } else {
        newEdge = 'top';
        C = { x: work.right, y: work.top };
        A.y = work.top + physW / 2;
      }
      A.x = work.right;
    }

    const half = physW / 2;
    const endA = { x: A.x, y: A.y };
    if (newEdge === 'left') {
      endA.x = work.left;
      endA.y = C.y === work.bottom ? C.y - half : C.y + half;
    } else if (newEdge === 'right') {
      endA.x = work.right;
      endA.y = C.y === work.bottom ? C.y - half : C.y + half;
    } else if (newEdge === 'top') {
      endA.y = work.top;
      endA.x = C.x === work.left ? C.x + half : C.x - half;
    } else {
      endA.y = work.bottom;
      endA.x = C.x === work.left ? C.x + half : C.x - half;
    }

    animFrom = { ax: A.x, ay: A.y, ang: angle };
    animTo = { ax: endA.x, ay: endA.y, ang: nearestAngle(angle, EDGE_ANGLE[newEdge]) };
    turnInward = { x: C.x === work.left ? 1 : -1, y: C.y === work.bottom ? -1 : 1 };
    turnBulge = Math.min(48, physW * 0.13);
    pendingEdge = newEdge;
    turnT = 0;
    state = State.TURN;
  }

  function stepTurn(dt) {
    turnT += dt;
    const t = Math.min(1, turnT / TURN_DUR);
    const e = easeInOut(t);
    A.x = lerp(animFrom.ax, animTo.ax, e);
    A.y = lerp(animFrom.ay, animTo.ay, e);
    const bulge = Math.sin(Math.PI * t) * turnBulge;
    A.x += turnInward.x * bulge;
    A.y += turnInward.y * bulge;
    angle = lerp(animFrom.ang, animTo.ang, e);
    if (t >= 1) {
      const cw = animTo.ang > animFrom.ang; // 顺时针转 => 沿顺时针巡边
      angle = norm360(animTo.ang);
      edge = pendingEdge;
      const base = canonicalDir(edge);
      dir = cw ? base : -base;
      setDir(dir);
      lookCooldown = LOOK_COOLDOWN;
      state = State.WALK;
      walkDist = 0;
      reverseAt = rand(400, 900);
    }
  }

  /* ---------------- 边缘吸附 ---------------- */

  function startSnap(targetEdge) {
    const half = physW / 2;
    const endA = { x: A.x, y: A.y };
    if (targetEdge === 'left') {
      endA.x = work.left;
      endA.y = clamp(A.y, work.top + half, work.bottom - half);
    } else if (targetEdge === 'right') {
      endA.x = work.right;
      endA.y = clamp(A.y, work.top + half, work.bottom - half);
    } else if (targetEdge === 'top') {
      endA.y = work.top;
      endA.x = clamp(A.x, work.left + half, work.right - half);
    }
    animFrom = { ax: A.x, ay: A.y, ang: angle };
    animTo = { ax: endA.x, ay: endA.y, ang: nearestAngle(angle, EDGE_ANGLE[targetEdge]) };
    pendingEdge = targetEdge;
    snapT = 0;
    state = State.SNAP;
  }

  function stepSnap(dt) {
    snapT += dt;
    const t = Math.min(1, snapT / SNAP_DUR);
    const e = easeOut(t);
    A.x = lerp(animFrom.ax, animTo.ax, e);
    A.y = lerp(animFrom.ay, animTo.ay, e);
    angle = lerp(animFrom.ang, animTo.ang, e);
    if (t >= 1) {
      angle = norm360(animTo.ang);
      edge = pendingEdge;
      dir = canonicalDir(edge);
      setDir(dir);
      lookCooldown = LOOK_COOLDOWN;
      state = State.SETTLE;
      settleT = 0;
    }
  }

  function decideRelease() {
    const half = physW / 2;
    const dLeft = A.x - half - work.left;
    const dRight = work.right - (A.x + half);
    const dTop = A.y - physH - work.top;
    const bottomGap = work.bottom - A.y;
    const nearBottom = bottomGap <= 8;

    const cand = [];
    if (dTop <= ATTACH_DIST) cand.push({ e: 'top', d: dTop });
    if (dLeft <= (nearBottom ? 24 : ATTACH_DIST)) cand.push({ e: 'left', d: dLeft });
    if (dRight <= (nearBottom ? 24 : ATTACH_DIST)) cand.push({ e: 'right', d: dRight });

    if (cand.length) {
      cand.sort((a, b) => a.d - b.d);
      startSnap(cand[0].e);
    } else {
      state = State.FALL;
    }
  }

  /* ---------------- 鼠标转身 ---------------- */

  function applyLook(dt) {
    if (lookCooldown > 0) lookCooldown = Math.max(0, lookCooldown - dt);
    if (!cfg.lookAtMouse) {
      lookNear = false;
      return;
    }
    if (state === State.DRAG || state === State.TURN || state === State.SNAP) return;
    if (lookCooldown > 0) return;

    const cx = A.x;
    const cy = A.y - H / 2;
    const dx = mouse.x - cx;
    const dy = mouse.y - cy;
    const dist = Math.hypot(dx, dy);

    if (lookNear && dist > LOOK_R + LOOK_HYST) lookNear = false;
    if (dist > LOOK_R) return;
    lookNear = true;

    lookHold += dt;
    if (lookHold < 0.12) return;
    lookHold = 0;

    const proj = isHoriz(edge) ? dx : dy;
    if (Math.abs(proj) < LOOK_DEADBAND) return;
    const want = proj > 0 ? 1 : -1;
    if (want !== dir) setDir(want);
  }

  /* ---------------- 主循环 ---------------- */

  function update(dt) {
    if (cfg.paused && (state === State.WALK || state === State.SETTLE)) return;

    switch (state) {
      case State.FALL:
        stepFall(dt);
        break;
      case State.WALK:
        stepWalk(dt);
        break;
      case State.TURN:
        stepTurn(dt);
        break;
      case State.SNAP:
        stepSnap(dt);
        break;
      case State.SETTLE:
        stepSettle(dt);
        break;
      default:
        break;
    }
    if (!dragging) applyLook(dt);
  }

  function stepFrameAnim(dt) {
    const s = sprites[curKey];
    if (s.frames.length < 2) return;
    frameClock += dt;
    const total = s.durations.reduce((a, b) => a + b, 0) / 1000 || 0.24;
    frameClock %= total;
    let acc = 0;
    let idx = 0;
    for (let i = 0; i < s.durations.length; i++) {
      acc += s.durations[i] / 1000;
      idx = i;
      if (frameClock < acc) break;
    }
    if (idx !== curFrame) {
      curFrame = idx;
      el.src = s.frames[idx];
    }
  }

  function render() {
    if (cssW !== W) {
      el.style.width = W + 'px';
      cssW = W;
    }
    if (cssH !== H) {
      el.style.height = H + 'px';
      cssH = H;
    }
    const tx = A.x - W / 2;
    const ty = A.y - H;
    el.style.transform =
      'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0)' +
      ' rotate(' + angle.toFixed(2) + 'deg)' +
      ' scaleX(' + (mirror ? -1 : 1) + ')';

    bridge.geom({ x: A.x, y: A.y, a: angle, m: mirror ? 1 : 0, w: W, h: H, drag: dragging ? 1 : 0 });
  }

  let lastT = 0;
  let acc = 0;
  function frame(now) {
    if (!lastT) lastT = now;
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    acc += dt;
    let guard = 0;
    while (acc >= STEP && guard++ < 12) {
      update(STEP);
      acc -= STEP;
    }
    stepFrameAnim(dt);
    render();
    requestAnimationFrame(frame);
  }

  /* ---------------- 命中与输入 ---------------- */

  function hitTest(px, py, pad) {
    if (!sprites || !sprites[curKey].unionMask) return false;
    const th = (-angle * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const dx = px - A.x;
    const dy = py - A.y;
    const u = dx * c - dy * s;
    const v = dx * s + dy * c;
    let lx = u + W / 2;
    const ly = v + H;
    if (mirror) lx = W - lx;
    const mx = Math.floor((lx / W) * MASK_W);
    const my = Math.floor((ly / H) * MASK_H);
    const m = sprites[curKey].unionMask;
    const p = pad || 0;
    for (let oy = -p; oy <= p; oy++) {
      for (let ox = -p; ox <= p; ox++) {
        const x = mx + ox;
        const y = my + oy;
        if (x >= 0 && x < MASK_W && y >= 0 && y < MASK_H && m[y * MASK_W + x]) return true;
      }
    }
    return false;
  }

  function setHover(inside) {
    if (inside === hitInside) return;
    hitInside = inside;
    bodyEl.classList.toggle('grabbable', inside);
  }

  function onMouseMove(e) {
    window.__moves = (window.__moves || 0) + 1;
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    if (dragging) {
      A.x = clamp(e.clientX - dragOffset.x, work.left + physW / 2, work.right - physW / 2);
      A.y = clamp(e.clientY - dragOffset.y, work.top + physH, work.bottom);
      const now = performance.now();
      samples.push({ t: now, x: e.clientX, y: e.clientY });
      while (samples.length > 2 && now - samples[0].t > 120) samples.shift();
      return;
    }
    setHover(hitTest(e.clientX, e.clientY, hitInside ? 1 : 0));
  }

  function estimateVel(axis) {
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    let first = samples[0];
    for (const s of samples) {
      if (last.t - s.t <= 100) {
        first = s;
        break;
      }
    }
    const dt = (last.t - first.t) / 1000;
    if (dt < 0.008) return 0;
    const v = (last[axis] - first[axis]) / dt;
    return Math.max(-1800, Math.min(1800, v));
  }

  function onMouseDown(e) {
    if (e.button !== 0) return;
    if (!hitTest(e.clientX, e.clientY, 0)) return;
    dragging = true;
    state = State.DRAG;
    setSprite('body');
    angle = 0;
    A.x = clamp(A.x, work.left + physW / 2, work.right - physW / 2);
    A.y = clamp(A.y, work.top + physH, work.bottom);
    dragOffset = { x: e.clientX - A.x, y: e.clientY - A.y };
    samples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
    bodyEl.classList.add('grabbing');
    setHover(true);
    e.preventDefault();
  }

  function onMouseUp(e) {
    if (e.button !== 0 || !dragging) return;
    dragging = false;
    bodyEl.classList.remove('grabbing');
    vx = estimateVel('x');
    vy = estimateVel('y');
    decideRelease();
  }

  function bindInput() {
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (hitTest(e.clientX, e.clientY, 0)) bridge.menu();
    });
    window.addEventListener('blur', () => {
      if (dragging) {
        dragging = false;
        bodyEl.classList.remove('grabbing');
        vx = 0;
        vy = 0;
        decideRelease();
      }
    });
  }

  /* ---------------- 配置 / 几何 ---------------- */

  function reclamp() {
    const half = physW / 2;
    if (state === State.WALK) {
      if (edge === 'bottom') {
        A.y = work.bottom;
        A.x = clamp(A.x, work.left + half, work.right - half);
      } else if (edge === 'top') {
        A.y = work.top;
        A.x = clamp(A.x, work.left + half, work.right - half);
      } else if (edge === 'left') {
        A.x = work.left;
        A.y = clamp(A.y, work.top + half, work.bottom - half);
      } else {
        A.x = work.right;
        A.y = clamp(A.y, work.top + half, work.bottom - half);
      }
    } else if (!dragging) {
      A.x = clamp(A.x, work.left + half, work.right - half);
      A.y = clamp(A.y, work.top + physH, work.bottom);
    }
  }

  function applyConfig(next) {
    const sizeChanged =
      next.scale !== cfg.scale || (next.heightPx || null) !== (cfg.heightPx || null);
    cfg = { ...cfg, ...next };
    if (sizeChanged && sprites) {
      computeSizes();
      reclamp();
    }
  }

  /* ---------------- 启动 ---------------- */

  async function boot() {
    const data = await bridge.boot();
    sprites = data.sprites;
    debugCtl = !!data.debug;
    applyGeometry(data.geometry);
    cfg = { ...cfg, ...data.config };
    computeSizes();
    await prepareArt();
    initPosition();

    bridge.onCursor((p) => {
      mouse.x = p.x;
      mouse.y = p.y;
      if (!dragging) setHover(hitTest(p.x, p.y, hitInside ? 1 : 0));
    });
    bridge.onConfig((next) => applyConfig(next));
    bridge.onGeometry((geo) => {
      applyGeometry(geo);
      reclamp();
    });
    bridge.onCommand((cmd) => {
      if (cmd === 'home') {
        A.x = (work.left + work.right) / 2;
        A.y = work.top + physH + 8;
        vx = 0;
        vy = 0;
        angle = 0;
        setSprite('body');
        state = State.FALL;
      }
    });

    bindInput();
    requestAnimationFrame(frame);

    window.__pet = {
      get state() {
        return state;
      },
      get angle() {
        return angle;
      },
      get pos() {
        return { x: A.x, y: A.y };
      },
      get sprite() {
        return curKey;
      },
      get cfg() {
        return cfg;
      }
    };

    if (debugCtl) {
      window.__petCtl = {
        pause(v) {
          cfg.paused = !!v;
        },
        setPose(e, frac) {
          const half = physW / 2;
          edge = e;
          angle = EDGE_ANGLE[e];
          if (isHoriz(e)) {
            A.y = e === 'bottom' ? work.bottom : work.top;
            A.x = work.left + half + (work.right - work.left - physW) * frac;
          } else {
            A.x = e === 'left' ? work.left : work.right;
            A.y = work.top + half + (work.bottom - work.top - physW) * frac;
          }
          dir = canonicalDir(e);
          setDir(dir);
          state = State.WALK;
          cfg.paused = true;
        },
        setWalk(e, d, frac) {
          cfg.paused = false;
          this.setPose(e, frac);
          cfg.paused = false;
          setDir(d);
          state = State.WALK;
        },
        dropAt(fx, fy) {
          cfg.paused = false;
          A.x = work.left + (work.right - work.left) * fx;
          A.y = work.top + (work.bottom - work.top) * fy;
          vx = 0;
          vy = 0;
          angle = 0;
          setSprite('body');
          state = State.FALL;
        },
        throwAt(fx, fy, sx, sy) {
          cfg.paused = false;
          A.x = work.left + (work.right - work.left) * fx;
          A.y = work.top + (work.bottom - work.top) * fy;
          vx = sx;
          vy = sy;
          angle = 0;
          setSprite('body');
          state = State.FALL;
        },
        rect() {
          const th = (angle * Math.PI) / 180;
          const c = Math.cos(th);
          const s = Math.sin(th);
          const pts = [
            [0, 0],
            [W, 0],
            [0, H],
            [W, H]
          ].map(([x, y]) => {
            const dx = x - W / 2;
            const dy = y - H;
            return [A.x + dx * c - dy * s, A.y + dx * s + dy * c];
          });
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          return {
            x: Math.round(Math.min(...xs)),
            y: Math.round(Math.min(...ys)),
            w: Math.round(Math.max(...xs) - Math.min(...xs)),
            h: Math.round(Math.max(...ys) - Math.min(...ys))
          };
        },
        info() {
          return {
            state,
            edge,
            dir,
            angle,
            mirror,
            sprite: curKey,
            x: A.x,
            y: A.y,
            vx,
            vy,
            W,
            H
          };
        },
        hit(x, y) {
          return hitTest(x, y, 0);
        },
        findOpaque() {
          const cx = A.x;
          const cy = A.y - physH * 0.45;
          for (let r = 0; r < 90; r += 5) {
            for (let a = 0; a < 360; a += 15) {
              const x = cx + r * Math.cos((a * Math.PI) / 180);
              const y = cy + r * Math.sin((a * Math.PI) / 180);
              if (hitTest(x, y, 0)) return { x, y };
            }
          }
          return null;
        },
        hitRatio() {
          let hit = 0;
          let total = 0;
          for (let gy = 0; gy < 30; gy++) {
            for (let gx = 0; gx < 40; gx++) {
              const x = work.left + ((work.right - work.left) * (gx + 0.5)) / 40;
              const y = work.top + ((work.bottom - work.top) * (gy + 0.5)) / 30;
              const inBox = Math.abs(x - A.x) < W / 2 + 4 && y < A.y + 4 && y > A.y - H - 4;
              if (!inBox) continue;
              total++;
              if (hitTest(x, y, 0)) hit++;
            }
          }
          return { hit, total, ratio: total ? hit / total : 0 };
        }
      };
    }
  }

  boot().catch((e) => {
    console.error('[pet] 启动失败', e);
  });
})();

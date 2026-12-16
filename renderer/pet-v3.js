'use strict';
/* 桌宠 v3 · 渲染进程
 * 新增：露出比例、爬墙开关、点击侧边掉落、酒杯与吸引、喝酒演出、自绘菜单
 */
(() => {
  const bridge = window.petBridge;

  const State = Object.freeze({
    FALL: 'fall',
    WALK: 'walk',
    TURN: 'turn',
    DRAG: 'drag',
    SNAP: 'snap',
    SETTLE: 'settle',
    DRINK: 'drink'
  });

  const STEP = 1 / 120;
  const TURN_DUR = 0.18;
  const SNAP_DUR = 0.15;
  const SETTLE_DUR = 0.3;
  const ATTACH_DIST = 100;
  const ATTRACT_R = 600;
  const ATTRACT_HYST = 60;
  const ATTRACT_DEADBAND = 40;
  const MASK_W = 96;
  const MASK_H = 72;
  const EDGE_ANGLE = { bottom: 0, left: 90, top: 180, right: 270 };
  const BODY_RATIO = 1.7;
  const GLASS_RATIO = 1 / 3;
  const ANIM_RATIO = 2.5;
  const GLASS_LIFETIME = 60 * 1000;
  const DRINK_HOLD = 0.2;
  const CLICK_TIME = 0.3;
  const CLICK_MOVE = 5;
  const GIVE_TOL = 10;

  const elPet = document.getElementById('pet');
  const elAnim = document.getElementById('anim');
  const elGlass = document.getElementById('glass');
  const elMenu = document.getElementById('menu');
  const elMenuMain = document.getElementById('menuMain');
  const elClip = document.getElementById('clip');
  const elWorld = document.getElementById('world');

  let cfg = {
    speed: 100,
    scale: 0.6,
    restitution: 0.35,
    randomReverse: false,
    climbWall: true,
    exposure: 100,
    alwaysOnTop: true,
    paused: false,
    heightPx: null
  };

  let meta = null;
  const masks = {};
  const work = { left: 0, top: 0, right: 0, bottom: 0 };
  const bounds = { x: 0, y: 0, w: 0, h: 0 };

  const head = { w: 0, h: 0 };
  const bodySize = { w: 0, h: 0, physW: 0, physH: 0 };
  const glassSize = { w: 0, h: 0 };
  const animSize = { w: 0, h: 0 };

  let curModel = 'head'; // head | body | anim
  let W = 0;
  let H = 0;
  let physW = 0;
  let physH = 0;
  let expo = 1;
  let maskKey = 'head';
  let currentAnim = null;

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

  let petDragging = false;
  let dragOffset = { x: 0, y: 0 };
  let samples = [];
  let press = null;

  let glass = null;
  let glassDragging = false;
  let glassOffset = { x: 0, y: 0 };
  let glassSamples = [];

  let drink = null;

  const cursor = { x: -9999, y: -9999 };
  let glassNear = false;

  let menuOpen = false;
  let openSub = null;

  let petFrame = -1;
  let petClock = 0;
  let cssPetW = -1;
  let cssPetH = -1;
  let cssGlassW = -1;
  let cssGlassH = -1;

  let debugCtl = false;
  let debugLog = false;
  let dbgClock = 0;
  let vhCache = { key: '', value: 0 };

  const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const isHoriz = (e) => e === 'bottom' || e === 'top';
  const canonicalDir = (e) => (e === 'bottom' || e === 'left' ? -1 : 1);
  const norm360 = (a) => ((a % 360) + 360) % 360;
  const assetUrl = (rel) => '../' + rel;

  function nearestAngle(cur, target) {
    const d = (((target - cur) % 360) + 540) % 360 - 180;
    return cur + d;
  }

  function dlog(...args) {
    if (debugLog) bridge.log(...args);
  }

  function decodeB64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------------- 几何 / 尺寸 ---------------- */

  function applyGeometry(geo) {
    const b = geo.bounds;
    const w = geo.work;
    bounds.x = b.x;
    bounds.y = b.y;
    bounds.w = b.width;
    bounds.h = b.height;
    work.left = w.x - b.x;
    work.top = w.y - b.y;
    work.right = work.left + w.width;
    work.bottom = work.top + w.height;
    elClip.style.left = work.left + 'px';
    elClip.style.top = work.top + 'px';
    elClip.style.width = (work.right - work.left) + 'px';
    elClip.style.height = (work.bottom - work.top) + 'px';
    elWorld.style.left = -work.left + 'px';
    elWorld.style.top = -work.top + 'px';
    elWorld.style.width = bounds.w + 'px';
    elWorld.style.height = bounds.h + 'px';
  }

  function computeSizes() {
    const baseH = cfg.heightPx || Math.max(150, Math.min(320, (work.bottom - work.top) * 0.18));
    const hh = Math.max(20, Math.round(baseH * (cfg.scale || 1)));
    const hc = meta.head.content;
    head.h = hh;
    head.w = Math.max(8, Math.round((hh * hc.w) / hc.h));
    const bh = Math.round(hh * BODY_RATIO);
    const bc = meta.body.content;
    bodySize.h = bh;
    bodySize.w = Math.max(8, Math.round((bh * bc.w) / bc.h));
    bodySize.physW = Math.round((bodySize.w * meta.body.phys.w) / bc.w);
    bodySize.physH = Math.round((bodySize.h * meta.body.phys.h) / bc.h);
    const gh = Math.max(18, Math.round(hh * GLASS_RATIO));
    const gc = meta.glass.content;
    glassSize.h = gh;
    glassSize.w = Math.max(10, Math.round((gh * gc.w) / gc.h));
    const ac = meta.raise.g1[0].canvas;
    animSize.h = Math.round(hh * ANIM_RATIO);
    animSize.w = Math.round((animSize.h * ac.w) / ac.h);
    if (glass) {
      glass.w = glassSize.w;
      glass.h = glassSize.h;
    }
    applyModel(curModel);
  }

  function applyModel(model) {
    curModel = model;
    if (model === 'head') {
      W = head.w;
      H = head.h;
      physW = W;
      physH = H;
      maskKey = 'head';
      expo = clamp((cfg.exposure ?? 100) / 100, 0.5, 1);
    } else if (model === 'body') {
      W = bodySize.w;
      H = bodySize.h;
      physW = bodySize.physW;
      physH = bodySize.physH;
      maskKey = 'body';
      expo = 1;
    } else {
      W = animSize.w;
      H = animSize.h;
      physW = W;
      physH = H;
      maskKey = currentAnim ? currentAnim.maskKey : 'head';
      expo = 1;
    }
    vhCache.key = '';
    if (model !== 'anim') {
      petFrame = -1;
      petClock = 0;
      elAnim.style.display = 'none';
      elPet.style.display = 'block';
    } else {
      elPet.style.display = 'none';
      elAnim.style.display = 'block';
    }
  }

  function visibleHalf() {
    if (expo >= 0.999) return W / 2;
    const key = maskKey + '|' + W + '|' + H + '|' + expo;
    if (vhCache.key === key) return vhCache.value;
    const m = masks[maskKey];
    let half = W / 2;
    if (m) {
      const rows = Math.max(1, Math.ceil(expo * MASK_H));
      let minX = MASK_W;
      let maxX = -1;
      for (let y = 0; y < rows; y++) {
        const off = y * MASK_W;
        for (let x = 0; x < MASK_W; x++) {
          if (m[off + x]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
      }
      if (maxX >= 0) {
        const cellW = W / MASK_W;
        const left = minX * cellW;
        const right = (maxX + 1) * cellW;
        half = Math.max(Math.abs(W / 2 - left), Math.abs(right - W / 2));
      }
    }
    vhCache = { key, value: half };
    return half;
  }

  function halfAlong() {
    return curModel === 'head' ? visibleHalf() : physW / 2;
  }

  function animAnchorX() {
    return clamp(A.x, work.left + animSize.w / 2, work.right - animSize.w / 2);
  }

  function petAnchor() {
    if (curModel === 'anim') return { x: animAnchorX(), y: work.bottom };
    return { x: A.x, y: A.y };
  }

  function petCenter() {
    const anchor = petAnchor();
    const th = (angle * Math.PI) / 180;
    return {
      x: anchor.x + (expo * H / 2) * Math.sin(th),
      y: anchor.y - (expo * H / 2) * Math.cos(th)
    };
  }

  /* ---------------- 方向 ---------------- */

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

  function decodeMasks() {
    for (const k of ['head', 'body', 'glass']) {
      if (meta[k] && meta[k].mask) masks[meta[k].maskKey || k] = decodeB64(meta[k].mask);
    }
    for (const kind of ['raise', 'drink']) {
      for (const g of ['g1', 'g2']) {
        for (const a of meta[kind][g] || []) masks[a.maskKey] = decodeB64(a.mask);
      }
    }
  }

  function initPosition() {
    applyModel('body');
    A.x = (work.left + work.right) / 2;
    A.y = clamp(work.bottom - (work.bottom - work.top) * 0.4, work.top + physH, work.bottom);
    vx = 0;
    vy = 0;
    angle = 0;
    edge = 'bottom';
    dir = -1;
    mirror = false;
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
          // 落地后沿底边左右起步方向随机
          const nextDir = Math.random() < 0.5 ? -1 : 1;
          setDir(nextDir);
          dlog('landing', nextDir);
          state = State.SETTLE;
          settleT = 0;
        }
      }
    }
  }

  function stepSettle(dt) {
    settleT += dt;
    if (settleT >= SETTLE_DUR) startWalk(cfg.climbWall ? edge : 'bottom', dir);
  }

  function startWalk(newEdge, direction) {
    edge = newEdge;
    dir = direction;
    angle = EDGE_ANGLE[newEdge];
    applyModel('head');
    if (!cfg.climbWall) {
      edge = 'bottom';
      angle = 0;
    }
    const half = halfAlong();
    if (isHoriz(edge)) {
      A.y = edge === 'bottom' ? work.bottom : work.top;
      A.x = clamp(A.x, work.left + half, work.right - half);
    } else {
      A.x = edge === 'left' ? work.left : work.right;
      A.y = clamp(A.y, work.top + half, work.bottom - half);
    }
    setDir(dir);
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

    const half = halfAlong();
    if (isHoriz(edge)) {
      const lo = work.left + half;
      const hi = work.right - half;
      if (dir < 0 && A.x <= lo) {
        A.x = lo;
        if (!cfg.climbWall) {
          if (edge === 'bottom') {
            setDir(1);
            return;
          }
          dropFromEdge();
          return;
        }
        beginTurn('low');
        return;
      }
      if (dir > 0 && A.x >= hi) {
        A.x = hi;
        if (!cfg.climbWall) {
          if (edge === 'bottom') {
            setDir(-1);
            return;
          }
          dropFromEdge();
          return;
        }
        beginTurn('high');
        return;
      }
      A.x = clamp(A.x, lo, hi);
    } else {
      const lo = work.top + half;
      const hi = work.bottom - half;
      if (dir < 0 && A.y <= lo) {
        A.y = lo;
        if (!cfg.climbWall) {
          dropFromEdge();
          return;
        }
        beginTurn('low');
        return;
      }
      if (dir > 0 && A.y >= hi) {
        A.y = hi;
        if (!cfg.climbWall) {
          dropFromEdge();
          return;
        }
        beginTurn('high');
        return;
      }
      A.y = clamp(A.y, lo, hi);
    }

    if (cfg.randomReverse && !glassNear && walkDist >= reverseAt) {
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
    const half = halfAlong();

    if (e0 === 'bottom') {
      if (side === 'low') {
        newEdge = 'left';
        C = { x: work.left, y: work.bottom };
        A.x = work.left + half;
      } else {
        newEdge = 'right';
        C = { x: work.right, y: work.bottom };
        A.x = work.right - half;
      }
      A.y = work.bottom;
    } else if (e0 === 'top') {
      if (side === 'high') {
        newEdge = 'right';
        C = { x: work.right, y: work.top };
        A.x = work.right - half;
      } else {
        newEdge = 'left';
        C = { x: work.left, y: work.top };
        A.x = work.left + half;
      }
      A.y = work.top;
    } else if (e0 === 'left') {
      if (side === 'low') {
        newEdge = 'top';
        C = { x: work.left, y: work.top };
        A.y = work.top + half;
      } else {
        newEdge = 'bottom';
        C = { x: work.left, y: work.bottom };
        A.y = work.bottom - half;
      }
      A.x = work.left;
    } else {
      if (side === 'high') {
        newEdge = 'bottom';
        C = { x: work.right, y: work.bottom };
        A.y = work.bottom - half;
      } else {
        newEdge = 'top';
        C = { x: work.right, y: work.top };
        A.y = work.top + half;
      }
      A.x = work.right;
    }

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
    turnBulge = Math.min(48, 2 * half * 0.13);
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
      const cw = animTo.ang > animFrom.ang;
      angle = norm360(animTo.ang);
      edge = pendingEdge;
      const base = canonicalDir(edge);
      dir = cw ? base : -base;
      setDir(dir);
      state = State.WALK;
      walkDist = 0;
      reverseAt = rand(400, 900);
    }
  }

  function finishTurnNow() {
    A.x = animTo.ax;
    A.y = animTo.ay;
    angle = norm360(animTo.ang);
    edge = pendingEdge;
    dir = canonicalDir(edge);
    setDir(dir);
    state = State.WALK;
    walkDist = 0;
    reverseAt = rand(400, 900);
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
      state = State.SETTLE;
      settleT = 0;
    }
  }

  function decideRelease() {
    if (!cfg.climbWall) {
      state = State.FALL;
      return;
    }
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

  /* ---------------- 掉落（点击侧边/顶边、关爬墙、回任务栏） ---------------- */

  function dropFromEdge() {
    if (state === State.DRINK) {
      interruptDrink();
    }
    applyModel('body');
    angle = 0;
    vx = 0;
    vy = 0;
    A.x = clamp(A.x, work.left + physW / 2, work.right - physW / 2);
    A.y = clamp(A.y, work.top + physH, work.bottom);
    edge = 'bottom';
    state = State.FALL;
    petDragging = false;
    press = null;
    dlog('drop-from-edge', edge);
  }

  function homePet() {
    if (state === State.DRINK) interruptDrink();
    applyModel('body');
    angle = 0;
    vx = 0;
    vy = 0;
    A.x = (work.left + work.right) / 2;
    A.y = work.top + physH + 8;
    edge = 'bottom';
    state = State.FALL;
    press = null;
    dlog('home');
  }

  /* ---------------- 酒杯 ---------------- */

  function spawnGlassAt(x, y) {
    glass = {
      x: clamp(x, work.left + glassSize.w / 2, work.right - glassSize.w / 2),
      y: clamp(y, work.top + glassSize.h / 2, work.bottom - glassSize.h / 2),
      w: glassSize.w,
      h: glassSize.h,
      vx: 0,
      vy: 0,
      born: performance.now(),
      mode: 'attached',
      frame: -1,
      clock: 0
    };
    glassDragging = false;
    dlog('glass-spawn', Math.round(glass.x), Math.round(glass.y));
  }

  function releaseGlass(velX, velY) {
    if (!glass) return;
    const wasMode = glass.mode;
    glassDragging = false;
    glass.mode = 'free';
    glass.vx = velX;
    glass.vy = velY;
    dlog('glass-release', 'from=' + wasMode, Math.round(glass.x), Math.round(glass.y));
    if (canAcceptDrink() && glassTouchesPet()) triggerDrink();
  }

  function stepGlass(dt) {
    if (!glass) return;
    if (performance.now() - glass.born >= GLASS_LIFETIME) {
      dlog('glass-expired', glass.mode);
      glass = null;
      glassDragging = false;
      glassSamples = [];
      return;
    }
    if (glass.mode === 'attached') {
      glass.x = clamp(cursor.x, work.left + glass.w / 2, work.right - glass.w / 2);
      glass.y = clamp(cursor.y, work.top + glass.h / 2, work.bottom - glass.h / 2);
    } else if (glass.mode === 'free') {
      const e = cfg.restitution;
      glass.vy += gravity() * dt;
      if (glass.vy > terminalVy()) glass.vy = terminalVy();
      glass.vx *= Math.exp(-1.2 * dt);
      glass.x += glass.vx * dt;
      glass.y += glass.vy * dt;
      const hw = glass.w / 2;
      const hh = glass.h / 2;
      if (glass.x - hw < work.left) {
        glass.x = work.left + hw;
        if (glass.vx < 0) glass.vx = -glass.vx * e;
      }
      if (glass.x + hw > work.right) {
        glass.x = work.right - hw;
        if (glass.vx > 0) glass.vx = -glass.vx * e;
      }
      if (glass.y - hh < work.top) {
        glass.y = work.top + hh;
        if (glass.vy < 0) glass.vy = -glass.vy * e;
      }
      if (glass.y + hh > work.bottom) {
        glass.y = work.bottom - hh;
        if (glass.vy > 0) {
          glass.vy = -glass.vy * e;
          glass.vx *= 0.86;
          if (Math.abs(glass.vy) < 90 && Math.abs(glass.vx) < 40) {
            glass.vy = 0;
            glass.vx = 0;
            glass.mode = 'rest';
          }
        }
      }
    }
    if (glass && (glass.mode === 'free' || glass.mode === 'rest') && canAcceptDrink() && glassTouchesPet()) {
      triggerDrink();
    }
  }

  function glassTouchesPet() {
    if (!glass) return false;
    const xs = [glass.x - glass.w / 2 - GIVE_TOL, glass.x, glass.x + glass.w / 2 + GIVE_TOL];
    const ys = [glass.y - glass.h / 2 - GIVE_TOL, glass.y, glass.y + glass.h / 2 + GIVE_TOL];
    for (let i = 0; i < xs.length; i++) {
      for (let j = 0; j < ys.length; j++) {
        if (hitTestPet(xs[i], ys[j], 2)) return true;
      }
    }
    const c = petCenter();
    if (Math.abs(c.x - glass.x) <= glass.w / 2 + GIVE_TOL && Math.abs(c.y - glass.y) <= glass.h / 2 + GIVE_TOL) return true;
    return false;
  }

  function canAcceptDrink() {
    return state === State.WALK || state === State.TURN || state === State.SETTLE;
  }

  /* ---------------- 吸引 ---------------- */

  function stepAttract(dt) {
    if (!glass) {
      glassNear = false;
      return;
    }
    if (cfg.paused) return;
    if (state !== State.WALK && state !== State.TURN) {
      glassNear = false;
      return;
    }
    const c = petCenter();
    const dx = glass.x - c.x;
    const dy = glass.y - c.y;
    const dist = Math.hypot(dx, dy);
    if (glassNear) {
      if (dist > ATTRACT_R + ATTRACT_HYST) {
        glassNear = false;
        return;
      }
    } else if (dist <= ATTRACT_R) {
      glassNear = true;
    } else {
      return;
    }
    if (state === State.TURN) finishTurnNow();
    const proj = isHoriz(edge) ? dx : dy;
    if (Math.abs(proj) < ATTRACT_DEADBAND) return;
    const want = proj > 0 ? 1 : -1;
    if (want !== dir) setDir(want);
  }

  /* ---------------- 喝酒 ---------------- */

  function triggerDrink() {
    if (state === State.DRINK) return;
    if (!glass) return;
    glass = null;
    glassDragging = false;
    petDragging = false;
    press = null;
    const onBottom = (state === State.WALK || state === State.SETTLE) && edge === 'bottom';
    const keepDir = onBottom ? dir : -1;
    if (!onBottom) {
      A.x = (work.left + work.right) / 2;
      A.y = work.bottom;
      angle = 0;
      edge = 'bottom';
      mirror = false;
    }
    vx = 0;
    vy = 0;
    dlog('trigger-drink', 'onBottom=' + onBottom, 'keepDir=' + keepDir, Math.round(A.x), Math.round(A.y));
    const group = Math.random() < 0.5 ? 'g1' : 'g2';
    const raiseArr = meta.raise[group];
    const drinkArr = meta.drink[group];
    const raise = raiseArr[Math.floor(Math.random() * raiseArr.length)];
    drink = { phase: 'raise', t: 0, raise, drinkAnim: null, nextArr: drinkArr, keepDir };
    state = State.DRINK;
    currentAnim = raise;
    applyModel('anim');
    elAnim.src = assetUrl(raise.gif);
  }

  function stepDrink(dt) {
    if (!drink) {
      state = State.WALK;
      return;
    }
    drink.t += dt;
    if (drink.phase === 'raise') {
      if (drink.t >= drink.raise.duration / 1000) {
        elAnim.src = assetUrl(drink.raise.last);
        drink.phase = 'hold';
        drink.t = 0;
      }
    } else if (drink.phase === 'hold') {
      if (drink.t >= DRINK_HOLD) {
        const arr = drink.nextArr;
        drink.drinkAnim = arr[Math.floor(Math.random() * arr.length)];
        currentAnim = drink.drinkAnim;
        maskKey = currentAnim.maskKey;
        elAnim.src = assetUrl(drink.drinkAnim.gif);
        drink.phase = 'drink';
        drink.t = 0;
      }
    } else if (drink.phase === 'drink') {
      if (drink.t >= drink.drinkAnim.duration / 1000) finishDrink();
    }
  }

  function finishDrink() {
    const keepDir = drink ? drink.keepDir : -1;
    drink = null;
    currentAnim = null;
    elAnim.style.display = 'none';
    elAnim.src = '';
    applyModel('head');
    edge = 'bottom';
    angle = 0;
    A.y = work.bottom;
    A.x = clamp(A.x, work.left + halfAlong(), work.right - halfAlong());
    setDir(keepDir);
    state = State.WALK;
    walkDist = 0;
    reverseAt = rand(400, 900);
    dlog('finish-drink', 'dir=' + keepDir, Math.round(A.x), Math.round(A.y));
  }

  function interruptDrink() {
    if (state !== State.DRINK) return;
    drink = null;
    currentAnim = null;
    elAnim.style.display = 'none';
    elAnim.src = '';
  }

  /* ---------------- 主循环 ---------------- */

  function update(dt) {
    if (press && press.target === 'pet' && !petDragging && !glassDragging) {
      if (!hitTestPet(press.x, press.y, 2) || performance.now() - press.t >= CLICK_TIME * 1000) {
        if (hitTestPet(press.x, press.y, 2)) beginPetDrag(press.x, press.y);
        else press = null;
      }
    }

    if (!(cfg.paused && (state === State.WALK || state === State.SETTLE))) {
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
        case State.DRINK:
          stepDrink(dt);
          break;
        default:
          break;
      }
    }
    if (state === State.WALK || state === State.TURN) stepAttract(dt);
    else glassNear = false;
    stepGlass(dt);
  }

  function stepFrames(dt) {
    if (curModel !== 'anim') {
      const m = curModel === 'head' ? meta.head : meta.body;
      const total = m.durations.reduce((a, b) => a + b, 0) / 1000 || 0.3;
      petClock += dt;
      petClock %= total;
      let acc = 0;
      let idx = 0;
      for (let i = 0; i < m.durations.length; i++) {
        acc += m.durations[i] / 1000;
        idx = i;
        if (petClock < acc) break;
      }
      if (idx !== petFrame) {
        petFrame = idx;
        elPet.src = assetUrl(m.frames[idx]);
      }
    }
    if (glass) {
      const m = meta.glass;
      const total = m.durations.reduce((a, b) => a + b, 0) / 1000 || 1.9;
      glass.clock += dt;
      glass.clock %= total;
      let acc = 0;
      let idx = 0;
      for (let i = 0; i < m.durations.length; i++) {
        acc += m.durations[i] / 1000;
        idx = i;
        if (glass.clock < acc) break;
      }
      if (idx !== glass.frame) {
        glass.frame = idx;
        elGlass.src = assetUrl(m.frames[idx]);
      }
    }
  }

  function render() {
    if (curModel === 'anim') {
      const ax = animAnchorX();
      elAnim.style.width = animSize.w + 'px';
      elAnim.style.height = animSize.h + 'px';
      elAnim.style.left = ax - animSize.w / 2 + 'px';
      elAnim.style.top = work.bottom - animSize.h + 'px';
    } else {
      if (cssPetW !== W || cssPetH !== H) {
        elPet.style.width = W + 'px';
        elPet.style.height = H + 'px';
        cssPetW = W;
        cssPetH = H;
      }
      elPet.style.transformOrigin = W / 2 + 'px ' + expo * H + 'px';
      const tx = A.x - W / 2;
      const ty = A.y - expo * H;
      elPet.style.transform =
        'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0)' +
        ' rotate(' + angle.toFixed(2) + 'deg)' +
        ' scaleX(' + (mirror ? -1 : 1) + ')';
    }
    if (glass) {
      elGlass.style.display = 'block';
      if (cssGlassW !== glassSize.w || cssGlassH !== glassSize.h) {
        elGlass.style.width = glassSize.w + 'px';
        elGlass.style.height = glassSize.h + 'px';
        cssGlassW = glassSize.w;
        cssGlassH = glassSize.h;
      }
      elGlass.style.transform =
        'translate3d(' + (glass.x - glassSize.w / 2).toFixed(2) + 'px,' + (glass.y - glassSize.h / 2).toFixed(2) + 'px,0)';
    } else {
      elGlass.style.display = 'none';
    }
  }

  function buildGeom() {
    const anchor = petAnchor();
    const g = {
      x: anchor.x,
      y: anchor.y,
      a: angle,
      m: mirror ? 1 : 0,
      w: W,
      h: H,
      e: expo,
      mask: maskKey,
      drag: petDragging || glassDragging ? 1 : 0,
      menu: menuOpen ? 1 : 0,
      glass: null
    };
    if (glass) {
      g.glass = {
        x: glass.x,
        y: glass.y,
        w: glassSize.w,
        h: glassSize.h,
        pad: 6,
        attached: glass.mode === 'attached' ? 1 : 0
      };
    }
    return g;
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
    stepFrames(dt);
    render();
    bridge.geom(buildGeom());
    if (debugLog) {
      dbgClock += dt;
      if (dbgClock >= 2) {
        dbgClock = 0;
        bridge.log('state', state, edge, dir, Math.round(A.x), Math.round(A.y), Math.round(angle), expo, curModel, W, H, maskKey, 'glass', glass ? glass.mode : 'none');
      }
    }
    requestAnimationFrame(frame);
  }

  /* ---------------- 命中与输入 ---------------- */

  function hitTestPet(px, py, pad) {
    if (!masks[maskKey]) return false;
    const anchor = petAnchor();
    const th = (-angle * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const dx = px - anchor.x;
    const dy = py - anchor.y;
    const u = dx * c - dy * s;
    const v = dx * s + dy * c;
    let lx = u + W / 2;
    const ly = v + expo * H;
    if (mirror) lx = W - lx;
    if (lx < 0 || lx > W || ly < 0 || ly > expo * H) return false;
    const mx = Math.floor((lx / W) * MASK_W);
    const my = Math.floor((ly / H) * MASK_H);
    const m = masks[maskKey];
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

  function hitTestGlass(px, py) {
    if (!glass) return false;
    return (
      Math.abs(px - glass.x) <= glassSize.w / 2 + 6 && Math.abs(py - glass.y) <= glassSize.h / 2 + 6
    );
  }

  function estimateVel(arr, axis) {
    if (arr.length < 2) return 0;
    const last = arr[arr.length - 1];
    let first = arr[0];
    for (const s of arr) {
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

  function beginPetDrag(x, y) {
    if (state === State.DRINK) interruptDrink();
    petDragging = true;
    press = null;
    state = State.DRAG;
    applyModel('body');
    angle = 0;
    A.x = clamp(A.x, work.left + physW / 2, work.right - physW / 2);
    A.y = clamp(A.y, work.top + physH, work.bottom);
    dragOffset = { x: x - A.x, y: y - A.y };
    samples = [{ t: performance.now(), x, y }];
    dlog('pet-drag-start', Math.round(A.x), Math.round(A.y));
  }

  function handlePetClick() {
    dlog('pet-click', state, edge);
    if (state === State.WALK && edge !== 'bottom') {
      dropFromEdge();
      return;
    }
    if (state === State.TURN) {
      dropFromEdge();
      return;
    }
  }

  function onMouseDown(e) {
    if (e.button !== 0) return;
    dlog('mousedown', e.clientX, e.clientY, 'state=' + state, 'menu=' + menuOpen, 'target=' + (e.target && e.target.id));
    if (menuOpen) {
      if (!elMenu.contains(e.target)) closeMenu();
      return;
    }
    if (hitTestGlass(e.clientX, e.clientY)) {
      if (glass.mode === 'attached') {
        dlog('glass-drop-click');
        releaseGlass(0, 0);
        e.preventDefault();
        return;
      }
      dlog('glass-drag-start');
      glassDragging = true;
      glass.mode = 'drag';
      glassOffset = { x: e.clientX - glass.x, y: e.clientY - glass.y };
      glassSamples = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
      press = null;
      e.preventDefault();
      return;
    }
    if (hitTestPet(e.clientX, e.clientY, 0)) {
      press = { x: e.clientX, y: e.clientY, t: performance.now(), target: 'pet' };
      e.preventDefault();
    }
  }

  function onMouseMove(e) {
    if (petDragging) {
      A.x = clamp(e.clientX - dragOffset.x, work.left + physW / 2, work.right - physW / 2);
      A.y = clamp(e.clientY - dragOffset.y, work.top + physH, work.bottom);
      const now = performance.now();
      samples.push({ t: now, x: e.clientX, y: e.clientY });
      while (samples.length > 2 && now - samples[0].t > 120) samples.shift();
      return;
    }
    if (glassDragging && glass) {
      glass.x = clamp(e.clientX - glassOffset.x, work.left + glassSize.w / 2, work.right - glassSize.w / 2);
      glass.y = clamp(e.clientY - glassOffset.y, work.top + glassSize.h / 2, work.bottom - glassSize.h / 2);
      const now = performance.now();
      glassSamples.push({ t: now, x: e.clientX, y: e.clientY });
      while (glassSamples.length > 2 && now - glassSamples[0].t > 120) glassSamples.shift();
      return;
    }
    if (press && press.target === 'pet') {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_MOVE) {
        beginPetDrag(press.x, press.y);
      }
    }
  }

  function onMouseUp(e) {
    if (e.button !== 0) return;
    if (glassDragging && glass) {
      const vx2 = estimateVel(glassSamples, 'x');
      const vy2 = estimateVel(glassSamples, 'y');
      releaseGlass(vx2, vy2);
      return;
    }
    if (petDragging) {
      petDragging = false;
      vx = estimateVel(samples, 'x');
      vy = estimateVel(samples, 'y');
      decideRelease();
      dlog('pet-drag-end', Math.round(A.x), Math.round(A.y));
      return;
    }
    if (press && press.target === 'pet') {
      const dt = performance.now() - press.t;
      const dist = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      const p = press;
      press = null;
      if (dt <= CLICK_TIME * 1000 && dist <= CLICK_MOVE) handlePetClick();
    }
  }

  /* ---------------- 菜单 ---------------- */

  function setSlider(key, value, fmt) {
    const sub = elMenu.querySelector('.sub[data-panel="' + key + '"]');
    if (!sub) return;
    const input = sub.querySelector('input[type=range]');
    const val = sub.querySelector('.sub-val');
    if (input) input.value = value;
    if (val) val.textContent = fmt(value);
  }

  function updateMenuUI() {
    elMenuMain.querySelectorAll('[data-toggle]').forEach((el) => {
      el.classList.toggle('on', !!cfg[el.dataset.toggle]);
    });
    const pauseLabel = elMenuMain.querySelector('[data-action="pause"] .label');
    if (pauseLabel) pauseLabel.textContent = cfg.paused ? '继续移动' : '暂停移动';
    setSlider('speed', cfg.speed, (v) => v + ' px/s');
    setSlider('size', Math.round(cfg.scale * 100), (v) => v + '%');
    setSlider('rest', cfg.restitution, (v) => Number(v).toFixed(2));
    setSlider('expose', cfg.exposure, (v) => Math.round(v) + '%');
  }

  function hideSubs() {
    elMenu.querySelectorAll('.sub').forEach((s) => s.classList.add('hidden'));
    openSub = null;
  }

  function showSub(key, item) {
    hideSubs();
    const sub = elMenu.querySelector('.sub[data-panel="' + key + '"]');
    if (!sub) return;
    sub.classList.remove('hidden');
    const mainLeft = parseFloat(elMenuMain.style.left) || 0;
    const mainTop = parseFloat(elMenuMain.style.top) || 0;
    const mw = elMenuMain.offsetWidth;
    const sw = sub.offsetWidth;
    const sh = sub.offsetHeight;
    let sx = mainLeft + mw + 2;
    if (sx + sw > work.right - 4) sx = mainLeft - sw - 2;
    let sy = mainTop + item.offsetTop;
    if (sy + sh > work.bottom - 4) sy = work.bottom - 4 - sh;
    if (sy < work.top + 4) sy = work.top + 4;
    sub.style.left = sx + 'px';
    sub.style.top = sy + 'px';
    openSub = key;
  }

  function openMenu(x, y) {
    menuOpen = true;
    updateMenuUI();
    hideSubs();
    elMenu.classList.remove('hidden');
    elMenuMain.style.left = '0px';
    elMenuMain.style.top = '0px';
    const mw = elMenuMain.offsetWidth;
    const mh = elMenuMain.offsetHeight;
    const px = clamp(x, work.left + 4, work.right - mw - 4);
    const py = clamp(y, work.top + 4, work.bottom - mh - 4);
    elMenuMain.style.left = px + 'px';
    elMenuMain.style.top = py + 'px';
    bridge.menuOpen(true);
    dlog('menu-open', Math.round(px), Math.round(py));
  }

  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    hideSubs();
    elMenu.classList.add('hidden');
    bridge.menuOpen(false);
    dlog('menu-close');
  }

  function buildMenu() {
    elMenu.addEventListener('mouseleave', hideSubs);
    elMenuMain.querySelectorAll('.mi').forEach((item) => {
      item.addEventListener('mouseenter', () => {
        if (item.dataset.sub) showSub(item.dataset.sub, item);
        else hideSubs();
      });
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        if (item.dataset.sub) {
          showSub(item.dataset.sub, item);
          return;
        }
        if (item.dataset.toggle) {
          const key = item.dataset.toggle;
          const patch = { [key]: !cfg[key] };
          applyConfig(patch);
          bridge.saveConfig(patch);
          updateMenuUI();
          closeMenu();
          return;
        }
        const action = item.dataset.action;
        if (action === 'drink') {
          closeMenu();
          spawnGlassAt(cursor.x, cursor.y);
        } else if (action === 'pause') {
          const patch = { paused: !cfg.paused };
          applyConfig(patch);
          bridge.saveConfig(patch);
          updateMenuUI();
          closeMenu();
        } else if (action === 'home') {
          closeMenu();
          homePet();
        } else if (action === 'quit') {
          closeMenu();
          bridge.quit();
        }
      });
    });
    elMenu.querySelectorAll('input[type=range]').forEach((sl) => {
      sl.addEventListener('input', () => {
        const key = sl.dataset.cfg;
        const v = parseFloat(sl.value);
        let patch;
        if (key === 'size') {
          const base = cfg.heightPx || Math.max(150, Math.min(320, (work.bottom - work.top) * 0.18));
          patch = { scale: v / 100, heightPx: Math.round(base) };
        } else if (key === 'expose') {
          patch = { exposure: v };
        } else if (key === 'rest') {
          patch = { restitution: v };
        } else {
          patch = { [key]: v };
        }
        applyConfig(patch);
        bridge.saveConfig(patch);
      });
    });
  }

  function bindInput() {
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      dlog('contextmenu', e.clientX, e.clientY, 'state=' + state, 'menu=' + menuOpen);
      if (menuOpen) {
        if (!elMenu.contains(e.target)) closeMenu();
        return;
      }
      if (hitTestGlass(e.clientX, e.clientY)) {
        dlog('glass-contextmenu');
        return;
      }
      if (hitTestPet(e.clientX, e.clientY, 0)) openMenu(e.clientX, e.clientY);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && menuOpen) {
        dlog('esc-key');
        closeMenu();
      }
    });
    window.addEventListener('focus', () => dlog('window-focus'));
    window.addEventListener('blur', () => {
      dlog('window-blur');
      if (petDragging) {
        petDragging = false;
        vx = 0;
        vy = 0;
        decideRelease();
      }
      if (glassDragging && glass) {
        releaseGlass(0, 0);
      }
      if (press) press = null;
      if (menuOpen) closeMenu();
    });
    document.addEventListener('visibilitychange', () => dlog('visibility', document.visibilityState));
    window.addEventListener('error', (e) => dlog('error', e.message, e.filename, e.lineno));
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      dlog('rejection', r && r.message ? r.message : String(r));
    });
  }

  /* ---------------- 配置 / 几何 ---------------- */

  function reclamp() {
    const half = halfAlong();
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
    } else if (!petDragging && state !== State.DRAG) {
      if (curModel === 'body') {
        A.x = clamp(A.x, work.left + physW / 2, work.right - physW / 2);
        A.y = clamp(A.y, work.top + physH, work.bottom);
      } else {
        A.x = clamp(A.x, work.left + half, work.right - half);
        A.y = clamp(A.y, work.top + H, work.bottom);
      }
    }
    if (glass) {
      glass.x = clamp(glass.x, work.left + glassSize.w / 2, work.right - glassSize.w / 2);
      glass.y = clamp(glass.y, work.top + glassSize.h / 2, work.bottom - glassSize.h / 2);
    }
  }

  function handleClimbWallOff() {
    if (state === State.DRINK || state === State.FALL || state === State.DRAG) return;
    if (state === State.SETTLE) {
      if (edge !== 'bottom') dropFromEdge();
      return;
    }
    if (state === State.WALK && edge === 'bottom') return;
    if (state === State.WALK || state === State.TURN || state === State.SNAP) {
      dropFromEdge();
    }
  }

  function applyConfig(next) {
    const prev = cfg;
    cfg = { ...cfg, ...next };
    const sizeChanged = next.scale !== prev.scale || (next.heightPx || null) !== (prev.heightPx || null);
    if (sizeChanged) {
      computeSizes();
      reclamp();
    }
    if (curModel === 'head') expo = clamp((cfg.exposure ?? 100) / 100, 0.5, 1);
    if (curModel === 'anim') maskKey = currentAnim ? currentAnim.maskKey : maskKey;
    vhCache.key = '';
    if (prev.climbWall && !cfg.climbWall) handleClimbWallOff();
    updateMenuUI();
  }

  /* ---------------- 启动 ---------------- */

  async function boot() {
    const data = await bridge.boot();
    meta = data.meta;
    cfg = { ...cfg, ...data.config };
    debugCtl = !!data.debug;
    debugLog = !!data.debugLog;
    applyGeometry(data.geometry);
    decodeMasks();
    computeSizes();
    initPosition();
    bridge.onCursor((p) => {
      cursor.x = p.x;
      cursor.y = p.y;
    });
    bridge.onConfig((next) => applyConfig(next));
    bridge.onGeometry((geo) => {
      applyGeometry(geo);
      computeSizes();
      reclamp();
    });
    buildMenu();
    bindInput();
    requestAnimationFrame(frame);
    dlog('boot', 'debug=' + debugCtl, 'debugLog=' + debugLog, 'alwaysOnTop=' + cfg.alwaysOnTop, 'climbWall=' + cfg.climbWall, 'exposure=' + cfg.exposure, 'scale=' + cfg.scale);

    if (debugCtl) exposeCtl();
  }

  function exposeCtl() {
    window.__petCtl = {
      pause(v) {
        cfg.paused = !!v;
      },
      setPose(e, frac, exposurePct) {
        applyModel('head');
        edge = e;
        angle = EDGE_ANGLE[e];
        if (exposurePct != null) {
          cfg.exposure = exposurePct;
          expo = clamp(exposurePct / 100, 0.5, 1);
        }
        const half = halfAlong();
        if (isHoriz(e)) {
          A.y = e === 'bottom' ? work.bottom : work.top;
          A.x = work.left + half + (work.right - work.left - 2 * half) * frac;
        } else {
          A.x = e === 'left' ? work.left : work.right;
          A.y = work.top + half + (work.bottom - work.top - 2 * half) * frac;
        }
        dir = canonicalDir(e);
        setDir(dir);
        state = State.WALK;
        cfg.paused = true;
      },
      setWalk(e, d, frac, exposurePct) {
        this.setPose(e, frac, exposurePct);
        dir = d;
        setDir(dir);
        cfg.paused = false;
      },
      setConfig(patch) {
        applyConfig(patch);
        bridge.saveConfig(patch);
      },
      findOpaque() {
        const c = petCenter();
        for (let r = 0; r < 90; r += 6) {
          for (let a = 0; a < 360; a += 20) {
            const x = c.x + r * Math.cos((a * Math.PI) / 180);
            const y = c.y + r * Math.sin((a * Math.PI) / 180);
            if (hitTestPet(x, y, 0)) return { x, y };
          }
        }
        return { x: c.x, y: c.y };
      },
      glassAt(x, y) {
        spawnGlassAt(x, y);
      },
      glassRest(x, y) {
        spawnGlassAt(x, y);
        glass.mode = 'rest';
        glass.vx = 0;
        glass.vy = 0;
      },
      giveGlass() {
        const c = petCenter();
        spawnGlassAt(c.x, c.y);
        releaseGlass(0, 0);
      },
      spawnGlass() {
        spawnGlassAt(cursor.x, cursor.y);
      },
      dropGlass() {
        if (glass && glass.mode === 'attached') releaseGlass(0, 0);
      },
      triggerDrink() {
        if (state === State.DRINK) return;
        spawnGlassAt(A.x, work.bottom - 120);
        triggerDrink();
      },
      openMenuAtCenter() {
        const c = petCenter();
        openMenu(c.x, c.y);
      },
      closeMenu() {
        closeMenu();
      },
      petCenter() {
        return petCenter();
      },
      info() {
        return {
          state,
          edge,
          dir,
          angle,
          mirror,
          expo,
          x: A.x,
          y: A.y,
          menuOpen,
          glass: glass ? { x: glass.x, y: glass.y, mode: glass.mode } : null,
          drink: drink ? { phase: drink.phase, raise: drink.raise.id, drink: drink.drinkAnim && drink.drinkAnim.id } : null,
          W,
          H
        };
      },
      hitTest(x, y) {
        return hitTestPet(x, y, 0);
      }
    };
  }

  boot().catch((e) => {
    console.error('[pet] 启动失败', e);
  });
})();

'use strict';
/* 桌宠 v3 · 主进程 */
const { app, BrowserWindow, screen, ipcMain, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const logger = require('./logger-v3.js');

app.commandLine.appendSwitch('no-sandbox');

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.probe');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function ensureUserData() {
  if (process.argv.some((a) => a.startsWith('--user-data-dir'))) return;
  const base = app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath();
  const portable = path.join(base, '.profile');
  if (writable(portable)) {
    app.setPath('userData', portable);
    return;
  }
  if (writable(app.getPath('userData'))) return;
  const alt = path.join(app.getPath('temp'), 'FemmeSoule');
  if (writable(alt)) app.setPath('userData', alt);
}

const ROOT = __dirname;
const META_PATH = path.join(ROOT, 'assets-v3', 'sprite-meta-v3.json');
const ICON_PATH = path.join(ROOT, 'assets-v3', 'icon.ico');
const MASK_W = 96;
const MASK_H = 72;
const LOG_MAX_BYTES = 1024 * 1024;

const DEFAULTS = {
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

let win = null;
let config = { ...DEFAULTS };
let configPath = null;
let geom = null;
const masks = {};
let cursorInside = false;
let dbg = process.env.PET_DEBUG_LOG === '1';

function log(...args) {
  if (!dbg) return;
  logger.write('main', args);
  console.log('[pet]', ...args);
}

function resolveLogPath() {
  if (app.isPackaged) {
    const dir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
    return path.join(dir, 'pet-v3.log');
  }
  return path.join(ROOT, 'pet-v3.log');
}

/* ---------------- 配置 ---------------- */

function resolveConfigPath() {
  const candidates = [
    path.join(ROOT, 'config-v3.json'),
    path.join(app.getPath('userData'), 'config-v3.json'),
    path.join(app.getPath('appData'), 'desktop-pet-v3', 'config-v3.json')
  ];
  for (const p of candidates) {
    if (writable(path.dirname(p))) return p;
  }
  return candidates[candidates.length - 1];
}

function loadConfig() {
  configPath = resolveConfigPath();
  let migrated = false;
  try {
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      config = { ...DEFAULTS, ...raw };
      if (config.lookAtMouse !== undefined) delete config.lookAtMouse;
      // 旧版本弹性系数滑块把值写到了 rest 键上，这里迁移回 restitution
      if (raw.rest !== undefined) {
        // rest 是滑块真正写下的值，以它为准（restitution 很可能只是旧的默认值）
        config.restitution = raw.rest;
        delete config.rest;
        migrated = true;
      }
      config = { ...DEFAULTS, ...config };
    }
  } catch (e) {
    console.warn('[pet] 读取配置失败，使用默认值：', e.message);
    log('config-load-error', e.message);
    config = { ...DEFAULTS };
  }
  log('config', config);
  if (migrated) saveConfig();
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (e) {
    console.warn('[pet] 保存配置失败：', e.message);
    log('config-save-error', e.message);
  }
}

/* ---------------- 窗口 ---------------- */

function displayBounds() {
  const d = screen.getPrimaryDisplay();
  return {
    bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    work: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
    scaleFactor: d.scaleFactor
  };
}

/* 窗口始终可激活；置顶开关只控制层级，不再切换可聚焦状态（切换会丢左键） */
function syncWindowMode(reason) {
  if (!win || win.isDestroyed()) return;
  if (config.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  else win.setAlwaysOnTop(false);
  log('window-mode', reason, 'alwaysOnTop=' + config.alwaysOnTop, 'focusable=' + win.isFocusable());
}

function createWindow() {
  const { bounds } = displayBounds();
  win = new BrowserWindow({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: !!config.alwaysOnTop,
    focusable: true,
    icon: ICON_PATH,
    hasShadow: false,
    show: false,
    title: 'FemmeSoule',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(ROOT, 'preload-v3.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  syncWindowMode('create');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(ROOT, 'renderer', 'index-v3.html'));
  win.once('ready-to-show', () => win.showInactive());
  win.on('closed', () => {
    log('window-closed');
    win = null;
  });
  win.on('focus', () => {
    log('window-focus');
  });
  win.on('blur', () => log('window-blur'));
  win.on('show', () => {
    log('window-show');
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log('render-gone', details);
  });
  win.webContents.on('did-finish-load', () => log('did-finish-load'));
}

function applyBounds() {
  if (!win) return;
  const { bounds } = displayBounds();
  win.setBounds({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height)
  });
}

function reassertWindow() {
  if (!win || win.isDestroyed()) return;
  applyBounds();
  syncWindowMode('reassert');
  win.setIgnoreMouseEvents(!cursorInside, { forward: true });
  if (!win.isVisible()) win.showInactive();
  log('reassert');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function patchConfig(patch) {
  patch = patch || {};
  config = { ...config, ...patch };
  saveConfig();
  log('config-patch', patch);
  if ('alwaysOnTop' in patch) {
    syncWindowMode('alwaysOnTop');
    if (config.alwaysOnTop) win.showInactive();
  }
  send('pet:config', config);
}

/* ---------------- 命中测试（主进程轮询光标） ---------------- */

ipcMain.on('pet:geom', (_e, g) => {
  geom = g;
});

function hitPet(g, px, py) {
  if (!g || !g.mask) return false;
  const m = masks[g.mask];
  if (!m) return false;
  const th = (-g.a * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const dx = px - g.x;
  const dy = py - g.y;
  const u = dx * c - dy * s;
  const v = dx * s + dy * c;
  let lx = u + g.w / 2;
  const ly = v + g.e * g.h;
  if (g.m) lx = g.w - lx;
  if (lx < 0 || lx > g.w || ly < 0 || ly > g.e * g.h) return false;
  const mx = Math.floor((lx / g.w) * MASK_W);
  const my = Math.floor((ly / g.h) * MASK_H);
  if (mx < 0 || mx >= MASK_W || my < 0 || my >= MASK_H) return false;
  return !!m[my * MASK_W + mx];
}

function hitGlass(g, px, py) {
  const gl = g && g.glass;
  if (!gl) return false;
  if (gl.attached) return true; // 酒杯吸在鼠标上时，光标在哪它就在哪
  const pad = gl.pad || 0;
  return Math.abs(px - gl.x) <= gl.w / 2 + pad && Math.abs(py - gl.y) <= gl.h / 2 + pad;
}

function startCursorWatch() {
  let tick = 0;
  setInterval(() => {
    if (!win || win.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    const { bounds } = displayBounds();
    const lx = p.x - bounds.x;
    const ly = p.y - bounds.y;
    send('pet:cursor', { x: lx, y: ly });
    let inside = false;
    if (geom) {
      if (geom.menu) inside = true;
      else if (geom.drag) inside = true;
      else inside = hitPet(geom, lx, ly) || hitGlass(geom, lx, ly);
    }
    if (inside !== cursorInside) {
      cursorInside = inside;
      log('hit', inside, lx, ly);
      win.setIgnoreMouseEvents(!inside, { forward: true });
    }
    tick++;
    // 定期重新声明置顶状态，修复置顶偶尔失效
    if (tick % 120 === 0) {
      if (config.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    }
    // 每秒重新声明一次穿透状态，防止状态漂移
    if (tick % 60 === 0) win.setIgnoreMouseEvents(!cursorInside, { forward: true });
  }, 16);
}

/* ---------------- 自检 ---------------- */

function decodeMasks(meta) {
  const keys = ['head', 'body', 'glass'];
  for (const k of keys) {
    if (meta[k] && meta[k].mask) masks[k] = Buffer.from(meta[k].mask, 'base64');
  }
  for (const kind of ['raise', 'drink']) {
    for (const g of ['g1', 'g2']) {
      for (const a of meta[kind][g] || []) masks[a.maskKey] = Buffer.from(a.mask, 'base64');
    }
  }
}

/* ---------------- IPC ---------------- */

ipcMain.handle('pet:boot', () => {
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
  if (!Object.keys(masks).length) decodeMasks(meta);
  return {
    meta,
    config,
    geometry: displayBounds(),
    debug: process.env.PET_SELFTEST === '1',
    debugLog: dbg
  };
});

ipcMain.on('pet:config', (_e, patch) => patchConfig(patch || {}));
ipcMain.on('pet:quit', () => app.quit());

ipcMain.on('pet:menu', (_e, open) => {
  log('menu', open ? 'open' : 'close');
  if (!win || win.isDestroyed()) return;
  try {
    if (open) {
      // 窗口始终可激活；菜单打开时确保聚焦，Esc 由页面里的 keydown 处理。
      win.focus();
    } else {
      if (config.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    }
  } catch (e) {
    log('menu-focus-error', String(e));
  }
});

ipcMain.on('pet:log', (_e, ...args) => {
  if (!dbg) return;
  logger.write('renderer', args);
  console.log('[pet-renderer]', ...args);
});

/* ---------------- 自检流程（PET_SELFTEST=1） ---------------- */

async function runSelftest(w) {
  const js = (code) => w.webContents.executeJavaScript(code, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const outDir = path.join(ROOT, 'selftest');
  fs.mkdirSync(outDir, { recursive: true });
  const bounds = w.getBounds();
  const shot = async (name) => {
    const img = await w.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name), img.toPNG());
  };
  const shotArea = async (name, x, y, width, height) => {
    const full = await w.webContents.capturePage();
    fs.writeFileSync(
      path.join(outDir, name),
      full.crop({ x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), width: Math.round(width), height: Math.round(height) }).toPNG()
    );
  };

  await new Promise((res) => w.webContents.once('did-finish-load', res));
  let ok = false;
  for (let i = 0; i < 80; i++) {
    if (await js('!!window.__petCtl').catch(() => false)) {
      ok = true;
      break;
    }
    await sleep(200);
  }
  if (!ok) {
    fs.writeFileSync(path.join(outDir, 'selftest-v3.log'), 'renderer never exposed __petCtl\n');
    app.quit();
    return;
  }

  // 等待落地停稳
  await sleep(2500);
  await js('__petCtl.pause(true)');

  // 四边 + 露出比例截图
  for (const pose of ['bottom', 'left', 'top', 'right']) {
    await js(`__petCtl.setPose('${pose}', 0.5, 100)`);
    await sleep(300);
    await shot(`pose-${pose}-100.png`);
  }
  await js(`__petCtl.setPose('bottom', 0.5, 50)`);
  await sleep(300);
  await shot('pose-bottom-50.png');
  await js(`__petCtl.setPose('left', 0.5, 50)`);
  await sleep(300);
  await shot('pose-left-50.png');
  await js(`__petCtl.setPose('bottom', 0.5, 100)`);
  await sleep(200);

  // 露出 50% 时贴着左角转弯
  await js('__petCtl.setWalk("bottom", -1, 0.02, 50)');
  const turnTrace = [];
  for (let i = 0; i < 26; i++) {
    turnTrace.push(await js('__petCtl.info()'));
    if (i === 6) await shot('turn-expose-50.png');
    await sleep(45);
  }
  fs.writeFileSync(path.join(outDir, 'turn-expose-v3.json'), JSON.stringify(turnTrace));

  // 菜单
  await js('__petCtl.openMenuAtCenter()');
  await sleep(500);
  await shot('menu-open.png');
  await js('__petCtl.closeMenu()');
  await sleep(200);

  // 酒杯（鼠标吸附）
  await js('__petCtl.spawnGlass()');
  await sleep(300);
  await shot('glass-attached.png');
  await js('__petCtl.dropGlass()');
  await sleep(1500);
  await shot('glass-rest.png');

  // 喝酒演出
  await js('__petCtl.triggerDrink()');
  await sleep(600);
  await shot('drink-raise.png');
  await sleep(2200);
  await shot('drink-mid.png');
  await sleep(3500);
  await shot('drink-end.png');

  const info = await js('JSON.stringify(__petCtl.info())');
  fs.writeFileSync(path.join(outDir, 'info-v3.json'), info);

  // 等喝酒结束
  for (let i = 0; i < 80; i++) {
    if ((await js('__petCtl.info().state')) !== 'drink') break;
    await sleep(200);
  }
  fs.writeFileSync(path.join(outDir, 'after-drink-v3.json'), JSON.stringify(await js('__petCtl.info()')));

  // 点击左边 → 掉下来
  await js('__petCtl.pause(true)');
  await js('__petCtl.setPose("left", 0.5, 100)');
  await sleep(200);
  const op = await js('__petCtl.findOpaque()');
  await js(
    `window.dispatchEvent(new MouseEvent('mousedown',{clientX:${op.x},clientY:${op.y},button:0,bubbles:true}));` +
      `window.dispatchEvent(new MouseEvent('mouseup',{clientX:${op.x},clientY:${op.y},button:0,bubbles:true}));`
  );
  await sleep(120);
  fs.writeFileSync(path.join(outDir, 'click-drop-v3.json'), JSON.stringify(await js('__petCtl.info()')));
  await js('__petCtl.pause(false)');
  await sleep(2500);

  // 关闭爬墙：底边撞右缘应转头
  await js('__petCtl.setConfig({climbWall:false})');
  await js('__petCtl.setWalk("bottom", 1, 0.96, 100)');
  await sleep(1300);
  fs.writeFileSync(path.join(outDir, 'climb-off-v3.json'), JSON.stringify(await js('__petCtl.info()')));
  await js('__petCtl.setConfig({climbWall:true})');

  // 给酒触发喝酒
  await js('__petCtl.setPose("bottom", 0.5, 100)');
  await js('__petCtl.pause(false)');
  await sleep(100);
  await js('__petCtl.giveGlass()');
  await sleep(300);
  fs.writeFileSync(path.join(outDir, 'give-glass-v3.json'), JSON.stringify(await js('__petCtl.info()')));

  // 等这一轮喝完
  for (let i = 0; i < 100; i++) {
    if ((await js('__petCtl.info().state')) !== 'drink') break;
    await sleep(200);
  }

  // 在侧边给酒 → 瞬移到任务栏中间开始喝
  await js('__petCtl.setPose("left", 0.5, 100)');
  await js('__petCtl.pause(false)');
  await js('__petCtl.giveGlass()');
  await sleep(200);
  fs.writeFileSync(path.join(outDir, 'teleport-drink-v3.json'), JSON.stringify(await js('__petCtl.info()')));
  for (let i = 0; i < 100; i++) {
    if ((await js('__petCtl.info().state')) !== 'drink') break;
    await sleep(200);
  }

  // 吸引：离她 260px 的酒杯，应朝酒杯走并最终喝掉
  await js('__petCtl.setPose("bottom", 0.5, 100)');
  await js('__petCtl.pause(false)');
  const c2 = await js('__petCtl.petCenter()');
  await js(`__petCtl.glassRest(${Math.round(c2.x + 260)}, 1340)`);
  await sleep(500);
  fs.writeFileSync(path.join(outDir, 'attract-v3.json'), JSON.stringify(await js('__petCtl.info()')));
  await sleep(4500);
  fs.writeFileSync(path.join(outDir, 'attract-end-v3.json'), JSON.stringify(await js('__petCtl.info()')));
  for (let i = 0; i < 100; i++) {
    if ((await js('__petCtl.info().state')) !== 'drink') break;
    await sleep(200);
  }

  // 菜单开关
  await js('__petCtl.pause(true)');
  await js('__petCtl.setPose("bottom", 0.5, 100)');
  await js('__petCtl.openMenuAtCenter()');
  await sleep(300);
  await shot('menu-open-2.png');
  await js(`document.querySelector('.mi[data-sub="speed"]').dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}))`);
  await sleep(250);
  await shot('menu-sub.png');
  // 模拟焦点窗口收到 Esc，渲染进程应关闭菜单
  w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await sleep(250);
  const afterEsc = await js('__petCtl.info().menuOpen');
  await js('__petCtl.openMenuAtCenter()');
  await sleep(200);
  const menu1 = await js('__petCtl.info().menuOpen');
  await js(`document.body.dispatchEvent(new MouseEvent('mousedown',{clientX:5,clientY:5,button:0,bubbles:true}))`);
  await sleep(200);
  const menu2 = await js('__petCtl.info().menuOpen');
  fs.writeFileSync(path.join(outDir, 'menu-v3.json'), JSON.stringify({ open: menu1, afterEsc, afterOutside: menu2 }));

  // 置顶开关对应的窗口模式
  await js('__petCtl.setConfig({ alwaysOnTop: false })');
  await sleep(250);
  const offMode = { focusable: w.isFocusable(), alwaysOnTop: w.isAlwaysOnTop() };
  await js('__petCtl.setConfig({ alwaysOnTop: true })');
  await sleep(250);
  const onMode = { focusable: w.isFocusable(), alwaysOnTop: w.isAlwaysOnTop() };
  fs.writeFileSync(path.join(outDir, 'window-mode-v3.json'), JSON.stringify({ off: offMode, on: onMode }));
  app.quit();
}

/* ---------------- 生命周期 ---------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) win.showInactive();
  });
  ensureUserData();
  app.whenReady().then(() => {
    if (dbg) logger.init(resolveLogPath(), { maxBytes: LOG_MAX_BYTES });
    log('start', 'electron=' + process.versions.electron, 'log=' + resolveLogPath());
    loadConfig();
    log('display', displayBounds());
    createWindow();
    startCursorWatch();
    if (process.env.PET_SELFTEST === '1') {
      runSelftest(win).catch((e) => {
        console.error('[pet] selftest 失败', e);
        app.quit();
      });
    }
    const refresh = () => {
      applyBounds();
      send('pet:geometry', displayBounds());
      syncWindowMode('display');
      win.setIgnoreMouseEvents(!cursorInside, { forward: true });
    };
    screen.on('display-metrics-changed', refresh);
    screen.on('display-added', refresh);
    screen.on('display-removed', refresh);
    // 锁屏 / 休眠恢复后重新声明窗口状态，修复恢复后置顶与点击异常
    powerMonitor.on('resume', reassertWindow);
    powerMonitor.on('unlock-screen', reassertWindow);
    powerMonitor.on('user-did-become-active', reassertWindow);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    log('quit');
  });
}

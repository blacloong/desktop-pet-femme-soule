'use strict';
/* 桌宠 v2 · 主进程
 * 全屏透明舞台、原生右键菜单、配置持久化、逐像素命中、单实例
 */
const { app, BrowserWindow, screen, Menu, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// 本机 Windows 上 Chromium 自带沙箱初始化失败（会静默退出），打包后没有 bat 传参，
// 所以在这里提前关掉。必须在 app ready 之前调用。
if (process.env.PET_DEBUG_LOG === '1') {
  try {
    require('node:fs').writeFileSync(
      require('node:path').join(require('node:os').tmpdir(), 'femme-boot.log'),
      new Date().toISOString() + ' main ran; packaged=' + !!/native/i
    );
  } catch (_) {}
}
app.commandLine.appendSwitch('no-sandbox');

// Chromium 默认把配置写到 %APPDATA%\Femme Soule；某些受限环境里这个目录不可写，
// 浏览器进程会在建锁文件那一步静默退出。这里提前探一下，不可用就换到临时目录。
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
  // 便携优先：配置和浏览器缓存放 exe 旁边（拷走整个文件夹就带走设置）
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

try {
  fs.writeFileSync(
    path.join(__dirname, 'boot-v2.log'),
    new Date().toISOString() + ' main script loaded\n'
  );
} catch (_) {}

const ROOT = __dirname;
const META_PATH = path.join(ROOT, 'assets-v2', 'sprite-meta-v2.json');

const DEFAULTS = {
  speed: 100, // DIP/s
  scale: 0.6,
  restitution: 0.35,
  randomReverse: false,
  lookAtMouse: true,
  alwaysOnTop: true,
  paused: false,
  heightPx: null
};

const SPEED_CHOICES = [50, 75, 100, 150, 200, 250, 300, 400];
const SCALE_CHOICES = [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.5];
const REST_CHOICES = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7];

const MASK_W = 96;
const MASK_H = 72;

let win = null;
let config = { ...DEFAULTS };
let configPath = null;
let petGeom = null;
let petMask = null;
let cursorInside = false;

/* ---------------- 配置 ---------------- */

function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-probe');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function resolveConfigPath() {
  const candidates = [
    path.join(ROOT, 'config-v2.json'),
    path.join(app.getPath('userData'), 'config-v2.json'),
    path.join(app.getPath('appData'), 'desktop-pet-v2', 'config-v2.json')
  ];
  for (const p of candidates) {
    if (canWrite(path.dirname(p))) return p;
  }
  return candidates[candidates.length - 1];
}

function loadConfig() {
  configPath = resolveConfigPath();
  if (process.env.PET_DEBUG_LOG === '1') console.log('[pet] config path', configPath);
  try {
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      config = { ...DEFAULTS, ...raw };
    }
  } catch (e) {
    console.warn('[pet] 读取配置失败，使用默认值：', e.message);
    config = { ...DEFAULTS };
  }
}

function saveConfig() {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (e) {
    console.warn('[pet] 保存配置失败：', e.message);
  }
}

/* ---------------- 舞台窗口 ---------------- */

function displayBounds() {
  const d = screen.getPrimaryDisplay();
  return {
    bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    work: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
    scaleFactor: d.scaleFactor
  };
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
    skipTaskbar: true,
    alwaysOnTop: !!config.alwaysOnTop,
    focusable: false,
    hasShadow: false,
    show: false,
    title: '桌宠 v2',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(ROOT, 'preload-v2.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  if (config.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(ROOT, 'renderer', 'index-v2.html'));
  win.once('ready-to-show', () => win.showInactive());
  win.on('closed', () => {
    win = null;
  });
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

function sendGeometry() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('pet:geometry', displayBounds());
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* ---------------- 菜单 ---------------- */

function buildMenu() {
  const speedItems = SPEED_CHOICES.map((v) => ({
    label: `${v} px/s`,
    type: 'radio',
    checked: config.speed === v,
    click: () => patchConfig({ speed: v })
  }));
  const scaleItems = SCALE_CHOICES.map((v) => ({
    label: `${Math.round(v * 100)}%`,
    type: 'radio',
    checked: Math.abs(config.scale - v) < 1e-6,
    click: () => {
      const { work } = displayBounds();
      const base = config.heightPx || Math.max(150, Math.min(320, work.height * 0.18));
      patchConfig({ scale: v, heightPx: Math.round(base) });
    }
  }));
  const restItems = REST_CHOICES.map((v) => ({
    label: `${v.toFixed(1)}`,
    type: 'radio',
    checked: Math.abs(config.restitution - v) < 1e-6,
    click: () => patchConfig({ restitution: v })
  }));

  return Menu.buildFromTemplate([
    { label: '移动速度', submenu: speedItems },
    { label: '大小', submenu: scaleItems },
    { label: '弹性系数', submenu: restItems },
    { type: 'separator' },
    {
      label: '随机左右移动',
      type: 'checkbox',
      checked: !!config.randomReverse,
      click: (mi) => patchConfig({ randomReverse: mi.checked })
    },
    {
      label: '鼠标靠近时转身',
      type: 'checkbox',
      checked: !!config.lookAtMouse,
      click: (mi) => patchConfig({ lookAtMouse: mi.checked })
    },
    {
      label: '始终位于顶层',
      type: 'checkbox',
      checked: !!config.alwaysOnTop,
      click: (mi) => patchConfig({ alwaysOnTop: mi.checked })
    },
    { type: 'separator' },
    {
      label: config.paused ? '继续移动' : '暂停移动',
      click: () => patchConfig({ paused: !config.paused })
    },
    { label: '回到任务栏', click: () => send('pet:cmd', 'home') },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  ]);
}

function patchConfig(patch) {
  config = { ...config, ...patch };
  saveConfig();
  if ('alwaysOnTop' in patch && win && !win.isDestroyed()) {
    win.setAlwaysOnTop(!!config.alwaysOnTop, 'floating');
    if (config.alwaysOnTop) win.showInactive();
  }
  send('pet:config', config);
}

function popupMenu() {
  if (!win) return;
  const wasFocusable = win.isFocusable();
  try {
    win.setFocusable(true);
  } catch (_) {}
  const menu = buildMenu();
  menu.popup({
    window: win,
    callback: () => {
      try {
        win.setFocusable(wasFocusable);
      } catch (_) {}
    }
  });
}

/* ---------------- 逐像素命中（主进程轮询光标） ---------------- */

ipcMain.on('pet:mask', (_e, mask) => {
  petMask = Array.isArray(mask) ? Uint8Array.from(mask) : null;
});

ipcMain.on('pet:geom', (_e, g) => {
  petGeom = g;
});

function hitTestScreen(px, py) {
  const g = petGeom;
  const m = petMask;
  if (!g || !m) return false;
  const th = (-g.a * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const dx = px - g.x;
  const dy = py - g.y;
  const u = dx * c - dy * s;
  const v = dx * s + dy * c;
  let lx = u + g.w / 2;
  const ly = v + g.h;
  if (g.m) lx = g.w - lx;
  const mx = Math.floor((lx / g.w) * MASK_W);
  const my = Math.floor((ly / g.h) * MASK_H);
  if (mx < 0 || mx >= MASK_W || my < 0 || my >= MASK_H) return false;
  return !!m[my * MASK_W + mx];
}

function startCursorWatch() {
  setInterval(() => {
    if (!win || win.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    const { bounds } = displayBounds();
    const lx = p.x - bounds.x;
    const ly = p.y - bounds.y;
    send('pet:cursor', { x: lx, y: ly });
    const inside = petGeom && petGeom.drag ? true : hitTestScreen(lx, ly);
    if (inside !== cursorInside) {
      cursorInside = inside;
      if (process.env.PET_DEBUG_LOG === '1') console.log('[pet] hit ->', inside, lx, ly);
      win.setIgnoreMouseEvents(!inside, { forward: true });
    }
  }, 16);
}

/* ---------------- 自检（仅 PET_SELFTEST=1） ---------------- */

function readSprites() {
  const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
  const out = {};
  for (const key of ['head', 'body']) {
    const m = meta[key];
    out[key] = {
      ...m,
      frames: m.frames.map((rel) => {
        const b64 = fs.readFileSync(path.join(ROOT, rel)).toString('base64');
        return `data:image/png;base64,${b64}`;
      })
    };
  }
  return out;
}

async function runSelftest(w) {
  const js = (code) => w.webContents.executeJavaScript(code, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const outDir = path.join(ROOT, 'selftest');
  fs.mkdirSync(outDir, { recursive: true });
  const bounds = w.getBounds();

  const shot = async (name, rect, pad = 50) => {
    const full = await w.webContents.capturePage();
    const x = Math.max(0, rect.x - pad);
    const y = Math.max(0, rect.y - pad);
    const width = Math.min(bounds.width - x, rect.w + pad * 2);
    const height = Math.min(bounds.height - y, rect.h + pad * 2);
    fs.writeFileSync(path.join(outDir, name), full.crop({ x, y, width, height }).toPNG());
  };

  await new Promise((res) => w.webContents.once('did-finish-load', res));
  let ok = false;
  for (let i = 0; i < 60; i++) {
    if (await js('!!window.__petCtl').catch(() => false)) {
      ok = true;
      break;
    }
    await sleep(200);
  }
  if (!ok) {
    fs.writeFileSync(path.join(outDir, 'selftest-v2.log'), 'renderer never exposed __petCtl\n');
    app.quit();
    return;
  }

  // 1. 四边姿态 + 命中率
  for (const pose of ['bottom', 'left', 'top', 'right']) {
    await js(`__petCtl.setPose('${pose}', 0.5)`);
    await sleep(350);
    await shot(`pose-${pose}.png`, await js('__petCtl.rect()'));
  }
  await js('__petCtl.setPose("bottom", 0.5)');
  fs.writeFileSync(
    path.join(outDir, 'hit-v2.json'),
    JSON.stringify(await js('__petCtl.hitRatio()'), null, 1)
  );

  // 2. 反向巡边：底边朝右走撞右下角 -> 应贴着右边向上（dir=-1）
  await js('__petCtl.setWalk("bottom", 1, 0.94)');
  const reverseTrace = [];
  for (let i = 0; i < 70; i++) {
    reverseTrace.push({ ...(await js('__petCtl.info()')), rect: await js('__petCtl.rect()') });
    await sleep(30);
  }
  fs.writeFileSync(
    path.join(outDir, 'reverse-corner-v2.json'),
    JSON.stringify(reverseTrace, null, 1)
  );

  // 3. 拖拽：合成按下 -> 截图（body 模型）-> 拖走 -> 松手
  await js('__petCtl.setPose("bottom", 0.5)');
  const grab = await js('__petCtl.findOpaque()');
  const dragLog = [{ phase: 'grab', grab }];
  if (grab) {
    const ev = (type, x, y, btn) =>
      js(`window.dispatchEvent(new MouseEvent('${type}',{clientX:${x},clientY:${y},button:${btn},bubbles:true}))`);
    await ev('mousedown', grab.x, grab.y, 0);
    await sleep(120);
    dragLog.push({ phase: 'down', ...(await js('__petCtl.info()')) });
    await shot('drag-body-v2.png', await js('__petCtl.rect()'), 60);
    for (let i = 1; i <= 8; i++) {
      await ev('mousemove', grab.x - i * 14, grab.y - i * 26, 0);
      await sleep(20);
    }
    dragLog.push({ phase: 'moved', ...(await js('__petCtl.info()')) });
    await shot('drag-body-air-v2.png', await js('__petCtl.rect()'), 60);
    await ev('mouseup', grab.x - 112, grab.y - 208, 0);
    for (let i = 0; i < 45; i++) {
      await sleep(40);
      dragLog.push({ phase: 'fall', ...(await js('__petCtl.info()')) });
    }
  }
  fs.writeFileSync(path.join(outDir, 'drag-v2.json'), JSON.stringify(dragLog, null, 1));

  // 4. 向上投掷：应该先上升再落下（撞顶则反弹）
  await js('__petCtl.throwAt(0.5, 0.62, 0, -1900)');
  const throwTrace = [];
  for (let i = 0; i < 45; i++) {
    throwTrace.push(await js('__petCtl.info()'));
    await sleep(40);
  }
  fs.writeFileSync(path.join(outDir, 'throw-v2.json'), JSON.stringify(throwTrace, null, 1));

  // 5. 停稳后是否切回 head
  await sleep(1200);
  fs.writeFileSync(
    path.join(outDir, 'after-settle-v2.json'),
    JSON.stringify(await js('__petCtl.info()'), null, 1)
  );

  app.quit();
}

/* ---------------- IPC ---------------- */

ipcMain.handle('pet:boot', () => ({
  sprites: readSprites(),
  config,
  geometry: displayBounds(),
  version: 'v2',
  debug: process.env.PET_SELFTEST === '1'
}));

ipcMain.on('pet:menu', () => popupMenu());
ipcMain.on('pet:config', (_e, patch) => patchConfig(patch || {}));
ipcMain.on('pet:quit', () => app.quit());
ipcMain.on('pet:size', (_e, heightPx) => {
  patchConfig({ heightPx: Math.round(heightPx) });
});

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
    loadConfig();
    createWindow();
    if (process.env.PET_SELFTEST === '1') {
      runSelftest(win).catch((e) => {
        console.error('[pet] selftest 失败', e);
        app.quit();
      });
    }
    startCursorWatch();

    const refresh = () => {
      applyBounds();
      sendGeometry();
    };
    screen.on('display-metrics-changed', refresh);
    screen.on('display-added', refresh);
    screen.on('display-removed', refresh);
  });

  app.on('window-all-closed', () => app.quit());
}

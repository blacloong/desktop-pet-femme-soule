'use strict';
/* 桌宠 v3 · 简单滚动日志
 * 只有一个日志文件 + 一个上一份备份，超过上限就轮转，避免留下大量文件。
 */
const fs = require('node:fs');
const path = require('node:path');

let filePath = null;
let backupPath = null;
let maxBytes = 1024 * 1024;
let ready = false;

function init(target, opts) {
  filePath = target;
  maxBytes = (opts && opts.maxBytes) || 1024 * 1024;
  backupPath = filePath.replace(/\.log$/i, '.old.log');
  ready = false;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    rotateIfNeeded();
    ready = true;
  } catch (_) {
    ready = false;
  }
}

function rotateIfNeeded() {
  try {
    const st = fs.statSync(filePath);
    if (st.size > maxBytes) {
      try {
        fs.rmSync(backupPath, { force: true });
      } catch (_) {}
      fs.renameSync(filePath, backupPath);
    }
  } catch (_) {}
}

function fmt(value) {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || String(value);
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value);
  } catch (_) {
    return String(value);
  }
}

function write(scope, args) {
  if (!ready) return;
  const line = '[pet] ' + new Date().toISOString() + ' [' + scope + '] ' + args.map(fmt).join(' ') + '\n';
  try {
    rotateIfNeeded();
    fs.appendFileSync(filePath, line, 'utf8');
  } catch (_) {}
}

module.exports = {
  init,
  write,
  getPath: () => filePath
};

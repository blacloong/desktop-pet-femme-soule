# 构建说明

## 环境

- Node.js 22.12+（本项目用 24）
- pnpm
- Python 3 + Pillow（只在重新抽帧和生成图标时需要）

## 从源码运行

```bat
pnpm install
```

然后双击项目根目录的 `启动桌宠-v3.bat`，或者运行：

```bat
pnpm start
```

日志默认关闭；排查时设置环境变量 `PET_DEBUG_LOG=1` 再启动，才会写 `pet-v3.log`。

## 抽帧

```bat
python scripts/extract-v3.py
```

从项目根目录的 `美术/` 读取素材，输出到 `assets-v3/`：

- `主体/head.gif` → `assets-v3/head/`，裁掉四周留白，底边严格贴齐
- `主体/body.gif` → `assets-v3/body/`，逐帧底边对齐、水平居中
- `酒杯.gif` → `assets-v3/glass/`，裁到内容包围盒
- `举杯/`、`喝酒/` → `assets-v3/anim/`，整段 GIF 直接播放，另存最后一帧 PNG
- 生成 `assets-v3/sprite-meta-v3.json`

PNG 统一预乘 alpha + BICUBIC 放大 2 倍。

`美术/` 源素材不随仓库提供；重新抽帧前需要把它放回项目根目录。

## 图标

```bat
python scripts/make-icon-v3.py
```

从 `美术/图标/logo.png` 生成 `assets-v3/icon.png`、`assets-v3/icon.ico` 和 `build/icon.ico`。

## 打包

```bat
pnpm install
pnpm exec electron-builder --win portable --x64
```

输出 `release/FemmeSoule.exe`（免安装单文件）。

## ⚠️ 必须打的补丁

electron-builder 的 portable 模板需要改一行。打开：

`node_modules/.pnpm/app-builder-lib@*/node_modules/app-builder-lib/templates/nsis/portable.nsi`

把 `ExecWait` 那一行改成：

```nsis
ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --no-sandbox --user-data-dir="$EXEDIR\.profile" $R0' $0
```

原因：

1. **`--no-sandbox`**：Windows 11（本机 build 26200）上 Chromium 自带沙箱初始化失败，Electron 会在加载 app 之前静默退出，代码里 `app.commandLine.appendSwitch` 来不及生效，只能从启动器传。
2. **`--user-data-dir="$EXEDIR\.profile"`**：让配置和浏览器缓存落在 exe 旁边，整个文件夹拷走设置也跟着走，同时避开某些机器上 `%APPDATA%` 不可写的问题。

> 这个补丁改在 `node_modules` 里，**重装依赖会丢**，重新打包前记得再改一次。

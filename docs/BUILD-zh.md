# 构建说明

## 环境

- Node.js 18+（本项目用 24）
- pnpm 或 npm
- Python 3 + Pillow（只在重新抽帧时需要）

## 抽帧

```bat
python scripts/extract-v2.py
```

从仓库根目录上一级读取 `head.gif` 和 `body.gif`，输出到 `assets-v2/`：

- `head.gif`（3 帧）：裁掉四周留白，**底边严格贴齐**（平切边就是"接触边"）
- `body.gif`（8 帧，拉伸/压扁）：逐帧**底边对齐 + 水平居中**，这样循环播放读起来是
  "在地上被拉长/砸扁"，落地才是真贴地（原 gif 是按身体中心画的）

PNG 统一预乘 alpha + BICUBIC 放大 2 倍，边缘是软的、没有白边光晕。

## 打包

```bat
pnpm install
pnpm run dist
```

输出 `release/Femme Soule.exe`（免安装单文件）。

## ⚠️ 必须打的补丁

electron-builder 的 portable 模板有两个坑，本机还多一个：

打开
`node_modules/.pnpm/app-builder-lib@*/node_modules/app-builder-lib/templates/nsis/portable.nsi`，
把 `ExecWait` 那一行改成：

```
ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --no-sandbox --user-data-dir="$EXEDIR\.profile" $R0' $0
```

原因逐条：

1. **加引号**：产品名 `Femme Soule.exe` 带空格，官方模板写的是
   `ExecWait "$INSTDIR\${APP_EXECUTABLE_FILENAME} $R0"`，不引号会被拆成
   「程序 = Femme」「参数 = Soule.exe」，双击直接没反应。
2. **`--no-sandbox`**：Windows 11（本机 build 26200）上 Chromium 自带沙箱初始化失败，
   Electron 会在加载 app 之前静默退出，代码里 `app.commandLine.appendSwitch` 来不及生效，
   只能从启动器传。
3. **`--user-data-dir="$EXEDIR\.profile"`**：让配置和浏览器缓存落在 exe 旁边，
   整个文件夹拷走设置也跟着走，同时避开某些机器上 `%APPDATA%` 不可写的问题。

> 这个补丁改在 `node_modules` 里，**重装依赖会丢**，重新打包前记得再改一次。
> 如果以后上游修好了引号问题，第 1 条可以去掉；第 2、3 条仍然需要。

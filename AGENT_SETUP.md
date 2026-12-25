# 本地安装 / Local setup

**Windows 一键启动：** 双击项目根目录的 `KylinGSFPV.bat`。脚本检查 Node.js 与 pnpm、安装锁定依赖并在服务就绪后打开本地页面；使用时保持启动窗口运行，按 Ctrl+C 停止。

**Windows one-click launch:** Double-click `KylinGSFPV.bat` in the repository root. The launcher checks Node.js and pnpm, installs locked dependencies, and opens the local page when the server is ready. Keep the window running while in use; press Ctrl+C to stop.

1. 安装 Node.js 22.12+ 并启用 Corepack。使用仓库 package.json 指定的 pnpm 11.5.0。
2. 下载或克隆 [KylinGSFPV](https://github.com/KylinFPV/KylinGSFPV)，进入项目根目录。
3. 安装并启动应用。

1. Install Node.js 22.12+ and enable Corepack. Use pnpm 11.5.0 as specified in package.json.
2. Download or clone [KylinGSFPV](https://github.com/KylinFPV/KylinGSFPV) and open the project root.
3. Install and start the application.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

访问 [http://localhost:5190/fly/](http://localhost:5190/fly/)。首次生产构建可能需要下载固定哈希的 MediaPipe 模型；具备现有合法缓存时可沿用。

Visit [http://localhost:5190/fly/](http://localhost:5190/fly/). The first production build may download a pinned, hash-checked MediaPipe model; an existing legitimate cache can also be reused.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm preview
```

静态应用不包含原站点后台、公开反馈上传和使用统计服务。

The static app excludes the original hosted backend, public feedback uploads and usage analytics.

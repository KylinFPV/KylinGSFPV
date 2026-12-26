# KylinGSFPV

**3DGS 实景观察 · FPV 模拟 · 全景取景与创作预演**  
**3DGS scene exploration · FPV simulation · panoramic framing and creative previsualization**

[GitHub](https://github.com/KylinFPV/KylinGSFPV)

**演示视频 / Demo video**

https://github.com/user-attachments/assets/a2d03e6b-6119-4551-8654-f7767476aa11

[YouTube](https://youtu.be/82FShaivZ1Q) · [哔哩哔哩](https://www.bilibili.com/video/BV1nASnzvEme/)

**即使平时不玩穿越机，也可以在 KylinGSFPV 里享受飞行。** 如果只想简单查看 3DGS 场景和摆放 3D 物体，[KylinGSstage](https://github.com/KylinFPV/KylinGSstage) 是更轻量的选择。

**You can enjoy flying in KylinGSFPV even if you have never flown an FPV drone.** If you only need to view a 3DGS scene and place 3D objects, [KylinGSstage](https://github.com/KylinFPV/KylinGSstage) is the lighter option.

## 为什么做这个 fork？ / Why this fork?

KylinGSFPV fork 自 Andrii Shramko 的 [ShramkoGSFPV v0.1.0](https://github.com/AndriiShramko/ShramkoGSFPV)。原版的飞行物理、操控和 FPV 模拟功能已经非常完善，本身就是一款优秀的实景 FPV 模拟器。这个 fork 并不是重新开发飞行物理，而是在原有基础上增加一些面向 3DGS 实景观察、全景摄影和创作前期预演的特殊功能。

KylinGSFPV is forked from Andrii Shramko's [ShramkoGSFPV v0.1.0](https://github.com/AndriiShramko/ShramkoGSFPV). The original already offers mature flight physics, controls and a rich set of FPV simulation features, making it an excellent real-scene FPV simulator in its own right. Rather than reinventing flight physics, this fork builds on that foundation with specialized features for 3DGS scene exploration, panoramic photography and creative previsualization.

## 核心新增功能 / Key additions

### 1. 本地场景与在线平台 / Local scenes and online platforms

直接在浏览器打开本地 PLY、SOG 文件或兼容的 3DGS 文件夹，也可通过链接或作品 ID 打开 SuperSplat 和知天下的在线场景。你可以把它当作一个能够观察不同来源 3DGS 实景的统一查看器。

Open local PLY and SOG files or compatible 3DGS folders directly in the browser, or load online scenes from SuperSplat and Zhitianxia using links or model IDs. It can serve as a unified viewer for real-world 3DGS scenes from different sources.

### 2. 专为全景摄影设计的取景模式 / Framing mode for panoramic photography

取景模式最初就是为了方便拍摄全景画面而增加的。暂停后可以自由调整观察方向、滚转和 30°–360° FOV，在透视、超广角、鱼眼和小行星视图之间探索构图，不必为了调整机位和视角一直维持飞行状态。

Framing mode was introduced specifically for panoramic photography. While paused, freely adjust viewing direction, roll and field of view from 30° to 360° to explore rectilinear, ultra-wide, fisheye and little-planet compositions, without continually flying the virtual aircraft to adjust the view.

### 3. 简单 3D 物体与空间标记 / Simple 3D objects and spatial annotations

在场景中放置立方体、球体、圆柱、平面等简单物体，调整其位置、旋转、大小、颜色和透明度。这些物体可以用来适配画面、预演虚拟景物的布局，也可以作为空间标记；通过 CSV 保存、导入或导出标注。

Place simple objects such as boxes, spheres, cylinders and planes in a scene and adjust their position, rotation, size, colour and opacity. Use them to refine a composition, preview virtual elements or create spatial annotations that can be saved, imported and exported through CSV.

**性能开销：** 自定义 3D 物体使用轻量的基础几何体。正常数量的物体布置和标注通常对整体渲染性能影响很小；如果添加数千个甚至更多物体，额外开销才可能明显增加。实际表现取决于显卡、场景复杂度和物体数量，目前未对这一数量级进行系统性能基准测试。

**Performance overhead:** Custom 3D objects use lightweight primitives. Typical object placement and annotation should have minimal impact on overall rendering performance; additional overhead may become noticeable when adding thousands of objects or more. Actual performance depends on the GPU, scene complexity and object count; this scale has not yet been systematically benchmarked.

### 4. 天空盒 / Skybox

导入自己的全景天空图像，调整天空盒强度，为原有 3DGS 场景建立不同的天空背景，探索整体构图和环境氛围。

Import your own panoramic sky image and adjust its intensity to experiment with different sky backgrounds, overall compositions and environmental moods within the original 3DGS scene.

加载 SuperSplat 作品时优先使用作品声明且支持的全景天空盒；缺失、不支持或加载失败时使用默认多云天空。知天下默认使用同一张天空图像。本地文件夹中的天空盒优先。用户仍可选择自带的多云和日落两张预设，或导入、调整、清除当前场景的天空盒；切换场景时将重新选择。

When opening a SuperSplat scene, the supported panoramic skybox declared by the scene takes priority. If absent, unsupported or unavailable, the app uses the default partly cloudy sky. Zhitianxia currently uses the same default. Local project skybox files take priority. Users can choose either of the two built-in presets (partly cloudy and sunset), import, adjust or clear the skybox for the current scene; selection resets upon changing scenes.

首次打开或切换场景时，约 10 秒的细微原色星点、天空网格和青蓝扫描波沿地面过渡至真实高斯泼溅。任意时刻均可飞行；操控只停止运镜，动画依旧完成。系统减少动态效果设置会跳过动画。

When opening or switching scenes, fine natural-colored points and a subtle sky grid transition to the Gaussian scene along a cyan ground-plane scanning wave over 10 seconds. Player input immediately takes over the camera without stopping the reveal; the simulated vehicle, scene and normal controls remain unchanged. Reduced-motion preferences skip the animation.

## 这些功能组合起来可以做到什么？ / What can you do with these features?

3D Gaussian Splatting（高斯泼溅）能够高度还原现实的景色和空间结构。把新增的 3D 物体放在同一个实景坐标空间内，就能以现场的几何关系、尺度和透视作为参照，而不只是把一张平面素材叠在照片上。场景的实际精度仍取决于扫描质量、标定和尺度。

3D Gaussian Splatting can faithfully reconstruct real-world scenery and its spatial structure. Adding 3D objects within the same reconstructed scene provides a reference for real geometry, scale and perspective, rather than simply layering a flat image onto a photograph. Actual accuracy depends on scan quality, calibration and scale.

例如，可以在取景模式里使用简单 3D 物体为 AI 后续处理做空间标记：标出希望加入虚拟景物的位置、方向、大小，选择任意受支持的 FOV 和构图，再将取景画面或标注 CSV 交给 AI 图像、视频或其他创作工具处理。KylinGSFPV 提供的是空间和画面参考，而不是内置 AI 生成或剪辑功能。

For example, use simple 3D objects in framing mode as spatial guides for downstream AI processing: indicate where a virtual element should appear, its orientation and dimensions, choose any supported FOV and composition, then provide the framed view or annotation CSV to AI image, video or other creative tools. KylinGSFPV provides the spatial and visual reference rather than built-in AI generation or editing.

因此，它可以是：

So it can be used as:

- **3DGS 实景查看器**：观察本地文件以及两个在线平台的场景。  
  **3DGS real-scene viewer:** Explore local files and scenes from two online platforms.
- **实景 FPV 模拟器**：在重建的现实景色中体验虚拟 FPV 飞行。  
  **Real-scene FPV simulator:** Enjoy virtual FPV flight through reconstructed real-world environments.
- **现实与虚拟结合的前期参考工具**：为全景摄影、虚拟景物布局、AI 后处理和视觉创作先确定空间关系与构图。  
  **Real-world and virtual previsualization tool:** Establish spatial relationships and compositions for panoramic photography, virtual-object layouts, AI post-processing and visual creation.

## 跨应用交换标注 / Sharing annotations

在两款应用中打开同一份场景文件，即可通过 CSV 交换 3D 标注。导入会替换当前标注，请先导出备份。

Open the same scene file in both apps to exchange 3D annotations via CSV. Export a backup first, as importing replaces the current annotations.

## 滚轮控制 / Mouse wheel

在画面上向上滚动鼠标滚轮可缩小视场角（FOV），向下滚动可扩大视场角。范围为 30°–360°，滚轮不会移动相机。飞行时，底部视场角滑条会在最后一次变化后停留 2 秒再淡出。

Scroll up over the scene to narrow the field of view (FOV) or down to widen it. The range is 30°–360°. Scrolling leaves the camera position unchanged. During flight, the FOV bar fades out two seconds after the last change.

## 后续计划 / Roadmap

计划加入路线记录与全景剪辑模拟，使用户能够记录、复现和预览创作路线，并在真实重建场景中预演全景镜头和剪辑节奏。上述能力尚未在当前版本发布。

Planned additions include route recording and panoramic editing simulation, so users can record, reproduce and preview creative paths and previsualize panoramic shots and editing rhythm within reconstructed real-world scenes. These capabilities are not included in the current release.

## 快速开始 / Quick start

> **第一次飞行时，如果觉得场景和穿越机的比例不协调**，按 `Esc` 暂停，拖动暂停菜单里的**场景大小**滑块。觉得飞机太大，就把场景调大。觉得飞机太小，就把场景调小。飞行物理、操控等其他飞行设置与原版 ShramkoGSFPV 完全一致。
>
> **If the scene feels out of scale with your drone**, press `Esc` to pause and adjust the **Scene size** slider. Increase the scene size if the drone feels too big, or decrease it if the drone feels too small. Flight physics, controls and other flight settings are the same as in the original ShramkoGSFPV.

**桌面版 / Desktop**　Windows 双击 KylinGSFPV.exe。macOS 打开 DMG 后将应用拖入“应用程序”。

On Windows, open KylinGSFPV.exe. On macOS, open the DMG and drag the app into Applications.

**Windows 一键启动：** 双击项目根目录的 `KylinGSFPV.bat`。脚本检查 Node.js 与 pnpm、安装锁定依赖并在服务就绪后打开本地页面；使用时保持启动窗口运行，按 Ctrl+C 停止。

**Windows one-click launch:** Double-click `KylinGSFPV.bat` in the repository root. The launcher checks Node.js and pnpm, installs locked dependencies, and opens the local page when the server is ready. Keep the window running while in use; press Ctrl+C to stop.

**带图标的启动快捷方式：** 在项目根目录运行 `KylinGSFPV.bat --shortcut`，生成带 KgFPV 图标的 `KylinGSFPV.lnk`；双击即可启动。移动或重新下载项目后请重新运行该命令。

**Launcher shortcut with an icon:** Run `KylinGSFPV.bat --shortcut` in the project root to create `KylinGSFPV.lnk` with the KgFPV icon. Double-click it to launch. Re-run the command after moving or downloading the project.

需要 Node.js 22.12+、pnpm 11.5.0 及支持 WebGL 2 / WebGPU 的现代浏览器。以下命令在下载或克隆本仓库后的根目录执行。

Requires Node.js 22.12+, pnpm 11.5.0 and a modern WebGL 2 / WebGPU-capable browser. Run the following commands from the root after downloading or cloning this repository.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

打开 [http://localhost:5190/fly/](http://localhost:5190/fly/) 后，从首页选择本地文件或输入支持的场景链接。默认不自动加载第三方场景。

Open [http://localhost:5190/fly/](http://localhost:5190/fly/) and choose local files or enter a supported scene link. No external scene is automatically opened by default.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm preview
```

构建输出位于 `apps/fly/dist`，可静态托管在 `/fly/` 路径。

Build output is in `apps/fly/dist` and can be statically hosted under `/fly/`.

## 隐私与限制 / Privacy and limitations

浏览器在本地处理文件并保存标注。在线场景会连接相应平台。使用统计和反馈上传已关闭。

The browser processes local files and stores annotations locally. Online scenes connect to their providers. Usage analytics and feedback uploads are disabled.

知天下第三方 WASM 组件和多云、日落两张天空盒图片的再分发许可尚未确认，仅供本地评估。使用或录制场景前，请确认已获得相应授权。

Redistribution rights for the third-party Zhitianxia WASM component and the partly cloudy and sunset skyboxes remain unconfirmed. These assets are for local evaluation only. Check permissions before using or recording a scene.

[更新日志 / Changelog](CHANGELOG.md) · [贡献指南 / Contributing](CONTRIBUTING.md) · [安全与隐私 / Security](SECURITY.md)

## 开源许可与署名 / License and attribution

源自 Andrii Shramko 的 [ShramkoGSFPV](https://github.com/AndriiShramko/ShramkoGSFPV)（MIT），fork 由 [KylinFPV](https://space.bilibili.com/36780014) 维护。保留上游版权及第三方许可声明，详见 [LICENSE](LICENSE)、[NOTICE](NOTICE) 及 [来源说明](docs/PROVENANCE.md)。未确认授权的第三方素材不随 MIT 自动授权。

Based on Andrii Shramko's [ShramkoGSFPV](https://github.com/AndriiShramko/ShramkoGSFPV) (MIT); fork maintained by [KylinFPV](https://space.bilibili.com/36780014). Original copyright and third-party notices are preserved in [LICENSE](LICENSE), [NOTICE](NOTICE) and the [provenance notes](docs/PROVENANCE.md). The MIT licence does not automatically grant rights to third-party materials.

本项目仅为虚拟场景体验工具，不代表真实飞行的安全性、合法性或适航认证。

This is a virtual scene exploration tool, not a guarantee of real-world flight safety, legality or airworthiness.

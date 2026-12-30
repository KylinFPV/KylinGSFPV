# 更新日志 / Changelog

## v0.1.13f1b1-alpha — 2026-12-30

- 修复靠近自定义 3D 物体时表面过早消失、降低不透明度后物体完全消失的问题。恢复大视场角下的移动、旋转和缩放手柄。
- Keep custom 3D objects visible at close range and render partial opacity correctly. Restore move, rotate and scale handles at wide fields of view.

- 加载默认 SuperSplat 场景时，点击取消或按 Esc 可返回场景选择页，避免重新载入同一场景。
- Click Cancel or press Esc while the default SuperSplat scene loads to return to the scene picker without reloading the same scene.

## v0.1.13-alpha — 2026-12-26

鼠标滚轮调整视场角，底部滑条在停止调节两秒后淡出。场景开场采用约十秒的青蓝扫描过渡，可随时接管镜头。

Use the wheel to adjust FOV. The readout fades after two seconds of inactivity. Take over the camera at any point during the ten-second scene reveal.

## v0.1.12-alpha

打开场景时，青蓝色扫描带在约 10 秒内逐步呈现画面。随时操作即可接管镜头。支持自动加载场景天空盒，并提供多云和日落预设。

A blue scan reveals the scene over about 10 seconds. Take control at any time. Scene skyboxes load automatically, with partly cloudy and sunset presets available.

改进标注保存，修复切换场景后链接和下载状态未刷新的问题。

Improved annotation storage and fixed stale links and download status after switching scenes.

## v0.1.11 — 2026-12-24

- 首页新增知天下模型链接、作品 ID 和精选列表。
- Add Zhitianxia model links, IDs and featured models to the home page.

## v0.1.10 — 2026-12-24

- 暂停菜单新增返回首页，避免重新进入默认场景。
- Add Back to home without reopening the default scene.

## v0.1.9 — 2026-12-24

- 知天下模型使用作品的默认相机视角。
- Use the provider default camera for Zhitianxia models.

## v0.1.8 — 2026-12-24

- 修复知天下部分场景方向错误。
- Fix orientation of affected Zhitianxia scenes.

## v0.1.7 — 2026-12-23

- 支持通过知天下作品 ID 和链接加载场景。
- Add experimental Zhitianxia scene loading from model IDs and links.

## v0.1.6 — 2026-12-23

- 新增三轴变换手柄，标注在正常视角保持可见；支持配置默认场景。
- Add transform handles, retain annotations in the normal view and support configurable default scenes.

## v0.1.5 — 2026-12-23

- 新增自定义 3D 物体、场景标注和 CSV 交换；完善取景缩放及版本入口。
- Add custom 3D objects, scene annotations and CSV exchange; refine framing zoom and version information.

## v0.1.4 — 2026-12-22

- 重做品牌与首页，本地文件优先，明确 SuperSplat 链接入口。
- Redesign the branded home page, prioritize local files and clarify the SuperSplat entry.

## v0.1.3 — 2026-12-22

- 完善全景取景、小行星视图及鼠标控制；更名为 KylinGSFPV。
- Refine panoramic framing, little-planet view and mouse controls; rename to KylinGSFPV.

## v0.1.2 — 2026-12-22

- 新增简体中文、本地场景加载、天空盒和取景模式。
- Add Simplified Chinese, local scene loading, skybox import and framing mode.

## v0.1.1 — 2026-12-22

- 基于 ShramkoGSFPV v0.1.0 创建 fork。
- Create the fork from ShramkoGSFPV v0.1.0.

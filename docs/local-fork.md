# Fork 功能说明 / Fork feature notes

KylinGSFPV 基于 ShramkoGSFPV v0.1.0。

KylinGSFPV is based on ShramkoGSFPV v0.1.0.

原版提供成熟的 FPV 物理与操控；本 fork 聚焦本地和在线 3DGS 实景观察、全景构图、虚拟物体标注与天空盒，以服务创作前期预演。路线记录与全景剪辑模拟为后续计划。

The original provides mature FPV physics and controls; this fork focuses on viewing local and online 3DGS scenes, panoramic framing, virtual-object annotations and skyboxes for creative previsualization. Route recording and panoramic editing simulation are planned.

## 本地场景 / Local scenes

支持单个 SOG、PLY 文件或包含兼容 meta.json 与图像的项目文件夹；可选 settings.json、体素数据及用户自有天空盒。流式 lod-meta.json 目录不是本地导入格式。

Supports individual SOG/PLY files or project folders with compatible meta.json and images; optional settings.json, voxel data and user-owned skyboxes. Streamed lod-meta.json folders are not a local import format.

## 取景与标注 / Framing and annotations

暂停菜单提供取景模式；调整视角范围、自定义天空盒及场景物体。标注支持位置、旋转、缩放、颜色、不透明度、撤销重做和 CSV 交换。场景物体记录存于当前浏览器。

The pause menu provides framing mode for field of view, custom skyboxes and scene objects. Annotations support position, rotation, scale, colour, opacity, undo/redo and CSV exchange. Object records are stored in the current browser.

单文件按内容识别场景，知天下作品按作品 ID 关联标注。旧标注匹配时由用户确认迁移，不匹配的记录保留。

Individual files are identified by content; Zhitianxia annotations use the model ID. Users confirm copying matching legacy annotations; unmatched records are retained.

## 素材许可 / Asset permissions

知天下第三方 WASM 组件和多云、日落两张天空盒图片的再分发许可尚未确认，仅供本地评估。使用或录制场景前，请确认已获得相应授权。

Redistribution rights for the third-party Zhitianxia WASM component and the partly cloudy and sunset skyboxes remain unconfirmed. These assets are for local evaluation only. Check permissions before using or recording a scene.

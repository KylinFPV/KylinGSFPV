# 场景标注 CSV 交换 / Scene annotation CSV exchange

KylinGSFPV 与 KylinGSstage 的 CSV 交换使用统一的场景根坐标定义。对于相同场景源文件，标注位置、旋转、缩放应保持一致；导入会替换当前物体列表。先导出原标注以备恢复。

KylinGSFPV and KylinGSstage use a shared scene-root coordinate definition for CSV exchange. Position, rotation and scale should agree for the same scene source file; import replaces the current object list. Export existing annotations before replacing them.

CSV 使用 UTF-8，数值保留四位小数，颜色为 #rrggbb，不透明度范围 0–1。字段如下，保留当前中文字段名以兼容已生成的文件。

CSV uses UTF-8, four-decimal numeric values, #rrggbb colours and opacity from 0 to 1. The existing Chinese field names are retained for compatibility with previous exports.

```text
场景,ID,名称,类型,位置X,位置Y,位置Z,旋转X,旋转Y,旋转Z,缩放X,缩放Y,缩放Z,颜色,不透明度
```

请使用同一份 SOG 或 PLY 文件核对标注位置。

Check annotation positions against the same SOG or PLY file.

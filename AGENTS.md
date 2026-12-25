# 项目协作说明 / Project guidance

KylinGSFPV 是基于 ShramkoGSFPV v0.1.0 的 MIT fork。修改应以本地场景、取景、标注和应用稳定性为重点，保留上游版权及第三方声明。

KylinGSFPV is an MIT-licensed fork of ShramkoGSFPV v0.1.0. Focus changes on local scenes, framing, annotations and application stability; preserve upstream copyright and third-party notices.

遵循现有模块边界；不要修改无关逻辑或 vendored 代码。场景原始文件与标注不应自动上传。未获明确授权的第三方文件不得作为公开资产发布。

Respect existing module boundaries; do not modify unrelated logic or vendored code. Original scene files and annotations must not be uploaded automatically. Third-party files without explicit authorization must not be published as public assets.

运行 `pnpm typecheck`、`pnpm test` 和 `pnpm build`，说明未验证的项目。公开说明按中文在前、英文紧随的格式。

Run `pnpm typecheck`, `pnpm test` and `pnpm build`, and disclose unverified areas. Public-facing documentation should present Chinese first, immediately followed by English.

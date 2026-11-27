> 以下为上游 anjian 项目的运营记录，仅作来源追溯，不是 artdekt 的部署/发布指引。

# anjian 自托管运营记录

摘自上游 anjian 的 `docs/self-hosting.md`（基线提交 `d66b119`），原文未改。

已在 Dokploy 验证源码镜像构建、运行中容器、主界面 HTTPS 与文档批注/CLI 回复。main 推送已实际触发自动部署。容器重启后文档与评论保留已验证；线上画板独立来源已验证，容器替换后的卷恢复未验证；HTTPS 远程 CLI 已完成公网浏览器与本地 CLI 闭环验收，详见 [交付记录](DELIVERY_GOAL.md)。

公开仓库 `yusixian/anjian` 与 Dokploy Anjian Compose 应用已创建，上述来源配置已保存。提交 `e74e1fa78ee8859a4e4485c98626813c5ede7b17` 已通过 main webhook 自动触发部署，Dokploy 记录显示 Done。

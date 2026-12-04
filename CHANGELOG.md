# Changelog

## v0.3.2（2026-12-04）

- docs(concepts): tighten skill authoring, triggering, and quality guidelines (#29)

## v0.3.1（2026-12-02）

- feat(adapter): Antigravity 改用 skills.json 清单模式绕开 Windows Junction 限制 (#23) (#27)

## v0.3.0（2026-12-02）

- feat: 新增 antigravity 适配器并收敛 covers 互斥与跨平台改进 (#23, #24) (#25)

## v0.2.0（2026-11-20）

- feat(eval): 新增本地 Codex 批量 Skill 评测 (#21)

## v0.1.9（2026-09-26）

- fix(server): /api/sync/status 路由失配导致 404，BackupTab 挂载即不可用（评审 P1）

## v0.1.8（2026-09-26）

- feat(sync): 新增私有 Git 仓库同步（bind/unbind/status/push/pull + 版本号）

## v0.1.7（2026-09-26）

- refactor(desktop): 移除「我的技能」顶部的收编栏 UI

## v0.1.6（2026-09-26）

- feat(desktop): 移除市场模块

## v0.1.5（2026-09-26）

- fix(desktop): 修复 round 1 评审两条 P2——空 origin 静默启动与 vunknown 误报

## v0.1.4（2026-09-26）

- fix(desktop): 更新检查在系统代理环境下直连超时——补开 reqwest system-proxy 并加前端检查看门狗

## v0.1.3（2026-09-26）

- fix(desktop): CSP 放行 npm registry 供第三方 tab 最新版本检查；市场 toast 同步改名

## v0.1.2（2026-09-16）

- Merge branch 'feat/pr-ci-biome-m2'

## v0.1.1（2026-08-30）

- ci: 版本号 bump 改为自动合并 PR，适配 main 分支保护 (#10)


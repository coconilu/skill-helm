# Skill 的结构（anatomy）

一个 Skill 是一个目录，最小组成只有一个文件：

```text
<skill-name>/
  SKILL.md        必需。frontmatter + 正文
```

可选组成：

```text
  scripts/        可执行脚本（Skill 让 Agent 调用，而不是让 Agent 重新发明）
  references/     参考文档（按需加载，不进系统提示词）
  assets/         模板、图片等静态资源
```

约定：

- 目录名必须等于 frontmatter 里的 `name`，且符合命名规范（见 naming）。
- **保持入口极薄**：`SKILL.md` 只写「何时使用 / 路由边界」「最短执行路径」「完成标准与高风险警示」，建议控制在 **80 行以内**；长流程、参数说明、环境细节下沉到 `references/`，按需加载。
- **区分全局 Skill 与单项目文档**：仅服务单个仓库或一次项目的部署/排障笔记，优先放回该项目仓库（如 `AGENTS.md` 或项目内 docs），不要沉淀成全局常驻 Skill。
- **目录自包含且跨 Agent 可移植**：引用 `scripts/` 时基于当前 Skill 目录或运行时参数定位，禁止硬编码特定 Agent 的发现路径（如 `~/.codex/skills/...`）。
- **`scripts/` 只留可复用工具**：不得在 `scripts/` 中残留 `*_tmp` 调试脚本、`.bak` 备份、`__pycache__` 缓存或硬编码历史数据的单次批处理脚本。

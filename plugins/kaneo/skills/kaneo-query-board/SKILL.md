---
name: kaneo-query-board
description: 查询 Kaneo 研发看板的工作区、项目、看板状态列、成员、标签以及需求和 Bug 列表或任务详情。当用户询问「有哪些项目」「有哪些状态列」「查一下某某负责的需求或 Bug」「看看 MYF-3 的详情和子任务」「搜一下某个关键词的任务」时使用。
---

# 看板与任务查询

把用户的自然语言查询拆解为准确的 Kaneo 工具调用，交付清晰表格和事实出处。

## 开始前

- 不确定连接状态时先调用 `kaneo_config`（`action="get"` 或 `action="profile"`）。
- 任何工具返回 `kaneo-auth-required` 时，把其中的 `message` 原样转告用户，等待用户连接账户后回复「继续」，不要重试，也不要向用户要密码或令牌。

## 查询路径

1. **看工作区、项目、状态列、成员、标签**：调用 `kaneo_workspace`，按需指定 `mode`（`projects`、`columns`、`members`、`labels`、`overview`）。单工作区无需传 `workspaceId`。
2. **查需求或 Bug 列表**：调用 `kaneo_tasks`（`mode="list"`），可组合筛选 `project`、`status`（支持中文列名或 slug）、`priority`、`assigneeName`、`label`（如 `需求` 或 `Bug`）、`keyword`、`onlyOpen`、`dueBefore`、`dueAfter`。
3. **查单条任务完整详情**：调用 `kaneo_tasks`（`mode="detail"`），传 `ticketId`（如 `MYF-3`）或 `taskId`，一次拿到任务正文、验收子任务列表、评论和最近动态。
4. **跨项目搜索**：调用 `kaneo_tasks`（`mode="search"`）并传 `keyword`。

## 交付规则

- 遇到返回 `kaneo-unresolved` 候选列表时，直接把候选（名称与 ID）列给用户确认，不要自行猜测。
- 列表数据包含中文 `columns` 和 `rows`；若当前会话有 `query_result_chart` 工具，优先展示表格或图表，正文只写结论和筛选条件。
- 查不到时如实说明条件与空结果，不编造任务或数字。

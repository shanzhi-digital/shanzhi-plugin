---
name: kaneo-track-progress
description: 追踪团队每日研发进展、查看项目绑定代码仓（GitLab、Gitee、GitHub）近期提交与活跃分支、识别快完工研发以提醒产品经理准备下一版功能设计，并结合分支代码 Diff 逐项核验单个需求的验收完成度。当用户问「今天大家开发进展如何」「XZAI 最近代码开发进度怎么样」「谁快做完了要催产品经理」「MYF-3 具体做完了多少」时使用。
---

# 研发进展追踪与代码核验

不用研发手写日报，直接从 Kaneo 看板和服务端托管的 GitLab / Gitee / GitHub 代码仓动态中提取真实进展。

> **重要**：私有 GitLab / Gitee / GitHub 仓库的访问令牌由线上同步服务统一托管，**不要用网页抓取工具直接访问仓库网页链接**，也不要要求用户把 GitLab 镜像到 GitHub——直接调用 `kaneo_check_progress` 即可。

## 场景一：查看项目代码仓近期开发动态（即使看板尚未录任务）

1. 调用 `kaneo_check_progress`（`mode="repo"`，传 `project`），可选传 `branch`、`commitLimit` 或 `triggerSync=true`。
2. 直接汇报项目绑定仓库与环境分支上的近期提交（提交人、时间、做了什么改动）、活跃开发分支、待合并/已合并的 MR/PR，以及已核验的工单快照。

## 场景二：团队每日进展与催产品经理预警

1. 调用 `kaneo_check_progress`（`mode="team"`），可按需传 `project` 限定单项目。
2. 先用表格或 `query_result_chart` 呈现每位研发的进行中、待验收、待开发任务数和子任务完成度；若指定项目且返回了 `repoActivity`，同步附上代码仓最新进展。
3. **重点汇报 `pmAlerts`**：当某研发当前任务临近完成（进入待验收/审核中或子任务完成率达到 80%）且名下待开发任务为 0 时，明确点出姓名与当前任务，提醒产品经理尽快评审并分配下一版需求。

## 场景三：单个需求的具体代码进度核验

1. 调用 `kaneo_check_progress`（`mode="task"`），传 `ticketId`（如 `MYF-3`、`XZAI-1`）或 `taskId`，必要时补充 `branch`、`baseBranch`、`repo`。
2. 拿到任务的 `checklist`（验收子任务列表）和 `repoDiffs` / `githubDiff`（过滤掉锁文件与构建产物的净业务代码 Diff）后，逐条对照每项验收要求：
   - 明确看到对应实现代码：标「已完成」并指出关键改动文件；
   - 只看到部分实现（如只有后端接口或 UI 未联调）：标「进行中」并说明还差什么；
   - 未在 Diff 中看到相关实现：标「未开始」，不要凭空猜测。
3. 汇总给出综合完成度估算；如果用户希望同步回看板，可征得确认后用 `kaneo_update_task` 勾选 `completeSubtaskIds` 或写进度评论 `addComment`。
4. 若工具提示尚未绑定仓库，指导用户用 `kaneo_update_project` 把 Git 仓库地址和环境分支写入项目描述。

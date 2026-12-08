---
name: kaneo-manage-requirements
description: 在 Kaneo 研发看板里创建或修改项目（含写入项目描述与 Git 仓库分支）、录入新需求、提交 Bug、评审拆分验收子任务、修改需求内容或状态、指派负责人、添加评论，以及发起需要用户确认的删除任务操作。当用户说「帮我建一个项目」「改一下项目描述」「帮我录个需求」「提一个 Bug 给张三」「改一下 MYF-3」「把这个需求拆成验收清单」「删掉这条任务」时使用。
---

# 需求与 Bug 录入维护

在小智办公对话里直接完成需求与 Bug 的录入、评审拆分、修改流转，并对删除操作严格执行二次确认。

## 开始前

- 若不确定项目名称、可用状态列或成员姓名，先用 `kaneo_workspace` 查看项目、状态列和成员。
- 任何工具返回 `kaneo-auth-required` 时，把 `message` 原样转告用户并停下等待，不要重试或向用户索要凭据。

## 创建与修改项目

1. **创建项目**：调用 `kaneo_create_project`，传入 `name`（项目名称）和 `slug`（英文大写单号前缀，如 `SALP`、`SALT`、`MFP`）；若用户同时给了项目简介或 Git 仓库地址/环境分支（例如 `http://.../repo/-/tree/prod`），直接传给 `description`，工具会自动建好项目并保存描述。
2. **修改项目**：调用 `kaneo_update_project`，传入 `project`（名称、slug 或 ID）和要改的字段（`name`、`slug`、`description`、`icon`、`isPublic`、`includeSubtasks`），工具会先读后写并返回 `changes` 对照。

## 录需求与提 Bug

调用 `kaneo_create_task`：

1. **区分类型**：录需求设 `itemType="requirement"`（自动打「需求」标签），提 Bug 设 `itemType="bug"`（自动打「Bug」标签），一般事务用 `itemType="task"`。
2. **原话保真**：`title` 和 `description` 照用户的原话写，只改正明显的错别字和标点，不扩写、不润色、不替用户补充没说过的技术方案或排期。
3. **一次拆好验收清单**：PM 评审或用户列出验收点时，直接传 `subtasks` 数组，工具会自动创建子任务并挂接到主需求下。
4. **图片与附件真实上传**：需求包或聊天里带本地图片/文件时，直接把本地路径传给 `kaneo_create_task` 的 `attachments` 参数，或对已有任务调用 `kaneo_upload_attachment` 上传并自动嵌入 `![图片](url)` / `[📎 附件](url)`，不要只写纯文本文件名。
5. **指派规则**：Bug 可直接通过 `assigneeName` 指派给研发；需求若处于待产品经理评审阶段，可不填负责人并放入待评审/待办列。

## 修改需求与流转

1. 修改前先用 `kaneo_tasks`（`mode="detail"` 或 `mode="list"`）确认目标单号和现有内容，只改用户要求改的字段。
2. 调用 `kaneo_update_task` 修改 `title`、`description`、`status`、`priority`、`assigneeName`、`dueDate`、`addLabels`、`removeLabels`、`addSubtasks`、`completeSubtaskIds`、`addComment` 或 `moveToProject`。
3. 修改完成后，对照工具返回的 `changes` 逐条告知用户改了哪些字段。

## 删除任务（高危隔离）

- 删除只能调用 `kaneo_delete_task`，传入 `ticketIds` 或 `taskIds`。
- 该工具**不会立即删除**，只会在对话末尾渲染「确认删除」卡片。调用后提醒用户在卡片上核对并点「确认删除」，不要说已经删除，也不要通过清空标题等变通方式代替删除。

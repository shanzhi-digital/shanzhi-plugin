---
name: kaneo-manage-requirements
description: 在 Kaneo 研发看板里创建或修改项目、由 AI 从需求文档提取具体功能清单并先确认再一键入库与归档原文档、按必填 5 字段规范提交 Bug（支持多图直接存储且不解读图片）、修改需求状态或指派负责人、添加评论，以及发起需要用户确认的删除任务操作。当用户说「帮我建一个项目」「把这份需求文档拆成功能清单录进看板」「帮我录个需求」「提一个 Bug 给张三」「改一下 MYF-3」「删掉这条任务」时使用。
---

# 需求与 Bug 录入维护

在小智办公对话里完成项目管理、需求文档功能清单提取入库、规范化 Bug 反馈（多图直存不解读）与任务修改流转，并对删除操作严格执行二次确认。

## 开始前

- 若不确定产品/项目名称、可用状态列或成员姓名，先用 `kaneo_workspace` 查看项目、状态列和成员。
- 任何工具返回 `kaneo-auth-required` 时，把 `message` 原样转告用户并停下等待，不要重试或向用户索要凭据。

## 创建与修改项目

1. **创建项目**：调用 `kaneo_create_project`，传入 `name`（项目名称）和 `slug`（英文大写单号前缀，如 `SALP`、`SALT`、`MFP`）；若用户同时给了项目简介或 Git 仓库地址/环境分支（例如 `http://.../repo/-/tree/prod`），直接传给 `description`，工具会自动建好项目并保存描述。
2. **修改项目**：调用 `kaneo_update_project`，传入 `project`（名称、slug 或 ID）和要改的字段（`name`、`slug`、`description`、`icon`、`isPublic`、`includeSubtasks`），工具会先读后写并返回 `changes` 对照。

## 场景一：需求文档 → AI 提取具体功能清单 → 确认后一键入库

当用户发来需求文档（PRD、Markdown/Word/PDF/长文本或需求包）要求录入需求时：

1. **通读文档并提取具体功能清单**：完整阅读需求文档内容，把文档中的需求拆解成**具体、独立、可逐条验收的功能清单条目**（避免笼统概括，每条对应一个明确的功能点或验收项），同时提炼：
   - 需求标题（`title`）与归属产品（`project`）
   - 核心背景/目标摘要（`description`，忠于文档原意，不编造没写过的方案或排期）
   - 具体功能清单（将作为 `subtasks`，单次最多 50 条）
   - 拟一并上传归档的原需求文档与原型/参考图本地路径（将作为 `attachments`）
   - 若文档或用户明确提到优先级、指定负责人或截止日期，一并列出。
2. **先输出清单请用户确认（不要跳过）**：把整理好的需求标题、产品名、完整功能清单编号列表和拟归档附件清晰展示给用户，询问「请确认以上功能清单是否需要增删调整，确认后我将一键录入看板并归档原文档」。
3. **用户确认后一键入库**：收到确认后调用 `kaneo_create_task`：
   - 设 `itemType="requirement"`（自动打「需求」标签）；
   - 将确认后的功能清单传给 `subtasks`；
   - 将原需求文档与需求配图本地路径传给 `attachments`（确保看板可直接查看/下载，绝不只写文件名）。

## 场景二：提 Bug（5 项必填强校验 + 多图直存不解读）

提交 Bug 时必须严格遵守以下两条规则：

1. **Bug 图片直接存储，不要解读图片内容**：
   - 收到用户发送的 Bug 截图（1 张或多张）后，**严禁调用任何看图、视觉分析或 OCR 能力去解读图片内容**；
   - 直接保留用户全部图片的本地绝对路径，传给 `kaneo_create_task` 的 `attachments` 数组（支持多图，最多 20 张）存储到看板即可。
2. **5 项必填字段齐备才允许提交，缺任一项必须一次性反问**：
   - **产品名**（`project`）
   - **Bug 描述**（`description`，照用户原话记录，只改错别字不扩写，并提炼简明 `title`）
   - **图片**（`attachments`，至少 1 张本地图片，支持多图）
   - **优先级**（`priority`：`urgent` 紧急 / `high` 高 / `medium` 中 / `low` 低；禁止私自默认 `medium`）
   - **指定人员**（`assigneeName` 或 `assigneeId`）
   - 提交前先逐项核对，若缺任意字段，**先一次性反问用户补齐所有缺失字段**（可同时列出 `kaneo_workspace` 里的真实产品名和成员供选择）；若调用 `kaneo_create_task` 返回 `kaneo-missing-fields`，同样按其中的 `missingLabels` 与候选列表向用户反问，补齐后再调用 `kaneo_create_task`（设 `itemType="bug"`，自动打「Bug」标签）。

## 补充附件与修改流转

1. **给已有任务补传图片/附件**：调用 `kaneo_upload_attachment`，传 `ticketId`/`taskId` 和 `filePaths`（支持多图多文件），默认嵌入任务描述，也可设 `surface="comment"` 发到评论。
2. **修改需求/Bug**：修改前先用 `kaneo_tasks`（`mode="detail"` 或 `mode="list"`）确认目标单号和现有内容，只改用户要求改的字段。
3. 调用 `kaneo_update_task` 修改 `title`、`description`、`status`、`priority`、`assigneeName`、`dueDate`、`addLabels`、`removeLabels`、`addSubtasks`、`completeSubtaskIds`、`addComment` 或 `moveToProject`。
4. 修改完成后，对照工具返回的 `changes` 逐条告知用户改了哪些字段。

## 删除任务（高危隔离）

- 删除只能调用 `kaneo_delete_task`，传入 `ticketIds` 或 `taskIds`。
- 该工具**不会立即删除**，只会在对话末尾渲染「确认删除」卡片。调用后提醒用户在卡片上核对并点「确认删除」，不要说已经删除，也不要通过清空标题等变通方式代替删除。

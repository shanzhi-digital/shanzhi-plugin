---
status: accepted
---

# 干净母版单事务存入 AIReady PostgreSQL（在线权威真源），公文成品永不上云

脱敏编译后的干净母版二进制（单模板限额 ≤ 5 MiB）随模板元数据、槽位绑定及版本号在同一事务内持久化于 AIReady PostgreSQL，不引入外部对象存储依赖；数据库采用「模板头表（列表投影 + `UNIQUE(user_id, name)` + 当前版本号）」与「不可变版本表（独立二进制下载 + 请求幂等键 `clientRequestId`）」物理分离，并发更新严格通过乐观锁 `expectedVersion` 校验。云端数据库作为个人模板库的唯一权威真源，断网或不可达时直接明确报错，不提供离线写作。基于模板生成的公文成品与写作任务状态仅存本机，绝不上传 AIReady 后端。

## Considered Options

- **对象存储（MinIO/S3）+ 本地离线缓存降级**：支持大体积模板和断网只读写作，但引入跨库/对象存储一致性、额外部署配置以及多端改版后的本地陈旧缓存冲突风险。
- **PostgreSQL 头表/版本表分离 + 在线唯一权威源 + 业务成品仅落本机（已选）**：与 `personal-memory` 保持同一存储架构，列表查询不加载大二进制、网络超时重试幂等安全、删号级联清理彻底，同时保持「来样与成品均不入 AIReady 库」的统一数据边界。

## Consequences

- 本机 `Writing Job` 仅持久化 `{ issuer, accountId, templateId, version, cleanHash, fields, bodyMarkdown, jobRevision }`，**禁止缓存 `clean.docx` 母版二进制**；每次首次生成与改稿重渲均须在线拉取锁定版本并校验 `cleanHash`，断网仅可查看本机已生成的历史 `.docx`，禁止重渲与提交修改。
- 写作任务状态机由单调 `expectedRevision` 保护，防止迟到的模型工具调用覆盖用户在补充核对卡中手填的内容；受限元数据（如发文字号、成文日期）在工具执行层硬拒绝模型写入，仅允许前端人工 RPC 写入。
- 换电脑登录同一账号仅同步个人模板库，不跨设备同步公文成品或未完成写作草稿。

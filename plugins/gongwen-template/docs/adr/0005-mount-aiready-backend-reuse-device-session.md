---
status: accepted
---

# 挂载 AIReady 平台后端并复用宿主设备会话认证

公文模板插件直接挂载到配套的 AIReady 平台后端（`shanzhi-aiready`），在 `/api/client/gongwen-templates/...` 下扩展个人模板薄存储接口，并直接复用小智办公宿主已建立的 AIReady 设备 Bearer 会话（客户端通过宿主 `deepseekAccount` 服务获取/校验 grant 并订阅账号切换变化；服务端经 `DshDeviceAuthenticationFilter` 签发 `ROLE_DSH_CLIENT` 并从会话解析可信 `users.id` 与 `device_id`，禁止客户端透传 `userId`，账号归属按 `issuer + accountId` 隔离）。

## Considered Options

- **独立后端 + 自建插件浏览器授权（如 `contract-sure`/`salesforge`）**：不依赖 AIReady，但用户需要在插件内二次配置地址与登录授权，且需维护一套独立用户与权限库。
- **挂载 AIReady 平台后端并复用设备会话（已选，已核对 `personal-memory` 先例）**：用户登录小智办公即自动具备云端模板库能力（零二次登录），天然复用现有组织成员体系、HTTPS 约束、账号删除级联清理及切换环境自动隔离机制。

## Consequences

- 插件无需自建登录表单或长效插件令牌换取流程；但云端模板同步能力绑定 AIReady 登录态，未登录 AIReady 时无法同步云端。
- 宿主内账号/环境切换时须通过 `deepseekAccount` 订阅立即取消在途请求与旧草稿/预览上下文，防止跨账号污染。
- 后端接口设计须遵循 `shanzhi-aiready` 规范：先登记 `docs/api/` 再实施代码，在 `DshDeviceAuthenticationFilter` 与安全配置纳入新路径，统一 `{code, message, data}` 响应、`Cache-Control: no-store`、Flyway 迁移与乐观锁版本控制。

# Web 与 DSH 插件 AI 接口契约（v2）

## Worker AI 服务（当前接入）

Web 新链路使用与标注、建联相同的按需受管 DSH worker。原包新增 `dsh-question-set/worker`（或发布目录中的 `worker.js`）入口，仅注入 `tools`，不加载界面、不连接 PG、不启动 17862、不创建额外 DSH 会话。DSH 的平台模型由现有 worker 受管启动流程提供。

- Web 持久化任务快照、候选、逐题进度、查询凭证、执行和操作回执；每个数据源一次执行，顺序处理，候选额度全任务共享。
- Web 通过 `AIREADY_DATASET_DSH_SOCKET`（默认 `/run/aiready-dsh-dataset.sock`，同机无需填写）派发 `{protocolVersion:1,taskId,executionId,sourceId,deadlineAt}`；worker 成功领取后才启动 DSH，首条提示词来自 Web `/claim` 回执。
- 工具固定名 `question_set_snapshot_task`，沿用 read/plan/sample/query/answer/fail-item/finish。每次操作附唯一 requestId，向绑定的 Web 内部接口提交；数据库查询始终由 Web 执行，结果直接返回给该工具。
- `AIREADY_DATASET_EXECUTION_URL` 只能绑定 `http://127.0.0.1:<port>/internal/dataset-ai/tasks/<UUID>/executions/<UUID>`；不接受模型传入目的地。Web 本机接口拒绝 Origin 和转发头，并核对真实环回来源及 Host。
- `finish` 成功回执后可写 `AIREADY_DATASET_RECEIPT`，供 worker 及时退出。聊天结束不等于任务完成。取消、超时及重复执行由 Web 状态校验；重试从已持久化结果恢复，不依赖插件内存。
- 当前三场景、原题处理和关联表合并规则保持。仅 Web 用户确认后保存题库。

发布：执行 `node export-worker.js <目标目录>`，生成 worker 三个 JS 文件、模块 package.json、`dataset-worker-prompts.json` 与 `dataset-prompt-catalogue.json`。工具包安装到 AIReady worker 固定路径；两个 JSON 同版本放入 Web classpath。目录读取无需启动 DSH 或调用模型。

以下为旧常驻 HTTP v2 接口，保留供旧客户端使用；新 worker 链路不调用这些接口。

## 目标与分工

Web 负责产品界面、用户权限、题库持久化、数据源配置、数据库查询和结果保存；插件仅为 Web 提供 DSH AI 任务执行。浏览器只访问 Web 后端，Web 后端调用插件 HTTP。插件外部 v2 调用链不读取共享 PG、不调用 Web 数据源接口、不接收数据库密码或解密密钥。

本轮不要求完成插件自己的数据集界面。已有界面和旧内部路由保留，不作为 Web v2 联调的前提。现有 v1 HTTP 路由暂时保留兼容，不静默改变请求语义。

## 部署与访问

- 开发先采用同机 Web 后端与 DSH，插件监听 http://127.0.0.1:17862。
- 插件须保持 DSH 运行，外部接口 internalApi.enabled=true。
- 不要求服务令牌或 Authorization 请求头。只接受真实连接来源为环回地址、Host 为本机地址和端口的直接请求；出现 Origin、Forwarded、X-Forwarded-For、X-Forwarded-Host 任一请求头（包括空值）即拒绝。Web 后端自行构造请求，不透传浏览器来源或代理转发头。
- Web 服务端配置 DSH_AI_BASE_URL=http://127.0.0.1:17862。此前 DSH_DATASET_SOURCE_URL/TOKEN 属于插件调用 Web 的旧方向，本方案不需要。
- 若 Web 后端在远端、DSH 在个人电脑，远端的 127.0.0.1 不能访问个人电脑。届时另行配置受控隧道或部署可达的 DSH 执行端；本轮不公开插件端口到互联网。

## 调用过程

1. 用户在 Web 选中问题并启动泛化、查询或重新查询。
2. Web 校验权限，从自己的题库和数据源服务构造当前问题、数据源及表结构快照。
3. Web POST 创建插件 AI 任务，并保存业务任务与插件 taskId 的对应关系。
4. 插件用收到的快照启动 DSH 会话。无需查询时可直接返回候选问题。
5. AI 需要样本或 SQL 查询时，插件创建待执行 queryRequest；模型工具在插件内部等待。
6. Web 后端每约 1 秒 GET 查询任务状态，领取 pendingQueries。
7. Web 校验任务所属用户、源版本、表白名单、SQL 只读性并执行查询，把真实结果 POST 回插件。
8. 插件恢复等待的模型工具，AI 继续生成答案，必要时提出下一条 SQL。
9. 插件返回候选/更新结果及查询依据。Web 让用户检查，明确保存时才写题库。

所有网络请求均由 Web 后端发向插件。Web 轮询必须在后端执行，关闭浏览器不应让后台任务永久等待。

## v2 外部 HTTP 契约

五个原有任务接口保持不变，新增一个只读提示词目录接口。JSON 请求和响应。错误体统一为 {code, message}。旧路由不混用本契约。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /api/dataset/v2/ai-tasks | 创建任务，202 |
| GET | /api/dataset/v2/ai-tasks/{taskId} | 查询状态、待执行SQL、阶段结果，200 |
| POST | /api/dataset/v2/ai-tasks/{taskId}/query-results | 回传一条SQL结果，200 |
| POST | /api/dataset/v2/ai-tasks/{taskId}/cancel | 取消任务，200 |
| POST | /api/dataset/v2/ai-tasks/{taskId}/retry | 重试失败/取消部分，202，新taskId |
| GET | /api/dataset/v2/prompt-catalogue | 读取三个内置场景的提示词目录，200 |

本机访问检查失败403；参数错误400；不存在/过期404；版本、状态或重复提交冲突409；请求超限413；DSH执行端不可用503。不暴露题库CRUD、数据源凭据、配置写入或结果入库接口。

### 只读提示词目录（Web 提示词管理接入）

`GET /api/dataset/v2/prompt-catalogue`，无请求体和查询参数，200直接返回目录对象，不使用 `{task: ...}` 包装。响应带 `Cache-Control: no-store`。只允许GET，其他方法405。沿用现有loopback、Host及Origin/转发头限制，无需令牌。

目录从本版本实际提示词生成器与工具定义生成，不读取题库或任务，不启动模型、会话、PG或Web查询服务；示例均为虚构数据。只要DSH插件HTTP已启动，即使未配置业务服务也可读取。此接口不编辑、保存、下发提示词，原有五个任务接口和请求参数保持不变，任务执行无需先读取目录。

| 场景key | 固定展示名称 | kind / answerMode |
|---|---|---|
| generalize-none | 只泛化问题与关联表 | generalize / none |
| generalize-query | 泛化并查询答案与关联表 | generalize / query |
| answer-query | 查询答案与关联表 | answer / query |

顶层字段：`schemaVersion: 1`、`plugin: {name, version}`、`scenarios: [...]`。plugin版本取实际插件包声明；schemaVersion描述目录格式，与任务protocolVersion相互独立。

每个scenario字段：

| 字段 | 内容及Web用途 |
|---|---|
| key / name / purpose | 稳定场景标识、上述固定名称、简短业务说明 |
| kind / answerMode | 对应现有任务参数，不增加任务类型 |
| variants | 首次initial、重试retry两个变体；每项含key/name/planned/template/message及可选description |
| variables | key/label/description/type/source/channel及可选defaultValue；channel=message表示首次消息变量，context-read表示通过read返回的上下文 |
| tool | 实际工具name/description/parameters（JSON Schema）；不含execute等可执行函数 |
| allowedOperations | 此场景可用操作；generalize-none仅read/plan/finish，answer-query不允许plan |
| contextExamples | 每个变体的虚构read回执：key/name/description/tool/operation/cursor/result |
| completionRules | 目录读取、成功查询依据、关联表及finish等规则说明 |

`variants[].template`使用`{instructions}`占位，`message`由同一生成器填入虚构业务要求。任务未提供业务要求时采用插件默认指令。问题、去重列表、表结构、候选额度不在首条消息内；它们在`contextExamples[].result`中展示，字段与实际read回执同源。Web不要将二者拼成一条“实际发送消息”。工具schema列出完整操作参数，页面结合allowedOperations展示当前场景；重试已计划源不再plan，未计划源仍按首次流程plan。只泛化关联表仍可为空；查询成功须有正式SQL依据，保留旧关联与规划表并追加真实查询涉及表。

`generalize/query`首次read的items为空，选定原题放在questions中供规划使用；先调用plan，回执items按原题updates在前、新候选candidates在后返回，随后逐题查询。选定原题包括已有答案的题目，原答案不作为本次查询依据；即使plan无新候选，也要处理原题。已计划源重试时read.items只含未完成原题与候选；`generalize/none`不查询原题，候选在plan后即完成，重试read.items为空。

Web端新增读取目录能力即可，现有任务流程不改：

1. 后端复用已有DSH执行端base URL，用GET读取此完整路径；不要拼接在`/ai-tasks`后，也不要调用只解析`task`字段的方法。只配置地址，不透传浏览器Origin或转发头。
2. 在已有管理员权限下，向浏览器提供只读目录接口。浏览器不直接请求本机DSH；此会话不修改Web代码。
3. 提示词管理左侧新增“数据集”分组，三个条目取scenarios；复用模板正文、变量、调用工具、发送预览四个标签页，变体在场景内选择。
4. 模板取variant.template；首次消息预览取variant.message；工具上下文另展示contextExamples；变量来源取channel/source；工具参数按tool.parameters展示，完成规则取completionRules。
5. 读取运行中插件的目录，因此插件更新后刷新即可读取新内容。DSH不可达时仅此分组显示暂不可用，不影响原标注目录；不发起AI任务来获取提示词。

### 创建任务

```json
{
  "protocolVersion": 2,
  "clientRequestId": "web-generated-uuid",
  "kind": "generalize",
  "answerMode": "query",
  "context": {
    "datasetId": "web-dataset-id",
    "revision": 5,
    "questions": [
      {
        "id": "question-uuid",
        "question": "各街道养老机构的床位使用率是多少？",
        "answer": "",
        "sourceId": "source-uuid",
        "tableIds": ["web-stable-table-id"]
      }
    ],
    "existingQuestions": ["用于防止生成重复问题的已有问题文本"],
    "sources": [
      {
        "sourceId": "source-uuid",
        "name": "yibin_eldercare",
        "engine": "mysql",
        "connectionVersion": 0,
        "tables": [
          {
            "tableId": "web-stable-table-id",
            "schema": "business_schema",
            "name": "institution",
            "structureHash": "web-generated-stable-hash",
            "fields": [
              {"name": "id", "type": "bigint", "nullable": false}
            ]
          }
        ]
      }
    ]
  },
  "options": {
    "instructions": "可选的业务泛化要求",
    "maxCandidates": 10
  }
}
```

- clientRequestId 由 Web 为一次创建操作生成；请求超时后可以用同一ID和相同内容重发，返回同一任务。相同ID不同内容409。在任务保留期内有效。
- kind=generalize 生成候选；answerMode=none 只泛化问题，不查询或修改原题答案；query 先规划候选，再为全部选定原题（包括已有答案的原题）与新候选查询真实答案，原题在前、新题在后。没有候选时仍查询原题。
- kind=answer 必须 answerMode=query；处理传入的每条问题。首次查询与重新查询均使用此类型，由 Web 决定传哪些问题。
- context 是不可变快照。插件不依据 ID 向PG补查。每条问题须关联 sources 中的一个数据源；已有 tableIds 必须属于对应快照。
- Web 决定本次允许访问的表，传入完整字段信息；插件不能扩展白名单。sourceId/tableId为Web稳定标识，不由插件重算。
- questions 是本次选定原题：generalize/none将其用作泛化参考，generalize/query与answer/query均将全部原题作为updates处理对象；existingQuestions只提供必要的去重文本，不作为查询对象。敏感业务数据不要无关地加入上下文。
- instructions可省略，插件使用内置任务提示；不开放系统提示、任意工具或任意模型调用入口。
- maxCandidates默认10，上限20；仅generalize使用，只限制整批新候选数，原题不占额度。选定M道原题、maxCandidates=N时，generalize/query最多生成N道候选，共处理最多M+N道题；例如选3道原题、额度10，最多查询13道。Web无需增加参数或更换任务类型。
- 请求JSON初版上限1MiB（沿用当前限制）。超限返回413，Web提示缩小所选表和任务范围；不静默截断结构。

### 任务响应

创建、获取、取消、重试都返回 {"task": TaskView}。

```json
{
  "task": {
    "taskId": "plugin-task-uuid",
    "clientRequestId": "web-generated-uuid",
    "kind": "generalize",
    "status": "running",
    "startedAt": "ISO-8601",
    "finishedAt": null,
    "progress": {"phase": "waiting_query", "currentItemId": "original-or-candidate-question-uuid", "completed": 0, "total": 10, "success": 0, "failed": 0},
    "pendingQueries": [],
    "result": null,
    "error": null
  }
}
```

- status: running / cancelling / succeeded / failed / cancelled。
- phase: reading / planning / waiting_query / answering / finished。
- 查询等待期间status仍为running，Web依据phase展示“正在查询”。
- currentItemId为当前处理的原题ID或候选UUID，无当前题时为null；purpose=answer的query开始时绑定，answer或fail-item提交时立即发布结果并清除。sample只读取目录样本，不绑定题目。
- completed=success+failed；success统计state=completed，failed统计state=failed，不把query执行完当作整题完成。
- total在候选数量确定前可为null；generalize/query确定计划后包含全部原题及实际生成的候选数，原题不受maxCandidates限制；result执行期间可包含部分结果。
- error非空时为 {code,message}。
- 任务保留与当前实现一致：进程内保存，结束后最多1小时、最多200个已结束任务。DSH重启会丢失任务；Web需持久化已经收到的结果，并把404标为执行端任务丢失，不显示为空成功。

### 待执行 SQL

GET响应中的 pendingQueries 每项为：

```json
{
  "queryRequestId": "plugin-query-uuid",
  "purpose": "answer",
  "itemId": "original-or-candidate-question-uuid",
  "sourceId": "source-uuid",
  "connectionVersion": 0,
  "sql": "SELECT ...",
  "maxRows": 200,
  "timeoutMs": 45000,
  "tableId": null
}
```

- purpose=sample时tableId指明目标表、maxRows=10，itemId可为null；answer时itemId必填。
- 每项包含稳定queryRequestId。轮询会重复返回未完成项，Web必须按(taskId,queryRequestId)去重执行，不能每轮都执行一次SQL。
- 初版沿用插件顺序工具调用，通常每个任务只有一条等待SQL；Web仍按数组处理。
- AI按题处理：当前题query后必须先answer或fail-item再查询下一题，插件拒绝未提交当前题时切换到另一题的query。同题允许多条SQL及失败后调整SQL；单次SQL失败不将条目标为failed，只有fail-item才记录整题失败。此约束不增加自动续跑。
- maxRows是上限请求，不是允许Web放宽全局限制的授权；结果JSON也不得超过1MiB。
- Web决定每次任务允许的源和表；每条SQL只能查询queryRequest指明的数据源，不支持跨库直接JOIN。跨源问题由Web拆成独立源任务后组合，不由插件偷偷切换连接。
- Web必须使用现有只读SQL校验、真实表绑定、版本检查、查询超时、结果截断及连接清理。插件提供的SQL不是可信授权。
- 表版本变化、源停用、连接失效均回传结构化错误。不得偷偷换源或使用新版结构继续运行旧快照。

### 回传查询结果

成功：

```json
{
  "queryRequestId": "plugin-query-uuid",
  "status": "succeeded",
  "connectionVersion": 0,
  "result": {
    "columns": ["street", "occupancy_rate"],
    "rows": [["某街道", 0.72]],
    "rowCount": 1,
    "truncated": false,
    "tables": [
      {"tableId": "web-stable-table-id", "structureHash": "web-generated-stable-hash"}
    ]
  }
}
```

失败：

```json
{
  "queryRequestId": "plugin-query-uuid",
  "status": "failed",
  "error": {"code": "QUERY_TIMEOUT", "message": "查询超时"}
}
```

- 成功回传要求source版本一致，tables必须由Web查询执行层确认，不能原样相信AI自报的表名。rowCount是返回行数，不声称是完整结果总行数；truncated表示截断。
- 接受后返回 {"accepted":true,"queryRequestId":"..."}。同一queryRequestId相同回传幂等接受；不同内容409。
- 非本任务queryRequestId、任务取消后或结果已过期的回传409/404，不可唤醒其他模型工具。
- 插件校验版本、实际表集合及结构hash，保留当前“答案必须引用本条问题成功查询”的保证。
- SQL工具等待结果上限120秒（现有65秒需调整），Web单SQL执行最多45秒；任务整体上限30分钟。网络故障不得无限挂起。
- Web在插件接受前保留查询结果；POST丢失响应时重发结果，不能因此重跑SQL。数据库取消能力允许时，取消任务同步取消当前SQL。

### 最终结果

```json
{
  "datasetId": "web-dataset-id",
  "revision": 5,
  "sources": [{"sourceId":"source-uuid","connectionVersion":0}],
  "updates": [
    {
      "id": "question-uuid",
      "question": "各街道养老机构的床位使用率是多少？",
      "answer": "...",
      "sourceId": "source-uuid",
      "tableIds": ["web-stable-table-id"],
      "state": "completed",
      "queried": true,
      "error": null,
      "queries": [
        {"queryRequestId":"plugin-original-query-uuid","sql":"SELECT ...","connectionVersion":0,"rowCount":1,"truncated":false,"tables":[{"tableId":"web-stable-table-id","structureHash":"..."}]}
      ]
    }
  ],
  "candidates": [
    {
      "id": "plugin-generated-candidate-uuid",
      "question": "...",
      "answer": "...",
      "origin": "ai",
      "sourceId": "source-uuid",
      "tableIds": ["web-stable-table-id"],
      "state": "completed",
      "queried": true,
      "error": null,
      "queries": [
        {"queryRequestId":"plugin-query-uuid","sql":"SELECT ...","connectionVersion":0,"rowCount":1,"truncated":false,"tables":[{"tableId":"web-stable-table-id","structureHash":"..."}]}
      ]
    }
  ],
  "reason": ""
}
```

- updates沿用输入问题ID；candidates由插件生成新UUID。generalize/query的updates包含全部选定原题，candidates包含本次新题；generalize/none的updates为空；answer/query仅处理原题，candidates为空。Web须同时展示并允许用户采纳updates和candidates：updates按原ID更新已有题，candidates作为新题保存。
- 每条update/candidate包含state：pending（待处理）、querying（等待本题SQL结果）、answering（已收到查询结果、待提交答案或改写SQL）、completed（已提交答案或纯泛化已规划）、failed（已提交fail-item）。SQL失败后仍为answering，可同题重查。
- answerMode=none时候选在plan后即为completed，answer为空、queried=false、queries为空；关联表可返回规划选择的表，Web保存前仍验证。
- tableIds是问题完整关联表：原题保留输入关联，候选保留自身plan关联，成功答案引用的查询涉及表去重追加，已有顺序不变；失败、取消和重试不清空关联。新候选不自动继承整批参考问题的表。
- queries[].tables只记录对应成功SQL实际涉及表。Web逐项核对真实回执，并检查实际涉及表是完整tableIds的子集，不要求两者相等；完整关联仍须属于本次允许快照。保存已有问题时与当前关联去重合并。
- queried=true只能由成功SQL结果支撑，不依据AI口头声明。
- error按条目记录，整体任务成功也可能含失败条目，Web分别展示。
- Web保存前重验用户权限、题库revision及源版本、问题重复、字段合法性。冲突时保留候选供用户处理，不强行覆盖新版本。
- Web不把浏览器提交的“AI结果”直接当服务端证据；保存自己的任务记录/服务端结果，供用户选择应用。
- 插件没有结果应用/入库HTTP接口。取消与执行失败均不自动写题库。

### 重试

POST /{taskId}/retry，body={}。仅允许failed/cancelled且无在途SQL的任务；succeeded任务不在此接口重跑。

保留已完成条目与已确定的泛化候选，只重新处理未完成/失败条目，不重复泛化。保留成功项的completed及其答案/查询依据；失败与未完成项重置为pending，清空其答案、error及查询依据，新任务currentItemId为null。返回新taskId；Web建立新的任务映射及SQL请求去重空间。重试使用原快照；若源或题库版本已变化，由Web提示用户刷新并创建新任务。重新查询已经成功的题目走新的kind=answer创建请求。

## 插件实现与调用准备

v2外部链路已实现独立初始化：仅依赖DSH宿主的会话与工具服务，不调用openSharedDb或Web数据源服务。旧页面及v1路由保留原行为。

在DSH配置中为question-set插件配置 `internalApi: { enabled: true, port: 17862 }` 后重启DSH；不再读取或要求 `DSH_DATASET_API_TOKEN`。

本地Web后端使用 `DSH_AI_BASE_URL=http://127.0.0.1:17862`，不再配置 `DSH_AI_TOKEN`。

最小调用示例（PowerShell，无令牌）：

```powershell
$body = Get-Content -Raw ./ai-task.json
$created = Invoke-RestMethod -Method Post -Uri "$env:DSH_AI_BASE_URL/api/dataset/v2/ai-tasks" -ContentType 'application/json' -Body $body
$taskId = $created.task.taskId
Invoke-RestMethod -Method Get -Uri "$env:DSH_AI_BASE_URL/api/dataset/v2/ai-tasks/$taskId"
# 对pendingQueries执行真实只读查询后，构造本文query-results成功/失败JSON：
Invoke-RestMethod -Method Post -Uri "$env:DSH_AI_BASE_URL/api/dataset/v2/ai-tasks/$taskId/query-results" -ContentType 'application/json' -Body $queryResultJson
# 取消或重试：
Invoke-RestMethod -Method Post -Uri "$env:DSH_AI_BASE_URL/api/dataset/v2/ai-tasks/$taskId/cancel" -ContentType 'application/json' -Body '{}'
Invoke-RestMethod -Method Post -Uri "$env:DSH_AI_BASE_URL/api/dataset/v2/ai-tasks/$taskId/retry" -ContentType 'application/json' -Body '{}'
```

retry/cancel的请求体必须是空JSON对象；GET不带请求体。示例不是自动执行完整任务的脚本，Web必须实现后端轮询及查询去重。

## Web端接入工作

1. 新增DSH AI HTTP客户端，只读取服务地址、不发送令牌或来源转发头，处理五个v2任务接口；提示词管理另通过GET /api/dataset/v2/prompt-catalogue读取目录。
2. 新增业务任务协调器：用户授权、快照构造、任务记录、后端轮询、SQL去重执行、结果回传、故障与重启恢复标记。
3. 复用已有真实数据源执行能力及JDBC/DBX连接，在Web进程内执行只读SQL；不必为插件开放新的数据源HTTP接口。
4. 浏览器只访问Web后端。接通泛化、查询、重新查询、进度、取消、失败重试；同时展示原题updates和新题candidates并供用户确认采纳，不能只保存候选。generalize/query沿用现有请求参数，原题与候选的展示和保存按结果数组区分。
5. 服务端保存AI结果记录；保存题库时重验revision、用户权限、源版本及关联表，不能信任浏览器自报AI结果。
6. 取消尽可能中断SQL。一个失败SQL可回传给AI改写；源版本变化时Web应取消旧任务并要求用户刷新上下文。

## 结果字段补充

updates不返回origin，Web应保留原题来源；candidates固定返回origin=ai。条目error非空时为 `{code,message}`。任务响应还包含用于排查的questionIds、sourceId（可能省略）、sessionId和sessions字段，Web可忽略这些附加字段。

待执行SQL的purpose=sample时itemId为null；answer时tableId为null。读取完整目录由插件提供内部工具分页，不需要Web新增目录分页接口。

## 验证范围

插件协议测试覆盖独立初始化、真实HTTP传输、快照流程、SQL请求与结果回传、取消、失败续跑、幂等与版本/表结构校验。测试中的模型和SQL执行器为fixture；不代表已在真实DSH模型、真实Web后端及业务数据库完成端到端验证。

联合验收顺序：先纯泛化，再真实SQL答案，再取消/失败重试，最后确认保存及版本冲突。线上访问拓扑和发布另行安排。
# `session.parse` 模块合同

## 1. 原文解析

- **输入**：`POST /api/session/parse` 接收 `{ format, filename?, content }`。`format` 为 `json`、`markdown` 或 `text`，`content` 是 UTF-8 解码后的原始文件文本。
- **输出**：`{ session: { version: 1, title, format, status, sourceId, content, transcript, segments, diagnostics } }`。`status` 为 `ready` 或 `empty`。`sourceId` 由原文内容稳定生成。每个 `segment` 含 `sourceId`、稳定的 `segmentId`、`text`、`speaker`、`timestamp` 和 `position`。
- **来源引用**：`position` 使用 `{ start, end, unit: "utf16", path? }`。范围是左闭右开，可直接用于浏览器字符串 `slice()`。JSON 的范围指向原始 JSON 中对应的字符串值 token，`path` 保存 JSON Pointer；Markdown 和纯文本的范围指向原文正文。
- **运行状态**：解析为本地确定性操作，不调用模型。非空且含可解析片段时为 `ready`；空白或无对话片段时为 `empty`。
- **失败处理**：无效 JSON、未知格式、无效字符或超限内容返回 HTTP 400 和 `{ error, code }`。空内容返回 `empty`、空 `segments` 和诊断信息，不创建画布，也不调用 DeepSeek。

## 2. 导入分析

- **输入**：`POST /api/canvases/analyze` 接收画布标题及原始 `content` 和 `format`。服务端重新解析原文，不信任浏览器传来的片段或来源 ID。
- **输出**：返回生成的画布和实际使用的模型标识。画布含解析片段；图谱节点可选含 `sourceRefs: string[]`。
- **来源引用**：服务端仅保留指向本次解析 `segments[].segmentId` 的节点引用。模型不得创建输入中不存在的 ID。
- **运行状态**：前端显示 `pending`、`answered` 或 `failed`。调用沿用现有服务端 DeepSeek 配置，密钥仅在服务器读取和发送。
- **失败处理**：解析失败、DeepSeek 不可用、响应超时或图谱无效时返回对应 API 错误，前端保留已导入内容并允许重试。失败分析不写入半成品画布。

## 3. 画布存储与图谱节点

- **输入**：有效的原始文本、解析元数据和带 `sourceRefs` 的图谱。空白画布及经典 Demo 可以没有来源元数据。
- **输出**：SQLite 画布记录保存原始 `source`、`sourceId`、格式和序列化片段；画布 API 将片段与图谱节点引用一并返回。
- **来源引用**：每个 `sourceRefs` 项必须能在同一画布的片段中找到对应 `segmentId`。旧画布和无引用的节点继续按原结构读取。
- **运行状态**：解析与分析成功后持久化；复制和画布备份恢复时保留来源数据和引用。
- **失败处理**：未知来源 ID、损坏的片段或不合法节点结构拒绝保存或恢复，并返回校验错误。数据库新增字段采用启动时增量迁移，已有画布可继续读取。

## 4. 节点回查

- **输入**：用户选中含 `sourceRefs` 的节点，并选择其中一个来源片段。
- **输出**：打开当前画布原文面板，滚动到对应片段并标记原文范围；片段元数据同时展示说话人和时间。
- **来源引用**：以图谱节点 `sourceRefs` 查找当前画布的 `segments`，再以片段 `position` 定位原文。
- **运行状态**：有有效引用时显示回查入口；经典 Demo 和无引用节点维持现有界面。
- **失败处理**：来源片段缺失或位置超出原文时显示普通来源内容并记录可见错误，不影响节点编辑和聊天。

## 5. 经典 Demo 兼容

- **输入**：现有固定 Demo 数据、经典对话树、节点上下文和聊天记录。
- **输出**：原有 Demo 内容、样式、追溯和聊天行为。
- **来源引用**：继续使用 Demo 已有的证据 ID、节点锚点和上下文快照，不转换为导入会话的 `segmentId`。
- **运行状态**：session.parse 只服务导入会话和自建画布。
- **失败处理**：缺失新增来源字段按旧版无引用画布处理，不阻断 Demo 加载或交互。

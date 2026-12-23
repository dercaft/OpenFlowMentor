# FlowMentor 学习能力模块合同

## 架构和共同规则

经典 Demo 继续使用 `model.ts` 中的固定图谱、`ContextSnapshot`、`Question.parentId`、证据锚点和原有聊天界面。模块面板只出现在自建画布中。自建画布沿用 `Canvases.tsx` 与 `canvas-library.ts` 的编辑和保存路径，新增能力通过同源 `/api` 请求调用。

Python `server.py` 校验用户、画布、输入和来源，调用服务端 `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` 配置，并写入 SQLite。密钥不发送到浏览器。主要数据表为 `canvases`、`canvas_turns`、`context_snapshots`、`canvas_concepts`、`canvas_relations`、`module_runs`、`canvas_workflows` 和 `workflow_versions`。数据库启动时通过新增字段和新表完成兼容迁移。

除 `session.parse` 外，模块统一使用 `POST /api/modules/{module}`。请求 JSON 包含 `canvasId` 和各模块输入。返回 `{ run: { id, module, status, input, output, sourceRefs, error, createdAt, updatedAt } }`。模型模块复用服务端限流、JSON 结构校验和错误映射。输入来源必须属于该画布。输出引用不接受模型自造的 ID。

来源引用有两类。导入会话使用 `seg_<内容哈希片段>_<UTF-16起点>_<UTF-16终点>`，可定位 JSON/Markdown/纯文本原文。自建画布聊天使用 `turn_<问题编号>`，回到对应问答。用户拒绝、无结果、待核实、等待确认等状态不会伪装成成功。

## 阶段一：解析、概念和上下文

| 模块 | 输入 | 输出 | 来源引用 | 状态 | 失败处理 |
|---|---|---|---|---|---|
| `session.parse` | `POST /api/session/parse`，`format` 为 `json`、`markdown` 或 `text`，以及原文和可选文件名 | 标题、原文、整理后的 transcript、segments、diagnostics | 内容哈希形成稳定 `sourceId`；片段有稳定 `segmentId`、说话人、时间、原文左闭右开 UTF-16 区间，JSON 另带 JSON Pointer | `ready` 或 `empty`；不调用模型 | 空白内容返回空状态；非法 JSON、格式、字符、大小或片段数返回带错误码的 4xx，不建画布 |
| `concept.extract` | `canvasId`、学习目标、所选 `sourceRefs`；片段来自解析结果或已完成聊天轮次 | 类型化 `nodes`、`relations`、被排除项；每个节点有类型、名称、说明、置信状态 | 每个节点和关系都要求一个以上真实 `sourceRefs`；没有来源的结论被排除 | `running` → `awaiting_confirmation`；用户确认后 `succeeded`，拒绝后 `dismissed` | DeepSeek 无响应或结构错误时 run 记为 `failed`，不会写入概念图；格式有效但缺引用的项单独排除 |
| `concept.expand` | 现有概念图、扩展问题、目标和可核对片段 | 相对现有图谱的增量节点、增量关系、重复数量和被排除项 | 引用仅能来自当前画布的来源索引 | `running` → `awaiting_confirmation` → `succeeded` / `dismissed` | 合并前按规范化概念名和关系端点/类型检查重复；无来源结论拒收；API 失败可重试 |
| `context.pack` | 所选概念 ID、关系 ID、自建画布节点/关系锚点、证据 `sourceRefs` 和可选父问题 ID | 固定快照，包含提交时间、父回答、所选概念/关系、画布节点/连线标签、路径和来源片段 | 概念/关系及画布锚点反查来源；证据直接引用片段或问答 ID | 确定性 `succeeded`；快照不可变 | 画布外 ID、失效父回答、内容已变化的锚点或不存在的来源返回校验错误；不调用模型 |
| `question.branch` | 自建画布聊天中的问题、`parentTurnId`、所选 `sourceRefs` 和节点/关系锚点 | 回答、图谱增量和本轮父子关系 | 本轮 `sourceRefs`、`anchorRefs` 和 `contextSnapshotId` 持久化；上下文由 `context.pack` 生成 | `pending`、`succeeded`、`failed`；成功回答可继续作为父问题 | 问题失败时保留父问题、锚点和提交快照，显示可重试状态；父回答无效时拒绝提交 |

`question.branch` 使用 `POST /api/canvases/{id}/chat`。请求可带 `parentTurnId`、`sourceRefs`、`selectedNodeIds`、`selectedRelationIds` 和 `anchorRefs`。锚点指向画布字段、节点路径和当时的节点标签；连线锚点记录起止节点。服务端在生成前重新核对路径与标签，图谱改动后过期的锚点会被拒绝。每个 `canvas_turns` 保存 `parent_turn_id`、`context_snapshot_id`、`source_refs`、`anchor_refs`、`status` 和 `error`。自建画布把这些锚点用于多选上下文、问题标记和问题回查。经典 Demo 继续使用原有问题树和上下文逻辑。

自建画布的工作流关系图由浏览器从两棵已存树生成。工作流明细沿用原有父子关系。工作步骤与独立知识点可通过标签匹配，或通过只归属该步骤的共同原文片段匹配。知识点如果匹配两个步骤，可以显示两条曲线。独立知识点缺少匹配时留在知识图谱中，已经显示的知识点可以带出其子概念。每条曲线保留两个端点各自的字段和路径，可直接作为话题上下文。排版和选中高亮不改写原数据，也不会触发模型调用。

## 阶段二：学习产物

| 模块 | 输入 | 输出 | 来源引用 | 状态 | 失败处理 |
|---|---|---|---|---|---|
| `explain.generate` | 学习者水平、目标概念、学习目标、来源片段 | 分步骤讲解、例子、关键结论 | 每步/例子/结论分别保存 `sourceRefs`；没有充分证据时标 `needs_verification` 并保留原文入口 | `running`、`succeeded`、`failed` | 无法解析或没有可展示内容时记失败；无引用的段落会标待核实 |
| `resource.search` | 概念和学习目标，可选来源概念 | Bilibili、YouTube 结果，含标题、平台、原链接、时长/时间点、推荐原因、检索时间 | 原平台 URL 是可核对来源；查询对应的画布来源引用单独保存 | `running`、`succeeded`、`partial`、`no_results`、`failed` | 两个平台分别返回状态；单个平台失败保留另一侧结果；双侧无结果明确显示无结果 |
| `widget.compose` | 概念和学习目标，可选来源片段 | 登记类型、参数、说明和来源的组件规格 | 组件规格带 `sourceRefs` 和置信状态 | `running`、`succeeded`、`failed` | 服务端校验类型和参数结构；浏览器只通过白名单渲染，不执行模型返回的代码 |
| `quiz.generate` | 概念 ID、目标、难度和题数 | 题目、选择项、参考答案、解析、评分规则、所考概念 | 每题关联输入概念和有效 `sourceRefs` | `running`、`succeeded`、`failed` | 缺少概念或来源的题目会被拒绝；没有有效题目时 run 记失败 |
| `answer.grade` | 已生成题目 ID、评分规则、学习者答案 | 得分、步骤反馈、可能误区、建议练习、可选图谱建议 | 引用题目概念及来源片段；图谱建议仍需有真实引用 | `running`、`succeeded` 或 `awaiting_confirmation` | 输入不全不判分；模型错误记失败；图谱建议只有用户确认后才保存 |

前端组件只允许 `term_cards`、`compare_table`、`step_sequence`、`self_check`。用户调整参数后仍通过同一白名单校验。组件提供翻卡、自测揭示、步骤完成状态等可检查结果。

## 阶段三：工作流

| 模块 | 输入 | 输出 | 来源引用 | 状态 | 失败处理 |
|---|---|---|---|---|---|
| `workflow.compose` | 用户目标、服务端能力清单、可用来源；可选当前工作流和聊天式修改要求 | 有向无环步骤图，每个节点含能力、标题、依赖、输入、启用状态 | 节点 `inputRefs` 指向可查来源；缺来源标待核实 | 模块 run 状态和每个节点的实时运行状态分开保存 | 拒绝未登记能力、循环依赖、未知节点或来源；模型失败不覆盖当前版本 |
| `workflow.run` | 已保存工作流或指定步骤 ID | 节点输入、输出、模型信息、错误和最终图状态 | 每步沿用所选来源；依赖由 `dependsOn` 表示 | 节点可处于 `queued`、`running`、`succeeded`、`failed`、`blocked`、`disabled`、`waiting_input`、`awaiting_confirmation` 或 `cancelled` | 提供取消、单步重试、失败阻断下游、依赖校验和历史版本恢复；运行过程写入 `module_runs` 与 `canvas_workflows` |

工作流读取、编辑、运行、取消、恢复接口为 `GET/PATCH /api/canvases/{id}/workflow`、`POST /workflow/run`、`POST /workflow/cancel`、`GET /workflow/versions`、`POST /workflow/restore`。运行状态写回图谱，版本快照单独保存。前端支持拖动重排、添加/删除/禁用步骤和聊天式修改。

## 验证入口

- 后端：`python verify-server.py`。
- 类型与模型：`npm test`。
- 浏览器交互：`node verify-ui.cjs`，运行前需要安装 Playwright Chromium。
- 线上服务健康状态：`/api/health`。只返回是否已配置 DeepSeek，不返回密钥。

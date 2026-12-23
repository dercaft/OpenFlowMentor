type WorkId = "w1" | "w2" | "w3" | "w4" | "w5" | "w6" | "w7" | "w8" | "w9";
type KnowledgeId = "k1" | "k2" | "k3" | "k4" | "k5" | "k6" | "k7" | "k8" | "k9";
type NodeId = WorkId | KnowledgeId;
type Topology = "sequence" | "tree" | "graph";
type ViewMode = "workflow" | "knowledge";
type Pane = "graph" | "chat";
type ExperimentState = { strategy: "row" | "batch"; invalidAt: number };
type Anchor =
  | { kind: "node"; id: NodeId }
  | { kind: "edge"; id: string }
  | { kind: "question"; id: string }
  | { kind: "artifact"; id: string; state: ExperimentState };
type GraphNode = {
  id: NodeId;
  kind: "work" | "knowledge";
  title: string;
  subtitle: string;
  description: string;
  evidenceIds: string[];
  related: NodeId[];
  status: "done" | "failed" | "open";
};
type GraphEdge = {
  id: string;
  source: NodeId;
  target: NodeId;
  kind: "flow" | "branch" | "merge" | "retry" | "knowledge" | "attachment";
  label: string;
  description: string;
};
type Evidence = { id: string; title: string; raw: string; files: string[] };
type ContextSnapshot = {
  anchors: Anchor[];
  nodeIds: NodeId[];
  edgeIds: string[];
  evidenceIds: string[];
  ancestorIds: string[];
  referenceIds: string[];
  artifactStates: { id: string; state: ExperimentState }[];
  topology: Topology;
  knowledgeTopology?: Topology;
};
type Question = {
  id: string;
  treeId: string;
  parentId: string | null;
  title: string;
  answer: string | null;
  snapshot: ContextSnapshot;
  createdAt: string;
  artifactIds: string[];
};
type GraphChatGroup = {
  treeId: string;
  root: Question;
  entry: Question;
  count: number;
};
type Exploration = { id: string; title: string };
type LearningState = {
  version: 4;
  questions: Question[];
  trees: Exploration[];
};

const EVIDENCE: Evidence[] = [
  {
    id: "E01",
    title: "提出 CSV 批量导入需求",
    raw: "合成 Session · 用户要求：必填 title；external_id 用于去重；任意行无效时整批不能写入；重复上传不能重复创建任务。",
    files: [],
  },
  {
    id: "E02",
    title: "检查任务模型与路由",
    raw: "合成读取记录：Task.create() 每次调用都会提交事务；external_id 尚无唯一约束。",
    files: ["tasks.py", "models.py"],
  },
  {
    id: "E03",
    title: "首次实现与边界测试",
    raw: "合成代码：for row in csv.DictReader(file): validate(row); Task.create(row)\n新增合法 CSV、非法第二行和重复 external_id 三个测试。",
    files: ["tasks.py", "test_import.py"],
  },
  {
    id: "E04",
    title: "非法第二行导致部分写入",
    raw: "合成测试：test_invalid_second_row_rolls_back FAILED\nExpected: 0 tasks\nActual: 1 task\n第一行已提交，第二行缺少 title。",
    files: ["tasks.py", "test_import.py"],
  },
  {
    id: "E05",
    title: "重复上传导致重复任务",
    raw: "合成测试：test_duplicate_external_id FAILED\nExpected: 1 task\nActual: 2 tasks\n重复 external_id 未受到数据库约束。",
    files: ["models.py", "test_import.py"],
  },
  {
    id: "E06",
    title: "整批校验与事务写入",
    raw: "合成修正：rows = parse_and_validate_all(file)\nwith db.transaction():\n    for row in rows: insert_on_conflict_do_nothing(row)\n无效行在写入之前拒绝整批数据；数据库写入失败时，事务中的写入一起回滚。",
    files: ["tasks.py"],
  },
  {
    id: "E07",
    title: "唯一约束与冲突处理",
    raw: "合成迁移：UNIQUE(external_id)\nINSERT ... ON CONFLICT(external_id) DO NOTHING\n本例假定 external_id 全局唯一且非空时参与去重；重复键选择忽略，不更新原记录。",
    files: ["models.py", "migration_014.sql"],
  },
  {
    id: "E08",
    title: "三个回归测试通过",
    raw: "合成测试：pytest -q test_import.py\n3 passed\n仅覆盖合法 CSV、非法第二行整批拒绝、重复 external_id 不重复创建。",
    files: ["test_import.py"],
  },
  {
    id: "E09",
    title: "交付时记录未验证范围",
    raw: "合成交付：尚未验证并发上传、超大文件、空 external_id 和历史数据迁移冲突。图中的并发边界分支与重试连线用于交互结构演示，不代表原 Session 已执行这些工作。",
    files: ["tasks.py", "models.py", "test_import.py"],
  },
];

const GRAPH_NODES: GraphNode[] = [
  {
    id: "w1",
    kind: "work",
    title: "明确需求",
    subtitle: "验收条件与输入边界",
    description:
      "把批量导入需求拆成可以检查的行为：合法批次成功、无效批次零写入、重复上传不重复创建。",
    evidenceIds: ["E01"],
    related: ["k1", "k2"],
    status: "done",
  },
  {
    id: "w2",
    kind: "work",
    title: "阅读已有代码",
    subtitle: "模型与路由",
    description: "发现 Task.create() 逐条提交，external_id 没有唯一约束。",
    evidenceIds: ["E02"],
    related: ["k3", "k5"],
    status: "done",
  },
  {
    id: "w3",
    kind: "work",
    title: "首次实现",
    subtitle: "解析、校验、逐行写入",
    description:
      "初版边校验边写入，并增加三个边界测试。后面的无效行无法撤销前面已经提交的记录。",
    evidenceIds: ["E03"],
    related: ["k2", "k3", "k8"],
    status: "done",
  },
  {
    id: "w4",
    kind: "work",
    title: "测试失败",
    subtitle: "部分写入与重复创建",
    description: "两个失败测试分别暴露整批原子性和重复上传去重问题。",
    evidenceIds: ["E04", "E05"],
    related: ["k3", "k4", "k5", "k8"],
    status: "failed",
  },
  {
    id: "w5",
    kind: "work",
    title: "事务修正",
    subtitle: "整批校验与原子写入",
    description:
      "先校验全部输入，再把写入放进一个事务。此步骤处理整批写入的原子性。",
    evidenceIds: ["E06"],
    related: ["k2", "k3", "k4"],
    status: "done",
  },
  {
    id: "w6",
    kind: "work",
    title: "唯一约束",
    subtitle: "去重键与冲突处理",
    description:
      "增加 external_id 唯一约束，并选择忽略冲突。此步骤处理同一键的重复创建。",
    evidenceIds: ["E07"],
    related: ["k5", "k6", "k7"],
    status: "done",
  },
  {
    id: "w7",
    kind: "work",
    title: "回归验证",
    subtitle: "三个已覆盖场景通过",
    description:
      "三个回归测试通过。测试结果只支持记录中的场景，不证明所有输入和并发情况正确。",
    evidenceIds: ["E08"],
    related: ["k8", "k9"],
    status: "done",
  },
  {
    id: "w8",
    kind: "work",
    title: "并发边界",
    subtitle: "待验证 · 结构演示",
    description:
      "并发上传属于尚未验证的范围。此节点用于展示树的独立分支，不表示已经执行并发测试。",
    evidenceIds: ["E09"],
    related: ["k5", "k6", "k9"],
    status: "open",
  },
  {
    id: "w9",
    kind: "work",
    title: "交付与风险",
    subtitle: "结果与未验证事项",
    description:
      "交付已实现能力，并保留超大文件、并发上传、空键和历史迁移冲突等未验证事项。",
    evidenceIds: ["E09"],
    related: ["k1", "k7", "k9"],
    status: "done",
  },
  {
    id: "k1",
    kind: "knowledge",
    title: "验收条件",
    subtitle: "目标变成可验证行为",
    description:
      "把需求变成可以判断通过或失败的规则。本例要求无效批次不留下任何任务。",
    evidenceIds: ["E01", "E09"],
    related: ["w1", "w9"],
    status: "done",
  },
  {
    id: "k2",
    kind: "knowledge",
    title: "输入校验",
    subtitle: "格式、必填与边界",
    description:
      "在产生副作用之前检查输入格式和业务约束。解析成功不等于业务校验成功。",
    evidenceIds: ["E01", "E03", "E06"],
    related: ["w1", "w3", "w5"],
    status: "done",
  },
  {
    id: "k3",
    kind: "knowledge",
    title: "数据库事务",
    subtitle: "提交与回滚",
    description:
      "把多个数据库操作放在同一个工作单元中，成功时提交，失败时一起回滚。",
    evidenceIds: ["E02", "E04", "E06"],
    related: ["w2", "w3", "w4", "w5"],
    status: "done",
  },
  {
    id: "k4",
    kind: "knowledge",
    title: "原子性",
    subtitle: "全部生效或全部不生效",
    description:
      "一次操作的组成部分要么全部生效，要么全部不生效。事务是数据库中实现原子性的机制之一。",
    evidenceIds: ["E04", "E06"],
    related: ["w4", "w5"],
    status: "done",
  },
  {
    id: "k5",
    kind: "knowledge",
    title: "唯一约束",
    subtitle: "数据库保证键不重复",
    description:
      "由数据库拒绝重复键。约束需要与去重键范围、空值规则和冲突处理策略一起定义。",
    evidenceIds: ["E02", "E05", "E07"],
    related: ["w2", "w4", "w6", "w8"],
    status: "done",
  },
  {
    id: "k6",
    kind: "knowledge",
    title: "幂等性",
    subtitle: "重复请求不重复生效",
    description:
      "相同操作重复执行，所关注的最终效果不重复增加。本例限定为同一 external_id 不重复创建任务。",
    evidenceIds: ["E01", "E05", "E07"],
    related: ["w6", "w8"],
    status: "done",
  },
  {
    id: "k7",
    kind: "knowledge",
    title: "冲突处理",
    subtitle: "忽略、拒绝或更新",
    description:
      "唯一键冲突时必须确定业务行为。本例选择忽略已有键，尚未验证相同键但不同内容等边界。",
    evidenceIds: ["E06", "E07", "E09"],
    related: ["w6", "w9"],
    status: "done",
  },
  {
    id: "k8",
    kind: "knowledge",
    title: "回归测试",
    subtitle: "固定已发现的问题",
    description:
      "用可重复执行的测试检查已发现的缺陷，确认修正后预期行为没有再次失效。",
    evidenceIds: ["E03", "E04", "E05", "E08"],
    related: ["w3", "w4", "w7"],
    status: "done",
  },
  {
    id: "k9",
    kind: "knowledge",
    title: "验证边界",
    subtitle: "通过不等于覆盖全部",
    description:
      "测试通过只证明特定输入和环境中观察到的行为。未覆盖的范围应独立记录。",
    evidenceIds: ["E08", "E09"],
    related: ["w7", "w8", "w9"],
    status: "open",
  },
];

const EXPLORATIONS: Exploration[] = [
  { id: "t1", title: "从失败到可靠写入" },
  { id: "t2", title: "三个测试意味着什么" },
];

function getNode(id: NodeId): GraphNode {
  const result = GRAPH_NODES.find((node) => node.id === id);
  if (!result) throw new Error(`未知节点：${id}`);
  return result;
}

function workflowIds(topology: Topology): WorkId[] {
  return topology === "sequence"
    ? ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w9"]
    : topology === "tree"
      ? ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"]
      : ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w9"];
}

function graphEdges(topology: Topology): GraphEdge[] {
  const flow = (
    source: WorkId,
    target: WorkId,
    kind: GraphEdge["kind"] = "flow",
    label = "接着执行",
    description = "合成工作记录中的执行顺序。",
  ): GraphEdge => ({
    id: `${source}-${target}`,
    source,
    target,
    kind,
    label,
    description,
  });
  const trunk = [
    flow("w1", "w2"),
    flow("w2", "w3"),
    flow("w3", "w4", "flow", "测试暴露问题"),
  ];
  const work =
    topology === "sequence"
      ? [
          ...trunk,
          flow("w4", "w5", "flow", "修复原子写入"),
          flow("w5", "w6", "flow", "补充去重机制"),
          flow("w6", "w7", "flow", "重新验证"),
          flow("w7", "w9", "flow", "交付"),
        ]
      : topology === "tree"
        ? [
            ...trunk,
            flow(
              "w4",
              "w5",
              "branch",
              "原子性分支",
              "树形视图按问题拆出独立分支，不声明两个分支并行执行。",
            ),
            flow(
              "w4",
              "w6",
              "branch",
              "去重分支",
              "树形视图按问题拆出独立分支，不声明两个分支并行执行。",
            ),
            flow("w5", "w7", "flow", "回归验证"),
            flow(
              "w6",
              "w8",
              "flow",
              "待验证边界",
              "结构演示：并发边界尚未执行。",
            ),
          ]
        : [
            ...trunk,
            flow("w4", "w5", "branch", "修复原子性"),
            flow("w4", "w6", "branch", "修复去重"),
            flow("w5", "w7", "merge", "汇合验证"),
            flow("w6", "w7", "merge", "汇合验证"),
            flow("w7", "w9", "flow", "交付"),
            flow(
              "w7",
              "w3",
              "retry",
              "重试 · 结构演示",
              "可选重试边仅用于展示图中的回环；合成 Session 未发生这次重试。",
            ),
          ];
  const knowledge: GraphEdge[] = [
    {
      id: "k1-k2",
      source: "k1",
      target: "k2",
      kind: "knowledge",
      label: "细化",
      description: "验收条件确定需要校验的输入约束。",
    },
    {
      id: "k2-k4",
      source: "k2",
      target: "k4",
      kind: "knowledge",
      label: "前置保障",
      description: "先校验全部输入，避免无效批次在校验途中产生写入。",
    },
    {
      id: "k3-k4",
      source: "k3",
      target: "k4",
      kind: "knowledge",
      label: "实现机制",
      description: "数据库事务提供整批写入所需的原子性。",
    },
    {
      id: "k5-k7",
      source: "k5",
      target: "k7",
      kind: "knowledge",
      label: "触发",
      description: "唯一键发生冲突时需要明确忽略、拒绝或更新。",
    },
    {
      id: "k7-k6",
      source: "k7",
      target: "k6",
      kind: "knowledge",
      label: "实现机制",
      description: "去重键、唯一约束和冲突处理共同实现本例的幂等行为。",
    },
    {
      id: "k4-k8",
      source: "k4",
      target: "k8",
      kind: "knowledge",
      label: "验证",
      description: "回归测试检查无效批次是否留下部分数据。",
    },
    {
      id: "k6-k9",
      source: "k6",
      target: "k9",
      kind: "knowledge",
      label: "边界",
      description: "幂等行为仍需检查并发、空键和相同键不同内容等范围。",
    },
    {
      id: "k8-k9",
      source: "k8",
      target: "k9",
      kind: "knowledge",
      label: "覆盖范围",
      description: "已通过测试与尚未验证的范围分别记录。",
    },
  ];
  return [...work, ...knowledge];
}

function knowledgeIdsFor(topology: Topology): KnowledgeId[] {
  return topology === "graph"
    ? ["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9"]
    : ["k1", "k2", "k3", "k4", "k5", "k7", "k6", "k8", "k9"];
}

function knowledgeEdgesFor(topology: Topology): GraphEdge[] {
  if (topology === "graph")
    return graphEdges("graph").filter((edge) => edge.kind === "knowledge");
  const readingEdge = (
    source: KnowledgeId,
    target: KnowledgeId,
  ): GraphEdge => ({
    id: `${topology === "sequence" ? "ks" : "kt"}-${source}-${target}`,
    source,
    target,
    kind: "knowledge",
    label:
      topology === "sequence"
        ? "建议学习顺序"
        : source === "k1"
          ? "学习分支"
          : "前置学习组织",
    description:
      topology === "sequence"
        ? `建议先阅读「${getNode(source).title}」，再阅读「${getNode(target).title}」。这条边表示学习阅读顺序，不代表原始概念之间的因果关系，也不表示工作执行顺序。`
        : `将「${getNode(target).title}」组织在「${getNode(source).title}」之后学习。这是建议的学习分支与前置学习组织，不是原始材料中的概念因果关系，也不表示工作执行顺序。`,
  });
  if (topology === "tree")
    return [
      readingEdge("k1", "k2"),
      readingEdge("k1", "k3"),
      readingEdge("k3", "k4"),
      readingEdge("k1", "k5"),
      readingEdge("k5", "k7"),
      readingEdge("k7", "k6"),
      readingEdge("k1", "k8"),
      readingEdge("k8", "k9"),
    ];
  const ids = knowledgeIdsFor("sequence");
  return ids.flatMap((source, index) => {
    const target = ids[index + 1];
    return target ? [readingEdge(source, target)] : [];
  });
}

function attachmentEdges(): GraphEdge[] {
  return GRAPH_NODES.filter((node) => node.kind === "work").flatMap((work) =>
    work.related.flatMap((id) => {
      const knowledge = getNode(id);
      return knowledge.kind === "knowledge"
        ? [
            {
              id: `${work.id}-${knowledge.id}`,
              source: work.id,
              target: knowledge.id,
              kind: "attachment",
              label: "工作实例",
              description: `工作步骤「${work.title}」关联知识点「${knowledge.title}」。工作记录：${work.description} 知识说明：${knowledge.description}`,
            } satisfies GraphEdge,
          ]
        : [];
    }),
  );
}

function allEdges(): GraphEdge[] {
  const result = new Map<string, GraphEdge>();
  for (const topology of ["graph", "tree", "sequence"] satisfies Topology[]) {
    for (const edge of graphEdges(topology))
      if (!result.has(edge.id)) result.set(edge.id, edge);
    for (const edge of knowledgeEdgesFor(topology))
      if (!result.has(edge.id)) result.set(edge.id, edge);
  }
  for (const edge of attachmentEdges()) result.set(edge.id, edge);
  return [...result.values()];
}

function anchorKey(anchor: Anchor): string {
  return anchor.kind === "artifact"
    ? `artifact:${anchor.id}:${anchor.state.strategy}:${anchor.state.invalidAt}`
    : `${anchor.kind}:${anchor.id}`;
}

function anchorLabel(anchor: Anchor, questions: Question[]): string {
  switch (anchor.kind) {
    case "node":
      return getNode(anchor.id).title;
    case "edge": {
      const edge = allEdges().find((candidate) => candidate.id === anchor.id);
      return edge
        ? `${getNode(edge.source).title} · ${getNode(edge.target).title}`
        : "未找到的关系";
    }
    case "question":
      return `回答 · ${questions.find((question) => question.id === anchor.id)?.title || anchor.id}`;
    case "artifact":
      return `事务实验 · ${anchor.state.strategy === "row" ? "逐行提交" : "整批事务"} · ${anchor.state.invalidAt === 0 ? "全部有效" : `第 ${anchor.state.invalidAt} 行无效`}`;
    default: {
      const exhaustive: never = anchor;
      return exhaustive;
    }
  }
}

function branchAncestors(questions: Question[], id: string | null): Question[] {
  const result: Question[] = [];
  const visited = new Set<string>();
  let current = id;
  while (current && !visited.has(current)) {
    visited.add(current);
    const question = questions.find((candidate) => candidate.id === current);
    if (!question) break;
    result.unshift(question);
    current = question.parentId;
  }
  return result;
}

function graphChatGroups({
  questions,
  anchor,
  activeQuestionId,
}: {
  questions: Question[];
  anchor: Anchor;
  activeQuestionId: string | null;
}): GraphChatGroup[] {
  const grouped = new Map<string, Question[]>();
  for (const question of questions) {
    const existing = grouped.get(question.treeId);
    if (existing) existing.push(question);
    else grouped.set(question.treeId, [question]);
  }
  const result: GraphChatGroup[] = [];
  const matches = (question: Question) =>
    question.snapshot.anchors.some(
      (item) => anchorKey(item) === anchorKey(anchor),
    );
  for (const [treeId, members] of grouped) {
    const root = members.find((question) => question.parentId === null);
    const first = members.find(matches);
    if (!root || !first) continue;
    const active = members.find(
      (question) => question.id === activeQuestionId && matches(question),
    );
    result.push({
      treeId,
      root,
      entry: active || first,
      count: members.length,
    });
  }
  return result;
}

function firstQuestionPreview(text: string): string {
  return Array.from(text.replace(/\r\n|\r|\n/g, " "))
    .slice(0, 20)
    .join("");
}

  function buildSnapshot({
  anchors,
  questions,
  parentId,
  topology,
  knowledgeTopology = "graph",
}: {
  anchors: Anchor[];
  questions: Question[];
  parentId: string | null;
  topology: Topology;
  knowledgeTopology?: Topology;
}): ContextSnapshot {
  const nodes = new Set<NodeId>();
  const edges = new Set<string>();
  const evidence = new Set<string>();
  const references = new Set<string>();
  const artifacts = new Map<string, { id: string; state: ExperimentState }>();
  const direct = new Set<NodeId>();
  const currentEdges = [
    ...graphEdges(topology).filter((edge) => edge.kind !== "knowledge"),
    ...knowledgeEdgesFor(knowledgeTopology),
    ...attachmentEdges(),
  ];
  const ancestors = branchAncestors(questions, parentId);
  const includeSnapshot = (snapshot: ContextSnapshot) => {
    snapshot.nodeIds.forEach((id) => nodes.add(id));
    snapshot.edgeIds.forEach((id) => edges.add(id));
    snapshot.evidenceIds.forEach((id) => evidence.add(id));
    snapshot.referenceIds.forEach((id) => references.add(id));
    snapshot.artifactStates.forEach((artifact) =>
      artifacts.set(
        `${artifact.id}:${artifact.state.strategy}:${artifact.state.invalidAt}`,
        { id: artifact.id, state: { ...artifact.state } },
      ),
    );
  };
  ancestors.forEach((question) => includeSnapshot(question.snapshot));
  for (const anchor of anchors) {
    switch (anchor.kind) {
      case "node":
        direct.add(anchor.id);
        break;
      case "edge": {
        const edge =
          currentEdges.find((candidate) => candidate.id === anchor.id) ||
          allEdges().find((candidate) => candidate.id === anchor.id);
        if (edge) {
          edges.add(edge.id);
          direct.add(edge.source);
          direct.add(edge.target);
        }
        break;
      }
      case "question": {
        const question = questions.find(
          (candidate) => candidate.id === anchor.id,
        );
        if (question) {
          references.add(question.id);
          includeSnapshot(question.snapshot);
        }
        break;
      }
      case "artifact":
        artifacts.set(
          `${anchor.id}:${anchor.state.strategy}:${anchor.state.invalidAt}`,
          { id: anchor.id, state: { ...anchor.state } },
        );
        break;
      default: {
        const exhaustive: never = anchor;
        throw new Error(String(exhaustive));
      }
    }
  }
  for (const id of direct) {
    nodes.add(id);
    getNode(id).related.forEach((related) => nodes.add(related));
    for (const edge of currentEdges) {
      if (edge.source === id || edge.target === id) {
        edges.add(edge.id);
        nodes.add(edge.source);
        nodes.add(edge.target);
      }
    }
  }
  nodes.forEach((id) =>
    getNode(id).evidenceIds.forEach((evidenceId) => evidence.add(evidenceId)),
  );
  return {
    anchors: anchors.map((anchor) =>
      anchor.kind === "artifact"
        ? { ...anchor, state: { ...anchor.state } }
        : { ...anchor },
    ),
    nodeIds: [...nodes],
    edgeIds: [...edges],
    evidenceIds: [...evidence],
    ancestorIds: ancestors.map((question) => question.id),
    referenceIds: [...references],
    artifactStates: [...artifacts.values()],
    topology,
    knowledgeTopology,
  };
}

function demoAnswer(title: string, snapshot: ContextSnapshot): string | null {
  const examples = [
    {
      titles: ["为什么非法第二行会留下第一行？", "为什么会留下部分数据？"],
      required: ["E02", "E04", "E06"],
      answer:
        "初版调用 Task.create() 时，每一行都会单独提交。第一行已经生效，第二行校验失败不会撤销第一行。修正先完成整批校验，再在一个事务内写入。输入校验失败时还没有写入；写入途中失败时则由事务一起回滚。",
    },
    {
      titles: ["数据库事务是怎么工作的？", "事务和原子性有什么区别？"],
      required: ["E04", "E06"],
      answer:
        "原子性描述预期行为：整批写入要么全部生效，要么全部不生效。事务是数据库提供的实现机制。本例先校验全部输入，再开启一个事务完成整批写入。示例实验只演示无效行导致部分写入的区别，不模拟数据库隔离级别。",
    },
    {
      titles: ["为什么重复上传会创建重复任务？", "事务能防止重复数据吗？"],
      required: ["E05", "E07"],
      answer:
        "重复创建的直接原因是 external_id 没有唯一约束。事务本身不定义哪个键不能重复。本例增加唯一约束，并在键冲突时选择忽略。两个机制分别处理整批原子性和重复键，不能互相替代。",
    },
    {
      titles: ["幂等性和事务有什么关系？", "为什么事务和唯一约束需要一起用？"],
      required: ["E05", "E06", "E07"],
      answer:
        "事务让一批操作一起提交或回滚。幂等性描述重复请求的效果。此案例使用 external_id 唯一约束与忽略冲突，避免同一键重复创建；再使用事务控制整批写入。",
    },
    {
      titles: ["三个测试通过能证明什么？", "三个测试意味着什么？"],
      required: ["E08", "E09"],
      answer:
        "合成记录支持三个已测试场景：合法 CSV 可以导入、非法第二行不留下任务、重复 external_id 不重复创建。记录尚未验证并发上传、超大文件、空 external_id 和历史迁移冲突。通过测试不能自动扩大为这些范围也已正确。",
    },
    {
      titles: ["幂等性和唯一约束有什么区别？"],
      required: ["E05", "E07"],
      answer:
        "幂等性是对重复操作效果的要求；唯一约束是数据库提供的一项机制。此案例还需要确定 external_id 的范围，以及冲突时忽略、拒绝还是更新。唯一约束与冲突处理共同实现了本例限定的去重行为。",
    },
  ];
  const example = examples.find(
    (candidate) =>
      candidate.titles.includes(title.trim()) &&
      candidate.required.every((id) => snapshot.evidenceIds.includes(id)),
  );
  return example?.answer || null;
}

function makeSeed(): LearningState {
  const questions: Question[] = [];
  const add = (
    id: string,
    treeId: string,
    parentId: string | null,
    title: string,
    anchors: Anchor[],
    artifactIds: string[],
  ) => {
    const snapshot = buildSnapshot({
      anchors,
      questions,
      parentId,
      topology: "graph",
    });
    questions.push({
      id,
      treeId,
      parentId,
      title,
      answer: demoAnswer(title, snapshot),
      snapshot,
      createdAt: "2026-12-04T00:00:00.000Z",
      artifactIds,
    });
  };
  add(
    "q1",
    "t1",
    null,
    "为什么非法第二行会留下第一行？",
    [{ kind: "edge", id: "w4-w5" }],
    ["note"],
  );
  add(
    "q2",
    "t1",
    "q1",
    "数据库事务是怎么工作的？",
    [{ kind: "node", id: "k3" }],
    ["simulator"],
  );
  add(
    "q3",
    "t1",
    "q1",
    "为什么重复上传会创建重复任务？",
    [{ kind: "node", id: "w6" }],
    ["note"],
  );
  add(
    "q4",
    "t1",
    "q2",
    "幂等性和事务有什么关系？",
    [
      { kind: "node", id: "k6" },
      { kind: "question", id: "q3" },
    ],
    ["comparison"],
  );
  add(
    "q5",
    "t2",
    null,
    "三个测试通过能证明什么？",
    [
      { kind: "node", id: "w7" },
      { kind: "node", id: "k9" },
    ],
    ["note"],
  );
  return {
    version: 4,
    questions,
    trees: EXPLORATIONS.map((tree) => ({ ...tree })),
  };
}

function isNodeId(value: unknown): value is NodeId {
  return (
    typeof value === "string" && GRAPH_NODES.some((node) => node.id === value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}
function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function isStringArray(value: unknown): value is string[] {
  return isUnknownArray(value) && value.every(isNonemptyString);
}
function isTopology(value: unknown): value is Topology {
  return value === "sequence" || value === "tree" || value === "graph";
}
function isExperimentState(value: unknown): value is ExperimentState {
  return (
    isRecord(value) &&
    (value.strategy === "row" || value.strategy === "batch") &&
    typeof value.invalidAt === "number" &&
    Number.isInteger(value.invalidAt) &&
    value.invalidAt >= 0 &&
    value.invalidAt <= 3
  );
}
function isAnchor(value: unknown): value is Anchor {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "node":
      return isNodeId(value.id);
    case "edge":
      return (
        isNonemptyString(value.id) &&
        allEdges().some((edge) => edge.id === value.id)
      );
    case "question":
      return isNonemptyString(value.id);
    case "artifact":
      return isNonemptyString(value.id) && isExperimentState(value.state);
    default:
      return false;
  }
}
function isSnapshot(value: unknown): value is ContextSnapshot {
  return (
    isRecord(value) &&
    isUnknownArray(value.anchors) &&
    value.anchors.every(isAnchor) &&
    isUnknownArray(value.nodeIds) &&
    value.nodeIds.every(isNodeId) &&
    isStringArray(value.edgeIds) &&
    value.edgeIds.every((id) => allEdges().some((edge) => edge.id === id)) &&
    isStringArray(value.evidenceIds) &&
    value.evidenceIds.every((id) =>
      EVIDENCE.some((evidence) => evidence.id === id),
    ) &&
    isStringArray(value.ancestorIds) &&
    isStringArray(value.referenceIds) &&
    isUnknownArray(value.artifactStates) &&
    value.artifactStates.every(
      (artifact) =>
        isRecord(artifact) &&
        isNonemptyString(artifact.id) &&
        isExperimentState(artifact.state),
    ) &&
    isTopology(value.topology) &&
    (!("knowledgeTopology" in value) || isTopology(value.knowledgeTopology))
  );
}
function isQuestion(value: unknown): value is Question {
  return (
    isRecord(value) &&
    isNonemptyString(value.id) &&
    isNonemptyString(value.treeId) &&
    (value.parentId === null || isNonemptyString(value.parentId)) &&
    isNonemptyString(value.title) &&
    (value.answer === null || typeof value.answer === "string") &&
    isSnapshot(value.snapshot) &&
    isNonemptyString(value.createdAt) &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    isStringArray(value.artifactIds)
  );
}
function isExploration(value: unknown): value is Exploration {
  return (
    isRecord(value) &&
    isNonemptyString(value.id) &&
    isNonemptyString(value.title)
  );
}

function parseLearningState(value: unknown): LearningState | null {
  if (
    !isRecord(value) ||
    value.version !== 4 ||
    !isUnknownArray(value.questions) ||
    !value.questions.every(isQuestion) ||
    !isUnknownArray(value.trees) ||
    !value.trees.every(isExploration) ||
    !value.trees.length
  )
    return null;
  const questions = value.questions;
  const trees = value.trees;
  const questionIds = new Set(questions.map((question) => question.id));
  const treeIds = new Set(trees.map((tree) => tree.id));
  if (questionIds.size !== questions.length || treeIds.size !== trees.length)
    return null;
  for (const tree of trees) {
    const members = questions.filter((question) => question.treeId === tree.id);
    if (members.filter((question) => question.parentId === null).length !== 1)
      return null;
  }
  for (const question of questions) {
    if (!treeIds.has(question.treeId)) return null;
    if (question.parentId !== null) {
      const parent = questions.find(
        (candidate) => candidate.id === question.parentId,
      );
      if (!parent || parent.treeId !== question.treeId) return null;
    }
    const visited = new Set<string>([question.id]);
    let parentId = question.parentId;
    while (parentId !== null) {
      if (visited.has(parentId)) return null;
      visited.add(parentId);
      const parent = questions.find((candidate) => candidate.id === parentId);
      if (!parent) return null;
      parentId = parent.parentId;
    }
    const ancestorIds = branchAncestors(questions, question.parentId).map(
      (ancestor) => ancestor.id,
    );
    if (
      ancestorIds.length !== question.snapshot.ancestorIds.length ||
      ancestorIds.some(
        (id, index) => question.snapshot.ancestorIds[index] !== id,
      )
    )
      return null;
    if (
      question.snapshot.referenceIds.some(
        (id) => !questionIds.has(id) || id === question.id,
      )
    )
      return null;
    if (
      question.snapshot.anchors.some(
        (anchor) =>
          anchor.kind === "question" &&
          (!questionIds.has(anchor.id) || anchor.id === question.id),
      )
    )
      return null;
  }
  return { version: 4, questions, trees };
}

function parseLearningImport(value: unknown): LearningState | null {
  return parseLearningState(value);
}

const MAX_IMPORTED_DIALOGUE_LENGTH = 12_000;
const DIALOGUE_MESSAGE_FIELDS = ["messages", "conversation", "turns"];
const DIALOGUE_TEXT_FIELDS = ["transcript", "content", "text"];

function dialogueText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function dialogueMessageText(value: unknown): string | undefined {
  const text = dialogueText(value);
  if (text || !isUnknownArray(value) || !value.length) return text;
  const parts = value.map((part) =>
    typeof part === "string" ? part : isRecord(part) ? dialogueText(part.text) : undefined,
  );
  return parts.every((part) => part !== undefined) ? dialogueText(parts.join("\n")) : undefined;
}

function dialogueMessages(value: unknown): string | undefined {
  if (!isUnknownArray(value) || !value.length) return undefined;
  const messages: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return undefined;
    const author = isRecord(entry.author) ? entry.author : undefined;
    const role = dialogueText(entry.role) ?? dialogueText(entry.speaker) ??
      dialogueText(entry.author) ?? dialogueText(author?.role) ?? dialogueText(author?.name);
    const text = dialogueMessageText(entry.content) ?? dialogueMessageText(entry.text);
    if (!role || !text) return undefined;
    messages.push(`${role.trim()}: ${text}`);
  }
  return messages.join("\n\n");
}

function dialogueJsonContent(value: unknown): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (isUnknownArray(value)) {
    return value.length ? dialogueMessages(value) ?? JSON.stringify(value, null, 2) : "";
  }
  if (isRecord(value)) {
    for (const key of DIALOGUE_MESSAGE_FIELDS) {
      const transcript = dialogueMessages(value[key]);
      if (transcript) return transcript;
    }
    for (const key of DIALOGUE_TEXT_FIELDS) {
      const transcript = dialogueText(value[key]);
      if (transcript) return transcript;
    }
    const hasContent = Object.entries(value).some(([key, entry]) => {
      if (key === "title") return false;
      if (!DIALOGUE_MESSAGE_FIELDS.includes(key) && !DIALOGUE_TEXT_FIELDS.includes(key)) return true;
      if (isUnknownArray(entry)) return entry.length > 0;
      if (typeof entry === "string") return Boolean(entry.trim());
      return entry !== null;
    });
    return hasContent ? JSON.stringify(value, null, 2) : "";
  }
  throw new Error("JSON 需要包含对话文字、数组或对象。");
}

function parseImportedDialogue(source: string, filename: string): { title: string; content: string } {
  const extension = /\.(json|txt|md|markdown)$/i.exec(filename)?.[1]?.toLowerCase();
  if (!extension) throw new Error("请选择 JSON、TXT 或 Markdown 对话文件。");
  if (source.includes("\0")) throw new Error("文件含有无效字符，请使用 UTF-8 文本文件。");

  let content = source.replace(/^\uFEFF/, "");
  let title = filename.replace(/\.[^.]+$/, "").trim() || "导入对话";
  if (extension === "json" && content.trim()) {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      throw new Error("JSON 格式无效，请检查文件内容。");
    }
    if (isRecord(value)) title = dialogueText(value.title)?.trim() || title;
    try {
      content = dialogueJsonContent(value);
    } catch (error) {
      if (error instanceof RangeError) throw new Error("JSON 嵌套过深，无法整理为对话文本。");
      throw error;
    }
  }

  if (!content.trim()) throw new Error("文件没有可分析的对话内容。");
  if (/[\u0000\uD800-\uDFFF]/u.test(content)) {
    throw new Error("对话含有无效字符，请检查文本编码。");
  }
  if (Array.from(content).length > MAX_IMPORTED_DIALOGUE_LENGTH) {
    throw new Error(`整理后的对话超过 ${MAX_IMPORTED_DIALOGUE_LENGTH} 字，请缩短后重新导入。`);
  }
  return { title, content };
}

function learningImportRecordKey(value: unknown): string {
  if (isUnknownArray(value))
    return `[${value.map(learningImportRecordKey).join(",")}]`;
  if (isRecord(value))
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${learningImportRecordKey(value[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value) || "null";
}

function learningImportQuestionKey(question: Question): string {
  return learningImportRecordKey({
    ...question,
    snapshot: {
      ...question.snapshot,
      knowledgeTopology: question.snapshot.knowledgeTopology || "graph",
    },
  });
}

function mergeLearningImport(
  current: LearningState,
  incoming: LearningState,
): {
  state: LearningState;
  addedTrees: number;
  addedQuestions: number;
  skippedTrees: number;
} {
  const verifiedCurrent = parseLearningState(current);
  const verifiedIncoming = parseLearningImport(incoming);
  if (!verifiedCurrent || !verifiedIncoming)
    throw new Error(
      "学习记录格式或引用关系无效，本次未导入。只支持本 Demo 导出的学习记录 JSON。",
    );
  const existingTrees = new Map(
    verifiedCurrent.trees.map((tree) => [tree.id, tree]),
  );
  const existingQuestions = new Map(
    verifiedCurrent.questions.map((question) => [question.id, question]),
  );
  for (const tree of verifiedIncoming.trees) {
    const existing = existingTrees.get(tree.id);
    if (
      existing &&
      learningImportRecordKey(existing) !== learningImportRecordKey(tree)
    )
      throw new Error(
        `聊天 ID「${tree.id}」已存在，但内容不同。本次未导入，已有记录未改变。`,
      );
  }
  for (const question of verifiedIncoming.questions) {
    const existing = existingQuestions.get(question.id);
    if (
      existing &&
      learningImportQuestionKey(existing) !==
        learningImportQuestionKey(question)
    )
      throw new Error(
        `问题 ID「${question.id}」已存在，但内容不同。本次未导入，已有记录未改变。`,
      );
  }
  const addedTrees = verifiedIncoming.trees.filter(
    (tree) => !existingTrees.has(tree.id),
  );
  const addedQuestions = verifiedIncoming.questions.filter(
    (question) => !existingQuestions.has(question.id),
  );
  const state = parseLearningState({
    version: 4,
    trees: [...verifiedCurrent.trees, ...addedTrees],
    questions: [...verifiedCurrent.questions, ...addedQuestions],
  });
  if (!state)
    throw new Error(
      "合并后的父子关系或上下文引用无效，本次未导入，已有记录未改变。",
    );
  return {
    state,
    addedTrees: addedTrees.length,
    addedQuestions: addedQuestions.length,
    skippedTrees: verifiedIncoming.trees.length - addedTrees.length,
  };
}

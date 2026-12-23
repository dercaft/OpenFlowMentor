type LearningModuleStatus =
  | "running" | "succeeded" | "failed" | "no_results" | "partial"
  | "awaiting_confirmation" | "dismissed" | "cancelled" | "waiting_input";
type LearningModuleRun = {
  id: string; canvasId: string; module: string; status: LearningModuleStatus;
  input: Record<string, unknown>; output: Record<string, unknown> | null;
  sourceRefs: string[]; error?: string | null; createdAt: string; updatedAt: string;
};
type LearningConcept = {
  id: string; kind: string; label: string; description: string;
  confidenceStatus: string; sourceRefs: string[];
};
type LearningRelation = {
  id: string; sourceId: string; targetId: string; kind: string; label: string;
  confidenceStatus: string; sourceRefs: string[];
};
type WorkflowNode = {
  id: string; title: string; capability: string; dependsOn: string[]; enabled: boolean;
  inputRefs: string[]; input: Record<string, unknown>; status: string;
  output?: unknown; error?: string | null; attempt?: number;
};
type WorkflowGraph = {
  goal: string; version: number; nodes: WorkflowNode[];
  edges: { source: string; target: string }[]; updatedAt?: string;
};
type LearningWorkbenchData = {
  concepts: LearningConcept[]; relations: LearningRelation[]; runs: LearningModuleRun[];
  workflow: WorkflowGraph | null; workflowVersions: { version: number; createdAt: string }[];
  widgetRegistry: Record<string, { label: string; params: string[] }>;
};
type LearningRequest = (path: string, options?: {
  method?: string; body?: object; signal?: AbortSignal;
}) => Promise<Record<string, unknown>>;
type LearningWorkbenchProps = {
  canvas: WorkspaceCanvas; request: LearningRequest; enabled: boolean;
  onOpenSource: (sourceRef: string) => void; onReturnToChat: () => void;
};

const LEARNING_MODULE_TABS = [
  ["concepts", "概念图"], ["context", "上下文"], ["explain", "讲解"],
  ["resources", "资源"], ["widget", "小组件"], ["quiz", "练习"], ["workflow", "工作流"],
] as const;
const WORKFLOW_CAPABILITIES = [
  "context.pack", "concept.extract", "concept.expand", "explain.generate",
  "resource.search", "widget.compose", "quiz.generate", "answer.grade",
];
const WORKFLOW_CAPABILITY_LABELS: Record<string, string> = {
  "context.pack": "整理上下文", "concept.extract": "提取概念", "concept.expand": "扩展概念",
  "explain.generate": "生成讲解", "resource.search": "搜索资源", "widget.compose": "生成小组件",
  "quiz.generate": "生成练习", "answer.grade": "诊断作答", "workflow.compose": "组合工作流",
};
const MODULE_STATUS_LABELS: Record<string, string> = {
  running: "运行中", succeeded: "已完成", failed: "失败", no_results: "无结果",
  partial: "部分完成", awaiting_confirmation: "等待确认", dismissed: "已忽略",
  cancelled: "已取消", waiting_input: "等待输入", idle: "待运行", queued: "排队中",
  disabled: "已禁用", blocked: "等待依赖", needs_verification: "待核实",
};

function moduleStatusLabel(status: string): string {
  return MODULE_STATUS_LABELS[status] ?? status;
}

function ModuleCitations({ refs, onOpenSource }: {
  refs?: string[]; onOpenSource: (sourceRef: string) => void;
}): React.ReactElement | null {
  const unique = [...new Set(refs ?? [])];
  if (!unique.length) return <span className="module-needs-check">暂无可回查的来源</span>;
  return <span className="module-citations" aria-label="来源引用">
    {unique.map((ref) => <button key={ref} type="button" onClick={() => onOpenSource(ref)} title={ref}>
      查看来源 {ref.startsWith("turn_") ? ref.slice(5, 13) : ref.slice(-12)}
    </button>)}
  </span>;
}

function ModuleRunBadge({ run }: { run: LearningModuleRun | null }): React.ReactElement | null {
  if (!run) return null;
  return <p className={`module-run-status is-${run.status}`} role={run.status === "failed" ? "alert" : "status"}>
    {run.module} · {moduleStatusLabel(run.status)}{run.error ? ` · ${run.error}` : ""}
  </p>;
}

function LearningWorkbench({ canvas, request, enabled, onOpenSource, onReturnToChat }: LearningWorkbenchProps): React.ReactElement {
  const [panel, setPanel] = React.useState<(typeof LEARNING_MODULE_TABS)[number][0]>("concepts");
  const [data, setData] = React.useState<LearningWorkbenchData>({
    concepts: [], relations: [], runs: [], workflow: null, workflowVersions: [], widgetRegistry: {},
  });
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [activeRun, setActiveRun] = React.useState<LearningModuleRun | null>(null);
  const [goal, setGoal] = React.useState("掌握当前主题的关键概念");
  const [learnerLevel, setLearnerLevel] = React.useState("初学者");
  const [difficulty, setDifficulty] = React.useState("基础");
  const [conceptText, setConceptText] = React.useState("");
  const [expandQuestion, setExpandQuestion] = React.useState("");
  const [selectedRefs, setSelectedRefs] = React.useState<string[]>([]);
  const [selectedNodes, setSelectedNodes] = React.useState<string[]>([]);
  const [selectedRelations, setSelectedRelations] = React.useState<string[]>([]);
  const [snapshot, setSnapshot] = React.useState<Record<string, unknown> | null>(null);
  const [widget, setWidget] = React.useState<Record<string, unknown> | null>(null);
  const [widgetParametersDraft, setWidgetParametersDraft] = React.useState("");
  const [widgetNotice, setWidgetNotice] = React.useState("");
  const [quizRun, setQuizRun] = React.useState<LearningModuleRun | null>(null);
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [grades, setGrades] = React.useState<Record<string, LearningModuleRun>>({});
  const [workflow, setWorkflow] = React.useState<WorkflowGraph | null>(null);
  const [workflowVersions, setWorkflowVersions] = React.useState<LearningWorkbenchData["workflowVersions"]>([]);
  const [workflowGoal, setWorkflowGoal] = React.useState("根据导入会话整理学习路径");
  const [workflowChange, setWorkflowChange] = React.useState("");
  const [workflowRunId, setWorkflowRunId] = React.useState("");
  const [restoreVersion, setRestoreVersion] = React.useState("");
  const [newCapability, setNewCapability] = React.useState("explain.generate");
  const dragNode = React.useRef<string | null>(null);

  const sourceChoices = React.useMemo(() => [
    ...(canvas.sourceSegments ?? []).map((segment) => ({
      id: segment.segmentId,
      title: [segment.speaker, segment.timestamp].filter(Boolean).join(" · ") || "会话片段",
      text: segment.text,
    })),
    ...(canvas.turns ?? []).map((turn) => ({
      id: `turn_${turn.id}`, title: `问答 ${turn.id.slice(0, 8)}`,
      text: `问题：${turn.question}\n回答：${turn.answer}`,
    })),
  ], [canvas.sourceSegments, canvas.turns]);

  async function refreshData() {
    try {
      const response = await request(`/canvases/${encodeURIComponent(canvas.id)}/learning-data`);
      const next = response as unknown as LearningWorkbenchData;
      setData(next);
      setWorkflow(next.workflow ?? null);
      setWorkflowVersions(next.workflowVersions ?? []);
      setSelectedNodes((current) => current.filter((id) => next.concepts.some((item) => item.id === id)));
      setSelectedRelations((current) => current.filter((id) => next.relations.some((item) => item.id === id)));
      setSelectedRefs((current) => current.length ? current.filter((id) => sourceChoices.some((item) => item.id === id))
        : sourceChoices.slice(0, 12).map((item) => item.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "学习数据读取失败。");
    }
  }

  React.useEffect(() => {
    let active = true;
    async function load() {
      try {
        const response = await request(`/canvases/${encodeURIComponent(canvas.id)}/learning-data`);
        if (!active) return;
        const next = response as unknown as LearningWorkbenchData;
        setData(next);
        setWorkflow(next.workflow ?? null);
        setWorkflowVersions(next.workflowVersions ?? []);
        setSelectedRefs((current) => current.length ? current : sourceChoices.slice(0, 12).map((item) => item.id));
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "学习数据读取失败。");
      }
    }
    void load();
    return () => { active = false; };
  }, [canvas.id, request, sourceChoices]);

  async function runModule(module: string, input: Record<string, unknown>): Promise<LearningModuleRun | null> {
    if (!enabled || busy) return null;
    setBusy(true);
    setError("");
    setActiveRun(null);
    try {
      const response = await request(`/modules/${module}`, {
        method: "POST", body: { canvasId: canvas.id, ...input },
      });
      const run = response.run as LearningModuleRun;
      setActiveRun(run);
      if (run.status === "failed") setError(run.error || "模块运行失败，可重试。");
      if (run.status === "succeeded" || run.status === "awaiting_confirmation" || run.status === "no_results" || run.status === "partial") {
        await refreshData();
      }
      return run;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "请求服务失败，请重试。");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function confirmRun(run: LearningModuleRun, confirmed: boolean) {
    try {
      const result = await request(`/modules/runs/${encodeURIComponent(run.id)}/confirm`, {
        method: "POST", body: { confirmed },
      });
      setActiveRun(result.run as LearningModuleRun);
      await refreshData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存建议失败。");
    }
  }

  async function packSelectedContext() {
    const run = await runModule("context.pack", {
      selectedNodeIds: selectedNodes, selectedRelationIds: selectedRelations,
      sourceRefs: selectedRefs,
    });
    if (run?.output?.snapshot && typeof run.output.snapshot === "object") {
      setSnapshot(run.output.snapshot as Record<string, unknown>);
    }
  }

  function toggle(list: string[], value: string, setList: (next: string[]) => void) {
    setList(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  }

  async function saveWorkflow(next: WorkflowGraph) {
    if (!workflow || workflowRunId) return;
    setError("");
    try {
      const response = await request(`/canvases/${encodeURIComponent(canvas.id)}/workflow`, {
        method: "PATCH", body: { version: workflow.version, workflow: next },
      });
      setWorkflow(response.workflow as WorkflowGraph);
      await refreshData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "工作流保存失败，请重新载入。");
    }
  }

  async function composeWorkflow(changeRequest?: string) {
    const run = await runModule("workflow.compose", {
      goal: workflowGoal, capabilities: WORKFLOW_CAPABILITIES, sourceRefs: selectedRefs,
      ...(workflow && changeRequest ? { currentGraph: workflow, changeRequest } : {}),
    });
    const next = run?.output?.workflow as WorkflowGraph | undefined;
    if (next) {
      setWorkflow(next);
      setWorkflowVersions((current) => [{ version: next.version, createdAt: new Date().toISOString() }, ...current]);
      setWorkflowChange("");
    }
  }

  async function startWorkflow(startNodeId?: string) {
    if (!workflow) return;
    setError("");
    try {
      const result = await request(`/canvases/${encodeURIComponent(canvas.id)}/workflow/run`, {
        method: "POST", body: startNodeId ? { startNodeId } : {},
      });
      setWorkflowRunId(String(result.runId));
      setWorkflow(result.workflow as WorkflowGraph);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法启动工作流。");
    }
  }

  React.useEffect(() => {
    if (!workflowRunId) return;
    let active = true;
    let timer = 0;
    async function poll() {
      try {
        const result = await request(`/modules/runs/${encodeURIComponent(workflowRunId)}`);
        const run = result.run as LearningModuleRun;
        if (!active) return;
        if (run.output && Array.isArray((run.output as unknown as WorkflowGraph).nodes)) {
          setWorkflow(run.output as unknown as WorkflowGraph);
        }
        if (run.status === "running") timer = window.setTimeout(() => void poll(), 1200);
        else {
          setWorkflowRunId("");
          setActiveRun(run);
          await refreshData();
        }
      } catch (reason) {
        if (active) {
          setError(reason instanceof Error ? reason.message : "读取工作流状态失败。");
          setWorkflowRunId("");
        }
      }
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [workflowRunId, request]);

  async function cancelWorkflow() {
    if (!workflowRunId) return;
    try {
      const response = await request(`/canvases/${encodeURIComponent(canvas.id)}/workflow/cancel`, {
        method: "POST", body: { runId: workflowRunId },
      });
      if (response.workflow) setWorkflow(response.workflow as WorkflowGraph);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "取消工作流失败。");
    }
  }

  async function confirmWorkflowNode(nodeId: string, confirmed: boolean) {
    if (!activeRun || activeRun.module !== "workflow.run") return;
    setError("");
    try {
      const result = await request(`/modules/runs/${encodeURIComponent(activeRun.id)}/confirm`, {
        method: "POST", body: { nodeId, confirmed },
      });
      const run = result.run as LearningModuleRun;
      setActiveRun(run);
      const graph = await request(`/canvases/${encodeURIComponent(canvas.id)}/workflow`);
      setWorkflow(graph.workflow as WorkflowGraph);
      setWorkflowVersions((graph.versions as LearningWorkbenchData["workflowVersions"]) ?? []);
      if (run.status === "running") setWorkflowRunId(run.id);
      await refreshData();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "处理工作流建议失败。请重试。 ");
    }
  }

  async function restoreWorkflow() {
    const version = Number(restoreVersion);
    if (!Number.isInteger(version) || version < 1) return;
    try {
      const response = await request(`/canvases/${encodeURIComponent(canvas.id)}/workflow/restore`, {
        method: "POST", body: { version },
      });
      setWorkflow(response.workflow as WorkflowGraph);
      setWorkflowVersions((response.versions as LearningWorkbenchData["workflowVersions"]) ?? []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复工作流版本失败。");
    }
  }

  const output = activeRun?.output ?? null;
  const pendingGraphProposal = activeRun?.status === "awaiting_confirmation"
    ? (activeRun.module === "answer.grade" ? output?.graphUpdateSuggestions : output) as Record<string, unknown> | undefined
    : undefined;

  return <section className="learning-workbench" aria-label="自建画布学习能力">
    <header className="learning-workbench-heading">
      <div><strong>学习能力</strong><span>服务端 DeepSeek · 来源可回查</span></div>
      <button type="button" className="quiet-button" onClick={onReturnToChat}>返回聊天</button>
    </header>
    <nav className="learning-module-tabs" aria-label="学习模块">
      {LEARNING_MODULE_TABS.map(([id, label]) => <button key={id} type="button"
        className={panel === id ? "is-active" : ""} aria-pressed={panel === id} onClick={() => setPanel(id)}>{label}</button>)}
    </nav>
    {!enabled && <p className="module-empty" role="status">登录并连接已配置 DeepSeek 的服务后，可运行学习模块。</p>}
    {error && <p className="module-error" role="alert">{error}</p>}
    {busy && <p className="module-progress" role="status">正在运行模块，完成后会显示状态和结果…</p>}
    <ModuleRunBadge run={activeRun} />
    <div className="learning-workbench-content">
      {panel === "concepts" && <section className="learning-module-card" aria-label="概念提取">
        <h3>概念与关系</h3>
        <label className="module-field">学习目标<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} /></label>
        <div className="module-button-row">
          <button type="button" className="canvas-primary" disabled={!enabled || busy || !selectedRefs.length}
            onClick={() => void runModule("concept.extract", { goal, sourceRefs: selectedRefs })}>提取概念</button>
          <button type="button" className="canvas-action" disabled={!enabled || busy || !selectedRefs.length}
            onClick={() => void runModule("concept.expand", { goal, question: expandQuestion, sourceRefs: selectedRefs })}>只扩展新增内容</button>
        </div>
        <label className="module-field">扩展问题<input value={expandQuestion} onChange={(event) => setExpandQuestion(event.target.value)} placeholder="例如：这个概念与上一项有什么关系？" maxLength={4000} /></label>
        {activeRun?.module?.startsWith("concept.") && output && <ConceptProposal run={activeRun} output={output}
          onConfirm={(confirmed) => void confirmRun(activeRun, confirmed)} onOpenSource={onOpenSource} />}
        <div className="module-existing-graph">
          <h4>已保存概念 {data.concepts.length} · 关系 {data.relations.length}</h4>
          {!data.concepts.length && <p>提取的内容会先显示为建议，确认后保存到此画布。</p>}
          {data.concepts.map((concept) => <label className="module-select-row" key={concept.id}>
            <input type="checkbox" checked={selectedNodes.includes(concept.id)} onChange={() => toggle(selectedNodes, concept.id, setSelectedNodes)} />
            <span><strong>{concept.label}</strong><small>{concept.kind} · {moduleStatusLabel(concept.confidenceStatus)}</small>
              <ModuleCitations refs={concept.sourceRefs} onOpenSource={onOpenSource} /></span>
          </label>)}
          {data.relations.map((relation) => <label className="module-select-row" key={relation.id}>
            <input type="checkbox" checked={selectedRelations.includes(relation.id)} onChange={() => toggle(selectedRelations, relation.id, setSelectedRelations)} />
            <span><strong>{data.concepts.find((item) => item.id === relation.sourceId)?.label ?? "概念"} → {data.concepts.find((item) => item.id === relation.targetId)?.label ?? "概念"}</strong>
              <small>{relation.label} · {moduleStatusLabel(relation.confidenceStatus)}</small>
              <ModuleCitations refs={relation.sourceRefs} onOpenSource={onOpenSource} /></span>
          </label>)}
        </div>
      </section>}

      {panel === "context" && <section className="learning-module-card" aria-label="上下文快照">
        <h3>上下文快照</h3>
        <p>勾选概念、关系和原文证据，生成提交时的固定快照。快照记录父回答，可回看本轮用了哪些材料。</p>
        <div className="module-source-picks">
          <h4>来源证据</h4>
          {sourceChoices.length ? sourceChoices.map((source) => <label className="module-select-row" key={source.id}>
            <input type="checkbox" checked={selectedRefs.includes(source.id)} onChange={() => toggle(selectedRefs, source.id, setSelectedRefs)} />
            <span><strong>{source.title}</strong><small>{source.text.replace(/\s+/g, " ").slice(0, 120)}</small></span>
          </label>) : <p>此画布还没有导入会话或聊天记录。</p>}
        </div>
        <button type="button" className="canvas-primary" disabled={!enabled || busy}
          onClick={() => void packSelectedContext()}>创建可检查快照</button>
        {snapshot && <details className="module-snapshot" open>
          <summary>快照内容 · {Array.isArray(snapshot.sourceRefs) ? snapshot.sourceRefs.length : 0} 条引用</summary>
          <pre>{JSON.stringify(snapshot, null, 2)}</pre>
          {Array.isArray(snapshot.sources) && <div>{(snapshot.sources as Array<{sourceRef:string}>).map((source) =>
            <button type="button" key={source.sourceRef} onClick={() => onOpenSource(source.sourceRef)}>查看 {source.sourceRef}</button>)}</div>}
        </details>}
      </section>}

      {panel === "explain" && <section className="learning-module-card" aria-label="分步讲解">
        <h3>分步讲解</h3>
        <label className="module-field">目标概念<select value={conceptText} onChange={(event) => setConceptText(event.target.value)}>
          <option value="">手动输入概念</option>{data.concepts.map((concept) => <option key={concept.id} value={concept.id}>{concept.label}</option>)}</select></label>
        {!conceptText || !data.concepts.some((concept) => concept.id === conceptText) ? <label className="module-field">概念名称<input value={conceptText} onChange={(event) => setConceptText(event.target.value)} maxLength={160} /></label> : null}
        <label className="module-field">学习者水平<input value={learnerLevel} onChange={(event) => setLearnerLevel(event.target.value)} maxLength={120} /></label>
        <label className="module-field">学习目标<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} /></label>
        <button type="button" className="canvas-primary" disabled={!enabled || busy || !selectedRefs.length}
          onClick={() => {
            const selected = data.concepts.find((item) => item.id === conceptText);
            void runModule("explain.generate", selected
              ? { conceptId: selected.id, learningGoal: goal, learnerLevel, sourceRefs: selectedRefs }
              : { concept: conceptText, learningGoal: goal, learnerLevel, sourceRefs: selectedRefs });
          }}>生成讲解</button>
        {activeRun?.module === "explain.generate" && output && <ExplanationResult output={output} onOpenSource={onOpenSource} />}
      </section>}

      {panel === "resources" && <section className="learning-module-card" aria-label="学习资源搜索">
        <h3>视频资源</h3><p>同时检索 Bilibili 和 YouTube，结果会保留原页面链接与检索时间。</p>
        <label className="module-field">概念或主题<input value={conceptText} onChange={(event) => setConceptText(event.target.value)} maxLength={160} placeholder="输入要学习的概念" /></label>
        <label className="module-field">学习目标<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} /></label>
        <button type="button" className="canvas-primary" disabled={!enabled || busy || !conceptText.trim()}
          onClick={() => {
            const concept = data.concepts.find((item) => item.id === conceptText);
            void runModule("resource.search", concept
              ? { conceptId: concept.id, learningGoal: goal, sourceRefs: selectedRefs }
              : { concept: conceptText, learningGoal: goal, sourceRefs: selectedRefs });
          }}>搜索视频资源</button>
        {activeRun?.module === "resource.search" && output && <ResourceResults output={output} status={activeRun.status} />}
      </section>}

      {panel === "widget" && <section className="learning-module-card" aria-label="交互小组件">
        <h3>交互小组件</h3><p>只渲染登记过的组件类型，组件参数可以调整并即时查看效果。</p>
        <label className="module-field">目标概念<input value={conceptText} onChange={(event) => setConceptText(event.target.value)} maxLength={160} /></label>
        <label className="module-field">学习目标<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} /></label>
        <button type="button" className="canvas-primary" disabled={!enabled || busy || !conceptText.trim()}
          onClick={() => {
            const concept = data.concepts.find((item) => item.id === conceptText);
            void runModule("widget.compose", concept
              ? { conceptId: concept.id, learningGoal: goal, sourceRefs: selectedRefs }
              : { concept: conceptText, learningGoal: goal, sourceRefs: selectedRefs }).then((run) => {
                const spec = run?.output?.widget;
                if (spec && typeof spec === "object") {
                  setWidget(spec as Record<string, unknown>);
                  setWidgetParametersDraft(JSON.stringify((spec as Record<string, unknown>).parameters, null, 2));
                  setWidgetNotice("");
                }
              });
          }}>生成白名单组件</button>
        {widget && <div className="module-widget-editor">
          <WidgetRuntime spec={widget} onOpenSource={onOpenSource} />
          <label className="module-field">组件参数（JSON）<textarea value={widgetParametersDraft} rows={7}
            onChange={(event) => setWidgetParametersDraft(event.target.value)} /></label>
          <button type="button" className="canvas-action" onClick={() => {
            try {
              const parameters = JSON.parse(widgetParametersDraft) as unknown;
              if (!validateWidgetParameters(String(widget.type), parameters)) throw new Error("参数不符合该组件的白名单结构。");
              setWidget({ ...widget, parameters }); setWidgetNotice("参数已应用，组件运行结果已刷新。");
            } catch (reason) { setWidgetNotice(reason instanceof Error ? reason.message : "组件参数无效。"); }
          }}>应用参数</button>
          {widgetNotice && <p role="status">{widgetNotice}</p>}
        </div>}
      </section>}

      {panel === "quiz" && <section className="learning-module-card" aria-label="练习与诊断">
        <h3>练习与诊断</h3>
        <label className="module-field">目标概念<select value={conceptText} onChange={(event) => setConceptText(event.target.value)}>
          <option value="">从已保存概念中选择</option>{data.concepts.map((concept) => <option key={concept.id} value={concept.id}>{concept.label}</option>)}</select></label>
        {!conceptText && <p>先提取并确认一个概念，再生成带来源的练习。</p>}
        <label className="module-field">学习目标<input value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={500} /></label>
        <label className="module-field">难度<select value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
          <option>基础</option><option>进阶</option><option>挑战</option></select></label>
        <button type="button" className="canvas-primary" disabled={!enabled || busy || !conceptText}
          onClick={() => {
            const concept = data.concepts.find((item) => item.id === conceptText);
            if (concept) void runModule("quiz.generate", { conceptIds: [concept.id], learningGoal: goal, difficulty, count: 3, sourceRefs: selectedRefs })
              .then((run) => { if (run) { setQuizRun(run); setGrades({}); setAnswers({}); } });
          }}>生成练习</button>
        {(quizRun?.output?.questions as Array<Record<string, unknown>> | undefined)?.map((question) => {
          const grade = grades[String(question.id)];
          const result = grade?.output;
          const needsConfirmation = grade?.status === "awaiting_confirmation";
          return <article className="module-quiz-question" key={String(question.id)}>
            <h4>{String(question.prompt)}</h4>
            {Array.isArray(question.choices) && (question.choices as string[]).map((choice) => <p key={choice}>• {choice}</p>)}
            <label className="module-field">你的答案<textarea value={answers[String(question.id)] ?? ""} rows={3}
              onChange={(event) => setAnswers((current) => ({ ...current, [String(question.id)]: event.target.value }))} /></label>
            <button type="button" className="canvas-action" disabled={!enabled || busy || !answers[String(question.id)]?.trim()}
              onClick={() => void runModule("answer.grade", { quizRunId: quizRun?.id ?? "", questionId: question.id, answer: answers[String(question.id)] })
                .then((run) => { if (run) setGrades((current) => ({ ...current, [String(question.id)]: run })); })}>提交并判分</button>
            <details><summary>参考答案、解析和评分规则</summary><p>{String(question.correctAnswer)}</p><p>{String(question.explanation)}</p><pre>{JSON.stringify(question.rubric, null, 2)}</pre></details>
            {result && <GradeResult output={result} onOpenSource={onOpenSource} />}
            {needsConfirmation && grade && <ConfirmationControls run={grade} onConfirm={(value) => {
              void confirmRun(grade, value).then(() => setGrades((current) => ({ ...current, [String(question.id)]: {
                ...grade, status: value ? "succeeded" : "dismissed",
              } })));
            }} />}
          </article>;
        })}
        {pendingGraphProposal && activeRun?.module === "answer.grade" && <ConfirmationControls run={activeRun}
          onConfirm={(value) => void confirmRun(activeRun, value)} />}
      </section>}

      {panel === "workflow" && <section className="learning-module-card" aria-label="工作流编排">
        <h3>学习工作流</h3>
        <label className="module-field">用户目标<input value={workflowGoal} onChange={(event) => setWorkflowGoal(event.target.value)} maxLength={600} /></label>
        {!workflow && <button type="button" className="canvas-primary" disabled={!enabled || busy}
          onClick={() => void composeWorkflow()}>根据目标组合工作流</button>}
        {workflow && <>
          <label className="module-field">通过聊天调整<textarea value={workflowChange} onChange={(event) => setWorkflowChange(event.target.value)} rows={2}
            placeholder="例如：先查资料，再生成讲解；移除练习步骤。" /></label>
          <button type="button" className="canvas-action" disabled={!enabled || busy || !!workflowRunId || !workflowChange.trim()}
            onClick={() => void composeWorkflow(workflowChange)}>按指令调整并保存新版本</button>
          <div className="module-button-row">
            <button type="button" className="canvas-primary" disabled={!enabled || !!workflowRunId}
              onClick={() => void startWorkflow()}>{workflowRunId ? "工作流运行中" : "运行工作流"}</button>
            {workflowRunId && <button type="button" className="canvas-action" onClick={() => void cancelWorkflow()}>取消运行</button>}
          </div>
          <div className="module-workflow-tools">
            <select aria-label="新增工作流能力" value={newCapability} onChange={(event) => setNewCapability(event.target.value)}>
              {WORKFLOW_CAPABILITIES.map((item) => <option key={item} value={item}>{WORKFLOW_CAPABILITY_LABELS[item]}</option>)}
            </select>
            <button type="button" className="canvas-action" disabled={!!workflowRunId} onClick={() => void saveWorkflow({ ...workflow, nodes: [...workflow.nodes, {
              id: `step_${crypto.randomUUID().replace(/-/g, "")}`, title: WORKFLOW_CAPABILITY_LABELS[newCapability] ?? newCapability,
              capability: newCapability, dependsOn: [], enabled: true, inputRefs: selectedRefs, input: {}, status: "idle",
            }] })}>添加步骤</button>
            {workflowVersions.length > 0 && <>
              <select aria-label="选择工作流版本" value={restoreVersion} disabled={!!workflowRunId} onChange={(event) => setRestoreVersion(event.target.value)}>
                <option value="">版本 {workflow.version}</option>{workflowVersions.map((item) => <option key={item.version} value={item.version}>版本 {item.version}</option>)}
              </select>
              <button type="button" className="canvas-action" disabled={!!workflowRunId || !restoreVersion} onClick={() => void restoreWorkflow()}>恢复版本</button>
            </>}
          </div>
          <ol className="module-workflow-list" aria-label="工作流步骤">
            {workflow.nodes.map((node, index) => <li key={node.id} draggable={!workflowRunId} onDragStart={() => { dragNode.current = node.id; }}
              onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
                event.preventDefault(); const dragged = dragNode.current; dragNode.current = null;
                if (workflowRunId) return;
                if (!dragged || dragged === node.id) return;
                const next = [...workflow.nodes]; const from = next.findIndex((item) => item.id === dragged);
                const to = next.findIndex((item) => item.id === node.id); const [moved] = next.splice(from, 1); if (!moved) return; next.splice(to, 0, moved);
                void saveWorkflow({ ...workflow, nodes: next });
              }}>
              <div className="module-workflow-node-head">
                <span className="module-workflow-grip" aria-label="拖动以重新排序">⠿ {index + 1}</span>
                <input aria-label="工作流步骤名称" value={node.title} maxLength={120} disabled={!!workflowRunId}
                  onChange={(event) => setWorkflow({ ...workflow, nodes: workflow.nodes.map((item) => item.id === node.id ? { ...item, title: event.target.value } : item) })}
                  onBlur={() => void saveWorkflow(workflow)} />
                <span className={`module-workflow-status is-${node.status}`}>{moduleStatusLabel(node.status)}</span>
              </div>
              <small>{WORKFLOW_CAPABILITY_LABELS[node.capability] ?? node.capability} · 前置步骤：{node.dependsOn.length
                ? node.dependsOn.map((id) => workflow.nodes.find((item) => item.id === id)?.title ?? id).join("、") : "无"}</small>
              <ModuleCitations refs={node.inputRefs} onOpenSource={onOpenSource} />
              <label className="module-workflow-toggle"><input type="checkbox" checked={node.enabled} disabled={!!workflowRunId}
                onChange={(event) => void saveWorkflow({ ...workflow, nodes: workflow.nodes.map((item) => item.id === node.id ? { ...item, enabled: event.target.checked } : item) })} />启用</label>
              <details><summary>输入、输出和错误</summary>
                <label className="module-field">步骤输入（JSON）<textarea key={`${node.id}-${workflow.version}`} defaultValue={JSON.stringify(node.input ?? {}, null, 2)} rows={4} disabled={!!workflowRunId}
                  onBlur={(event) => {
                    try { const input = JSON.parse(event.target.value) as Record<string, unknown>;
                      void saveWorkflow({ ...workflow, nodes: workflow.nodes.map((item) => item.id === node.id ? { ...item, input } : item) });
                    } catch { setError("步骤输入必须是有效 JSON。"); }
                  }} /></label>
                {node.output !== undefined && <pre>{JSON.stringify(node.output, null, 2)}</pre>}
                {node.output !== undefined && node.output !== null && typeof node.output === "object" && Array.isArray((node.output as Record<string, unknown>).sourceRefs)
                  && <ModuleCitations refs={(node.output as Record<string, unknown>).sourceRefs as string[]} onOpenSource={onOpenSource} />}
                {node.error && <p className="module-error">{node.error}</p>}
                {node.status === "awaiting_confirmation" && <div className="module-confirmation" role="group"
                  aria-label={`确认工作流步骤 ${node.title} 的图谱建议`}>
                  <p>这一步提出了图谱更新建议。查看结果和来源后再决定是否保存。</p>
                  <button type="button" className="canvas-primary" disabled={!activeRun || activeRun.module !== "workflow.run"}
                    onClick={() => void confirmWorkflowNode(node.id, true)}>确认保存建议</button>
                  <button type="button" className="canvas-action" disabled={!activeRun || activeRun.module !== "workflow.run"}
                    onClick={() => void confirmWorkflowNode(node.id, false)}>忽略建议</button>
                </div>}
              </details>
              <div className="module-button-row">
                <button type="button" className="canvas-action" disabled={!enabled || !!workflowRunId || node.status === "running"}
                  onClick={() => void startWorkflow(node.id)}>重跑这一步</button>
                <button type="button" className="quiet-button" disabled={!!workflowRunId}
                  onClick={() => void saveWorkflow({ ...workflow, nodes: workflow.nodes.filter((item) => item.id !== node.id)
                    .map((item) => ({ ...item, dependsOn: item.dependsOn.filter((id) => id !== node.id) })) })}>删除</button>
              </div>
            </li>)}
          </ol>
        </>}
      </section>}
    </div>
    {activeRun && <details className="module-run-history"><summary>最近运行记录（{data.runs.length}）</summary>
      {data.runs.slice(0, 8).map((item) => <button type="button" key={item.id} onClick={() => setActiveRun(item)}>
        {item.module} · {moduleStatusLabel(item.status)} · {new Date(item.createdAt).toLocaleString()}
      </button>)}
    </details>}
  </section>;
}

function ConceptProposal({ run, output, onConfirm, onOpenSource }: {
  run: LearningModuleRun; output: Record<string, unknown>;
  onConfirm: (confirmed: boolean) => void; onOpenSource: (sourceRef: string) => void;
}): React.ReactElement {
  const nodes = Array.isArray(output.nodes) ? output.nodes as Array<Record<string, unknown>> : [];
  const relations = Array.isArray(output.relations) ? output.relations as Array<Record<string, unknown>> : [];
  const rejected = Array.isArray(output.rejected) ? output.rejected as Array<Record<string, unknown>> : [];
  return <div className="module-proposal">
    <h4>{run.module === "concept.expand" ? "新增内容建议" : "概念提取建议"}</h4>
    {Boolean(output.incremental) && <p>只包含增量。与已有节点重复的内容已标出。</p>}
    {nodes.map((node) => <article key={String(node.id)}>
      <strong>{String(node.label)}</strong>{Boolean(node.duplicate) && <small>已存在，将补充来源</small>}
      <p>{String(node.description)}</p><small>{String(node.kind)} · {moduleStatusLabel(String(node.confidenceStatus))}</small>
      <ModuleCitations refs={node.sourceRefs as string[]} onOpenSource={onOpenSource} />
    </article>)}
    {relations.map((relation) => <article key={String(relation.id)}>
      <strong>{String(relation.label)}</strong><small>{String(relation.kind)}</small>
      <ModuleCitations refs={relation.sourceRefs as string[]} onOpenSource={onOpenSource} />
    </article>)}
    {!!rejected.length && <p>有 {rejected.length} 项缺少有效来源或结构，已排除。</p>}
    {!nodes.length && !relations.length && <p>没有找到可保存的有来源增量。</p>}
    {run.status === "awaiting_confirmation" && <div className="module-button-row">
      <button type="button" className="canvas-primary" disabled={!nodes.length && !relations.length} onClick={() => onConfirm(true)}>确认并保存到概念图</button>
      <button type="button" className="canvas-action" onClick={() => onConfirm(false)}>忽略建议</button>
    </div>}
  </div>;
}

function ConfirmationControls({ run, onConfirm }: { run: LearningModuleRun; onConfirm: (confirmed: boolean) => void }): React.ReactElement {
  return <div className="module-confirmation" role="group" aria-label="确认图谱更新建议">
    <p>判分产生了图谱更新建议。检查来源后再决定是否保存。</p>
    <button type="button" className="canvas-primary" onClick={() => onConfirm(true)}>确认保存建议</button>
    <button type="button" className="canvas-action" onClick={() => onConfirm(false)}>忽略建议</button>
  </div>;
}

function ExplanationResult({ output, onOpenSource }: {
  output: Record<string, unknown>; onOpenSource: (sourceRef: string) => void;
}): React.ReactElement {
  const steps = Array.isArray(output.steps) ? output.steps as Array<Record<string, unknown>> : [];
  const examples = Array.isArray(output.examples) ? output.examples as Array<Record<string, unknown>> : [];
  const conclusions = Array.isArray(output.conclusions) ? output.conclusions as Array<Record<string, unknown>> : [];
  const sourceRefs = Array.isArray(output.sources)
    ? (output.sources as Array<Record<string, unknown>>)
      .map((item) => typeof item.sourceRef === "string" ? item.sourceRef : "").filter(Boolean)
    : [];
  return <div className="module-explanation-result">
    <h4>{String(output.concept ?? "分步讲解")}</h4>
    {!!sourceRefs.length && <details className="module-explanation-sources">
      <summary>查看本轮输入原文（{sourceRefs.length} 段，可用于核对待核实内容）</summary>
      <ModuleCitations refs={sourceRefs} onOpenSource={onOpenSource} />
    </details>}
    {steps.map((step, index) => <article key={`step-${index}`}>
      <h5>{index + 1}. {String(step.title)}</h5><p>{String(step.explanation)}</p>
      {step.confidenceStatus === "needs_verification" && <small className="module-needs-check">待核实</small>}
      <ModuleCitations refs={step.sourceRefs as string[]} onOpenSource={onOpenSource} />
    </article>)}
    {!!examples.length && <div><h4>例子</h4>{examples.map((item, index) => <article key={`example-${index}`}>
      <strong>{String(item.title)}</strong><p>{String(item.content)}</p>
      {item.confidenceStatus === "needs_verification" && <small className="module-needs-check">待核实</small>}
      <ModuleCitations refs={item.sourceRefs as string[]} onOpenSource={onOpenSource} />
    </article>)}</div>}
    {!!conclusions.length && <div><h4>关键结论</h4>{conclusions.map((item, index) => <article key={`conclusion-${index}`}>
      <p>{String(item.text)}</p>{item.confidenceStatus === "needs_verification" && <small className="module-needs-check">待核实</small>}
      <ModuleCitations refs={item.sourceRefs as string[]} onOpenSource={onOpenSource} />
    </article>)}</div>}
  </div>;
}

function ResourceResults({ output, status }: { output: Record<string, unknown>; status?: string }): React.ReactElement {
  const providers = output.providers as Record<string, string> | undefined;
  const items = Array.isArray(output.items) ? output.items as Array<Record<string, unknown>> : [];
  return <div className="module-resource-results">
    <p>检索时间：{String(output.retrievedAt ?? "未知")} · Bilibili：{moduleStatusLabel(providers?.bilibili ?? "failed")} · YouTube：{moduleStatusLabel(providers?.youtube ?? "failed")}</p>
    {!items.length && <p role="status">{status === "no_results" ? "没有找到匹配资源。可调整概念或学习目标后重试。"
      : status === "failed" ? "平台暂时不可用，稍后可重试。" : "两个平台暂时都没有返回可核对结果。"}</p>}
    {items.map((item) => <article key={String(item.id)}>
      <a href={String(item.url)} target="_blank" rel="noopener noreferrer">{String(item.title)}</a>
      <small>{String(item.platform)} · {String(item.duration ?? "时长未提供")}{item.relatedTimepoint ? ` · 从 ${item.relatedTimepoint} 秒开始` : ""}</small>
      <p>{String(item.recommendationReason)}</p>
      <small>来源链接：{String(item.url)}</small>
    </article>)}
  </div>;
}

function GradeResult({ output, onOpenSource }: {
  output: Record<string, unknown>; onOpenSource: (sourceRef: string) => void;
}): React.ReactElement {
  const feedback = Array.isArray(output.stepFeedback) ? output.stepFeedback as Array<Record<string, unknown>> : [];
  const misconceptions = Array.isArray(output.misconceptions) ? output.misconceptions as string[] : [];
  const practice = Array.isArray(output.practiceRecommendations) ? output.practiceRecommendations as string[] : [];
  return <div className="module-grade-result">
    <strong>得分 {String(output.score)} / 100</strong>
    {feedback.map((item, index) => <p key={index}><b>{String(item.step)}</b> · {String(item.feedback)}</p>)}
    {!!misconceptions.length && <p>可能误区：{misconceptions.join("；")}</p>}
    {!!practice.length && <p>建议练习：{practice.join("；")}</p>}
    <ModuleCitations refs={output.sources && Array.isArray(output.sources)
      ? (output.sources as Array<{sourceRef:string}>).map((item) => item.sourceRef) : []} onOpenSource={onOpenSource} />
  </div>;
}

function validateWidgetParameters(type: string, value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const params = value as Record<string, unknown>;
  if (type === "term_cards") return Array.isArray(params.cards) && params.cards.length > 0 && params.cards.length <= 24
    && params.cards.every((item) => item && typeof item.term === "string" && typeof item.definition === "string");
  if (type === "compare_table") return Array.isArray(params.columns) && params.columns.length >= 2 && params.columns.length <= 6
    && Array.isArray(params.rows) && params.rows.length > 0 && params.rows.length <= 16
    && params.rows.every((row) => Array.isArray(row) && row.length === (params.columns as unknown[]).length && row.every((cell) => typeof cell === "string"));
  if (type === "step_sequence") return Array.isArray(params.steps) && params.steps.length >= 2 && params.steps.length <= 16
    && params.steps.every((item) => typeof item === "string");
  if (type === "self_check") return typeof params.prompt === "string" && typeof params.answer === "string";
  return false;
}

function WidgetRuntime({ spec, onOpenSource }: {
  spec: Record<string, unknown>; onOpenSource: (sourceRef: string) => void;
}): React.ReactElement {
  const type = String(spec.type);
  const params = (spec.parameters ?? {}) as Record<string, unknown>;
  const [revealed, setRevealed] = React.useState<Record<number, boolean>>({});
  const [checked, setChecked] = React.useState(false);
  const [result, setResult] = React.useState("");
  return <article className="module-widget-runtime" data-widget-type={type}>
    <h4>{String(spec.title)}</h4><p>{String(spec.instructions)}</p>
    {type === "term_cards" && <div className="module-term-cards">
      {(params.cards as Array<{term:string;definition:string}>).map((card, index) => <button type="button" key={`${card.term}-${index}`}
        aria-expanded={!!revealed[index]} onClick={() => setRevealed((current) => ({ ...current, [index]: !current[index] }))}>
        <strong>{card.term}</strong><span>{revealed[index] ? card.definition : "点击查看解释"}</span>
      </button>)}
    </div>}
    {type === "compare_table" && <div className="module-table-scroll"><table><thead><tr>{(params.columns as string[]).map((column) => <th key={column}>{column}</th>)}</tr></thead>
      <tbody>{(params.rows as string[][]).map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody></table></div>}
    {type === "step_sequence" && <div className="module-step-sequence">
      {(params.steps as string[]).map((step, index) => <label key={`${step}-${index}`}><input type="checkbox" checked={!!revealed[index]}
        onChange={() => setRevealed((current) => ({ ...current, [index]: !current[index] }))} /><span>{index + 1}. {step}</span></label>)}
      <button type="button" className="canvas-action" onClick={() => setResult(Object.values(revealed).filter(Boolean).length === (params.steps as string[]).length
        ? "你已检查全部步骤。" : "还有未检查的步骤，逐项完成后再自测。")}>查看完成状态</button>{result && <output>{result}</output>}
    </div>}
    {type === "self_check" && <div className="module-self-check"><strong>{String(params.prompt)}</strong>
      <button type="button" className="canvas-action" onClick={() => setChecked((value) => !value)}>{checked ? "收起答案" : "查看答案"}</button>
      {checked && <p>{String(params.answer)}</p>}
    </div>}
    <ModuleCitations refs={spec.sourceRefs as string[]} onOpenSource={onOpenSource} />
  </article>;
}

function ContextSnapshotDialog({ snapshotId, request, onClose, onOpenSource }: {
  snapshotId: string; request: LearningRequest; onClose: () => void;
  onOpenSource: (sourceRef: string) => void;
}): React.ReactElement {
  const [snapshot, setSnapshot] = React.useState<Record<string, unknown> | null>(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let active = true;
    void request(`/context-snapshots/${encodeURIComponent(snapshotId)}`).then((result) => {
      if (active) setSnapshot(result.snapshot as Record<string, unknown>);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "上下文快照读取失败。");
    });
    return () => { active = false; };
  }, [snapshotId, request]);
  return <div className="module-dialog-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}><section className="module-dialog" role="dialog" aria-modal="true" aria-label="提交时上下文快照">
    <header><h3>提交时上下文</h3><button type="button" className="quiet-button" onClick={onClose}>关闭</button></header>
    {error && <p role="alert">{error}</p>}
    {!snapshot && !error && <p role="status">正在读取快照…</p>}
    {snapshot && <><p>时间：{String(snapshot.submittedAt)} · 父问题：{String(snapshot.parentTurnId ?? "无")}</p>
      <pre>{JSON.stringify(snapshot, null, 2)}</pre>
      {Array.isArray(snapshot.sourceRefs) && <div>{(snapshot.sourceRefs as string[]).map((ref) =>
        <button key={ref} type="button" onClick={() => onOpenSource(ref)}>查看 {ref}</button>)}</div>}
    </>}
  </section></div>;
}

type WorkspaceCanvas = {
  id: string;
  isDemo?: boolean;
  title: string;
  mindMap: MindMapNode | null;
  workflow?: MindMapNode | null;
  knowledgeMap?: MindMapNode | null;
  source?: string | null;
  sourceId?: string | null;
  sourceFormat?: SessionFormat | null;
  sourceSegments?: SessionSegment[] | null;
  analysis: string;
  turns?: CanvasTurn[];
  createdAt: string;
  updatedAt: string;
};
type CanvasUpdate = Partial<Pick<WorkspaceCanvas, "title" | "mindMap" | "workflow" | "knowledgeMap">>;
type CanvasSaveStatus = { saving: true } | { saving: false; error: string };
type CanvasTurn = {
  id: string; question: string; answer: string; parentId?: string | null;
  contextSnapshotId?: string | null; sourceRefs?: string[]; anchorRefs?: string[];
  status?: "pending" | "succeeded" | "failed"; error?: string | null;
};
type CanvasChatState = {
  status: "pending" | "failed"; id: string; question: string; error?: string;
  parentId?: string | null; sourceRefs?: string[]; anchorRefs?: string[];
};
type CanvasRegeneration = { pending: true } | { pending: false; error: string };
type CanvasSnapshot = Omit<WorkspaceCanvas, "id" | "createdAt" | "updatedAt" | "isDemo">;

function canvasViewsMatch(canvas: WorkspaceCanvas): boolean {
  if (!canvas.workflow || !canvas.knowledgeMap) return false;
  function normalizedLabel(node: MindMapNode): string {
    return node.label.normalize("NFKC").toLowerCase()
      .replace(/^(?:第\s*|\()?\d+\s*(?:步\s*[:.、)]*|[:.、)])\s*/, "")
      .replace(/[^\p{L}\p{N}]/gu, "");
  }
  if (!canvas.workflow.children.length && !canvas.knowledgeMap.children.length) {
    return normalizedLabel(canvas.workflow) === normalizedLabel(canvas.knowledgeMap);
  }
  const steps = new Set(canvas.workflow.children.map(normalizedLabel));
  const concepts = new Set(canvas.knowledgeMap.children.map(normalizedLabel));
  return steps.size === concepts.size && [...steps].every((step) => concepts.has(step));
}

function hasCanvasViewMaterial(canvas: WorkspaceCanvas): boolean {
  return !!(canvas.source?.trim() || canvas.analysis.trim() || canvas.mindMap || canvas.turns?.length);
}

const DEMO_CANVAS_TITLE = "Demo 示意思维导图";
const GUEST_CANVAS_KEY = "teachme-v4-guest-canvases-v1";
const CANVAS_TITLE_LIMIT = 120;
const DEMO_REGENERATED_KEY = "teachme-v4-demo-regenerated-";
const regeneratedDemos = new Set<string>();

function demoCanvasGraphs() {
  const edges = knowledgeEdgesFor("tree");
  const knowledgePaths = new Map<NodeId, number[]>();
  function branch(id: NodeId, path: number[]): MindMapNode {
    knowledgePaths.set(id, path);
    return {
      label: getNode(id).title,
      children: edges.filter((edge) => edge.source === id)
        .map((edge, index) => branch(edge.target, [...path, index])),
    };
  }
  const workPaths = new Map<NodeId, number[]>();
  const steps = GRAPH_NODES.filter((node) => node.kind === "work").map((node, index) => {
    workPaths.set(node.id, [index]);
    return { label: node.title, children: [{ label: node.subtitle, children: [] }] };
  });
  return {
    workflow: { map: { label: "CSV 批量导入", children: steps }, paths: workPaths },
    knowledge: { map: branch("k1", []), paths: knowledgePaths },
  };
}

function demoTemplatePaths(canvas: WorkspaceCanvas, mode: ViewMode): ReadonlyMap<NodeId, number[]> | undefined {
  if (!canvas.isDemo || regeneratedDemos.has(canvas.id)) return;
  try {
    if (localStorage.getItem(DEMO_REGENERATED_KEY + canvas.id)) return;
  } catch {}

  const actual = mode === "workflow" ? canvas.workflow : canvas.knowledgeMap;
  const template = demoCanvasGraphs()[mode];
  function sameStructure(expected: MindMapNode, received: MindMapNode): boolean {
    return expected.children.length === received.children.length && expected.children.every((child, index) => {
      const counterpart = received.children[index];
      return !!counterpart && sameStructure(child, counterpart);
    });
  }
  if (actual && sameStructure(template.map, actual)) return template.paths;
}

function demoCanvasSeed(): CanvasSnapshot {
  const { workflow, knowledge } = demoCanvasGraphs();
  const source = EVIDENCE.map((item) => [
    item.title,
    item.raw,
    ...(item.files.length ? [item.files.join("、")] : []),
  ].join("\n")).join("\n\n");
  const turns = makeSeed().questions.flatMap(({ id, title, answer }) =>
    answer ? [{ id, question: title, answer }] : [],
  );
  return {
    title: DEMO_CANVAS_TITLE,
    mindMap: { label: workflow.map.label, children: [knowledge.map] },
    workflow: workflow.map,
    knowledgeMap: knowledge.map,
    source,
    analysis: "CSV 批量导入先校验整批数据，再用事务控制整批写入，并通过 external_id 唯一约束处理重复上传。",
    turns,
  };
}

function newCanvasId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function localCanvas(snapshot: CanvasSnapshot): WorkspaceCanvas {
  const time = new Date().toISOString();
  return {
    ...snapshot,
    id: newCanvasId(),
    turns: snapshot.turns?.map((turn) => ({ ...turn, id: newCanvasId() })) ?? [],
    createdAt: time,
    updatedAt: time,
  };
}

function readCanvasBackup(data: Record<string, unknown>): CanvasSnapshot {
  const invalid = () => new Error("画布备份文件格式无效或超出画布大小限制。");
  function readText(value: unknown, limit: number, required = false, strip = false): string {
    if (typeof value !== "string" || /[\u0000\uD800-\uDFFF]/u.test(value)) throw invalid();
    const result = strip ? value.trim() : value;
    if ([...result].length > limit || (required && !result.trim())) throw invalid();
    return result;
  }
  const source = data.source === null || data.source === undefined ? null : readText(data.source, 384_000);
  let sourceId: string | null = null;
  let sourceFormat: SessionFormat | null = null;
  let sourceSegments: SessionSegment[] | null = null;
  if (data.sourceId !== undefined || data.sourceFormat !== undefined || data.sourceSegments !== undefined) {
    if (typeof data.sourceId !== "string" || !/^src_[0-9a-f]{64}$/.test(data.sourceId)
        || !["json", "markdown", "text"].includes(String(data.sourceFormat))
        || !isUnknownArray(data.sourceSegments) || data.sourceSegments.length > 256 || !source) throw invalid();
    sourceId = data.sourceId;
    sourceFormat = data.sourceFormat as SessionFormat;
    const validatedSourceId = sourceId;
    const validatedSourceFormat = sourceFormat;
    sourceSegments = data.sourceSegments.map((value): SessionSegment => {
      if (!isRecord(value) || value.sourceId !== validatedSourceId || typeof value.segmentId !== "string"
          || !new RegExp(`^seg_${validatedSourceId.slice(4, 28)}_\\d+_\\d+$`).test(value.segmentId)
          || typeof value.text !== "string"
          || (value.speaker !== null && typeof value.speaker !== "string")
          || (value.timestamp !== null && typeof value.timestamp !== "string")
          || !isRecord(value.position) || value.position.unit !== "utf16"
          || !Number.isInteger(value.position.start) || !Number.isInteger(value.position.end)
          || (value.position.start as number) < 0 || (value.position.end as number) <= (value.position.start as number)
          || (value.position.end as number) > source.length
          || (value.position.path !== undefined && typeof value.position.path !== "string")) throw invalid();
      return {
        sourceId: validatedSourceId, segmentId: value.segmentId, text: readText(value.text, 12_000, true),
        speaker: value.speaker as string | null, timestamp: value.timestamp as string | null,
        position: {
          start: value.position.start as number, end: value.position.end as number, unit: "utf16",
          ...(typeof value.position.path === "string" ? { path: value.position.path } : {}),
        },
      };
    });
    if (new Set(sourceSegments.map((segment) => segment.segmentId)).size !== sourceSegments.length) throw invalid();
    sourceId = validatedSourceId;
    sourceFormat = validatedSourceFormat;
  }
  const allowedSourceRefs = new Set(sourceSegments?.map((segment) => segment.segmentId) ?? []);
  function readMap(value: unknown): MindMapNode | null {
    if (value === null || value === undefined) return null;
    let count = 0;
    function readBranch(node: unknown, depth: number): MindMapNode {
      if (!isRecord(node) || Object.keys(node).some((key) => !["label", "children", "sourceRefs"].includes(key))
          || !("label" in node) || !isUnknownArray(node.children) || depth > MIND_MAP_DEPTH_LIMIT
          || ++count > MIND_MAP_NODE_LIMIT) throw invalid();
      const label = readText(node.label, MIND_MAP_LABEL_LIMIT, true, true);
      const result: MindMapNode = { label, children: node.children.map((child) => readBranch(child, depth + 1)) };
      if (node.sourceRefs !== undefined) {
        if (!isUnknownArray(node.sourceRefs) || node.sourceRefs.length > 256
            || node.sourceRefs.some((reference) => typeof reference !== "string" || !allowedSourceRefs.has(reference))) throw invalid();
        result.sourceRefs = [...new Set(node.sourceRefs as string[])];
      }
      return result;
    }
    return readBranch(value, 1);
  }
  const turns = data.turns === undefined ? [] : data.turns;
  if (!isUnknownArray(turns) || turns.length > 100) throw invalid();
  return {
    title: readText(data.title, CANVAS_TITLE_LIMIT, true, true),
    source,
    sourceId,
    sourceFormat,
    sourceSegments,
    analysis: readText(data.analysis === undefined ? "" : data.analysis, 2_500),
    mindMap: readMap(data.mindMap),
    workflow: readMap(data.workflow),
    knowledgeMap: readMap(data.knowledgeMap),
    turns: turns.map((turn) => {
      if (!isRecord(turn)) throw invalid();
      if (turn.anchorRefs !== undefined && (!isUnknownArray(turn.anchorRefs) || turn.anchorRefs.length > 100
          || turn.anchorRefs.some((reference) => typeof reference !== "string" || reference.length > CANVAS_ANCHOR_REF_LIMIT))) throw invalid();
      return {
        id: typeof turn.id === "string" ? turn.id : "",
        question: readText(turn.question, MAX_ONLINE_QUESTION_LENGTH, true),
        answer: readText(turn.answer, 2_500, true),
        ...(isUnknownArray(turn.anchorRefs) ? { anchorRefs: [...new Set(turn.anchorRefs as string[])] } : {}),
      };
    }),
  };
}

function useCanvasLibrary(account: Account | null, sessionExpired: (account: Account) => void, deepSeekReady: boolean) {
  const [canvases, setCanvases] = React.useState<WorkspaceCanvas[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [listError, setListError] = React.useState("");
  const [demoDeleted, setDemoDeleted] = React.useState(false);
  const [storageAvailable, setStorageAvailable] = React.useState(true);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState("");
  const [saveStatuses, setSaveStatuses] = React.useState<Record<string, CanvasSaveStatus | undefined>>({});
  const [chatStatuses, setChatStatuses] = React.useState<Record<string, CanvasChatState | undefined>>({});
  const [regenerationStatuses, setRegenerationStatuses] = React.useState<Record<string, CanvasRegeneration | undefined>>({});
  const [operation, setOperation] = React.useState<{ id: string; kind: "copy" | "delete" } | null>(null);
  const [operationError, setOperationError] = React.useState("");
  const currentId = React.useRef<string | null>(null);
  const selectionVersion = React.useRef(0);
  const deletedDemo = React.useRef(false);
  const byId = React.useRef(new Map<string, WorkspaceCanvas>());
  const removed = React.useRef(new Set<string>());
  const pending = React.useRef(new Map<string, CanvasUpdate>());
  const writing = React.useRef(new Set<string>());
  const chatting = React.useRef(new Set<string>());
  const regenerating = React.useRef(new Set<string>());
  const mutation = React.useRef<typeof operation>(null);
  const creation = React.useRef(false);
  const openingDemo = React.useRef<AbortSignal | null>(null);
  const lifetime = React.useRef<AbortController | null>(null);
  const activeKey = `teachme-v4-active-canvas-${account?.id ?? "guest"}`;

  function sortedCanvases() {
    return Array.from(byId.current.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function persistGuestCanvases() {
    if (account) return;
    try {
      localStorage.setItem(GUEST_CANVAS_KEY, JSON.stringify({
        canvases: Array.from(byId.current.values()), demoDeleted: deletedDemo.current,
      }));
      setStorageAvailable(true);
    } catch {
      setStorageAvailable(false);
    }
  }

  function setDemoDeletion(deleted: boolean) {
    deletedDemo.current = deleted;
    setDemoDeleted(deleted);
  }

  function remember(canvas: WorkspaceCanvas) {
    byId.current.set(canvas.id, canvas);
    setCanvases(sortedCanvases());
    persistGuestCanvases();
  }

  function select(id: string | null) {
    selectionVersion.current++;
    currentId.current = id;
    setActiveId(id);
    try {
      if (id) sessionStorage.setItem(activeKey, id);
      else sessionStorage.removeItem(activeKey);
    } catch {}
  }

  function show(canvas: WorkspaceCanvas) {
    remember(canvas);
    select(canvas.id);
    setSidebarOpen(true);
  }

  async function ensureDemo(recreate: boolean, signal: AbortSignal): Promise<WorkspaceCanvas | undefined> {
    const existing = Array.from(byId.current.values()).find((canvas) => canvas.isDemo);
    if (existing) return existing;
    if ((deletedDemo.current && !recreate) || (openingDemo.current && !openingDemo.current.aborted)) return;
    openingDemo.current = signal;
    try {
      let canvas: WorkspaceCanvas;
      if (account) {
        ({ canvas } = await apiRequest<{ canvas: WorkspaceCanvas }>("/canvases/demo/open", {
          method: "POST", body: { ...demoCanvasSeed(), recreate }, account, signal,
        }));
      } else {
        canvas = { ...localCanvas(demoCanvasSeed()), isDemo: true };
      }
      if (signal.aborted || removed.current.has(canvas.id)) return;
      setDemoDeletion(false);
      const current = byId.current.get(canvas.id);
      if (current) return current;
      remember(canvas);
      return canvas;
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof RequestError && error.status === 410) {
        setDemoDeletion(true);
        return;
      }
      throw error;
    } finally {
      if (openingDemo.current === signal) openingDemo.current = null;
    }
  }

  async function openDemo(recreate = false): Promise<WorkspaceCanvas | undefined> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setListError("");
    const version = selectionVersion.current;
    try {
      const canvas = await ensureDemo(recreate, signal);
      if (canvas && !signal.aborted && selectionVersion.current === version && byId.current.has(canvas.id)) {
        select(canvas.id);
        setSidebarOpen(true);
        return canvas;
      }
    } catch (error) {
      if (signal.aborted) return;
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setListError(requestMessage(error));
    }
  }

  function loadGuestCanvases() {
    let stored: unknown;
    try {
      const raw = localStorage.getItem(GUEST_CANVAS_KEY);
      if (raw) stored = JSON.parse(raw);
    } catch {
      setStorageAvailable(false);
    }
    if (!isRecord(stored) || !isUnknownArray(stored.canvases)) return;
    setDemoDeletion(stored.demoDeleted === true);
    for (const saved of stored.canvases) {
      if (!isRecord(saved) || typeof saved.id !== "string" || typeof saved.createdAt !== "string"
          || typeof saved.updatedAt !== "string" || (deletedDemo.current && saved.isDemo === true)) continue;
      if (removed.current.has(saved.id) || byId.current.has(saved.id)) continue;
      try {
        const snapshot = readCanvasBackup(saved);
        byId.current.set(saved.id, {
          ...snapshot, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt,
          ...(saved.isDemo === true ? { isDemo: true } : {}),
        });
      } catch {}
    }
  }

  async function loadCanvases(signal = lifetime.current?.signal) {
    if (!signal || signal.aborted) return;
    const version = selectionVersion.current;
    setLoading(true);
    setListError("");
    try {
      if (account) {
        const result = await apiRequest<{ canvases: WorkspaceCanvas[]; demoDeleted?: boolean }>(
          "/canvases", { account, signal },
        );
        if (signal.aborted) return;
        if (result.demoDeleted && !Array.from(byId.current.values()).some((canvas) => canvas.isDemo)) {
          setDemoDeletion(true);
        }
        for (const canvas of result.canvases) {
          if (!removed.current.has(canvas.id) && !byId.current.has(canvas.id)) byId.current.set(canvas.id, canvas);
        }
      } else {
        loadGuestCanvases();
      }
      setCanvases(sortedCanvases());
      if (!currentId.current && selectionVersion.current === version) {
        let preferredId: string | null = null;
        try {
          preferredId = sessionStorage.getItem(activeKey);
        } catch {}
        if (preferredId && byId.current.has(preferredId)) {
          select(preferredId);
          setSidebarOpen(true);
        }
      }
      const demo = await ensureDemo(false, signal);
      if (signal.aborted || currentId.current || selectionVersion.current !== version) return;
      const initial = demo && byId.current.has(demo.id) ? demo : sortedCanvases()[0];
      if (initial) select(initial.id);
    } catch (error) {
      if (signal.aborted) return;
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setListError(requestMessage(error));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  function canStartOperation(id: string) {
    return !mutation.current && !writing.current.has(id) && !chatting.current.has(id) && !regenerating.current.has(id);
  }

  async function copy(id: string): Promise<WorkspaceCanvas | undefined> {
    const signal = lifetime.current?.signal;
    const canvas = byId.current.get(id);
    if (!signal || signal.aborted || !canvas || !canStartOperation(id)) return;
    if (pending.current.has(id)) {
      setOperationError("请先保存画布修改，再创建副本。");
      return;
    }
    mutation.current = { id, kind: "copy" };
    setOperation(mutation.current);
    setOperationError("");
    try {
      if (!account) {
        const { title, mindMap, workflow, knowledgeMap, source, sourceId, sourceFormat, sourceSegments, analysis, turns } = canvas;
        const suffix = "（副本）";
        const copiedTitle = [...title].slice(0, CANVAS_TITLE_LIMIT - suffix.length).join("").trimEnd() + suffix;
        return localCanvas({ title: copiedTitle, mindMap, workflow, knowledgeMap, source, sourceId, sourceFormat, sourceSegments, analysis, turns });
      }
      const result = await apiRequest<{ canvas: WorkspaceCanvas }>(`/canvases/${encodeURIComponent(id)}/copy`, {
        method: "POST", body: {}, account, signal,
      });
      if (!signal.aborted) return result.canvas;
    } catch (error) {
      if (signal.aborted) return;
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setOperationError(requestMessage(error));
    } finally {
      mutation.current = null;
      if (!signal.aborted) setOperation(null);
    }
  }

  async function remove(id: string): Promise<boolean> {
    const signal = lifetime.current?.signal;
    const canvas = byId.current.get(id);
    if (!signal || signal.aborted || !canvas || !canStartOperation(id)) return false;
    mutation.current = { id, kind: "delete" };
    setOperation(mutation.current);
    setOperationError("");
    try {
      if (account) await apiRequest(`/canvases/${encodeURIComponent(id)}`, { method: "DELETE", account, signal });
      if (signal.aborted) return false;
      removed.current.add(id);
      byId.current.delete(id);
      if (canvas.isDemo) {
        setDemoDeletion(true);
        regeneratedDemos.delete(id);
        try {
          localStorage.removeItem(DEMO_REGENERATED_KEY + id);
        } catch {}
      }
      pending.current.delete(id);
      setChatStatuses((previous) => ({ ...previous, [id]: undefined }));
      setRegenerationStatuses((previous) => ({ ...previous, [id]: undefined }));
      setSaveStatuses((previous) => ({ ...previous, [id]: undefined }));
      const remaining = sortedCanvases();
      if (currentId.current === id) select(remaining[0]?.id ?? null);
      setCanvases(remaining);
      persistGuestCanvases();
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setOperationError(requestMessage(error));
      return false;
    } finally {
      mutation.current = null;
      if (!signal.aborted) setOperation(null);
    }
  }

  React.useEffect(() => {
    const request = new AbortController();
    lifetime.current = request;
    void loadCanvases(request.signal);
    return () => request.abort();
  }, [activeKey]);

  async function create(): Promise<WorkspaceCanvas | undefined> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || creation.current) return;
    creation.current = true;
    setCreating(true);
    setCreateError("");
    try {
      if (!account) return localCanvas({ title: "未命名画布", mindMap: null, analysis: "" });
      const { canvas } = await apiRequest<{ canvas: WorkspaceCanvas }>("/canvases", {
        method: "POST", body: { title: "未命名画布" }, account, signal,
      });
      if (!signal.aborted) return canvas;
    } catch (error) {
      if (signal.aborted) return;
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setCreateError(requestMessage(error));
    } finally {
      creation.current = false;
      if (!signal.aborted) setCreating(false);
    }
  }

  async function restore(exportedCanvas: Record<string, unknown>): Promise<WorkspaceCanvas | undefined> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    if (!account) return localCanvas(readCanvasBackup(exportedCanvas));
    const { canvas } = await apiRequest<{ canvas: WorkspaceCanvas }>("/canvases/restore", {
      method: "POST", body: exportedCanvas, account, signal,
    });
    if (!signal.aborted) return canvas;
  }

  async function save(id: string) {
    const signal = lifetime.current?.signal;
    if (!account || !signal || signal.aborted || writing.current.has(id) || !pending.current.has(id)
        || regenerating.current.has(id) || mutation.current?.id === id) return;
    writing.current.add(id);
    setSaveStatuses((previous) => ({ ...previous, [id]: { saving: true } }));
    try {
      while (!signal.aborted) {
        const update = pending.current.get(id);
        if (!update) break;
        pending.current.delete(id);
        try {
          const { canvas } = await apiRequest<{ canvas: WorkspaceCanvas }>(`/canvases/${encodeURIComponent(id)}`, {
            method: "PATCH", body: update, account, signal,
          });
          if (!signal.aborted) remember({ ...canvas, ...pending.current.get(id) });
        } catch (error) {
          pending.current.set(id, { ...update, ...pending.current.get(id) });
          throw error;
        }
      }
      if (!signal.aborted) setSaveStatuses((previous) => ({ ...previous, [id]: undefined }));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setSaveStatuses((previous) => ({ ...previous, [id]: { saving: false, error: requestMessage(error) } }));
    } finally {
      writing.current.delete(id);
    }
  }

  function update(id: string, changes: CanvasUpdate) {
    const current = byId.current.get(id);
    if (!current || chatting.current.has(id) || regenerating.current.has(id) || mutation.current?.id === id) return;
    if (!account) {
      remember({ ...current, ...changes, updatedAt: new Date().toISOString() });
      return;
    }
    pending.current.set(id, { ...pending.current.get(id), ...changes });
    remember({ ...current, ...changes });
    void save(id);
  }

  async function sendQuestion(id: string, value: string, retryId?: string, parentTurnId?: string | null,
    sourceRefs: string[] = [], anchorRefs: string[] = []) {
    const signal = lifetime.current?.signal;
    const question = value.trim();
    if (!account || !signal || signal.aborted || !question || chatting.current.has(id)
        || writing.current.has(id) || pending.current.has(id)
        || regenerating.current.has(id) || mutation.current?.id === id) return;
    const turnId = retryId ?? newCanvasId();
    chatting.current.add(id);
    setChatStatuses((previous) => ({ ...previous, [id]: {
      status: "pending", id: turnId, question, parentId: parentTurnId, sourceRefs, anchorRefs,
    } }));
    try {
      const { canvas } = await apiRequest<{ canvas: WorkspaceCanvas }>(`/canvases/${encodeURIComponent(id)}/chat`, {
        method: "POST", body: { question, turnId, parentTurnId, sourceRefs, anchorRefs }, account, signal,
      });
      if (signal.aborted) return;
      remember(canvas);
      setChatStatuses((previous) => ({ ...previous, [id]: undefined }));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setChatStatuses((previous) => ({ ...previous, [id]: {
        status: "failed", id: turnId, question, parentId: parentTurnId, sourceRefs, anchorRefs,
        error: requestMessage(error),
      } }));
    } finally {
      chatting.current.delete(id);
    }
  }

  async function regenerateViews(id: string) {
    const signal = lifetime.current?.signal;
    const canvas = byId.current.get(id);
    if (!account || !deepSeekReady || !signal || signal.aborted || !canvas || !hasCanvasViewMaterial(canvas)
        || !canStartOperation(id) || pending.current.has(id)) return;
    regenerating.current.add(id);
    setRegenerationStatuses((previous) => ({ ...previous, [id]: { pending: true } }));
    try {
      const { canvas: updated } = await apiRequest<{ canvas: WorkspaceCanvas }>(
        `/canvases/${encodeURIComponent(id)}/regenerate-views`,
        { method: "POST", body: {}, account, signal },
      );
      if (signal.aborted) return;
      if (updated.isDemo) {
        regeneratedDemos.add(id);
        try {
          localStorage.setItem(DEMO_REGENERATED_KEY + id, "true");
        } catch {}
      }
      remember(updated);
      setRegenerationStatuses((previous) => ({ ...previous, [id]: undefined }));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setRegenerationStatuses((previous) => ({ ...previous, [id]: { pending: false, error: requestMessage(error) } }));
    } finally {
      regenerating.current.delete(id);
    }
  }

  return {
    canvases, activeId, activeCanvas: canvases.find((canvas) => canvas.id === activeId),
    sidebarOpen, setSidebarOpen, select, show, create, creating, createError, setCreateError, loadCanvases, loading, listError,
    openDemo, demoDeleted, restore, storageAvailable,
    update, save, saveStatus: activeId ? saveStatuses[activeId] : undefined,
    sendQuestion, chatStatus: activeId ? chatStatuses[activeId] : undefined,
    regenerateViews, regeneration: activeId ? regenerationStatuses[activeId] : undefined,
    copy, remove, operation, operationError, setOperationError,
    blockedIds: new Set<string>([
      ...writing.current, ...chatting.current, ...regenerating.current,
      ...(operation ? Array.from(byId.current.keys()) : []),
    ]),
  };
}

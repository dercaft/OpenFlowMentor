type CanvasCamera = CanvasPoint & { scale: number };
const CANVAS_COLUMN_STEP = 294;
const CANVAS_ROW_STEP = 120;
const CANVAS_MIN_ZOOM = 0.16;
const CANVAS_MAX_ZOOM = 2.75;
const CANVAS_BRANCH_COLORS = ["#b9a4f8", "#7bd3bc", "#efba73", "#88b5ec", "#f197aa", "#a8c484"];
const CANVAS_QUESTION_LIMIT = 4000;

type CanvasChatControls = {
  state?: CanvasChatState;
  revealTurn?: { id: string };
  selectedAnchorRefs: string[];
  focusRequest?: number;
  sourceSegments: SessionSegment[];
  onSend: (question: string, parentTurnId: string | null, sourceRefs: string[], anchorRefs: string[]) => void;
  onClearAnchors: () => void;
  onRetry: () => void;
  onRetryTurn?: (turn: CanvasTurn) => void;
  onLogin?: () => void;
  onViewContext?: (snapshotId: string) => void;
  allowBranching?: boolean;
  enabled: boolean;
  locked: boolean;
};

function CanvasCreationOptions({ onBlank, onImport, creating, importing, error }: {
  onBlank: () => void;
  onImport: () => void;
  creating: boolean;
  importing: boolean;
  error?: string;
}): React.ReactElement {
  const busy = creating || importing;
  return (
    <div className="canvas-creation-options" aria-busy={busy}>
      <button type="button" className="canvas-creation-option" disabled={busy} onClick={onBlank}
        aria-label="新建空白画布" aria-describedby="canvas-create-blank-description">
        <span className="canvas-creation-icon"><Glyph name="plus" size={19} /></span>
        <span>
          <strong>{creating ? "正在新建…" : "新建空白画布"}</strong>
          <span id="canvas-create-blank-description">边聊边画。每轮 DeepSeek 回复完成后，导图会自动更新。</span>
        </span>
        <Glyph name="chevron" size={16} />
      </button>
      <button type="button" className="canvas-creation-option" disabled={busy} onClick={onImport}
        aria-label="导入 Markdown 会话" aria-describedby="canvas-create-import-description">
        <span className="canvas-creation-icon"><Glyph name="upload" size={19} /></span>
        <span>
          <strong>{importing ? "正在读取…" : "导入 Markdown 会话"}</strong>
          <span id="canvas-create-import-description">选择导出的 .md 或 .markdown 文件，内容会发送给 DeepSeek 生成导图。</span>
        </span>
        <Glyph name="chevron" size={16} />
      </button>
      {error && <p className="canvas-chat-error" role="alert">{error}</p>}
    </div>
  );
}

function CanvasShortcut({ id, title, icon, active, open, blocked, onSelect, onToggle, onDismiss, onCopy, onDelete }: {
  id: string;
  title: string;
  icon: string;
  active: boolean;
  open: boolean;
  blocked: boolean;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onDismiss: () => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
}): React.ReactElement {
  const row = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const actions = React.useRef<HTMLDivElement>(null);
  const actionsId = React.useId();

  React.useLayoutEffect(() => {
    const anchor = trigger.current;
    const popup = actions.current;
    if (!open || !anchor || !popup) return;
    const menuBounds = () => {
      const anchorBounds = anchor.getBoundingClientRect();
      const listBounds = row.current?.closest(".canvas-sidebar-items")?.getBoundingClientRect();
      if (listBounds && (anchorBounds.bottom < listBounds.top || anchorBounds.top >= listBounds.bottom)) {
        onDismiss();
        return;
      }
      popup.style.left = `${Math.max(5, Math.min(anchorBounds.right + 5, window.innerWidth - popup.offsetWidth - 5))}px`;
      popup.style.top = `${Math.max(5, Math.min(anchorBounds.top, window.innerHeight - popup.offsetHeight - 5))}px`;
    };
    menuBounds();
    popup.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    window.addEventListener("resize", menuBounds);
    document.addEventListener("scroll", menuBounds, true);
    return () => {
      window.removeEventListener("resize", menuBounds);
      document.removeEventListener("scroll", menuBounds, true);
    };
  }, [open, onDismiss]);

  React.useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !row.current?.contains(event.target)) onDismiss();
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open, onDismiss]);

  function choose(action: () => void) {
    trigger.current?.focus();
    onDismiss();
    action();
  }

  return (
    <div className="canvas-sidebar-row" ref={row}
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget)) onDismiss();
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        trigger.current?.focus();
        onDismiss();
      }}>
      <div className="canvas-shortcut-line">
        <button type="button" className="canvas-shortcut" aria-current={active ? "page" : undefined}
          onClick={() => { onDismiss(); onSelect(id); }} title={title}>
          <Glyph name={icon} size={16} />
          <span>{title}</span>
        </button>
        <button type="button" className="canvas-more-button" ref={trigger} aria-label={`更多操作：${title}`}
          aria-expanded={open} aria-controls={open ? actionsId : undefined} title="更多操作" onClick={() => onToggle(id)}>
          <span aria-hidden="true">⋯</span>
        </button>
      </div>
      {open && (
        <div className="canvas-row-actions" id={actionsId} ref={actions} role="group" aria-label="画布操作">
          <button type="button" disabled={blocked} onClick={() => choose(() => onCopy(id))}>Copy</button>
          <button type="button" className="canvas-delete-action" disabled={blocked}
            onClick={() => choose(() => onDelete(id))}>Delete</button>
        </div>
      )}
    </div>
  );
}

function CanvasSidebar({
  canvases, activeId, onSelect, onNew, onClose, creating, loading, error, onRetry,
  onCopy, onDelete, blockedIds, demoDeleted, onRestoreDemo,
}: {
  canvases: WorkspaceCanvas[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
  creating?: boolean;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
  blockedIds?: ReadonlySet<string>;
  demoDeleted?: boolean;
  onRestoreDemo?: () => void;
}): React.ReactElement {
  const [openMore, setOpenMore] = React.useState<string>();
  const dismissMore = React.useCallback(() => setOpenMore(undefined), []);
  const toggleMore = (id: string) => setOpenMore((current) => current === id ? undefined : id);

  return (
    <aside className="canvas-sidebar" id="canvas-sidebar" aria-label="画布快捷栏">
      <div className="canvas-sidebar-heading">
        <h2><Glyph name="layers" size={16} /> 画布</h2>
        <button type="button" className="icon-button" aria-label="收起画布快捷栏" title="收起快捷栏" onClick={onClose}>
          <Glyph name="close" size={15} />
        </button>
      </div>
      <nav className="canvas-sidebar-items" aria-label="切换画布">
        {loading && <p className="canvas-list-status" role="status">正在加载画布…</p>}
        {error && (
          <div className="canvas-list-status" role="alert">
            <p>{error}</p>
            {onRetry && <button type="button" className="quiet-button" onClick={onRetry}>重试加载</button>}
          </div>
        )}
        {canvases.map((canvas) => (
          <CanvasShortcut key={canvas.id} id={canvas.id} title={canvas.title} icon={canvas.mindMap ? "tree" : "layers"}
            active={canvas.id === activeId} open={openMore === canvas.id} blocked={!!blockedIds?.has(canvas.id)}
            onSelect={onSelect} onToggle={toggleMore} onDismiss={dismissMore} onCopy={onCopy} onDelete={onDelete} />
        ))}
      </nav>
      <div className="canvas-sidebar-footer">
        <button type="button" className="canvas-new-button" disabled={creating} onClick={onNew}>
          <Glyph name="plus" size={17} /> <span>{creating ? "正在新建…" : "新建无限画布"}</span>
        </button>
        {demoDeleted && onRestoreDemo && (
          <button type="button" className="canvas-new-button" disabled={creating || loading} onClick={onRestoreDemo}>
            <span>恢复示例画布</span>
          </button>
        )}
      </div>
    </aside>
  );
}

function layoutWorkflowSequence(root: MindMapNode): CanvasMapItem[] {
  const items: CanvasMapItem[] = [];
  let lane = 1;
  function place(node: MindMapNode, path: number[], depth: number, position: number) {
    items.push(canvasMapItem(node, "workflow", path, position * CANVAS_COLUMN_STEP, depth * CANVAS_ROW_STEP));
  }
  function visit(node: MindMapNode, path: number[], depth: number) {
    place(node, path, depth, lane);
    if (!node.children.length) lane++;
    node.children.forEach((child, index) => visit(child, [...path, index], depth + 1));
  }
  place(root, [], 0, 0);
  root.children.forEach((step, index) => visit(step, [index], 0));
  return items;
}

function layoutWorkspaceMap(root: MindMapNode | null, topology: Topology, field: CanvasMapField): CanvasMapItem[] {
  if (!root) return [];
  if (field === "workflow" && topology === "sequence") return layoutWorkflowSequence(root);
  const items: CanvasMapItem[] = [];

  if (topology === "sequence") {
    function visitInOrder(node: MindMapNode, path: number[]) {
      const row = Math.floor(items.length / 4);
      const column = items.length % 4;
      items.push(canvasMapItem(node, field, path, (row % 2 ? 3 - column : column) * CANVAS_COLUMN_STEP,
        row * (CANVAS_ROW_STEP + 36)));
      node.children.forEach((child, index) => visitInOrder(child, [...path, index]));
    }
    visitInOrder(root, []);
    return items;
  }

  const rows = { left: 0, right: 0 };
  function visit(node: MindMapNode, path: number[], side: "left" | "right"): number {
    const item = canvasMapItem(node, field, path, path.length * CANVAS_COLUMN_STEP * (side === "left" ? -1 : 1), 0);
    items.push(item);
    const childRows = node.children.map((child, index) => {
      const childSide = !path.length && topology === "graph" && index % 2 ? "left" : side;
      return visit(child, [...path, index], childSide);
    });
    item.y = childRows.length
      ? (Math.min(...childRows) + Math.max(...childRows)) / 2
      : rows[side]++ * CANVAS_ROW_STEP;
    return item.y;
  }
  visit(root, [], "right");
  if (topology === "graph") {
    const left = Math.min(...items.map((item) => item.x));
    const maxRows = Math.max(rows.left, rows.right, 1);
    for (const item of items) {
      const sideRows = item.x < 0 ? rows.left : rows.right;
      item.y = item.x === 0 ? (maxRows - 1) * CANVAS_ROW_STEP / 2
        : item.y + (maxRows - sideRows) * CANVAS_ROW_STEP / 2;
      item.x -= left;
    }
  }
  return items;
}

function changeCanvasNode(
  root: MindMapNode,
  path: number[],
  update: (node: MindMapNode) => MindMapNode | null,
): MindMapNode | null {
  const [index, ...rest] = path;
  if (index === undefined) return update(root);
  const child = root.children[index];
  if (!child) return root;
  const next = changeCanvasNode(child, rest, update);
  return {
    ...root,
    children: root.children.flatMap((item, position) => position === index ? (next ? [next] : []) : [item]),
  };
}

function canvasNodeAt(root: MindMapNode | null | undefined, path: number[]): MindMapNode | undefined {
  let node = root ?? undefined;
  for (const index of path) node = node?.children[index];
  return node;
}

function canvasZoomAt(camera: CanvasCamera, target: CanvasPoint, factor: number, minimum = CANVAS_MIN_ZOOM): CanvasCamera {
  const scale = Math.min(CANVAS_MAX_ZOOM, Math.max(minimum, camera.scale * factor));
  const ratio = scale / camera.scale;
  return {
    scale,
    x: target.x - (target.x - camera.x) * ratio,
    y: target.y - (target.y - camera.y) * ratio,
  };
}

function CanvasTitle({ title, onRename, locked }: {
  title: string;
  onRename: (title: string) => void;
  locked: boolean;
}): React.ReactElement {
  const [draft, setDraft] = React.useState(title);
  React.useEffect(() => setDraft(title), [title]);
  return (
    <input
      className="canvas-title-input"
      aria-label="画布名称"
      value={draft}
      size={1}
      maxLength={120}
      readOnly={locked}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = draft.trim();
        setDraft(next || title);
        if (!locked && next && next !== title) onRename(next);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(title);
        }
      }}
    />
  );
}

function CanvasNodeEditor({ item, canAdd, sourceSegments, onOpenSource, onRename, onAdd, onRemove, onClose, locked }: {
  item: Pick<CanvasMapItem, "node" | "path">;
  canAdd: boolean;
  sourceSegments: SessionSegment[];
  onOpenSource: (segmentId: string) => void;
  onRename: (value: string) => void;
  onAdd: () => void;
  onRemove: () => void;
  onClose: () => void;
  locked: boolean;
}): React.ReactElement {
  const [label, setLabel] = React.useState(item.node.label);
  const [confirmRemove, setConfirmRemove] = React.useState(false);
  React.useEffect(() => setLabel(item.node.label), [item.node.label]);
  const isRoot = item.path.length === 0;
  const fieldLabel = isRoot ? "中心主题" : "分支主题";
  const references = (item.node.sourceRefs ?? []).map((id) => sourceSegments.find((segment) => segment.segmentId === id))
    .filter((segment): segment is SessionSegment => !!segment);
  return (
    <div className="canvas-node-editor" aria-label="节点编辑">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!locked && label.trim()) onRename(label.trim());
      }}>
        <label>
          <span>{fieldLabel}</span>
          <input
            aria-label={fieldLabel}
            value={label}
            readOnly={locked}
            onChange={(event) => setLabel(Array.from(event.target.value).slice(0, 80).join(""))}
            required
          />
        </label>
        <button type="submit" className="canvas-action" disabled={locked || !label.trim() || label.trim() === item.node.label}>
          保存主题
        </button>
      </form>
      {references.length > 0 && (
        <div className="canvas-node-source-refs" aria-label="节点原文依据">
          <small>原文依据</small>
          {references.slice(0, 4).map((segment) => (
            <button key={segment.segmentId} type="button" className="canvas-source-ref"
              onClick={() => onOpenSource(segment.segmentId)}
              title={segment.text}>
              <span>{[segment.speaker, segment.timestamp].filter(Boolean).join(" · ") || "会话片段"}</span>
              <span>{segment.text.replace(/\s+/g, " ").slice(0, 72)}</span>
            </button>
          ))}
          {references.length > 4 && <small>另有 {references.length - 4} 个片段</small>}
        </div>
      )}
      <div className="canvas-node-actions">
        <button type="button" className="canvas-action" disabled={locked || !canAdd} onClick={onAdd}>
          <Glyph name="plus" size={15} /> 添加分支
        </button>
        {confirmRemove ? (
          <>
            <button type="button" className="canvas-action canvas-danger" disabled={locked} onClick={onRemove}>确认移除</button>
            <button type="button" className="canvas-action" onClick={() => setConfirmRemove(false)}>取消</button>
          </>
        ) : (
          <button type="button" className="canvas-action canvas-danger" disabled={locked} onClick={() => setConfirmRemove(true)}>
            {isRoot ? "移除导图" : "移除分支"}
          </button>
        )}
        <button type="button" className="icon-button" aria-label="关闭节点编辑" title="关闭节点编辑" onClick={onClose}>
          <Glyph name="close" size={15} />
        </button>
      </div>
    </div>
  );
}

function CanvasChat({ turns, controls }: { turns: CanvasTurn[]; controls: CanvasChatControls }): React.ReactElement {
  const [draft, setDraft] = React.useState("");
  const latestAnswer = [...turns].reverse().find((turn) => turn.status !== "pending" && turn.status !== "failed");
  const [parentTurnId, setParentTurnId] = React.useState<string | null>(latestAnswer?.id ?? null);
  const [selectedRefs, setSelectedRefs] = React.useState<string[]>([]);
  const log = React.useRef<HTMLDivElement>(null);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const lastFocusRequest = React.useRef(controls.focusRequest ?? 0);
  const pending = controls.state?.status === "pending";
  const failed = controls.state?.status === "failed";
  const canSend = controls.enabled && !controls.locked && !pending && draft.trim().length > 0;

  React.useLayoutEffect(() => {
    const element = log.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [turns.length, controls.state?.id, controls.state?.status]);

  React.useLayoutEffect(() => {
    const id = controls.revealTurn?.id;
    if (id) log.current?.querySelector(`[data-turn-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [controls.revealTurn]);

  React.useLayoutEffect(() => {
    const request = controls.focusRequest ?? 0;
    if (request !== lastFocusRequest.current) input.current?.focus({ preventScroll: true });
    lastFocusRequest.current = request;
  }, [controls.focusRequest]);

  React.useEffect(() => {
    const answered = [...turns].reverse().find((turn) => turn.status !== "pending" && turn.status !== "failed");
    setParentTurnId(answered?.id ?? null);
    setSelectedRefs([]);
  }, [turns.length]);

  function send() {
    if (!canSend) return;
    controls.onSend(draft.trim(), parentTurnId, selectedRefs, controls.selectedAnchorRefs);
    setDraft("");
  }

  function toggleSource(reference: string) {
    setSelectedRefs((current) => current.includes(reference)
      ? current.filter((item) => item !== reference) : [...current, reference]);
  }

  const parentTurn = turns.find((turn) => turn.id === parentTurnId);
  const evidence = [
    ...controls.sourceSegments.map((segment) => ({
      id: segment.segmentId,
      label: [segment.speaker, segment.timestamp].filter(Boolean).join(" · ") || "会话片段",
      text: segment.text,
    })),
    ...turns.filter((turn) => turn.status !== "pending" && turn.status !== "failed").map((turn) => ({
      id: `turn_${turn.id}`, label: `问答 ${turn.id.slice(0, 6)}`,
      text: `问题：${turn.question}\n回答：${turn.answer}`,
    })),
  ];

  return (
    <section className="canvas-chat" aria-label="画布对话">
      <div className="canvas-chat-log" role="log" aria-label="画布消息" ref={log}>
        {!turns.length && !controls.state && (
          <p className="canvas-chat-empty">输入你想探索的问题，DeepSeek 会边回答边帮你整理导图。</p>
        )}
        {turns.map((turn) => (
          <div className="canvas-chat-turn" key={turn.id} data-turn-id={turn.id}>
            <p className="canvas-chat-question"><strong>你</strong>{turn.question}</p>
            {turn.status === "pending" ? <p className="canvas-chat-progress" role="status">DeepSeek 正在分析…</p>
              : turn.status === "failed" ? <div className="canvas-chat-failure">
                <p className="canvas-chat-error" role="alert">{turn.error || "本轮分析失败，可重试。"}</p>
                {controls.onRetryTurn && <button type="button" className="canvas-action" disabled={controls.locked || !controls.enabled}
                  onClick={() => controls.onRetryTurn?.(turn)}>重试这条问题</button>}
              </div> : <p className="canvas-chat-answer"><strong>学习伙伴</strong>{turn.answer}</p>}
            {controls.allowBranching && <div className="canvas-turn-actions">
              <button type="button" className={parentTurnId === turn.id ? "is-selected" : ""}
                aria-pressed={parentTurnId === turn.id} onClick={() => setParentTurnId(turn.id)}>
                {parentTurnId === turn.id ? "继续追问的起点" : "从此回答继续追问"}
              </button>
              {turn.contextSnapshotId && controls.onViewContext && (
                <button type="button" onClick={() => controls.onViewContext?.(turn.contextSnapshotId!)}>
                  查看提交时上下文
                </button>
              )}
            </div>}
          </div>
        ))}
        {controls.state && !turns.some((turn) => turn.id === controls.state?.id) && (
          <div className="canvas-chat-turn" key={controls.state.id}>
            <p className="canvas-chat-question"><strong>你</strong>{controls.state.question}</p>
            {pending && <p className="canvas-chat-progress" role="status">DeepSeek 正在分析并更新导图…</p>}
            {failed && (
              <div className="canvas-chat-failure">
                <p className="canvas-chat-error" role="alert">{controls.state.error || "分析失败，请重试。"}</p>
                <button type="button" className="canvas-action" onClick={controls.onRetry} disabled={controls.locked || !controls.enabled}>重试</button>
              </div>
            )}
          </div>
        )}
      </div>
      <form className="canvas-chat-compose" onSubmit={(event) => { event.preventDefault(); send(); }}>
        {!controls.enabled && (controls.onLogin ? (
          <button type="button" className="canvas-action canvas-chat-login" onClick={controls.onLogin}>登录后提问</button>
        ) : (
          <p className="canvas-chat-empty">连接已启用 DeepSeek 的服务后即可提问。</p>
        ))}
        {controls.allowBranching && turns.length > 0 && (
          <div className="canvas-chat-context-controls">
            <span>{parentTurn ? `继续：${parentTurn.question.slice(0, 38)}` : "新建问题分支"}</span>
            <button type="button" onClick={() => setParentTurnId(null)} aria-pressed={parentTurnId === null}>
              从新问题开始
            </button>
          </div>
        )}
        {controls.selectedAnchorRefs.length > 0 && (
          <div className="canvas-chat-map-context" role="status">
            <span><Glyph name="graph" size={14} /> 已附加 {controls.selectedAnchorRefs.length} 项画布上下文</span>
            <button type="button" onClick={controls.onClearAnchors}>清除</button>
          </div>
        )}
        {controls.allowBranching && evidence.length > 0 && (
          <details className="canvas-chat-evidence">
            <summary>选择本轮引用材料{selectedRefs.length ? `（${selectedRefs.length}）` : ""}</summary>
            <div>
              {evidence.slice(0, 80).map((item) => (
                <label key={item.id}>
                  <input type="checkbox" checked={selectedRefs.includes(item.id)} onChange={() => toggleSource(item.id)} />
                  <span><strong>{item.label}</strong>{item.text.replace(/\s+/g, " ").slice(0, 100)}</span>
                </label>
              ))}
              {evidence.length > 80 && <small>仅显示前 80 条。可在能力面板中选择其他材料。</small>}
            </div>
          </details>
        )}
        <div className="canvas-chat-input-row">
          <textarea
            ref={input}
            aria-label="输入画布问题"
            placeholder="输入你想探索的问题…"
            value={draft}
            rows={2}
            disabled={!controls.enabled}
            onChange={(event) => setDraft(Array.from(event.target.value).slice(0, CANVAS_QUESTION_LIMIT).join(""))}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                send();
              }
            }}
          />
          <button className="canvas-primary" type="submit" aria-label="发送" title="发送" disabled={!canSend}>
            <Glyph name="send" size={16} />
          </button>
        </div>
      </form>
    </section>
  );
}

function InfiniteCanvas({
  canvas, mode, workflowTopology, knowledgeTopology, onChange, onToggleSidebar, sidebarOpen,
  chatPending, mutationLocked, onRegenerate, regenerating, regenerateDisabled, regenerateError, onRevealTurn, onOpenSource,
  onSelectionChange, onStartChat,
}: {
  canvas: WorkspaceCanvas;
  mode: ViewMode;
  workflowTopology: Topology;
  knowledgeTopology: Topology;
  onChange: (updates: CanvasUpdate) => void;
  onToggleSidebar: () => void;
  sidebarOpen: boolean;
  chatPending?: boolean;
  mutationLocked?: boolean;
  onRegenerate?: () => void;
  regenerating?: boolean;
  regenerateDisabled?: boolean;
  regenerateError?: string;
  onRevealTurn: (id: string) => void;
  onOpenSource: (segmentId: string) => void;
  onSelectionChange: (anchorRefs: string[]) => void;
  onStartChat: () => void;
}): React.ReactElement {
  const [showTranscript, setShowTranscript] = React.useState(false);
  const topology = mode === "workflow" ? workflowTopology : knowledgeTopology;
  const modeField = mode === "workflow" ? "workflow" : "knowledgeMap";
  const mapField = showTranscript ? "mindMap" : modeField;
  const duplicateViews = canvasViewsMatch(canvas);
  const root = (!showTranscript && duplicateViews ? null : canvas[mapField]) ?? null;
  const activeTopology = showTranscript ? "tree" : topology;
  const sequence = activeTopology === "sequence";
  const workflow = mapField === "workflow";
  const workflowGraph = workflow && activeTopology === "graph";
  const workflowProgression = workflow && activeTopology !== "tree";
  const viewKind = showTranscript ? "transcript" : mode;
  const arrow = React.useId();
  const workGraph = React.useMemo(() => workflowGraph ? buildCanvasWorkflowGraph(root, canvas.knowledgeMap ?? null) : null,
    [workflowGraph, root, canvas.knowledgeMap]);
  const items = React.useMemo(() => workGraph?.items ?? layoutWorkspaceMap(root, activeTopology, mapField),
    [workGraph, root, activeTopology, mapField]);
  const itemByKey = React.useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);
  const edges = React.useMemo(() => workGraph?.edges ?? items.slice(1).flatMap((item, index) => {
    const progression = workflowProgression && item.path.length === 1;
    const sourcePath = progression && item.branch > 0 ? [item.branch - 1] : item.path.slice(0, -1);
    const from = sequence && !workflow ? items[index] : itemByKey.get(canvasItemKey(mapField, sourcePath));
    return from ? [canvasMapEdge(from, item, progression || (sequence && !workflow), progression ? "progression" : "branch")] : [];
  }), [workGraph, items, itemByKey, workflowProgression, workflow, sequence, mapField]);
  const availableAnchors = React.useMemo(() => new Set([
    ...items.map((item) => canvasNodeAnchorRef(item.field, item)), ...edges.map((edge) => edge.ref),
  ]), [items, edges]);
  const extent = {
    width: Math.max(CANVAS_NODE_WIDTH, ...items.map((item) => item.x + item.width)) + (workflowGraph && edges.length ? 60 : 0),
    height: Math.max(CANVAS_NODE_HEIGHT, ...items.map((item) => item.y + item.height)),
  };
  const viewport = React.useRef<HTMLDivElement>(null);
  const fitMode = React.useRef<"initial" | "whole" | "manual">("initial");
  const pendingReveal = React.useRef<string | null>(null);
  const editingNewCenter = React.useRef(false);
  const lastGesture = React.useRef<{ center: CanvasPoint; distance: number } | null>(null);
  const blankClickStart = React.useRef<CanvasPoint | null>(null);
  const pointers = React.useRef(new Map<number, CanvasPoint>());
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  const fitMargin = Math.min(size.width < 500 ? 24 : 64, size.width * .08, size.height * .12);
  const wholeScale = Math.max(.001, Math.min(1.15, (size.width - fitMargin * 2) / extent.width,
    (size.height - fitMargin * 2) / extent.height));
  const minZoom = workflowGraph ? Math.min(CANVAS_MIN_ZOOM, wholeScale) : CANVAS_MIN_ZOOM;
  const [camera, setCamera] = React.useState<CanvasCamera>({ x: 0, y: 0, scale: 1 });
  const [panning, setPanning] = React.useState(false);
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  const [selectedAnchorRefs, setSelectedAnchorRefs] = React.useState<string[]>([]);
  const [openMarkerRef, setOpenMarkerRef] = React.useState<string | null>(null);
  const [templateFocus, setTemplateFocus] = React.useState<Anchor | null>(null);
  const chatHoverTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showAnalysis, setShowAnalysis] = React.useState(false);
  const templateNodes = React.useMemo(() => {
    const workflowPaths = demoTemplatePaths(canvas, "workflow");
    const knowledgePaths = demoTemplatePaths(canvas, "knowledge");
    if (!workflowPaths || !knowledgePaths) return undefined;
    const nodes = new Map<NodeId, { field: "workflow" | "knowledgeMap"; path: number[]; node: MindMapNode }>();
    for (const [field, paths] of [["workflow", workflowPaths], ["knowledgeMap", knowledgePaths]] as const) {
      for (const [id, path] of paths) {
        const node = canvasNodeAt(canvas[field], path);
        if (node) nodes.set(id, { field, path, node });
      }
    }
    return nodes;
  }, [canvas]);
  const showTemplate = !showTranscript && !!templateNodes;
  const visibleSelection = React.useMemo(() => showTemplate ? selectedAnchorRefs
    : selectedAnchorRefs.filter((reference) => availableAnchors.has(reference)), [showTemplate, selectedAnchorRefs, availableAnchors]);
  const highlights = React.useMemo(() => canvasGraphHighlights(items, edges, activeTopology === "graph" ? visibleSelection : []),
    [items, edges, activeTopology, visibleSelection]);
  const templateAnchorMap = React.useMemo(() => {
    const anchors = new Map<string, Anchor>();
    if (!templateNodes) return anchors;
    for (const [id, item] of templateNodes) {
      anchors.set(canvasNodeAnchorRef(item.field, item), { kind: "node", id });
    }
    const edges = mode === "workflow"
      ? graphEdges(workflowTopology)
      : knowledgeEdgesFor(knowledgeTopology);
    for (const edge of edges) {
      const from = templateNodes.get(edge.source);
      const to = templateNodes.get(edge.target);
      if (!from || !to) continue;
      anchors.set(canvasEdgeAnchorRef(from.field, from, to.field, to), { kind: "edge", id: edge.id });
    }
    return anchors;
  }, [templateNodes, mode, workflowTopology, knowledgeTopology]);
  const templateSelectedAnchors = React.useMemo(() => selectedAnchorRefs
    .map((reference) => templateAnchorMap.get(reference))
    .filter((anchor): anchor is Anchor => !!anchor), [selectedAnchorRefs, templateAnchorMap]);
  const templateQuestions = React.useMemo((): Question[] => {
    const turns = canvas.turns ?? [];
    const turnById = new Map(turns.map((turn) => [turn.id, turn]));
    const rootFor = (turn: CanvasTurn) => {
      let current = turn;
      const seen = new Set<string>();
      while (current.parentId && !seen.has(current.id)) {
        seen.add(current.id);
        const parent = turnById.get(current.parentId);
        if (!parent) break;
        current = parent;
      }
      return current.id;
    };
    return turns.flatMap((turn) => {
      const anchors = (turn.anchorRefs ?? []).map((reference) => templateAnchorMap.get(reference))
        .filter((anchor): anchor is Anchor => !!anchor);
      if (!anchors.length) return [];
      return [{
        id: turn.id, treeId: rootFor(turn), parentId: turn.parentId ?? null,
        title: turn.question, answer: turn.answer, createdAt: canvas.updatedAt, artifactIds: [],
        snapshot: {
          anchors,
          nodeIds: anchors.flatMap((anchor) => anchor.kind === "node" ? [anchor.id] : []),
          edgeIds: anchors.flatMap((anchor) => anchor.kind === "edge" ? [anchor.id] : []),
          evidenceIds: [], ancestorIds: [], referenceIds: [], artifactStates: [],
          topology: workflowTopology, knowledgeTopology,
        },
      }];
    });
  }, [canvas.turns, canvas.updatedAt, templateAnchorMap, workflowTopology, knowledgeTopology]);
  const templateItem = showTemplate && templateFocus?.kind === "node" ? templateNodes?.get(templateFocus.id) : undefined;
  const selected = showTemplate
    ? templateItem && { ...templateItem, key: templateFocus?.id ?? "" }
    : selectedKey === null ? undefined : itemByKey.get(selectedKey);
  const editField = selected?.field ?? mapField;
  const editableRoot = canvas[editField];
  const editNodeCount = React.useMemo(() => editableRoot ? flattenCanvasGraphTree(editableRoot).length : 0, [editableRoot]);
  const canAdd = Boolean(selected && selected.path.length < 5 && editNodeCount < 64);
  const mapLocked = !!mutationLocked || !!chatPending || !!regenerating;
  const mapLabel = workflow ? "工作流" : showTranscript ? "会话导图" : "知识图谱";
  const hasMaterial = hasCanvasViewMaterial(canvas);

  React.useEffect(() => onSelectionChange(visibleSelection), [onSelectionChange, visibleSelection]);
  React.useEffect(() => {
    if (!showTemplate) setSelectedAnchorRefs((current) => current.every((reference) => availableAnchors.has(reference))
      ? current : current.filter((reference) => availableAnchors.has(reference)));
  }, [showTemplate, availableAnchors]);
  React.useEffect(() => () => {
    if (chatHoverTimer.current) clearTimeout(chatHoverTimer.current);
  }, []);

  function chooseAnchor(reference: string, additive: boolean) {
    setSelectedAnchorRefs((current) => additive
      ? current.includes(reference) ? current.filter((item) => item !== reference) : [...current, reference]
      : [reference]);
  }

  function addAnchorToContext(reference: string) {
    setSelectedAnchorRefs((current) => current.includes(reference) ? current : [...current, reference]);
  }

  function browseMapItem(item: CanvasMapItem, reference: string, additive: boolean) {
    endChatHover();
    chooseAnchor(reference, additive);
    setSelectedKey(item.key);
    setOpenMarkerRef(null);
  }

  function clearSelection() {
    endChatHover();
    setSelectedAnchorRefs([]);
    setTemplateFocus(null);
    setSelectedKey(null);
    setOpenMarkerRef(null);
  }

  function revealRelated(turns: CanvasTurn[]) {
    const target = [...turns].reverse()[0];
    if (target) onRevealTurn(target.id);
  }

  function startChatForAnchor(reference: string) {
    if (chatHoverTimer.current) clearTimeout(chatHoverTimer.current);
    setSelectedAnchorRefs([reference]);
    onStartChat();
  }

  function beginChatHover(reference: string) {
    if (chatHoverTimer.current) clearTimeout(chatHoverTimer.current);
    if (panning) return;
    chatHoverTimer.current = setTimeout(() => startChatForAnchor(reference), 500);
  }

  function endChatHover() {
    if (chatHoverTimer.current) clearTimeout(chatHoverTimer.current);
    chatHoverTimer.current = null;
  }

  function templateReference(anchor: Anchor): string | undefined {
    return Array.from(templateAnchorMap).find(([, candidate]) => anchorKey(candidate) === anchorKey(anchor))?.[0];
  }

  function browseTemplateAnchor(anchor: Anchor, additive = false) {
    const reference = templateReference(anchor);
    if (reference) chooseAnchor(reference, additive);
    setTemplateFocus(anchor);
  }

  function addTemplateAnchorToContext(anchor: Anchor) {
    const reference = templateReference(anchor);
    if (reference) addAnchorToContext(reference);
  }

  React.useLayoutEffect(() => setShowTranscript(false), [mode, topology]);
  React.useLayoutEffect(() => {
    endChatHover();
    fitMode.current = "initial";
    pendingReveal.current = null;
    setTemplateFocus(null);
    setSelectedKey(editingNewCenter.current ? canvasItemKey("mindMap", []) : null);
    setSelectedAnchorRefs([]);
    setOpenMarkerRef(null);
    editingNewCenter.current = false;
  }, [mode, activeTopology, mapField]);

  React.useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [showTemplate]);

  const fittedCamera = React.useCallback((showWhole: boolean): CanvasCamera => {
    const fittedScale = Math.max(minZoom, wholeScale);
    const first = items[0];
    if (first && !showWhole && workflowGraph) {
      const readableScale = Math.max(.62, Math.min(.96,
        (size.width - fitMargin) / (WORKFLOW_GRAPH_COLUMN * 1.75 + first.width / 2),
        (size.height - fitMargin) / (first.height + 2 * (WORKFLOW_GRAPH_BRANCH_HEIGHT + WORKFLOW_GRAPH_BRANCH_GAP)),
      ));
      if (fittedScale < readableScale) {
        return {
          scale: readableScale,
          x: fitMargin - first.x * readableScale,
          y: size.height / 2 - (first.y + first.height / 2) * readableScale,
        };
      }
    } else if (first && !showWhole && fittedScale < 0.64) {
      const scale = Math.max(0.52, Math.min(0.86, (size.width - 24) / first.width));
      return {
        scale,
        x: Math.max(12, (size.width - first.width * scale) / 4) - first.x * scale,
        y: (size.height - first.height * scale) / 2 - first.y * scale,
      };
    }
    return {
      x: (size.width - extent.width * fittedScale) / 2,
      y: (size.height - extent.height * fittedScale) / 2,
      scale: fittedScale,
    };
  }, [size.width, size.height, fitMargin, minZoom, wholeScale, extent.width, extent.height, items, workflowGraph]);
  React.useLayoutEffect(() => {
    if (size.width > 0 && size.height > 0 && fitMode.current !== "manual") {
      setCamera(fittedCamera(fitMode.current === "whole"));
    }
  }, [fittedCamera, size.width, size.height, mode, activeTopology, mapField]);

  const revealItem = React.useCallback((item: CanvasMapItem) => {
    setCamera((previous) => {
      const left = item.x * previous.scale + previous.x;
      const top = item.y * previous.scale + previous.y;
      const right = left + item.width * previous.scale;
      const bottom = top + item.height * previous.scale;
      if (left >= 12 && right <= size.width - 12 && top >= 12 && bottom <= size.height - 12) return previous;
      return {
        ...previous,
        x: size.width / 2 - (item.x + item.width / 2) * previous.scale,
        y: size.height / 2 - (item.y + item.height / 2) * previous.scale,
      };
    });
  }, [size.width, size.height]);
  React.useLayoutEffect(() => {
    const key = pendingReveal.current;
    if (key === null) return;
    const item = itemByKey.get(key);
    if (!item) return;
    pendingReveal.current = null;
    revealItem(item);
  }, [itemByKey, revealItem, selectedKey]);

  React.useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      fitMode.current = "manual";
      const bounds = element.getBoundingClientRect();
      const target = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      setCamera((previous) => canvasZoomAt(previous, target, Math.exp(-event.deltaY * unit * 0.002), minZoom));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [showTemplate, minZoom]);

  function fit() {
    fitMode.current = "whole";
    setCamera(fittedCamera(true));
  }
  function zoom(factor: number) {
    fitMode.current = "manual";
    setCamera((previous) => canvasZoomAt(previous, { x: size.width / 2, y: size.height / 2 }, factor, minZoom));
  }
  function pan(x: number, y: number) {
    fitMode.current = "manual";
    setCamera((previous) => ({ ...previous, x: previous.x + x, y: previous.y + y }));
  }
  function startGesture(event: React.PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button") || event.button > 0) return;
    endChatHover();
    const bounds = event.currentTarget.getBoundingClientRect();
    pointers.current.set(event.pointerId, { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    blankClickStart.current = pointers.current.size === 1 ? { x: event.clientX, y: event.clientY } : null;
    event.currentTarget.setPointerCapture(event.pointerId);
    lastGesture.current = gesture();
    setPanning(true);
  }
  function gesture(): { center: CanvasPoint; distance: number } | null {
    const [first, second] = pointers.current.values();
    if (!first) return null;
    if (!second) return { center: first, distance: 0 };
    return {
      center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      distance: Math.hypot(second.x - first.x, second.y - first.y),
    };
  }
  function moveGesture(event: React.PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const start = blankClickStart.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
    blankClickStart.current = null;
    const bounds = event.currentTarget.getBoundingClientRect();
    pointers.current.set(event.pointerId, { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
    const previous = lastGesture.current;
    const next = gesture();
    lastGesture.current = next;
    if (!previous || !next) return;
    const factor = previous.distance > 0 && next.distance > 0 ? next.distance / previous.distance : 1;
    fitMode.current = "manual";
    setCamera((current) => {
      const scaled = canvasZoomAt(current, previous.center, factor, minZoom);
      return { ...scaled, x: scaled.x + next.center.x - previous.center.x, y: scaled.y + next.center.y - previous.center.y };
    });
  }
  function endGesture(event: React.PointerEvent<HTMLDivElement>) {
    if (event.type === "pointerup" && blankClickStart.current && activeTopology === "graph") clearSelection();
    blankClickStart.current = null;
    pointers.current.delete(event.pointerId);
    lastGesture.current = gesture();
    if (!lastGesture.current) setPanning(false);
  }
  function updateSelected(update: (node: MindMapNode) => MindMapNode | null) {
    if (!mapLocked && selected && editableRoot) onChange({ [editField]: changeCanvasNode(editableRoot, selected.path, update) });
  }
  function addCenter() {
    if (!showTranscript) editingNewCenter.current = true;
    setShowTranscript(true);
    fitMode.current = "initial";
    onChange({ mindMap: { label: "中心主题", children: [] } });
    setSelectedKey(canvasItemKey("mindMap", []));
  }
  function addBranch() {
    if (!selected || !canAdd) return;
    const key = canvasItemKey(editField, [...selected.path, selected.node.children.length]);
    setTemplateFocus(null);
    if (!showTemplate) {
      pendingReveal.current = key;
      fitMode.current = "manual";
      setSelectedKey(key);
    }
    updateSelected((node) => ({ ...node, children: [...node.children, { label: "新分支", children: [] }] }));
  }
  function handleKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && activeTopology === "graph" && (selectedKey !== null || visibleSelection.length)) {
      event.preventDefault();
      clearSelection();
      return;
    }
    if (event.target !== event.currentTarget) return;
    const arrows: Record<string, CanvasPoint> = { ArrowLeft: { x: 48, y: 0 }, ArrowRight: { x: -48, y: 0 },
      ArrowUp: { x: 0, y: 48 }, ArrowDown: { x: 0, y: -48 } };
    const movement = arrows[event.key];
    if (movement) pan(movement.x, movement.y);
    else if (event.key === "+" || event.key === "=") zoom(1.2);
    else if (event.key === "-") zoom(1 / 1.2);
    else if (event.key === "0") fit();
    else return;
    event.preventDefault();
  }

  function buildViews() {
    setShowTranscript(false);
    onRegenerate?.();
  }

  const turnsByAnchor = React.useMemo(() => {
    const result = new Map<string, CanvasTurn[]>();
    for (const turn of canvas.turns ?? []) {
      for (const reference of turn.anchorRefs ?? []) {
        const current = result.get(reference) ?? [];
        current.push(turn);
        result.set(reference, current);
      }
    }
    return result;
  }, [canvas.turns]);

  const relatedTurns = React.useMemo(() => (canvas.turns ?? []).filter((turn) =>
    (turn.anchorRefs ?? []).some((reference) => visibleSelection.includes(reference))),
  [canvas.turns, visibleSelection]);

  return (
    <section className="infinite-canvas" aria-label="无限画布" data-canvas-mode={mode}
      data-canvas-view={viewKind} data-canvas-topology={activeTopology}
      data-workflow-graph={workflowGraph && !showTemplate ? "horizontal" : undefined} aria-busy={!!regenerating}>
      <div className="canvas-header">
        <button type="button" className="canvas-header-toggle canvas-action" aria-label="切换画布快捷栏"
          aria-controls="canvas-sidebar" aria-expanded={sidebarOpen} onClick={onToggleSidebar}>
          <Glyph name="layers" size={17} />
        </button>
        <CanvasTitle title={canvas.title} onRename={(title) => onChange({ title })} locked={mapLocked} />
        <button type="button" className="canvas-action" aria-pressed={showTranscript} onClick={() => setShowTranscript((open) => !open)}>
          会话导图
        </button>
        <button type="button" className="canvas-action canvas-regenerate"
          disabled={!onRegenerate || !hasMaterial || mapLocked || regenerateDisabled}
          aria-label="重新生成工作流和知识图谱"
          title={hasMaterial ? "重新生成工作流和知识图谱" : "添加导图或对话后可重新生成"}
          onClick={buildViews}>
          <Glyph name="reset" size={15} />
        </button>
        <button type="button" className="canvas-action" aria-pressed={showAnalysis} onClick={() => setShowAnalysis((open) => !open)}>
          <Glyph name="source" size={15} /> 分析结果
        </button>
      </div>
      {regenerating && root && <p className="canvas-view-status" role="status">正在重新生成工作流和知识图谱…</p>}
      {regenerateError && <p className="canvas-view-status canvas-view-error" role="alert">{regenerateError}</p>}
      <div className="canvas-map-pane">
      <div className="canvas-stage">
        {showTemplate && templateNodes ? (
          <div className="canvas-original-map">
            <GraphCanvas
              mode={mode}
              workflowTopology={workflowTopology}
              knowledgeTopology={knowledgeTopology}
              focus={templateFocus}
              anchors={[]}
              selectedAnchors={templateSelectedAnchors}
              contextNodeIds={[]}
              contextEdgeIds={[]}
              questions={templateQuestions}
              activeQuestionId={null}
              onBrowse={(anchor, additive) => browseTemplateAnchor(anchor, additive)}
              onContextMenu={addTemplateAnchorToContext}
              onClearSelection={clearSelection}
              onMarkerInteraction={() => {}}
              onQuestion={(id) => {
                const turn = canvas.turns?.find((item) => item.id === id);
                if (turn) onRevealTurn(turn.id);
              }}
              onNodeHover={(anchor) => {
                const reference = templateReference(anchor);
                if (reference) beginChatHover(reference);
              }}
              onNodeLeave={endChatHover}
              template={{ nodeContent: Object.fromEntries(Array.from(templateNodes, ([id, { field, node }]) => [
                id, { title: node.label, subtitle: field === "workflow" ? node.children[0]?.label : undefined },
              ])) }}
            />
          </div>
        ) : <>
        <div
          ref={viewport}
          className={`canvas-viewport${panning ? " is-panning" : ""}`}
          tabIndex={0}
          role="region"
          aria-label={`${mapLabel}画布。方向键移动，正负号缩放，0 适合画布`}
          onPointerDown={startGesture}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
          onLostPointerCapture={endGesture}
          onKeyDown={handleKey}
          style={{
            backgroundSize: `${Math.max(10, 24 * camera.scale)}px ${Math.max(10, 24 * camera.scale)}px`,
            backgroundPosition: `${camera.x}px ${camera.y}px`,
          }}
        >
          <div className="canvas-world" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
            <svg className="canvas-wires" width={extent.width} height={extent.height} role="group" aria-label="画布关系">
              {edges.some((edge) => edge.directed) && (
                <defs>
                  <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" orient="auto" markerWidth="5" markerHeight="5">
                    <path d="M1 1L9 5L1 9" />
                  </marker>
                </defs>
              )}
              {edges.map((edge) => {
                const { from, to, directed, ref: edgeRef, role, basis } = edge;
                const { d, midpoint } = workflowGraph ? canvasWorkflowCurve(edge) : canvasBranchCurve(from, to, directed);
                const edgeTurns = turnsByAnchor.get(edgeRef) ?? [];
                const selectedEdge = visibleSelection.includes(edgeRef);
                const relation = highlights.relations.has(edgeRef);
                return <g key={edgeRef} className={`canvas-edge is-${role}${selectedEdge ? " is-selected" : ""}${relation ? " is-related" : highlights.active ? " is-dimmed" : ""}`}
                  data-from={from.key} data-to={to.key} data-link-basis={basis}
                  role="button" tabIndex={0} aria-label={`关系：${from.node.label} → ${to.node.label}`} aria-pressed={selectedEdge}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => { event.stopPropagation(); browseMapItem(to, edgeRef, event.shiftKey); }}
                  onContextMenu={(event) => {
                    event.preventDefault(); event.stopPropagation(); endChatHover(); addAnchorToContext(edgeRef);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault(); event.stopPropagation(); browseMapItem(to, edgeRef, event.shiftKey);
                  }}>
                  {role === "concept" && <title>{basis === "label" ? "步骤中提到该知识点"
                    : basis === "source" ? "步骤与知识点引用同一原文片段" : "知识图谱中的父子关系"}</title>}
                  <path className="canvas-edge-line" d={d}
                    markerEnd={directed ? `url(#${arrow})` : undefined}
                    stroke={CANVAS_BRANCH_COLORS[to.branch % CANVAS_BRANCH_COLORS.length]} />
                  <path className="canvas-edge-hit" d={d} />
                  {edgeTurns.length > 0 && <foreignObject className="canvas-edge-marker"
                    x={midpoint.x - 17} y={midpoint.y - 16} width="70" height="32">
                    <button type="button" className="canvas-chat-marker"
                      aria-label={`${edgeTurns.length} 个相关问题，关系 ${from.node.label} 到 ${to.node.label}`}
                      onClick={(event) => { event.stopPropagation(); revealRelated(edgeTurns); }}>
                      <Glyph name="chat" size={13} /><span>{edgeTurns.length}</span>
                    </button>
                  </foreignObject>}
                </g>;
              })}
            </svg>
            {items.map((item) => {
              const nodeRef = canvasNodeAnchorRef(item.field, item);
              const nodeTurns = turnsByAnchor.get(nodeRef) ?? [];
              const nodeSelected = visibleSelection.includes(nodeRef);
              const isRoot = item.field === mapField && item.path.length === 0;
              const isStep = item.field === "workflow" && item.path.length === 1;
              const related = highlights.nodes.has(item.key);
              return <React.Fragment key={item.key}>
                <button
                  type="button"
                  className={`canvas-node${isRoot ? " is-root" : ""}${isStep ? " is-step" : ""} is-${item.role}${nodeSelected ? " is-context-selected" : ""}${related ? " is-related" : highlights.active ? " is-dimmed" : ""}`}
                  style={{
                    left: item.x, top: item.y, width: item.width, height: item.height,
                    "--branch-accent": CANVAS_BRANCH_COLORS[item.branch % CANVAS_BRANCH_COLORS.length],
                  } as React.CSSProperties}
                  data-canvas-node={item.key}
                  title={item.node.label}
                  aria-pressed={nodeSelected}
                  onClick={(event) => browseMapItem(item, nodeRef, event.shiftKey)}
                  onContextMenu={(event) => {
                    event.preventDefault(); event.stopPropagation(); endChatHover(); addAnchorToContext(nodeRef);
                  }}
                  onPointerEnter={(event) => { if (event.pointerType !== "touch") beginChatHover(nodeRef); }}
                  onPointerLeave={endChatHover}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(":focus-visible")) revealItem(item);
                  }}
                >
                  {isStep && <span className="canvas-step-number" aria-hidden="true">{item.branch + 1}</span>}
                  <span>{item.node.label}</span>
                </button>
                {nodeTurns.length > 0 && <button type="button" className="canvas-chat-marker"
                  style={{ left: item.x + item.width - 20, top: item.y - 18 }}
                  aria-label={`${nodeTurns.length} 个相关问题，节点 ${item.node.label}`}
                  aria-expanded={openMarkerRef === nodeRef}
                  onClick={(event) => { event.stopPropagation(); setOpenMarkerRef((current) => current === nodeRef ? null : nodeRef); }}>
                  <Glyph name="chat" size={13} /><span>{nodeTurns.length}</span>
                </button>}
                {openMarkerRef === nodeRef && nodeTurns.length > 0 && <div className="canvas-chat-marker-menu"
                  style={{ left: item.x + item.width - 12, top: item.y + 6 }}>
                  {nodeTurns.map((turn) => <button type="button" key={turn.id} onClick={() => {
                    setOpenMarkerRef(null); onRevealTurn(turn.id);
                  }}>{turn.question}</button>)}
                </div>}
              </React.Fragment>;
            })}
          </div>
        </div>
        {!root && (
          <div className="canvas-empty">
            <Glyph name={workflow ? "graph" : showTranscript ? "tree" : "book"} size={27} />
            <h2>{hasMaterial && !showTranscript ? `暂无独立${mapLabel}` : "空白画布"}</h2>
            {!hasMaterial || showTranscript ? (
              <button type="button" className="canvas-primary" onClick={addCenter} disabled={mapLocked}>
                <Glyph name="plus" size={16} /> 添加中心主题
              </button>
            ) : onRegenerate ? (
              <button type="button" className="canvas-primary" onClick={buildViews} disabled={mapLocked || regenerateDisabled}>
                <Glyph name="reset" size={16} /> {regenerating ? "正在生成…" : "生成工作流和知识图谱"}
              </button>
            ) : (
              <p>在聊天区提问后可补充图谱。</p>
            )}
          </div>
        )}
        </>}
        {showAnalysis && (
          <section className="canvas-analysis-card" aria-label="对话分析结果">
            <div><h2>对话分析结果</h2>
              <button type="button" className="icon-button" aria-label="收起分析结果" onClick={() => setShowAnalysis(false)}>
                <Glyph name="close" size={15} />
              </button>
            </div>
            <p>{canvas.analysis || "暂无分析结果。导入会话或在聊天区提问后可在此查看。"}</p>
          </section>
        )}
        {!showTemplate && <div className="canvas-zoom" aria-label="画布缩放">
          <button type="button" aria-label="缩小画布" onClick={() => zoom(1 / 1.2)} disabled={camera.scale <= minZoom}>−</button>
          <output aria-label="当前缩放比例">{Math.round(camera.scale * 100)}%</output>
          <button type="button" aria-label="放大画布" onClick={() => zoom(1.2)} disabled={camera.scale >= CANVAS_MAX_ZOOM}>+</button>
          <button type="button" aria-label="适合画布" title="适合画布" onClick={fit}><Glyph name="focus" size={16} /></button>
        </div>}
      </div>
      <div className="canvas-graph-status">
        <div className="canvas-graph-status-left">
          {visibleSelection.length > 0 ? <>
            <span>已选 {visibleSelection.length} 项</span>
            <button type="button" onClick={clearSelection}>清除</button>
            {relatedTurns.length > 0 && <button type="button" className="canvas-selection-existing"
              onClick={() => revealRelated(relatedTurns)}>
              <Glyph name="tree" size={12} /> {relatedTurns.length} 个相关问题
            </button>}
          </> : <>
            <span className="canvas-legend-item"><i className="canvas-legend-line" />{workflowGraph && !showTemplate ? "工作主干" : "关系"}</span>
            <span className="canvas-legend-item"><i className="canvas-legend-dot" />知识点</span>
            <span className="canvas-legend-item"><i className="canvas-legend-chat"><Glyph name="chat" size={12} /></i>聊天入口</span>
          </>}
        </div>
        <span className="canvas-graph-instruction">点击选择 · Shift 多选 · 停留 0.5 秒创建聊天 · 右键添加上下文</span>
      </div>
      {selected && (
        <CanvasNodeEditor
          key={selected.key}
          item={selected}
          canAdd={canAdd}
          sourceSegments={canvas.sourceSegments ?? []}
          onOpenSource={onOpenSource}
          locked={mapLocked}
          onRename={(label) => updateSelected((node) => ({ ...node, label }))}
          onAdd={addBranch}
          onRemove={() => {
            setTemplateFocus(null);
            setSelectedKey(!showTemplate && selected.path.length ? canvasItemKey(editField, selected.path.slice(0, -1)) : null);
            updateSelected(() => null);
          }}
          onClose={() => { setSelectedKey(null); setTemplateFocus(null); }}
        />
      )}
      </div>
    </section>
  );
}

declare const ReactDOMClient: Pick<
  typeof import("react-dom/client"),
  "createRoot"
>;

const STORAGE_KEY = "teachme-v4";
const WORKSPACE_KEY = "teachme-v4-workspace-v2";
const ACCOUNT_CHANGE_KEY = "teachme-v4-session-change";
type Account = { id: number; username: string };
type BackendHealth = { deepseekConfigured: boolean; registrationTokenRequired: boolean };
type BackendStatus = "checking" | "unavailable" | BackendHealth;
type AccountCredentials = { username: string; password: string; registrationToken?: string };
type SessionFormat = "json" | "markdown" | "text";
type SessionSourcePosition = { start: number; end: number; unit: "utf16"; path?: string };
type SessionSegment = {
  sourceId: string;
  segmentId: string;
  text: string;
  speaker: string | null;
  timestamp: string | null;
  position: SessionSourcePosition;
};
type ParsedSession = {
  version: 1;
  title: string;
  format: SessionFormat;
  status: "ready" | "empty";
  sourceId: string;
  content: string;
  transcript: string;
  segments: SessionSegment[];
  diagnostics: string[];
};
type StudyNote = {
  id: number;
  title: string;
  content: string;
  mindMap?: MindMapNode | null;
  createdAt: string;
  updatedAt: string;
};
type NoteDraft = Pick<StudyNote, "title" | "content">;
type NoteEditor = NoteDraft & {
  id: number | null;
  mindMap: MindMapNode | null;
  mindMapModified?: boolean;
};
type OnlineAnswer =
  | { status: "pending" }
  | { status: "failed"; message: string }
  | { status: "answered"; model: string };
type DialogueSource = ParsedSession & { filename: string };
type DialogueAnalysis =
  | { status: "pending" }
  | { status: "failed"; message: string }
  | { status: "answered"; canvas: WorkspaceCanvas };
const MAX_ONLINE_QUESTION_LENGTH = 4000;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MIND_MAP_DEPTH_LIMIT = 6;
const MIND_MAP_NODE_LIMIT = 64;
const MIND_MAP_LABEL_LIMIT = 80;

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: object; account?: Account; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.account) headers["X-Expected-User-Id"] = String(options.account.id);
  const response = await fetch(`/api${path}`, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(result)) {
    const message = isRecord(result) && typeof result.error === "string"
      ? result.error
      : "服务暂时无法响应，请稍后重试。";
    throw new RequestError(message, response.status);
  }
  return result as T;
}

function requestMessage(error: unknown): string {
  return error instanceof RequestError ? error.message : "连接服务失败，请检查网络后重试。";
}

function renderSourceText(source: string, segments: SessionSegment[] | null | undefined, focusedId: string | null): React.ReactNode {
  if (!segments?.length) return source;
  const ranges = [...segments].sort((left, right) => left.position.start - right.position.start);
  const content: React.ReactNode[] = [];
  let cursor = 0;
  for (const segment of ranges) {
    const start = Math.max(cursor, Math.min(source.length, segment.position.start));
    const end = Math.max(start, Math.min(source.length, segment.position.end));
    if (start > cursor) content.push(source.slice(cursor, start));
    if (end > start) content.push(
      <mark key={segment.segmentId} id={`canvas-source-${segment.segmentId}`}
        className={segment.segmentId === focusedId ? "canvas-source-highlight is-focused" : "canvas-source-highlight"}>
        {source.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < source.length) content.push(source.slice(cursor));
  return <>{content}</>;
}

async function readImportFile(file: File): Promise<string> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("文件大小不能超过 5 MB。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    if (encoding === "utf-8" && /\.(txt|md|markdown)$/i.test(file.name)) {
      try {
        return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
      } catch {}
    }
    throw new Error("无法读取文件编码，请另存为 UTF-8 后重试。");
  }
}

function signalAccountChange(): void {
  try {
    localStorage.setItem(ACCOUNT_CHANGE_KEY, `${Date.now()}-${Math.random()}`);
  } catch {}
}

function onlineChatContext(question: Question, questions: Question[]): string {
  const { snapshot } = question;
  const edges = new Map(allEdges().map((edge) => [edge.id, edge]));
  const lines = [
    ...snapshot.anchors.map((anchor) => `选择的来源 · ${anchorLabel(anchor, questions)}`),
    ...snapshot.nodeIds.map((id) => {
      const node = getNode(id);
      return `图谱节点 · ${node.title}\n${node.description}`;
    }),
    ...EVIDENCE.filter((item) => snapshot.evidenceIds.includes(item.id))
      .map((item) => `证据 · ${item.title}\n${item.raw}`),
    ...snapshot.edgeIds.flatMap((id) => {
      const edge = edges.get(id);
      return edge ? [`关系 · ${getNode(edge.source).title} → ${getNode(edge.target).title}\n${edge.description}`] : [];
    }),
    ...snapshot.referenceIds.flatMap((id) => {
      const reference = questions.find((item) => item.id === id);
      return reference ? [`引用的问题 · ${reference.title}\n${reference.answer?.slice(0, 1500) ?? ""}`] : [];
    }),
  ];
  return Array.from(lines.join("\n\n")).slice(0, 12000).join("");
}

function AccountPanel({
  account, backend, authenticate, signOut, sessionExpired, refreshSession,
}: {
  account: Account | null;
  backend: BackendStatus;
  authenticate: (mode: "login" | "register", credentials: AccountCredentials) => Promise<void>;
  signOut: (current: Account) => Promise<void>;
  sessionExpired: (current: Account) => void;
  refreshSession: () => Promise<void>;
}): React.ReactElement {
  if (account) {
    return <StudyNotes account={account} signOut={signOut} sessionExpired={sessionExpired} />;
  }
  if (backend === "checking") return <p className="drawer-intro" role="status">正在连接学习服务…</p>;
  if (backend === "unavailable") {
    return (
      <>
        <p className="drawer-intro">暂时连不上学习服务。通过后端提供的预览地址打开页面即可使用账号和学习笔记。</p>
        <button className="quiet-button" onClick={() => void refreshSession()}>重试连接</button>
      </>
    );
  }
  return <AccountForm registrationTokenRequired={backend.registrationTokenRequired} authenticate={authenticate} />;
}

function AccountForm({ registrationTokenRequired, authenticate }: {
  registrationTokenRequired: boolean;
  authenticate: (mode: "login" | "register", credentials: AccountCredentials) => Promise<void>;
}): React.ReactElement {
  const [mode, setMode] = React.useState<"login" | "register">("login");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const registering = mode === "register";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const credentials: AccountCredentials = {
      username: String(form.get("username") || "").trim(),
      password: String(form.get("password") || ""),
    };
    if (registering && registrationTokenRequired) {
      credentials.registrationToken = String(form.get("registrationToken") || "").trim();
    }
    setBusy(true);
    setError("");
    try {
      await authenticate(mode, credentials);
    } catch (problem) {
      setError(requestMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="segmented account-switch" role="group" aria-label="账号操作">
        <button type="button" className={!registering ? "selected" : ""} aria-pressed={!registering} disabled={busy} onClick={() => { setMode("login"); setError(""); }}>登录</button>
        <button type="button" className={registering ? "selected" : ""} aria-pressed={registering} disabled={busy} onClick={() => { setMode("register"); setError(""); }}>注册</button>
      </div>
      <p className="drawer-intro">登录后可以管理个人学习笔记，也可以在聊天中使用 DeepSeek。</p>
      <form className="account-form" onSubmit={(event) => void submit(event)}>
        <label>
          用户名
          <input name="username" autoComplete="username" minLength={3} maxLength={40} required disabled={busy} />
        </label>
        <label>
          密码
          <input key={mode} name="password" type="password" autoComplete={registering ? "new-password" : "current-password"} minLength={8} maxLength={128} required disabled={busy} />
        </label>
        {registering && registrationTokenRequired && (
          <label>
            注册邀请码
            <input name="registrationToken" type="password" autoComplete="off" required disabled={busy} />
          </label>
        )}
        {error && <p className="account-error" role="alert">{error}</p>}
        <button className="accent-button" type="submit" disabled={busy}>
          {busy ? "正在提交…" : registering ? "注册账号" : "登录账号"}
        </button>
      </form>
    </>
  );
}

function countMindMapNodes(node: MindMapNode): number {
  return 1 + node.children.reduce((count, child) => count + countMindMapNodes(child), 0);
}

function trimMindMapLabels(node: MindMapNode): MindMapNode {
  return { label: node.label.trim(), children: node.children.map(trimMindMapLabels) };
}

function hasEmptyMindMapLabel(node: MindMapNode): boolean {
  return !node.label || node.children.some(hasEmptyMindMapLabel);
}

function MindMapView({ node }: { node: MindMapNode }): React.ReactElement {
  return (
    <li>
      <span className="mind-map-node">{node.label}</span>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child, index) => <MindMapView key={index} node={child} />)}
        </ul>
      )}
    </li>
  );
}

function MindMapEditorNode({ node, depth, path, canAdd, busy, onChange, onRemove }: {
  node: MindMapNode;
  depth: number;
  path: string;
  canAdd: boolean;
  busy: boolean;
  onChange: (node: MindMapNode) => void;
  onRemove?: () => void;
}): React.ReactElement {
  const topic = depth === 1 ? "中心主题" : `分支主题 ${path}`;
  const branchLimit = !canAdd || depth >= MIND_MAP_DEPTH_LIMIT;

  return (
    <li>
      <div className="mind-map-editor-row">
        <input
          aria-label={topic}
          value={node.label}
          required
          disabled={busy}
          onChange={(event) => onChange({
            ...node,
            label: Array.from(event.target.value).slice(0, MIND_MAP_LABEL_LIMIT).join(""),
          })}
        />
        <div className="mind-map-editor-actions">
          <button
            type="button"
            className="quiet-button"
            aria-label={depth === 1 ? "添加分支" : `添加子分支 ${path}`}
            title={branchLimit ? "已达到导图容量或层级上限" : undefined}
            disabled={busy || branchLimit}
            onClick={() => onChange({ ...node, children: [...node.children, { label: "新分支", children: [] }] })}
          >
            {depth === 1 ? "添加分支" : "添加子分支"}
          </button>
          {onRemove && (
            <button
              type="button"
              className="quiet-button note-delete"
              aria-label={`移除分支 ${path}`}
              title="移除此分支及其子分支"
              disabled={busy}
              onClick={onRemove}
            >
              移除
            </button>
          )}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child, index) => (
            <MindMapEditorNode
              key={index}
              node={child}
              depth={depth + 1}
              path={path ? `${path}.${index + 1}` : String(index + 1)}
              busy={busy}
              canAdd={canAdd}
              onChange={(replacement) => onChange({
                ...node,
                children: node.children.map((current, position) => position === index ? replacement : current),
              })}
              onRemove={() => onChange({
                ...node,
                children: node.children.filter((_, position) => position !== index),
              })}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function StudyNotes({ account, signOut, sessionExpired }: {
  account: Account;
  signOut: (current: Account) => Promise<void>;
  sessionExpired: (current: Account) => void;
}): React.ReactElement {
  const [notes, setNotes] = React.useState<StudyNote[] | null>(null);
  const [reload, setReload] = React.useState(0);
  const [editor, setEditor] = React.useState<NoteEditor | null>(null);
  const [deleting, setDeleting] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError("");
    void apiRequest<{ notes: StudyNote[] }>("/notes", { account, signal: request.signal })
      .then(({ notes }) => {
        if (!request.signal.aborted) setNotes(notes);
      })
      .catch((problem: unknown) => {
        if (request.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 401) sessionExpired(account);
        else setError(requestMessage(problem));
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [account, reload, sessionExpired]);

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (problem) {
      if (problem instanceof RequestError && problem.status === 401) sessionExpired(account);
      else setError(requestMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !editor.title.trim()) return;
    const { id, title, content, mindMap, mindMapModified } = editor;
    const normalizedMap = mindMap ? trimMindMapLabels(mindMap) : null;
    if (normalizedMap && hasEmptyMindMapLabel(normalizedMap)) {
      setError("请填写思维导图中的中心主题和各分支主题。");
      return;
    }
    const body = { title: title.trim(), content, ...(mindMapModified && { mindMap: normalizedMap }) };
    await perform(async () => {
      const { note } = await apiRequest<{ note: StudyNote }>(
        id === null ? "/notes" : `/notes/${id}`, {
          method: id === null ? "POST" : "PATCH",
          account,
          body,
        },
      );
      setNotes((previous) => [note, ...(previous || []).filter((item) => item.id !== note.id)]);
      setEditor(null);
    });
  }

  function changeMindMap(mindMap: MindMapNode | null) {
    setEditor((draft) => draft && { ...draft, mindMap, mindMapModified: true });
  }

  function remove(note: StudyNote) {
    void perform(async () => {
      await apiRequest(`/notes/${note.id}`, { method: "DELETE", account });
      setNotes((previous) => previous?.filter((item) => item.id !== note.id) ?? null);
      setDeleting(null);
    });
  }

  return (
    <div className="study-notes">
      <div className="study-notes-toolbar">
        <p className="study-account-name">{account.username}</p>
        <button className="quiet-button" type="button" disabled={busy} onClick={() => void perform(() => signOut(account))}>退出登录</button>
      </div>
      <div className="study-notes-toolbar">
        <span className="study-notes-label">我的笔记{notes && `（${notes.length}）`}</span>
        <button
          className="accent-button"
          type="button"
          disabled={busy || loading || notes === null || editor !== null || deleting !== null}
          onClick={() => { setError(""); setEditor({ id: null, title: "", content: "", mindMap: null }); }}
        >
          <Glyph name="plus" size={15} />新建笔记
        </button>
      </div>
      {editor && (
        <form className="account-form note-editor" onSubmit={(event) => void save(event)}>
          <h3>{editor.id === null ? "新建学习笔记" : "编辑学习笔记"}</h3>
          <label>
            笔记标题
            <input autoFocus value={editor.title} maxLength={120} required disabled={busy} onChange={(event) => setEditor({ ...editor, title: event.target.value })} />
          </label>
          <label>
            笔记内容
            <textarea value={editor.content} maxLength={20000} rows={7} disabled={busy} onChange={(event) => setEditor({ ...editor, content: event.target.value })} />
          </label>
          {editor.mindMap ? (
            <fieldset className="mind-map-editor">
              <legend>思维导图</legend>
              <p>从中心主题添加分支，保存笔记时一并保存导图。</p>
              <ul className="mind-map-tree">
                <MindMapEditorNode
                  node={editor.mindMap}
                  depth={1}
                  path=""
                  busy={busy}
                  canAdd={countMindMapNodes(editor.mindMap) < MIND_MAP_NODE_LIMIT}
                  onChange={changeMindMap}
                />
              </ul>
              <button type="button" className="quiet-button note-delete" disabled={busy} onClick={() => changeMindMap(null)}>
                移除思维导图
              </button>
            </fieldset>
          ) : (
            <button type="button" className="quiet-button add-mind-map" disabled={busy} onClick={() => changeMindMap({
              label: Array.from(editor.title.trim() || "中心主题").slice(0, MIND_MAP_LABEL_LIMIT).join(""),
              children: [],
            })}>
              <Glyph name="tree" size={15} />创建思维导图
            </button>
          )}
          <div className="study-note-actions">
            <button type="submit" className="accent-button" disabled={busy || !editor.title.trim()}>保存笔记</button>
            <button type="button" className="quiet-button" disabled={busy} onClick={() => { setEditor(null); setError(""); }}>取消编辑</button>
          </div>
        </form>
      )}
      {error && <p className="account-error" role="alert">{error}</p>}
      {loading && <p className="drawer-intro" role="status">正在加载学习笔记…</p>}
      {!loading && notes === null && (
        <button type="button" className="quiet-button" disabled={busy} onClick={() => setReload((value) => value + 1)}>重新加载笔记</button>
      )}
      {notes?.length === 0 && <p className="drawer-intro">还没有笔记。</p>}
      {notes?.map((note) => (
        <article className="study-note" key={note.id}>
          <h3>{note.title}</h3>
          {note.content && <p className="study-note-content">{note.content}</p>}
          {note.mindMap && (
            <div className="mind-map-preview" role="region" aria-label="思维导图" tabIndex={0}>
              <p><Glyph name="tree" size={14} />思维导图</p>
              <ul className="mind-map-tree"><MindMapView node={note.mindMap} /></ul>
            </div>
          )}
          {deleting === note.id ? (
            <div className="study-note-actions">
              <span>删除这条笔记？</span>
              <button type="button" className="quiet-button note-delete" disabled={busy} onClick={() => remove(note)}>确认删除</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => { setDeleting(null); setError(""); }}>取消</button>
            </div>
          ) : (
            <div className="study-note-actions">
              <button
                type="button"
                className="quiet-button"
                disabled={busy || editor !== null || deleting !== null}
                aria-label={`编辑笔记 ${note.title}`}
                onClick={() => {
                  setError("");
                  setEditor({ id: note.id, title: note.title, content: note.content, mindMap: note.mindMap ?? null });
                }}
              >
                编辑
              </button>
              <button
                type="button"
                className="quiet-button note-delete"
                disabled={busy || editor !== null || deleting !== null}
                aria-label={`删除笔记 ${note.title}`}
                onClick={() => { setError(""); setDeleting(note.id); }}
              >
                删除
              </button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}

type ChatDock = "right" | "bottom";
type PanelState = "collapsed" | "compact" | "expanded";
type JointLayout = { primary: Pane; secondary: "compact" | "collapsed" };
function isJointLayout(value: unknown): value is JointLayout {
  return (
    isRecord(value) &&
    (value.primary === "graph" || value.primary === "chat") &&
    (value.secondary === "compact" || value.secondary === "collapsed")
  );
}
function otherPane(pane: Pane): Pane {
  return pane === "graph" ? "chat" : "graph";
}
function panelState(layout: JointLayout, pane: Pane): PanelState {
  return layout.primary === pane ? "expanded" : layout.secondary;
}
function resizePanel(pane: Pane, state: PanelState): JointLayout {
  return state === "expanded"
    ? { primary: pane, secondary: "collapsed" }
    : { primary: otherPane(pane), secondary: state };
}
function legacyPanelLayout(
  pane: Pane,
  autoExpand: boolean,
  chatOpen: boolean,
): JointLayout {
  return !chatOpen || (autoExpand && pane === "graph")
    ? { primary: "graph", secondary: "collapsed" }
    : { primary: pane, secondary: "compact" };
}
type FloatingAction = {
  kind: "idle" | "context";
  anchors: Anchor[];
  point: { x: number; y: number };
};
type WorkspaceState = {
  uiVersion: 2;
  mode: ViewMode;
  topology: Topology;
  knowledgeTopology: Topology;
  treeMinimized: boolean;
  layout: JointLayout;
  pane: Pane;
  autoExpand: boolean;
  chatOpen: boolean;
  dock: ChatDock;
  focus: Anchor | null;
  selection: Anchor[];
  anchors: Anchor[];
  activeId: string;
  parentId: string | null;
  draft: string;
  chatView: "questions" | "artifacts";
  preparingRoot: boolean;
};
const uniqueAnchors = (anchors: Anchor[]): Anchor[] => [
  ...new Map(anchors.map((anchor) => [anchorKey(anchor), anchor])).values(),
];
function initialLearning(): LearningState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const value: unknown = JSON.parse(raw);
      const parsed = parseLearningState(value);
      if (parsed) return parsed;
    }
  } catch {}
  return makeSeed();
}
function readWorkspace(learning: LearningState, useStorage: boolean): WorkspaceState {
  const fallback: WorkspaceState = {
    uiVersion: 2,
    mode: "workflow",
    topology: "graph",
    knowledgeTopology: "graph",
    treeMinimized: false,
    layout: { primary: "graph", secondary: "collapsed" },
    pane: "graph",
    autoExpand: true,
    chatOpen: false,
    dock: "right",
    focus: null,
    selection: [],
    anchors: [],
    activeId: learning.questions[0]?.id || "q1",
    parentId: null,
    draft: "",
    chatView: "questions",
    preparingRoot: false,
  };
  if (!useStorage) return fallback;
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (!raw) {
      const legacy: unknown = JSON.parse(
        localStorage.getItem(STORAGE_KEY + "-workspace") || "null",
      );
      if (
        isRecord(legacy) &&
        typeof legacy.draft === "string" &&
        legacy.draft.trim() &&
        isUnknownArray(legacy.anchors) &&
        legacy.anchors.every(isAnchor)
      )
        return {
          ...fallback,
          draft: legacy.draft,
          anchors: legacy.anchors,
          parentId:
            typeof legacy.parentId === "string" &&
            learning.questions.some((q) => q.id === legacy.parentId)
              ? legacy.parentId
              : null,
          chatOpen: true,
          pane: "chat",
          layout: { primary: "chat", secondary: "compact" },
        };
      return fallback;
    }
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      value.uiVersion !== 2 ||
      (value.mode !== "workflow" && value.mode !== "knowledge") ||
      !isTopology(value.topology) ||
      (value.knowledgeTopology !== undefined &&
        !isTopology(value.knowledgeTopology)) ||
      (value.pane !== "graph" && value.pane !== "chat") ||
      typeof value.autoExpand !== "boolean" ||
      typeof value.chatOpen !== "boolean" ||
      (value.dock !== "right" && value.dock !== "bottom") ||
      !(value.focus === null || isAnchor(value.focus)) ||
      !isUnknownArray(value.selection) ||
      !value.selection.every(isAnchor) ||
      !isUnknownArray(value.anchors) ||
      !value.anchors.every(isAnchor) ||
      typeof value.activeId !== "string" ||
      !learning.questions.some((q) => q.id === value.activeId) ||
      !(
        value.parentId === null ||
        (typeof value.parentId === "string" &&
          learning.questions.some((q) => q.id === value.parentId))
      ) ||
      typeof value.draft !== "string" ||
      (value.chatView !== "questions" && value.chatView !== "artifacts") ||
      typeof value.preparingRoot !== "boolean"
    )
      return fallback;
    const valid = (anchor: Anchor) =>
      anchor.kind !== "question" ||
      learning.questions.some((q) => q.id === anchor.id);
    return {
      uiVersion: 2,
      mode: value.mode,
      topology: value.topology,
      knowledgeTopology: isTopology(value.knowledgeTopology)
        ? value.knowledgeTopology
        : "graph",
      treeMinimized: value.treeMinimized === true,
      layout: isJointLayout(value.layout)
        ? value.layout
        : legacyPanelLayout(value.pane, value.autoExpand, value.chatOpen),
      pane: value.pane,
      autoExpand: value.autoExpand,
      chatOpen: value.chatOpen,
      dock: value.dock,
      focus: value.focus,
      selection: value.selection.filter(valid),
      anchors: value.anchors.filter(valid),
      activeId: value.activeId,
      parentId: value.parentId,
      draft: value.draft,
      chatView: value.chatView,
      preparingRoot: value.preparingRoot,
    };
  } catch {
    return fallback;
  }
}

type ProjectView = Pick<WorkspaceState, "mode" | "topology" | "knowledgeTopology" | "autoExpand" | "dock" | "layout" | "treeMinimized">;

function projectViewKey(account: Account | null, id: string) {
  return `teachme-v4-view-${account?.id ?? "guest"}-${id}`;
}

function readProjectView(key: string, fallback: ProjectView): ProjectView {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (isRecord(saved) && (saved.mode === "workflow" || saved.mode === "knowledge")
        && isTopology(saved.topology) && isTopology(saved.knowledgeTopology)
        && (saved.dock === "right" || saved.dock === "bottom")
        && typeof saved.autoExpand === "boolean" && isJointLayout(saved.layout)) {
      const { mode, topology, knowledgeTopology, dock, autoExpand, layout } = saved;
      return { mode, topology, knowledgeTopology, dock, autoExpand, layout, treeMinimized: saved.treeMinimized === true };
    }
  } catch {}
  return fallback;
}

const DEFAULT_CANVAS_VIEW: ProjectView = {
  mode: "workflow", topology: "graph", knowledgeTopology: "graph",
  autoExpand: true, dock: "right", layout: { primary: "graph", secondary: "compact" }, treeMinimized: false,
};

function useProjectView(account: Account | null, canvasId: string | undefined, initial: WorkspaceState) {
  // The guest demo keeps its existing workspace record, including the draft.
  const [classicView, setClassicView] = React.useState<ProjectView>(() => {
    const { mode, topology, knowledgeTopology, dock, autoExpand, layout, treeMinimized } = initial;
    const fallback = { mode, topology, knowledgeTopology, dock, autoExpand, layout, treeMinimized };
    return account ? readProjectView(projectViewKey(account, "classic"), fallback) : fallback;
  });
  const [views, setViews] = React.useState(new Map<string, ProjectView>());
  const key = projectViewKey(account, canvasId ?? "classic");
  const saved = React.useMemo(() => canvasId ? readProjectView(key, DEFAULT_CANVAS_VIEW) : null, [key, canvasId]);
  const view = views.get(key) ?? saved ?? classicView;

  React.useEffect(() => {
    if (!canvasId && !account) return;
    try { localStorage.setItem(key, JSON.stringify(view)); } catch {}
  }, [account, canvasId, key, view]);

  function updateView(changes: Partial<ProjectView>) {
    if (!canvasId) setClassicView((current) => ({ ...current, ...changes }));
    else setViews((previous) => new Map(previous).set(key, { ...(previous.get(key) ?? view), ...changes }));
  }

  function copyView(sourceId: string, destinationId: string) {
    const sourceKey = projectViewKey(account, sourceId);
    const source = views.get(sourceKey) ?? readProjectView(sourceKey, DEFAULT_CANVAS_VIEW);
    setViews((previous) => new Map(previous).set(projectViewKey(account, destinationId), source));
  }

  function forgetView(id: string) {
    const removedKey = projectViewKey(account, id);
    setViews((previous) => {
      const next = new Map(previous);
      next.delete(removedKey);
      return next;
    });
    try { localStorage.removeItem(removedKey); } catch {}
  }

  return { view, classicView, updateView, copyView, forgetView };
}

type DisplayTheme = "dark" | "light";
type ReadingMode = "normal" | "care";
const DISPLAY_THEME_KEY = "teachme-v4-display-theme";
const READING_MODE_KEY = "teachme-v4-reading-mode";
const CLASSIC_WORKSPACE_KEY = "teachme-v4-classic-workspace";

function readDisplayPreference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function App(): React.ReactElement {
  const [theme, setTheme] = React.useState<DisplayTheme>(() =>
    readDisplayPreference(DISPLAY_THEME_KEY) === "light" ? "light" : "dark",
  );
  const [readingMode, setReadingMode] = React.useState<ReadingMode>(() =>
    readDisplayPreference(READING_MODE_KEY) === "care" ? "care" : "normal",
  );
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      "content", theme === "light" ? "#f3f2ee" : "#0f1013",
    );
    try {
      localStorage.setItem(DISPLAY_THEME_KEY, theme);
      localStorage.setItem(READING_MODE_KEY, readingMode);
    } catch {}
  }, [theme, readingMode]);
  const [account, setAccount] = React.useState<Account | null>(null);
  const [backend, setBackend] = React.useState<BackendStatus>("checking");
  const [showAccountOnMount, setShowAccountOnMount] = React.useState(false);
  const refreshVersion = React.useRef(0);

  const refreshSession = React.useCallback(async () => {
    const version = ++refreshVersion.current;
    if (!/^https?:$/.test(location.protocol)) {
      setBackend("unavailable");
      return;
    }
    try {
      const [health, session] = await Promise.all([
        apiRequest<BackendHealth>("/health"),
        apiRequest<{ user: Account | null }>("/auth/me"),
      ]);
      if (version === refreshVersion.current) {
        setBackend(health);
        setAccount(session.user);
      }
    } catch {
      if (version === refreshVersion.current) setBackend("unavailable");
    }
  }, []);

  React.useEffect(() => {
    void refreshSession();
    const onSessionChange = (event: StorageEvent) => {
      if (event.key === ACCOUNT_CHANGE_KEY) void refreshSession();
    };
    window.addEventListener("storage", onSessionChange);
    return () => window.removeEventListener("storage", onSessionChange);
  }, [refreshSession]);

  const changeAccount = React.useCallback((user: Account | null, announce: boolean) => {
    refreshVersion.current++;
    setShowAccountOnMount(true);
    setAccount(user);
    if (announce) signalAccountChange();
  }, []);

  async function authenticate(mode: "login" | "register", credentials: AccountCredentials) {
    const { user } = await apiRequest<{ user: Account }>(`/auth/${mode}`, {
      method: "POST",
      body: credentials,
    });
    changeAccount(user, true);
  }

  async function signOut(current: Account) {
    await apiRequest("/auth/logout", { method: "POST", account: current });
    changeAccount(null, true);
  }

  const accountId = account?.id;
  const sessionExpired = React.useCallback((current: Account) => {
    if (accountId === current.id) changeAccount(null, false);
    void refreshSession();
  }, [accountId, changeAccount, refreshSession]);

  return (
    <StudyWorkspace
      key={account?.id ?? "guest"}
      account={account}
      backend={backend}
      startWithAccountOpen={showAccountOnMount}
      authenticate={authenticate}
      signOut={signOut}
      sessionExpired={sessionExpired}
      refreshSession={refreshSession}
      theme={theme}
      readingMode={readingMode}
      onToggleTheme={() => setTheme((value) => value === "dark" ? "light" : "dark")}
      onToggleReadingMode={() => setReadingMode((value) => value === "normal" ? "care" : "normal")}
    />
  );
}

function StudyWorkspace({
  account, backend, startWithAccountOpen, authenticate, signOut, sessionExpired, refreshSession,
  theme, readingMode, onToggleTheme, onToggleReadingMode,
}: {
  account: Account | null;
  backend: BackendStatus;
  startWithAccountOpen: boolean;
  authenticate: (mode: "login" | "register", credentials: AccountCredentials) => Promise<void>;
  signOut: (current: Account) => Promise<void>;
  sessionExpired: (current: Account) => void;
  refreshSession: () => Promise<void>;
  theme: DisplayTheme;
  readingMode: ReadingMode;
  onToggleTheme: () => void;
  onToggleReadingMode: () => void;
}): React.ReactElement {
  const [learning, setLearning] =
    React.useState<LearningState>(() => account ? makeSeed() : initialLearning());
  const deepSeekReady = typeof backend === "object" && backend.deepseekConfigured;
  const canvasLibrary = useCanvasLibrary(account, sessionExpired, deepSeekReady);
  const [standaloneClassic, setStandaloneClassic] = React.useState(() => {
    try {
      return sessionStorage.getItem(CLASSIC_WORKSPACE_KEY) === "open";
    } catch {
      return false;
    }
  });
  const [editingDemo, setEditingDemo] = React.useState(false);
  const selectedDemo = !standaloneClassic && !!canvasLibrary.activeCanvas?.isDemo;
  const classicWorkspace = standaloneClassic || (selectedDemo && !editingDemo);
  const activeCanvas = classicWorkspace ? undefined : canvasLibrary.activeCanvas;
  const workspaceReady = classicWorkspace || !!activeCanvas;
  const [showTranscript, setShowTranscript] = React.useState(false);
  const [showAnalysis, setShowAnalysis] = React.useState(false);
  React.useLayoutEffect(() => {
    setShowTranscript(false);
    setShowAnalysis(false);
  }, [activeCanvas?.id]);
  const canUseCanvasModel = !!account && deepSeekReady;
  const chatCount = classicWorkspace ? learning.trees.length : activeCanvas?.turns?.length ?? 0;
  const canvasChat = canvasLibrary.chatStatus;
  const [canvasTurnToShow, setCanvasTurnToShow] = React.useState<{ canvasId: string; id: string }>();
  const [selectedCanvasAnchorRefs, setSelectedCanvasAnchorRefs] = React.useState<string[]>([]);
  const [canvasChatFocusRequest, requestCanvasChatFocus] = React.useState(0);
  const [canvasPanelTab, setCanvasPanelTab] = React.useState<"chat" | "learning">("chat");
  const [canvasSnapshotToShow, setCanvasSnapshotToShow] = React.useState("");
  const [canvasToDelete, setCanvasToDelete] = React.useState<WorkspaceCanvas | null>(null);
  const sidebar = useProjectSidebar();
  React.useEffect(() => {
    setCanvasPanelTab("chat"); setCanvasSnapshotToShow(""); setSelectedCanvasAnchorRefs([]);
  }, [activeCanvas?.id]);
  const learningRequest = React.useCallback(async (
    path: string,
    options: { method?: string; body?: object; signal?: AbortSignal } = {},
  ): Promise<Record<string, unknown>> => {
    try {
      return await apiRequest<Record<string, unknown>>(path, { ...options, account: account ?? undefined });
    } catch (error) {
      if (account && error instanceof RequestError && error.status === 401) sessionExpired(account);
      throw error;
    }
  }, [account, sessionExpired]);
  const learningRef = React.useRef(learning);
  React.useLayoutEffect(() => {
    learningRef.current = learning;
  }, [learning]);
  const importInputRef = React.useRef<HTMLInputElement>(null);
  const markdownInputRef = React.useRef<HTMLInputElement>(null);
  const [importing, setImporting] = React.useState(false);
  const [importError, setImportError] = React.useState("");
  const [dialogueSource, setDialogueSource] = React.useState<DialogueSource | null>(null);
  const [markdownCanvasImport, setMarkdownCanvasImport] = React.useState(false);
  const [dialogueAnalysis, setDialogueAnalysis] = React.useState<DialogueAnalysis | null>(null);
  const [sourceSegmentToReveal, setSourceSegmentToReveal] = React.useState<string | null>(null);
  const [drawer, setDrawer] = React.useState<
    "sources" | "context" | "guide" | "account" | "dialogue" | "new-canvas" | "delete-canvas" | null
  >(startWithAccountOpen ? "account" : null);
  const dialogueRequest = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => dialogueRequest.current?.abort(), []);
  React.useEffect(() => {
    if (drawer !== "sources" || !sourceSegmentToReveal) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`canvas-source-${sourceSegmentToReveal}`)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [drawer, activeCanvas?.id, sourceSegmentToReveal]);
  const [initial] = React.useState(() => readWorkspace(learning, !account));
  const { view, classicView, updateView, copyView, forgetView } = useProjectView(account, activeCanvas?.id, initial);
  const { mode, topology, knowledgeTopology, layout, dock, autoExpand, treeMinimized } = view;
  const activeTopology = mode === "workflow" ? topology : knowledgeTopology;
  const pane = layout.primary;
  const graphState = panelState(layout, "graph");
  const chatState = panelState(layout, "chat");
  const graphCollapsed = graphState === "collapsed";
  const chatCollapsed = chatState === "collapsed";
  const chatOpen = !chatCollapsed;
  const [focus, setFocus] = React.useState(initial.focus);
  const [selection, setSelection] = React.useState(initial.selection);
  const [anchors, setAnchors] = React.useState(initial.anchors);
  const [activeId, setActiveId] = React.useState(initial.activeId);
  const [parentId, setParentId] = React.useState(initial.parentId);
  const [draft, setDraft] = React.useState(initial.draft);
  const [chatView, setChatView] = React.useState(initial.chatView);
  const [preparingRoot, setPreparingRoot] = React.useState(
    initial.preparingRoot,
  );
  const [floating, setFloating] = React.useState<FloatingAction | null>(null);
  const [treeMenu, setTreeMenu] = React.useState(false);
  const [contextExpanded, setContextExpanded] = React.useState(false);
  const [evidenceId, setEvidenceId] = React.useState<string | null>(null);
  const [snapshotView, setSnapshotView] = React.useState<
    "draft" | "saved" | "selection"
  >("draft");
  const [inspectionSnapshot, setInspectionSnapshot] =
    React.useState<ContextSnapshot | null>(null);
  const [artifactPreview, setArtifactPreview] = React.useState<Extract<
    Anchor,
    { kind: "artifact" }
  > | null>(null);
  const [toast, setToast] = React.useState("");
  const [storageAvailable, setStorageAvailable] = React.useState(true);
  const [onlineAnswers, setOnlineAnswers] = React.useState<Record<string, OnlineAnswer>>({});
  const onlineRequests = React.useRef(new Map<string, AbortController>());
  const graphRef = React.useRef<HTMLElement>(null);
  const treeViewportRef = React.useRef<HTMLDivElement>(null);
  const treeToggleRef = React.useRef<HTMLButtonElement>(null);
  const restoreTreeToggleFocus = React.useRef(false);
  React.useLayoutEffect(() => {
    if (restoreTreeToggleFocus.current) {
      treeToggleRef.current?.focus({ preventScroll: true });
      restoreTreeToggleFocus.current = false;
    }
  }, [treeMinimized]);
  const floatingRef = React.useRef<HTMLDivElement>(null);
  const dialogRef = React.useRef<HTMLElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const [inputFocusRequest, requestInputFocus] = React.useState(0);
  React.useLayoutEffect(() => {
    if (inputFocusRequest > 0) inputRef.current?.focus({ preventScroll: true });
  }, [inputFocusRequest]);
  const idleTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const paneTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const questions = learning.questions;
  const active = questions.find((q) => q.id === activeId) || questions[0];
  const onlineAnswer = active ? onlineAnswers[active.id] : undefined;
  const activeTree = learning.trees.find((tree) => tree.id === active?.treeId);
  const treeQuestions = questions.filter((q) => q.treeId === activeTree?.id);
  const ancestors = branchAncestors(questions, active?.id || null);
  const snapshot = buildSnapshot({
    anchors,
    questions,
    parentId,
    topology,
    knowledgeTopology,
  });
  const shownSnapshot =
    snapshotView === "selection" && inspectionSnapshot
      ? inspectionSnapshot
      : snapshotView === "saved" && active
        ? active.snapshot
        : snapshot;
  const artifactCount = preparingRoot
    ? 0
    : treeQuestions.reduce((total, q) => total + q.artifactIds.length, 0);

  React.useLayoutEffect(() => {
    if (treeMinimized || chatCollapsed || chatView !== "questions" || preparingRoot) return;
    const viewport = treeViewportRef.current;
    if (!viewport) return;
    const card = Array.from(
      viewport.querySelectorAll<HTMLElement>("[data-question]"),
    ).find((element) => element.dataset.question === activeId);
    if (!card || viewport.clientWidth === 0) return;
    const bounds = viewport.getBoundingClientRect(),
      target = card.getBoundingClientRect();
    if (target.left < bounds.left + 10)
      viewport.scrollLeft += target.left - bounds.left - 10;
    else if (target.right > bounds.right - 10 && target.width < bounds.width - 16)
      viewport.scrollLeft += target.right - bounds.right + 10;
    if (target.bottom > bounds.bottom - 8)
      viewport.scrollTop += target.bottom - bounds.bottom + 8;
    else if (target.top < bounds.top + 8)
      viewport.scrollTop += target.top - bounds.top - 8;
  }, [
    activeId,
    chatView,
    preparingRoot,
    treeMinimized,
    chatCollapsed,
    treeQuestions.length,
  ]);

  React.useEffect(() => {
    if (account) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(learning));
    } catch {
      setStorageAvailable(false);
    }
  }, [learning, account]);
  React.useEffect(() => {
    if (account) return;
    const workspace: WorkspaceState = {
      uiVersion: 2,
      ...classicView,
      pane: classicView.layout.primary,
      chatOpen: panelState(classicView.layout, "chat") !== "collapsed",
      focus,
      selection,
      anchors,
      activeId,
      parentId,
      draft,
      chatView,
      preparingRoot,
    };
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace));
    } catch {
      setStorageAvailable(false);
    }
  }, [
    account,
    classicView,
    focus,
    selection,
    anchors,
    activeId,
    parentId,
    draft,
    chatView,
    preparingRoot,
  ]);
  React.useEffect(
    () => () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
      if (paneTimer.current) clearTimeout(paneTimer.current);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      for (const request of onlineRequests.current.values()) request.abort();
    },
    [],
  );
  React.useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFloating(null);
        setTreeMenu(false);
        setDrawer(null);
        cancelIdle();
      }
    };
    const outside = (event: PointerEvent) => {
      if (
        floatingRef.current &&
        !floatingRef.current.contains(
          event.target instanceof Node ? event.target : null,
        )
      )
        setFloating(null);
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerdown", outside);
    };
  }, []);
  React.useEffect(() => {
    if (!drawer) return;
    const previous = document.activeElement,
      element = dialogRef.current;
    element?.querySelector<HTMLButtonElement>("button")?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !element) return;
      const controls = element.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"]',
      );
      const first = controls[0],
        last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", trap);
    return () => {
      document.removeEventListener("keydown", trap);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [drawer]);

  function notify(message: string) {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2800);
  }
  function cancelIdle() {
    if (idleTimer.current) clearTimeout(idleTimer.current);
  }
  function cancelPaneTimer() {
    if (paneTimer.current) clearTimeout(paneTimer.current);
    paneTimer.current = null;
  }
  function revealPane(next: Pane) {
    cancelPaneTimer();
    if (layout.primary !== next) updateView({ layout: { primary: next, secondary: "compact" } });
  }
  function setPanelState(target: Pane, state: PanelState) {
    cancelPaneTimer();
    cancelIdle();
    setFloating(null);
    setTreeMenu(false);
    updateView({ autoExpand: false, layout: resizePanel(target, state) });
  }
  function restorePane(target: Pane) {
    cancelPaneTimer();
    cancelIdle();
    setFloating(null);
    updateView({ autoExpand: false, layout: { primary: target, secondary: "compact" } });
  }
  function expand(next: Pane) {
    if (autoExpand && layout.secondary === "compact") revealPane(next);
  }
  // Wait for real pointer movement. Dismissing a popover can expose a pane
  // under a stationary cursor without a new React pointer-enter event.
  function hoverPane(next: Pane, event: React.PointerEvent) {
    if (
      paneTimer.current || pane === next || event.buttons || event.pointerType === "touch" ||
      (event.target instanceof Element && event.target.closest(".graph-chat-marker")) ||
      !autoExpand ||
      layout.secondary !== "compact" ||
      floating ||
      document.activeElement instanceof HTMLTextAreaElement
    )
      return;
    paneTimer.current = setTimeout(() => {
      paneTimer.current = null;
      updateView({ layout: { primary: next, secondary: "compact" } });
    }, 650);
  }
  function scheduleSelection(
    anchors: Anchor[],
    point: { x: number; y: number },
  ) {
    cancelIdle();
    if (!anchors.length) return;
    idleTimer.current = setTimeout(
      () => setFloating({ kind: "idle", anchors: [...anchors], point }),
      500,
    );
  }
  function browse(
    anchor: Anchor,
    additive = false,
    point = { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  ) {
    const next = additive
      ? selection.some((a) => anchorKey(a) === anchorKey(anchor))
        ? selection.filter((a) => anchorKey(a) !== anchorKey(anchor))
        : [...selection, anchor]
      : [anchor];
    setSelection(next);
    setFocus(
      next.find((item) => anchorKey(item) === anchorKey(anchor)) ||
        next[next.length - 1] ||
        null,
    );
    setFloating(null);
    scheduleSelection(next, point);
  }
  function clearSelection() {
    cancelIdle();
    setSelection([]);
    setFocus(null);
    setFloating(null);
  }
  function graphPointerMove(event: React.PointerEvent<HTMLElement>) {
    if (
      !selection.length ||
      event.buttons !== 0 ||
      floatingRef.current?.contains(
        event.target instanceof Node ? event.target : null,
      )
    )
      return;
    if (floating) return;
    setFloating(null);
    scheduleSelection(selection, { x: event.clientX, y: event.clientY });
  }
  function showContextMenu(
    anchor: Anchor,
    point: { x: number; y: number },
    origin: "graph" | "other" = "other",
  ) {
    cancelIdle();
    cancelPaneTimer();
    let targets = [anchor];
    if (origin === "graph") {
      if (selection.some((item) => anchorKey(item) === anchorKey(anchor)))
        targets = selection;
      else {
        setSelection([anchor]);
        setFocus(anchor);
      }
    }
    setFloating({ kind: "context", anchors: targets, point });
  }
  function contextEvent(event: React.MouseEvent, anchor: Anchor) {
    event.preventDefault();
    event.stopPropagation();
    showContextMenu(anchor, { x: event.clientX, y: event.clientY });
  }
  function addContext(items: Anchor[]) {
    setAnchors((previous) => uniqueAnchors([...previous, ...items]));
    revealPane("chat");
    setContextExpanded(true);
    setFloating(null);
    cancelIdle();
    notify(`已加入 ${items.length} 项上下文`);
  }
  function createChat(items: Anchor[]) {
    if (!items.length) return;
    setAnchors(uniqueAnchors(items));
    setParentId(null);
    setPreparingRoot(true);
    setChatView("questions");
    revealPane("chat");
    setFloating(null);
    setArtifactPreview(null);
    cancelIdle();
    requestInputFocus((value) => value + 1);
  }
  function openQuestion(id: string) {
    if (!questions.some((q) => q.id === id)) return;
    setActiveId(id);
    setChatView("questions");
    setPreparingRoot(false);
    revealPane("chat");
    setTreeMenu(false);
    setFloating(null);
    setArtifactPreview(null);
    cancelIdle();
  }
  function selectTreeQuestion(id: string) {
    if (!questions.some((question) => question.id === id)) return;
    openQuestion(id);
    setParentId(id);
  }
  function continueFrom(question: Question) {
    setActiveId(question.id);
    setParentId(question.id);
    setAnchors((previous) =>
      uniqueAnchors([...question.snapshot.anchors, ...previous]),
    );
    setChatView("questions");
    setPreparingRoot(false);
    revealPane("chat");
    setFloating(null);
    cancelIdle();
    requestInputFocus((value) => value + 1);
  }
  async function answerWithDeepSeek(question: Question) {
    if (!account || onlineRequests.current.has(question.id)) return;
    const request = new AbortController();
    onlineRequests.current.set(question.id, request);
    setOnlineAnswers((previous) => ({ ...previous, [question.id]: { status: "pending" } }));
    try {
      const currentQuestions = learningRef.current.questions;
      const history = branchAncestors(currentQuestions, question.parentId).slice(-6).flatMap((item) => [
        { role: "user", content: Array.from(item.title).slice(0, MAX_ONLINE_QUESTION_LENGTH).join("") },
        ...(item.answer ? [{ role: "assistant", content: Array.from(item.answer).slice(0, MAX_ONLINE_QUESTION_LENGTH).join("") }] : []),
      ]);
      const { answer, model } = await apiRequest<{ answer: string; model: string }>("/chat", {
        method: "POST",
        account,
        signal: request.signal,
        body: { question: question.title, context: onlineChatContext(question, currentQuestions), history },
      });
      if (request.signal.aborted) return;
      if (typeof answer !== "string" || !answer.trim() || typeof model !== "string") {
        throw new RequestError("DeepSeek 返回了空回答，请重试。", 502);
      }
      setLearning((previous) => ({
        ...previous,
        questions: previous.questions.map((item) => item.id === question.id ? { ...item, answer } : item),
      }));
      setOnlineAnswers((previous) => ({ ...previous, [question.id]: { status: "answered", model } }));
    } catch (problem) {
      if (request.signal.aborted) return;
      if (problem instanceof RequestError && problem.status === 401) {
        sessionExpired(account);
      } else {
        const message = requestMessage(problem);
        setOnlineAnswers((previous) => ({ ...previous, [question.id]: { status: "failed", message } }));
      }
    } finally {
      onlineRequests.current.delete(question.id);
    }
  }
  function submit() {
    const title = draft.trim();
    if (!title || (!account && !anchors.length && !parentId)) return;
    if (account && title.length > MAX_ONLINE_QUESTION_LENGTH) return;
    const parent = questions.find((q) => q.id === parentId);
    const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      treeId = parent?.treeId || `t-${id}`;
    const question: Question = {
      id,
      treeId,
      parentId: parent?.id || null,
      title,
      answer: demoAnswer(title, snapshot),
      snapshot,
      createdAt: new Date().toISOString(),
      artifactIds: [],
    };
    setLearning((previous) => ({
      ...previous,
      questions: [...previous.questions, question],
      trees: parent
        ? previous.trees
        : [...previous.trees, { id: treeId, title }],
    }));
    setActiveId(id);
    setParentId(id);
    setDraft("");
    setPreparingRoot(false);
    setChatView("questions");
    revealPane("chat");
    setArtifactPreview(null);
    notify(parent ? "已创建子问题" : "已创建聊天，各来源共用同一个入口");
    if (account && !question.answer) void answerWithDeepSeek(question);
  }
  function setActiveTopology(value: Topology) {
    setShowTranscript(false);
    updateView(mode === "workflow" ? { topology: value } : { knowledgeTopology: value });
    setFloating(null);
    cancelIdle();
  }
  function setChatDock(value: ChatDock) {
    updateView({ dock: value });
    cancelIdle();
    setFloating(null);
  }
  function artifactAsk(question: Question, anchor: Anchor) {
    continueFrom(question);
    setAnchors((previous) => uniqueAnchors([...previous, anchor]));
    setDraft(
      anchor.kind === "artifact"
        ? "结合当前实验状态，解释为什么会得到这个结果。"
        : "结合这张对照卡，解释两个机制分别解决什么问题。",
    );
    setContextExpanded(true);
  }
  function visitAnchor(anchor: Anchor) {
    if (anchor.kind === "question") {
      openQuestion(anchor.id);
      return;
    }
    if (anchor.kind === "artifact") {
      const source = questions.find((q) => q.artifactIds.includes(anchor.id));
      if (source) setActiveId(source.id);
      setArtifactPreview(anchor);
      setChatView("artifacts");
      setPreparingRoot(false);
      revealPane("chat");
      return;
    }
    if (
      anchor.kind === "node" &&
      getNode(anchor.id).kind === "work" &&
      !workflowIds(topology).some((id) => id === anchor.id)
    )
      updateView({ topology: anchor.id === "w8" ? "tree" : "graph" });
    const sourceEdge =
      anchor.kind === "edge"
        ? allEdges().find((edge) => edge.id === anchor.id)
        : undefined;
    if (sourceEdge?.kind === "knowledge") {
      const visibleKnowledgeTopology = (
        ["graph", "tree", "sequence"] satisfies Topology[]
      ).find((candidate) =>
        knowledgeEdgesFor(candidate).some((edge) => edge.id === sourceEdge.id),
      );
      updateView({ mode: "knowledge", knowledgeTopology: visibleKnowledgeTopology ?? knowledgeTopology });
    }
    if (
      anchor.kind === "edge" &&
      sourceEdge?.kind !== "knowledge" &&
      !graphEdges(topology).some((edge) => edge.id === anchor.id) &&
      !attachmentEdges().some((edge) => edge.id === anchor.id)
    ) {
      const visibleTopology = (
        ["graph", "tree", "sequence"] satisfies Topology[]
      ).find((candidate) =>
        graphEdges(candidate).some((edge) => edge.id === anchor.id),
      );
      if (visibleTopology) updateView({ topology: visibleTopology });
    }
    setFocus(anchor);
    setSelection([anchor]);
    revealPane("graph");
    setFloating(null);
    cancelIdle();
  }
  async function importLearningFile(
    event: React.ChangeEvent<HTMLInputElement>,
    analyzeMarkdown = false,
  ) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setImportError("");
    setImporting(true);
    try {
      if (analyzeMarkdown && !/\.(md|markdown)$/i.test(file.name)) {
        throw new Error("请选择 .md 或 .markdown 会话文件。");
      }
      const source = await readImportFile(file);
      if (/\.json$/i.test(file.name)) {
        const value: unknown = JSON.parse(source);
        if (isRecord(value) && value.format === "teachme-canvas-v1") {
          if (!isRecord(value.canvas)) throw new Error("画布备份文件格式无效。");
          const canvas = await canvasLibrary.restore(value.canvas);
          if (!canvas) return;
          openWorkspaceCanvas(canvas);
          notify("已恢复画布和对话");
          return;
        }
        const incoming = parseLearningImport(value);
        if (incoming) {
          const result = mergeLearningImport(learningRef.current, incoming);
          learningRef.current = result.state;
          setLearning(result.state);
          switchClassicWorkspace(true);
          setDrawer(null);
          notify(
            result.addedQuestions
              ? `已导入 ${result.addedTrees} 棵对话树、${result.addedQuestions} 条对话`
              : "这些记录已存在，没有重复导入",
          );
          return;
        }
        if (isRecord(value) && value.version === 4 && "trees" in value && "questions" in value) {
          throw new Error("学习记录文件格式或引用关系无效。");
        }
      }
      const format: SessionFormat = /\.json$/i.test(file.name) ? "json"
        : /\.(md|markdown)$/i.test(file.name) ? "markdown"
          : /\.txt$/i.test(file.name) ? "text"
            : (() => { throw new Error("请选择 JSON、TXT 或 Markdown 对话文件。"); })();
      const { session } = await apiRequest<{ session: ParsedSession }>("/session/parse", {
        method: "POST",
        account: account ?? undefined,
        body: { format, filename: file.name, content: source },
      });
      const dialogue: DialogueSource = { ...session, filename: file.name };
      dialogueRequest.current?.abort();
      dialogueRequest.current = null;
      setDialogueSource(dialogue);
      setMarkdownCanvasImport(analyzeMarkdown);
      setDialogueAnalysis(null);
      setImportError(session.status === "empty" ? session.diagnostics[0] || "文件没有可分析的对话内容。" : "");
      setDrawer("dialogue");
      if (analyzeMarkdown && session.status === "ready") void analyzeImportedDialogue(dialogue);
    } catch (error) {
      if (account && error instanceof RequestError && error.status === 401) {
        sessionExpired(account);
        return;
      }
      const message =
        error instanceof SyntaxError
          ? "文件不是有效的 JSON。"
          : error instanceof Error
            ? error.message
            : "无法读取这个文件。";
      setImportError(`导入失败：${message}`);
    } finally {
      setImporting(false);
    }
  }
  async function analyzeImportedDialogue(source = dialogueSource) {
    if (!account || !source || dialogueRequest.current || !deepSeekReady) return;
    const request = new AbortController();
    dialogueRequest.current = request;
    setDialogueAnalysis({ status: "pending" });
    try {
      const { canvas } = await apiRequest<{ canvas: WorkspaceCanvas; model: string }>("/canvases/analyze", {
        method: "POST",
        account,
        signal: request.signal,
        body: { title: source.title, content: source.content, format: source.format, filename: source.filename },
      });
      if (request.signal.aborted) return;
      setDialogueAnalysis({ status: "answered", canvas });
      openWorkspaceCanvas(canvas);
    } catch (error) {
      if (request.signal.aborted) return;
      if (error instanceof RequestError && error.status === 401) sessionExpired(account);
      else setDialogueAnalysis({ status: "failed", message: requestMessage(error) });
    } finally {
      if (dialogueRequest.current === request) dialogueRequest.current = null;
    }
  }
  function revealCanvasSource(segmentId: string) {
    if (segmentId.startsWith("turn_")) {
      const id = segmentId.slice(5);
      if (activeCanvas?.turns?.some((turn) => turn.id === id)) {
        setCanvasPanelTab("chat");
        setCanvasTurnToShow({ canvasId: activeCanvas.id, id });
      }
      return;
    }
    setSourceSegmentToReveal(segmentId);
    setDrawer("sources");
  }
  async function createBlankCanvas() {
    const canvas = await canvasLibrary.create();
    if (canvas) openWorkspaceCanvas(canvas);
  }

  function openCanvasCreation() {
    setImportError("");
    canvasLibrary.setCreateError("");
    openFromSidebar("new-canvas");
  }

  function chooseMarkdownCanvasFile() {
    if (!account) {
      setDrawer("account");
      return;
    }
    setImportError("");
    markdownInputRef.current?.click();
  }
  function switchClassicWorkspace(open: boolean) {
    cancelPaneTimer();
    cancelIdle();
    setStandaloneClassic(open);
    setEditingDemo(false);
    try {
      if (open) sessionStorage.setItem(CLASSIC_WORKSPACE_KEY, "open");
      else sessionStorage.removeItem(CLASSIC_WORKSPACE_KEY);
    } catch {}
    setFloating(null);
    setTreeMenu(false);
    setDrawer(null);
  }

  function openWorkspaceCanvas(canvas: WorkspaceCanvas) {
    switchClassicWorkspace(false);
    sidebar.dismiss();
    canvasLibrary.show(canvas);
  }

  function selectWorkspaceCanvas(id: string) {
    if (standaloneClassic) switchClassicWorkspace(false);
    if (id !== canvasLibrary.activeId) setEditingDemo(false);
    cancelPaneTimer();
    cancelIdle();
    sidebar.dismiss();
    canvasLibrary.select(id);
    setFloating(null);
    setTreeMenu(false);
  }

  async function copyWorkspaceCanvas(id: string) {
    const canvas = await canvasLibrary.copy(id);
    if (canvas) {
      copyView(id, canvas.id);
      openWorkspaceCanvas(canvas);
      notify("已创建画布副本");
    }
  }

  async function restoreDemoCanvas() {
    const canvas = await canvasLibrary.openDemo(true);
    if (canvas) {
      switchClassicWorkspace(false);
      sidebar.dismiss();
      notify("已恢复 Demo 画布");
    }
  }

  function requestCanvasDeletion(id: string) {
    const canvas = canvasLibrary.canvases.find((item) => item.id === id);
    if (!canvas) return;
    canvasLibrary.setOperationError("");
    setCanvasToDelete(canvas);
    openFromSidebar("delete-canvas");
  }

  async function confirmCanvasDeletion() {
    if (!canvasToDelete || !(await canvasLibrary.remove(canvasToDelete.id))) return;
    setDrawer((current) => current === "delete-canvas" ? null : current);
    forgetView(canvasToDelete.id);
    setCanvasToDelete(null);
    notify("画布已删除");
  }
  function exportState() {
    if (!workspaceReady) return;
    const data = activeCanvas ? {
      application: "用以致学 V4",
      format: "teachme-canvas-v1",
      exportedAt: new Date().toISOString(),
      canvas: activeCanvas,
    } : {
      application: "用以致学 V4",
      synthetic: true,
      exportedAt: new Date().toISOString(),
      ...learning,
      currentDraft: { text: draft, parentId, snapshot },
      graph: {
        nodes: GRAPH_NODES,
        edges: allEdges(),
        edgesByTopology: {
          sequence: graphEdges("sequence"),
          tree: graphEdges("tree"),
          graph: graphEdges("graph"),
        },
        knowledgeEdgesByTopology: {
          sequence: knowledgeEdgesFor("sequence"),
          tree: knowledgeEdgesFor("tree"),
          graph: knowledgeEdgesFor("graph"),
        },
      },
      evidence: EVIDENCE,
    };
    const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      ),
      element = document.createElement("a");
    element.href = url;
    element.download = activeCanvas ? "teachme-v4-canvas.json" : "teachme-v4-explorations.json";
    element.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(activeCanvas ? "已导出当前画布和对话" : "已导出聊天树与上下文快照");
  }
  function renderTree(parent: string | null): React.ReactNode {
    return (
      <div className="q-level">
        {treeQuestions
          .filter((q) => q.parentId === parent)
          .map((question) => (
            <div className="q-branch" key={question.id}>
              <button
                className={`q-node ${question.id === active?.id ? "is-current" : ""} ${ancestors.some((q) => q.id === question.id) ? "is-ancestor" : ""}`}
                data-question={question.id}
                onClick={() => selectTreeQuestion(question.id)}
                onContextMenu={(event) =>
                  contextEvent(event, { kind: "question", id: question.id })
                }
              >
                <span className="q-identifier">
                  {question.id.startsWith("q-")
                    ? "Q"
                    : question.id.toUpperCase()}
                </span>
                <span>{question.title}</span>
                {question.snapshot.referenceIds.length > 0 && (
                  <Glyph name="link" size={12} />
                )}
              </button>
              {renderTree(question.id)}
            </div>
          ))}
      </div>
    );
  }
  function evidenceButton(id: string): React.ReactNode {
    const evidence = EVIDENCE.find((e) => e.id === id);
    return (
      <button
        className="evidence-pill"
        key={id}
        onClick={() => {
          setEvidenceId(id);
          setDrawer("sources");
        }}
      >
        {id}
        <span>{evidence?.title}</span>
      </button>
    );
  }
  const floatingWidth = 250;
  const floatingStyle = floating
    ? {
        left: Math.max(
          12,
          Math.min(
            window.innerWidth - floatingWidth - 12,
            floating.point.x + 12,
          ),
        ),
        top: Math.max(
          12,
          Math.min(window.innerHeight - 260, floating.point.y + 14),
        ),
      }
    : undefined;
  const menuQuestion =
    floating?.anchors.length === 1 && floating.anchors[0]?.kind === "question"
      ? questions.find((q) => q.id === floating.anchors[0]?.id)
      : undefined;
  const attachedQuestions = selection.length
    ? questions.filter((q) =>
        q.snapshot.anchors.some((a) =>
          selection.some((s) => anchorKey(s) === anchorKey(a)),
        ),
      )
    : [];
  const selectedParent = questions.find((q) => q.id === parentId);
  const onlineReady = typeof backend === "object" && backend.deepseekConfigured;

  const composer = (
    <div className="chat-composer" aria-label="聊天输入与上下文选择器">
      <div className="composer-context-header">
        <button
          className={`context-selector ${contextExpanded ? "is-open" : ""}`}
          aria-expanded={contextExpanded}
          onClick={() => setContextExpanded((value) => !value)}
        >
          <Glyph name="link" size={14} />
          <b>上下文</b>
          <span>{anchors.length}</span>
          <Glyph name="chevron" size={13} />
        </button>
        <button
          className="inspect-context"
          onClick={() => {
            setSnapshotView("draft");
            setDrawer("context");
          }}
        >
          {snapshot.nodeIds.length} 节点 · {snapshot.evidenceIds.length} 证据
        </button>
        <div className="compose-mode-switch">
          <button
            className={parentId === null ? "selected" : ""}
            onClick={() => {
              setParentId(null);
              setPreparingRoot(true);
            }}
          >
            新聊天
          </button>
          <button
            className={parentId !== null ? "selected" : ""}
            disabled={!active}
            onClick={() => {
              if (active) continueFrom(active);
            }}
          >
            追问
          </button>
        </div>
      </div>
      {contextExpanded && (
        <div className="context-selector-body">
          {anchors.map((anchor) => (
            <div
              className={`context-chip kind-${anchor.kind}`}
              key={anchorKey(anchor)}
              onContextMenu={(event) => contextEvent(event, anchor)}
            >
              <button
                title={anchorLabel(anchor, questions)}
                onClick={() => visitAnchor(anchor)}
              >
                <Glyph
                  name={
                    anchor.kind === "question"
                      ? "tree"
                      : anchor.kind === "artifact"
                        ? "layers"
                        : anchor.kind === "node" &&
                            getNode(anchor.id).kind === "knowledge"
                          ? "spark"
                          : "link"
                  }
                  size={13}
                />
                {anchorLabel(anchor, questions)}
              </button>
              <button
                aria-label={`移除${anchorLabel(anchor, questions)}`}
                title="移除上下文"
                onClick={() =>
                  setAnchors((previous) =>
                    previous.filter((a) => anchorKey(a) !== anchorKey(anchor)),
                  )
                }
              >
                <Glyph name="close" size={12} />
              </button>
            </div>
          ))}
          {!anchors.length && (
            <p>在节点、连线、对话或产物上右键，添加上下文。</p>
          )}
          {selection.length > 0 && (
            <button
              className="context-add-selection"
              onClick={() => addContext(selection)}
            >
              <Glyph name="plus" size={12} />
              选中的 {selection.length} 项
            </button>
          )}
        </div>
      )}
      {selectedParent && (
        <div className="parent-strip">
          <Glyph name="tree" size={12} />
          <span>追问：{selectedParent.title}</span>
          <button
            title="取消追问，改为新聊天"
            aria-label="取消追问"
            onClick={() => {
              setParentId(null);
              setPreparingRoot(true);
            }}
          >
            <Glyph name="close" size={12} />
          </button>
        </div>
      )}
      <div className="composer-input-row">
        <textarea
          ref={inputRef}
          aria-label="输入你的问题"
          value={draft}
          maxLength={account ? MAX_ONLINE_QUESTION_LENGTH : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={() => {
            cancelIdle();
            setFloating(null);
            expand("chat");
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={
            parentId
              ? "沿这个问题继续，右键加入其他上下文…"
              : account
                ? "输入问题，也可以从图谱添加上下文…"
                : "从选中的来源开始，问一个问题…"
          }
        />
        <button
          className="submit-question"
          aria-label="发送问题"
          disabled={!draft.trim() || (!account && !anchors.length && !parentId)}
          onClick={submit}
        >
          <Glyph name="send" size={19} />
        </button>
      </div>
      <div className="composer-footnote">
        <span>
          <Glyph name="check" size={11} />
          {account
            ? onlineReady ? "问题与上下文将提供给 DeepSeek" : "DeepSeek 暂不可用"
            : storageAvailable ? "已在此浏览器保存" : "当前页面内保存"}
        </span>
        <span>Enter 发送 · Shift Enter 换行</span>
      </div>
    </div>
  );

  function panelButtons(target: Pane) {
    const label = target === "graph" ? "图谱" : "聊天";
    const state = panelState(layout, target);
    return (
      <div
        className="panel-size-controls"
        role="group"
        aria-label={`${label}窗口大小`}
      >
        <button
          className="panel-size-button"
          aria-label={`折叠${label}`}
          title={`折叠${label}为竖条`}
          onClick={() => setPanelState(target, "collapsed")}
        >
          <svg
            viewBox="0 0 20 20"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
          >
            <rect x="4" y="3" width="4" height="14" rx="1" />
            <path d="M12 6l-3 4 3 4" />
          </svg>
        </button>
        <button
          className={`panel-size-button ${state === "compact" ? "is-selected" : ""}`}
          aria-label={`缩小${label}`}
          title={`缩小${label}，展开另一侧`}
          aria-pressed={state === "compact"}
          onClick={() => setPanelState(target, "compact")}
        >
          <svg
            viewBox="0 0 20 20"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
          >
            <rect x="3" y="3" width="14" height="14" rx="2" />
            <rect
              x="5"
              y="10"
              width="5"
              height="5"
              rx=".7"
              fill="currentColor"
              stroke="none"
            />
          </svg>
        </button>
        <button
          className={`panel-size-button ${state === "expanded" && layout.secondary === "collapsed" ? "is-selected" : ""}`}
          aria-label={`最大化${label}`}
          title={`最大化${label}，将另一侧折为竖条`}
          aria-pressed={
            state === "expanded" && layout.secondary === "collapsed"
          }
          onClick={() => setPanelState(target, "expanded")}
        >
          <svg
            viewBox="0 0 20 20"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
          >
            <path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" />
            <path d="M7 7h6v6H7z" />
          </svg>
        </button>
      </div>
    );
  }
  function restoreStrip(target: Pane) {
    const label = target === "graph" ? "图谱" : "聊天";
    const collapsed = panelState(layout, target) === "collapsed";
    return (
      <aside
        className={`panel-restore-strip ${target === "graph" ? "graph-restore-strip" : "chat-restore-strip"}`}
        data-panel={target}
        hidden={!collapsed}
        aria-label={`${label}已折叠`}
      >
        <div className="strip-size-controls">
          <button
            className="panel-size-button"
            aria-label={`缩小${label}`}
            title={`将${label}恢复为小块`}
            onClick={() => setPanelState(target, "compact")}
          >
            <svg
              viewBox="0 0 20 20"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
            >
              <rect x="4" y="7" width="12" height="9" rx="1.5" />
              <path d="M6 4h8" />
            </svg>
          </button>
          <button
            className="panel-size-button"
            aria-label={`最大化${label}`}
            title={`最大化${label}`}
            onClick={() => setPanelState(target, "expanded")}
          >
            <Glyph name="focus" size={15} />
          </button>
        </div>
        <button
          className="panel-restore-body"
          aria-label={target === "graph" ? "展开图谱" : "展开对话"}
          title={`展开${label}，另一侧缩为小块`}
          aria-expanded={false}
          onClick={() => restorePane(target)}
        >
          <Glyph name={target === "graph" ? "graph" : "tree"} size={18} />
          <span className="chat-restore-label">
            {target === "graph" ? "图谱" : "对话"}
          </span>
          {target === "chat" && (
            <span className="chat-restore-count">{chatCount}</span>
          )}
          {target === "chat" && classicWorkspace && draft.trim() && (
            <span className="chat-restore-draft">草稿</span>
          )}
        </button>
      </aside>
    );
  }
  function clearTransientMenus() {
    cancelIdle();
    cancelPaneTimer();
    setFloating(null);
    setTreeMenu(false);
  }
  function openFromSidebar(panel: "account" | "guide" | "new-canvas" | "delete-canvas") {
    clearTransientMenus();
    sidebar.dismiss();
    setDrawer(panel);
  }
  const projectTitle = standaloneClassic ? "经典对话树"
    : selectedDemo && !editingDemo && canvasLibrary.activeCanvas?.title === DEMO_CANVAS_TITLE
      ? "CSV 批量导入" : canvasLibrary.activeCanvas?.title ?? "项目";
  const canRegenerate = !!activeCanvas && canUseCanvasModel && hasCanvasViewMaterial(activeCanvas)
    && !canvasLibrary.blockedIds.has(activeCanvas.id) && !canvasLibrary.saveStatus;
  const structureLabel = mode === "workflow" ? "工作流结构" : "知识图谱结构";
  const topologyNames = { sequence: "顺序", tree: "分支树", graph: "关系图" };
  const treeToggleLabel = treeMinimized ? "展开思考路径" : "最小化思考路径";
  const treeToggle = (
    <button
      type="button"
      ref={treeToggleRef}
      className="tree-toggle"
      aria-label={treeToggleLabel}
      title={treeToggleLabel}
      aria-controls="thinking-path"
      aria-expanded={!treeMinimized}
      onPointerMove={(event) => {
        event.stopPropagation();
        cancelPaneTimer();
      }}
      onClick={() => {
        cancelPaneTimer();
        restoreTreeToggleFocus.current = true;
        updateView({ treeMinimized: !treeMinimized });
      }}
    >
      <Glyph name={treeMinimized ? "sidebar" : "minus"} size={15} />
      <span>{treeMinimized ? "展开思考路径" : "最小化"}</span>
    </button>
  );

  return (
    <div
      className={`studio dock-${dock} ${chatOpen ? "chat-open" : "graph-only"} ${chatCollapsed ? "chat-collapsed" : ""} ${graphCollapsed ? "graph-collapsed" : ""} focus-${pane} ${autoExpand ? "auto-expand" : "balanced"}`}
      data-theme={theme}
      data-reading-mode={readingMode}
      data-layout-primary={layout.primary}
      data-secondary={layout.secondary}
    >
        <input
          ref={importInputRef}
          type="file"
          accept=".json,.txt,.md,.markdown"
          hidden
          aria-label="选择学习记录或对话文件"
          onChange={(event) => void importLearningFile(event)}
        />
        <input
          ref={markdownInputRef}
          type="file"
          accept=".md,.markdown"
          hidden
          aria-label="选择 Markdown 会话文件"
          onChange={(event) => void importLearningFile(event, true)}
        />
      {importError && drawer !== "dialogue" && drawer !== "new-canvas" && (
        <div className="import-error" role="alert">
          <Glyph name="source" size={16} />
          <span>{importError}</span>
          <button
            className="icon-button"
            aria-label="关闭导入提示"
            onClick={() => setImportError("")}
          >
            <Glyph name="close" size={14} />
          </button>
        </div>
      )}
      <div className="canvas-workspace-shell">
        {sidebar.overlay && <div className="sidebar-backdrop" aria-hidden="true" onClick={sidebar.toggle} />}
        {sidebar.open && (
          <CanvasSidebar
            library={canvasLibrary}
            activeId={standaloneClassic ? null : canvasLibrary.activeId}
            overlay={sidebar.overlay}
            onSelect={selectWorkspaceCanvas}
            onNew={openCanvasCreation}
            onClose={sidebar.toggle}
            onCopy={(id) => void copyWorkspaceCanvas(id)}
            onDelete={requestCanvasDeletion}
            onRestoreDemo={() => void restoreDemoCanvas()}
            error={(drawer !== "delete-canvas" && canvasLibrary.operationError) || canvasLibrary.listError}
            account={account}
            onAccount={() => openFromSidebar("account")}
            onSignOut={async () => {
              if (!account) return;
              try { await signOut(account); }
              catch (problem) {
                if (problem instanceof RequestError && problem.status === 401) sessionExpired(account);
                else throw problem;
              }
            }}
            importing={importing}
            onImport={() => {
              clearTransientMenus();
              sidebar.dismiss();
              if (dialogueSource) setDrawer("dialogue");
              else importInputRef.current?.click();
            }}
            onGuide={() => openFromSidebar("guide")}
            theme={theme} readingMode={readingMode}
            onToggleTheme={onToggleTheme} onToggleReadingMode={onToggleReadingMode}
          />
        )}
      <main ref={sidebar.workspace} className="workspace">
        <header className="topbar">
          {!sidebar.open && (
            <button type="button" ref={sidebar.trigger} className="icon-button sidebar-toggle"
              aria-label="展开侧边栏" title="展开侧边栏" onClick={() => {
                clearTransientMenus();
                sidebar.toggle();
              }}>
              <Glyph name={sidebar.narrow ? "menu" : "sidebar"} size={19} />
            </button>
          )}
          {activeCanvas ? (
            <CanvasTitle key={activeCanvas.id} title={activeCanvas.title}
              locked={canvasLibrary.operation?.id === activeCanvas.id || canvasChat?.status === "pending" || !!canvasLibrary.regeneration?.pending}
              onRename={(title) => canvasLibrary.update(activeCanvas.id, { title })} />
          ) : <h1 className="project-title" title={projectTitle}>{projectTitle}</h1>}
          {selectedDemo && <span className="demo-label">{editingDemo ? "编辑中" : "示例"}</span>}
          <div className="top-actions">
            <button type="button" className="project-chats" aria-label={`我的聊天 ${chatCount}`}
              title="我的聊天" disabled={!workspaceReady} onClick={() => {
                clearTransientMenus();
                if (classicWorkspace) {
                  setTreeMenu(true);
                  setPreparingRoot(false);
                } else setCanvasPanelTab("chat");
                revealPane("chat");
              }}>
              <Glyph name="chat" size={17} />
              <span className="chat-action-label">我的聊天</span><span className="count">{chatCount}</span>
            </button>
            <SettingsPopover label="项目设置" icon="sliders" placement="project"
              disabled={!workspaceReady} onOpen={clearTransientMenus}>
              {(close) => <>
                <div className="settings-section">
                  <h3>主视图</h3>
                  <div className="view-switch" role="group" aria-label="主视图">
                    {(["workflow", "knowledge"] as const).map((value) => (
                      <button type="button" key={value} aria-pressed={mode === value}
                        className={mode === value ? "selected" : ""} onClick={() => { setShowTranscript(false); updateView({ mode: value }); }}>
                        <Glyph name={value === "workflow" ? "tree" : "book"} size={15} />
                        {value === "workflow" ? "工作流为主" : "知识图谱为主"}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="settings-section">
                  <h3>{structureLabel}</h3>
                  <div className="structure-switch" role="group" aria-label={structureLabel} data-target={mode}>
                    {(["sequence", "tree", "graph"] as const).map((value) => (
                      <button type="button" key={value} aria-pressed={activeTopology === value}
                        className={activeTopology === value ? "selected" : ""} onClick={() => setActiveTopology(value)}>
                        {topologyNames[value]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="settings-section">
                  <h3>聊天停靠位置</h3>
                  <div className="dock-switch" role="group" aria-label="聊天停靠位置">
                    {(["right", "bottom"] as const).map((value) => (
                      <button type="button" key={value} aria-pressed={dock === value}
                        aria-label={value === "right" ? "聊天停靠右侧" : "聊天停靠底部"}
                        className={dock === value ? "selected" : ""} onClick={() => setChatDock(value)}>
                        <Glyph name={value} size={16} />{value === "right" ? "右侧" : "底部"}
                      </button>
                    ))}
                  </div>
                </div>
                <PreferenceSwitch label="随焦点展开" icon="focus" checked={autoExpand}
                  onToggle={() => { cancelPaneTimer(); updateView({ autoExpand: !autoExpand }); }} />
                <div className="project-file-actions">
                  {activeCanvas && <>
                    <button type="button" aria-pressed={showTranscript} onClick={() => {
                      close();
                      setShowTranscript(!showTranscript);
                      revealPane("graph");
                    }}>
                      <Glyph name="tree" size={16} />会话导图
                      {showTranscript && <Glyph name="check" size={16} />}
                    </button>
                    <button type="button" aria-pressed={showAnalysis} onClick={() => {
                      close();
                      setShowAnalysis(!showAnalysis);
                      revealPane("graph");
                    }}>
                      <Glyph name="layers" size={16} />分析结果
                      {showAnalysis && <Glyph name="check" size={16} />}
                    </button>
                    <button type="button" disabled={!canRegenerate}
                      title={!canUseCanvasModel ? "请登录并连接已启用 DeepSeek 的服务" : !hasCanvasViewMaterial(activeCanvas) ? "请先添加导图或对话" : undefined}
                      onClick={() => {
                        close();
                        setShowTranscript(false);
                        revealPane("graph");
                        void canvasLibrary.regenerateViews(activeCanvas.id);
                      }}>
                      <Glyph name="reset" size={16} />重新生成工作流和知识图谱
                    </button>
                  </>}
                  {selectedDemo && (
                    <button type="button" onClick={() => { close(); setEditingDemo(!editingDemo); }}>
                      <Glyph name={editingDemo ? "graph" : "edit"} size={16} />
                      {editingDemo ? "返回交互演示" : "编辑 Demo 画布"}
                    </button>
                  )}
                  <button type="button" onClick={() => { close(); setDrawer("sources"); }}>
                    <Glyph name="source" size={16} />原始材料
                  </button>
                  <button type="button" onClick={() => { close(); exportState(); }}>
                    <Glyph name="download" size={16} />导出探索
                  </button>
                </div>
              </>}
            </SettingsPopover>
          </div>
        </header>
        {workspaceReady ? <>
        <div className="panes">
          <section
            ref={graphRef}
            hidden={graphCollapsed}
            data-panel-state={graphState}
            className={`graph-panel panel ${pane === "graph" ? "focused" : ""}`}
            aria-label="图谱区域"
            onClickCapture={() => expand("graph")}
            onPointerMove={(event) => {
              hoverPane("graph", event);
              if (classicWorkspace) graphPointerMove(event);
            }}
            onPointerDownCapture={(event) => {
              if (
                !floatingRef.current?.contains(
                  event.target instanceof Node ? event.target : null,
                )
              ) {
                cancelIdle();
                setFloating(null);
              }
            }}
            onPointerLeave={() => {
              cancelIdle();
              cancelPaneTimer();
            }}
            onContextMenu={(event) => {
              if (classicWorkspace && !event.defaultPrevented && selection.length) {
                event.preventDefault();
                setFloating({
                  kind: "context",
                  anchors: selection,
                  point: { x: event.clientX, y: event.clientY },
                });
              }
            }}
          >
            <div className="panel-heading graph-heading">
              <span className="panel-heading-title">
                <Glyph name="graph" size={14} />
                {showTranscript ? "会话导图" : mode === "workflow" ? "工作流" : "知识图谱"}
                <span className="graph-structure">{showTranscript ? "分支树" : topologyNames[activeTopology]}</span>
              </span>
              {panelButtons("graph")}
            </div>
            {activeCanvas && (
              <div className="graph-stage personal-graph-stage">
                {!canvasLibrary.storageAvailable && (
                  <div className="canvas-save-status" role="status">浏览器存储不可用，画布改动仅保留在当前页面。</div>
                )}
                {canvasLibrary.saveStatus && (
                  <div className="canvas-save-status" role={canvasLibrary.saveStatus.saving ? "status" : "alert"}>
                    {canvasLibrary.saveStatus.saving ? "正在保存画布…" : (
                      <>
                        {canvasLibrary.saveStatus.error}
                        <button className="quiet-button" onClick={() => void canvasLibrary.save(activeCanvas.id)}>重试保存</button>
                      </>
                    )}
                  </div>
                )}
                <InfiniteCanvas
                  key={activeCanvas.id}
                  canvas={activeCanvas}
                  showTranscript={showTranscript}
                  setShowTranscript={setShowTranscript}
                  showAnalysis={showAnalysis}
                  onCloseAnalysis={() => setShowAnalysis(false)}
                  mode={mode}
                  workflowTopology={topology}
                  knowledgeTopology={knowledgeTopology}
                  onChange={(updates) => canvasLibrary.update(activeCanvas.id, updates)}
                  mutationLocked={canvasLibrary.operation?.id === activeCanvas.id}
                  chatPending={canvasChat?.status === "pending"}
                  onRegenerate={canUseCanvasModel ? () => void canvasLibrary.regenerateViews(activeCanvas.id) : undefined}
                  regenerating={canvasLibrary.regeneration?.pending}
                  regenerateDisabled={!!canvasLibrary.saveStatus}
                  regenerateError={canvasLibrary.regeneration?.pending === false ? canvasLibrary.regeneration.error : undefined}
                  onRevealTurn={(id) => {
                    setCanvasTurnToShow({ canvasId: activeCanvas.id, id });
                    revealPane("chat");
                  }}
                  onOpenSource={revealCanvasSource}
                  onSelectionChange={setSelectedCanvasAnchorRefs}
                  onStartChat={() => {
                    setCanvasPanelTab("chat");
                    revealPane("chat");
                    requestCanvasChatFocus((request) => request + 1);
                  }}
                />
              </div>
            )}
            {classicWorkspace && <>
            <div className="graph-stage">
              <GraphCanvas
                mode={mode}
                workflowTopology={topology}
                knowledgeTopology={knowledgeTopology}
                focus={focus}
                anchors={anchors}
                selectedAnchors={selection}
                contextNodeIds={snapshot.nodeIds}
                contextEdgeIds={snapshot.edgeIds}
                questions={questions}
                activeQuestionId={active?.id || null}
                onBrowse={browse}
                onContextMenu={(anchor, point) =>
                  showContextMenu(anchor, point, "graph")
                }
                onClearSelection={clearSelection}
                onQuestion={selectTreeQuestion}
                onMarkerInteraction={() => {
                  cancelIdle();
                  cancelPaneTimer();
                  setFloating((previous) =>
                    previous?.kind === "idle" ? null : previous,
                  );
                }}
              />
            </div>
            <div className="graph-status">
              <div className="graph-status-left">
                {selection.length ? (
                  <>
                    <span className="selection-count">
                      已选 {selection.length} 项
                    </span>
                    <button onClick={clearSelection}>清除</button>
                    {attachedQuestions.length > 0 && (
                      <button
                        className="selection-existing"
                        onClick={() => {
                          const question = attachedQuestions[0];
                          if (question) openQuestion(question.id);
                        }}
                      >
                        <Glyph name="tree" size={12} />
                        {attachedQuestions.length} 个相关问题
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <span className="legend-line" />
                    工作关系
                    <span className="legend-dot mint" />
                    知识点
                    <span className="legend-dot lavender" />
                    聊天入口
                  </>
                )}
              </div>
              <span className="graph-instruction">
                点击选择 · Shift 多选 · 停留 0.5 秒创建聊天 · 右键添加上下文
              </span>
            </div>
            </>}
          </section>
          {restoreStrip("graph")}
          <section
            hidden={chatCollapsed}
            data-panel-state={chatState}
            className={`chat-panel panel ${pane === "chat" ? "focused" : ""}`}
            aria-label="聊天区域"
            onClickCapture={(event) => {
              if (!(event.target instanceof Element && event.target.closest(".tree-toggle"))) expand("chat");
            }}
            onPointerMove={(event) => hoverPane("chat", event)}
            onPointerLeave={cancelPaneTimer}
          >
            {activeCanvas ? (
              <>
                <div className="chat-header">
                  <div className="chat-title">
                    <span className="lavender-text"><Glyph name="tree" size={16} /></span>
                    <b>学习助手</b>
                  </div>
                  {panelButtons("chat")}
                </div>
                {!activeCanvas.isDemo && <div className="canvas-assistant-tabs" role="tablist" aria-label="画布助手面板">
                  <button type="button" role="tab" aria-selected={canvasPanelTab === "chat"}
                    className={canvasPanelTab === "chat" ? "is-active" : ""} onClick={() => setCanvasPanelTab("chat")}>聊天</button>
                  <button type="button" role="tab" aria-selected={canvasPanelTab === "learning"}
                    className={canvasPanelTab === "learning" ? "is-active" : ""} onClick={() => setCanvasPanelTab("learning")}>学习能力</button>
                </div>}
                {canvasPanelTab === "learning" && !activeCanvas.isDemo ? (
                  <LearningWorkbench canvas={activeCanvas} request={learningRequest} enabled={!!account && deepSeekReady}
                    onOpenSource={revealCanvasSource} onReturnToChat={() => setCanvasPanelTab("chat")} />
                ) : <CanvasChat
                  key={activeCanvas.id}
                  turns={activeCanvas.turns ?? []}
                  controls={{
                    state: canvasChat,
                    revealTurn: canvasTurnToShow?.canvasId === activeCanvas.id ? canvasTurnToShow : undefined,
                    selectedAnchorRefs: selectedCanvasAnchorRefs,
                    focusRequest: canvasChatFocusRequest,
                    onClearAnchors: () => setSelectedCanvasAnchorRefs([]),
                    sourceSegments: activeCanvas.sourceSegments ?? [],
                    allowBranching: !activeCanvas.isDemo,
                    enabled: canUseCanvasModel,
                    locked: canvasChat?.status === "pending" || !!canvasLibrary.regeneration?.pending
                      || !!canvasLibrary.saveStatus || canvasLibrary.operation?.id === activeCanvas.id,
                    onSend: (question, parentId, sourceRefs, anchorRefs) => void canvasLibrary.sendQuestion(
                      activeCanvas.id, question, undefined, parentId, sourceRefs, anchorRefs,
                    ),
                    onLogin: !account && typeof backend === "object" ? () => setDrawer("account") : undefined,
                    onViewContext: setCanvasSnapshotToShow,
                    onRetryTurn: (turn) => void canvasLibrary.sendQuestion(activeCanvas.id, turn.question,
                      turn.id, turn.parentId ?? null, turn.sourceRefs ?? [], turn.anchorRefs ?? []),
                    onRetry: () => {
                      if (canvasChat?.status === "failed") {
                        void canvasLibrary.sendQuestion(activeCanvas.id, canvasChat.question, canvasChat.id,
                          canvasChat.parentId, canvasChat.sourceRefs ?? [], canvasChat.anchorRefs ?? []);
                      }
                    },
                  }}
                />}
                {canvasSnapshotToShow && <ContextSnapshotDialog snapshotId={canvasSnapshotToShow} request={learningRequest}
                  onClose={() => setCanvasSnapshotToShow("")} onOpenSource={revealCanvasSource} />}
              </>
            ) : (
              <>
            <div className="chat-header conversation-header">
              <div className="chat-title">
                <span className="lavender-text">
                  <Glyph name="tree" size={16} />
                </span>
                <button
                  className="tree-picker"
                  aria-label={`选择聊天：${preparingRoot ? "新聊天" : activeTree?.title || "我的聊天"}`}
                  title={preparingRoot ? "新聊天" : activeTree?.title || "我的聊天"}
                  onClick={() => setTreeMenu((value) => !value)}
                  aria-expanded={treeMenu}
                >
                  <b>
                    {preparingRoot ? "新聊天" : activeTree?.title || "我的聊天"}
                  </b>
                  <Glyph name="chevron" size={13} />
                </button>
              </div>
              <div className="chat-tabs" role="group" aria-label="聊天视图">
                <button
                  className={chatView === "questions" ? "active" : ""}
                  aria-pressed={chatView === "questions"}
                  onClick={() => { setTreeMenu(false); setChatView("questions"); }}
                >
                  <Glyph name="tree" size={14} />
                  对话树
                </button>
                <button
                  className={chatView === "artifacts" ? "active" : ""}
                  aria-pressed={chatView === "artifacts"}
                  onClick={() => { setTreeMenu(false); setChatView("artifacts"); }}
                >
                  <Glyph name="layers" size={14} />
                  学习产物<span>{artifactCount}</span>
                </button>
                <span className="chat-tab-spacer" />
                <button
                  className="icon-button"
                  title="查看当前问题快照"
                  aria-label="查看当前问题快照"
                  onClick={() => {
                    setTreeMenu(false);
                    setSnapshotView("saved");
                    setDrawer("context");
                  }}
                >
                  <Glyph name="source" size={14} />
                </button>
              </div>
              {panelButtons("chat")}
              {treeMenu && (
                <div className="tree-menu">
                  <span className="menu-caption">
                    我的聊天 · {learning.trees.length}
                  </span>
                  {learning.trees.map((tree) => {
                    const root = questions.find(
                      (q) => q.treeId === tree.id && q.parentId === null,
                    );
                    return (
                      <button
                        key={tree.id}
                        onClick={() => {
                          if (root) openQuestion(root.id);
                        }}
                      >
                        <Glyph name="tree" size={15} />
                        <span>
                          {tree.title}
                          <small>
                            {
                              questions.filter((q) => q.treeId === tree.id)
                                .length
                            }{" "}
                            个问题
                          </small>
                        </span>
                        {tree.id === activeTree?.id && (
                          <Glyph name="check" size={14} />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="chat-layout">
              <div className="chat-scroll">
                <div
                  className="artifact-view"
                  hidden={chatView !== "artifacts"}
                >
                  <ArtifactBoard
                    questions={preparingRoot ? [] : treeQuestions}
                    activeQuestionId={preparingRoot ? null : active?.id || null}
                    onQuestion={openQuestion}
                    onContextMenu={(anchor, point) =>
                      showContextMenu(anchor, point)
                    }
                    onAsk={artifactAsk}
                    preview={artifactPreview}
                  />
                </div>
                {chatView === "questions" &&
                  (preparingRoot ? (
                    <div className="new-chat-state">
                      <span className="new-chat-icon">
                        <Glyph name="tree" size={30} />
                      </span>
                      <h2>围绕选中内容提问</h2>
                      <div className="new-chat-sources">
                        {anchors.map((anchor) => (
                          <button
                            key={anchorKey(anchor)}
                            onClick={() => visitAnchor(anchor)}
                            onContextMenu={(event) =>
                              contextEvent(event, anchor)
                            }
                          >
                            {anchorLabel(anchor, questions)}
                          </button>
                        ))}
                      </div>
                      <p>右键任意节点或对话，继续补充上下文。</p>
                      <div className="quick-prompts">
                        {[
                          "解释它们的联系",
                          "比较各自的作用",
                          "结合这次工作举例",
                        ].map((text) => (
                          <button
                            key={text}
                            onClick={() => {
                              setDraft(text);
                              inputRef.current?.focus();
                            }}
                          >
                            <Glyph name="spark" size={13} />
                            {text}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`chat-content ${treeMinimized ? "tree-minimized" : ""}`}
                    >
                      <div className="tree-area" id="thinking-path" hidden={treeMinimized}>
                        <div className="section-caption">
                          <span>思考路径</span>
                          {!treeMinimized && treeToggle}
                        </div>
                        <div
                          className="tree-viewport"
                          ref={treeViewportRef}
                          role="region"
                          aria-label="对话树，可左右滚动"
                          tabIndex={0}
                        >
                          <div className="question-tree">
                            {renderTree(null)}
                          </div>
                        </div>
                        {active && active.snapshot.referenceIds.length > 0 && (
                          <div className="cross-reference">
                            <span className="dashed-reference" />
                            <Glyph name="link" size={12} />
                            <span>引用</span>
                            {active.snapshot.referenceIds.map((id) => (
                              <button
                                key={id}
                                onClick={() => openQuestion(id)}
                                onContextMenu={(event) =>
                                  contextEvent(event, { kind: "question", id })
                                }
                              >
                                {questions
                                  .find((q) => q.id === id)
                                  ?.id.toUpperCase() || id}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      {active && (
                        <article
                          className="answer-card"
                          key={active.id}
                          onContextMenu={(event) =>
                            contextEvent(event, {
                              kind: "question",
                              id: active.id,
                            })
                          }
                        >
                          <div className="answer-kicker">
                            {treeMinimized && treeToggle}
                            <span className="answer-avatar">
                              <Glyph name="spark" size={15} />
                            </span>
                            <b>学习伙伴</b>
                            <span className="answer-status" title={onlineAnswer?.status === "answered" ? onlineAnswer.model : undefined}>
                              {onlineAnswer?.status === "answered" ? "DeepSeek"
                                : onlineAnswer?.status === "pending" ? "生成中"
                                : onlineAnswer?.status === "failed" ? "生成失败"
                                : active.answer ? "预写样例" : "待回答"}
                            </span>
                          </div>
                          <h2>{active.title}</h2>
                          <div className={`answer-copy ${onlineAnswer?.status === "answered" ? "deepseek-answer" : ""}`} aria-live="polite">
                            {active.answer ? (
                              active.answer
                                .split("\n\n")
                                .map((paragraph, index) => (
                                  <p key={index}>{paragraph}</p>
                                ))
                            ) : onlineAnswer?.status === "pending" ? (
                              <div className="pending-answer" role="status">
                                <Glyph name="spark" size={24} />
                                <b>DeepSeek 正在回答…</b>
                              </div>
                            ) : onlineAnswer?.status === "failed" ? (
                              <div className="pending-answer">
                                <p className="account-error" role="alert">{onlineAnswer.message}</p>
                                <button className="quiet-button" onClick={() => void answerWithDeepSeek(active)}>重试生成</button>
                              </div>
                            ) : (
                              <div className="pending-answer">
                                <Glyph name="check" size={24} />
                                <b>{account ? "当前页面已记录问题和上下文" : "问题和上下文已保存"}</b>
                                {account ? (
                                  <button className="quiet-button" onClick={() => void answerWithDeepSeek(active)}>使用 DeepSeek 回答</button>
                                ) : typeof backend === "object" ? (
                                  <button className="quiet-button" onClick={() => setDrawer("account")}>登录使用 DeepSeek</button>
                                ) : (
                                  <p>离线演示支持继续追问或组合其他来源。</p>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="answer-sources">
                            <span>本轮来源</span>
                            {active.snapshot.anchors.map((anchor) => (
                              <button
                                key={anchorKey(anchor)}
                                onClick={() => visitAnchor(anchor)}
                                onContextMenu={(event) =>
                                  contextEvent(event, anchor)
                                }
                              >
                                <Glyph name="link" size={11} />
                                {anchorLabel(anchor, questions)}
                              </button>
                            ))}
                          </div>
                          <div className="answer-evidence">
                            {active.snapshot.evidenceIds
                              .slice(0, 3)
                              .map(evidenceButton)}
                          </div>
                          <div className="answer-actions">
                            <button
                              className="branch-button"
                              onClick={() => continueFrom(active)}
                            >
                              <Glyph name="tree" size={14} />
                              从这里追问
                            </button>
                            <button
                              className="quiet-button"
                              onClick={() =>
                                addContext([
                                  { kind: "question", id: active.id },
                                ])
                              }
                            >
                              <Glyph name="plus" size={13} />
                              引用回答
                            </button>
                          </div>
                        </article>
                      )}
                    </div>
                  ))}
              </div>
              {composer}
            </div>
              </>
            )}
          </section>
          {restoreStrip("chat")}
        </div>
        </> : (
          <section className="canvas-workspace-empty" aria-label="画布工作区">
            {canvasLibrary.loading ? <p role="status">正在加载画布…</p> : (
              <>
                <p>{canvasLibrary.listError ? "暂时无法加载画布。" : "从侧边栏选择项目，或新建一个项目。"}</p>
                {(canvasLibrary.listError || canvasLibrary.operationError) && (
                  <p className="account-error" role="alert">{canvasLibrary.operationError || canvasLibrary.listError}</p>
                )}
                <div className="study-note-actions">
                  <button className="accent-button" onClick={openCanvasCreation}>新建项目</button>
                  {canvasLibrary.listError && <button className="quiet-button" onClick={() => void canvasLibrary.loadCanvases()}>重试加载</button>}
                  {canvasLibrary.demoDeleted && (
                    <button className="quiet-button" onClick={() => void restoreDemoCanvas()}>恢复 Demo 画布</button>
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </main>
      </div>
      {classicWorkspace && floating && (
        <div
          ref={floatingRef}
          className={`floating-actions ${floating.kind === "idle" ? "selection-popover" : "context-menu"}`}
          style={floatingStyle}
          role="menu"
          aria-label={
            floating.kind === "idle" ? "选中内容的操作" : "上下文菜单"
          }
          onPointerMove={(event) => event.stopPropagation()}
          onPointerEnter={() => {
            cancelIdle();
            cancelPaneTimer();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <div className="floating-title">
            <span className="selection-spark">
              <Glyph
                name={floating.kind === "idle" ? "spark" : "link"}
                size={15}
              />
            </span>
            <span>
              {floating.anchors.length === 1 && floating.anchors[0]
                ? anchorLabel(floating.anchors[0], questions)
                : `${floating.anchors.length} 个节点与关系`}
            </span>
            <button
              className="icon-button"
              aria-label="关闭操作菜单"
              onClick={() => setFloating(null)}
            >
              <Glyph name="close" size={13} />
            </button>
          </div>
          <button
            className="create-chat-action"
            role="menuitem"
            onClick={() => createChat(floating.anchors)}
          >
            <Glyph name="tree" size={17} />
            <span>
              创建聊天<small>使用选中内容作为来源</small>
            </span>
          </button>
          <button role="menuitem" onClick={() => addContext(floating.anchors)}>
            <Glyph name="plus" size={16} />
            <span>添加上下文</span>
          </button>
          {menuQuestion && (
            <button role="menuitem" onClick={() => continueFrom(menuQuestion)}>
              <Glyph name="tree" size={15} />
              <span>从这里追问</span>
            </button>
          )}
          <div className="floating-divider" />
          <button
            role="menuitem"
            onClick={() => {
              const first = floating.anchors[0];
              if (first) {
                setInspectionSnapshot(
                  buildSnapshot({
                    anchors: floating.anchors,
                    questions,
                    parentId: null,
                    topology,
                    knowledgeTopology,
                  }),
                );
                setSnapshotView("selection");
                setDrawer("context");
              }
              setFloating(null);
            }}
          >
            <Glyph name="source" size={15} />
            <span>查看来源范围</span>
          </button>
        </div>
      )}
      {drawer && (
        <div className="drawer-backdrop" onClick={() => setDrawer(null)}>
          <section
            ref={dialogRef}
            className="drawer"
            role="dialog"
            aria-modal="true"
            aria-label={
              drawer === "sources"
                ? "原始材料"
                : drawer === "context"
                  ? "上下文范围"
                  : drawer === "account"
                    ? account ? "学习笔记" : "登录和学习笔记"
                    : drawer === "dialogue" ? "导入对话分析"
                    : drawer === "new-canvas" ? "新建画布"
                    : drawer === "delete-canvas" ? "删除画布" : "交互说明"
            }
            onClick={(event) => event.stopPropagation()}
          >
            <div className="drawer-header">
              <div>
                {drawer !== "account" && drawer !== "dialogue" && drawer !== "new-canvas" && drawer !== "delete-canvas" && (
                  <span className="menu-caption">
                    {drawer === "sources"
                      ? "SOURCE MATERIAL"
                      : drawer === "context"
                        ? "CONTEXT SNAPSHOT"
                        : "INTERACTION GUIDE"}
                  </span>
                )}
                <h2>
                  {drawer === "sources"
                    ? "从来源核对理解"
                    : drawer === "context"
                      ? "这次提问使用什么？"
                      : drawer === "account"
                        ? account ? "学习笔记" : "学习账号"
                        : drawer === "dialogue" ? "导入对话分析"
                        : drawer === "new-canvas" ? "新建画布"
                        : drawer === "delete-canvas" ? "删除画布" : "从图谱开始探索"}
                </h2>
              </div>
              <button
                className="icon-button"
                aria-label="关闭面板"
                onClick={() => setDrawer(null)}
              >
                <Glyph name="close" />
              </button>
            </div>
            <div className="drawer-content">
              {drawer === "account" ? (
                <AccountPanel
                  account={account}
                  backend={backend}
                  authenticate={authenticate}
                  signOut={signOut}
                  sessionExpired={sessionExpired}
                  refreshSession={refreshSession}
                />
              ) : drawer === "new-canvas" ? (
                <CanvasCreationOptions
                  onBlank={() => void createBlankCanvas()}
                  onImport={chooseMarkdownCanvasFile}
                  creating={canvasLibrary.creating}
                  importing={importing}
                  error={importError || canvasLibrary.createError}
                />
              ) : drawer === "delete-canvas" && canvasToDelete ? (
                <section aria-label="删除确认">
                  <p className="drawer-intro" style={{ overflowWrap: "anywhere" }}>
                    确认删除「{canvasToDelete.title}」？画布里的导图和对话会一并删除，此操作无法撤销。
                  </p>
                  {canvasLibrary.operationError && <p className="account-error" role="alert">{canvasLibrary.operationError}</p>}
                  <div className="study-note-actions">
                    <button className="quiet-button" onClick={() => setDrawer(null)} disabled={canvasLibrary.operation?.kind === "delete"}>取消</button>
                    <button className="quiet-button note-delete" onClick={() => void confirmCanvasDeletion()} disabled={!!canvasLibrary.operation}>
                      {canvasLibrary.operation?.kind === "delete" ? "正在删除…" : "确认删除"}
                    </button>
                  </div>
                </section>
              ) : drawer === "dialogue" && dialogueSource ? (
                <section className="dialogue-import" aria-label="对话材料与分析">
                  <div className="dialogue-import-toolbar">
                    <h3>{dialogueSource.title}</h3>
                    <button className="quiet-button" disabled={importing || dialogueAnalysis?.status === "pending"} onClick={() => {
                      if (markdownCanvasImport) chooseMarkdownCanvasFile();
                      else importInputRef.current?.click();
                    }}>
                      {importing ? "读取中…" : "选择其他文件"}
                    </button>
                  </div>
                  <p className="drawer-intro" role={dialogueSource.status === "empty" ? "alert" : "status"}>
                    {dialogueSource.status === "ready"
                      ? `已解析为 ${dialogueSource.segments.length} 个可追溯片段，原文位置以 UTF-16 字符计数。`
                      : dialogueSource.diagnostics[0] || "文件没有可分析的对话内容。"}
                  </p>
                  {importError && <p className="account-error" role="alert">{importError}</p>}
                  <details open>
                    <summary><b>对话原文</b><Glyph name="chevron" size={14} /></summary>
                    <pre>{dialogueSource.content}</pre>
                  </details>
                  {account && typeof backend === "object" && backend.deepseekConfigured ? (
                    <>
                      <p className="drawer-intro">点击分析后，当前对话内容将发送给 DeepSeek。</p>
                      <button className="accent-button" disabled={dialogueSource.status !== "ready" || dialogueAnalysis?.status === "pending"} onClick={() => void analyzeImportedDialogue()}>
                        {dialogueAnalysis?.status === "failed" ? "重试分析" : dialogueAnalysis?.status === "answered" ? "重新分析并生成新导图" : "用 DeepSeek 分析"}
                      </button>
                    </>
                  ) : (
                    <p className="drawer-intro">{!account && typeof backend === "object" && backend.deepseekConfigured
                      ? "登录后重新选择文件，即可使用 DeepSeek 分析。"
                      : "连接启用了 DeepSeek 的服务后即可分析当前对话。"}</p>
                  )}
                  {!account && typeof backend === "object" && backend.deepseekConfigured && (
                    <button className="accent-button" onClick={() => setDrawer("account")}>登录</button>
                  )}
                  <div aria-live="polite">
                    {dialogueAnalysis?.status === "pending" && <p role="status">DeepSeek 正在分析…</p>}
                    {dialogueAnalysis?.status === "failed" && <p className="account-error" role="alert">{dialogueAnalysis.message}</p>}
                    {dialogueAnalysis?.status === "answered" && (
                      <section className="dialogue-analysis" aria-label="DeepSeek 分析结果">
                        <h3>分析结果</h3>
                        <p>{dialogueAnalysis.canvas.analysis}</p>
                        <button className="quiet-button" onClick={() => {
                          selectWorkspaceCanvas(dialogueAnalysis.canvas.id);
                          setDrawer(null);
                        }}>打开生成的思维导图</button>
                      </section>
                    )}
                  </div>
                </section>
              ) : drawer === "sources" ? (
                activeCanvas ? (
                  <>
                    {activeCanvas.source && (
                      <details open>
                        <summary><b>导入会话</b><Glyph name="chevron" size={14} /></summary>
                        <pre>{renderSourceText(activeCanvas.source, activeCanvas.sourceSegments, sourceSegmentToReveal)}</pre>
                      </details>
                    )}
                    {!!activeCanvas.sourceSegments?.length && (
                      <details>
                        <summary><b>可追溯片段</b><span>{activeCanvas.sourceSegments.length} 段</span><Glyph name="chevron" size={14} /></summary>
                        <div className="canvas-source-segment-list">
                          {activeCanvas.sourceSegments.map((segment) => (
                            <button key={segment.segmentId} type="button"
                              className={segment.segmentId === sourceSegmentToReveal ? "is-focused" : ""}
                              onClick={() => revealCanvasSource(segment.segmentId)}>
                              <span>{[segment.speaker, segment.timestamp].filter(Boolean).join(" · ") || "会话片段"}</span>
                              <span>{segment.text.replace(/\s+/g, " ").slice(0, 160)}</span>
                            </button>
                          ))}
                        </div>
                      </details>
                    )}
                    {(activeCanvas.turns ?? []).map((turn, index) => (
                      <details key={turn.id}>
                        <summary><span>第 {index + 1} 问</span><b>{turn.question}</b><Glyph name="chevron" size={14} /></summary>
                        <pre>{turn.answer}</pre>
                      </details>
                    ))}
                    {activeCanvas.analysis && (
                      <details open={!activeCanvas.source}>
                        <summary><b>分析摘要</b><Glyph name="chevron" size={14} /></summary>
                        <pre>{activeCanvas.analysis}</pre>
                      </details>
                    )}
                    {!activeCanvas.source && !activeCanvas.analysis && !activeCanvas.turns?.length && (
                      <p className="drawer-intro">导入会话或在画布里提问后，可在这里查看材料。</p>
                    )}
                  </>
                ) : <>
                  <p className="drawer-intro">
                    所有事件均为合成材料。原 Session 只提供证据，不恢复 Agent
                    执行状态。
                  </p>
                  {EVIDENCE.map((e) => (
                    <details key={e.id} open={e.id === evidenceId}>
                      <summary>
                        <span>{e.id}</span>
                        <b>{e.title}</b>
                        <Glyph name="chevron" size={14} />
                      </summary>
                      <pre>{e.raw}</pre>
                      <small>{e.files.join(" · ") || "需求或说明记录"}</small>
                    </details>
                  ))}
                </>
              ) : drawer === "context" ? (
                <>
                  <div className="segmented">
                    {snapshotView === "selection" && (
                      <button className="selected">选中内容的来源</button>
                    )}
                    <button
                      className={snapshotView === "draft" ? "selected" : ""}
                      onClick={() => setSnapshotView("draft")}
                    >
                      当前输入的上下文
                    </button>
                    <button
                      className={snapshotView === "saved" ? "selected" : ""}
                      onClick={() => setSnapshotView("saved")}
                    >
                      已选问题的快照
                    </button>
                  </div>
                  <p className="drawer-intro context-intro">
                    每轮保存独立快照。显式来源只扩展直接关联，兄弟分支仅在引用后加入。
                  </p>
                  <div className="snapshot-stats">
                    <div>
                      <b>{shownSnapshot.anchors.length}</b>
                      <span>显式来源</span>
                    </div>
                    <div>
                      <b>{shownSnapshot.nodeIds.length}</b>
                      <span>有效节点</span>
                    </div>
                    <div>
                      <b>{shownSnapshot.evidenceIds.length}</b>
                      <span>证据片段</span>
                    </div>
                  </div>
                  <h4>显式来源</h4>
                  <div className="context-list">
                    {shownSnapshot.anchors.map((anchor) => (
                      <button
                        key={anchorKey(anchor)}
                        onClick={() => {
                          visitAnchor(anchor);
                          setDrawer(null);
                        }}
                        onContextMenu={(event) => contextEvent(event, anchor)}
                      >
                        <Glyph name="link" size={13} />
                        {anchorLabel(anchor, questions)}
                      </button>
                    ))}
                  </div>
                  <h4>已纳入节点</h4>
                  <div className="context-node-chips">
                    {shownSnapshot.nodeIds.map((id) => (
                      <button
                        className={
                          getNode(id).kind === "knowledge"
                            ? "knowledge-chip"
                            : "work-chip"
                        }
                        key={id}
                        onClick={() => {
                          visitAnchor({ kind: "node", id });
                          setDrawer(null);
                        }}
                        onContextMenu={(event) =>
                          contextEvent(event, { kind: "node", id })
                        }
                      >
                        {getNode(id).title}
                      </button>
                    ))}
                  </div>
                  <h4>关系</h4>
                  {shownSnapshot.edgeIds.map((id) => {
                    const edge =
                      graphEdges(shownSnapshot.topology).find(
                        (e) => e.id === id,
                      ) || allEdges().find((e) => e.id === id);
                    return (
                      <button
                        className="context-relation"
                        key={id}
                        onContextMenu={(event) =>
                          contextEvent(event, { kind: "edge", id })
                        }
                        onClick={() => {
                          visitAnchor({ kind: "edge", id });
                          setDrawer(null);
                        }}
                      >
                        {edge
                          ? `${getNode(edge.source).title} · ${edge.label} · ${getNode(edge.target).title}`
                          : id}
                      </button>
                    );
                  })}
                  <h4>继承对话 · {shownSnapshot.ancestorIds.length}</h4>
                  {shownSnapshot.ancestorIds.map((id) => (
                    <p className="context-relation" key={id}>
                      {questions.find((q) => q.id === id)?.title}
                    </p>
                  ))}
                  <h4>显式引用 · {shownSnapshot.referenceIds.length}</h4>
                  {shownSnapshot.referenceIds.map((id) => (
                    <button
                      className="context-relation"
                      key={id}
                      onClick={() => {
                        openQuestion(id);
                        setDrawer(null);
                      }}
                      onContextMenu={(event) =>
                        contextEvent(event, { kind: "question", id })
                      }
                    >
                      {questions.find((q) => q.id === id)?.title}
                    </button>
                  ))}
                  {shownSnapshot.artifactStates.length > 0 && (
                    <>
                      <h4>实验状态</h4>
                      {shownSnapshot.artifactStates.map((artifact, index) => (
                        <pre key={index}>
                          {JSON.stringify(artifact, null, 2)}
                        </pre>
                      ))}
                    </>
                  )}
                  <h4>证据</h4>
                  <div className="snapshot-evidence">
                    {shownSnapshot.evidenceIds.map(evidenceButton)}
                  </div>
                  <button
                    className="accent-button export-wide"
                    onClick={exportState}
                  >
                    <Glyph name="download" size={15} />
                    导出聊天与快照
                  </button>
                </>
              ) : (
                <div className="guide-content">
                  {(!classicWorkspace ? [
                    ["切换图谱", "打开右上角的“项目设置”，切换工作流和知识图谱，再选择顺序、分支树或关系图。"],
                    ["会话与分析", "在“项目设置”中打开会话导图或查看分析结果。点击顶栏中的项目名可以重命名。"],
                    ["编辑与查看全图", "点击节点可重命名、添加分支或删除。拖动空白处平移，滚轮缩放，点击适应画布查看全图。"],
                    ["继续提问", "在聊天区向 DeepSeek 追问，回答会同时更新当前画布。"],
                    ["调整聊天位置", "在“项目设置”中选择聊天停靠位置。开启随焦点展开后，悬停或点击面板会切换主区域。"],
                  ] : [
                    [
                      "先看图谱",
                      "点击节点或边查看关联高亮。按住 Shift 可以组合多个节点和关系。",
                    ],
                    [
                      "停留后创建聊天",
                      "选中后保持鼠标不动 0.5 秒，操作浮层会出现。也可以直接右键创建聊天。",
                    ],
                    [
                      "随处添加上下文",
                      "在工作节点、知识点、关系、聊天问题、回答或学习产物上右键，选择“添加上下文”。",
                    ],
                    [
                      "聊天放在顺手的位置",
                      "在“项目设置”中选择聊天停靠位置。输入框和上下文选择器跟随聊天区移动。关闭聊天会保留草稿。",
                    ],
                    [
                      "整棵树的学习产物",
                      "学习产物页默认显示当前整棵对话树的产物。交互组件先展示，文本折叠为一行。",
                    ],
                    [
                      "两种文本展开",
                      "“展开”以覆盖层临时阅读，会阻挡交互组件。“持续展开”把完整文本插入卡片，组件保持可操作。",
                    ],
                    [
                      "保持来源与树结构",
                      "追问只保留一个父节点。跨节点和跨分支内容作为引用，旧问题的上下文快照保持不变。",
                    ],
                    [
                      "演示范围",
                      "材料均为合成样例，精确示例显示预写回答。登录后，自由问题可交给 DeepSeek，当前页面保留对话。离线时，对话保存在此浏览器。",
                    ],
                  ]).map(([title, description]) => (
                    <div className="guide-item" key={title}>
                      <Glyph name="check" size={15} />
                      <div>
                        <h3>{title}</h3>
                        <p>{description}</p>
                      </div>
                    </div>
                  ))}
                  {!selectedDemo && (
                    <button className="quiet-button" onClick={() => switchClassicWorkspace(!standaloneClassic)}>
                      {standaloneClassic ? "返回画布工作区" : "打开经典对话树"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          <Glyph name="check" size={14} />
          {toast}
        </div>
      )}
    </div>
  );
}
const rootElement = document.getElementById("root");
if (rootElement) ReactDOMClient.createRoot(rootElement).render(<App />);

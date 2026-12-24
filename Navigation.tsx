const SIDEBAR_KEY = "teachme-v4-sidebar";
const NARROW_SCREEN = "(max-width: 960px)";

function useProjectSidebar() {
  const [narrow, setNarrow] = React.useState(() => matchMedia(NARROW_SCREEN).matches);
  const [pinned, setPinned] = React.useState(() => readDisplayPreference(SIDEBAR_KEY) !== "closed");
  const [overlay, setOverlay] = React.useState(false);
  const workspace = React.useRef<HTMLElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const open = narrow ? overlay : pinned;

  React.useEffect(() => {
    const media = matchMedia(NARROW_SCREEN);
    const resize = () => {
      setNarrow(media.matches);
      setOverlay(false);
    };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  React.useLayoutEffect(() => {
    if (!overlay || !workspace.current) return;
    const main = workspace.current;
    main.inert = true;
    document.querySelector<HTMLButtonElement>("#canvas-sidebar .sidebar-toggle")?.focus();
    return () => { main.inert = false; };
  }, [overlay]);

  function toggle() {
    if (narrow) setOverlay(!open);
    else {
      setPinned(!open);
      try { localStorage.setItem(SIDEBAR_KEY, open ? "closed" : "open"); } catch {}
    }
    if (open) requestAnimationFrame(() => trigger.current?.focus());
    else if (!narrow) requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>("#canvas-sidebar .sidebar-toggle")?.focus());
  }

  return { workspace, trigger, open, narrow, overlay, toggle, dismiss: () => setOverlay(false) };
}

function SettingsPopover({ label, icon, placement, disabled, onOpen, children }: {
  label: string;
  icon: string;
  placement: "project" | "general";
  disabled?: boolean;
  onOpen?: () => void;
  children: (close: () => void) => React.ReactNode;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const group = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const project = placement === "project";
  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  React.useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !group.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  return (
    <div ref={group} className={`settings-popover ${placement}-settings`}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}>
      <button ref={button} type="button" className={project ? "project-settings-trigger" : "sidebar-link"}
        aria-label={label} title={label} aria-expanded={open} aria-controls={open ? id : undefined}
        disabled={disabled} onClick={() => {
          if (!open) {
            onOpen?.();
            button.current?.focus({ preventScroll: true });
          }
          setOpen(!open);
        }}>
        <Glyph name={icon} size={17} /><span>{label}</span>
        {!project && <Glyph name="chevron" size={15} />}
      </button>
      {open && (
        <div id={id} role="group" aria-label={label}
          className={`settings-panel ${project ? "workspace-controls" : "display-preferences"}`}>
          <div className="settings-heading">
            <h2>{label}</h2>
            <button type="button" className="icon-button" aria-label={`关闭${label}`} onClick={close}>
              <Glyph name="close" size={16} />
            </button>
          </div>
          {children(close)}
        </div>
      )}
    </div>
  );
}

function PreferenceSwitch({ label, icon, checked, onToggle }: {
  label: string;
  icon: string;
  checked: boolean;
  onToggle: () => void;
}): React.ReactElement {
  return (
    <button type="button" className="preference-switch" aria-pressed={checked} onClick={onToggle}>
      <Glyph name={icon} size={16} />{label}<span aria-hidden="true" />
    </button>
  );
}

function CanvasShortcut({ id, title, icon, active, open, blocked, onSelect, onToggle, onDismiss, onRename, onCopy, onDelete }: {
  id: string;
  title: string;
  icon: string;
  active: boolean;
  open: boolean;
  blocked: boolean;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onDismiss: () => void;
  onRename: (id: string, name: string) => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
}): React.ReactElement {
  const [draft, setDraft] = React.useState<string | null>(null);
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

  function finishRename(commit: boolean) {
    const next = draft?.trim();
    if (commit && !blocked && next && next !== title) onRename(id, next);
    setDraft(null);
  }

  if (draft !== null) return (
    <div className="canvas-sidebar-row">
      <input className="project-name-input" aria-label="项目名称" autoFocus
        onFocus={(event) => event.currentTarget.select()} maxLength={CANVAS_TITLE_LIMIT}
        value={draft} onChange={(event) => setDraft(event.target.value)}
        onBlur={() => finishRename(true)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !["Enter", "Escape"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          finishRename(event.key === "Enter");
          requestAnimationFrame(() => trigger.current?.focus());
        }} />
    </div>
  );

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
        <div className="canvas-row-actions" id={actionsId} ref={actions} role="group" aria-label="项目操作">
          <button type="button" disabled={blocked} onClick={() => choose(() => setDraft(title))}>
            <Glyph name="edit" size={15} />重命名
          </button>
          <button type="button" disabled={blocked} onClick={() => choose(() => onCopy(id))}>
            <Glyph name="copy" size={15} />复制
          </button>
          <button type="button" className="canvas-delete-action" disabled={blocked}
            onClick={() => choose(() => onDelete(id))}><Glyph name="trash" size={15} />删除</button>
        </div>
      )}
    </div>
  );
}

function CanvasSidebar({
  library, activeId, onSelect, onNew, onClose, onCopy, onDelete, onRestoreDemo,
  onAccount, onSignOut, account, onImport, importing, onGuide, theme, readingMode,
  onToggleTheme, onToggleReadingMode, overlay, error,
}: {
  library: ReturnType<typeof useCanvasLibrary>;
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: () => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
  onRestoreDemo: () => void;
  onAccount: () => void;
  onSignOut: () => Promise<void>;
  account: Account | null;
  onImport: () => void;
  importing: boolean;
  onGuide: () => void;
  theme: DisplayTheme;
  readingMode: ReadingMode;
  onToggleTheme: () => void;
  onToggleReadingMode: () => void;
  overlay: boolean;
  error: string;
}): React.ReactElement {
  const [openMore, setOpenMore] = React.useState<string>();
  const dismissMore = React.useCallback(() => setOpenMore(undefined), []);
  const [query, setQuery] = React.useState("");
  const [signingOut, setSigningOut] = React.useState(false);
  const [logoutError, setLogoutError] = React.useState("");
  const search = query.trim().normalize("NFKC").toLowerCase();
  const projects = library.canvases.filter((canvas) =>
    canvas.title.normalize("NFKC").toLowerCase().includes(search)
    || (canvas.isDemo && "csv 批量导入".includes(search)));
  React.useEffect(() => setQuery(""), [activeId]);

  async function logout() {
    setSigningOut(true);
    setLogoutError("");
    try { await onSignOut(); }
    catch (error) { setLogoutError(requestMessage(error)); }
    finally { setSigningOut(false); }
  }

  return (
    <aside className="canvas-sidebar" id="canvas-sidebar" aria-label="项目侧边栏"
      role={overlay ? "dialog" : undefined} aria-modal={overlay || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (query) setQuery("");
        else if (overlay) onClose();
      }}>
      <div className="canvas-sidebar-heading">
        <div className="brand">
          <span className="brand-mark"><Glyph name="graph" size={20} /></span>
          <b>用以致学</b>
        </div>
        <button type="button" className="icon-button sidebar-toggle" aria-label="收起侧边栏"
          title="收起侧边栏" onClick={onClose}>
          <Glyph name={overlay ? "close" : "sidebar"} size={18} />
        </button>
      </div>
      <div className="sidebar-tools">
        <button type="button" className="sidebar-link canvas-new-button" disabled={library.creating} onClick={onNew}>
          <Glyph name="plus" size={18} />{library.creating ? "正在新建…" : "新建项目"}
        </button>
        <button type="button" className={`sidebar-link import-button${importing ? " is-loading" : ""}`}
          onClick={onImport} disabled={importing} aria-label="导入学习记录" title="导入学习记录或对话（JSON、TXT、Markdown）">
          <Glyph name={importing ? "reset" : "upload"} size={17} />{importing ? "正在导入…" : "导入学习记录"}
        </button>
        <button type="button" className="sidebar-link" onClick={onAccount}>
          <Glyph name="book" size={17} />学习笔记
        </button>
      </div>
      <div className="project-list-heading">
        <h2>我的项目</h2>
        <label className="project-search">
          <Glyph name="search" size={15} />
          <input type="search" placeholder="搜索项目" aria-label="搜索项目" value={query}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      <nav className="canvas-sidebar-items" aria-label="切换项目">
        {library.loading && <p className="canvas-list-status" role="status">正在加载项目…</p>}
        {error && (
          <div className="canvas-list-status" role="alert">
            <p>{error}</p>
            {library.listError && <button type="button" className="quiet-button" onClick={() => void library.loadCanvases()}>重试加载</button>}
          </div>
        )}
        {!projects.length && !library.loading && !error && (
          <p className="canvas-list-status" role="status">{search ? "没有匹配的项目" : "暂无项目"}</p>
        )}
        {projects.map((canvas) => {
          const status = library.saveStatuses[canvas.id];
          return (
            <div key={canvas.id}>
              <CanvasShortcut id={canvas.id} title={canvas.title} icon={canvas.isDemo ? "graph" : "folder"}
                active={canvas.id === activeId} open={openMore === canvas.id} blocked={library.blockedIds.has(canvas.id)}
                onSelect={onSelect} onToggle={(id) => setOpenMore(openMore === id ? undefined : id)}
                onDismiss={dismissMore} onCopy={onCopy} onDelete={onDelete}
                onRename={(id, title) => { setQuery(""); library.update(id, { title }); }} />
              {status && !status.saving && (
                <div className="canvas-list-status" role="alert">
                  {status.error}<button className="quiet-button" onClick={() => void library.save(canvas.id)}>重试保存</button>
                </div>
              )}
            </div>
          );
        })}
        {library.demoDeleted && !search && (
          <button type="button" className="sidebar-link" disabled={library.creating || library.loading} onClick={onRestoreDemo}>
            <Glyph name="reset" size={16} />恢复示例画布
          </button>
        )}
      </nav>
      <div className="canvas-sidebar-footer">
        <button type="button" className="sidebar-link" onClick={onGuide}>
          <Glyph name="help" size={17} />交互说明
        </button>
        <SettingsPopover label="通用设置" icon="settings" placement="general">
          {() => <>
            <PreferenceSwitch label="浅色模式" icon="sun" checked={theme === "light"} onToggle={onToggleTheme} />
            <PreferenceSwitch label="关怀模式" icon="text-size" checked={readingMode === "care"} onToggle={onToggleReadingMode} />
          </>}
        </SettingsPopover>
        <div className="sidebar-account">
          <button type="button" className="sidebar-link account-entry" onClick={onAccount}
            aria-label={account ? `账号与学习笔记 · ${account.username}` : "登录 / 注册"}>
            <span className="account-avatar">{account ? Array.from(account.username)[0] : <Glyph name="user" size={16} />}</span>
            <span>{account?.username ?? "登录 / 注册"}</span>
          </button>
          {account && <button type="button" className="icon-button" aria-label="退出登录" title="退出登录"
            disabled={signingOut} onClick={() => void logout()}><Glyph name="logout" size={17} /></button>}
        </div>
        {logoutError && <p className="canvas-list-status" role="alert">{logoutError}</p>}
      </div>
    </aside>
  );
}

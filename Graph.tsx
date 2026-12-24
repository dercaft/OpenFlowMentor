type GraphCanvasTemplate = {
  nodeContent: Partial<Record<NodeId, { title: string; subtitle?: string }>>;
};

type GraphCanvasProps = {
  mode: ViewMode;
  workflowTopology: Topology;
  knowledgeTopology: Topology;
  focus: Anchor | null;
  anchors: Anchor[];
  selectedAnchors: Anchor[];
  contextNodeIds: NodeId[];
  contextEdgeIds: string[];
  questions: Question[];
  activeQuestionId: string | null;
  template?: GraphCanvasTemplate;
  onBrowse: (anchor: Anchor, additive: boolean, point: GraphPoint) => void;
  onContextMenu: (anchor: Anchor, point: GraphPoint) => void;
  onClearSelection: () => void;
  onMarkerInteraction: () => void;
  onQuestion: (id: string) => void;
  onNodeHover?: (anchor: Anchor) => void;
  onNodeLeave?: () => void;
};

type GraphPoint = { x: number; y: number };
type GraphCamera = { x: number; y: number; zoom: number };
type GraphDrag = {
  pointerId: number;
  x: number;
  y: number;
  camera: GraphCamera;
  moved: boolean;
};
type GraphGesture = { center: GraphPoint; distance: number };

const GRAPH_INITIAL_CAMERA: GraphCamera = { x: 0, y: 0, zoom: 1 };

function graphViewportPoint(svg: SVGSVGElement, x: number, y: number): GraphPoint | undefined {
  const transform = svg.getScreenCTM();
  return transform ? new DOMPoint(x, y).matrixTransform(transform.inverse()) : undefined;
}

function graphTouchGesture(points: ReadonlyMap<number, GraphPoint>): GraphGesture | undefined {
  const [first, second] = points.values();
  if (!first) return;
  if (!second) return { center: first, distance: 0 };
  return {
    center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
    distance: Math.hypot(second.x - first.x, second.y - first.y),
  };
}

function graphWorkPosition(id: WorkId, topology: Topology): GraphPoint {
  const sequence: Record<WorkId, GraphPoint> = {
    w1: { x: 150, y: 155 },
    w2: { x: 445, y: 155 },
    w3: { x: 740, y: 155 },
    w4: { x: 1035, y: 155 },
    w5: { x: 1035, y: 365 },
    w6: { x: 740, y: 365 },
    w7: { x: 445, y: 365 },
    w8: { x: 150, y: 365 },
    w9: { x: 150, y: 365 },
  };
  const tree: Record<WorkId, GraphPoint> = {
    w1: { x: 105, y: 265 },
    w2: { x: 300, y: 265 },
    w3: { x: 495, y: 265 },
    w4: { x: 690, y: 265 },
    w5: { x: 885, y: 145 },
    w6: { x: 885, y: 385 },
    w7: { x: 1090, y: 145 },
    w8: { x: 1090, y: 385 },
    w9: { x: 1090, y: 265 },
  };
  const graph: Record<WorkId, GraphPoint> = {
    w1: { x: 105, y: 265 },
    w2: { x: 300, y: 265 },
    w3: { x: 495, y: 265 },
    w4: { x: 690, y: 265 },
    w5: { x: 885, y: 145 },
    w6: { x: 885, y: 385 },
    w7: { x: 1090, y: 265 },
    w8: { x: 1090, y: 145 },
    w9: { x: 1090, y: 435 },
  };
  switch (topology) {
    case "sequence":
      return sequence[id];
    case "tree":
      return tree[id];
    case "graph":
      return graph[id];
  }
}

function graphKnowledgePosition(
  id: KnowledgeId,
  topology: Topology,
): GraphPoint {
  if (topology === "sequence") {
    const index = knowledgeIdsFor("sequence").indexOf(id);
    const row = Math.floor(index / 3),
      column = row % 2 === 0 ? index % 3 : 2 - (index % 3);
    return { x: 160 + column * 440, y: 150 + row * 150 };
  }
  if (topology === "tree") {
    const tree: Record<KnowledgeId, GraphPoint> = {
      k1: { x: 140, y: 300 },
      k2: { x: 425, y: 150 },
      k3: { x: 425, y: 250 },
      k4: { x: 720, y: 250 },
      k5: { x: 425, y: 350 },
      k7: { x: 720, y: 350 },
      k6: { x: 1010, y: 350 },
      k8: { x: 425, y: 450 },
      k9: { x: 720, y: 450 },
    };
    return tree[id];
  }
  const positions: Record<KnowledgeId, GraphPoint> = {
    k1: { x: 165, y: 150 },
    k2: { x: 425, y: 150 },
    k3: { x: 165, y: 300 },
    k4: { x: 425, y: 300 },
    k5: { x: 750, y: 150 },
    k6: { x: 1030, y: 300 },
    k7: { x: 750, y: 300 },
    k8: { x: 425, y: 450 },
    k9: { x: 880, y: 450 },
  };
  return positions[id];
}

function graphIsWorkId(id: NodeId): id is WorkId {
  return id.startsWith("w");
}

type GraphNodeMarkerBounds = { left: number; right: number };
function graphChatMarkerLayout({
  count,
  badgeWidth,
  anchorX,
  nodeBounds,
}: {
  count: number;
  badgeWidth: number;
  anchorX: number;
  nodeBounds?: GraphNodeMarkerBounds;
}) {
  if (nodeBounds) {
    const nodeWidth = nodeBounds.right - nodeBounds.left;
    const allowedLeft = nodeBounds.left + 0.1 * nodeWidth + 3.5,
      allowedRight = nodeBounds.right - 3.5;
    const available = Math.max(1, allowedRight - allowedLeft),
      width = Math.min(badgeWidth, available);
    const capacity = Math.max(1, Math.floor((available - width) / 12) + 1),
      visibleCount = Math.min(count, capacity);
    const stride =
      visibleCount > 1
        ? Math.min(width + 6, (available - width) / (visibleCount - 1))
        : 0;
    return {
      badgeWidth: width,
      stride,
      capacity,
      visibleCount,
      span: width + Math.max(0, visibleCount - 1) * stride,
      allowedLeft,
      allowedRight,
      rightCenter: allowedRight - width / 2,
      overlapping: visibleCount > 1 && stride < width,
    };
  }
  const visibleCount = Math.min(count, 7),
    stride = count > 3 ? 14 : badgeWidth + 6,
    span = badgeWidth + Math.max(0, visibleCount - 1) * stride;
  return {
    badgeWidth,
    stride,
    capacity: 7,
    visibleCount,
    span,
    allowedLeft: anchorX + badgeWidth / 2 - span,
    allowedRight: anchorX + badgeWidth / 2,
    rightCenter: anchorX,
    overlapping: count > 3,
  };
}

type GraphChatMarkerGroupProps = {
  anchor: Anchor;
  point: GraphPoint;
  nodeBounds?: GraphNodeMarkerBounds;
  groups: ReturnType<typeof graphChatGroups>;
  activeQuestionId: string | null;
  viewportKey: string;
  onQuestion: (id: string) => void;
  onContextMenu: (anchor: Anchor, point: GraphPoint) => void;
  onMarkerInteraction: () => void;
};

function GraphChatMarkerGroup({
  anchor,
  point,
  nodeBounds,
  groups,
  activeQuestionId,
  viewportKey,
  onQuestion,
  onContextMenu,
  onMarkerInteraction,
}: GraphChatMarkerGroupProps): React.ReactElement | null {
  const requestedBadgeWidth = Math.max(
    38,
    ...groups.map((group) => 24 + String(group.count).length * 7),
  );
  const layout = graphChatMarkerLayout({
    count: groups.length,
    badgeWidth: requestedBadgeWidth,
    anchorX: point.x,
    nodeBounds,
  });
  const { badgeWidth, stride, visibleCount, overlapping: stacked } = layout;
  const latestStart = Math.max(0, groups.length - visibleCount),
    latestStartRef = React.useRef(latestStart);
  latestStartRef.current = latestStart;
  const markerRef = React.useRef<SVGGElement | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentTreeRef = React.useRef<string | null>(null);
  const [hoverIndex, setHoverIndex] = React.useState<number | null>(null);
  const hoverRef = React.useRef(Math.max(0, groups.length - 1));
  const keyboardTreeRef = React.useRef<string | null>(null);
  const pointerInsideRef = React.useRef(false);
  const pointerFocusRef = React.useRef(false);
  const [windowStart, setWindowStart] = React.useState(latestStart);
  const [placement, setPlacement] = React.useState<{
    x: number;
    y: number;
    lift: -22 | 22;
  }>({ x: 0, y: 0, lift: -22 });
  const placementRef = React.useRef(placement);
  placementRef.current = placement;
  const [tooltip, setTooltip] = React.useState<{
    text: string;
    point: GraphPoint;
  } | null>(null);
  const tooltipId = React.useId();
  const identity = groups
    .map((group) => `${group.treeId}:${group.entry.id}:${group.count}`)
    .join("|");
  const hideTooltip = (): void => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    currentTreeRef.current = null;
    setTooltip(null);
  };
  const collapse = (): void => {
    hideTooltip();
    setHoverIndex(null);
    keyboardTreeRef.current = null;
    setWindowStart(latestStartRef.current);
  };
  React.useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );
  React.useEffect(() => {
    const clear = (): void => collapse();
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    return () => {
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, []);
  React.useEffect(() => {
    collapse();
    hoverRef.current = Math.max(0, groups.length - 1);
  }, [identity, viewportKey]);
  React.useLayoutEffect(() => {
    const element = markerRef.current,
      svg = element?.ownerSVGElement;
    if (!element || !svg) return;
    const measure = (): void => {
      const matrix = element.getScreenCTM();
      if (!matrix) return;
      const screen = new DOMPoint(0, 0).matrixTransform(matrix);
      const bounds = svg.getBoundingClientRect(),
        scale = Math.hypot(matrix.a, matrix.b) || 1;
      // Remove our previous local correction before evaluating the anchor again.
      const rawX = screen.x - placementRef.current.x * scale,
        rawY = screen.y - placementRef.current.y * scale;
      const leftSpace = (rawX - bounds.left) / scale,
        rightSpace = (bounds.right - rawX) / scale;
      const x = nodeBounds
        ? 0
        : Math.max(0, layout.span - badgeWidth / 2 + 4 - leftSpace) -
          Math.max(0, badgeWidth / 2 + 4 - rightSpace);
      const topMargin = nodeBounds
        ? 17
        : stacked
          ? groups.length > layout.capacity
            ? 60
            : 42
          : 17;
      const y = Math.max(0, topMargin - (rawY - bounds.top) / scale);
      const lift: -22 | 22 = (rawY - bounds.top) / scale + y >= 42 ? -22 : 22;
      setPlacement((previous) =>
        Math.abs(previous.x - x) < 0.2 &&
        Math.abs(previous.y - y) < 0.2 &&
        previous.lift === lift
          ? previous
          : { x, y, lift },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [
    viewportKey,
    point.x,
    point.y,
    visibleCount,
    badgeWidth,
    stride,
    groups.length,
    nodeBounds?.left,
    nodeBounds?.right,
    layout.span,
  ]);
  const activate = (
    index: number,
    element: Element,
    source: "pointer" | "keyboard" = "pointer",
  ): void => {
    onMarkerInteraction();
    const group = groups[index];
    if (!group) return;
    keyboardTreeRef.current = source === "keyboard" ? group.treeId : null;
    hoverRef.current = index;
    setHoverIndex(index);
    setWindowStart((previous) =>
      index < previous
        ? index
        : index >= previous + visibleCount
          ? index - visibleCount + 1
          : previous,
    );
    if (currentTreeRef.current === group.treeId) return;
    hideTooltip();
    currentTreeRef.current = group.treeId;
    timerRef.current = setTimeout(() => {
      if (currentTreeRef.current !== group.treeId) return;
      const badge = Array.from(
        markerRef.current?.querySelectorAll<SVGGElement>("[data-tree-id]") ??
          [],
      ).find(
        (candidate) => candidate.getAttribute("data-tree-id") === group.treeId,
      );
      const target = badge ?? (element.isConnected ? element : null);
      if (!target) return;
      const bounds = target.getBoundingClientRect();
      const halfWidth = Math.min(155, (window.innerWidth - 24) / 2);
      setTooltip({
        text: firstQuestionPreview(group.root.title),
        point: {
          x: Math.max(
            halfWidth + 12,
            Math.min(
              window.innerWidth - halfWidth - 12,
              bounds.left + bounds.width / 2,
            ),
          ),
          y: Math.max(12, Math.min(window.innerHeight - 100, bounds.top - 50)),
        },
      });
      timerRef.current = null;
    }, 500);
  };
  React.useEffect(() => {
    const element = markerRef.current;
    if (!element || (!stacked && groups.length <= visibleCount)) return;
    const wheel = (event: WheelEvent): void => {
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      const next =
        (hoverRef.current + (delta > 0 ? 1 : -1) + groups.length) %
        groups.length;
      activate(next, element);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [identity, stacked, visibleCount, onMarkerInteraction]);
  const open = (index: number): void => {
    const group = groups[index];
    if (group) {
      collapse();
      onQuestion(group.entry.id);
    }
  };
  const keyDown = (
    event: React.KeyboardEvent<SVGGElement>,
    index: number,
  ): void => {
    const group = groups[index];
    if (!group) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      open(index);
    } else if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      event.stopPropagation();
      collapse();
      const bounds = event.currentTarget.getBoundingClientRect();
      onContextMenu(
        { kind: "question", id: group.entry.id },
        {
          x: bounds.left + bounds.width / 2,
          y: bounds.top + bounds.height / 2,
        },
      );
    } else if (
      (stacked || groups.length > visibleCount) &&
      (event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowUp")
    ) {
      event.preventDefault();
      event.stopPropagation();
      const next =
        (index +
          (event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1) +
          groups.length) %
        groups.length;
      activate(next, event.currentTarget, "keyboard");
      requestAnimationFrame(() => {
        const target = Array.from(
          markerRef.current?.querySelectorAll<SVGGElement>("[data-tree-id]") ??
            [],
        ).find(
          (element) =>
            element.getAttribute("data-tree-id") === groups[next]?.treeId,
        );
        target?.focus();
      });
    } else if (event.key === "Escape") {
      event.stopPropagation();
      collapse();
    }
  };
  if (!groups.length) return null;
  const visible = groups
    .slice(windowStart, windowStart + visibleCount)
    .map((group, index) => ({
      group,
      index: index + windowStart,
      slot: index,
    }));
  // Raising only the artwork leaves the hit strips fixed while the pointer moves.
  const ordered = stacked
    ? [
        ...visible.filter((item) => item.index !== hoverIndex),
        ...visible.filter((item) => item.index === hoverIndex),
      ]
    : visible;
  return (
    <>
      <g
        ref={markerRef}
        className={`graph-chat-marker-group ${stacked ? "graph-chat-marker-stack" : "graph-chat-marker-row"}`}
        transform={`translate(${layout.rightCenter + placement.x} ${point.y + placement.y})`}
        data-marker-anchor={anchorKey(anchor)}
        data-tree-count={groups.length}
        data-visible-start={windowStart}
        data-capacity={layout.capacity}
        data-visible-count={visibleCount}
        data-allowed-left={layout.allowedLeft}
        data-allowed-right={layout.allowedRight}
        data-node-left={nodeBounds?.left}
        data-node-right={nodeBounds?.right}
        onMouseLeave={() => {
          pointerInsideRef.current = false;
          const focused = document.activeElement;
          if (
            keyboardTreeRef.current &&
            focused instanceof SVGElement &&
            markerRef.current?.contains(focused) &&
            focused.matches(":focus-visible")
          )
            hideTooltip();
          else collapse();
        }}
        onPointerEnter={() => {
          pointerInsideRef.current = true;
          onMarkerInteraction();
        }}
        onPointerMove={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {ordered.map(({ group, index, slot }) => {
          const expanded = stacked && index === hoverIndex;
          const center = (slot - visibleCount + 1) * stride;
          const hitX = -badgeWidth / 2;
          const hitWidth =
            stacked && slot < visibleCount - 1 ? stride : badgeWidth;
          return (
            <g
              key={group.treeId}
              className={`graph-chat-marker ${group.entry.id === activeQuestionId ? "is-current" : ""} ${expanded ? "is-expanded" : ""}`}
              transform={`translate(${center} 0)`}
              role="button"
              tabIndex={0}
              data-tree-id={group.treeId}
              data-question-count={group.count}
              data-entry-question={group.entry.id}
              data-marker-anchor={anchorKey(anchor)}
              aria-label={`打开对话树：${firstQuestionPreview(group.root.title)}，${group.count}个对话`}
              aria-describedby={
                tooltip && currentTreeRef.current === group.treeId
                  ? tooltipId
                  : undefined
              }
              onMouseEnter={(event) => activate(index, event.currentTarget)}
              onFocus={(event) => {
                if (
                  !pointerFocusRef.current &&
                  event.currentTarget.matches(":focus-visible")
                )
                  activate(index, event.currentTarget, "keyboard");
              }}
              onBlur={() => {
                if (keyboardTreeRef.current === group.treeId) {
                  keyboardTreeRef.current = null;
                  if (!pointerInsideRef.current) collapse();
                }
                if (currentTreeRef.current === group.treeId) hideTooltip();
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                keyboardTreeRef.current = null;
                pointerFocusRef.current = true;
                requestAnimationFrame(() => {
                  pointerFocusRef.current = false;
                });
                hideTooltip();
                onMarkerInteraction();
              }}
              onClick={(event) => {
                event.stopPropagation();
                open(index);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                collapse();
                onContextMenu(
                  { kind: "question", id: group.entry.id },
                  { x: event.clientX, y: event.clientY },
                );
              }}
              onKeyDown={(event) => keyDown(event, index)}
            >
              <g
                className="graph-chat-marker-art"
                transform={
                  expanded ? `translate(0 ${placement.lift})` : undefined
                }
                pointerEvents="none"
              >
                <rect
                  className="graph-chat-badge-body"
                  x={-badgeWidth / 2}
                  y="-13"
                  width={badgeWidth}
                  height="26"
                  rx="12"
                />
                <path
                  className="graph-chat-badge-icon"
                  d={`M ${-badgeWidth / 2 + 8} -4h10v7h-4l-3 3v-3h-3z`}
                />
                <text className="graph-chat-badge-count" x="7" y="4">
                  {group.count}
                </text>
              </g>
              <rect
                className="graph-chat-marker-hit"
                x={hitX}
                y="-14"
                width={hitWidth}
                height="29"
                fill="transparent"
              />
              {expanded && (
                <rect
                  className="graph-chat-marker-hit graph-chat-expanded-hit"
                  x={-badgeWidth / 2}
                  y={placement.lift - 14}
                  width={badgeWidth}
                  height="28"
                  fill="transparent"
                />
              )}
            </g>
          );
        })}
        {groups.length > layout.capacity && (
          <text
            className="graph-chat-stack-hint"
            x={-((visibleCount - 1) * stride) / 2}
            y={placement.lift < 0 ? -45 : 45}
            textAnchor="middle"
            pointerEvents="none"
          >
            共{groups.length}棵 · 滚轮切换
          </text>
        )}
      </g>
      {tooltip &&
        ReactDOM.createPortal(
          <div
            className="graph-chat-tooltip"
            id={tooltipId}
            role="tooltip"
            data-marker-anchor={anchorKey(anchor)}
            style={{ left: tooltip.point.x, top: tooltip.point.y }}
          >
            {tooltip.text}
          </div>,
          document.body,
        )}
    </>
  );
}

function GraphCanvas(props: GraphCanvasProps): React.ReactElement {
  const {
    mode,
    workflowTopology,
    knowledgeTopology,
    focus,
    anchors,
    selectedAnchors,
    contextNodeIds,
    contextEdgeIds,
    questions,
    activeQuestionId,
    template,
    onBrowse,
    onContextMenu,
    onClearSelection,
    onMarkerInteraction,
    onQuestion,
    onNodeHover,
    onNodeLeave,
  } = props;
  const topology = workflowTopology;
  const [cameras, setCameras] = React.useState<Record<string, GraphCamera>>({});
  const [collapsed, setCollapsed] = React.useState(false);
  const [sceneHeight, setSceneHeight] = React.useState(550);
  const surface = React.useRef<HTMLDivElement | null>(null);
  const graphic = React.useRef<SVGSVGElement>(null);
  const scene = React.useRef<SVGGElement>(null);
  const drag = React.useRef<GraphDrag | null>(null);
  const touchPoints = React.useRef(new Map<number, GraphPoint>());
  const suppressBlankClick = React.useRef(false);
  React.useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || entry.contentRect.width === 0) return;
      setSceneHeight(
        Math.max(
          330,
          Math.min(
            600,
            (1200 * entry.contentRect.height) / entry.contentRect.width,
          ),
        ),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const viewKey =
    mode === "workflow"
      ? `workflow:${workflowTopology}`
      : `knowledge:${knowledgeTopology}:${workflowTopology}`;
  const camera = cameras[viewKey] ?? GRAPH_INITIAL_CAMERA;
  const setCamera = React.useCallback((update: React.SetStateAction<GraphCamera>): void => {
    setCameras((previous) => ({
      ...previous,
      [viewKey]: typeof update === "function" ? update(previous[viewKey] ?? GRAPH_INITIAL_CAMERA) : update,
    }));
  }, [viewKey]);
  const workIds = workflowIds(topology);
  const knowledgeNodes =
    mode === "knowledge"
      ? knowledgeIdsFor(knowledgeTopology).map((id) => getNode(id))
      : GRAPH_NODES.filter((node) => node.kind === "knowledge");
  const flowEdges = graphEdges(topology).filter(
    (edge) => edge.kind !== "knowledge",
  );
  const knowledgeEdges = knowledgeEdgesFor(knowledgeTopology);
  const visibleWorkIds = React.useMemo(() => {
    if (topology !== "tree" || !collapsed) return workIds;
    const hidden = new Set<NodeId>();
    const visit = (id: NodeId): void => {
      flowEdges
        .filter((edge) => edge.source === id && edge.kind !== "retry")
        .forEach((edge) => {
          if (!hidden.has(edge.target)) {
            hidden.add(edge.target);
            visit(edge.target);
          }
        });
    };
    visit("w3");
    return workIds.filter((id) => !hidden.has(id));
  }, [topology, collapsed]);
  const visibleWorkSet = new Set<NodeId>(visibleWorkIds);
  const hiddenCount = workIds.length - visibleWorkIds.length;
  React.useEffect(() => {
    if (!focus || topology !== "tree") return;
    const ids =
      focus.kind === "node"
        ? [focus.id]
        : focus.kind === "edge"
          ? allEdges()
              .filter((edge) => edge.id === focus.id)
              .flatMap((edge) => [edge.source, edge.target])
          : [];
    if (ids.some((id) => graphIsWorkId(id) && !visibleWorkSet.has(id)))
      setCollapsed(false);
  }, [focus, topology]);

  const directNodeIds = new Set<NodeId>();
  const directEdgeIds = new Set<string>();
  const currentEdges = [...flowEdges, ...knowledgeEdges, ...attachmentEdges()];
  for (const anchor of [...selectedAnchors, ...(focus ? [focus] : [])]) {
    if (anchor.kind === "node") directNodeIds.add(anchor.id);
    if (anchor.kind === "edge") {
      const edge =
        currentEdges.find((candidate) => candidate.id === anchor.id) ??
        allEdges().find((candidate) => candidate.id === anchor.id);
      if (edge) {
        directNodeIds.add(edge.source);
        directNodeIds.add(edge.target);
        directEdgeIds.add(edge.id);
      }
    }
  }
  const relatedIds = new Set<NodeId>(directNodeIds);
  const relatedEdgeIds = new Set<string>(directEdgeIds);
  for (const id of directNodeIds) {
    getNode(id).related.forEach((related) => relatedIds.add(related));
    for (const edge of currentEdges) {
      if (edge.source === id || edge.target === id) {
        relatedEdgeIds.add(edge.id);
        relatedIds.add(edge.source);
        relatedIds.add(edge.target);
      }
    }
  }
  const hasGraphSelection = directNodeIds.size > 0 || directEdgeIds.size > 0;
  const selected = (anchor: Anchor): boolean =>
    anchors.some((item) => anchorKey(item) === anchorKey(anchor));
  const isFocus = (anchor: Anchor): boolean =>
    focus !== null && anchorKey(focus) === anchorKey(anchor);
  const isSelected = (anchor: Anchor): boolean =>
    selectedAnchors.some((item) => anchorKey(item) === anchorKey(anchor));
  const zoom = (amount: number): void => {
    const next = Math.min(1.8, Math.max(0.55, camera.zoom * amount));
    setCamera({
      zoom: next,
      x: 600 - ((600 - camera.x) * next) / camera.zoom,
      y: sceneHeight / 2 - ((sceneHeight / 2 - camera.y) * next) / camera.zoom,
    });
  };
  const templateMode = template !== undefined;
  const zoomTemplate = React.useCallback((amount: number, origin: GraphPoint, target = origin): void => {
    setCamera((previous) => {
      const next = canvasZoomAt({ x: previous.x, y: previous.y, scale: previous.zoom }, origin, amount);
      return { x: next.x + target.x - origin.x, y: next.y + target.y - origin.y, zoom: next.scale };
    });
  }, [setCamera]);
  React.useEffect(() => {
    const element = graphic.current;
    if (!templateMode || !element) return;
    const onWheel = (event: WheelEvent): void => {
      const target = graphViewportPoint(element, event.clientX, event.clientY);
      if (!target) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      zoomTemplate(Math.exp(-event.deltaY * unit * 0.002), target);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [templateMode, zoomTemplate]);
  const zoomTemplateCenter = (amount: number): void => zoomTemplate(amount, { x: 600, y: sceneHeight / 2 });
  const fitTemplate = (): void => {
    const bounds = scene.current?.getBBox();
    if (!bounds?.width || !bounds.height) {
      setCamera(GRAPH_INITIAL_CAMERA);
      return;
    }
    const margin = 36;
    const zoom = Math.max(CANVAS_MIN_ZOOM, Math.min(
      1.15,
      (1200 - margin * 2) / bounds.width,
      (sceneHeight - margin * 2) / bounds.height,
    ));
    setCamera({
      x: 600 - (bounds.x + bounds.width / 2) * zoom,
      y: sceneHeight / 2 - (bounds.y + bounds.height / 2) * zoom,
      zoom,
    });
  };
  const templateKeyDown = (event: React.KeyboardEvent<SVGSVGElement>): void => {
    if (event.target !== event.currentTarget) return;
    const arrows: Record<string, GraphPoint> = {
      ArrowLeft: { x: 48, y: 0 },
      ArrowRight: { x: -48, y: 0 },
      ArrowUp: { x: 0, y: 48 },
      ArrowDown: { x: 0, y: -48 },
    };
    const movement = arrows[event.key];
    if (movement) setCamera((previous) => ({
      ...previous, x: previous.x + movement.x, y: previous.y + movement.y,
    }));
    else if (event.key === "+" || event.key === "=") zoomTemplateCenter(1.2);
    else if (event.key === "-") zoomTemplateCenter(1 / 1.2);
    else if (event.key === "0") fitTemplate();
    else return;
    event.preventDefault();
  };
  const startGraphTouch = (event: React.PointerEvent<SVGSVGElement>): void => {
    const point = graphViewportPoint(event.currentTarget, event.clientX, event.clientY);
    if (!point) return;
    const points = touchPoints.current;
    suppressBlankClick.current = points.size > 0;
    points.set(event.pointerId, point);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveGraphTouch = (event: React.PointerEvent<SVGSVGElement>): void => {
    const points = touchPoints.current;
    if (!points.has(event.pointerId)) return;
    const point = graphViewportPoint(event.currentTarget, event.clientX, event.clientY);
    const previous = graphTouchGesture(points);
    if (!point || !previous) return;
    points.set(event.pointerId, point);
    const next = graphTouchGesture(points);
    if (!next) return;
    const factor = previous.distance > 1 && next.distance > 1 ? next.distance / previous.distance : 1;
    if (factor !== 1 || Math.hypot(next.center.x - previous.center.x, next.center.y - previous.center.y) > 4) {
      suppressBlankClick.current = true;
    }
    zoomTemplate(factor, previous.center, next.center);
  };
  const endGraphTouch = (event: React.PointerEvent<SVGSVGElement>): void => {
    touchPoints.current.delete(event.pointerId);
  };
  const keyAction = (
    event: React.KeyboardEvent<SVGGElement>,
    action: () => void,
  ): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      action();
    }
  };
  const elementCenter = (element: Element): GraphPoint => {
    const bounds = element.getBoundingClientRect();
    return {
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    };
  };
  const browseMouse = (
    event: React.MouseEvent<SVGGElement>,
    anchor: Anchor,
  ): void => {
    event.stopPropagation();
    onBrowse(anchor, event.shiftKey, { x: event.clientX, y: event.clientY });
  };
  const showContextMenu = (
    event: React.MouseEvent<SVGGElement>,
    anchor: Anchor,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    onContextMenu(anchor, { x: event.clientX, y: event.clientY });
  };
  const browseKey = (
    event: React.KeyboardEvent<SVGGElement>,
    anchor: Anchor,
  ): void => {
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu(anchor, elementCenter(event.currentTarget));
    } else
      keyAction(event, () =>
        onBrowse(anchor, event.shiftKey, elementCenter(event.currentTarget)),
      );
  };
  const questionMarker = (
    anchor: Anchor,
    point: GraphPoint,
    nodeBounds?: GraphNodeMarkerBounds,
  ): React.ReactNode => {
    const groups = graphChatGroups({ questions, anchor, activeQuestionId });
    if (!groups.length) return null;
    const origin =
      anchor.kind === "node" ? pointFor(anchor.id) : { x: 0, y: 0 };
    markerOverlays.push({
      anchor,
      point: { x: origin.x + point.x, y: origin.y + point.y },
      groups,
      nodeBounds,
    });
    return null;
  };
  const markerOverlays: Array<{
    anchor: Anchor;
    point: GraphPoint;
    groups: ReturnType<typeof graphChatGroups>;
    nodeBounds?: GraphNodeMarkerBounds;
  }> = [];
  const pointFor = (id: NodeId): GraphPoint => {
    if (graphIsWorkId(id)) {
      if (mode === "knowledge") {
        if (topology === "sequence") {
          const index = workIds.indexOf(id);
          const gap = 1080 / Math.max(1, workIds.length);
          return { x: 60 + gap * (index + 0.5), y: sceneHeight - 49 };
        }
        const miniature: Record<WorkId, GraphPoint> = {
          w1: { x: 105, y: sceneHeight - 51 },
          w2: { x: 280, y: sceneHeight - 51 },
          w3: { x: 455, y: sceneHeight - 51 },
          w4: { x: 630, y: sceneHeight - 51 },
          w5: { x: 805, y: sceneHeight - 77 },
          w6: { x: 805, y: sceneHeight - 25 },
          w7: {
            x: topology === "graph" ? 960 : 1050,
            y: topology === "graph" ? sceneHeight - 51 : sceneHeight - 77,
          },
          w8: { x: 1050, y: sceneHeight - 25 },
          w9: { x: 1105, y: sceneHeight - 51 },
        };
        return miniature[id];
      }
      const point = graphWorkPosition(id, topology);
      if (topology === "graph" && id === "w9")
        return { x: point.x, y: sceneHeight - 154 };
      return {
        x: point.x,
        y: 70 + ((point.y - 145) * (sceneHeight - 240)) / 290,
      };
    }
    if (mode === "knowledge") {
      const point = graphKnowledgePosition(id, knowledgeTopology);
      return {
        x: point.x,
        y:
          knowledgeTopology === "sequence"
            ? 70 + ((point.y - 150) * (sceneHeight - 230)) / 300
            : 50 + ((point.y - 150) * (sceneHeight - 210)) / 300,
      };
    }
    const index = knowledgeNodes.findIndex((node) => node.id === id);
    return index < 5
      ? { x: 160 + index * 220, y: sceneHeight - 92 }
      : { x: 270 + (index - 5) * 220, y: sceneHeight - 25 };
  };
  const workHeight = Math.max(64, Math.min(92, (sceneHeight - 170) / 3.5));
  const knowledgeHeight =
    mode === "knowledge" && knowledgeTopology === "tree"
      ? Math.min(64, Math.max(28, (sceneHeight - 210) / 3 - 10))
      : mode === "knowledge" && knowledgeTopology === "sequence"
        ? Math.min(64, Math.max(36, (sceneHeight - 230) / 2.5))
        : Math.min(64, Math.max(46, (sceneHeight - 150) / 3.5));
  const attachedHeight = Math.min(38, Math.max(28, sceneHeight * 0.062));
  const drawEdge = (edge: GraphEdge, compact = false): React.ReactNode => {
    if (edge.kind === "attachment") return null;
    if (
      edge.kind !== "knowledge" &&
      (!visibleWorkSet.has(edge.source) || !visibleWorkSet.has(edge.target))
    )
      return null;
    const start = pointFor(edge.source),
      end = pointFor(edge.target);
    const anchor: Anchor = { kind: "edge", id: edge.id };
    const active = isFocus(anchor),
      added = selected(anchor),
      included = contextEdgeIds.includes(edge.id);
    const picked = isSelected(anchor),
      relevant = relatedEdgeIds.has(edge.id);
    const dx = end.x - start.x,
      dy = end.y - start.y;
    let path = "";
    let label: GraphPoint = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2,
    };
    if (edge.kind === "retry") {
      const loopY = compact ? sceneHeight - 118 : 4;
      const offset = compact ? 19 : workHeight / 2;
      path = `M ${start.x - 10} ${start.y - offset} C ${start.x - 10} ${loopY}, ${end.x - 10} ${loopY}, ${end.x - 10} ${end.y - offset - 1}`;
      label = {
        x: compact ? (start.x + end.x) / 2 : Math.min((start.x + end.x) / 2, 605),
        y: compact ? sceneHeight - 110 : loopY + 34,
      };
    } else if (Math.abs(dx) < 80) {
      const sign = dy >= 0 ? 1 : -1;
      const offset =
        edge.kind === "knowledge"
          ? knowledgeHeight / 2
          : compact
            ? 19
            : workHeight / 2;
      path = `M ${start.x} ${start.y + sign * offset} C ${start.x} ${start.y + dy * 0.5}, ${end.x} ${start.y + dy * 0.5}, ${end.x} ${end.y - sign * offset}`;
      label = { x: start.x + 36, y: (start.y + end.y) / 2 };
    } else {
      const sign = dx >= 0 ? 1 : -1;
      const offset = edge.kind === "knowledge" ? 89 : compact ? 46 : 91;
      const x1 = start.x + sign * offset,
        x2 = end.x - sign * offset;
      const midpoint = (x1 + x2) / 2;
      path = `M ${x1} ${start.y} C ${midpoint} ${start.y}, ${midpoint} ${end.y}, ${x2} ${end.y}`;
      if (!compact && edge.kind !== "knowledge" && Math.abs(dy) < 20 && Math.abs(x2 - x1) < 90) {
        label = { x: midpoint, y: start.y - workHeight / 2 - 14 };
      }
    }
    return (
      <g
        key={edge.id}
        className={`graph-edge edge-${edge.kind} ${edge.id.startsWith("ks-") || edge.id.startsWith("kt-") ? "edge-learning" : ""} ${active ? "is-focused" : ""} ${added ? "is-added" : ""} ${included ? "is-included" : ""} ${picked ? "is-selected" : ""} ${relevant ? "is-related" : ""} ${hasGraphSelection && !relevant ? "is-dimmed" : ""}`}
        data-edge={edge.id}
        data-relation-role={
          edge.id.startsWith("ks-") || edge.id.startsWith("kt-")
            ? "learning-organization"
            : "source-relation"
        }
        role="button"
        tabIndex={0}
        aria-label={`关系：${anchorLabel(anchor, questions)}，${edge.label}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => browseMouse(event, anchor)}
        onContextMenu={(event) => showContextMenu(event, anchor)}
        onKeyDown={(event) => browseKey(event, anchor)}
        onPointerEnter={() => onNodeHover?.(anchor)}
        onPointerLeave={() => onNodeLeave?.()}
      >
        <title>
          {edge.label} · {edge.description}
        </title>
        <path
          className="graph-edge-line"
          d={path}
          markerEnd={`url(#graph-arrow-${edge.kind === "knowledge" ? "knowledge" : edge.kind === "retry" ? "retry" : "work"})`}
        />
        <path className="graph-edge-hit" d={path} />
        {!compact && (
          <g
            className="graph-edge-label"
            transform={`translate(${label.x} ${label.y - 9})`}
          >
            <rect
              x={-Math.max(64, edge.label.length * 11 + 14) / 2}
              y="-10"
              width={Math.max(64, edge.label.length * 11 + 14)}
              height="20"
              rx="7"
            />
            <text textAnchor="middle" y="4">
              {edge.label}
            </text>
          </g>
        )}
        {questionMarker(anchor, { x: label.x, y: label.y + 16 })}
      </g>
    );
  };
  const drawNode = (node: GraphNode, compact = false): React.ReactNode => {
    const point = pointFor(node.id),
      anchor: Anchor = { kind: "node", id: node.id };
    const content = template?.nodeContent[node.id];
    const title = content?.title ?? node.title;
    const subtitle = content?.subtitle ?? node.subtitle;
    const work = node.kind === "work",
      attached = mode === "workflow" && !work;
    const width = compact ? 104 : attached ? 180 : work ? 182 : 190;
    const height = compact
      ? 38
      : attached
        ? attachedHeight
        : work
          ? workHeight
          : knowledgeHeight;
    const active = isFocus(anchor),
      added = selected(anchor),
      included = contextNodeIds.includes(node.id);
    const relevant = relatedIds.has(node.id);
    const picked = isSelected(anchor);
    const denseKnowledge = !work && !attached && height < 48;
    const learningIndex =
      mode === "knowledge" && knowledgeTopology === "sequence"
        ? knowledgeNodes.findIndex((candidate) => candidate.id === node.id) + 1
        : null;
    return (
      <g
        key={node.id}
        transform={`translate(${point.x} ${point.y})`}
        data-node={node.id}
        className={`graph-node node-${node.kind} ${node.status === "failed" ? "node-failed" : ""} ${compact ? "node-compact" : ""} ${attached ? "node-attached" : ""} ${denseKnowledge ? "node-dense-knowledge" : ""} ${active ? "is-focused" : ""} ${added ? "is-added" : ""} ${included ? "is-included" : ""} ${relevant ? "is-related" : ""} ${picked ? "is-selected" : ""} ${hasGraphSelection && !relevant ? "is-dimmed" : ""}`}
        role="button"
        tabIndex={0}
        aria-label={`${work ? "工作步骤" : "知识点"}：${title}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => browseMouse(event, anchor)}
        onContextMenu={(event) => showContextMenu(event, anchor)}
        onKeyDown={(event) => browseKey(event, anchor)}
      >
        <title>
          {title} · {templateMode ? subtitle : node.description}
        </title>
        <rect
          className="graph-node-halo"
          x={-width / 2 - 5}
          y={-height / 2 - 5}
          width={width + 10}
          height={height + 10}
          rx={work ? 19 : height / 2 + 5}
        />
        <rect
          className="graph-node-body"
          x={-width / 2}
          y={-height / 2}
          width={width}
          height={height}
          rx={work ? 14 : height / 2}
        />
        {work && !compact ? (
          <>
            <text
              className="graph-step-number"
              x={-width / 2 + 15}
              y={-height / 2 + 17}
            >
              {node.id.replace("w", "").padStart(2, "0")}
            </text>
            <text
              className="graph-step-status"
              x={width / 2 - 15}
              y={-height / 2 + 17}
              textAnchor="end"
            >
              {node.status === "failed"
                ? "发现问题"
                : node.status === "open"
                  ? "待验证"
                  : "已记录"}
            </text>
            <text className="graph-node-title" x={-width / 2 + 15} y="4">
              {title}
            </text>
            <text
              className="graph-node-subtitle"
              x={-width / 2 + 15}
              y={height / 2 - 10}
            >
              {subtitle}
            </text>
          </>
        ) : (
          <>
            {!compact && (
              <g
                className="graph-knowledge-symbol"
                transform={`translate(${-width / 2 + 22} 0)`}
              >
                {learningIndex !== null ? (
                  <text
                    className="graph-learning-index"
                    textAnchor="middle"
                    y="5"
                  >
                    {learningIndex}
                  </text>
                ) : (
                  <>
                    <path d="M0 -7L6 0L0 7L-6 0Z" />
                    <circle r="1.4" />
                  </>
                )}
              </g>
            )}
            <text
              className="graph-node-title"
              x={compact ? 0 : -width / 2 + 39}
              y={attached || compact || denseKnowledge ? 5 : -3}
              textAnchor={compact ? "middle" : undefined}
            >
              {title}
            </text>
            {!attached && !compact && !denseKnowledge && (
              <text className="graph-node-subtitle" x={-width / 2 + 39} y="16">
                {subtitle}
              </text>
            )}
          </>
        )}
        {picked && (
          <g
            className="graph-selection-check"
            transform={`translate(${width / 2 - 8} ${height / 2 - 2})`}
            pointerEvents="none"
          >
            <circle r="10" />
            <path d="M-4 0l3 3 6-6" />
          </g>
        )}
        {questionMarker(
          anchor,
          { x: 0, y: -height / 2 - 12 },
          { left: point.x - width / 2, right: point.x + width / 2 },
        )}
        {topology === "tree" && node.id === "w3" && !compact && (
          <g
            className="graph-collapse"
            role="button"
            tabIndex={0}
            transform={`translate(0 ${height / 2 + 26})`}
            aria-label={
              collapsed ? `展开 ${hiddenCount} 个后续步骤` : "折叠此处分支"
            }
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setCollapsed((value) => !value);
            }}
            onKeyDown={(event) =>
              keyAction(event, () => setCollapsed((value) => !value))
            }
          >
            <rect x="-57" y="-12" width="114" height="24" rx="12" />
            <text y="4" textAnchor="middle">
              {collapsed ? `＋ 展开 ${hiddenCount} 步` : "− 折叠分支"}
            </text>
          </g>
        )}
      </g>
    );
  };
  const attachmentLines = (): React.ReactNode => {
    const halfHeight = (node: GraphNode): number =>
      node.kind === "work"
        ? mode === "knowledge"
          ? 19
          : workHeight / 2
        : mode === "workflow"
          ? attachedHeight / 2
          : knowledgeHeight / 2;
    return attachmentEdges()
      .filter(
        (edge) =>
          relatedEdgeIds.has(edge.id) ||
          contextEdgeIds.includes(edge.id) ||
          selected({ kind: "edge", id: edge.id }),
      )
      .map((edge) => {
        const source = getNode(edge.source),
          target = getNode(edge.target);
        if (
          (source.kind === "work" && !visibleWorkSet.has(source.id)) ||
          (target.kind === "work" && !visibleWorkSet.has(target.id))
        )
          return null;
        const start = pointFor(source.id),
          end = pointFor(target.id),
          direction = end.y >= start.y ? 1 : -1;
        const startY = start.y + direction * halfHeight(source),
          endY = end.y - direction * halfHeight(target);
        const middleY = (startY + endY) / 2;
        const path = `M ${start.x} ${startY} C ${start.x} ${middleY}, ${end.x} ${middleY}, ${end.x} ${endY}`;
        const anchor: Anchor = { kind: "edge", id: edge.id };
        const active = isFocus(anchor),
          added = selected(anchor),
          included = contextEdgeIds.includes(edge.id);
        const picked = isSelected(anchor),
          relevant = relatedEdgeIds.has(edge.id);
        return (
          <g
            key={edge.id}
            data-edge={edge.id}
            className={`graph-attachment ${active ? "is-focused" : ""} ${added ? "is-added" : ""} ${included ? "is-included" : ""} ${picked ? "is-selected" : ""} ${relevant ? "is-related" : ""} ${hasGraphSelection && !relevant ? "is-dimmed" : ""}`}
            role="button"
            tabIndex={0}
            aria-label={`跨图关系：${anchorLabel(anchor, questions)}，${edge.label}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => browseMouse(event, anchor)}
            onContextMenu={(event) => showContextMenu(event, anchor)}
            onKeyDown={(event) => browseKey(event, anchor)}
          >
            <title>
              {edge.label} · {edge.description}
            </title>
            <path className="graph-attachment-line" d={path} />
            <path className="graph-attachment-hit" d={path} />
            {active && (
              <g
                className="graph-attachment-label"
                transform={`translate(${(start.x + end.x) / 2} ${middleY - 12})`}
              >
                <rect x="-43" y="-10" width="86" height="20" rx="7" />
                <text textAnchor="middle" y="4">
                  {edge.label}
                </text>
              </g>
            )}
            {questionMarker(anchor, {
              x: (start.x + end.x) / 2,
              y: middleY + 13,
            })}
          </g>
        );
      });
  };
  const mapLabel = mode === "workflow" ? "工作流与附着知识图谱" : "知识图谱与工作实例";
  return (
    <div
      className={`graph-canvas graph-mode-${mode} ${sceneHeight < 430 ? "graph-dense" : ""}`}
    >
      <div className="graph-svg-wrap" ref={surface}>
        {topology === "tree" && collapsed && (
          <button className="graph-unfold" onClick={() => setCollapsed(false)}>
            展开 {hiddenCount} 步
          </button>
        )}
        <svg
          ref={graphic}
          className="graph-svg"
          viewBox={`0 0 1200 ${sceneHeight}`}
          data-workflow-topology={workflowTopology}
          data-knowledge-topology={knowledgeTopology}
          aria-label={templateMode ? `${mapLabel}画布。方向键移动，正负号缩放，0 适合画布` : mapLabel}
          role={templateMode ? "region" : undefined}
          tabIndex={templateMode ? 0 : undefined}
          onKeyDown={templateMode ? templateKeyDown : undefined}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (templateMode && event.pointerType === "touch") {
              startGraphTouch(event);
              return;
            }
            suppressBlankClick.current = false;
            drag.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              camera,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (templateMode && event.pointerType === "touch") {
              moveGraphTouch(event);
              return;
            }
            const current = drag.current;
            if (!current || current.pointerId !== event.pointerId) return;
            if (
              Math.hypot(event.clientX - current.x, event.clientY - current.y) >
              4
            )
              current.moved = true;
            if (!current.moved) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            const factor = Math.max(
              1200 / bounds.width,
              sceneHeight / bounds.height,
            );
            setCamera({
              ...current.camera,
              x: current.camera.x + (event.clientX - current.x) * factor,
              y: current.camera.y + (event.clientY - current.y) * factor,
            });
          }}
          onPointerUp={(event) => {
            if (templateMode && event.pointerType === "touch") {
              endGraphTouch(event);
              return;
            }
            if (drag.current?.pointerId === event.pointerId) {
              suppressBlankClick.current = drag.current.moved;
              drag.current = null;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
          onPointerCancel={(event) => {
            suppressBlankClick.current = true;
            if (templateMode && event.pointerType === "touch") {
              endGraphTouch(event);
              return;
            }
            drag.current = null;
          }}
          onLostPointerCapture={templateMode ? endGraphTouch : undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (suppressBlankClick.current) {
              suppressBlankClick.current = false;
              return;
            }
            onClearSelection();
          }}
        >
          <defs>
            <pattern
              id="graph-grid"
              width="24"
              height="24"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1" cy="1" r=".8" fill="var(--hair-strong)" />
            </pattern>
            <marker
              id="graph-arrow-work"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path
                d="M1 1L8 5L1 9"
                fill="none"
                stroke="var(--work-line)"
                strokeWidth="1.5"
              />
            </marker>
            <marker
              id="graph-arrow-knowledge"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path
                d="M1 1L8 5L1 9"
                fill="none"
                stroke="var(--knowledge)"
                strokeWidth="1.5"
              />
            </marker>
            <marker
              id="graph-arrow-retry"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path
                d="M1 1L8 5L1 9"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="1.5"
              />
            </marker>
          </defs>
          <rect
            width="1200"
            height={sceneHeight}
            fill="url(#graph-grid)"
            className="graph-grid-background"
          />
          <g
            transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}
          >
            <g className="graph-scene" key={viewKey} ref={scene}>
              {mode === "workflow" ? (
                <>
                  <path
                    className="graph-layer-divider"
                    d={`M64 ${sceneHeight - 146}H${topology === "graph" ? 970 : 1136}`}
                  />
                  <text
                    className="graph-layer-label"
                    x="64"
                    y={sceneHeight - 122}
                  >
                    相关知识{" "}
                  </text>
                  {attachmentLines()}
                  {flowEdges.map((edge) => drawEdge(edge))}
                  {visibleWorkIds.map((id) => {
                    const node = getNode(id);
                    return node ? drawNode(node) : null;
                  })}
                  {knowledgeNodes.map((node) => drawNode(node))}
                </>
              ) : (
                <>
                  {knowledgeTopology !== "graph" && (
                    <text className="graph-learning-label" x="64" y="23">
                      {knowledgeTopology === "sequence"
                        ? "建议学习顺序"
                        : "学习分支"}
                      <tspan className="graph-learning-label-note">
                        {" "}
                        · 学习组织方式，可按需要调整
                      </tspan>
                    </text>
                  )}
                  <rect
                    className="graph-instance-band"
                    x="43"
                    y={sceneHeight - 113}
                    width="1114"
                    height="110"
                    rx="18"
                  />
                  <text
                    className="graph-layer-label"
                    x="64"
                    y={sceneHeight - 94}
                  >
                    工作实例{" "}
                    <tspan className="graph-layer-note">
                      ·{" "}
                      {topology === "sequence"
                        ? "顺序"
                        : topology === "tree"
                          ? "分支"
                          : "图结构"}
                    </tspan>
                  </text>
                  {attachmentLines()}
                  {knowledgeEdges.map((edge) => drawEdge(edge))}
                  {flowEdges.map((edge) => drawEdge(edge, true))}
                  {knowledgeNodes.map((node) => drawNode(node))}
                  {visibleWorkIds.map((id) => {
                    const node = getNode(id);
                    return node ? drawNode(node, true) : null;
                  })}
                </>
              )}
              <g className="graph-chat-marker-overlay">
                {markerOverlays.map((marker) => (
                  <GraphChatMarkerGroup
                    key={anchorKey(marker.anchor)}
                    anchor={marker.anchor}
                    point={marker.point}
                    groups={marker.groups}
                    nodeBounds={marker.nodeBounds}
                    activeQuestionId={activeQuestionId}
                    viewportKey={`${viewKey}:${camera.x}:${camera.y}:${camera.zoom}:${sceneHeight}`}
                    onQuestion={onQuestion}
                    onContextMenu={onContextMenu}
                    onMarkerInteraction={onMarkerInteraction}
                  />
                ))}
              </g>
            </g>
          </g>
        </svg>
        {templateMode ? (
          <div className="canvas-zoom" aria-label="画布缩放">
            <button type="button" aria-label="缩小画布" onClick={() => zoomTemplateCenter(1 / 1.2)}
              disabled={camera.zoom <= CANVAS_MIN_ZOOM}>−</button>
            <output aria-label="当前缩放比例">{Math.round(camera.zoom * 100)}%</output>
            <button type="button" aria-label="放大画布" onClick={() => zoomTemplateCenter(1.2)}
              disabled={camera.zoom >= CANVAS_MAX_ZOOM}>+</button>
            <button type="button" aria-label="适合画布" title="适合画布" onClick={fitTemplate}>
              <Glyph name="focus" size={16} />
            </button>
          </div>
        ) : <div className="graph-navigation" aria-label="画布缩放">
          <button onClick={() => zoom(1 / 1.15)} aria-label="缩小图谱">
            −
          </button>
          <span>{Math.round(camera.zoom * 100)}%</span>
          <button onClick={() => zoom(1.15)} aria-label="放大图谱">
            ＋
          </button>
          <i />
          <button
            onClick={() => setCamera(GRAPH_INITIAL_CAMERA)}
            aria-label="重置图谱视角"
            title="重置图谱视角"
          >
            ⌖
          </button>
        </div>}
      </div>
    </div>
  );
}

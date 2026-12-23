type MindMapNode = { label: string; children: MindMapNode[]; sourceRefs?: string[] };
type CanvasMapField = "mindMap" | "workflow" | "knowledgeMap";
type CanvasPoint = { x: number; y: number };
type CanvasMapItem = CanvasPoint & {
  node: MindMapNode;
  field: CanvasMapField;
  path: number[];
  key: string;
  width: number;
  height: number;
  branch: number;
  lane: number;
  role: "standard" | "work" | "detail" | "concept";
};
type CanvasMapEdge = {
  from: CanvasMapItem;
  to: CanvasMapItem;
  ref: string;
  directed: boolean;
  role: "progression" | "branch" | "concept";
  basis: "structure" | "label" | "source";
};
type CanvasCurve = { d: string; midpoint: CanvasPoint };

const CANVAS_NODE_WIDTH = 228;
const CANVAS_NODE_HEIGHT = 96;
// Two percent-encoded Unicode labels of up to 80 code points, plus both paths.
const CANVAS_ANCHOR_REF_LIMIT = 2048;
const WORKFLOW_GRAPH_COLUMN = 344;
const WORKFLOW_GRAPH_CARD_HEIGHT = 84;
const WORKFLOW_GRAPH_BRANCH_WIDTH = 208;
const WORKFLOW_GRAPH_BRANCH_HEIGHT = 62;
const WORKFLOW_GRAPH_BRANCH_GAP = 66;
const WORKFLOW_GRAPH_LANE_STEP = 100;

function canvasPathKey(path: number[]): string {
  return path.length ? path.join(".") : "root";
}

function canvasItemKey(field: CanvasMapField, path: number[]): string {
  return `${field}:${canvasPathKey(path)}`;
}

function canvasNodeAnchorRef(field: CanvasMapField, item: Pick<CanvasMapItem, "path" | "node">): string {
  return `node:${canvasItemKey(field, item.path)}:${encodeURIComponent(item.node.label)}`;
}

function canvasEdgeAnchorRef(
  fromField: CanvasMapField,
  from: Pick<CanvasMapItem, "path" | "node">,
  toField: CanvasMapField,
  to: Pick<CanvasMapItem, "path" | "node">,
): string {
  return `edge:${canvasItemKey(fromField, from.path)}:${canvasItemKey(toField, to.path)}:${encodeURIComponent(from.node.label)}:${encodeURIComponent(to.node.label)}`;
}

function canvasMapItem(node: MindMapNode, field: CanvasMapField, path: number[], x: number, y: number): CanvasMapItem {
  return {
    node, field, path, key: canvasItemKey(field, path), x, y,
    width: CANVAS_NODE_WIDTH, height: CANVAS_NODE_HEIGHT, branch: path[0] ?? 0, lane: 0, role: "standard",
  };
}

function canvasMapEdge(
  from: CanvasMapItem, to: CanvasMapItem, directed: boolean, role: CanvasMapEdge["role"],
  basis: CanvasMapEdge["basis"] = "structure",
): CanvasMapEdge {
  return { from, to, ref: canvasEdgeAnchorRef(from.field, from, to.field, to), directed, role, basis };
}

function flattenCanvasGraphTree(node: MindMapNode, path: number[] = []): Array<{ node: MindMapNode; path: number[] }> {
  const items = [{ node, path }];
  node.children.forEach((child, index) => items.push(...flattenCanvasGraphTree(child, [...path, index])));
  return items;
}

function normalizeCanvasGraphLabel(label: string): string {
  return label.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function canvasGraphLabelIncludes(label: string, term: string): boolean {
  const compact = term.replace(/ /g, "");
  if (compact.length < 2) return false;
  // A short term such as HTTP should not match HTTPS or HTTPServer.
  if (/^[a-z0-9 ]+$/.test(term)) return new RegExp(`(?:^|[^a-z0-9])${term}(?:$|[^a-z0-9])`, "u").test(label);
  return label.replace(/ /g, "").includes(compact);
}

function buildCanvasWorkflowGraph(workflow: MindMapNode | null, knowledgeMap: MindMapNode | null) {
  const items: CanvasMapItem[] = [];
  const edges: CanvasMapEdge[] = [];
  if (!workflow) return { items, edges };

  const steps = workflow.children.map((node, index) => {
    const path = [index];
    const item = { ...canvasMapItem(node, "workflow", path, (index + 1) * WORKFLOW_GRAPH_COLUMN, 0),
      role: "work" as const, height: WORKFLOW_GRAPH_CARD_HEIGHT };
    const descendants = flattenCanvasGraphTree(node, path).slice(1);
    const refs = new Set([node, ...descendants.map((detail) => detail.node)].flatMap((part) => part.sourceRefs ?? []));
    return {
      item, descendants, refs, label: normalizeCanvasGraphLabel(node.label),
      detailLabels: descendants.map((detail) => normalizeCanvasGraphLabel(detail.node.label)),
      upper: 0, lower: 0,
    };
  });
  const refUses = new Map<string, number>();
  for (const { refs } of steps) {
    for (const ref of refs) refUses.set(ref, (refUses.get(ref) ?? 0) + 1);
  }

  const root = { ...canvasMapItem(workflow, "workflow", [], 0, 0), role: "work" as const, height: WORKFLOW_GRAPH_CARD_HEIGHT };
  items.push(root, ...steps.map((step) => step.item));
  steps.forEach(({ item }, index) => edges.push(canvasMapEdge(steps[index - 1]?.item ?? root, item, true, "progression")));
  const byKey = new Map(items.map((item) => [item.key, item]));

  function pickSide(step: typeof steps[number]): 1 | -1 {
    if (step.upper === step.lower) return step.item.branch % 2 === 0 ? 1 : -1;
    return step.lower < step.upper ? 1 : -1;
  }
  function placeBranch(
    step: typeof steps[number], side: 1 | -1, node: MindMapNode, field: CanvasMapField, path: number[],
    role: "detail" | "concept",
  ): CanvasMapItem {
    const lane = side > 0 ? ++step.lower : -(++step.upper);
    const distance = WORKFLOW_GRAPH_BRANCH_GAP + (Math.abs(lane) - 1) * WORKFLOW_GRAPH_LANE_STEP;
    const x = step.item.x + (side < 0 ? -8 : 36);
    const y = side < 0 ? -WORKFLOW_GRAPH_BRANCH_HEIGHT - distance : WORKFLOW_GRAPH_CARD_HEIGHT + distance;
    const item = {
      ...canvasMapItem(node, field, path, x, y), branch: step.item.branch, lane, role,
      width: WORKFLOW_GRAPH_BRANCH_WIDTH, height: WORKFLOW_GRAPH_BRANCH_HEIGHT,
    };
    items.push(item);
    byKey.set(item.key, item);
    return item;
  }

  if (knowledgeMap) {
    const concepts = flattenCanvasGraphTree(knowledgeMap).slice(knowledgeMap.children.length ? 1 : 0);
    for (const { node, path } of concepts) {
      const term = normalizeCanvasGraphLabel(node.label);
      const matches = steps.flatMap((step) => {
        const labelMatch = !term ? 0 : step.label === term ? 4 : step.detailLabels.includes(term) ? 3
          : canvasGraphLabelIncludes(step.label, term) ? 2
          : step.detailLabels.some((detail) => canvasGraphLabelIncludes(detail, term)) ? 1 : 0;
        // A fragment cited across several steps cannot distinguish which of those steps is relevant.
        const specificRefs = new Set((node.sourceRefs ?? []).filter((ref) => refUses.get(ref) === 1 && step.refs.has(ref))).size;
        return labelMatch || specificRefs ? [{ step, labelMatch, specificRefs }] : [];
      }).sort((a, b) => b.labelMatch - a.labelMatch || b.specificRefs - a.specificRefs || a.step.item.branch - b.step.item.branch);
      const primary = matches[0];
      if (!primary) {
        const parent = byKey.get(canvasItemKey("knowledgeMap", path.slice(0, -1)));
        const parentStep = parent && steps[parent.branch];
        if (parent && parentStep) {
          const concept = placeBranch(parentStep, parent.lane < 0 ? -1 : 1, node, "knowledgeMap", path, "concept");
          edges.push(canvasMapEdge(parent, concept, false, "concept"));
        }
        continue;
      }
      const concept = placeBranch(primary.step, pickSide(primary.step), node, "knowledgeMap", path, "concept");
      edges.push(canvasMapEdge(primary.step.item, concept, false, "concept", primary.labelMatch ? "label" : "source"));
      const secondary = matches.find((match) => match !== primary && match.labelMatch > 0);
      if (secondary) edges.push(canvasMapEdge(secondary.step.item, concept, false, "concept", "label"));
    }
  }

  for (const step of steps) {
    const sides = new Map<number, 1 | -1>();
    for (const { node, path } of step.descendants) {
      const firstChild = path[1]!;
      const side = sides.get(firstChild) ?? pickSide(step);
      sides.set(firstChild, side);
      const item = placeBranch(step, side, node, "workflow", path, "detail");
      const parent = byKey.get(canvasItemKey("workflow", path.slice(0, -1))) ?? step.item;
      edges.push(canvasMapEdge(parent, item, false, "branch"));
    }
  }

  // Shift both halves into positive graph coordinates so fit and zoom can use the same bounds.
  const offset = -Math.min(0, ...items.map((item) => item.y));
  for (const item of items) item.y += offset;
  return { items, edges };
}

function canvasCubic(start: CanvasPoint, a: CanvasPoint, b: CanvasPoint, end: CanvasPoint): CanvasCurve {
  return {
    d: `M${start.x} ${start.y} C${a.x} ${a.y}, ${b.x} ${b.y}, ${end.x} ${end.y}`,
    midpoint: {
      x: (start.x + 3 * a.x + 3 * b.x + end.x) / 8,
      y: (start.y + 3 * a.y + 3 * b.y + end.y) / 8,
    },
  };
}

function canvasBranchCurve(from: CanvasMapItem, to: CanvasMapItem, directed: boolean): CanvasCurve {
  const inset = directed ? 7 : 0;
  if (from.x === to.x) {
    const sign = to.y >= from.y ? 1 : -1;
    const x = from.x + from.width / 2;
    const y1 = from.y + (sign > 0 ? from.height : 0);
    const y2 = to.y + (sign > 0 ? 0 : to.height) - sign * inset;
    const mid = (y1 + y2) / 2;
    return canvasCubic({ x, y: y1 }, { x, y: mid }, { x, y: mid }, { x, y: y2 });
  }
  const rightward = from.x < to.x;
  const x1 = from.x + (rightward ? from.width : 0);
  const x2 = to.x + (rightward ? -inset : to.width + inset);
  const y1 = from.y + from.height / 2;
  const y2 = to.y + to.height / 2;
  const mid = (x1 + x2) / 2;
  return canvasCubic({ x: x1, y: y1 }, { x: mid, y: y1 }, { x: mid, y: y2 }, { x: x2, y: y2 });
}

function canvasWorkflowCurve({ from, to, role }: CanvasMapEdge): CanvasCurve {
  const fromCX = from.x + from.width / 2, fromCY = from.y + from.height / 2;
  const toCX = to.x + to.width / 2, toCY = to.y + to.height / 2;
  if (role === "progression") {
    const x1 = from.x + from.width, x2 = to.x - 7, dx = x2 - x1;
    return canvasCubic({ x: x1, y: fromCY }, { x: x1 + dx * .32, y: fromCY - 16 },
      { x: x2 - dx * .32, y: toCY - 16 }, { x: x2, y: toCY });
  }

  const side = to.lane < 0 ? -1 : 1;
  const sameColumn = from.branch === to.branch;
  const y1 = side < 0 ? from.y : from.y + from.height;
  const y2 = side < 0 ? to.y + to.height : to.y;
  if (sameColumn && Math.abs(to.lane - from.lane) === 1) {
    const x1 = fromCX + (from.lane === 0 ? -18 : 0), mid = (y1 + y2) / 2;
    return canvasCubic({ x: x1, y: y1 }, { x: x1 + side * 36, y: mid },
      { x: toCX - side * 25, y: mid }, { x: toCX, y: y2 });
  }
  if (sameColumn) {
    // A single outward arc skirts any closer cards in the same column.
    const x1 = from.x + from.width, x2 = to.x + to.width;
    const outer = Math.max(x1, x2) + 66;
    const startY = fromCY + (from.lane === 0 ? side * 18 : 0);
    return canvasCubic({ x: x1, y: startY }, { x: outer, y: startY }, { x: outer, y: toCY }, { x: x2, y: toCY });
  }

  // A concept can have a second relevant step. Use the gap between the trunk and the closest branch row.
  const sign = fromCX < toCX ? 1 : -1;
  const x2 = sign > 0 ? to.x : to.x + to.width;
  const gutter = x2 - sign * 34;
  const crossY = y1 + side * 38;
  const archY = crossY + side * 12;
  const depart = fromCX + sign * 50;
  const arrive = gutter - sign * 24;
  return {
    d: `M${fromCX} ${y1} C${fromCX} ${crossY}, ${depart - sign * 24} ${crossY}, ${depart} ${crossY} `
      + `C${(depart + arrive) / 2} ${archY}, ${(depart + arrive) / 2} ${archY}, ${arrive} ${crossY} `
      + `C${gutter} ${crossY}, ${gutter} ${crossY + side * 16}, ${gutter} ${crossY + side * 30} `
      + `C${gutter} ${toCY - side * 21}, ${gutter} ${toCY}, ${x2} ${toCY}`,
    midpoint: { x: (depart + arrive) / 2, y: crossY + side * 9 },
  };
}

function canvasGraphHighlights(items: CanvasMapItem[], edges: CanvasMapEdge[], anchors: string[]) {
  const selection = new Set(anchors);
  const chosenNodes = new Set(items.filter((item) => selection.has(canvasNodeAnchorRef(item.field, item))).map((item) => item.key));
  const nodes = new Set(chosenNodes);
  const relations = new Set<string>();
  for (const { from, to, ref } of edges) {
    if (!selection.has(ref) && !chosenNodes.has(from.key) && !chosenNodes.has(to.key)) continue;
    relations.add(ref);
    nodes.add(from.key);
    nodes.add(to.key);
  }
  return { nodes, relations, active: nodes.size > 0 };
}

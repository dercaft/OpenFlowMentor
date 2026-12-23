const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const vm = require('node:vm');

const outputDirectory = mkdtempSync(join(tmpdir(), 'teachme-v4-model-'));
const outputFile = join(outputDirectory, 'model.js');
try {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    '--strict', '--noUncheckedIndexedAccess', '--skipLibCheck',
    '--target', 'ES2020', '--module', 'none', '--moduleResolution', 'node',
    '--outFile', outputFile, join(__dirname, 'model.ts'), join(__dirname, 'canvas-graph.ts')
  ], { cwd: __dirname, stdio: 'pipe' });
} catch (error) {
  rmSync(outputDirectory, { recursive: true, force: true });
  if (error.stdout) process.stderr.write(error.stdout);
  throw error;
}
const compiledModel = readFileSync(outputFile, 'utf8');
after(() => rmSync(outputDirectory, { recursive: true, force: true }));

function model() {
  const context = vm.createContext({});
  vm.runInContext(compiledModel, context, { filename: 'model.js' });
  return expression => vm.runInContext(expression, context);
}

test('custom workflow relationship view keeps the whole trunk horizontal and preserves evidenced branches', () => {
  const run = model();
  const graph = JSON.parse(run(`JSON.stringify((() => {
    const n = (label, children = [], sourceRefs = []) => ({label, children, sourceRefs});
    const workflow = n("流程总览", [
      n("先做DNS查询", [n("检查缓存", [n("查看记录")], ["one"])], ["shared"]),
      n("使用HTTPS连接", [], ["shared"]), n("核对DNS结果"),
      ...Array.from({ length: 7 }, (_, i) => n("步骤 " + i)),
    ]);
    const knowledge = n("网页知识", [
      n("DNS", [n("递归解析")]), n("缓存策略", [], ["one"]), n("HTTP"), n("HTTPS"), n("证据不明确", [], ["shared"]),
    ]);
    const {items, edges} = buildCanvasWorkflowGraph(workflow, knowledge);
    return {items, edges: edges.map(e => ({...e, curve: canvasWorkflowCurve(e)}))};
  })())`));
  const {items, edges} = graph;
  const trunk = items.filter(item => item.role === 'work');
  assert.equal(trunk.length, 11);
  assert(trunk.every((item, index) => item.y === trunk[0].y && (index === 0 || item.x > trunk[index - 1].x + trunk[index - 1].width)));
  const concepts = items.filter(item => item.role === 'concept');
  assert.deepEqual(concepts.map(item => item.node.label), ['DNS', '递归解析', '缓存策略', 'HTTPS']);
  assert(concepts.some(item => item.y < trunk[0].y) && concepts.some(item => item.y > trunk[0].y + trunk[0].height));
  assert.equal(edges.filter(e => e.to.node.label === 'DNS').length, 2);
  assert.equal(edges.find(e => e.to.node.label === '缓存策略').basis, 'source');
  assert.equal(edges.find(e => e.to.node.label === '递归解析').from.node.label, 'DNS');
  assert.equal(edges.find(e => e.to.node.label === '查看记录').from.node.label, '检查缓存');
  assert.equal(new Set(items.map(item => item.key)).size, items.length, 'nodes at the same path in different fields remain distinct');
  for (const edge of edges) {
    assert.match(edge.curve.d, /^M[^A-Z]+ C/);
    assert(!/[HLV]/.test(edge.curve.d));
    assert(Number.isFinite(edge.curve.midpoint.x) && Number.isFinite(edge.curve.midpoint.y));
  }
  for (const [index, a] of items.entries()) for (const b of items.slice(index + 1)) {
    assert(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
      `cards do not overlap: ${a.node.label} / ${b.node.label}`);
  }
});

test('custom graph highlights one hop, unions multiple selections, and ignores stale references', () => {
  const run = model();
  const result = JSON.parse(run(`JSON.stringify((() => {
    const n = (label, children = []) => ({label, children});
    const {items, edges} = buildCanvasWorkflowGraph(n("流程", [n("检查 DNS"), n("获取网页"), n("渲染网页")]),
      n("网络", [n("DNS")]));
    const node = name => items.find(item => item.node.label === name);
    const ref = name => canvasNodeAnchorRef(node(name).field, node(name));
    const edge = edges.find(item => item.to.node.label === "DNS");
    const summarize = refs => {
      const result = canvasGraphHighlights(items, edges, refs);
      return {active: result.active, labels: items.filter(item => result.nodes.has(item.key)).map(item => item.node.label),
        edges: result.relations.size};
    };
    return [summarize([ref("检查 DNS")]), summarize([ref("检查 DNS"), ref("渲染网页")]),
      summarize([edge.ref]), summarize(["node:workflow:0:old"])];
  })())`));
  assert.deepEqual(result, [
    {active: true, labels: ['流程', '检查 DNS', '获取网页', 'DNS'], edges: 3},
    {active: true, labels: ['流程', '检查 DNS', '获取网页', '渲染网页', 'DNS'], edges: 4},
    {active: true, labels: ['检查 DNS', 'DNS'], edges: 1},
    {active: false, labels: [], edges: 0},
  ]);
});

test('dialogue file import preserves raw Markdown and transcript roles', () => {
  const run = model();
  const parse = (text, name) => JSON.parse(run(`JSON.stringify(parseImportedDialogue(${JSON.stringify(text)}, ${JSON.stringify(name)}))`));
  const markdown = '# Notes\r\n\n<script>alert(1)</script>\n';
  assert.deepEqual(parse('\uFEFF' + markdown, 'notes.MARKDOWN'), { title: 'notes', content: markdown });
  const turns = [
    { role: 'user', text: 'Why?' },
    { author: { name: 'assistant' }, content: [{ type: 'text', text: 'First.' }, { type: 'text', text: 'Then.' }] },
  ];
  const dialogue = 'user: Why?\n\nassistant: First.\nThen.';
  assert.deepEqual(parse(JSON.stringify(turns), 'input.json'), { title: 'input', content: dialogue });
  for (const field of ['turns', 'conversation', 'messages']) {
    const input = { title: 'Session', [field]: turns };
    assert.deepEqual(parse(JSON.stringify(input), 'input.json'), { title: 'Session', content: dialogue });
  }
  const exportObject = { events: [{ type: 'tool', result: { exitCode: 0 } }] };
  assert.equal(parse(JSON.stringify(exportObject), 'agent.json').content, JSON.stringify(exportObject, null, 2));
  assert.equal(parse(JSON.stringify({ transcript: dialogue }), 'archive.json').content, dialogue);
});

test('dialogue file import rejects empty, invalid, binary and overlong content', () => {
  const run = model();
  const parse = (text, name) => run(`parseImportedDialogue(${JSON.stringify(text)}, ${JSON.stringify(name)}).content`);
  for (const text of ['', 'null', '[]', '{}', '"  "', '{"title":"empty","messages":[]}']) {
    assert.throws(() => parse(text, 'empty.json'), /没有可分析的对话/);
  }
  assert.throws(() => parse('{broken', 'invalid.json'), /JSON 格式无效/);
  assert.throws(() => parse('a\0b', 'binary.txt'), /无效字符/);
  assert.throws(() => parse('"a\\ud800b"', 'invalid.json'), /无效字符/);
  assert.throws(() => parse('text', 'archive.exe'), /请选择/);
  const transcript = '🙂'.repeat(12000);
  assert.equal(parse(JSON.stringify({ text: transcript }), 'at-limit.json'), transcript);
  assert.throws(() => parse(transcript + '字', 'over-limit.txt'), /超过 12000 字/);
});

test('seed has one root per tree and an evidence-backed answer per sample', () => {
  const run = model();
  assert.equal(run('makeSeed().trees.length'), 2);
  assert.equal(run('makeSeed().questions.length'), 5);
  assert.equal(run('parseLearningState(makeSeed()) !== null'), true);
  assert.equal(run('makeSeed().questions.every(q => q.answer !== null)'), true);
  assert.equal(run('makeSeed().trees.every(t => makeSeed().questions.filter(q => q.treeId === t.id && q.parentId === null).length === 1)'), true);
});

test('all three workflow structures retain their graph constraints', () => {
  const run = model();
  assert.equal(run('workflowIds("sequence").length'), 8);
  assert.equal(run('workflowIds("sequence").includes("w8")'), false);
  assert.equal(run('graphEdges("sequence").filter(e => e.kind !== "knowledge").every(e => e.kind === "flow")'), true);
  assert.equal(run('graphEdges("tree").filter(e => e.kind !== "knowledge").every(e => graphEdges("tree").filter(other => other.kind !== "knowledge" && other.target === e.target).length === 1)'), true);
  assert.equal(run('graphEdges("graph").filter(e => e.target === "w7").length'), 2);
  assert.equal(run('graphEdges("graph").some(e => e.kind === "retry" && e.description.includes("未发生"))'), true);
  assert.equal(run('new Set(allEdges().map(e => e.id)).size === allEdges().length'), true);
});

test('knowledge sequence connects all nine concepts in one suggested reading chain', () => {
  const run = model();
  run('const ids = knowledgeIdsFor("sequence"); const edges = knowledgeEdgesFor("sequence")');
  assert.equal(run('ids.join(",")'), 'k1,k2,k3,k4,k5,k7,k6,k8,k9');
  assert.equal(run('ids.length === 9 && new Set(ids).size === 9'), true);
  assert.equal(run('edges.length'), 8);
  assert.equal(run('edges.every((e,index) => e.source === ids[index] && e.target === ids[index + 1])'), true);
  assert.equal(run('edges.every(e => e.kind === "knowledge" && e.id.startsWith("ks-") && e.label === "建议学习顺序" && e.description.includes("不代表原始概念"))'), true);
});

test('knowledge tree has one root and four learning branches without merges or cycles', () => {
  const run = model();
  run('const ids = knowledgeIdsFor("tree"); const edges = knowledgeEdgesFor("tree")');
  assert.equal(run('ids.length === 9 && new Set(ids).size === 9'), true);
  assert.equal(run('edges.length'), 8);
  assert.equal(run('edges.filter(e => e.target === "k1").length'), 0);
  assert.equal(run('ids.filter(id => id !== "k1").every(id => edges.filter(e => e.target === id).length === 1)'), true);
  assert.equal(run('edges.filter(e => e.source === "k1").length'), 4);
  assert.equal(run('edges.map(e => `${e.source}-${e.target}`).join(",")'), 'k1-k2,k1-k3,k3-k4,k1-k5,k5-k7,k7-k6,k1-k8,k8-k9');
  assert.equal(run('edges.every(e => e.kind === "knowledge" && e.id.startsWith("kt-") && e.description.includes("不是原始材料"))'), true);
  assert.equal(run('(()=>{const reachable=new Set(["k1"]);for(let pass=0;pass<9;pass++)for(const e of edges)if(reachable.has(e.source))reachable.add(e.target);return reachable.size===9})()'), true);
});

test('knowledge graph keeps the original eight conceptual relations and nine concepts', () => {
  const run = model();
  assert.equal(run('knowledgeIdsFor("graph").length'), 9);
  assert.equal(run('knowledgeEdgesFor("graph").length'), 8);
  assert.equal(run('JSON.stringify(knowledgeEdgesFor("graph")) === JSON.stringify(graphEdges("sequence").filter(e => e.kind === "knowledge"))'), true);
  assert.equal(run('graphEdges("tree").every(e => !e.id.startsWith("ks-") && !e.id.startsWith("kt-"))'), true);
});

test('snapshots preserve independent workflow and knowledge organizations', () => {
  const run = model();
  run('const snapshot=buildSnapshot({anchors:[{kind:"node",id:"w4"},{kind:"node",id:"k1"}],questions:[],parentId:null,topology:"sequence",knowledgeTopology:"tree"})');
  assert.equal(run('snapshot.topology'), 'sequence');
  assert.equal(run('snapshot.knowledgeTopology'), 'tree');
  assert.equal(run('snapshot.edgeIds.includes("w4-w5") && !snapshot.edgeIds.includes("w4-w6")'), true);
  assert.equal(run('snapshot.edgeIds.includes("kt-k1-k2") && snapshot.edgeIds.includes("kt-k1-k8")'), true);
  assert.equal(run('!snapshot.edgeIds.includes("k1-k2") && !snapshot.edgeIds.some(id => id.startsWith("ks-"))'), true);
  assert.equal(run('buildSnapshot({anchors:[],questions:[],parentId:null,topology:"tree"}).knowledgeTopology'), 'graph');
});

test('derived knowledge edges are valid context anchors and survive storage restoration', () => {
  const run = model();
  for (const [topology,id] of [['sequence','ks-k5-k7'],['tree','kt-k5-k7']]) {
    run(`const seed_${topology}=makeSeed();seed_${topology}.questions[0].snapshot=buildSnapshot({anchors:[{kind:"edge",id:"${id}"}],questions:[],parentId:null,topology:"graph",knowledgeTopology:"${topology}"})`);
    assert.equal(run(`isAnchor({kind:"edge",id:"${id}"})`), true);
    assert.equal(run(`seed_${topology}.questions[0].snapshot.nodeIds.includes("k5") && seed_${topology}.questions[0].snapshot.nodeIds.includes("k7")`), true);
    assert.equal(run(`seed_${topology}.questions[0].snapshot.evidenceIds.includes("E07")`), true);
    assert.equal(run(`parseLearningState(JSON.parse(JSON.stringify(seed_${topology}))) !== null`), true);
  }
  assert.equal(run('new Set(allEdges().map(e => e.id)).size === allEdges().length'), true);
});

test('older snapshots without knowledge topology restore while invalid topology is rejected', () => {
  const run = model();
  run('const legacy=makeSeed();legacy.questions.forEach(q=>delete q.snapshot.knowledgeTopology)');
  assert.equal(run('parseLearningState(JSON.parse(JSON.stringify(legacy))) !== null'), true);
  run('legacy.questions[0].snapshot.knowledgeTopology="unknown"');
  assert.equal(run('parseLearningState(legacy)'), null);
});

test('context expands only one hop from explicit graph sources', () => {
  const run = model();
  run('const direct = buildSnapshot({anchors:[{kind:"node",id:"k3"}],questions:[],parentId:null,topology:"graph"})');
  assert.equal(run('direct.nodeIds.includes("k4")'), true);
  assert.equal(run('direct.nodeIds.includes("w5")'), true);
  assert.equal(run('direct.nodeIds.includes("k6")'), false);
  assert.equal(run('direct.nodeIds.includes("k8")'), false);
  assert.equal(run('direct.evidenceIds.includes("E06")'), true);
});

test('cross-graph attachment anchors include both endpoints and their evidence without recursive expansion', () => {
  const run = model();
  assert.equal(run('attachmentEdges().some(e => e.id === "w4-k3" && e.source === "w4" && e.target === "k3" && e.kind === "attachment")'), true);
  assert.equal(run('graphEdges("graph").some(e => e.kind === "attachment")'), false);
  assert.equal(run('allEdges().some(e => e.id === "w4-k3")'), true);
  run('const attachmentSnapshot = buildSnapshot({anchors:[{kind:"edge",id:"w4-k3"}],questions:[],parentId:null,topology:"graph"})');
  assert.equal(run('attachmentSnapshot.nodeIds.includes("w4") && attachmentSnapshot.nodeIds.includes("k3")'), true);
  assert.equal(run('attachmentSnapshot.edgeIds.includes("w4-k3")'), true);
  assert.equal(run('attachmentSnapshot.evidenceIds.includes("E04") && attachmentSnapshot.evidenceIds.includes("E06")'), true);
  assert.equal(run('attachmentSnapshot.nodeIds.includes("k6")'), false);
});

test('local storage restores a question anchored to a cross-graph attachment', () => {
  const run = model();
  run('const seed = makeSeed(); seed.questions[0].snapshot = buildSnapshot({anchors:[{kind:"edge",id:"w4-k3"}],questions:[],parentId:null,topology:"graph"})');
  assert.equal(run('parseLearningState(JSON.parse(JSON.stringify(seed))) !== null'), true);
});

test('continuations inherit ancestors while siblings need explicit references', () => {
  const run = model();
  run('const seed = makeSeed(); const q2 = seed.questions.find(q => q.id === "q2"); const q4 = seed.questions.find(q => q.id === "q4")');
  assert.equal(run('q4.parentId'), 'q2');
  assert.equal(run('q4.snapshot.ancestorIds.join(",")'), 'q1,q2');
  assert.equal(run('q4.snapshot.referenceIds.join(",")'), 'q3');
  assert.equal(run('q4.snapshot.anchors.some(a => a.kind === "node" && a.id === "k6")'), true);
  assert.equal(run('q2.snapshot.referenceIds.includes("q3")'), false);
  assert.equal(run('seed.questions.find(q => q.id === "q1").snapshot.nodeIds.includes("k6")'), false);
});

test('answers require exact demo prompts and supporting evidence', () => {
  const run = model();
  run('const snapshot = makeSeed().questions.find(q => q.id === "q4").snapshot');
  assert.equal(run('demoAnswer("这是任意新问题", snapshot)'), null);
  assert.equal(run('demoAnswer("事务能防止重复数据吗？", {...snapshot,evidenceIds:[]})'), null);
  assert.equal(run('typeof demoAnswer("事务能防止重复数据吗？",snapshot)'), 'string');
});

test('artifact anchors distinguish strategy and row while snapshots copy the state', () => {
  const run = model();
  run('const artifact = {kind:"artifact",id:"simulator",state:{strategy:"row",invalidAt:2}}; const snapshot = buildSnapshot({anchors:[artifact],questions:[],parentId:null,topology:"graph"})');
  assert.equal(run('anchorKey(artifact) !== anchorKey({...artifact,state:{strategy:"batch",invalidAt:2}})'), true);
  assert.equal(run('anchorKey(artifact) !== anchorKey({...artifact,state:{strategy:"row",invalidAt:3}})'), true);
  run('artifact.state.invalidAt = 3');
  assert.equal(run('snapshot.anchors[0].state.invalidAt'), 2);
  assert.equal(run('snapshot.artifactStates[0].state.invalidAt'), 2);
  assert.equal(run('anchorLabel({kind:"artifact",id:"simulator",state:{strategy:"batch",invalidAt:0}},[]).includes("全部有效")'), true);
});

test('experiment state accepts exactly the three-row simulator range', () => {
  const run = model();
  for (const invalidAt of [0,1,2,3]) assert.equal(run(`isExperimentState({strategy:"row",invalidAt:${invalidAt}})`), true);
  for (const invalidAt of [-1,4,0.5]) assert.equal(run(`isExperimentState({strategy:"batch",invalidAt:${invalidAt}})`), false);
  assert.equal(run('isExperimentState({strategy:"unknown",invalidAt:2})'), false);
});

test('graph chat badges split A1 and B2 and retain stable tree order', () => {
  const run = model();
  run(`
    const questions=[];const anchor={kind:'node',id:'w1'};
    function add(id,treeId,parentId,anchors){questions.push({id,treeId,parentId,title:id,answer:null,snapshot:buildSnapshot({anchors,questions,parentId,topology:'graph'}),createdAt:'2026-12-04T00:00:00.000Z',artifactIds:[]})}
    add('a1','a',null,[anchor]);add('b1','b',null,[anchor]);add('b2','b','b1',[]);
  `);
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:null}).map(g=>`${g.treeId}:${g.count}`).join(",")'), 'a:1,b:2');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"b2"}).map(g=>g.entry.id).join(",")'), 'a1,b1','an active question without the anchor is not an entry');
  run('questions[2].snapshot=buildSnapshot({anchors:[anchor],questions,parentId:"b1",topology:"graph"})');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"b2"}).map(g=>`${g.treeId}:${g.entry.id}`).join(",")'), 'a:a1,b:b2');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"b2"})[1].root.id'), 'b1');
});

test('graph chat entry finds the first anchored descendant even when the root does not cite it', () => {
  const run = model();
  run('const questions=makeSeed().questions;const anchor={kind:"node",id:"k6"}');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"q3"}).length'), 1);
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"q3"})[0].entry.id'), 'q4');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"q3"})[0].root.id'), 'q1');
  assert.equal(run('graphChatGroups({questions,anchor,activeQuestionId:"q3"})[0].count'), 4);
});

test('first-question preview has at most twenty Unicode code points without an ellipsis', () => {
  const run = model();
  assert.equal(run('firstQuestionPreview("1234567890123456789😀尾巴")'), '1234567890123456789😀');
  assert.equal(run('Array.from(firstQuestionPreview("😀".repeat(21))).length'), 20);
  assert.equal(run('firstQuestionPreview("甲\\r\\n乙\\n丙")'), '甲 乙 丙');
  assert.equal(run('firstQuestionPreview("短问题")'), '短问题');
});

test('learning import accepts demo exports with metadata and rejects invalid or raw sessions', () => {
  const run = model();
  assert.equal(run('parseLearningImport({...makeSeed(),application:"用以致学 V4",synthetic:true,exportedAt:"2026-12-04"}) !== null'), true);
  assert.equal(run('parseLearningImport({sessionId:"raw-session",messages:[]})'), null);
  assert.equal(run('parseLearningImport({version:4,trees:[],questions:[]})'), null);
  run('const bad=makeSeed();bad.questions[1].parentId="missing"');
  assert.equal(run('parseLearningImport(bad)'), null);
});

test('reimporting identical records is idempotent including legacy default knowledge topology', () => {
  const run = model();
  run('const current=makeSeed();const incoming=JSON.parse(JSON.stringify(current));incoming.questions.forEach(q=>delete q.snapshot.knowledgeTopology);const result=mergeLearningImport(current,incoming)');
  assert.equal(run('result.addedTrees'), 0);assert.equal(run('result.addedQuestions'), 0);assert.equal(run('result.skippedTrees'), 2);
  assert.equal(run('result.state.questions.length'), 5);assert.equal(run('parseLearningState(result.state) !== null'), true);
});

test('learning import safely merges new trees and cross-tree references without changing old snapshots', () => {
  const run = model();
  run(`
    const current=makeSeed(),before=JSON.stringify(current),incoming=makeSeed();
    const snapshot=buildSnapshot({anchors:[{kind:'node',id:'k6'},{kind:'question',id:'q3'}],questions:incoming.questions,parentId:null,topology:'graph'});
    incoming.trees.push({id:'import-tree',title:'导入的新聊天'});
    incoming.questions.push({id:'import-root',treeId:'import-tree',parentId:null,title:'导入的新问题',answer:null,snapshot,createdAt:'2026-12-04T00:00:00.000Z',artifactIds:[]});
    const result=mergeLearningImport(current,incoming);
  `);
  assert.equal(run('result.addedTrees'), 1);assert.equal(run('result.addedQuestions'), 1);assert.equal(run('result.skippedTrees'), 2);
  assert.equal(run('result.state.questions.find(q=>q.id==="import-root").snapshot.referenceIds.includes("q3")'), true);
  assert.equal(run('JSON.stringify(current) === before'), true);
  assert.equal(run('parseLearningState(result.state) !== null'), true);
  assert.equal(run('mergeLearningImport(result.state,incoming).addedQuestions'), 0);
});

test('learning import can add an unconflicted branch to an existing tree', () => {
  const run = model();
  run(`
    const current=makeSeed(),incoming=makeSeed();
    incoming.questions.push({id:'import-child',treeId:'t1',parentId:'q2',title:'新增分支',answer:null,snapshot:buildSnapshot({anchors:[],questions:incoming.questions,parentId:'q2',topology:'graph'}),createdAt:'2026-12-04T00:00:00.000Z',artifactIds:[]});
    const result=mergeLearningImport(current,incoming);
  `);
  assert.equal(run('result.addedTrees'), 0);assert.equal(run('result.addedQuestions'), 1);
  assert.equal(run('result.state.questions.find(q=>q.id==="import-child").parentId'), 'q2');
  assert.equal(run('parseLearningState(result.state) !== null'), true);
});

test('conflicting imports are rejected atomically without overwriting current data', () => {
  const run = model();
  run('const current=makeSeed(),before=JSON.stringify(current),questionConflict=makeSeed(),treeConflict=makeSeed();questionConflict.questions[0].answer="changed";treeConflict.trees[0].title="changed"');
  assert.throws(()=>run('mergeLearningImport(current,questionConflict)'), /问题 ID/);
  assert.throws(()=>run('mergeLearningImport(current,treeConflict)'), /聊天 ID/);
  assert.equal(run('JSON.stringify(current) === before'), true);
  assert.equal(run('current.questions.length'), 5);assert.equal(run('current.trees.length'), 2);
});

const invalidStates = [
  ['parent cycle', 's.questions[0].parentId = "q4"'],
  ['cross-tree parent', 's.questions[1].parentId = "q5"'],
  ['missing parent', 's.questions[1].parentId = "missing"'],
  ['multiple roots', 's.questions[1].parentId = null'],
  ['unknown graph node', 's.questions[1].snapshot.nodeIds.push("bad")'],
  ['unknown anchor kind', 's.questions[1].snapshot.anchors.push({kind:"unknown",id:"x"})'],
  ['invalid artifact strategy', 's.questions[1].snapshot.anchors.push({kind:"artifact",id:"simulator",state:{strategy:"oops",invalidAt:2}})'],
  ['invalid artifact row', 's.questions[1].snapshot.artifactStates.push({id:"simulator",state:{strategy:"batch",invalidAt:4}})'],
  ['unknown evidence', 's.questions[1].snapshot.evidenceIds.push("unknown")'],
  ['missing reference', 's.questions[1].snapshot.referenceIds.push("missing")'],
  ['self reference', 's.questions[1].snapshot.referenceIds.push("q2")'],
  ['wrong ancestor chain', 's.questions[1].snapshot.ancestorIds = []'],
  ['duplicate question id', 's.questions[1].id = "q1"'],
  ['missing tree', 's.questions[1].treeId = "missing"'],
  ['invalid topology', 's.questions[1].snapshot.topology = "unknown"'],
  ['invalid creation time', 's.questions[1].createdAt = "not-a-date"']
];
for (const [name, mutate] of invalidStates) {
  test(`local storage rejects ${name}`, () => {
    const run = model();
    run(`const s = makeSeed(); ${mutate}`);
    assert.equal(run('parseLearningState(s)'), null);
  });
}

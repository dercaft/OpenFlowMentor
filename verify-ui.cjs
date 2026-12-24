const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const vm = require('node:vm');
const ts = require('typescript');
const {chromium, expect} = require('@playwright/test');

const DEMO_URL = process.env.DEMO_URL || 'http://127.0.0.1:4174/';
const WORKSPACE_KEY = 'teachme-v4-workspace-v2';
const failures = [];
const browserErrors = [];
let executed=0;
let considered=0;
let browser;
const learning = page => page.evaluate(() => JSON.parse(localStorage.getItem('teachme-v4')));
const workspace = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), WORKSPACE_KEY);
const input = page => page.getByRole('textbox', {name:'输入你的问题'});
const graphNode = (page, id) => page.locator(`[data-node="${id}"]`);
const graphEdge = (page, id) => page.locator(`[data-edge="${id}"]`);

async function openSidebar(page) {
  const sidebar = page.locator('#canvas-sidebar');
  if (!(await sidebar.isVisible())) await page.getByRole('button', {name: '展开侧边栏', exact: true}).click();
  await expect(sidebar).toBeVisible();
  return sidebar;
}
async function closeSidebar(page) {
  const sidebar = page.locator('#canvas-sidebar');
  if (await sidebar.isVisible()) await sidebar.getByRole('button', {name: '收起侧边栏', exact: true}).click();
  await expect(sidebar).toBeHidden();
}
async function clickProjectSetting(page, name) {
  const trigger = page.getByRole('button', {name: '项目设置', exact: true});
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await page.locator('.workspace-controls').getByRole('button', {name, exact: true}).click();
  if (['导出探索', '编辑 Demo 画布', '返回交互演示', '原始材料', '会话导图', '分析结果', '重新生成工作流和知识图谱'].includes(name)) {
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } else {
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }
}
async function projectSettingAttribute(page, name, attribute) {
  const trigger = page.getByRole('button', {name: '项目设置', exact: true});
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const value = await page.locator('.workspace-controls').getByRole('button', {name, exact: true}).getAttribute(attribute);
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  return value;
}
async function clickGeneralSetting(page, name) {
  const sidebar = await openSidebar(page);
  const trigger = sidebar.getByRole('button', {name: '通用设置', exact: true});
  await trigger.click();
  await sidebar.getByRole('button', {name, exact: true}).click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  if (page.viewportSize().width <= 960) await closeSidebar(page);
}

async function openClassicWorkspace(context) {
  await context.addInitScript(() => {
    sessionStorage.setItem('teachme-v4-classic-workspace', 'open');
  });
}

async function newPage({classic = true, configure, ...options} = {}) {
  const context = await browser.newContext({viewport:{width:1600,height:1080},acceptDownloads:true,...options});
  if (classic) await openClassicWorkspace(context);
  if (configure) await configure(context);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);page.setDefaultNavigationTimeout(10000);
  page.on('pageerror',error=>browserErrors.push(error.message));
  await page.goto(DEMO_URL);
  await page.locator(classic ? '.graph-svg' : '.graph-svg, .infinite-canvas').first().waitFor();
  return {context,page};
}
async function screenshot(page,name) {
  if (process.env.SKIP_SCREENSHOTS) return;
  await page.waitForTimeout(700);
  await page.screenshot({path:path.join(__dirname,name),fullPage:true});
}
async function freezeLayout(page) {
  if(await projectSettingAttribute(page, '随焦点展开', 'aria-pressed')==='true')await clickProjectSetting(page, '随焦点展开');
  await page.waitForTimeout(400);
}
async function openSeed(page,id='q2') {
  await page.getByRole('button',{name:/^我的聊天/}).click();
  await page.locator('.tree-menu').getByRole('button',{name:/从失败到可靠写入/}).click();
  await page.locator(`[data-question="${id}"]`).click();await page.waitForTimeout(700);
}
// A curved path's rectangle centre may be empty. Hit-test points on the path.
async function graphPoint(locator) {
  return locator.evaluate(element=>{
    const bounds=(element.closest('.canvas-viewport')||element.closest('svg')).getBoundingClientRect();
    const body=element.querySelector('.graph-node-body');
    if(body){const b=body.getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};}
    const curve=element.querySelector('.graph-edge-hit, .graph-attachment-hit, .canvas-edge-hit');
    if(!curve)throw new Error('Missing interactive graph path');
    for(const fraction of [.5,.25,.75,.15,.85,.35,.65,.05,.95]) {
      const point=curve.getPointAtLength(curve.getTotalLength()*fraction);
      const screen=new DOMPoint(point.x,point.y).matrixTransform(curve.getScreenCTM());
      if(screen.x<bounds.left+3||screen.x>bounds.right-3||screen.y<bounds.top+3||screen.y>bounds.bottom-3)continue;
      const hit=document.elementFromPoint(screen.x,screen.y);
      if(hit&&element.contains(hit))return {x:screen.x,y:screen.y};
    }
    throw new Error(`No exposed clickable point on ${element.getAttribute('data-edge')}`);
  });
}
async function graphClick(page,locator,{button='left',shift=false}={}) {
  await page.keyboard.press('Escape');const point=await graphPoint(locator);
  if(shift)await page.keyboard.down('Shift');
  try{await page.mouse.click(point.x,point.y,{button});}finally{if(shift)await page.keyboard.up('Shift');}
  return point;
}
async function addGraphContext(page,locator) {
  process.stdout.write(`  source ${await locator.getAttribute('data-node')||await locator.getAttribute('data-edge')}\n`);
  await graphClick(page,locator,{button:'right'});
  await page.getByRole('menuitem',{name:'添加上下文',exact:true}).click();
}
async function addContext(page,locator) {
  await page.keyboard.press('Escape');await locator.click({button:'right'});
  await page.getByRole('menuitem',{name:'添加上下文',exact:true}).click();
}
async function run(name,fn,options) {
  considered+=1;
  if(process.env.CHECK_ONLY&&!process.env.CHECK_ONLY.split(',').some(term=>name.includes(term)))return;
  executed+=1;
  process.stdout.write(`CHECK ${name}\n`);const {context,page}=await newPage(options);
  try{await fn(page);process.stdout.write(`PASS ${name}\n`);}
  catch(error){failures.push({name,message:error.message});process.stderr.write(`FAIL ${name}: ${error.stack}\n`);}
  finally{await context.close();}
}

function makeDeepLearningState(depth=30) {
  const context=vm.createContext({});
  const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'model.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInContext(source,context,{filename:'model.ts'});
  vm.runInContext(`
    const state=makeSeed();let parent='q4';
    for(let index=1;index<=${depth};index++) {
      const snapshot=buildSnapshot({anchors:[],questions:state.questions,parentId:parent,topology:'graph',knowledgeTopology:'graph'});
      const id='deep-'+index;
      state.questions.push({id,treeId:'t1',parentId:parent,title:'深入第 '+index+' 层：继续检查这一条分支的边界。',answer:null,snapshot,createdAt:'2026-12-04T01:00:00.000Z',artifactIds:[]});
      parent=id;
    }
    if(!parseLearningState(state))throw new Error('Deep fixture violates real learning-state schema');
  `,context);
  return JSON.parse(vm.runInContext('JSON.stringify(state)',context));
}

function makeLearningFixture(script) {
  const context=vm.createContext({});
  const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'model.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInContext(source,context,{filename:'model.ts'});vm.runInContext(script,context);
  assert(vm.runInContext('parseLearningState(state) !== null',context),'fixture must satisfy the real learning-state schema');
  return JSON.parse(vm.runInContext('JSON.stringify(state)',context));
}

function makeImportFixture() {
  return makeLearningFixture(`
    const state=makeSeed();
    const snapshot=buildSnapshot({anchors:[{kind:'node',id:'w2'},{kind:'question',id:'q3'}],questions:state.questions,parentId:null,topology:'graph',knowledgeTopology:'graph'});
    state.trees.push({id:'import-demo-tree',title:'从 JSON 导入的新聊天'});
    state.questions.push({id:'import-demo-root',treeId:'import-demo-tree',parentId:null,title:'导入文件中的真实新问题',answer:null,snapshot,createdAt:'2026-12-04T02:00:00.000Z',artifactIds:[]});
  `);
}

function makeMarkerFixture(extraTrees=0) {
  return makeLearningFixture(`
    const state={version:4,trees:[],questions:[]};
    const sources=[{kind:'node',id:'w2'},{kind:'node',id:'w9'},{kind:'node',id:'k3'},{kind:'edge',id:'w1-w2'},{kind:'edge',id:'k3-k4'},{kind:'edge',id:'w4-k3'}];
    function add(id,treeId,parentId,title,anchors){
      state.questions.push({id,treeId,parentId,title,answer:null,snapshot:buildSnapshot({anchors,questions:state.questions,parentId,topology:'graph',knowledgeTopology:'graph'}),createdAt:'2026-12-04T03:00:00.000Z',artifactIds:[]});
    }
    state.trees.push({id:'marker-A',title:'A 的独立聊天'});add('marker-a1','marker-A',null,'A 的第一问😀：这是用于核验前二十个字符的完整标题。',sources);
    state.trees.push({id:'marker-B',title:'B 的独立聊天'});add('marker-b1','marker-B',null,'B 的第一问😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀：完整标题不应全部进入预览。',[]);
    add('marker-b2','marker-B','marker-b1','B 在第二问才引入当前来源',[...sources,{kind:'node',id:'k6'}]);
    for(let index=0;index<${extraTrees};index++){
      const letter=String.fromCharCode(67+index),treeId='marker-'+letter,id='marker-'+letter.toLowerCase()+'1';
      state.trees.push({id:treeId,title:letter+' 的独立聊天'});add(id,treeId,null,letter+' 的第一问：核验层叠入口可以到达最后一棵树。',sources);
      if(index===1){add(id+'-child1',treeId,id,'该树的第二问没有再次引用当前来源',[]);add(id+'-child2',treeId,id,'该树的第三问没有再次引用当前来源',[]);}
    }
  `);
}

function markerFixtureWithCount(count) {
  const state=makeMarkerFixture(Math.max(0,count-2));
  if(count===1){state.trees=state.trees.filter(tree=>tree.id==='marker-A');state.questions=state.questions.filter(question=>question.treeId==='marker-A');}
  return state;
}

async function uploadLearning(page,value,{name='learning-records.json',chooser=false}={}) {
  const file={name,mimeType:'application/json',buffer:Buffer.from(typeof value==='string'?value:JSON.stringify(value),'utf8')};
  if(chooser){await openSidebar(page);const event=page.waitForEvent('filechooser');await page.getByRole('button',{name:'导入学习记录',exact:true}).click();await (await event).setFiles(file);}
  else await page.locator('input[type="file"][aria-label="选择学习记录或对话文件"]').setInputFiles(file);
  await openSidebar(page);
  await expect(page.getByRole('button',{name:'导入学习记录',exact:true})).toBeEnabled();
  if (page.viewportSize().width <= 960) await closeSidebar(page);
}

const markerFor=(page,anchor,treeId)=>page.locator(`.graph-chat-marker[data-marker-anchor="${anchor}"][data-tree-id="${treeId}"]`);
const markerGroup=(page,anchor)=>page.locator(`.graph-chat-marker-group[data-marker-anchor="${anchor}"]`);
async function markerPoint(marker) {
  const hit=marker.locator('.graph-chat-marker-hit:not(.graph-chat-expanded-hit)').first();
  const bounds=await hit.boundingBox();assert(bounds,'marker has a hit target');return {x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
}
async function hoverMarker(page,marker) {const point=await markerPoint(marker);await page.mouse.move(point.x,point.y);return point;}
async function clickMarker(page,marker,button='left') {
  const point=await markerPoint(marker),treeId=await marker.getAttribute('data-tree-id'),anchor=await marker.getAttribute('data-marker-anchor');
  const detail=await page.evaluate(({x,y})=>{const element=document.elementFromPoint(x,y),marker=element?.closest('.graph-chat-marker');return {hit:marker?{treeId:marker.getAttribute('data-tree-id'),anchor:marker.getAttribute('data-marker-anchor')}:null,element:{tag:element?.tagName,class:element?.getAttribute('class'),node:element?.closest('[data-node]')?.getAttribute('data-node')}};},point);
  assert.deepEqual(detail.hit,{treeId,anchor},`the marker hit area must reach its own tree and source (${JSON.stringify({point,element:detail.element})})`);
  await page.mouse.click(point.x,point.y,{button});
}
async function clickExpandedMarkerArtwork(page,marker,treeId,button='left') {
  const bounds=await marker.locator('.graph-chat-marker-art').boundingBox();assert(bounds,'expanded marker artwork is visible');
  const point={x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2};
  const hit=await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('.graph-chat-marker')?.getAttribute('data-tree-id'),point);
  assert.equal(hit,treeId,'the visible expanded badge centre hits its own tree');
  await page.mouse.click(point.x,point.y,{button});
}

async function installMarkerFixture(page,state,overrides={}) {
  const current=await workspace(page);
  const ui={...current,layout:{primary:'graph',secondary:'collapsed'},mode:'workflow',topology:'graph',knowledgeTopology:'graph',pane:'graph',autoExpand:false,chatOpen:false,dock:'right',focus:null,selection:[],anchors:[],activeId:state.questions[0].id,parentId:null,draft:'',chatView:'questions',preparingRoot:false,treeMinimized:false,...overrides};
  await page.evaluate(({state,ui,key})=>{localStorage.setItem('teachme-v4',JSON.stringify(state));localStorage.setItem(key,JSON.stringify(ui));},{state,ui,key:WORKSPACE_KEY});
  await page.reload();await page.locator('.graph-svg').waitFor();await page.locator('.topbar').hover();await page.waitForTimeout(350);
}

async function nodeBadgeGeometry(page,id,{latestTreeId=null,baselineRight=null}={}) {
  const node=await graphNode(page,id).locator('.graph-node-body').boundingBox();assert(node,`${id} node body is visible`);
  const bodies=page.locator(`.graph-chat-marker[data-marker-anchor="node:${id}"] .graph-chat-badge-body:visible`);
  const rectangles=await bodies.evaluateAll(elements=>elements.map(element=>{const bounds=element.getBoundingClientRect();return {treeId:element.closest('.graph-chat-marker').getAttribute('data-tree-id'),left:bounds.left,right:bounds.right,width:bounds.width};}));
  assert(rectangles.length>0,`${id} has visible chat badges`);
  const left=node.x+node.width*.1,right=node.x+node.width;
  for(const rectangle of rectangles){assert(rectangle.left>=left-2,`${id}/${rectangle.treeId} stays within the rightmost 90% (${rectangle.left} >= ${left})`);assert(rectangle.right<=right+2,`${id}/${rectangle.treeId} stays inside the node right edge (${rectangle.right} <= ${right})`);}
  const maxRight=Math.max(...rectangles.map(rectangle=>rectangle.right));
  if(baselineRight!==null)assert(Math.abs(maxRight-baselineRight)<=2,`${id} keeps its fixed right anchor while new trees are imported (${maxRight} vs ${baselineRight})`);
  if(latestTreeId!==null){const latest=rectangles.find(rectangle=>rectangle.treeId===latestTreeId);assert(latest,`${id} initial/new window includes the latest tree`);assert(maxRight-latest.right<=1,`${id} latest tree is rightmost`);}
  const localWidth=Number(await graphNode(page,id).locator('.graph-node-body').getAttribute('width'));
  return {node,rectangles,right:maxRight,available:node.width*.9,scale:node.width/localWidth};
}

async function wheelToMarker(page,anchor,treeId,treeIds) {
  await page.locator('.topbar').hover();
  const latest=treeIds.at(-1),index=treeIds.indexOf(treeId);assert(index>=0,'wheel target belongs to the fixture');
  const group=markerGroup(page,anchor),latestBadge=markerFor(page,anchor,latest);
  await expect(latestBadge).toBeVisible();await hoverMarker(page,latestBadge);
  const steps=(index-(treeIds.length-1)+treeIds.length)%treeIds.length;
  for(let step=0;step<steps;step++){
    await page.mouse.wheel(0,100);
    await expect(group.locator('.graph-chat-marker.is-expanded')).toHaveAttribute('data-tree-id',treeIds[step]);
  }
  const target=markerFor(page,anchor,treeId);await expect(target).toHaveClass(/is-expanded/);return target;
}

async function chromeBounds(page) {
  const result={};
  for(const selector of ['.graph-panel','.chat-panel','.chat-header','.chat-tabs','.chat-composer','.chat-scroll']) {
    const bounds=await page.locator(selector+':visible').first().boundingBox();
    assert(bounds,`${selector} has visible bounds`);result[selector]=bounds;
  }
  return result;
}

function assertChromeBoundsUnchanged(before,after,label) {
  for(const selector of Object.keys(before))for(const property of ['x','y','width','height'])
    assert(Math.abs(before[selector][property]-after[selector][property])<=2,`${label}: ${selector}.${property} stays fixed (${before[selector][property]} → ${after[selector][property]})`);
}

async function expectPanelLayout(page,primary,secondary) {
  const studio=page.locator('.studio');await expect(studio).toHaveAttribute('data-layout-primary',primary);await expect(studio).toHaveAttribute('data-secondary',secondary);
  const saved=await workspace(page);assert.deepEqual(saved.layout,{primary,secondary});assert.equal(saved.pane,primary,'legacy pane is derived from layout');
  for(const panel of ['graph','chat']){
    const state=panel===primary?'expanded':secondary,section=page.locator(`.${panel}-panel`),strip=page.locator(`.${panel}-restore-strip`);
    assert.equal(await section.count(),1,'panel state changes retain the component');await expect(section).toHaveAttribute('data-panel-state',state);
    if(state==='collapsed'){await expect(section).toBeHidden();await expect(strip).toBeVisible();}else{await expect(section).toBeVisible();await expect(strip).toBeHidden();}
  }
  assert.equal(await page.locator('.panel-restore-strip:visible').count(),secondary==='collapsed'?1:0);
}

function panelControl(page,name) {
  return name==='展开图谱'||name==='展开对话'
    ?page.getByRole('button',{name,exact:true})
    :page.locator(`.panel-size-button[aria-label="${name}"]:visible`);
}

function assertWorkspaceContentPreserved(before,after,label) {
  for(const key of ['draft','parentId','anchors','activeId','chatView','preparingRoot','mode','topology','knowledgeTopology','treeMinimized'])
    assert.deepEqual(after[key],before[key],`${label} preserves ${key}`);
}

async function actualArtifactColumns(page) {
  const grid=page.locator('.artifact-card-list:visible');
  return grid.evaluate(element=>getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).filter(Boolean).length);
}

async function mockCanvasApi(context, chatViews = {}, options = {}) {
  const canvases = new Map();
  const learningRecords = new Map();
  const learningRuns = new Map();
  const timestamp = '2026-12-05T10:00:00Z';
  let nextId = 1;
  let nextRunId = 1;
  let demoDeleted = false;
  let parsedSession = null;
  function saveCanvas(data) {
    const canvas = {
      mindMap: null, workflow: null, knowledgeMap: null, analysis: '', turns: [],
      createdAt: timestamp, updatedAt: timestamp, ...data, id: `canvas-${nextId++}`,
    };
    canvases.set(canvas.id, canvas);
    return canvas;
  }
  function modelViews(canvas) {
    const map = (label, branch) => ({label, children: [{label: branch, children: []}]});
    return {
      mindMap: map(`会话 ${canvas.title}`, '梳理问题'),
      workflow: map(`流程 ${canvas.title}`, '执行操作'),
      knowledgeMap: map(`图谱 ${canvas.title}`, '学习概念'),
      analysis: `关于 ${canvas.title} 的分析结果`,
    };
  }
  function learningDataFor(canvasId) {
    if (!learningRecords.has(canvasId)) learningRecords.set(canvasId, {
      concepts: [], relations: [], runs: [], workflow: null, workflowVersions: [],
      widgetRegistry: {
        term_cards: {label: '概念卡片', params: ['cards']},
        compare_table: {label: '对照表', params: ['columns', 'rows']},
        step_sequence: {label: '步骤排序', params: ['steps']},
        self_check: {label: '自测题', params: ['prompt', 'answer']},
      },
    });
    return learningRecords.get(canvasId);
  }

  await context.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    const reply = (json, status = 200) => route.fulfill({json, status});
    if (pathname === '/api/health') return reply({deepseekConfigured: true});
    if (pathname === '/api/auth/me') return reply({user: {id: 1, username: 'canvas-review'}});
    if (pathname === '/api/session/parse' && method === 'POST') {
      const {content, format, filename} = request.postDataJSON();
      const sourceId = `src_${'a'.repeat(64)}`;
      const entries = [
        {speaker: 'User', text: '事务是什么？'},
        {speaker: 'Assistant', text: '原子性要求整体提交。'},
      ];
      const segments = entries.map(entry => {
        const start = content.indexOf(entry.text);
        const end = start + entry.text.length;
        return {
          sourceId,
          segmentId: `seg_${sourceId.slice(4, 28)}_${start}_${end}`,
          text: entry.text,
          speaker: entry.speaker,
          timestamp: null,
          position: {start, end, unit: 'utf16'},
        };
      });
      parsedSession = {
        version: 1, title: filename.replace(/\.[^.]+$/, ''), format, status: 'ready', sourceId,
        content, transcript: entries.map(entry => `${entry.speaker}: ${entry.text}`).join('\n\n'),
        segments, diagnostics: [],
      };
      return reply({session: parsedSession});
    }
    if (pathname === '/api/canvases/analyze' && method === 'POST') {
      const data = request.postDataJSON();
      if (!parsedSession || data.content !== parsedSession.content) return reply({error: 'session missing'}, 400);
      const sourceRefs = [parsedSession.segments[1].segmentId];
      const canvas = saveCanvas({
        title: data.title, source: data.content, sourceId: parsedSession.sourceId,
        sourceFormat: parsedSession.format, sourceSegments: parsedSession.segments,
        analysis: '事务整体提交。',
        mindMap: {label: '事务', children: [{label: '原子性', children: [], sourceRefs}]},
        workflow: {label: '执行数据库写入', children: [{label: '整体提交事务', children: [], sourceRefs}]},
        knowledgeMap: {label: '事务原理', children: [{label: '原子性', children: [], sourceRefs}]},
      });
      return reply({canvas, model: 'mock-deepseek'}, 201);
    }
    if (pathname === '/api/canvases' && method === 'GET') {
      return reply({canvases: [...canvases.values()], demoDeleted});
    }
    if (pathname === '/api/canvases' && method === 'POST') {
      const canvas = saveCanvas(request.postDataJSON());
      if (options.learningModules) canvas.turns = [{
        id: 'ui-fixture-turn', question: '请解释事务原子性', answer: '一次事务要么整体提交，要么整体回滚。',
        model: 'mock-deepseek', parentId: null, contextSnapshotId: null, sourceRefs: [],
        status: 'succeeded', error: null, createdAt: timestamp,
      }];
      return reply({canvas}, 201);
    }
    const learningDataMatch = /^\/api\/canvases\/([^/]+)\/learning-data$/.exec(pathname);
    if (options.learningModules && learningDataMatch && method === 'GET') {
      return reply(learningDataFor(learningDataMatch[1]));
    }
    const confirmRunMatch = /^\/api\/modules\/runs\/([^/]+)\/confirm$/.exec(pathname);
    if (options.learningModules && confirmRunMatch && method === 'POST') {
      const run = learningRuns.get(confirmRunMatch[1]);
      if (!run) return reply({error: 'run missing'}, 404);
      const {confirmed = true} = request.postDataJSON();
      run.status = confirmed ? 'succeeded' : 'dismissed';
      if (confirmed && run.module.startsWith('concept.')) {
        const data = learningDataFor(run.canvasId);
        for (const node of run.output.nodes ?? []) {
          if (!data.concepts.some(item => item.id === node.id)) data.concepts.push(node);
        }
      }
      return reply({run, confirmed});
    }
    const moduleRunMatch = /^\/api\/modules\/runs\/([^/]+)$/.exec(pathname);
    if (options.learningModules && moduleRunMatch && method === 'GET') {
      const run = learningRuns.get(moduleRunMatch[1]);
      return run ? reply({run}) : reply({error: 'run missing'}, 404);
    }
    const moduleMatch = /^\/api\/modules\/([a-z]+(?:\.[a-z]+)+)$/.exec(pathname);
    if (options.learningModules && moduleMatch && method === 'POST') {
      const input = request.postDataJSON();
      const module = moduleMatch[1];
      const sourceRefs = Array.isArray(input.sourceRefs) ? input.sourceRefs : [];
      const run = {
        id: `learning-run-${nextRunId++}`, canvasId: input.canvasId, module,
        status: 'succeeded', input, output: {}, sourceRefs, error: null,
        createdAt: timestamp, updatedAt: timestamp,
      };
      if (module === 'context.pack') {
        run.output = {snapshot: {
          id: `snapshot-${run.id}`, canvasId: input.canvasId, submittedAt: timestamp,
          parentTurnId: input.parentTurnId ?? null, selectedNodeIds: input.selectedNodeIds ?? [],
          selectedRelationIds: input.selectedRelationIds ?? [], sourceRefs,
          sources: sourceRefs.map(sourceRef => ({sourceRef, text: '回归测试来源'})),
        }};
      } else if (module === 'concept.extract' || module === 'concept.expand') {
        run.status = 'awaiting_confirmation';
        run.output = {
          nodes: [{id: 'concept-atomicity', kind: 'principle', label: '事务原子性',
            description: '一次事务要么整体提交，要么整体回滚。', confidenceStatus: 'supported', sourceRefs}],
          relations: [], rejected: [], incremental: module === 'concept.expand',
        };
      }
      learningRuns.set(run.id, run);
      learningDataFor(input.canvasId).runs.unshift(run);
      return reply({run, model: 'mock-deepseek'});
    }
    if (pathname === '/api/canvases/demo/open' && method === 'POST') {
      const {recreate, ...seed} = request.postDataJSON();
      const existing = [...canvases.values()].find(canvas => canvas.isDemo);
      if (existing) return reply({canvas: existing});
      if (demoDeleted && !recreate) return reply({error: '演示画布已删除'}, 410);
      demoDeleted = false;
      return reply({canvas: saveCanvas({...seed, isDemo: true})}, 201);
    }

    const match = /^\/api\/canvases\/([^/]+)(?:\/(chat|copy|regenerate-views))?$/.exec(pathname);
    const canvas = match && canvases.get(match[1]);
    if (!canvas) return reply({error: `意外请求 ${method} ${pathname}`}, 404);
    const operation = match[2];
    if (method === 'PATCH' && !operation) {
      Object.assign(canvas, request.postDataJSON());
    } else if (method === 'POST' && operation === 'chat') {
      const {question, turnId, anchorRefs = []} = request.postDataJSON();
      Object.assign(canvas, chatViews[question] ?? modelViews(canvas));
      canvas.turns.push({id: turnId, question, answer: `已回答 ${question}`, anchorRefs});
    } else if (method === 'POST' && operation === 'regenerate-views') {
      Object.assign(canvas, modelViews(canvas));
    } else if (method === 'POST' && operation === 'copy') {
      const copy = structuredClone(canvas);
      delete copy.isDemo;
      return reply({canvas: saveCanvas({...copy, title: `${canvas.title}（副本）`})}, 201);
    } else if (method === 'DELETE' && !operation) {
      canvases.delete(canvas.id);
      if (canvas.isDemo) demoDeleted = true;
      return reply({deleted: true});
    } else {
      return reply({error: `意外请求 ${method} ${pathname}`}, 404);
    }
    return reply({canvas, model: 'mock-deepseek'});
  });
}

async function mockSidebarAccount(context) {
  await mockCanvasApi(context);
  const user = {id: 17, username: 'sidebar-test'};
  let signedIn = false;
  let failLogout = true;
  await context.route('**/api/notes', route => route.fulfill({json: {notes: []}}));
  await context.route('**/api/auth/**', async route => {
    const request = route.request();
    if (request.url().endsWith('/login') && request.method() === 'POST') signedIn = true;
    if (request.url().endsWith('/logout') && request.method() === 'POST') {
      if (request.headers()['x-expected-user-id'] !== String(user.id)) {
        return route.fulfill({status: 401, json: {error: '账号不一致'}});
      }
      if (failLogout) {
        failLogout = false;
        return route.fulfill({status: 503, json: {error: '退出失败，请重试'}});
      }
      signedIn = false;
    }
    return route.fulfill({json: {user: signedIn ? user : null}});
  });
}

async function verifySidebarAccount(page) {
  const sidebar = await openSidebar(page);
  const login = sidebar.getByRole('button', {name: '登录 / 注册'});
  await login.click();
  const form = page.locator('.account-form');
  await form.getByLabel('用户名').fill('sidebar-test');
  await form.getByLabel('密码').fill('test-only');
  await form.getByRole('button', {name: '登录账号'}).click();
  await expect(page.locator('.study-account-name')).toHaveText('sidebar-test');
  await page.getByRole('button', {name: '关闭面板'}).click();
  await sidebar.getByRole('button', {name: '新建项目'}).click();
  await page.getByRole('button', {name:'新建空白画布'}).click();
  const privateProject = sidebar.getByRole('button', {name: '未命名画布', exact: true});
  await expect(privateProject).toBeVisible();
  const logout = sidebar.getByRole('button', {name: '退出登录'});
  await logout.click();
  await expect(sidebar.getByRole('alert')).toHaveText('退出失败，请重试');
  await expect(privateProject).toBeVisible();
  await logout.click();
  await expect(form.getByRole('button', {name: '登录账号'})).toBeVisible();
  await page.getByRole('button', {name: '关闭面板'}).click();
  await expect(login).toBeVisible();
  await expect(privateProject).toHaveCount(0);
}

async function verifySidebarNavigation(page) {
  const sidebar = page.locator('#canvas-sidebar');
  const demo = 'Demo 示意思维导图';
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('searchbox', {name: '搜索项目', exact: true})).toBeVisible();
  await sidebar.getByRole('button', {name: '新建项目', exact: true}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();
  const project = sidebar.getByRole('button', {name: '未命名画布', exact: true});
  await expect(project).toHaveAttribute('aria-current', 'page');
  const search = sidebar.getByRole('searchbox', {name: '搜索项目', exact: true});
  await search.fill('不存在的项目名称');
  await expect(project).toHaveCount(0);
  await expect(sidebar.getByRole('button', {name: demo, exact: true})).toHaveCount(0);
  await search.fill('未命名');
  await expect(project).toBeVisible();
  await expect(sidebar.getByRole('button', {name: demo, exact: true})).toHaveCount(0);
  await sidebar.getByRole('button', {name: '更多操作：未命名画布', exact: true}).click();
  const operations = sidebar.getByRole('group', {name: '项目操作', exact: true});
  await expect(operations.getByRole('button', {name: '重命名', exact: true})).toBeFocused();
  await operations.getByRole('button', {name: '重命名', exact: true}).click();
  const title = sidebar.getByRole('textbox', {name: '项目名称', exact: true});
  await title.fill('取消的名称');
  await title.press('Escape');
  await expect(project).toHaveAttribute('aria-current', 'page');
  await sidebar.getByRole('button', {name: '更多操作：未命名画布', exact: true}).click();
  await operations.getByRole('button', {name: '重命名', exact: true}).click();
  await title.fill('导航回归项目');
  await title.press('Enter');
  await search.fill('导航回归');
  await expect(sidebar.getByRole('button', {name: '导航回归项目', exact: true})).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('textbox', {name: '画布名称', exact: true})).toHaveValue('导航回归项目');
  await search.fill('');
  await expect(sidebar.getByRole('button', {name: demo, exact: true})).toBeVisible();
  await closeSidebar(page);
  await expect(page.getByRole('button', {name: '展开侧边栏', exact: true})).toBeVisible();
  await clickProjectSetting(page, '知识图谱为主');
  await expect(page.locator('.infinite-canvas')).toHaveAttribute('data-canvas-mode', 'knowledge');
  await expect(page.locator('.topbar').getByRole('button', {name: /^我的聊天/})).toBeVisible();
  await page.reload();
  await expect(sidebar).toBeHidden();
  await expect(page.locator('.infinite-canvas')).toHaveAttribute('data-canvas-mode', 'knowledge');
  await openSidebar(page);
  await sidebar.getByRole('button', {name: demo, exact: true}).click();
  assert.equal(await projectSettingAttribute(page, '工作流为主', 'aria-pressed'), 'true', 'demo retains its own view');
  await sidebar.getByRole('button', {name: '导航回归项目', exact: true}).click();
  await expect(page.locator('.infinite-canvas')).toHaveAttribute('data-canvas-mode', 'knowledge');
  await page.setViewportSize({width: 960, height: 844});
  await page.reload();
  await expect(sidebar).toBeHidden();
  await page.setViewportSize({width: 390, height: 844});
  await page.reload();
  await expect(sidebar).toBeHidden();
  await openSidebar(page);
  await expect(search).toBeVisible();
  assert(await page.locator('.infinite-canvas').evaluate(element => Boolean(element.closest('[inert]'))), 'the mobile sidebar makes the workspace inert');
  await sidebar.getByRole('button', {name: '导航回归项目', exact: true}).click();
  await expect(sidebar).toBeHidden();
  assert(await page.locator('.infinite-canvas').evaluate(element => !element.closest('[inert]')), 'selecting a mobile project restores workspace interaction');
  await openSidebar(page);
  await sidebar.getByRole('button', {name: '新建项目', exact: true}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();
  await expect(sidebar).toBeHidden();
  await expect(page.getByRole('textbox', {name: '画布名称', exact: true})).toHaveValue('未命名画布');
}

async function verifySharedCanvas(page) {
  const sidebar = page.locator('#canvas-sidebar');
  const graph = page.locator('.infinite-canvas');
  const chat = page.getByRole('region', {name: '画布对话', exact: true});
  const title = page.locator('.topbar').getByRole('textbox', {name: '画布名称'});
  const shortcut = name => sidebar.getByRole('button', {name, exact: true});
  const actions = name => sidebar.getByRole('button', {name: `更多操作：${name}`, exact: true});
  const demo = 'Demo 示意思维导图';
  const personal = '未命名画布';
  await clickProjectSetting(page, '编辑 Demo 画布');
  await expect(title).toHaveValue(demo);
  const originalMap = graph.locator('.canvas-original-map .graph-svg');
  await clickProjectSetting(page, '工作流为主');
  await clickProjectSetting(page, '关系图');
  await expect(originalMap).toBeVisible();
  await expect(originalMap.locator('.graph-layer-label')).toContainText('相关知识');
  await expect(originalMap.locator('[data-node="w4"]')).toHaveClass(/node-failed/);
  await expect(originalMap.locator('[data-edge="w4-w5"] .graph-edge-label')).toHaveText('修复原子性');
  await expect(originalMap.locator('[data-edge="w4-w6"] .graph-edge-label')).toHaveText('修复去重');
  const firstStep = originalMap.locator('[data-node="w1"]');
  await expect(firstStep.locator('.graph-node-title')).toHaveText('明确需求');
  await expect(firstStep.locator('.graph-node-subtitle')).toHaveText('验收条件与输入边界');
  await graphClick(page, firstStep);
  await expect(graph.getByRole('textbox', {name: '分支主题'})).toHaveValue('明确需求');
  await expect(graph.getByRole('button', {name: '添加分支', exact: true})).toBeEnabled();
  await graph.getByRole('button', {name: '关闭节点编辑'}).click();

  await clickProjectSetting(page, '知识图谱为主');
  await clickProjectSetting(page, '关系图');
  await expect(originalMap.locator('.graph-layer-label')).toContainText('工作实例');
  await expect(originalMap.locator('[data-edge="k3-k4"] .graph-edge-label')).toHaveText('实现机制');
  await expect(originalMap.locator('[data-node="w1"]')).toHaveClass(/node-compact/);
  await clickProjectSetting(page, '分支树');
  await expect(originalMap.locator('.graph-learning-label')).toContainText('学习分支');
  await clickProjectSetting(page, '顺序');
  await expect(originalMap.locator('.graph-learning-label')).toContainText('建议学习顺序');
  if (!(await sidebar.isVisible())) {
    await openSidebar(page);
  }
  await expect(shortcut(demo)).toHaveAttribute('aria-current', 'page');
  await sidebar.getByRole('button', {name: '新建项目'}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();
  await expect(title).toHaveValue(personal);
  await expect(originalMap).toHaveCount(0);
  await page.getByRole('button', {name:'项目设置', exact:true}).click();
  const settings = page.locator('.workspace-controls');
  await expect(settings.getByRole('button', {name: '会话导图', exact: true})).toBeVisible();
  await expect(settings.getByRole('button', {name: '分析结果', exact: true})).toBeVisible();
  await expect(settings.getByRole('button', {name: '重新生成工作流和知识图谱'})).toBeDisabled();
  await page.keyboard.press('Escape');

  for (const name of [demo, personal]) {
    await shortcut(name).click();
    if (name === demo) await clickProjectSetting(page, '编辑 Demo 画布');
    await expect(title).toHaveValue(name);
    const question = `继续探索 ${name}`;
    await chat.getByRole('textbox', {name: '输入画布问题'}).fill(question);
    await chat.getByRole('button', {name: '发送', exact: true}).click();
    const answer = chat.locator('.canvas-chat-answer').filter({hasText: `已回答 ${question}`});
    await expect(answer).toBeVisible();
    await expect(graph.locator('.canvas-node.is-root')).toBeVisible();

    for (const [label, value] of [['工作流为主', 'workflow'], ['知识图谱为主', 'knowledge']]) {
      await clickProjectSetting(page, label);
      await expect(graph).toHaveAttribute('data-canvas-mode', value);
      for (const [structure, topology] of [['顺序', 'sequence'], ['分支树', 'tree'], ['关系图', 'graph']]) {
        await clickProjectSetting(page, structure);
        await expect(graph).toHaveAttribute('data-canvas-topology', topology);
      }
    }
    await clickProjectSetting(page, '会话导图');
    await expect(graph).toHaveAttribute('data-canvas-view', 'transcript');
    await clickProjectSetting(page, '会话导图');
    await clickProjectSetting(page, '分析结果');
    await expect(graph.getByText(`关于 ${name} 的分析结果`)).toBeVisible();
    await graph.getByRole('button', {name: '收起分析结果'}).click();

    const zoom = graph.getByLabel('当前缩放比例');
    const oldZoom = await zoom.textContent();
    await graph.getByRole('button', {name: '放大画布'}).click();
    await expect(zoom).not.toHaveText(oldZoom);
    await graph.getByRole('button', {name: '适合画布'}).click();
    await graph.locator('.canvas-node.is-root').click();
    await graph.getByRole('textbox', {name: '中心主题'}).fill(`已编辑 ${name}`);
    await graph.getByRole('button', {name: '保存主题'}).click();
    await expect(graph.locator('.canvas-node.is-root')).toHaveText(`已编辑 ${name}`);
    await graph.getByRole('button', {name: '关闭节点编辑'}).click();

    await clickProjectSetting(page, '聊天停靠底部');
    await expect(page.locator('.studio')).toHaveClass(/dock-bottom/);
    await clickProjectSetting(page, '聊天停靠右侧');
    await expect(page.locator('.studio')).toHaveClass(/dock-right/);
    await page.getByRole('button', {name: '折叠聊天', exact: true}).click();
    await expect(chat).toBeHidden();
    await page.getByRole('button', {name: '展开对话', exact: true}).click();
    await expect(chat.getByRole('textbox', {name: '输入画布问题'})).toBeEnabled();
    for (const [setting, attribute, enabled, disabled] of [
      ['浅色模式', 'data-theme', 'light', 'dark'],
      ['关怀模式', 'data-reading-mode', 'care', 'normal'],
    ]) {
      await clickGeneralSetting(page, setting);
      await expect(page.locator('.studio')).toHaveAttribute(attribute, enabled);
      await clickGeneralSetting(page, setting);
      await expect(page.locator('.studio')).toHaveAttribute(attribute, disabled);
    }

    const renamed = `${name} 已重命名`;
    await title.fill(renamed);
    await title.press('Enter');
    await expect(shortcut(renamed)).toHaveAttribute('aria-current', 'page');
    await actions(renamed).click();
    const copy = sidebar.getByRole('button', {name: '复制', exact: true});
    const remove = sidebar.getByRole('button', {name: '删除', exact: true});
    await expect(sidebar.getByRole('button', {name: '重命名', exact: true})).toBeFocused();
    await expect(copy).toBeEnabled();
    await expect(remove).toBeEnabled();
    await copy.click();
    await expect(title).toHaveValue(`${renamed}（副本）`);
    await expect(graph.locator('.canvas-node.is-root')).toHaveText(`已编辑 ${name}`);
    await expect(answer).toBeVisible();
    await actions(renamed).click();
    await remove.click();
    await page.getByRole('button', {name: '确认删除', exact: true}).click();
    await expect(shortcut(renamed)).toHaveCount(0);
    await expect(shortcut(`${renamed}（副本）`)).toBeVisible();
  }

  await page.reload();
  await expect(shortcut(demo)).toHaveCount(0);
  await expect(sidebar.getByRole('button', {name: '恢复示例画布'})).toBeVisible();
  await sidebar.getByRole('button', {name: '恢复示例画布'}).click();
  await clickProjectSetting(page, '编辑 Demo 画布');
  await expect(title).toHaveValue(demo);
  await expect(originalMap).toBeVisible();
}

async function verifySharedCanvasMobile(page) {
  const graph = page.locator('.infinite-canvas');
  const chat = page.getByRole('region', {name: '画布对话', exact: true});
  const sidebar = page.locator('#canvas-sidebar');
  const toggle = page.getByRole('button', {name: '展开侧边栏', exact: true});
  if (!(await sidebar.isVisible())) await toggle.click();
  await sidebar.getByRole('button', {name: '新建项目'}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();

  for (const name of ['Demo 示意思维导图', '未命名画布']) {
    await openSidebar(page);
    await sidebar.getByRole('button', {name, exact: true}).click();
    await expect(sidebar).toBeHidden();
    if (name === 'Demo 示意思维导图') await clickProjectSetting(page, '编辑 Demo 画布');
    await expect(page.locator('.topbar').getByRole('textbox', {name: '画布名称'})).toHaveValue(name);
    await expect(graph.locator('.canvas-original-map .graph-svg')).toHaveCount(name === 'Demo 示意思维导图' ? 1 : 0);
    await expect(graph.getByRole('button', {name: '适合画布'})).toBeVisible();
    await expect(chat.getByRole('textbox', {name: '输入画布问题'})).toBeVisible();
    await openSidebar(page);
    await sidebar.getByRole('button', {name: `更多操作：${name}`, exact: true}).click();
    const operations = sidebar.getByRole('group', {name: '项目操作'});
    await expect(operations.getByRole('button', {name: '复制'})).toBeEnabled();
    await expect(operations.getByRole('button', {name: '删除'})).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(operations).toHaveCount(0);
    await closeSidebar(page);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'canvas does not overflow the viewport');
  }
}

async function verifySelfBuiltLearningWorkbench(page) {
  const sidebar = page.locator('#canvas-sidebar');
  await clickProjectSetting(page, '编辑 Demo 画布');
  await expect(page.getByRole('tab', {name: '学习能力', exact: true})).toHaveCount(0,
    'the classic Demo keeps its original assistant panel');
  if (!(await sidebar.isVisible())) {
    await openSidebar(page);
  }
  await sidebar.getByRole('button', {name: '新建项目', exact: true}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();

  await expect(page.getByRole('region', {name: '画布对话', exact: true}))
    .toContainText('一次事务要么整体提交，要么整体回滚。');

  await page.getByRole('tab', {name: '学习能力', exact: true}).click();
  const workbench = page.getByRole('region', {name: '自建画布学习能力', exact: true});
  await expect(workbench).toBeVisible();
  await expect(workbench.getByRole('button', {name: '提取概念', exact: true})).toBeEnabled();
  await workbench.getByRole('button', {name: '上下文', exact: true}).click();
  await workbench.getByRole('button', {name: '创建可检查快照', exact: true}).click();
  const snapshot = workbench.locator('.module-snapshot');
  await expect(snapshot).toBeVisible();
  await expect(snapshot).toContainText('turn_');
  await expect(snapshot).toContainText('回归测试来源');

  await workbench.getByRole('button', {name: '概念图', exact: true}).click();
  await workbench.getByRole('button', {name: '提取概念', exact: true}).click();
  const proposal = workbench.locator('.module-proposal');
  await expect(proposal).toContainText('事务原子性');
  await expect(proposal.getByRole('button', {name: '确认并保存到概念图'})).toBeEnabled();
  await proposal.getByRole('button', {name: '确认并保存到概念图'}).click();
  await expect(workbench.locator('.module-existing-graph')).toContainText('事务原子性');
}

async function verifyDemoInteraction(page) {
  const sidebar = page.locator('#canvas-sidebar');
  const demo = sidebar.getByRole('button', {name: 'Demo 示意思维导图', exact: true});
  const chat = page.locator('.chat-panel');
  const workStep = graphNode(page, 'w1');
  await expect(page.locator('.project-title')).toHaveText('CSV 批量导入');
  await page.getByRole('button', {name: '项目设置', exact: true}).click();
  await expect(page.locator('.workspace-controls').getByRole('button', {name: '编辑 Demo 画布', exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
  await addGraphContext(page, workStep);
  await expect(chat.locator('.context-chip').getByRole('button', {name: '明确需求', exact: true})).toBeVisible();
  await expect(input(page)).toBeVisible();
  await chat.locator('.context-chip').getByRole('button', {name: '明确需求', exact: true}).click();
  await expect(workStep).toHaveClass(/is-focused/);

  await openSeed(page);
  await expect(chat.locator('[data-question="q2"]')).toBeVisible();
  await expect(chat.locator('.answer-card')).toContainText('本轮来源');
  await chat.getByRole('button', {name: /^学习产物/}).click();
  const simulator = chat.locator('[data-artifact="q2:simulator"]');
  await simulator.getByRole('button', {name: '整批事务', exact: true}).click();
  await simulator.getByRole('combobox', {name: '选择无效行', exact: true}).selectOption('3');
  await simulator.getByRole('button', {name: '运行实验', exact: true}).click();
  await expect(simulator.locator('.artifact-database strong')).toHaveText('0');
  await simulator.getByRole('button', {name: '基于当前状态提问', exact: true}).click();
  await expect(input(page)).toHaveValue('结合当前实验状态，解释为什么会得到这个结果。');
  await expect(chat.locator('.context-chip.kind-artifact')).toContainText('第 3 行');

  if (!(await sidebar.isVisible())) await page.getByRole('button', {name: '展开侧边栏', exact: true}).click();
  await expect(demo).toHaveAttribute('aria-current', 'page');
  await sidebar.getByRole('button', {name: '新建项目', exact: true}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();
  await expect(page.getByRole('textbox', {name: '画布名称', exact: true})).toHaveValue('未命名画布');
  await expect(chat.getByRole('textbox', {name: '输入画布问题', exact: true})).toBeVisible();
  await expect(workStep).toHaveCount(0);

  await demo.click();
  await expect(demo).toHaveAttribute('aria-current', 'page');
  await expect(workStep).toBeVisible();
  await expect(input(page)).toHaveValue('结合当前实验状态，解释为什么会得到这个结果。');
  await expect(chat.locator('.context-chip.kind-artifact')).toContainText('第 3 行');
  await chat.getByRole('button', {name: /^学习产物/}).click();
  await expect(simulator.getByRole('combobox', {name: '选择无效行', exact: true})).toHaveValue('3');
  await expect(simulator.locator('.artifact-database strong')).toHaveText('0');
}

const SHORT_WORKFLOW = '整理短流程';
const LONG_WORKFLOW = '展开完整流程';
const WORKFLOW_LABELS = [
  '解析 URL 并查询DNS缓存', '建立 TLS 连接', '发送 HTTP 请求', '接收响应并核对 DNS',
  '处理重定向', '构建文档结构', '加载 CSS', '渲染页面',
];

function horizontalCanvasFixture(stepCount) {
  const sourceRefs = ['seg_' + 'a'.repeat(24) + '_0_12'];
  const node = (label, children = [], sourceRefs = []) => ({label, children, sourceRefs});
  return {
    workflow: node('打开网页的流程', WORKFLOW_LABELS.slice(0, stepCount).map((label, index) =>
      node(label, [node(index === 0 ? '定位服务器地址' : `步骤详情 ${index + 1}`)], index === 0 ? sourceRefs : []))),
    knowledgeMap: node('网络知识', [node('DNS'), node('HTTP'), node('缓存策略', [node('过期时间')], sourceRefs), node('Cookie')]),
    mindMap: node('会话主题', [node('讨论甲', [node('讨论甲的细节')]), node('讨论乙')]),
  };
}

async function verifyHorizontalCanvas(page) {
  const sidebar = page.locator('#canvas-sidebar');
  const graph = page.locator('.infinite-canvas');
  const nodes = graph.locator('.canvas-node');
  const chat = page.getByRole('region', {name: '画布对话', exact: true});
  const button = name => page.getByRole('button', {name, exact: true});
  const node = label => nodes.and(graph.getByTitle(label, {exact: true}));
  const position = label => node(label).evaluate(element => ({
    left: element.offsetLeft, top: element.offsetTop,
    right: element.offsetLeft + element.offsetWidth, bottom: element.offsetTop + element.offsetHeight,
  }));
  async function ask(question) {
    await chat.getByRole('textbox', {name: '输入画布问题'}).fill(question);
    await chat.getByRole('button', {name: '发送', exact: true}).click();
    await expect(chat.locator('.canvas-chat-answer').filter({hasText: `已回答 ${question}`})).toBeVisible();
  }
  function assertRow(rectangles) {
    const row = rectangles[0].top;
    for (const [index, current] of rectangles.entries()) {
      assert.equal(current.top, row, 'nodes in the same row align vertically');
      if (index > 0) assert(current.left > rectangles[index - 1].right, 'nodes appear left to right with a gap');
    }
  }

  if (!(await sidebar.isVisible())) await button('展开侧边栏').click();
  await button('新建项目').click();
  await button('新建空白画布').click();
  await expect(page.locator('.topbar').getByRole('textbox', {name: '画布名称'})).toHaveValue('未命名画布');
  await expect(graph).toHaveAttribute('data-canvas-mode', 'workflow');
  await expect(graph).toHaveAttribute('data-canvas-topology', 'graph');
  await expect(graph).toHaveAttribute('data-workflow-graph', 'horizontal');

  await ask(SHORT_WORKFLOW);
  const [root, first, second, third, dns, cache] = await Promise.all(
    ['打开网页的流程', ...WORKFLOW_LABELS.slice(0, 3), 'DNS', '缓存策略'].map(position),
  );
  assertRow([root, first, second, third]);
  assert(dns.top > first.bottom && cache.bottom < first.top, 'knowledge chips appear both above and below the same step');
  await expect(node('Cookie')).toHaveCount(0);
  await expect(node('过期时间')).toBeVisible();
  await expect(graph.locator('.canvas-edge.is-concept[data-link-basis="source"]')).toHaveCount(1);
  const paths = await graph.locator('.canvas-edge-line').evaluateAll(lines => lines.map(line => line.getAttribute('d')));
  assert(paths.length > 6 && paths.every(d => /^M[^A-Z]+ C/.test(d) && !/[HLV]/.test(d)), 'all trunk and branch links use smooth SVG curves');

  await graph.getByRole('button', {name: '适合画布', exact: true}).click();
  await node(WORKFLOW_LABELS[0]).click();
  const dnsEdge = graph.getByRole('button', {name: `关系：${WORKFLOW_LABELS[0]} → DNS`, exact: true});
  await expect(node(WORKFLOW_LABELS[0])).toHaveClass(/is-context-selected/);
  await expect(node('DNS')).toHaveClass(/is-related/);
  await expect(node('缓存策略')).toHaveClass(/is-related/);
  await expect(node(WORKFLOW_LABELS[1])).toHaveClass(/is-related/);
  await expect(node(WORKFLOW_LABELS[2])).toHaveClass(/is-dimmed/);
  await expect(node('过期时间')).toHaveClass(/is-dimmed/);
  await expect(dnsEdge).toHaveClass(/is-related/);
  await expect(graph.locator('.canvas-edge.is-dimmed').first()).toBeVisible();
  const darkKnowledgeColor = await node('DNS').evaluate(element => getComputedStyle(element).backgroundColor);
  await clickGeneralSetting(page, '浅色模式');
  await expect(page.locator('.studio')).toHaveAttribute('data-theme', 'light');
  assert.notEqual(await node('DNS').evaluate(element => getComputedStyle(element).backgroundColor), darkKnowledgeColor);
  await expect(dnsEdge).toHaveClass(/is-related/);
  await clickGeneralSetting(page, '浅色模式');
  await expect(page.locator('.studio')).toHaveAttribute('data-theme', 'dark');
  await page.mouse.move(10, 10);
  await node(WORKFLOW_LABELS[2]).click({modifiers: ['Shift']});
  await expect(node('HTTP')).toHaveClass(/is-related/);
  await expect(node('DNS')).toHaveClass(/is-related/);
  await expect(graph.locator('.canvas-graph-status')).toContainText('已选 2 项');
  await expect(chat.locator('.canvas-chat-map-context')).toContainText('已附加 2 项');
  await graph.getByRole('button', {name: '清除', exact: true}).click();
  await expect(graph.locator('.is-dimmed')).toHaveCount(0);

  await ask(LONG_WORKFLOW);
  assertRow(await Promise.all(['打开网页的流程', ...WORKFLOW_LABELS].map(position)));
  await graph.getByRole('button', {name: '适合画布', exact: true}).click();
  const finalStep = node(WORKFLOW_LABELS.at(-1));
  assert(await finalStep.evaluate(element => {
    const rect = element.getBoundingClientRect(), viewport = element.closest('.canvas-viewport').getBoundingClientRect();
    return rect.right < viewport.right && rect.left >= viewport.left && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
  }), 'fit makes the last horizontal step visible without changing layout');
  await node('DNS').click();
  await expect(node(WORKFLOW_LABELS[0])).toHaveClass(/is-related/);
  await expect(node(WORKFLOW_LABELS[3])).toHaveClass(/is-related/);
  await expect(node(WORKFLOW_LABELS[1])).toHaveClass(/is-dimmed/);
  await expect(graph.locator('.canvas-edge.is-concept.is-related')).toHaveCount(2);
  await graph.getByRole('textbox', {name: '分支主题'}).fill('DNS缓存');
  await graph.getByRole('button', {name: '保存主题'}).click();
  await expect(node('DNS缓存')).toBeVisible();
  await expect(node('DNS')).toHaveCount(0);
  await expect(graph.locator('.canvas-edge.is-dimmed')).toHaveCount(0);

  await clickProjectSetting(page, '知识图谱为主');
  await clickProjectSetting(page, '关系图');
  const [topic, branchA, branchB] = await Promise.all(['网络知识', 'DNS缓存', 'HTTP'].map(position));
  assert(Math.min(branchA.left, branchB.left) < topic.left && topic.right < Math.max(branchA.left, branchB.left),
    'the central concept has branches on both sides');
  await expect(node('Cookie')).toBeVisible();
  await clickProjectSetting(page, '顺序');
  assertRow(await Promise.all(['网络知识', 'DNS缓存', 'HTTP', '缓存策略'].map(position)));

  await clickProjectSetting(page, '会话导图');
  const [conversation, discussion, discussionDetail] = await Promise.all(['会话主题', '讨论甲', '讨论甲的细节'].map(position));
  assert(discussion.left > conversation.right && discussionDetail.left > discussion.right, 'the conversation tree grows to the right');

  if (process.env.CURVED_WORKFLOW_SCREENSHOT_DIR) {
    await clickProjectSetting(page, '工作流为主');
    await clickProjectSetting(page, '关系图');
    await panelControl(page, '最大化图谱').click();
    await expect(chat).toBeHidden();
    await expect(node(WORKFLOW_LABELS[0])).toBeInViewport();
    await node(WORKFLOW_LABELS[0]).click();
    await page.mouse.move(10, 10);
    await expect(node('DNS缓存')).toHaveClass(/is-related/);
    await page.screenshot({path: path.join(process.env.CURVED_WORKFLOW_SCREENSHOT_DIR, 'flowmentor-curved-focus.png'),
      animations: 'disabled'});
  }
}

async function verifyMobileMixedWorkflow(page) {
  const sidebar = page.locator('#canvas-sidebar');
  const button = name => page.getByRole('button', {name, exact: true});
  if (!(await sidebar.isVisible())) await button('展开侧边栏').click();
  await button('新建项目').click();
  await button('新建空白画布').click();
  const graph = page.locator('.infinite-canvas');
  const viewport = graph.locator('.canvas-viewport');
  const chat = page.getByRole('region', {name: '画布对话', exact: true});
  await chat.getByRole('textbox', {name: '输入画布问题'}).fill(LONG_WORKFLOW);
  await chat.getByRole('button', {name: '发送', exact: true}).click();
  await expect(chat.locator('.canvas-chat-answer')).toContainText(LONG_WORKFLOW);
  await panelControl(page, '最大化图谱').click();
  if (await sidebar.isVisible()) await sidebar.getByRole('button', {name: '收起侧边栏'}).click();
  await expect(chat).toBeHidden();
  await expect(graph).toHaveAttribute('data-workflow-graph', 'horizontal');
  const fit = graph.getByRole('button', {name: '适合画布', exact: true});
  await fit.click();
  const step = label => graph.locator('.canvas-node').and(graph.getByTitle(label, {exact: true}));
  const first = step(WORKFLOW_LABELS[0]), last = step(WORKFLOW_LABELS.at(-1));
  await expect(first).toBeInViewport();
  await expect(last).toBeInViewport();
  const zoomIn = graph.getByRole('button', {name: '放大画布', exact: true});
  await zoomIn.click();
  await zoomIn.click();
  const world = graph.locator('.canvas-world');
  const before = await world.evaluate(element => element.style.transform);
  await viewport.press('ArrowRight');
  await expect(world).not.toHaveAttribute('style', `transform: ${before};`);
  await fit.click();
  await first.tap();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(step('DNS')).toHaveClass(/is-related/);
  await expect(last).toHaveClass(/is-dimmed/);
  const size = await viewport.boundingBox();
  await page.touchscreen.tap(size.x + size.width / 2, size.y + 12);
  await expect(graph.locator('.canvas-node.is-dimmed')).toHaveCount(0);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
}

async function verifyCanvasContextParity(page) {
  const sidebar = page.locator('#canvas-sidebar');
  if (!(await sidebar.isVisible())) await page.getByRole('button', {name: '展开侧边栏', exact: true}).click();
  await sidebar.getByRole('button', {name: '新建项目', exact: true}).click();
  await page.getByRole('button', {name: '新建空白画布', exact: true}).click();
  const graph = page.locator('.infinite-canvas');
  const chat = page.getByRole('region', {name: '画布对话', exact: true});
  const ask = async question => {
    const field = chat.getByRole('textbox', {name: '输入画布问题'});
    const send = chat.getByRole('button', {name: '发送', exact: true});
    await field.fill(question);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(chat.locator('.canvas-chat-answer').filter({hasText: `已回答 ${question}`})).toBeVisible();
  };

  await ask('先生成一张可追溯的图谱');
  const root = graph.locator('.canvas-node.is-root').first();
  await expect(root).toBeVisible();
  await root.click();
  await graph.locator('.canvas-node').nth(1).click({modifiers: ['Shift']});
  await expect(graph.locator('.canvas-graph-status')).toContainText('已选 2 项');
  await expect(chat.locator('.canvas-chat-map-context')).toContainText('已附加 2 项画布上下文');

  await ask('解释这个中心主题');
  const marker = graph.locator('.canvas-chat-marker').first();
  await expect(marker).toBeVisible();
  await marker.click();
  const menu = graph.locator('.canvas-chat-marker-menu');
  await expect(menu).toContainText('解释这个中心主题');
  await menu.getByRole('button', {name: '解释这个中心主题', exact: true}).click();
  await expect(chat.locator('.canvas-chat-turn').filter({hasText: '解释这个中心主题'})).toBeVisible();
  await root.hover();
  await page.waitForTimeout(600);
  await expect(chat.getByRole('textbox', {name: '输入画布问题'})).toBeFocused();
  await expect(chat.locator('.canvas-chat-map-context')).toContainText('已附加 1 项画布上下文');
}

async function verifySessionImportSourceLookup(page) {
  const source = '## User\n事务是什么？\n\n## Assistant\n原子性要求整体提交。';
  const chooseFile = async () => {
    await openSidebar(page);
    const pendingChooser = page.waitForEvent('filechooser');
    await page.getByRole('button', {name: '导入学习记录', exact: true}).click();
    const chooser = await pendingChooser;
    await chooser.setFiles({name: 'transaction.md', mimeType: 'text/markdown', buffer: Buffer.from(source)});
  };
  await chooseFile();
  const dialogue = page.getByRole('dialog', {name: '导入对话分析', exact: true});
  await expect(dialogue).toContainText('已解析为 2 个可追溯片段');
  await dialogue.getByRole('button', {name: '用 DeepSeek 分析', exact: true}).click();
  await expect(dialogue).toBeHidden();
  const graph = page.locator('.infinite-canvas');
  await expect(graph).toHaveAttribute('data-workflow-graph', 'horizontal');
  const knowledgeLink = graph.getByRole('button', {name: '关系：整体提交事务 → 原子性', exact: true});
  await expect(knowledgeLink).toHaveAttribute('data-link-basis', 'source');
  await graphClick(page, knowledgeLink);
  await expect(knowledgeLink).toHaveAttribute('aria-pressed', 'true');
  const nodeSource = graph.locator('.canvas-source-ref');
  await expect(nodeSource).toContainText('原子性要求整体提交。');
  await nodeSource.click();
  const drawer = page.getByRole('dialog', {name: '原始材料', exact: true});
  await expect(drawer.locator('.canvas-source-highlight.is-focused')).toHaveText('原子性要求整体提交。');
  await drawer.getByRole('button', {name: '关闭面板', exact: true}).click();
  await clickProjectSetting(page, '会话导图');
  await graph.getByRole('button', {name: '原子性', exact: true}).click();
  await expect(nodeSource).toContainText('原子性要求整体提交。');
}

async function verifyChatHeaderSingleRow(page) {
  await openSeed(page, 'q2');
  const header = page.locator('.chat-header');
  const picker = header.locator('.tree-picker');
  const tabs = header.locator('.chat-tabs');
  const questions = tabs.getByRole('button', {name: '对话树', exact: true});
  const artifacts = tabs.getByRole('button', {name: /^学习产物/});
  const snapshot = tabs.getByRole('button', {name: '查看当前问题快照', exact: true});
  const menu = page.locator('.tree-menu');
  const title = (await learning(page)).trees[0].title;
  for (const width of [1600, 390]) {
    await page.setViewportSize({width, height: width === 390 ? 844 : 1080});
    if (width === 390) await closeSidebar(page);
    await expect(header).toBeVisible();
    const boxes = [];
    for (const control of [picker, questions, artifacts, snapshot]) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width + 1, `${width}px: each header control fits the viewport`);
      boxes.push(box);
    }
    const centers = boxes.map(box => box.y + box.height / 2);
    assert(Math.max(...centers) - Math.min(...centers) <= 3, `${width}px: title, views and snapshot share one row`);
    for (let index = 1; index < boxes.length; index++)
      assert(boxes[index].x >= boxes[index - 1].x + boxes[index - 1].width - 1, `${width}px: header controls do not overlap`);
    assert(await header.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px: the header has no horizontal overflow`);
    await picker.click();
    await expect(menu).toBeVisible();
    await menu.getByRole('button').filter({hasText: title}).click();
    await expect(picker.locator('b')).toHaveText(title);
    await expect(menu).toHaveCount(0);
    for (const view of [artifacts, questions]) {
      await picker.click();
      await expect(menu).toBeVisible();
      await view.click();
      await expect(view).toHaveClass(/active/);
      await expect(menu).toHaveCount(0);
      await expect(picker).toHaveAttribute('aria-expanded', 'false');
    }
    await snapshot.click();
    const drawer = page.getByRole('dialog', {name: '上下文范围', exact: true});
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', {name: '已选问题的快照', exact: true})).toHaveClass(/selected/);
    await drawer.getByRole('button', {name: '关闭面板', exact: true}).click();
  }
}

async function main() {
  const chrome=process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser=await chromium.launch(fs.existsSync(chrome)?{executablePath:chrome,headless:true}:{headless:true});
  try {
    await run('聊天标题、视图与快照在桌面和390px保持单行', verifyChatHeaderSingleRow);
    await run('侧栏登录、退出失败重试与游客项目隔离', verifySidebarAccount, {classic: false, configure: mockSidebarAccount});
    await run('侧栏搜索、重命名、项目设置与桌面移动端折叠导航', verifySidebarNavigation, {classic: false, configure: mockCanvasApi});
    await run('默认 Demo 追溯上下文、对话树与互动学习产物', verifyDemoInteraction, {
      classic: false, configure: mockCanvasApi,
    });
    await run('Demo 与自建项目操作一致', verifySharedCanvas, {classic: false, configure: mockCanvasApi});
    await run('移动端 Demo 与自建项目操作一致', verifySharedCanvasMobile, {
      classic: false, configure: mockCanvasApi,
      viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    });
    await run('自建画布横向主干、知识曲线与选中高亮', verifyHorizontalCanvas, {
      classic: false,
      configure: context => mockCanvasApi(context, {
        [SHORT_WORKFLOW]: horizontalCanvasFixture(3),
        [LONG_WORKFLOW]: horizontalCanvasFixture(8),
      }),
    });
    await run('手机自建画布横向主干、缩放与触屏高亮', verifyMobileMixedWorkflow, {
      classic: false, viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true,
      configure: context => mockCanvasApi(context, {[LONG_WORKFLOW]: horizontalCanvasFixture(8)}),
    });
    await run('自建画布节点上下文、聊天标记和问题回查', verifyCanvasContextParity, {classic: false, configure: mockCanvasApi});
    await run('会话导入解析与图谱节点原文回查', verifySessionImportSourceLookup, {
      classic: false, configure: mockCanvasApi,
    });
    await run('自建画布学习模块、来源快照和图谱确认', verifySelfBuiltLearningWorkbench, {
      classic: false, configure: context => mockCanvasApi(context, {}, {learningModules: true}),
    });

    await run('右侧长条入口与树节点默认追问前驱',async page=>{
      const strip=page.getByRole('button',{name:'展开对话',exact:true});
      await expect(strip).toBeVisible();
      const graph=await page.locator('.graph-panel').boundingBox(),handle=await page.locator('.chat-restore-strip:visible').boundingBox();
      assert(handle.x>=graph.x+graph.width,'handle stays to the right of graph');
      assert(handle.width<=48&&handle.height>graph.height*.95,'handle is narrow and full height');
      await strip.click();await expect(page.locator('.chat-panel')).toBeVisible();
      await page.locator('[data-question="q2"]').click();
      assert.equal((await workspace(page)).parentId,'q2','tree click immediately selects predecessor');
      await input(page).fill('直接点击 Q2 后发送，不再单独点击追问。');
      await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const child=(await learning(page)).questions.at(-1);
      assert.equal(child.parentId,'q2');assert.equal(child.treeId,'t1');assert.deepEqual(child.snapshot.ancestorIds,['q1','q2']);
      await page.locator('[data-question="q4"]').click();assert.equal((await workspace(page)).parentId,'q4');
      await page.locator('[data-question="q1"]').click();assert.equal((await workspace(page)).parentId,'q1');
      await input(page).fill('切换前驱后保留这段草稿');const before=await workspace(page);
      await page.getByRole('button',{name:'最大化图谱',exact:true}).click();await page.waitForTimeout(400);
      await expect(strip).toBeVisible();assert.equal(await page.locator('.chat-panel:visible').count(),0);
      await strip.click();await expect(input(page)).toBeVisible();
      assert.equal(await input(page).inputValue(),before.draft);assert.equal((await workspace(page)).parentId,'q1');
      assert.deepEqual((await workspace(page)).anchors,before.anchors);
      await clickProjectSetting(page, '聊天停靠底部');
      await page.getByRole('button',{name:'最大化图谱',exact:true}).click();await page.waitForTimeout(400);await expect(strip).toBeVisible();
      await strip.click();assert((await page.locator('.studio').getAttribute('class')).includes('dock-bottom'));
      await page.locator('[data-question="q2"]').click();
      await addContext(page,page.locator('[data-question="q3"]'));assert.equal((await workspace(page)).parentId,'q2','right-click reference preserves selected predecessor');
      await page.locator('.compose-mode-switch').getByRole('button',{name:'新聊天',exact:true}).click();
      assert.equal((await workspace(page)).parentId,null,'explicit new chat remains a root');
      await input(page).fill('显式新聊天不继承旧前驱。');await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const root=(await learning(page)).questions.at(-1);assert.equal(root.parentId,null);assert.notEqual(root.treeId,'t1');
      await page.getByRole('button',{name:'折叠聊天',exact:true}).click();await expect(strip).toBeVisible();
      await page.reload();await expect(page.getByRole('button',{name:'展开对话',exact:true})).toBeVisible();
      await screenshot(page,'preview-conversation-strip.png');
    });

    await run('默认图谱、500 ms 停留菜单、Shift 组合与新聊天来源',async page=>{
      assert.equal(await page.locator('.chat-panel:visible, .chat-composer:visible, .rail, .workspace-heading, .composer-dock').count(),0);
      assert.equal((await learning(page)).questions.length,5);await screenshot(page,'preview-workflow.png');
      const point=await graphClick(page,graphNode(page,'w4'));
      await page.waitForTimeout(220);assert.equal(await page.locator('.selection-popover').count(),0,'no popup before 500 ms');
      await page.mouse.move(point.x+7,point.y+4);await page.waitForTimeout(320);
      assert.equal(await page.locator('.selection-popover').count(),0,'movement resets idle timer');
      await page.waitForTimeout(250);await expect(page.locator('.selection-popover')).toBeVisible();
      await graphClick(page,graphNode(page,'w4'));await graphClick(page,graphEdge(page,'w4-w5'),{shift:true});
      await page.waitForTimeout(560);
      assert.deepEqual((await workspace(page)).selection.map(a=>a.id).sort(),['w4','w4-w5']);
      await screenshot(page,'preview-selection.png');
      await page.getByRole('menuitem',{name:/^创建聊天/}).click();
      await expect(page.locator('.chat-panel')).toBeVisible();
      assert.equal(await page.locator('.chat-panel .chat-composer:visible').count(),1);
      assert((await page.locator('.studio').getAttribute('class')).includes('dock-right'));
      const pending=await workspace(page);assert.equal(pending.parentId,null);
      assert.deepEqual(pending.anchors.map(a=>a.id).sort(),['w4','w4-w5']);
      await input(page).fill('解释测试失败与事务修正之间的关系。');
      await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const root=(await learning(page)).questions.at(-1);assert.equal(root.parentId,null);
      assert.deepEqual(root.snapshot.anchors.map(a=>a.id).sort(),['w4','w4-w5']);
      for(const id of ['E04','E05','E06'])assert(root.snapshot.evidenceIds.includes(id));
      assert(!root.snapshot.evidenceIds.includes('E09'),'unrelated delivery evidence stays outside one hop');
      assert.equal(root.answer,null,'free text does not fabricate a model response');await screenshot(page,'preview-chat.png');
    });

    await run('六种图谱、独立结构记忆、单跳高亮、键盘多选与拖动',async page=>{
      await graphClick(page,graphNode(page,'w4'));
      for(const id of ['w3','w4','w5','w6','k3','k4','k5','k8'])assert(!(await graphNode(page,id).getAttribute('class')).includes('is-dimmed'),`${id} is directly related`);
      assert((await graphNode(page,'k1').getAttribute('class')).includes('is-dimmed'));
      for(const id of ['w3-w4','w4-w5','w4-w6'])assert((await graphEdge(page,id).getAttribute('class')).includes('is-related'));
      assert((await graphEdge(page,'w1-w2').getAttribute('class')).includes('is-dimmed'));
      assert.equal(await graphNode(page,'w4').locator('.graph-selection-check').count(),1);
      const box=await page.locator('.graph-svg').boundingBox();
      await page.mouse.move(box.x+8,box.y+8);await page.mouse.down();await page.mouse.move(box.x+45,box.y+35,{steps:4});await page.mouse.up();
      assert.equal((await workspace(page)).selection.length,1,'drag does not clear selection');
      await page.mouse.click(box.x+8,box.y+8);assert.equal((await workspace(page)).selection.length,0,'blank click clears selection');
      await graphNode(page,'w6').focus();await page.keyboard.press('Enter');
      await graphNode(page,'w5').focus();await page.keyboard.press('Shift+Enter');
      assert.deepEqual((await workspace(page)).selection.map(a=>a.id).sort(),['w5','w6']);
      const surface=page.locator('[data-workflow-topology][data-knowledge-topology]').first();
      const structures=[['顺序','sequence'],['分支树','tree'],['关系图','graph']];
      for(const [name,topology] of structures) {
        await clickProjectSetting(page, name);
        await expect(surface).toHaveAttribute('data-workflow-topology',topology);
        await expect(surface).toHaveAttribute('data-knowledge-topology','graph');
        const state=await workspace(page);assert.equal(state.topology,topology);assert.equal(state.knowledgeTopology,'graph');
        assert.equal(await graphNode(page,'w8').count(),topology==='tree'?1:0);
        assert.equal(await graphEdge(page,'w7-w3').count(),topology==='graph'?1:0);
        assert.equal(await page.locator('[data-edge^="ks-"], [data-edge^="kt-"]').count(),0,'workflow switches do not introduce a derived knowledge organization');
        assert.equal(await page.locator('[data-node^="k"]').count(),9);
      }
      await clickProjectSetting(page, '分支树');
      await clickProjectSetting(page, '知识图谱为主');
      const positions={};
      for(const [name,topology] of structures) {
        await clickProjectSetting(page, name);
        await expect(surface).toHaveAttribute('data-workflow-topology','tree');
        await expect(surface).toHaveAttribute('data-knowledge-topology',topology);
        const state=await workspace(page);assert.equal(state.topology,'tree');assert.equal(state.knowledgeTopology,topology);
        assert.equal(await graphNode(page,'w8').count(),1,'knowledge structure changes preserve work-tree instance');
        assert.equal(await graphEdge(page,'w7-w3').count(),0,'knowledge graph does not change work topology');
        assert.equal(await page.locator('[data-node^="k"]').count(),9,'all concepts survive each organization');
        assert.equal(await page.locator('[data-edge^="ks-"]').count(),topology==='sequence'?8:0);
        assert.equal(await page.locator('[data-edge^="kt-"]').count(),topology==='tree'?8:0);
        assert.equal(await graphEdge(page,'k3-k4').count(),topology==='graph'?1:0);
        positions[topology]=await page.locator('[data-node^="k"]').evaluateAll(nodes=>nodes.map(node=>[node.getAttribute('data-node'),node.getAttribute('transform')]));
        assert.equal(await page.locator('.chat-panel:visible').count(),0);
        if(topology==='sequence')await screenshot(page,'preview-knowledge-sequence.png');
        if(topology==='tree')await screenshot(page,'preview-knowledge-tree.png');
        if(topology==='graph')await screenshot(page,'preview-knowledge.png');
      }
      assert.notDeepEqual(positions.sequence,positions.tree,'knowledge sequence has a real distinct layout');
      assert.notDeepEqual(positions.tree,positions.graph,'knowledge tree has a real distinct layout');
      await clickProjectSetting(page, '工作流为主');
      assert.equal(await projectSettingAttribute(page, '分支树', 'aria-pressed'), 'true', 'workflow remembers its own selection');
      await page.getByRole('button',{name:'折叠此处分支',exact:true}).click();assert.equal(await graphNode(page,'w4').count(),0);
      await page.getByRole('button',{name:/展开 5 个后续步骤/}).click();assert.equal(await graphNode(page,'w4').count(),1);
      await clickProjectSetting(page, '关系图');
      await page.getByRole('button',{name:'放大图谱',exact:true}).click();const zoom=await page.locator('.graph-navigation span').innerText();
      await clickProjectSetting(page, '知识图谱为主');await clickProjectSetting(page, '工作流为主');
      assert.equal(await page.locator('.graph-navigation span').innerText(),zoom,'camera retained per view');
      await clickProjectSetting(page, '分支树');await clickProjectSetting(page, '知识图谱为主');
      await clickProjectSetting(page, '顺序');await page.reload();await surface.waitFor();
      assert.equal((await workspace(page)).topology,'tree');assert.equal((await workspace(page)).knowledgeTopology,'sequence');
      await expect(surface).toHaveAttribute('data-workflow-topology','tree');await expect(surface).toHaveAttribute('data-knowledge-topology','sequence');
      await clickProjectSetting(page, '工作流为主');assert.equal(await projectSettingAttribute(page, '分支树', 'aria-pressed'), 'true');
      await clickProjectSetting(page, '知识图谱为主');await freezeLayout(page);
      const originalQ2=(await learning(page)).questions.find(q=>q.id==='q2');
      for(const [name,knowledgeTopology,id,other] of [['顺序','sequence','ks-k3-k4','分支树'],['分支树','tree','kt-k3-k4','关系图']]) {
        await clickProjectSetting(page, name);
        await graphClick(page,graphEdge(page,id));assert((await workspace(page)).selection.some(anchor=>anchor.kind==='edge'&&anchor.id===id));
        await graphClick(page,graphEdge(page,id),{button:'right'});await page.getByRole('menuitem',{name:/^创建聊天/}).click();
        await input(page).fill(`围绕建议学习组织 ${id} 发问。`);await page.getByRole('button',{name:'发送问题',exact:true}).click();
        const root=(await learning(page)).questions.at(-1);assert.equal(root.parentId,null);assert.equal(root.snapshot.topology,'tree');assert.equal(root.snapshot.knowledgeTopology,knowledgeTopology);
        assert(root.snapshot.anchors.some(anchor=>anchor.kind==='edge'&&anchor.id===id));assert(root.snapshot.edgeIds.includes(id));
        await clickProjectSetting(page, other);
        await page.locator('.answer-sources').getByRole('button',{name:'数据库事务 · 原子性',exact:true}).click();
        assert.equal((await workspace(page)).knowledgeTopology,knowledgeTopology,'derived source restores its own knowledge organization');
        assert.equal((await workspace(page)).topology,'tree','derived source does not change work topology');assert.equal(await graphEdge(page,id).count(),1);
      }
      assert.deepEqual((await learning(page)).questions.find(q=>q.id==='q2'),originalQ2,'changing organizations preserves saved questions');
    });

    await run('各类来源右键加入、单父引用、旧快照与跨节点新根',async page=>{
      await freezeLayout(page);await openSeed(page,'q2');const originalQ2=(await learning(page)).questions.find(q=>q.id==='q2');
      await page.getByRole('button',{name:'从这里追问',exact:true}).click();await input(page).fill('沿 Q2 继续并引用 Q3，再结合图谱中的工作。');
      await addGraphContext(page,graphNode(page,'w9'));await addGraphContext(page,graphEdge(page,'w1-w2'));await addGraphContext(page,graphNode(page,'k6'));
      await clickProjectSetting(page, '知识图谱为主');await addGraphContext(page,graphEdge(page,'k3-k4'));
      await graphClick(page,graphNode(page,'k3'));await addGraphContext(page,graphEdge(page,'w4-k3'));
      await addContext(page,page.locator('[data-question="q3"]'));await addContext(page,page.locator('.answer-copy:visible'));
      const draft=await workspace(page);assert.equal(draft.parentId,'q2','adding sources does not replace parent');
      for(const id of ['w9','w1-w2','k6','k3-k4','w4-k3','q3','q2'])assert(draft.anchors.some(a=>a.id===id),`source ${id}`);
      assert.deepEqual((await learning(page)).questions.find(q=>q.id==='q2'),originalQ2);
      await page.getByRole('button',{name:'发送问题',exact:true}).click();const child=(await learning(page)).questions.at(-1);
      assert.equal(child.parentId,'q2');assert.equal(child.treeId,'t1');assert.deepEqual(child.snapshot.ancestorIds,['q1','q2']);
      assert(child.snapshot.referenceIds.includes('q3'));assert(child.snapshot.edgeIds.includes('w4-k3'));
      assert.deepEqual((await learning(page)).questions.find(q=>q.id==='q2'),originalQ2);
      await graphClick(page,graphNode(page,'w1'));await graphClick(page,graphNode(page,'k6'),{shift:true});await page.waitForTimeout(560);
      await page.getByRole('menuitem',{name:/^创建聊天/}).click();await input(page).fill('比较需求验收与幂等性的联系。');await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const root=(await learning(page)).questions.at(-1);assert.equal(root.parentId,null);assert.deepEqual(root.snapshot.anchors.map(a=>a.id).sort(),['k6','w1']);assert.equal(root.snapshot.ancestorIds.length,0);
      for(const id of ['w1','k6']){await clickMarker(page,markerFor(page,`node:${id}`,root.treeId));assert.equal((await workspace(page)).activeId,root.id);}
      await clickMarker(page,markerFor(page,'node:k6',root.treeId),'right');await page.getByRole('menuitem',{name:'添加上下文',exact:true}).click();
      assert((await workspace(page)).anchors.some(a=>a.kind==='question'&&a.id===root.id));
      // Hidden work and retry sources must navigate to a topology that displays them.
      await clickProjectSetting(page, '工作流为主');await clickProjectSetting(page, '分支树');await addGraphContext(page,graphNode(page,'w8'));
      await clickProjectSetting(page, '顺序');
      await page.locator('.context-chip.kind-node').getByRole('button',{name:'并发边界',exact:true}).click();assert.equal(await graphNode(page,'w8').count(),1);
      await clickProjectSetting(page, '关系图');await addGraphContext(page,graphEdge(page,'w7-w3'));
      await clickProjectSetting(page, '分支树');
      await page.locator('.context-chip.kind-edge').getByRole('button',{name:'回归验证 · 首次实现',exact:true}).click();assert.equal(await graphEdge(page,'w7-w3').count(),1);
    });

    await run('停靠、关闭重开、草稿恢复与 JSON 导出',async page=>{
      await freezeLayout(page);await openSeed(page,'q2');await page.getByRole('button',{name:'从这里追问',exact:true}).click();await addContext(page,page.locator('[data-question="q3"]'));
      await input(page).fill('停靠、关闭和刷新后都保留这个草稿。');const original=await workspace(page);
      for(const dock of ['底部','右侧']) {
        await clickProjectSetting(page, `聊天停靠${dock}`);await page.waitForTimeout(700);
        const value=await workspace(page);assert.equal(value.parentId,original.parentId);assert.deepEqual(value.anchors,original.anchors);assert.equal(await input(page).inputValue(),original.draft);
        const composer=await page.locator('.chat-composer:visible').boundingBox(),chat=await page.locator('.chat-panel:visible').boundingBox();
        assert(composer.x>=chat.x&&composer.y>=chat.y&&composer.x+composer.width<=chat.x+chat.width+1&&composer.y+composer.height<=chat.y+chat.height+1,'composer stays inside chat');
        if(dock==='底部')await screenshot(page,'preview-bottom.png');
      }
      await page.getByRole('button',{name:'折叠聊天',exact:true}).click();assert.equal(await page.locator('.chat-composer:visible').count(),0);
      await page.getByRole('button',{name:/^我的聊天/}).click();await page.keyboard.press('Escape');assert.equal(await input(page).inputValue(),original.draft);assert.equal((await workspace(page)).parentId,'q2');
      await page.reload();await input(page).waitFor();assert.equal(await input(page).inputValue(),original.draft);assert.deepEqual((await workspace(page)).anchors,original.anchors);assert.equal((await workspace(page)).parentId,'q2');
      await clickProjectSetting(page, '随焦点展开');await page.locator('.chat-header').click();await page.waitForTimeout(700);
      const chat=await page.locator('.chat-panel').boundingBox(),graph=await page.locator('.graph-panel').boundingBox();assert(chat.width>graph.width*1.5,'chat expands on focus');await screenshot(page,'preview-chat.png');
      const promise=page.waitForEvent('download');await clickProjectSetting(page, '导出探索');const download=await promise,stream=await download.createReadStream(),chunks=[];
      for await(const chunk of stream)chunks.push(chunk);const exported=JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(exported.synthetic,true);assert.equal(exported.questions.length,5);assert.equal(exported.currentDraft.text,original.draft);assert.equal(exported.currentDraft.parentId,'q2');assert(exported.graph.edges.some(e=>e.kind==='attachment'));assert(exported.currentDraft.snapshot.referenceIds.includes('q3'));
    });

    await run('整树产物、覆盖与持续展开、实验状态与快照',async page=>{
      await openSeed(page,'q2');await page.getByRole('button',{name:'从这里追问',exact:true}).click();const originalQ2=(await learning(page)).questions.find(q=>q.id==='q2');
      await page.getByRole('button',{name:/^学习产物/}).click();assert.equal(await page.locator('.artifact-card:visible').count(),4,'whole t1 rather than current question');
      assert.equal(await page.locator('.artifact-card:visible').first().getAttribute('data-artifact'),'q2:simulator');const sim=page.locator('[data-artifact="q2:simulator"]');
      for(const summary of await page.locator('.artifact-summary-line:visible').all()) {
        const value=await summary.evaluate(e=>({whiteSpace:getComputedStyle(e).whiteSpace,height:e.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(e).lineHeight)}));assert.equal(value.whiteSpace,'nowrap');assert(value.height<=value.lineHeight+2,'collapsed text is one line');
      }
      await sim.scrollIntoViewIfNeeded();const before=(await sim.boundingBox()).height;await sim.getByRole('button',{name:'展开',exact:true}).click();await expect(sim.locator('.artifact-text-overlay')).toBeVisible();
      assert(Math.abs((await sim.boundingBox()).height-before)<2,'overlay does not increase card height');assert.equal(await sim.locator('fieldset').evaluate(element=>element.disabled),true);
      const batch=sim.locator('.artifact-choice-group button').nth(1);assert.equal(await batch.isDisabled(),true);const b=await batch.boundingBox();
      const point={x:b.x+b.width/2,y:b.y+b.height/2};assert(await page.evaluate(({x,y})=>Boolean(document.elementFromPoint(x,y)?.closest('.artifact-text-overlay')),point),'overlay intercepts pointer');
      await page.mouse.click(point.x,point.y);assert.equal(await batch.getAttribute('aria-pressed'),'false','covered control cannot change state');
      await page.keyboard.press('Escape');assert.equal(await sim.locator('.artifact-text-overlay').count(),0);assert.equal(await sim.locator('fieldset').evaluate(element=>element.disabled),false);
      await sim.getByRole('button',{name:'持续展开',exact:true}).click();assert((await sim.boundingBox()).height>before+80);assert.equal(await sim.locator('.artifact-pinned-text').count(),1);
      await sim.getByRole('button',{name:'整批事务',exact:true}).click();await sim.getByRole('combobox',{name:'选择无效行',exact:true}).selectOption('3');await sim.getByRole('button',{name:'运行实验',exact:true}).click();assert.equal(await sim.locator('.artifact-database strong').innerText(),'0');
      await addContext(page,sim.locator('.artifact-card-title'));
      assert((await workspace(page)).anchors.some(a=>a.kind==='question'&&a.id==='q2'),'simulator heading refers to source question');
      assert(!(await workspace(page)).anchors.some(a=>a.kind==='artifact'),'heading does not implicitly include simulator state');
      await addContext(page,sim.locator('.artifact-sim-stage'));
      const value=await workspace(page);assert.equal(value.parentId,'q2');assert(value.anchors.some(a=>a.kind==='artifact'&&a.state.strategy==='batch'&&a.state.invalidAt===3));assert.deepEqual((await learning(page)).questions.find(q=>q.id==='q2'),originalQ2);
      await page.getByRole('button',{name:'对话树',exact:true}).click();await page.getByRole('button',{name:/^学习产物/}).click();assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3','tabs retain experiment parameters');assert.equal(await sim.locator('.artifact-pinned-text').count(),1,'tabs retain pinned reading');
      await page.getByRole('button',{name:'折叠聊天',exact:true}).click();
      await page.getByRole('button',{name:/^我的聊天/}).click();await page.keyboard.press('Escape');
      assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3','closing chat retains simulator parameters');
      assert.equal(await sim.locator('.artifact-pinned-text').count(),1,'closing chat retains persistent reading');
      await page.reload();await sim.getByRole('combobox',{name:'选择无效行',exact:true}).waitFor();
      assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3','reload retains simulator parameters');
      assert.equal(await sim.locator('.artifact-pinned-text').count(),1,'reload retains persistent reading');
      assert.equal(await sim.locator('.artifact-database strong').innerText(),'0','reload retains experiment result');
      const comparison=page.locator('[data-artifact="q4:comparison"]');
      const beforeInspection=await workspace(page);
      await comparison.locator('.artifact-card-title').click({button:'right'});
      await page.getByRole('menuitem',{name:'查看来源范围',exact:true}).click();
      await expect(page.getByRole('dialog',{name:'上下文范围',exact:true})).toBeVisible();
      assert.deepEqual((await workspace(page)).anchors,beforeInspection.anchors,'source preview does not change composer sources');
      assert.equal((await workspace(page)).parentId,'q2');await page.getByRole('button',{name:'关闭面板',exact:true}).click();
      await addContext(page,comparison.locator('.artifact-card-title'));
      assert((await workspace(page)).anchors.some(a=>a.kind==='question'&&a.id==='q4'),'comparison card adds its source question');
      assert.equal((await workspace(page)).parentId,'q2');
      await page.locator('.chat-scroll').evaluate(element=>{element.scrollTop=0;});
      await screenshot(page,'preview-artifacts.png');await sim.getByRole('button',{name:'基于当前状态提问',exact:true}).click();await page.getByRole('button',{name:'发送问题',exact:true}).click();const question=(await learning(page)).questions.at(-1);assert.equal(question.parentId,'q2');assert(question.snapshot.artifactStates.some(a=>a.id==='simulator'&&a.state.strategy==='batch'&&a.state.invalidAt===3));assert.deepEqual((await learning(page)).questions.find(q=>q.id==='q2'),originalQ2);
      await page.locator('.answer-sources').getByRole('button',{name:/事务实验.*第 3 行/}).click();assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3');assert.equal(await sim.locator('.artifact-database strong').innerText(),'0');
      await clickProjectSetting(page, '工作流为主');await graphClick(page,graphNode(page,'w1'),{button:'right'});await page.getByRole('menuitem',{name:/^创建聊天/}).click();await page.getByRole('button',{name:/^学习产物/}).click();assert.equal(await page.locator('.artifact-card:visible').count(),0,'unsent chat has no old artifacts');
    },{viewport:{width:1600,height:1200}});

    await run('对称面板三态、手动优先、停靠恢复与草稿持久',async page=>{
      await openSeed(page,'q2');await addContext(page,page.locator('[data-question="q3"]'));await input(page).fill('联合布局切换仍保留这段草稿、材料与父问题。');
      const importedMenus=makeMarkerFixture(18);await uploadLearning(page,importedMenus,{name:'panel-menu-records.json'});await expect.poll(async()=>(await learning(page)).trees.length).toBe(22);
      const before=await workspace(page),original=await learning(page);
      await panelControl(page,'最大化聊天').click();await expectPanelLayout(page,'chat','collapsed');assert.equal((await workspace(page)).autoExpand,false,'explicit resizing disables auto focus');
      const graphStrip=await page.locator('.graph-restore-strip:visible').boundingBox(),chat=await page.locator('.chat-panel').boundingBox();assert(graphStrip.width<=48&&graphStrip.x+graphStrip.width<=chat.x+2,'graph has a real left restore strip');
      await panelControl(page,'最大化图谱').click();await expectPanelLayout(page,'graph','collapsed');
      await panelControl(page,'最大化聊天').click();await expectPanelLayout(page,'chat','collapsed');
      await panelControl(page,'缩小图谱').click();await expectPanelLayout(page,'chat','compact');
      await page.getByRole('button',{name:'放大图谱',exact:true}).click();const zoom=await page.locator('.graph-navigation span').innerText();
      const actions=[
        ['最大化图谱','graph','collapsed'],['缩小聊天','graph','compact'],['缩小聊天','graph','compact'],
        ['缩小图谱','chat','compact'],['折叠聊天','graph','collapsed'],['展开对话','chat','compact'],
        ['折叠图谱','chat','collapsed'],['展开图谱','graph','compact'],
      ];
      for(const [name,primary,secondary] of actions){
        await panelControl(page,name).click();await expectPanelLayout(page,primary,secondary);
        assert.equal((await workspace(page)).autoExpand,false);assertWorkspaceContentPreserved(before,await workspace(page),name);
        await page.locator('.topbar').hover();await page.waitForTimeout(710);assert.deepEqual((await workspace(page)).layout,{primary,secondary},'a pending hover cannot undo an explicit panel action');
      }
      assert.equal(await page.locator('.graph-navigation span').innerText(),zoom,'collapse and restore retain graph camera');
      await panelControl(page,'最大化聊天').click();await expectPanelLayout(page,'chat','collapsed');
      await clickProjectSetting(page, '随焦点展开');await page.locator('.graph-restore-strip').hover();await page.waitForTimeout(740);await expectPanelLayout(page,'chat','collapsed');
      await panelControl(page,'展开图谱').click();await expectPanelLayout(page,'graph','compact');assert.equal((await workspace(page)).autoExpand,false,'restoring a strip is an explicit layout choice');
      await clickProjectSetting(page, '随焦点展开');await page.locator('.chat-header').hover();await page.waitForTimeout(740);await expectPanelLayout(page,'chat','compact');
      await page.locator('.graph-heading').hover();await page.waitForTimeout(740);await expectPanelLayout(page,'graph','compact');
      await panelControl(page,'缩小图谱').click();await page.waitForTimeout(740);await expectPanelLayout(page,'chat','compact');assert.equal((await workspace(page)).autoExpand,false,'manual button wins over the region click capture and delayed focus');
      for(const dock of ['右侧','底部']){
        await clickProjectSetting(page, `聊天停靠${dock}`);await page.waitForTimeout(400);await expectPanelLayout(page,'chat','compact');
        const graph=await page.locator('.graph-panel').boundingBox(),chat=await page.locator('.chat-panel').boundingBox();
        if(dock==='右侧'){assert(graph.x+graph.width<=chat.x+2);assert(chat.width>graph.width,'primary chat is wider than compact graph');}
        else{assert(graph.y+graph.height<=chat.y+2,'bottom dock preserves top/bottom order');assert(chat.height>graph.height,'primary chat is taller than compact graph');}
        await panelControl(page,'折叠图谱').click();await expectPanelLayout(page,'chat','collapsed');
        const strip=await page.locator('.graph-restore-strip:visible').boundingBox(),full=await page.locator('.chat-panel').boundingBox();assert(strip.width<=48&&strip.height>full.height*.95,'folded panels use vertical strips for both docks');
        await panelControl(page,'展开图谱').click();await expectPanelLayout(page,'graph','compact');
        if(dock==='底部'){
          await page.locator('.tree-picker').click();const menu=page.locator('.tree-menu'),targetTree=importedMenus.trees.at(-1),target=menu.getByRole('button').filter({hasText:targetTree.title});
          await target.scrollIntoViewIfNeeded();const targetBox=await target.boundingBox(),panelBox=await page.locator('.chat-panel').boundingBox();
          assert(targetBox.y>=panelBox.y&&targetBox.y+targetBox.height<=panelBox.y+panelBox.height+2,'the final tree menu item scrolls inside the bottom compact panel');
          const point={x:targetBox.x+targetBox.width/2,y:targetBox.y+targetBox.height/2};assert(await page.evaluate(({x,y,title})=>Boolean(document.elementFromPoint(x,y)?.closest('button')?.textContent?.includes(title)),{...point,title:targetTree.title}),'the final compact-panel tree entry is truly clickable rather than clipped');
          await target.click();assert.equal((await workspace(page)).activeId,importedMenus.questions.find(question=>question.treeId===targetTree.id&&question.parentId===null).id);
          await openSeed(page,'q2');
        }
        await panelControl(page,'缩小图谱').click();await expectPanelLayout(page,'chat','compact');assertWorkspaceContentPreserved(before,await workspace(page),dock);
      }
      await screenshot(page,'preview-panel-layouts.png');const saved=await workspace(page);await page.reload();await input(page).waitFor();await expectPanelLayout(page,saved.layout.primary,saved.layout.secondary);assertWorkspaceContentPreserved(before,await workspace(page),'reload');
      const legacy={...await workspace(page),pane:'chat',chatOpen:true,autoExpand:false};delete legacy.layout;
      await page.evaluate(({key,value})=>localStorage.setItem(key,JSON.stringify(value)),{key:WORKSPACE_KEY,value:legacy});await page.reload();await input(page).waitFor();await expectPanelLayout(page,'chat','compact');assertWorkspaceContentPreserved(before,await workspace(page),'legacy layout migration');
      for(const id of ['w1','w9','k6'])await addGraphContext(page,graphNode(page,id));
      const mobileBefore=await workspace(page);assert.equal(mobileBefore.anchors.length,4);assert.equal(mobileBefore.parentId,'q2');
      await page.setViewportSize({width:390,height:844});await page.waitForTimeout(400);
      for(const [name,primary,secondary] of [['最大化图谱','graph','collapsed'],['展开对话','chat','compact'],['最大化聊天','chat','collapsed'],['展开图谱','graph','compact'],['缩小图谱','chat','compact']]){
        await panelControl(page,name).click();await expectPanelLayout(page,primary,secondary);await page.waitForTimeout(400);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'mobile panel transitions do not overflow the page');assertWorkspaceContentPreserved(mobileBefore,await workspace(page),'mobile '+name);
      }
      const box=await input(page).boundingBox();assert(box.y>=0&&box.y+box.height<=844,'mobile input remains inside the viewport');
      const mobileHit=await page.evaluate(({x,y})=>{const element=document.elementFromPoint(x,y);return {tag:element?.tagName,class:element?.getAttribute('class'),label:element?.getAttribute('aria-label')};},{x:box.x+box.width/2,y:box.y+box.height/2});
      assert.equal(mobileHit.tag,'TEXTAREA',`mobile input is not covered by panel controls: ${JSON.stringify({box,hit:mobileHit})}`);
      assert.deepEqual(await learning(page),original,'panel layout never changes learning records');
      for(const dock of ['右侧','底部']){
        await clickProjectSetting(page, `聊天停靠${dock}`);await panelControl(page,'缩小聊天').click();await expectPanelLayout(page,'graph','compact');await page.waitForTimeout(400);
        await expect(page.locator('.context-selector')).toHaveAttribute('aria-expanded','true');assert.equal(await page.locator('.context-selector-body .context-chip').count(),4);assert.equal((await workspace(page)).parentId,'q2');
        const exportEvent=page.waitForEvent('download');await clickProjectSetting(page, '导出探索');await exportEvent;await expect(page.locator('.toast')).toBeVisible();
        const panelBox=await page.locator('.chat-panel').boundingBox(),textBox=await input(page).boundingBox(),send=page.getByRole('button',{name:'发送问题',exact:true}),sendBox=await send.boundingBox();
        for(const [label,bounds] of [['textarea',textBox],['send',sendBox]])assert(bounds.y>=panelBox.y-1&&bounds.y+bounds.height<=panelBox.y+panelBox.height+1&&bounds.y+bounds.height<=844,`${dock} compact panel keeps ${label} inside its visible bounds with four expanded sources and a parent`);
        assert(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.tagName==='TEXTAREA',{x:textBox.x+textBox.width/2,y:textBox.y+textBox.height/2}),`${dock} compact textarea is truly hittable`);
        assert(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.closest('button')?.getAttribute('aria-label')==='发送问题',{x:sendBox.x+sendBox.width/2,y:sendBox.y+sendBox.height/2}),`${dock} compact send button is truly hittable`);
        await input(page).click();assert(await input(page).evaluate(element=>document.activeElement===element));await expect(page.locator('.toast')).toBeVisible();await expect(send).toBeEnabled();assertWorkspaceContentPreserved(mobileBefore,await workspace(page),'compact '+dock);
      }
      await screenshot(page,'preview-panel-mobile.png');await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const posted=await learning(page),child=posted.questions.at(-1);assert.equal(child.parentId,'q2');assert.equal(child.snapshot.anchors.length,4);assert.equal(posted.questions.length,original.questions.length+1);
      for(const question of original.questions)assert.deepEqual(posted.questions.find(item=>item.id===question.id),question,'sending from the compact composer does not rewrite previous records');
    });

    await run('产物单列自动多列指定上限、容器响应与卡片状态保持',async page=>{
      await openSeed(page,'q2');await page.getByRole('button',{name:'最大化聊天',exact:true}).click();await expectPanelLayout(page,'chat','collapsed');
      await page.getByRole('button',{name:/^学习产物/}).click();const selector=page.getByRole('combobox',{name:'产物布局',exact:true}),board=page.locator('.artifact-board:visible'),grid=page.locator('.artifact-card-list:visible'),sim=page.locator('[data-artifact="q2:simulator"]');
      await expect(selector).toHaveValue('auto');await expect.poll(async()=>Number(await board.getAttribute('data-column-count'))).toBe(4);
      assert.equal(await page.locator('.artifact-card:visible').count(),4);const element=await sim.elementHandle();
      await sim.getByRole('button',{name:'持续展开',exact:true}).click();await sim.getByRole('button',{name:'整批事务',exact:true}).click();await sim.getByRole('combobox',{name:'选择无效行',exact:true}).selectOption('3');await sim.getByRole('button',{name:'运行实验',exact:true}).click();
      const assertCard=async()=>{assert(await element.evaluate(el=>el===document.querySelector('[data-artifact="q2:simulator"]')),'grid preferences and resizing keep the same mounted card');assert.equal(await sim.locator('.artifact-pinned-text').count(),1);assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3');assert.equal(await sim.getByRole('button',{name:'整批事务',exact:true}).getAttribute('aria-pressed'),'true');assert.equal(await sim.locator('.artifact-database strong').innerText(),'0');};
      for(const [preference,columns] of [['single',1],['auto',4],['2',2],['3',3],['4',4]]){
        await selector.selectOption(preference);await expect(board).toHaveAttribute('data-layout-preference',preference);await expect(board).toHaveAttribute('data-column-count',String(columns));await expect(grid).toHaveAttribute('data-columns',String(columns));
        assert.equal(await actualArtifactColumns(page),columns,'computed grid tracks match the visible column count');await expect(page.locator('.artifact-columns-status')).toHaveText(`当前 ${columns} 列`);
        const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('teachme-v4-artifact-layout-v1')));assert.deepEqual(stored,{version:1,preference});await assertCard();
      }
      const wide=await board.boundingBox();await page.getByRole('button',{name:'缩小聊天',exact:true}).click();await expectPanelLayout(page,'graph','compact');
      await expect(board).toHaveAttribute('data-column-count','1');assert((await board.boundingBox()).width<wide.width,'a panel change resizes the artifact container without changing browser width');await expect(selector).toHaveValue('4');await assertCard();
      await page.getByRole('button',{name:'最大化聊天',exact:true}).click();await expect(board).toHaveAttribute('data-column-count','4');await assertCard();
      await page.setViewportSize({width:1024,height:900});await expect.poll(async()=>Number(await board.getAttribute('data-column-count'))).toBeLessThan(4);await expect(selector).toHaveValue('4');await assertCard();
      await page.setViewportSize({width:390,height:844});await expect(board).toHaveAttribute('data-column-count','1');assert.equal(await actualArtifactColumns(page),1);await expect(selector).toHaveValue('4');await assertCard();
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'requested columns never widen the mobile page');
      await selector.selectOption('2');await expect(board).toHaveAttribute('data-column-count','1');await page.setViewportSize({width:2200,height:1350});await expect(board).toHaveAttribute('data-column-count','2');await assertCard();
      await selector.selectOption('auto');await expect(board).toHaveAttribute('data-column-count','4');await screenshot(page,'preview-artifact-columns.png');
      await page.reload();await expect(selector).toHaveValue('auto');await expect(board).toHaveAttribute('data-column-count','4');assert.equal(await sim.locator('.artifact-pinned-text').count(),1);assert.equal(await sim.getByRole('combobox',{name:'选择无效行',exact:true}).inputValue(),'3');assert.equal(await sim.locator('.artifact-database strong').innerText(),'0');
    },{viewport:{width:2200,height:1350}});

    await run('节点徽章90%宽度、右锚稳定、递增压缩与离开自动收回',async page=>{
      const counts=[1,2,3,4,7,10,20];
      const cases=[
        {name:'工作流节点与附着知识',mode:'workflow',knowledgeTopology:'graph'},
        {name:'知识关系图与紧凑工作实例',mode:'knowledge',knowledgeTopology:'graph'},
        {name:'知识顺序与紧凑工作实例',mode:'knowledge',knowledgeTopology:'sequence'},
        {name:'知识树与紧凑工作实例',mode:'knowledge',knowledgeTopology:'tree'},
      ];
      const ids=['w2','w9','k3'];
      for(const view of cases){
        const baseline={};await installMarkerFixture(page,markerFixtureWithCount(1),view);
        for(const count of counts){
          if(count>1){await page.locator('.topbar').hover();await uploadLearning(page,markerFixtureWithCount(count),{name:`geometry-${view.mode}-${view.knowledgeTopology}-${count}.json`});}
          await expect.poll(async()=>(await learning(page)).trees.length).toBe(count);
          await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);
          await expect(page.getByRole('tooltip')).toHaveCount(0);
          const state=await learning(page),latest=state.trees.at(-1).id;
          for(const id of ids){
            const group=markerGroup(page,`node:${id}`);await expect(group).toHaveAttribute('data-tree-count',String(count));
            const geometry=await nodeBadgeGeometry(page,id,{latestTreeId:latest,baselineRight:baseline[id]??null});
            baseline[id]??=geometry.right;
            const visibleWidths=geometry.rectangles.reduce((sum,rectangle)=>sum+rectangle.width,0);
            const safeUnstackedSpan=visibleWidths+(Math.max(0,count-1)*3+7)*geometry.scale;
            if(geometry.rectangles.length===count&&safeUnstackedSpan<=geometry.available+2)
              assert(!(await group.getAttribute('class')).includes('graph-chat-marker-stack'),`${view.name}/${id}/${count}: enough width keeps badges unstacked`);
            if(view.mode==='knowledge'&&id.startsWith('w'))assert.equal(Number(await graphNode(page,id).locator('.graph-node-body').getAttribute('width')),104,'compact work instances use their actual 104-unit node width');
            const badge=markerFor(page,`node:${id}`,latest);await hoverMarker(page,badge);
            if((await group.getAttribute('class')).includes('graph-chat-marker-stack'))await expect(badge).toHaveClass(/is-expanded/);
            await nodeBadgeGeometry(page,id,{latestTreeId:latest,baselineRight:baseline[id]});
            await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);
            await expect(page.getByRole('tooltip')).toHaveCount(0);
          }
          if(count===20){
            const group=markerGroup(page,'node:w2');await hoverMarker(page,markerFor(page,'node:w2',latest));
            await page.mouse.wheel(0,100);const old=group.locator('.graph-chat-marker.is-expanded');await expect(old).toHaveCount(1);await expect(old).toHaveAttribute('data-tree-id','marker-A');
            await nodeBadgeGeometry(page,'w2',{baselineRight:baseline.w2});
            await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);await expect(page.getByRole('tooltip')).toHaveCount(0);
            await hoverMarker(page,markerFor(page,'node:w2',latest));await page.mouse.wheel(0,100);await expect(markerFor(page,'node:w2','marker-A')).toHaveClass(/is-expanded/);
            await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);
            await page.getByRole('button',{name:'放大图谱',exact:true}).click();await page.getByRole('button',{name:'放大图谱',exact:true}).click();
            for(const id of ids)await nodeBadgeGeometry(page,id);
            await page.getByRole('button',{name:'重置图谱视角',exact:true}).click();await page.waitForTimeout(250);
            for(const id of ids)await nodeBadgeGeometry(page,id,{baselineRight:baseline[id]});
          }
        }
      }
      await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);await screenshot(page,'preview-marker-collapsed.png');
      const state=await learning(page),latest=state.trees.at(-1),latestQuestion=state.questions.find(q=>q.treeId===latest.id&&q.parentId===null);
      // A previous wheel window may be on older trees: reload the saved workspace to check the initial newest window again.
      await page.reload();await page.locator('.graph-svg').waitFor();await page.locator('.topbar').hover();await page.waitForTimeout(300);
      const latestBadge=markerFor(page,'node:k3',latest.id);await hoverMarker(page,latestBadge);await expect(latestBadge).toHaveClass(/is-expanded/);await nodeBadgeGeometry(page,'k3',{latestTreeId:latest.id});
      await screenshot(page,'preview-marker-90percent.png');await clickExpandedMarkerArtwork(page,latestBadge,latest.id);
      assert.equal((await workspace(page)).activeId,latestQuestion.id);assert.equal((await workspace(page)).parentId,latestQuestion.id);
      await page.locator('.topbar').hover();await expect(page.locator('.graph-chat-marker.is-expanded')).toHaveCount(0);await expect(page.getByRole('tooltip')).toHaveCount(0);
    });

    await run('图谱分树徽章、500 ms 首题预览、层叠导航与导入即时更新',async page=>{
      const state=makeMarkerFixture(),baseUi=await workspace(page);
      const ui={...baseUi,layout:{primary:'graph',secondary:'collapsed'},mode:'workflow',topology:'graph',knowledgeTopology:'graph',pane:'graph',autoExpand:false,chatOpen:false,dock:'right',focus:null,selection:[],anchors:[],activeId:'marker-a1',parentId:null,draft:'',chatView:'questions',preparingRoot:false,treeMinimized:false};
      await page.evaluate(({state,ui,key})=>{localStorage.setItem('teachme-v4',JSON.stringify(state));localStorage.setItem(key,JSON.stringify(ui));},{state,ui,key:WORKSPACE_KEY});
      await page.reload();await page.locator('.graph-svg').waitFor();await page.waitForTimeout(500);
      const assertTwoGroups=async anchor=>{
        const badges=page.locator(`.graph-chat-marker[data-marker-anchor="${anchor}"]`);assert.equal(await badges.count(),2,`${anchor} displays separate A and B badges`);
        await expect(markerFor(page,anchor,'marker-A')).toHaveAttribute('data-question-count','1');
        await expect(markerFor(page,anchor,'marker-B')).toHaveAttribute('data-question-count','2');
        await expect(markerFor(page,anchor,'marker-A')).toHaveAttribute('data-entry-question','marker-a1');
        await expect(markerFor(page,anchor,'marker-B')).toHaveAttribute('data-entry-question','marker-b2');
        assert.equal(await badges.locator('title').count(),0,'badges use only the controlled tooltip');
      };
      await assertTwoGroups('node:w2');await assertTwoGroups('edge:w1-w2');
      await clickMarker(page,markerFor(page,'edge:w1-w2','marker-A'));assert.equal((await workspace(page)).activeId,'marker-a1','flow-edge badge opens its own tree');
      await page.waitForTimeout(500);await clickProjectSetting(page, '知识图谱为主');await assertTwoGroups('edge:k3-k4');
      await clickMarker(page,markerFor(page,'edge:k3-k4','marker-B'));assert.equal((await workspace(page)).activeId,'marker-b2','knowledge-edge badge opens its first anchored descendant');
      await graphClick(page,graphNode(page,'k3'));await assertTwoGroups('edge:w4-k3');
      await clickMarker(page,markerFor(page,'edge:w4-k3','marker-A'));assert.equal((await workspace(page)).activeId,'marker-a1','attachment badge opens its own tree');
      assert.equal(await page.locator('.graph-chat-marker[data-marker-anchor="node:k6"]').count(),1);
      await expect(markerFor(page,'node:k6','marker-B'),'late source enters at its first referenced descendant').toHaveAttribute('data-entry-question','marker-b2');
      await clickProjectSetting(page, '工作流为主');
      const anchor='node:w2',a=markerFor(page,anchor,'marker-A'),b=markerFor(page,anchor,'marker-B'),tooltip=page.getByRole('tooltip');
      const preview=id=>Array.from(state.questions.find(q=>q.id===id).title.replace(/\r\n|\r|\n/g,' ')).slice(0,20).join('');
      await hoverMarker(page,a);await page.waitForTimeout(210);assert.equal(await tooltip.count(),0,'hover under 500ms does not show a preview');
      await page.waitForTimeout(350);await expect(tooltip).toHaveText(preview('marker-a1'));assert(Array.from(await tooltip.innerText()).length<=20);
      await hoverMarker(page,b);await page.waitForTimeout(210);assert.equal(await tooltip.count(),0,'moving to another tree resets the preview timer');
      await page.waitForTimeout(350);await expect(tooltip).toHaveText(preview('marker-b1'));assert.notEqual(await tooltip.innerText(),state.questions.find(q=>q.id==='marker-b1').title,'preview does not expose the full long title');
      await screenshot(page,'preview-chat-markers.png');await page.locator('.topbar').hover();await expect(tooltip).toHaveCount(0);
      await a.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(a).toBeFocused();
      assert(await a.evaluate(element=>element.matches(':focus-visible')),'real Tab navigation establishes keyboard-visible focus');
      await page.waitForTimeout(210);assert.equal(await tooltip.count(),0);await page.waitForTimeout(350);await expect(tooltip).toHaveText(preview('marker-a1'));
      const selected=JSON.stringify((await workspace(page)).selection);await page.keyboard.press('Enter');
      assert.equal((await workspace(page)).activeId,'marker-a1');assert.equal((await workspace(page)).parentId,'marker-a1');assert.equal(JSON.stringify((await workspace(page)).selection),selected,'marker activation does not select or clear graph nodes');
      await page.waitForTimeout(500);await b.focus();await page.keyboard.press('Space');assert.equal((await workspace(page)).activeId,'marker-b2');assert.equal((await workspace(page)).parentId,'marker-b2');
      await clickMarker(page,a,'right');await page.getByRole('menuitem',{name:'添加上下文',exact:true}).click();
      assert.equal((await workspace(page)).parentId,'marker-b2','right-click reference does not replace the parent');assert((await workspace(page)).anchors.some(item=>item.kind==='question'&&item.id==='marker-a1'));
      const imported=makeMarkerFixture(18),beforeImport=await workspace(page);await uploadLearning(page,imported,{name:'stacked-chats.json'});
      await expect.poll(async()=>(await learning(page)).trees.length).toBe(20);
      const stack=markerGroup(page,anchor);await expect(stack).toHaveClass(/graph-chat-marker-stack/);await expect(stack).toHaveAttribute('data-tree-count','20');
      assert.equal((await workspace(page)).activeId,beforeImport.activeId);assert.equal((await workspace(page)).parentId,beforeImport.parentId);assert.deepEqual((await workspace(page)).anchors,beforeImport.anchors);
      const expected=imported.trees.map(tree=>({treeId:tree.id,count:imported.questions.filter(q=>q.treeId===tree.id).length,entry:tree.id==='marker-B'?'marker-b2':imported.questions.find(q=>q.treeId===tree.id&&q.parentId===null).id}));
      const capacity=Number(await stack.getAttribute('data-capacity'));assert(capacity>0&&capacity<expected.length,'node geometry determines a bounded window rather than a fixed seven layers');
      assert.equal(await stack.locator('.graph-chat-marker').count(),Math.min(capacity,expected.length));
      const last=expected.at(-1),lastBadge=markerFor(page,anchor,last.treeId);
      await expect(lastBadge).toBeVisible();await nodeBadgeGeometry(page,'w2',{latestTreeId:last.treeId});
      await hoverMarker(page,lastBadge);
      const beforeSelection=JSON.stringify((await workspace(page)).selection);
      const walk=[last,...expected];
      for(let index=0;index<walk.length;index++) {
        const item=walk[index],badge=await wheelToMarker(page,anchor,item.treeId,expected.map(group=>group.treeId));
        await expect(badge).toHaveAttribute('data-question-count',String(item.count));
        await expect(badge).toHaveAttribute('data-entry-question',item.entry);
        await clickExpandedMarkerArtwork(page,badge,item.treeId);assert.equal((await workspace(page)).activeId,item.entry,`stack layer ${item.treeId} opens its own entry`);assert.equal((await workspace(page)).parentId,item.entry);
        assert.equal(JSON.stringify((await workspace(page)).selection),beforeSelection,'stack clicks do not bubble to graph selection');
      }
      assert(Number(await stack.getAttribute('data-visible-start'))>0,'initial and collapsed window retains the newest trees');
      await page.locator('.topbar').hover();await hoverMarker(page,lastBadge);await page.waitForTimeout(560);
      await expect(tooltip).toHaveText(Array.from(imported.questions.find(q=>q.id===last.entry).title).slice(0,20).join(''));await screenshot(page,'preview-stacked-markers.png');
      await lastBadge.focus();await page.keyboard.press('ArrowRight');await expect(markerFor(page,anchor,'marker-A')).toBeFocused();
      await page.keyboard.press('ArrowLeft');await expect(lastBadge).toBeFocused();
      await page.keyboard.press('ArrowRight');await expect(markerFor(page,anchor,'marker-A')).toBeFocused();
      await page.keyboard.press('Space');assert.equal((await workspace(page)).activeId,'marker-a1','keyboard can wrap to the first tree');
      assert.equal((await workspace(page)).parentId,'marker-a1');
      await lastBadge.focus();await expect(lastBadge).toBeFocused();await expect(lastBadge).toHaveClass(/is-expanded/);
      await clickExpandedMarkerArtwork(page,lastBadge,last.treeId,'right');await page.getByRole('menuitem',{name:'添加上下文',exact:true}).click();
      assert.equal((await workspace(page)).parentId,'marker-a1','right-clicking a stacked tree references it without changing the selected parent');
      assert((await workspace(page)).anchors.some(item=>item.kind==='question'&&item.id===last.entry));
      const rightAnchor='node:w9',rightLatest=markerFor(page,rightAnchor,last.treeId);
      await hoverMarker(page,rightLatest);await expect(rightLatest).toHaveClass(/is-expanded/);await nodeBadgeGeometry(page,'w9',{latestTreeId:last.treeId});
      await clickExpandedMarkerArtwork(page,rightLatest,last.treeId);assert.equal((await workspace(page)).activeId,last.entry,'right-edge newest badge opens its own visible tree');
      await page.locator('.topbar').hover();await expect(tooltip).toHaveCount(0);
    });

    await run('真实 JSON 文件导入、幂等合并、失败不覆盖与移动端入口',async page=>{
      await freezeLayout(page);await openSeed(page,'q2');await addContext(page,page.locator('[data-question="q3"]'));
      await input(page).fill('导入期间保留草稿、父问题和已经组合的材料。');
      await clickProjectSetting(page, '知识图谱为主');await clickProjectSetting(page, '分支树');
      await page.getByRole('button',{name:/^学习产物/}).click();const beforeUi=await workspace(page),before=await learning(page),incoming=makeImportFixture();
      const accepted = await page.getByLabel('选择学习记录或对话文件').getAttribute('accept');
      for (const extension of ['.json', '.txt', '.md', '.markdown']) {
        assert(accepted.split(',').includes(extension));
      }
      await uploadLearning(page,{application:'用以致学 V4',synthetic:true,...incoming},{chooser:true});
      await expect.poll(async()=>(await learning(page)).trees.length).toBe(3);
      const merged=await learning(page);assert.equal(merged.questions.length,6);assert(merged.trees.some(tree=>tree.id==='import-demo-tree'));
      for(const question of before.questions)assert.deepEqual(merged.questions.find(q=>q.id===question.id),question,'import keeps all existing questions unchanged');
      for(const key of ['draft','parentId','anchors','activeId','chatView','mode','topology','knowledgeTopology'])assert.deepEqual((await workspace(page))[key],beforeUi[key],`import preserves ${key}`);
      await expect(page.locator('.toast')).toContainText('已导入');await screenshot(page,'preview-import.png');
      await uploadLearning(page,incoming);await expect(page.locator('.toast')).toContainText('已存在');assert.deepEqual(await learning(page),merged,'same file does not duplicate records');
      const event=page.waitForEvent('download');await clickProjectSetting(page, '导出探索');const download=await event,stream=await download.createReadStream(),chunks=[];
      for await(const chunk of stream)chunks.push(chunk);const exported=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(exported.questions.length,6);await uploadLearning(page,exported,{name:'roundtrip.json'});await expect(page.locator('.toast')).toContainText('已存在');assert.deepEqual(await learning(page),merged,'export/import round trip is idempotent');
      const invalidReference=JSON.parse(JSON.stringify(incoming));invalidReference.questions.find(q=>q.id==='import-demo-root').snapshot.referenceIds.push('missing-question');
      const conflict=JSON.parse(JSON.stringify(incoming));conflict.questions.find(q=>q.id==='q1').answer='同 ID 的不同内容，必须整次拒绝。';
      for(const [name,value,expected] of [['broken.json','{"version":4', 'JSON'],['bad-reference.json',invalidReference,'文件格式'],['conflict.json',conflict,'问题 ID']]) {
        await uploadLearning(page,value,{name});await expect(page.getByRole('alert')).toContainText(expected);
        assert.deepEqual(await learning(page),merged,`${name} cannot change any existing records`);
        for(const key of ['draft','parentId','anchors','chatView','activeId'])assert.deepEqual((await workspace(page))[key],beforeUi[key],`${name} preserves composer state`);
      }
      await page.waitForTimeout(3000);await expect(page.getByRole('alert')).toBeVisible();await page.getByRole('button',{name:'关闭导入提示',exact:true}).click();assert.equal(await page.locator('.import-error').count(),0);
      await page.setViewportSize({width:390,height:844});await page.waitForTimeout(400);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'mobile import button does not overflow page');
      await openSidebar(page);
      const button=await page.getByRole('button',{name:'导入学习记录',exact:true}).boundingBox();assert(button.x>=0&&button.x+button.width<=390,'mobile import entry stays inside the sidebar viewport');
      await closeSidebar(page);
    });

    await run('深层思考路径横向滚动、叶子追问、收起恢复与移动端',async page=>{
      const state=makeDeepLearningState(30),leafId='deep-30';
      const oldSnapshots=Object.fromEntries(state.questions.map(question=>[question.id,JSON.stringify(question.snapshot)]));
      const initial=await workspace(page);
      const ui={...initial,layout:{primary:'chat',secondary:'compact'},mode:'workflow',topology:'graph',knowledgeTopology:'graph',pane:'chat',autoExpand:false,chatOpen:true,dock:'right',focus:null,selection:[],anchors:[],activeId:leafId,parentId:leafId,draft:'',chatView:'questions',preparingRoot:false,treeMinimized:false};
      await page.evaluate(({state,ui,key})=>{localStorage.setItem('teachme-v4',JSON.stringify(state));localStorage.setItem(key,JSON.stringify(ui));},{state,ui,key:WORKSPACE_KEY});
      await page.reload();const viewport=page.getByRole('region',{name:'对话树，可左右滚动',exact:true});await expect(viewport).toBeVisible();
      assert.equal((await learning(page)).questions.length,35,'deep tree comes from real validated learning state');
      assert(await viewport.evaluate(element=>element.scrollWidth>element.clientWidth+20),'deep levels scroll horizontally inside the tree');
      const leaf=page.locator(`[data-question="${leafId}"]`);assert((await leaf.boundingBox()).width>=230,'deep leaf retains its readable card width');
      await viewport.evaluate(element=>{element.scrollLeft=element.scrollWidth-element.clientWidth;});await leaf.scrollIntoViewIfNeeded();
      const leafBounds=await leaf.boundingBox(),treeBounds=await viewport.boundingBox();
      assert(leafBounds.x>=treeBounds.x-2&&leafBounds.x+leafBounds.width<=treeBounds.x+treeBounds.width+2,'deepest leaf can scroll completely into view');
      await leaf.click();assert.equal((await workspace(page)).parentId,leafId);
      await input(page).fill('最深叶子的真实下一轮追问。');await page.getByRole('button',{name:'发送问题',exact:true}).click();
      const after=await learning(page),child=after.questions.at(-1);assert.equal(child.parentId,leafId);assert.equal(child.treeId,'t1');assert.equal(child.snapshot.ancestorIds.at(-1),leafId);assert(child.snapshot.ancestorIds.length>=30);
      for(const previous of state.questions)assert.equal(JSON.stringify(after.questions.find(q=>q.id===previous.id).snapshot),oldSnapshots[previous.id],`${previous.id} snapshot stays unchanged`);
      const newLeaf=page.locator(`[data-question="${child.id}"]`);await newLeaf.scrollIntoViewIfNeeded();assert((await newLeaf.boundingBox()).width>=230);
      await screenshot(page,'preview-deep-tree.png');
      const answer = page.locator('.answer-card:visible');
      const minimize = page.getByRole('button', {name: '最小化思考路径', exact: true});
      const expand = page.getByRole('button', {name: '展开思考路径', exact: true});
      await input(page).fill('切换思考路径时保留的草稿。');
      const answerContent = () => answer.locator('.answer-kicker > :not(.tree-toggle), :scope > :not(.answer-kicker)').allInnerTexts();
      const savedUi = await workspace(page), savedAnswer = await answerContent();
      async function assertAnswerAndDraftUnchanged(label, expectedUi = savedUi, expectedAnswer = savedAnswer) {
        await expect(answer).toBeVisible();
        assert.deepEqual(await answerContent(), expectedAnswer, `${label}: answer stays unchanged`);
        assert.equal(await input(page).inputValue(), expectedUi.draft, `${label}: draft stays unchanged`);
        const current = await workspace(page);
        for (const key of ['activeId', 'parentId', 'draft', 'anchors'])
          assert.deepEqual(current[key], expectedUi[key], `${label}: ${key} stays unchanged`);
      }
      // Historical treeExpanded records must not hide the selected answer.
      await page.evaluate(key => {
        const record = JSON.parse(localStorage.getItem(key));
        delete record.treeMinimized;
        record.treeExpanded = true;
        localStorage.setItem(key, JSON.stringify(record));
      }, WORKSPACE_KEY);
      await page.reload();
      await expect(viewport).toBeVisible();
      await expect(minimize).toHaveAttribute('aria-expanded', 'true');
      assert.equal((await workspace(page)).treeMinimized, false, 'legacy treeExpanded defaults to an expanded thinking path');
      await assertAnswerAndDraftUnchanged('legacy treeExpanded compatibility');
      await minimize.scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      const normalBounds = await chromeBounds(page), normalAnswer = await answer.boundingBox();
      const desktopTree = await page.locator('.tree-area').boundingBox();
      assert(desktopTree.x + desktopTree.width <= normalAnswer.x + 2, 'desktop thinking path appears beside the answer');
      await minimize.press('Enter');
      await expect(expand).toBeFocused();
      await expect(page.locator('.tree-viewport')).toBeHidden();
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await page.waitForTimeout(350);
      const wideAnswer = await answer.boundingBox(), content = await page.locator('.chat-content').boundingBox();
      assert(wideAnswer.width > normalAnswer.width + 100, 'minimizing the thinking path makes the answer wider');
      assert(wideAnswer.width >= content.width * .9, 'the answer uses the available content width');
      assert.equal((await workspace(page)).treeMinimized, true);
      assertChromeBoundsUnchanged(normalBounds, await chromeBounds(page), 'minimizing thinking path');
      await assertAnswerAndDraftUnchanged('minimizing thinking path');
      await screenshot(page, 'preview-tree-minimized.png');
      await page.reload();
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('.tree-viewport')).toBeHidden();
      assert.equal((await workspace(page)).treeMinimized, true, 'minimized thinking path survives reload');
      await assertAnswerAndDraftUnchanged('reloading minimized thinking path');
      await page.waitForTimeout(350);
      const minimizedBounds = await chromeBounds(page);
      await expand.press('Space');
      await expect(minimize).toBeFocused();
      await expect(viewport).toBeVisible();
      await expect(minimize).toHaveAttribute('aria-expanded', 'true');
      await page.waitForTimeout(350);
      assert.equal((await workspace(page)).treeMinimized, false);
      assertChromeBoundsUnchanged(minimizedBounds, await chromeBounds(page), 'expanding thinking path');
      await assertAnswerAndDraftUnchanged('expanding thinking path');
      assert(Math.abs((await answer.boundingBox()).width - normalAnswer.width) <= 2, 'expanding restores the answer width');
      await page.reload();
      await expect(viewport).toBeVisible();
      assert.equal((await workspace(page)).treeMinimized, false, 'expanded thinking path survives reload');
      await assertAnswerAndDraftUnchanged('reloading expanded thinking path');
      await expect(page.getByRole('button', {name: '最大化对话树视图', exact: true})).toHaveCount(0);
      await expect(page.getByRole('button', {name: '还原对话树视图', exact: true})).toHaveCount(0);
      await page.setViewportSize({width:390,height:844});await clickProjectSetting(page, '聊天停靠底部');await page.waitForTimeout(500);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'deep mobile tree does not widen the page');
      assert(await viewport.evaluate(element=>element.scrollWidth>element.clientWidth+20),'mobile keeps the overflow inside the tree viewport');
      await viewport.evaluate(element=>{element.scrollLeft=element.scrollWidth-element.clientWidth;});await newLeaf.scrollIntoViewIfNeeded();
      assert((await newLeaf.boundingBox()).width>=230,'mobile deep leaf stays readable');
      await newLeaf.click();assert.equal((await workspace(page)).parentId,child.id);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'interacting with the mobile leaf does not overflow the page');
      await input(page).fill('移动端收起后保留的叶子追问草稿。');
      const mobileUi = await workspace(page), mobileAnswer = await answerContent();
      const mobileTree = await page.locator('.tree-area').boundingBox(), mobileAnswerBounds = await answer.boundingBox();
      assert(mobileTree.y + mobileTree.height <= mobileAnswerBounds.y + 2, 'mobile thinking path appears above the answer');
      const mobileBounds = await chromeBounds(page);
      await minimize.click();
      await expect(page.locator('.tree-viewport')).toBeHidden();
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await page.waitForTimeout(350);
      await assertAnswerAndDraftUnchanged('mobile minimized thinking path', mobileUi, mobileAnswer);
      assertChromeBoundsUnchanged(mobileBounds, await chromeBounds(page), 'mobile minimizing thinking path');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1), 'minimizing the mobile thinking path does not overflow the page');
      await expand.click();
      await expect(viewport).toBeVisible();
      await expect(minimize).toHaveAttribute('aria-expanded', 'true');
      await page.waitForTimeout(350);
      await assertAnswerAndDraftUnchanged('mobile expanded thinking path', mobileUi, mobileAnswer);
      assertChromeBoundsUnchanged(mobileBounds, await chromeBounds(page), 'mobile expanding thinking path');
      const restoredTree = await page.locator('.tree-area').boundingBox(), restoredAnswer = await answer.boundingBox();
      assert(restoredTree.y + restoredTree.height <= restoredAnswer.y + 2, 'expanded mobile thinking path stays above the answer');
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1), 'expanding the mobile thinking path does not overflow the page');
    });

    await run('单文件离线交互与草稿恢复',async()=>{
      const context=await browser.newContext({offline:true,viewport:{width:1440,height:1000}});
      try{await openClassicWorkspace(context);const page=await context.newPage(),requests=[];page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});page.on('pageerror',e=>browserErrors.push(e.message));await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);await page.locator('.graph-svg').waitFor();await clickProjectSetting(page, '分支树');assert.equal(await graphNode(page,'w4').count(),1);await openSeed(page,'q2');await input(page).fill('离线文件中保存的草稿。');await page.reload();await input(page).waitFor();assert.equal(await input(page).inputValue(),'离线文件中保存的草稿。');assert.equal(requests.length,0,'no HTTP requests from self-contained HTML');}finally{await context.close();}
    });

    await run('移动端无横向溢出且输入不被遮挡',async page=>{
      await openSeed(page,'q2');await page.getByRole('button',{name:'从这里追问',exact:true}).click();await input(page).fill('移动端继续追问。');
      for(const dock of ['右侧','底部']){await clickProjectSetting(page, `聊天停靠${dock}`);await page.waitForTimeout(700);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'no horizontal overflow');const b=await input(page).boundingBox();assert(b.y>=0&&b.y+b.height<=844,'input fits visible viewport');assert(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.tagName==='TEXTAREA',{x:b.x+b.width/2,y:b.y+b.height/2}),'input is not covered');assert.equal(await input(page).inputValue(),'移动端继续追问。');}
      await screenshot(page,'preview-mobile.png');
    },{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});

    assert.deepEqual(browserErrors,[],'no uncaught browser errors');process.stdout.write(JSON.stringify({passed:executed-failures.length,failed:failures.length,skipped:considered-executed,failures,browserErrors},null,2)+'\n');if(failures.length)process.exitCode=1;
  }finally{await browser.close();}
}
main().catch(error=>{process.stderr.write(error.stack+'\n');process.exitCode=1;});

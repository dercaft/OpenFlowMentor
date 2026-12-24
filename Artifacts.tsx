type ArtifactBoardProps = {
  questions: Question[];
  activeQuestionId: string | null;
  onQuestion: (id: string) => void;
  onContextMenu: (anchor: Anchor, point: { x: number; y: number }) => void;
  onAsk: (question: Question, anchor: Anchor) => void;
  preview: Extract<Anchor, { kind: "artifact" }> | null;
};
type ArtifactTextMode = "collapsed" | "overlay" | "pinned";
type ArtifactEntry = {
  question: Question;
  id: string;
  kind: "simulator" | "comparison" | "note";
};
type ArtifactCardUi = {
  version: 1;
  textMode: "collapsed" | "pinned";
  experiment: ExperimentState;
  experimentRan: boolean;
  prediction: number | null;
  runNumber: number;
  scenario: "invalid" | "repeat";
};

type ArtifactLayoutPreference = "single" | "auto" | "2" | "3" | "4";
const ARTIFACT_LAYOUT_STORAGE_KEY = "teachme-v4-artifact-layout-v1";
function isArtifactLayoutPreference(
  value: unknown,
): value is ArtifactLayoutPreference {
  return (
    value === "single" ||
    value === "auto" ||
    value === "2" ||
    value === "3" ||
    value === "4"
  );
}
function readArtifactLayoutPreference(): ArtifactLayoutPreference {
  try {
    const raw = localStorage.getItem(ARTIFACT_LAYOUT_STORAGE_KEY);
    if (!raw) return "auto";
    const value: unknown = JSON.parse(raw);
    return isRecord(value) &&
      value.version === 1 &&
      isArtifactLayoutPreference(value.preference)
      ? value.preference
      : "auto";
  } catch {
    return "auto";
  }
}
function artifactColumnCount({
  preference,
  width,
  itemCount,
}: {
  preference: ArtifactLayoutPreference;
  width: number;
  itemCount: number;
}): number {
  const capacity = Math.max(
    1,
    Math.floor((Math.max(0, width) + 16) / (420 + 16)),
  );
  const requested =
    preference === "single"
      ? 1
      : preference === "auto"
        ? capacity
        : Number(preference);
  return Math.max(1, Math.min(capacity, requested, Math.max(1, itemCount)));
}

function artifactUiKey(questionId: string, artifactId: string): string {
  return `teachme-v4-artifact-ui:${encodeURIComponent(questionId)}:${encodeURIComponent(artifactId)}`;
}

function readArtifactCardUi(
  key: string,
  experiment: ExperimentState,
): ArtifactCardUi {
  const fallback: ArtifactCardUi = {
    version: 1,
    textMode: "collapsed",
    experiment: { ...experiment },
    experimentRan: false,
    prediction: null,
    runNumber: 0,
    scenario: "invalid",
  };
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      value.version !== 1 ||
      (value.textMode !== "collapsed" &&
        value.textMode !== "pinned" &&
        value.textMode !== "overlay") ||
      !isExperimentState(value.experiment) ||
      typeof value.experimentRan !== "boolean" ||
      !(
        value.prediction === null ||
        (typeof value.prediction === "number" &&
          Number.isInteger(value.prediction) &&
          value.prediction >= 0 &&
          value.prediction <= 3)
      ) ||
      typeof value.runNumber !== "number" ||
      !Number.isSafeInteger(value.runNumber) ||
      value.runNumber < 0 ||
      (value.scenario !== "invalid" && value.scenario !== "repeat")
    )
      return fallback;
    return {
      version: 1,
      textMode: value.textMode === "pinned" ? "pinned" : "collapsed",
      experiment: { ...value.experiment },
      experimentRan: value.experimentRan,
      prediction: value.prediction,
      runNumber: value.runNumber,
      scenario: value.scenario,
    };
  } catch {
    return fallback;
  }
}

function ArtifactBoard(props: ArtifactBoardProps): React.ReactElement {
  const [layoutPreference, setLayoutPreference] =
    React.useState<ArtifactLayoutPreference>(readArtifactLayoutPreference);
  const [containerWidth, setContainerWidth] = React.useState(0);
  const boardRef = React.useRef<HTMLElement | null>(null);
  const layoutSelectId = React.useId();
  React.useLayoutEffect(() => {
    const element = boardRef.current;
    if (!element) return;
    const initialWidth =
      element.clientWidth -
      parseFloat(getComputedStyle(element).paddingLeft) -
      parseFloat(getComputedStyle(element).paddingRight);
    if (initialWidth > 0) setContainerWidth(initialWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || entry.contentRect.width <= 0) return;
      const width = entry.contentRect.width;
      setContainerWidth((previous) =>
        Math.abs(previous - width) < 0.5 ? previous : width,
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  React.useEffect(() => {
    try {
      localStorage.setItem(
        ARTIFACT_LAYOUT_STORAGE_KEY,
        JSON.stringify({ version: 1, preference: layoutPreference }),
      );
    } catch {}
  }, [layoutPreference]);
  const entries: ArtifactEntry[] = props.questions.flatMap((question) =>
    [...new Set(question.artifactIds)].map(
      (id) =>
        ({
          question,
          id,
          kind:
            id === "simulator"
              ? "simulator"
              : id === "comparison"
                ? "comparison"
                : "note",
        }) satisfies ArtifactEntry,
    ),
  );
  const priority = { simulator: 0, comparison: 1, note: 2 };
  entries.sort((left, right) => priority[left.kind] - priority[right.kind]);
  const simulatorSource =
    entries.find(
      (entry) => entry.kind === "simulator" && entry.question.id === "q2",
    ) || entries.find((entry) => entry.kind === "simulator");
  const columns = artifactColumnCount({
    preference: layoutPreference,
    width: containerWidth,
    itemCount: entries.length,
  });
  return (
    <section
      ref={boardRef}
      className="artifact-board"
      aria-label="当前探索树的学习产物"
      data-layout-preference={layoutPreference}
      data-column-count={columns}
    >
      <div className="artifact-board-heading">
        <span>整棵对话树 · {entries.length} 份产物 · 交互优先</span>
        <div className="artifact-layout-controls">
          <label htmlFor={layoutSelectId}>布局</label>
          <span className="artifact-layout-select">
            <select
              id={layoutSelectId}
              aria-label="产物布局"
              value={layoutPreference}
              onChange={(event) => {
                if (isArtifactLayoutPreference(event.target.value))
                  setLayoutPreference(event.target.value);
              }}
            >
              <option value="single">单列</option>
              <option value="auto">自动多列</option>
              <option value="2">2 列</option>
              <option value="3">3 列</option>
              <option value="4">4 列</option>
            </select>
            <Glyph name="chevron" size={12} />
          </span>
          <span
            className="artifact-columns-status"
            aria-live="polite"
            aria-label="当前产物列数"
          >
            当前 {columns} 列
          </span>
        </div>
      </div>
      {entries.length ? (
        <div
          className="artifact-card-list"
          role="list"
          data-columns={columns}
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {entries.map((entry) => (
            <ArtifactLearningCard
              key={`${entry.question.id}:${entry.id}`}
              entry={entry}
              active={entry.question.id === props.activeQuestionId}
              onQuestion={props.onQuestion}
              onContextMenu={props.onContextMenu}
              onAsk={props.onAsk}
              preview={entry === simulatorSource ? props.preview : null}
            />
          ))}
        </div>
      ) : (
        <div className="artifact-board-empty">
          <Glyph name="layers" size={30} />
          <h4>这棵探索树还没有学习产物</h4>
          <p>已有问题仍保留在对话树中。</p>
        </div>
      )}
    </section>
  );
}

function ArtifactLearningCard({
  entry,
  active,
  onQuestion,
  onContextMenu,
  onAsk,
  preview,
}: {
  entry: ArtifactEntry;
  active: boolean;
  onQuestion: ArtifactBoardProps["onQuestion"];
  onContextMenu: ArtifactBoardProps["onContextMenu"];
  onAsk: ArtifactBoardProps["onAsk"];
  preview: ArtifactBoardProps["preview"];
}): React.ReactElement {
  const savedStates = entry.question.snapshot.artifactStates.filter(
    (item) => item.id === entry.id,
  );
  const savedState = savedStates[savedStates.length - 1]?.state;
  const uiKey = artifactUiKey(entry.question.id, entry.id);
  const [initialUi] = React.useState<ArtifactCardUi>(() => {
    const restored = readArtifactCardUi(
      uiKey,
      savedState || { strategy: "row", invalidAt: 2 },
    );
    return preview?.id === entry.id && entry.kind === "simulator"
      ? {
          ...restored,
          experiment: { ...preview.state },
          experimentRan: true,
          prediction: null,
        }
      : restored;
  });
  const [textMode, setTextMode] = React.useState<ArtifactTextMode>(
    initialUi.textMode,
  );
  const [experiment, setExperiment] = React.useState<ExperimentState>(
    initialUi.experiment,
  );
  const [experimentRan, setExperimentRan] = React.useState(
    initialUi.experimentRan,
  );
  const [prediction, setPrediction] = React.useState<number | null>(
    initialUi.prediction,
  );
  const [runNumber, setRunNumber] = React.useState(initialUi.runNumber);
  const [scenario, setScenario] = React.useState<"invalid" | "repeat">(
    initialUi.scenario,
  );
  const cardRef = React.useRef<HTMLElement>(null);
  const previewStrategy =
    preview?.id === entry.id ? preview.state.strategy : undefined;
  const previewRow =
    preview?.id === entry.id ? preview.state.invalidAt : undefined;
  React.useEffect(() => {
    if (
      entry.kind !== "simulator" ||
      previewStrategy === undefined ||
      previewRow === undefined
    )
      return;
    setExperiment({ strategy: previewStrategy, invalidAt: previewRow });
    setExperimentRan(true);
    setPrediction(null);
    setRunNumber((number) => number + 1);
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [previewStrategy, previewRow, entry.kind]);
  React.useEffect(() => {
    if (textMode !== "overlay") return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTextMode("collapsed");
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [textMode]);
  React.useEffect(() => {
    const saved: ArtifactCardUi = {
      version: 1,
      textMode: textMode === "pinned" ? "pinned" : "collapsed",
      experiment: { ...experiment },
      experimentRan,
      prediction,
      runNumber,
      scenario,
    };
    try {
      localStorage.setItem(uiKey, JSON.stringify(saved));
    } catch {}
  }, [
    uiKey,
    textMode,
    experiment,
    experimentRan,
    prediction,
    runNumber,
    scenario,
  ]);

  const questionAnchor: Anchor = { kind: "question", id: entry.question.id };
  const artifactAnchor: Extract<Anchor, { kind: "artifact" }> = {
    kind: "artifact",
    id: entry.id,
    state: { ...experiment },
  };
  const answer =
    entry.question.answer ||
    "这个问题已经保存，教学 Agent 尚未给出回答。你可以回到对话继续追问。";
  const title =
    entry.kind === "simulator"
      ? "一次提交，还是逐行提交？"
      : entry.kind === "comparison"
        ? "原子性与幂等性，各守一道边界。"
        : entry.question.title;
  const label =
    entry.kind === "simulator"
      ? "交互实验"
      : entry.kind === "comparison"
        ? "可操作对照卡"
        : "学习笔记";
  const glyph =
    entry.kind === "simulator"
      ? "layers"
      : entry.kind === "comparison"
        ? "spark"
        : "book";
  const textId = `artifact-text-${entry.question.id}-${entry.id}`;
  const inserted =
    experiment.invalidAt === 0
      ? 3
      : experiment.strategy === "batch"
        ? 0
        : Math.max(0, experiment.invalidAt - 1);
  const changeExperiment = (state: ExperimentState) => {
    setExperiment({ ...state });
    setExperimentRan(false);
    setPrediction(null);
  };
  const renderText = () => (
    <div className="artifact-full-text" id={textId}>
      <span className="artifact-text-kicker">解释与推导</span>
      <h4>{entry.question.title}</h4>
      {answer.split("\n\n").map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      <div className="artifact-text-evidence">
        <Glyph name="source" size={14} />
        <span>合成材料</span>
        {entry.question.snapshot.evidenceIds.map((id) => (
          <span className="artifact-evidence-tag" key={id}>
            {id}
          </span>
        ))}
      </div>
    </div>
  );

  return (
    <article
      ref={cardRef}
      role="listitem"
      className={`artifact-card artifact-${entry.kind} artifact-mode-${textMode} ${active ? "artifact-current" : ""}`}
      data-artifact={`${entry.question.id}:${entry.id}`}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(questionAnchor, { x: event.clientX, y: event.clientY });
      }}
    >
      <div className="artifact-card-heading">
        <span className="artifact-card-kind">
          <Glyph name={glyph} size={15} />
          {label}
          <span>v1</span>
        </span>
        <button
          type="button"
          className="artifact-source-button"
          onClick={() => onQuestion(entry.question.id)}
          title={entry.question.title}
        >
          <Glyph name="tree" size={13} />
          {entry.question.id.startsWith("q-")
            ? "查看对话"
            : `${entry.question.id.toUpperCase()} · 查看对话`}
        </button>
      </div>
      <h3 className="artifact-card-title">{title}</h3>
      <div className="artifact-reading-tools">
        <button
          type="button"
          className="artifact-summary-line"
          onClick={() =>
            setTextMode((mode) =>
              mode === "overlay" ? "collapsed" : "overlay",
            )
          }
          aria-expanded={textMode !== "collapsed"}
          aria-controls={textId}
          title="展开解释"
        >
          {answer}
        </button>
        <div
          className="artifact-text-actions"
          role="group"
          aria-label="文字解释阅读方式"
        >
          <button
            type="button"
            className={`artifact-text-button ${textMode === "overlay" ? "artifact-selected" : ""}`}
            aria-expanded={textMode === "overlay"}
            aria-controls={textId}
            title="临时展开文字解释，收起后继续交互"
            onClick={() =>
              setTextMode((mode) =>
                mode === "overlay" ? "collapsed" : "overlay",
              )
            }
          >
            <Glyph
              name={textMode === "overlay" ? "close" : "focus"}
              size={13}
            />
            {textMode === "overlay" ? "收起" : "展开"}
          </button>
          <button
            type="button"
            className={`artifact-text-button ${textMode === "pinned" ? "artifact-selected" : ""}`}
            aria-expanded={textMode === "pinned"}
            aria-pressed={textMode === "pinned"}
            aria-controls={textId}
            title="在交互组件上方保留文字解释"
            onClick={() =>
              setTextMode((mode) =>
                mode === "pinned" ? "collapsed" : "pinned",
              )
            }
          >
            <Glyph name="book" size={13} />
            持续展开
          </button>
        </div>
      </div>
      {textMode === "pinned" && (
        <div className="artifact-pinned-text">{renderText()}</div>
      )}
      <div className="artifact-content-stage">
        <fieldset
          className="artifact-interaction"
          disabled={textMode === "overlay"}
          aria-hidden={textMode === "overlay"}
        >
          {entry.kind === "simulator" ? (
            <div
              className="artifact-simulator"
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onContextMenu(artifactAnchor, {
                  x: event.clientX,
                  y: event.clientY,
                });
              }}
            >
              <div className="artifact-sim-toolbar">
                <div
                  className="artifact-choice-group"
                  role="group"
                  aria-label="写入方式"
                >
                  {(
                    ["row", "batch"] satisfies ExperimentState["strategy"][]
                  ).map((strategy) => (
                    <button
                      type="button"
                      key={strategy}
                      aria-pressed={experiment.strategy === strategy}
                      className={
                        experiment.strategy === strategy
                          ? "artifact-selected"
                          : ""
                      }
                      onClick={() =>
                        changeExperiment({ ...experiment, strategy })
                      }
                    >
                      {strategy === "row" ? "逐行提交" : "整批事务"}
                    </button>
                  ))}
                </div>
                <label className="artifact-row-select">
                  输入
                  <select
                    aria-label="选择无效行"
                    value={experiment.invalidAt}
                    onChange={(event) =>
                      changeExperiment({
                        ...experiment,
                        invalidAt: Number(event.target.value),
                      })
                    }
                  >
                    <option value="0">全部有效</option>
                    <option value="1">第 1 行无效</option>
                    <option value="2">第 2 行无效</option>
                    <option value="3">第 3 行无效</option>
                  </select>
                  <Glyph name="chevron" size={13} />
                </label>
              </div>
              <div className="artifact-sim-stage">
                <div className="artifact-input-rows">
                  {["设计验收条件", "阅读已有代码", "编写回归测试"].map(
                    (row, index) => (
                      <div
                        key={row}
                        className={`artifact-input-row ${experiment.invalidAt === index + 1 ? "artifact-invalid-row" : ""} ${experimentRan && index < inserted ? "artifact-committed-row" : ""}`}
                      >
                        <span className="artifact-row-number">
                          0{index + 1}
                        </span>
                        <span>
                          {experiment.invalidAt === index + 1
                            ? "title 缺失"
                            : row}
                        </span>
                        <Glyph
                          name={
                            experiment.invalidAt === index + 1
                              ? "close"
                              : "check"
                          }
                          size={14}
                        />
                      </div>
                    ),
                  )}
                </div>
                <div className="artifact-database" key={runNumber}>
                  <div
                    className={`artifact-pipeline ${experimentRan ? "artifact-pipeline-running" : ""}`}
                    aria-hidden="true"
                  >
                    <i />
                    <i />
                    <i />
                  </div>
                  <Glyph name="layers" size={25} />
                  <strong
                    className={experimentRan ? "artifact-count-revealed" : ""}
                  >
                    {experimentRan ? inserted : "?"}
                  </strong>
                  <span>条新增记录</span>
                </div>
              </div>
              <div className="artifact-prediction">
                <span>
                  {experimentRan
                    ? prediction === null
                      ? "观察结果，再解释原因。"
                      : prediction === inserted
                        ? "预测正确，接着解释为什么。"
                        : `你预测 ${prediction} 条，实际是 ${inserted} 条。`
                    : "先猜一下，会留下几条？"}
                </span>
                {!experimentRan && (
                  <div role="group" aria-label="预测新增记录数">
                    {[0, 1, 2, 3].map((number) => (
                      <button
                        type="button"
                        aria-pressed={prediction === number}
                        className={
                          prediction === number ? "artifact-selected" : ""
                        }
                        key={number}
                        onClick={() => setPrediction(number)}
                      >
                        {number}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {experimentRan && (
                <div
                  className={`artifact-sim-result ${inserted === 0 ? "artifact-safe-result" : ""}`}
                  role="status"
                >
                  <Glyph name={inserted === 0 ? "check" : "source"} size={15} />
                  <span>
                    {experiment.invalidAt === 0
                      ? "全部输入有效，两种方式都写入 3 条记录。"
                      : experiment.strategy === "batch"
                        ? "整批校验拒绝输入；本次没有写入。"
                        : `第 ${experiment.invalidAt} 行校验失败；此前提交的 ${inserted} 条记录仍然存在。`}
                  </span>
                </div>
              )}
              <div className="artifact-sim-actions">
                <button
                  type="button"
                  className="artifact-run-button"
                  onClick={() => {
                    setExperimentRan(true);
                    setRunNumber((number) => number + 1);
                  }}
                >
                  <Glyph name={experimentRan ? "reset" : "spark"} size={14} />
                  {experimentRan ? "再运行一次" : "运行实验"}
                </button>
                <button
                  type="button"
                  className="artifact-ask-button"
                  onClick={() => onAsk(entry.question, artifactAnchor)}
                >
                  <Glyph name="tree" size={14} />
                  基于当前状态提问
                </button>
              </div>
              <p className="artifact-model-note">
                合成实验 · 展示校验与提交边界，不模拟隔离级别。
              </p>
            </div>
          ) : entry.kind === "comparison" ? (
            <div className="artifact-comparison">
              <div
                className="artifact-scenario-switch"
                role="group"
                aria-label="选择比较场景"
              >
                <button
                  type="button"
                  className={scenario === "invalid" ? "artifact-selected" : ""}
                  aria-pressed={scenario === "invalid"}
                  onClick={() => setScenario("invalid")}
                >
                  第二行无效
                </button>
                <button
                  type="button"
                  className={scenario === "repeat" ? "artifact-selected" : ""}
                  aria-pressed={scenario === "repeat"}
                  onClick={() => setScenario("repeat")}
                >
                  同一批重复提交
                </button>
              </div>
              <div className="artifact-boundary-grid">
                <div
                  className={`artifact-boundary artifact-atomic ${scenario === "invalid" ? "artifact-boundary-highlight" : ""}`}
                >
                  <span>原子性</span>
                  <h4>一次请求内部</h4>
                  <div className="artifact-boundary-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <p>
                    {scenario === "invalid"
                      ? "整批全部生效，或全部不生效。"
                      : "事务控制这一次写入的提交边界。"}
                  </p>
                  <small>事务边界</small>
                </div>
                <div
                  className={`artifact-boundary artifact-idempotent ${scenario === "repeat" ? "artifact-boundary-highlight" : ""}`}
                >
                  <span>幂等性</span>
                  <h4>多次重复请求</h4>
                  <div className="artifact-repeat-symbol" aria-hidden="true">
                    <Glyph name="reset" size={28} />
                    <span>1</span>
                  </div>
                  <p>
                    {scenario === "repeat"
                      ? "同一 external_id 不重复创建任务。"
                      : "唯一约束不负责整批回滚。"}
                  </p>
                  <small>唯一约束 + 冲突处理</small>
                </div>
              </div>
              <p className="artifact-comparison-result" role="status">
                {scenario === "invalid"
                  ? "这一次要检查：无效批次是否留下部分记录。"
                  : "这一次要检查：重复请求是否新增相同键的记录。"}
              </p>
              <button
                type="button"
                className="artifact-ask-button"
                onClick={() => onAsk(entry.question, questionAnchor)}
              >
                <Glyph name="tree" size={14} />
                结合这张对照卡追问
              </button>
            </div>
          ) : (
            <div className="artifact-note-visual">
              <span className="artifact-note-mark" aria-hidden="true">
                “
              </span>
              <div>
                <span className="artifact-note-label">从工作中留下的理解</span>
                <div className="artifact-note-metadata">
                  <span>
                    <Glyph name="source" size={14} />
                    {entry.question.snapshot.evidenceIds.length} 段证据
                  </span>
                  <span>
                    <Glyph name="tree" size={14} />
                    独立来源可追溯
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="artifact-note-read"
                onClick={() => setTextMode("pinned")}
              >
                阅读笔记
                <Glyph name="book" size={14} />
              </button>
            </div>
          )}
        </fieldset>
        {textMode === "overlay" && (
          <div
            className="artifact-text-overlay"
            role="region"
            aria-label="覆盖交互组件的文字解释"
            tabIndex={0}
          >
            <div className="artifact-overlay-toolbar">
              <span>
                <Glyph name="book" size={14} />
                文字解释 · 交互已暂停
              </span>
              <button
                type="button"
                className="artifact-overlay-close"
                aria-label="收起文字覆盖层"
                onClick={() => setTextMode("collapsed")}
              >
                <Glyph name="close" size={15} />
              </button>
            </div>
            <div className="artifact-overlay-scroll">{renderText()}</div>
            <span className="artifact-overlay-hint">Esc 收起，继续操作</span>
          </div>
        )}
      </div>
    </article>
  );
}

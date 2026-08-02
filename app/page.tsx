import Link from "next/link";

export default function Home() {
  return (
    <main className="landing-shell">
      <nav className="landing-nav">
        <div className="brand"><span className="brand-mark">ST</span><span>SinterTrace</span></div>
        <Link className="nav-entry" href="/workspace">进入工作台 <span aria-hidden="true">→</span></Link>
      </nav>

      <section className="landing-hero">
        <div className="landing-copy">
          <p className="eyebrow">Materials evidence workspace</p>
          <h1>让每个烧结结论，<br />都能回到<em>原文。</em></h1>
          <p className="landing-lead">面向材料科研文献的证据型抽取工作台。第一层由可替换的 LLM 理解开放文本，提出材料—工艺—温度—阶段候选；第二层由确定性校验器核对本次原文证据并路由：通过则自动确认，证据不足则交由科研人员复核。复核结果沉淀为高质量案例，经评测后持续改进检索与校验策略。</p>
          <div className="landing-actions">
            <Link className="primary-button landing-primary" href="/workspace">开始分析 <span aria-hidden="true">↗</span></Link>
            <a className="text-link" href="#workflow">了解工作方式</a>
          </div>
          <div className="trust-row"><span>原文证据定位</span><span>人工复核闭环</span><span>分析记录可追溯导出</span></div>
        </div>
        <div className="landing-visual" aria-label="证据到结论的示意">
          <div className="visual-label">EVIDENCE TRACE / 01</div>
          <p>The precursor was calcined at <mark className="evidence-temperature">700 °C</mark>. The pellets were then <mark className="evidence-process">sintered</mark> at <mark className="evidence-temperature">950 °C</mark> to obtain <mark className="evidence-material">LiFePO₄</mark>.</p>
          <div className="trace-line"><span>材料</span><i /><span>工艺：烧结</span><i /><strong>温度：950 °C</strong><i /><span>阶段：最终产物</span></div>
          <div className="visual-decision"><span>人工复核后确认</span><strong>证据已对齐</strong></div>
        </div>
      </section>

      <section className="landing-features" id="workflow">
        <article><span>01</span><h2>LLM 提出语义候选</h2><p>理解开放科研语言，枚举材料—工艺—温度—阶段候选，并为每个字段提供原文引用。</p></article>
        <article><span>02</span><h2>校验器核证并路由</h2><p>核对引用、数字、单位和材料关系；全部通过则自动确认，证据不足则进入人工复核。</p></article>
        <article><span>03</span><h2>科研人员复核提交</h2><p>检查高亮与事件链，确认或修正关系和证据范围；提交时保留模型候选与完整审计记录。</p></article>
        <article><span>04</span><h2>学习经验，不复用答案</h2><p>案例库帮助识别材料名、别名和经复核的判断方法；每篇新文本的温度仍必须由其自身原文证据重新确认。</p></article>
      </section>

      <section className="landing-boundary">
        <p className="panel-kicker">Product boundary</p>
        <h2>第一层只提出候选，第二层决定自动确认还是转人工复核。</h2>
        <p>“需人工复核”表示 LLM 已提出候选，但确定性校验器尚未获得足够证据支持自动确认，并不等于模型调用失败。案例库只提供材料名称归一化、候选提示和判断经验，不能复制历史案例的温度或替代本次原文；所有结论都必须重新核对当前输入文本。</p>
        <Link className="secondary-button" href="/workspace">打开工作台</Link>
      </section>
    </main>
  );
}

import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const projectRoot = new URL("../", import.meta.url);

async function render(path = "/") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`http://localhost${path}`, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders a dedicated SinterTrace product landing page", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /<title>SinterTrace · 烧结温度证据抽取<\/title>/);
  assert.match(html, /让每个烧结结论/);
  assert.match(html, /进入工作台/);
  assert.match(html, /LLM 提出语义候选/);
  assert.match(html, /校验器核证并路由/);
  assert.match(html, /科研人员复核提交/);
  assert.match(html, /学习经验，不复用答案/);
  assert.match(html, /第一层只提出候选，第二层决定自动确认还是转人工复核/);
  assert.match(html, /材料/);
  assert.match(html, /工艺：烧结/);
  assert.match(html, /温度：950 °C/);
  assert.match(html, /阶段：最终产物/);
  assert.doesNotMatch(html, /version-tag|>V4</);
  assert.doesNotMatch(html, /Original evidence/);
  assert.doesNotMatch(html, /导出 V2 JSON/);
  assert.doesNotMatch(html, /英文文献片段/);
  assert.match(html, /http:\/\/localhost:3000\/og\.png/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|Building your site/);
});

test("server-renders the tool as a separate three-pane workspace", async () => {
  const response = await render("/workspace");
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /<title>SinterTrace 工作台<\/title>/);
  assert.match(html, /最近案例/);
  assert.match(html, /原文与证据/);
  assert.match(html, /这是一个空白分析面/);
  assert.match(html, /证据链将在这里生成/);
  assert.match(html, /一键粘贴/);
  assert.match(html, /新建分析/);
  assert.match(html, /操作记录/);
  assert.match(html, /导入 JSON/);
  assert.match(html, /导出记录/);
  assert.match(html, /使用说明/);
  assert.match(html, /LLM 接口/);
  assert.match(html, /LLM 候选 \+ 确定性校验器 V3.4/);
  assert.match(html, /新文本由服务端调用可替换的 LLM 接口/);
  assert.match(html, /官方示范 · 历史案例/);
  assert.match(html, /确认 <strong>1<\/strong>/);
  assert.match(html, /复核 <strong>4<\/strong>/);
  assert.match(html, /未发现 <strong>1<\/strong>/);
  assert.doesNotMatch(html, /让每个烧结结论/);
  assert.doesNotMatch(html, /规则置信度/);
});

test("starter preview is removed and project metadata is complete", async () => {
  const [page, workspacePage, workspaceComponent, layout, packageJson] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/workspace/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/SinterEvidenceApp.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(page, /SinterEvidenceApp/);
  assert.match(page, /href="\/workspace"/);
  assert.match(workspacePage, /SinterEvidenceApp/);
  assert.match(workspaceComponent, /type: "REOPEN"/);
  assert.match(workspaceComponent, /机器原判、原人工结论和全部操作历史不会删除/);
  assert.match(workspaceComponent, /checked=\{reopenAcknowledged\}/);
  assert.match(workspaceComponent, /disabled=\{!reopenAcknowledged\}/);
  assert.match(workspaceComponent, /LOCAL_CASE_STORE_KEY/);
  assert.match(workspaceComponent, /serializeLocalCaseStore/);
  assert.match(workspaceComponent, /humanEvidenceAnnotations/);
  assert.match(workspaceComponent, /拖选原文中的文字/);
  assert.match(workspaceComponent, /officialLlmTrace/);
  assert.match(workspaceComponent, /LLM 候选 · 校验器 V3.4/);
  assert.match(workspaceComponent, /为什么“复核说明”必填/);
  assert.match(workspaceComponent, /案例库只帮助识别材料名、别名和判断方法/);
  assert.doesNotMatch(workspaceComponent, /version-tag|>V4</);
  assert.match(workspaceComponent, /新文本：在线混合分析/);
  assert.match(workspaceComponent, /工作台使用说明/);
  assert.match(workspaceComponent, /导入 p06 示例/);
  assert.match(workspaceComponent, /createV2Export\(\[source\]/);
  assert.match(workspaceComponent, /parseV2Export\(serialized\)/);
  assert.match(layout, /generateMetadata/);
  assert.match(layout, /og\.png/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  await access(new URL("../public/og.png", import.meta.url));
  await assert.rejects(access(new URL("../app/_sites-preview", import.meta.url)));
  await access(projectRoot);
});

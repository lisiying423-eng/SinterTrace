import { analyzeWithLlm } from "../../../lib/llm/server.ts";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" } });
}

export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return json({ error: "请求必须使用 application/json。" }, 415);
  try {
    const body = await request.json() as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const targetMaterial = typeof body.targetMaterial === "string" ? body.targetMaterial.trim() : "";
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!id || !targetMaterial || !text) return json({ error: "案例 ID、目标材料和文献片段均为必填项。" }, 400);
    if (id.length > 100 || targetMaterial.length > 200 || text.length > 20_000) return json({ error: "输入超出限制：目标材料最多 200 字符，文献片段最多 20,000 字符。" }, 413);
    return json(await analyzeWithLlm(id, targetMaterial, text));
  } catch (cause) {
    return json({ error: cause instanceof Error ? cause.message : "分析请求无法完成。" }, 500);
  }
}

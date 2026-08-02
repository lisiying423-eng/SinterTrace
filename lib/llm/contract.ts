import proposalSchema from "../../schemas/llm-event-graph-proposal-v3.schema.json" with { type: "json" };
import { dereferenceJsonSchema, validateJsonSchemaSubset } from "./json-schema-subset.ts";
import { EVENT_GRAPH_PROMPT_V32 } from "./prompt.ts";

const TOOL_NAME = "submit_event_graph";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function buildLlmRequest(model: string, targetMaterial: string, text: string) {
  return {
    model,
    messages: [
      { role: "system", content: EVENT_GRAPH_PROMPT_V32 },
      { role: "user", content: `TARGET MATERIAL START\n${targetMaterial}\nTARGET MATERIAL END\nDOCUMENT START\n${text}\nDOCUMENT END` },
    ],
    tools: [{
      type: "function",
      function: {
        name: TOOL_NAME,
        description: "Submit exactly one complete SinterTrace EventGraph proposal. This function does not execute an external action.",
        parameters: dereferenceJsonSchema(proposalSchema as Record<string, unknown>),
      },
    }],
    tool_choice: { type: "function", function: { name: TOOL_NAME } },
    parallel_tool_calls: false,
    temperature: 0,
    max_completion_tokens: 7000,
    stream: false,
    enable_thinking: false,
  };
}

export function parseLlmToolResponse(payload: unknown) {
  const root = isObject(payload) ? payload : {};
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const choice = isObject(choices[0]) ? choices[0] : {};
  const message = isObject(choice.message) ? choice.message : {};
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  if (calls.length === 0) return { status: "invalid_output" as const, proposal: null, failureCodes: ["TOOL_CALL_MISSING"] };
  if (calls.length !== 1) return { status: "invalid_output" as const, proposal: null, failureCodes: ["MULTIPLE_TOOL_CALLS"] };
  const call = isObject(calls[0]) ? calls[0] : {};
  const fn = isObject(call.function) ? call.function : {};
  if (fn.name !== TOOL_NAME) return { status: "invalid_output" as const, proposal: null, failureCodes: ["WRONG_TOOL_NAME"] };
  if (typeof fn.arguments !== "string") return { status: "invalid_output" as const, proposal: null, failureCodes: ["TOOL_ARGUMENTS_NOT_STRING"] };
  let proposal: unknown;
  try { proposal = JSON.parse(fn.arguments); }
  catch { return { status: "invalid_output" as const, proposal: null, failureCodes: ["INVALID_TOOL_ARGUMENTS_JSON"] }; }
  const errors = validateJsonSchemaSubset(proposal, proposalSchema as Record<string, unknown>);
  return errors.length
    ? { status: "invalid_output" as const, proposal, failureCodes: ["V3_SCHEMA_VALIDATION_FAILED", ...errors.slice(0, 8)] }
    : { status: "accepted" as const, proposal, failureCodes: [] as string[] };
}

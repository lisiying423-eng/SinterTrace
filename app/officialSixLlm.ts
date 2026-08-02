import type { DecisionStatus, EvidenceKind } from "../lib/domain";

export interface OfficialLlmTrace {
  caseId: string;
  model: "qwen3.7-plus-2026-05-26";
  validatorVersion: "3.4.0";
  status: DecisionStatus;
  finalTemperatureC: number | null;
  reasonCodes: string[];
  evidence: Array<{ kind: EvidenceKind; quote: string }>;
  explanation: string;
}

export const officialLlmTraces: Record<string, OfficialLlmTrace> = {
  p01: {
    caseId: "p01", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "manual_review", finalTemperatureC: null,
    reasonCodes: ["TARGET_ENTITY_MISSING", "INFERRED_MATERIAL_FLOW", "TARGET_FLOW_NOT_ESTABLISHED"],
    evidence: [{ kind: "material", quote: "final LiFePO4 cathode material" }, { kind: "process", quote: "sintered" }, { kind: "temperature", quote: "700 °C" }, { kind: "stage", quote: "final" }],
    explanation: "LLM 已提出 LiFePO4 前驱体—烧结—700 °C—最终产物候选；校验器因前驱体到目标材料的传递及名称关系证据不足而保守送审。这不是模型调用失败。",
  },
  p02: {
    caseId: "p02", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "manual_review", finalTemperatureC: null,
    reasonCodes: ["TEMPERATURE_NOT_UNIQUE_SINGLE"],
    evidence: [{ kind: "material", quote: "samples B1–B5" }, { kind: "process", quote: "sintered" }, { kind: "temperature", quote: "500, 550, 600, 650, and 700 °C" }],
    explanation: "LLM 已识别明确烧结事件，但原文给出 500–700 °C 温度序列；校验器不能无依据选择唯一最终温度，因此进入人工复核。",
  },
  p03: {
    caseId: "p03", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "manual_review", finalTemperatureC: null,
    reasonCodes: ["INFERRED_MATERIAL_FLOW", "TARGET_FLOW_NOT_ESTABLISHED"],
    evidence: [{ kind: "material", quote: "LiFePO4" }, { kind: "process", quote: "sintering was performed" }, { kind: "temperature", quote: "700 °C" }],
    explanation: "LLM 已提出 Precursors—烧结—700 °C 候选；校验器尚不能从片段内充分证明 Precursors 与目标 LiFePO4 的材料传递关系，因此进入人工复核。",
  },
  p04: {
    caseId: "p04", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "not_found", finalTemperatureC: null,
    reasonCodes: ["NO_RELEVANT_SINTERING_EVENT"],
    evidence: [{ kind: "material", quote: "CZYbEN-CP" }, { kind: "process", quote: "calcined" }, { kind: "unsupported_temperature", quote: "800 °C, 1000 °C, and 1250 °C" }],
    explanation: "LLM 识别到的是 calcination 而非 sintering；校验器拒绝把相邻煅烧温度误报为烧结温度，因此判定未发现。",
  },
  p05: {
    caseId: "p05", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "manual_review", finalTemperatureC: null,
    reasonCodes: ["TEMPERATURE_NOT_UNIQUE_SINGLE"],
    evidence: [{ kind: "material", quote: "CP" }, { kind: "process", quote: "direct sintering" }, { kind: "temperature", quote: "1200 °C and 1300 °C" }],
    explanation: "LLM 已提出 1200 °C 与 1300 °C 两个烧结候选；温度不唯一，且 CP 到 CZYbEN-CP 的身份关系不够显式，因此需要人工裁决。",
  },
  p06: {
    caseId: "p06", model: "qwen3.7-plus-2026-05-26", validatorVersion: "3.4.0", status: "confirmed", finalTemperatureC: 1300,
    reasonCodes: ["UNIQUE_EXPLICIT_SINTERING", "DIRECT_TARGET_MATERIAL_EVIDENCE", "IMPLICIT_STATE_TRANSITION"],
    evidence: [{ kind: "material", quote: "RE-HEOs-CP" }, { kind: "process", quote: "sintered" }, { kind: "temperature", quote: "1300 °C" }],
    explanation: "LLM 提出的 RE-HEOs-CP—烧结—1300 °C 候选在局部原文中直接对应，校验器确认关键字段证据完整，因此自动确认。",
  },
};

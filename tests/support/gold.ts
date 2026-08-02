import { readFileSync } from "node:fs";
import { sampleCases } from "../../app/sampleCases.ts";

export type GoldResponse = "record" | "validation_error";
export type GoldStatus = "confirmed" | "manual_review" | "not_found";
export type GoldSeverity = "critical" | "major" | "normal";

export interface GoldExpected {
  response: GoldResponse;
  status?: GoldStatus;
  temperature_c?: number | null;
  required_reason_codes?: string[];
  forbidden_reason_codes?: string[];
  evidence_must_contain?: string[];
  temperature_shape?: "single" | "range" | "series" | "uncertainty" | "rate";
  process?: string;
}

export interface GoldCase {
  id: string;
  category: string;
  source_case_id?: string;
  target_material?: string;
  text?: string;
  expected: GoldExpected;
  severity: GoldSeverity;
  notes?: string;
}

export interface GoldSet {
  contract: "sintertrace.gold-set";
  schema_version: "1.0.0";
  description: string;
  cases: GoldCase[];
}

export interface ResolvedGoldCase extends GoldCase {
  target_material: string;
  text: string;
}

const fixtureUrl = new URL("../fixtures/gold-v2.json", import.meta.url);

export const goldSet = JSON.parse(
  readFileSync(fixtureUrl, "utf8"),
) as GoldSet;

export function resolveGoldCase(input: GoldCase): ResolvedGoldCase {
  if (input.source_case_id) {
    const source = sampleCases.find((item) => item.id === input.source_case_id);
    if (!source) {
      throw new Error(`${input.id}: unknown source_case_id ${input.source_case_id}`);
    }
    return {
      ...input,
      target_material: source.target_material,
      text: source.text,
    };
  }

  if (input.target_material === undefined || input.text === undefined) {
    throw new Error(`${input.id}: synthetic case requires target_material and text`);
  }

  return {
    ...input,
    target_material: input.target_material,
    text: input.text,
  };
}

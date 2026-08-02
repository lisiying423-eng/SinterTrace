import type { Metadata } from "next";
import { SinterEvidenceApp } from "../SinterEvidenceApp";

export const metadata: Metadata = {
  title: "SinterTrace 工作台",
  description: "材料文献烧结工艺事件的证据抽取、校验与人工复核工作台。",
};

export default function WorkspacePage() {
  return <SinterEvidenceApp />;
}

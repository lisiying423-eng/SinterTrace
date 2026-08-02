import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol = requestHeaders.get("x-forwarded-proto") ?? "http";
  const base = host ? `${protocol}://${host}` : "http://localhost:3000";
  const imageUrl = new URL("/og.png", base).toString();

  return {
    title: "SinterTrace · 烧结温度证据抽取",
    description: "证据优先的材料文献烧结温度抽取、三态判定与人工审计工具。",
    openGraph: {
      title: "SinterTrace",
      description: "证据优先的烧结温度抽取与复核",
      images: [{ url: imageUrl, width: 1672, height: 941, alt: "SinterTrace social preview" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "SinterTrace",
      description: "证据优先的烧结温度抽取与复核",
      images: [imageUrl],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

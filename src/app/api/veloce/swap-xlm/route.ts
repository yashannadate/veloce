import { NextRequest, NextResponse } from "next/server";
import { handleSwapXlmGet, handleSwapXlmPost } from "@/lib/swapXlm";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const result = await handleSwapXlmGet(request);
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: NextRequest) {
  const result = await handleSwapXlmPost(request);
  return NextResponse.json(result.body, { status: result.status });
}

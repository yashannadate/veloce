import { NextRequest, NextResponse } from "next/server";
import { claimStealthUsdcTransfer } from "@/lib/claimStealth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, reason: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const result = await claimStealthUsdcTransfer(body);
  return NextResponse.json(result.body, { status: result.status });
}

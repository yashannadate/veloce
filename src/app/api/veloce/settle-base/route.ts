import { NextRequest, NextResponse } from "next/server";
import { settleBaseSepoliaCctp } from "@/lib/settleBase";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      {
        ok: false,
        fallbackRequired: false,
        reason: "Invalid JSON request body.",
      },
      { status: 400 }
    );
  }

  const result = await settleBaseSepoliaCctp(body);
  return NextResponse.json(result.body, { status: result.status });
}

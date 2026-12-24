import { NextRequest, NextResponse } from "next/server";
import { handlePayGet, handlePayPost } from "@/lib/payRouteHandler";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const result = await handlePayGet(request);
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: NextRequest) {
  const result = await handlePayPost(request);
  return NextResponse.json(result.body, { status: result.status });
}

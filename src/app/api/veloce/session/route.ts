import { NextRequest, NextResponse } from "next/server";
import { handleSessionGet, handleSessionPost } from "@/lib/sessionRouteHandler";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const result = await handleSessionGet(request);
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: NextRequest) {
  const result = await handleSessionPost(request);
  return NextResponse.json(result.body, { status: result.status });
}

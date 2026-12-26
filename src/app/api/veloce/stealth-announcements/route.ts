import { NextRequest, NextResponse } from "next/server";
import {
  handleStealthAnnouncementsGet,
  handleStealthAnnouncementsPatch,
  handleStealthAnnouncementsPost,
} from "@/lib/sessionRouteHandler";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const result = await handleStealthAnnouncementsGet(request);
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: NextRequest) {
  const result = await handleStealthAnnouncementsPost(request);
  return NextResponse.json(result.body, { status: result.status });
}

export async function PATCH(request: NextRequest) {
  const result = await handleStealthAnnouncementsPatch(request);
  return NextResponse.json(result.body, { status: result.status });
}

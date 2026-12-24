import { NextRequest, NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import {
  listPublicSessions,
  upsertPublicSession,
  type SessionEventKind,
} from "@/lib/db";
import { fetchCctpV2Attestation } from "@/lib/cctp";
import { discoverAnchorToml } from "@/lib/sep45";

export const runtime = "nodejs";

const VALID_EVENT_KINDS = new Set<SessionEventKind>([
  "wallet_created",
  "wallet_reconnected",
  "dual_rules_installed",
  "deposit_executed",
  "owner_withdraw",
  "ttl_bumped",
  "attack_blocked",
  "rules_revoked",
  "cctp_resumed",
  "cctp_bridge_initiated",
  "sep_previewed",
]);

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action")?.trim();

  if (action === "cctp") {
    const domainRaw = searchParams.get("domain")?.trim();
    const txHash = searchParams.get("txHash")?.trim() || "";
    const domainId = Number(domainRaw);
    if (!Number.isInteger(domainId) || domainId < 0) {
      return NextResponse.json(
        { success: false, error: "Valid integer CCTP domain ID is required." },
        { status: 400 }
      );
    }
    try {
      const attestation = await fetchCctpV2Attestation({
        sourceDomainId: domainId,
        burnTxHash: txHash,
      });
      return NextResponse.json({ success: true, data: attestation });
    } catch (err) {
      return NextResponse.json(
        {
          success: false,
          error:
            err instanceof Error ? err.message : "CCTP V2 attestation check failed",
        },
        { status: 400 }
      );
    }
  }

  if (action === "sep-toml") {
    const domain = searchParams.get("domain")?.trim() || "testanchor.stellar.org";
    try {
      const discovery = await discoverAnchorToml(domain);
      return NextResponse.json({ success: true, data: discovery });
    } catch (err) {
      return NextResponse.json(
        {
          success: false,
          error:
            err instanceof Error ? err.message : "Anchor TOML discovery failed",
        },
        { status: 400 }
      );
    }
  }

  const smartAccountId = searchParams.get("smartAccountId")?.trim();
  if (smartAccountId && !StrKey.isValidContract(smartAccountId)) {
    return NextResponse.json(
      { success: false, error: "Invalid Stellar C... contract address." },
      { status: 400 }
    );
  }

  const sessions = listPublicSessions(smartAccountId || undefined);
  return NextResponse.json({ success: true, data: { sessions } });
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const smartAccountId =
    typeof body.smartAccountId === "string" ? body.smartAccountId.trim() : "";
  if (!StrKey.isValidContract(smartAccountId)) {
    return NextResponse.json(
      { success: false, error: "Valid smartAccountId (C...) is required." },
      { status: 400 }
    );
  }

  const sessionPublicKey =
    typeof body.sessionPublicKey === "string"
      ? body.sessionPublicKey.trim()
      : undefined;
  if (sessionPublicKey && !StrKey.isValidEd25519PublicKey(sessionPublicKey)) {
    return NextResponse.json(
      { success: false, error: "Invalid sessionPublicKey (G...)." },
      { status: 400 }
    );
  }

  const policyStatus =
    body.policyStatus === "active" ||
    body.policyStatus === "partial" ||
    body.policyStatus === "revoked" ||
    body.policyStatus === "unconfigured"
      ? body.policyStatus
      : undefined;

  let event:
    | {
        kind: SessionEventKind;
        title: string;
        detail: string;
        txHash?: string;
        ledger?: number;
        status: "success" | "blocked" | "info";
      }
    | undefined;

  if (body.event && typeof body.event === "object") {
    const rawEvt = body.event as Record<string, unknown>;
    const kind = rawEvt.kind as SessionEventKind;
    if (!VALID_EVENT_KINDS.has(kind)) {
      return NextResponse.json(
        { success: false, error: "Unsupported session event kind." },
        { status: 400 }
      );
    }
    const status =
      rawEvt.status === "success" ||
      rawEvt.status === "blocked" ||
      rawEvt.status === "info"
        ? rawEvt.status
        : "info";

    event = {
      kind,
      title: typeof rawEvt.title === "string" ? rawEvt.title.slice(0, 120) : kind,
      detail:
        typeof rawEvt.detail === "string" ? rawEvt.detail.slice(0, 400) : "",
      txHash:
        typeof rawEvt.txHash === "string" && /^[0-9a-fA-F]{64}$/.test(rawEvt.txHash)
          ? rawEvt.txHash
          : undefined,
      ledger:
        typeof rawEvt.ledger === "number" && Number.isInteger(rawEvt.ledger)
          ? rawEvt.ledger
          : undefined,
      status,
    };
  }

  try {
    const updated = upsertPublicSession({
      smartAccountId,
      credentialId:
        typeof body.credentialId === "string" ? body.credentialId : undefined,
      sessionPublicKey,
      usdcRuleId:
        typeof body.usdcRuleId === "number" ? body.usdcRuleId : undefined,
      vaultRuleId:
        typeof body.vaultRuleId === "number" ? body.vaultRuleId : undefined,
      maxCapStroops:
        typeof body.maxCapStroops === "string" ? body.maxCapStroops : undefined,
      expiryLedger:
        typeof body.expiryLedger === "number" ? body.expiryLedger : undefined,
      policyStatus,
      cctpBurnTxHash:
        typeof body.cctpBurnTxHash === "string" ? body.cctpBurnTxHash : undefined,
      cctpSourceDomain:
        typeof body.cctpSourceDomain === "number"
          ? body.cctpSourceDomain
          : undefined,
      sepAnchorDomain:
        typeof body.sepAnchorDomain === "string" ? body.sepAnchorDomain : undefined,
      event,
    });

    return NextResponse.json({ success: true, data: updated });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error ? err.message : "Failed to persist session metadata",
      },
      { status: 400 }
    );
  }
}

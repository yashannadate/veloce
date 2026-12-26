import { StrKey } from "@stellar/stellar-sdk";
import {
  assertNoSecretMaterial,
  listPublicSessions,
  listStealthAnnouncements,
  publishStealthAnnouncement,
  updateStealthAnnouncement,
  upsertPublicSession,
  type SessionEventKind,
} from "./db.ts";
import { checkBaseSepoliaUsdcDelivery, fetchCctpV2Attestation } from "./cctp.ts";
import { discoverAnchorToml } from "./sep45.ts";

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

export interface JsonResult {
  status: number;
  body: Record<string, unknown>;
}

export async function handleSessionGet(
  request: Pick<Request, "url">
): Promise<JsonResult> {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action")?.trim();

  if (action === "cctp") {
    const domainRaw = searchParams.get("domain")?.trim();
    const txHash = searchParams.get("txHash")?.trim() || "";
    const domainId = Number(domainRaw);
    if (!Number.isInteger(domainId) || domainId < 0) {
      return {
        status: 400,
        body: { success: false, error: "Valid integer CCTP domain ID is required." },
      };
    }
    try {
      const attestation = await fetchCctpV2Attestation({
        sourceDomainId: domainId,
        burnTxHash: txHash,
      });
      return { status: 200, body: { success: true, data: attestation } };
    } catch (err) {
      return {
        status: 400,
        body: {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : "CCTP V2 attestation check failed",
        },
      };
    }
  }

  if (action === "base-sepolia-delivery") {
    const recipient = searchParams.get("recipient")?.trim() || "";
    try {
      const delivery = await checkBaseSepoliaUsdcDelivery({
        recipientAddress: recipient,
      });
      return { status: 200, body: { success: true, data: delivery } };
    } catch (err) {
      return {
        status: 400,
        body: {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : "Base Sepolia delivery status check failed",
        },
      };
    }
  }

  if (action === "sep-toml") {
    const domain = searchParams.get("domain")?.trim() || "testanchor.stellar.org";
    try {
      const discovery = await discoverAnchorToml(domain);
      return { status: 200, body: { success: true, data: discovery } };
    } catch (err) {
      return {
        status: 400,
        body: {
          success: false,
          error:
            err instanceof Error ? err.message : "Anchor TOML discovery failed",
        },
      };
    }
  }

  if (action === "stealth-announcements") {
    return {
      status: 200,
      body: {
        success: true,
        data: { announcements: listStealthAnnouncements() },
      },
    };
  }

  const smartAccountId = searchParams.get("smartAccountId")?.trim();
  if (smartAccountId && !StrKey.isValidContract(smartAccountId)) {
    return {
      status: 400,
      body: { success: false, error: "Invalid Stellar C... contract address." },
    };
  }

  const sessions = listPublicSessions(smartAccountId || undefined);
  return { status: 200, body: { success: true, data: { sessions } } };
}

export async function handleSessionPost(
  request: Pick<Request, "json">
): Promise<JsonResult> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      body: { success: false, error: "Invalid JSON payload." },
    };
  }

  if (body.action === "publish_stealth_announcement") {
    try {
      assertNoSecretMaterial(body);
      const created = publishStealthAnnouncement({
        ephemeralPubKey:
          typeof body.ephemeralPubKey === "string" ? body.ephemeralPubKey : "",
        viewTag: typeof body.viewTag === "string" ? body.viewTag : "",
        stealthAddress:
          typeof body.stealthAddress === "string" ? body.stealthAddress : "",
        burnTxHash:
          typeof body.burnTxHash === "string" ? body.burnTxHash : "",
        amountUsdc:
          typeof body.amountUsdc === "string" ? body.amountUsdc : "",
        recipientMainAddress:
          typeof body.recipientMainAddress === "string"
            ? body.recipientMainAddress
            : undefined,
        baseTxHash:
          typeof body.baseTxHash === "string" ? body.baseTxHash : undefined,
      });
      return { status: 200, body: { success: true, data: created } };
    } catch (err) {
      return {
        status: 400,
        body: {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : "Failed to publish stealth announcement",
        },
      };
    }
  }

  const smartAccountId =
    typeof body.smartAccountId === "string" ? body.smartAccountId.trim() : "";
  if (!StrKey.isValidContract(smartAccountId)) {
    return {
      status: 400,
      body: {
        success: false,
        error: "Valid smartAccountId (C...) is required.",
      },
    };
  }

  const sessionPublicKey =
    typeof body.sessionPublicKey === "string"
      ? body.sessionPublicKey.trim()
      : undefined;
  if (sessionPublicKey && !StrKey.isValidEd25519PublicKey(sessionPublicKey)) {
    return {
      status: 400,
      body: { success: false, error: "Invalid sessionPublicKey (G...)." },
    };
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
      return {
        status: 400,
        body: { success: false, error: "Unsupported session event kind." },
      };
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

    return { status: 200, body: { success: true, data: updated } };
  } catch (err) {
    return {
      status: 400,
      body: {
        success: false,
        error:
          err instanceof Error ? err.message : "Failed to persist session metadata",
      },
    };
  }
}

export async function handleStealthAnnouncementsGet(
  request: Pick<Request, "url">
): Promise<JsonResult> {
  const { searchParams } = new URL(request.url);
  const recipientMainAddress =
    searchParams.get("recipientMainAddress")?.trim() || undefined;
  if (
    recipientMainAddress &&
    !/^0x[a-fA-F0-9]{40}$/.test(recipientMainAddress)
  ) {
    return {
      status: 400,
      body: { ok: false, error: "Invalid Base Sepolia address format." },
    };
  }
  const announcements = listStealthAnnouncements(recipientMainAddress);
  return {
    status: 200,
    body: {
      ok: true,
      announcements,
    },
  };
}

export async function handleStealthAnnouncementsPost(
  request: Pick<Request, "json">
): Promise<JsonResult> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      body: { ok: false, error: "Invalid JSON payload." },
    };
  }

  try {
    assertNoSecretMaterial(body);
    const created = publishStealthAnnouncement({
      ephemeralPubKey:
        typeof body.ephemeralPubKey === "string" ? body.ephemeralPubKey : "",
      viewTag: typeof body.viewTag === "string" ? body.viewTag : "",
      stealthAddress:
        typeof body.stealthAddress === "string" ? body.stealthAddress : "",
      burnTxHash:
        typeof body.burnTxHash === "string"
          ? body.burnTxHash
          : typeof body.stellarTxHash === "string"
            ? body.stellarTxHash
            : "",
      amountUsdc:
        typeof body.amountUsdc === "string"
          ? body.amountUsdc
          : typeof body.amount === "string"
            ? body.amount
            : "",
      recipientMainAddress:
        typeof body.recipientMainAddress === "string"
          ? body.recipientMainAddress
          : undefined,
      baseTxHash:
        typeof body.baseTxHash === "string" ? body.baseTxHash : undefined,
      claimed: typeof body.claimed === "boolean" ? body.claimed : false,
      claimTxHash:
        typeof body.claimTxHash === "string" ? body.claimTxHash : undefined,
      timestamp:
        typeof body.timestamp === "string" ? body.timestamp : undefined,
    });
    return {
      status: 200,
      body: { ok: true, announcement: created },
    };
  } catch (err) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Failed to persist stealth payment announcement.",
      },
    };
  }
}

export async function handleStealthAnnouncementsPatch(
  request: Pick<Request, "json">
): Promise<JsonResult> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      body: { ok: false, error: "Invalid JSON payload." },
    };
  }

  try {
    const updated = updateStealthAnnouncement(
      {
        id: typeof body.id === "string" ? body.id : undefined,
        burnTxHash:
          typeof body.burnTxHash === "string"
            ? body.burnTxHash
            : typeof body.stellarTxHash === "string"
              ? body.stellarTxHash
              : undefined,
        stealthAddress:
          typeof body.stealthAddress === "string"
            ? body.stealthAddress
            : undefined,
      },
      {
        baseTxHash:
          typeof body.baseTxHash === "string" ? body.baseTxHash : undefined,
        claimed: typeof body.claimed === "boolean" ? body.claimed : undefined,
        claimTxHash:
          typeof body.claimTxHash === "string" ? body.claimTxHash : undefined,
      }
    );
    if (!updated) {
      return {
        status: 404,
        body: { ok: false, error: "Stealth announcement not found." },
      };
    }
    return {
      status: 200,
      body: { ok: true, announcement: updated },
    };
  } catch (err) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Failed to update stealth payment announcement.",
      },
    };
  }
}

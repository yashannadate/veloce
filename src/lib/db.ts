import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export type SessionEventKind =
  | "wallet_created"
  | "wallet_reconnected"
  | "dual_rules_installed"
  | "deposit_executed"
  | "owner_withdraw"
  | "ttl_bumped"
  | "attack_blocked"
  | "rules_revoked"
  | "cctp_resumed"
  | "sep_previewed";

export interface PublicSessionEvent {
  id: string;
  kind: SessionEventKind;
  title: string;
  detail: string;
  txHash?: string;
  ledger?: number;
  status: "success" | "blocked" | "info";
  timestamp: string;
}

export interface PublicVeloceSessionRecord {
  sessionId: string;
  smartAccountId: string;
  credentialId?: string;
  sessionPublicKey?: string;
  usdcRuleId?: number;
  vaultRuleId?: number;
  maxCapStroops?: string;
  expiryLedger?: number;
  policyStatus: "active" | "partial" | "revoked" | "unconfigured";
  cctpBurnTxHash?: string;
  cctpSourceDomain?: number;
  sepAnchorDomain?: string;
  createdAt: string;
  updatedAt: string;
  events: PublicSessionEvent[];
}

const DB_FILE_PATH = path.join(os.tmpdir(), "veloce-public-sessions.json");
const MAX_STORED_SESSIONS = 100;
const MAX_EVENTS_PER_SESSION = 50;

const globalStore = globalThis as unknown as {
  __velocePublicSessions?: Map<string, PublicVeloceSessionRecord>;
  __veloceDbLoaded?: boolean;
};

function getSessionMap(): Map<string, PublicVeloceSessionRecord> {
  if (!globalStore.__velocePublicSessions) {
    globalStore.__velocePublicSessions = new Map();
  }
  if (!globalStore.__veloceDbLoaded) {
    globalStore.__veloceDbLoaded = true;
    try {
      if (fs.existsSync(DB_FILE_PATH)) {
        const raw = fs.readFileSync(DB_FILE_PATH, "utf8");
        const parsed = JSON.parse(raw) as PublicSessionEvent[] | PublicVeloceSessionRecord[];
        if (Array.isArray(parsed)) {
          for (const row of parsed) {
            if (
              row &&
              typeof row === "object" &&
              "smartAccountId" in row &&
              typeof row.smartAccountId === "string"
            ) {
              globalStore.__velocePublicSessions.set(
                row.smartAccountId,
                row as PublicVeloceSessionRecord
              );
            }
          }
        }
      }
    } catch {
      // Ignore corrupt or inaccessible temp cache and start clean in-memory.
    }
  }
  return globalStore.__velocePublicSessions;
}

function flushSessionMap(map: Map<string, PublicVeloceSessionRecord>): void {
  try {
    const entries = Array.from(map.values()).slice(-MAX_STORED_SESSIONS);
    fs.writeFileSync(DB_FILE_PATH, JSON.stringify(entries, null, 2), "utf8");
  } catch {
    // Non-fatal in read-only or serverless environments.
  }
}

export function sanitizePublicString(value: string): string {
  return value.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
}

export function assertNoSecretMaterial(payload: unknown): void {
  const serialized = JSON.stringify(payload ?? {});
  if (/\bS[A-Z2-7]{55}\b/.test(serialized)) {
    throw new Error(
      "Refusing to persist Stellar secret seeds (S...) to session API storage."
    );
  }
  if (/"(sessionSecret|privateKeyJwk|DEPLOYER_SECRET|OZ_RELAYER_API_KEY)"/.test(serialized)) {
    throw new Error("Refusing to accept private key material on session endpoint.");
  }
}

export function listPublicSessions(smartAccountId?: string): PublicVeloceSessionRecord[] {
  const map = getSessionMap();
  if (smartAccountId) {
    const match = map.get(smartAccountId);
    return match ? [match] : [];
  }
  return Array.from(map.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

export function upsertPublicSession(input: {
  smartAccountId: string;
  credentialId?: string;
  sessionPublicKey?: string;
  usdcRuleId?: number;
  vaultRuleId?: number;
  maxCapStroops?: string;
  expiryLedger?: number;
  policyStatus?: PublicVeloceSessionRecord["policyStatus"];
  cctpBurnTxHash?: string;
  cctpSourceDomain?: number;
  sepAnchorDomain?: string;
  event?: Omit<PublicSessionEvent, "id" | "timestamp">;
}): PublicVeloceSessionRecord {
  assertNoSecretMaterial(input);
  const map = getSessionMap();
  const now = new Date().toISOString();
  const existing = map.get(input.smartAccountId);

  const nextEvent: PublicSessionEvent | undefined = input.event
    ? {
        id: crypto.randomUUID(),
        kind: input.event.kind,
        title: sanitizePublicString(input.event.title),
        detail: sanitizePublicString(input.event.detail),
        txHash: input.event.txHash,
        ledger: input.event.ledger,
        status: input.event.status,
        timestamp: now,
      }
    : undefined;

  const events = [
    ...(nextEvent ? [nextEvent] : []),
    ...(existing?.events ?? []),
  ].slice(0, MAX_EVENTS_PER_SESSION);

  const updated: PublicVeloceSessionRecord = {
    sessionId: existing?.sessionId ?? crypto.randomUUID(),
    smartAccountId: input.smartAccountId,
    credentialId: input.credentialId ?? existing?.credentialId,
    sessionPublicKey: input.sessionPublicKey ?? existing?.sessionPublicKey,
    usdcRuleId: input.usdcRuleId ?? existing?.usdcRuleId,
    vaultRuleId: input.vaultRuleId ?? existing?.vaultRuleId,
    maxCapStroops: input.maxCapStroops ?? existing?.maxCapStroops,
    expiryLedger: input.expiryLedger ?? existing?.expiryLedger,
    policyStatus: input.policyStatus ?? existing?.policyStatus ?? "unconfigured",
    cctpBurnTxHash: input.cctpBurnTxHash ?? existing?.cctpBurnTxHash,
    cctpSourceDomain: input.cctpSourceDomain ?? existing?.cctpSourceDomain,
    sepAnchorDomain: input.sepAnchorDomain ?? existing?.sepAnchorDomain,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    events,
  };

  map.set(input.smartAccountId, updated);
  flushSessionMap(map);
  return updated;
}

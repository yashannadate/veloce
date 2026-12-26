import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import type { StealthAnnouncementRecord } from "./stealth";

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
  | "cctp_bridge_initiated"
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

export function hasDuplicatePublicSessionEvent(
  existing: Array<Pick<PublicSessionEvent, "kind" | "txHash">>,
  next: Pick<PublicSessionEvent, "kind" | "txHash">
): boolean {
  return Boolean(next.txHash && existing.some(
    (event) => event.kind === next.kind && event.txHash === next.txHash
  ));
}

const DB_FILE_PATH = path.join(os.tmpdir(), "veloce-public-sessions.json");
const DB_TEMP_PATH = `${DB_FILE_PATH}.${process.pid}.tmp`;
const MAX_STORED_SESSIONS = 100;
const MAX_EVENTS_PER_SESSION = 50;
const MAX_STEALTH_ANNOUNCEMENTS = 500;

const globalStore = globalThis as unknown as {
  __velocePublicSessions?: Map<string, PublicVeloceSessionRecord>;
  __veloceDbLoaded?: boolean;
  __veloceRelayIntents?: Map<string, RelayIntentRecord>;
  __veloceRelayIntentLoaded?: boolean;
  __veloceDailyRelaySpend?: Map<string, bigint>;
  __veloceStealthAnnouncements?: StealthAnnouncementRecord[];
  __veloceStealthLoaded?: boolean;
  __veloceClaimedXlmSwaps?: Set<string>;
  __veloceDbWriteQueue?: Promise<void>;
};

export interface RelayIntentRecord {
  intentId: string;
  smartAccountId: string;
  hostFuncHash: string;
  state: "pending" | "submitted" | "confirmed" | "failed";
  txHash?: string;
  ledger?: number;
  createdAt: string;
  updatedAt: string;
}

function persistDatabase(
  sessions: Map<string, PublicVeloceSessionRecord>,
  intents: Map<string, RelayIntentRecord>,
  announcements: StealthAnnouncementRecord[] = globalStore.__veloceStealthAnnouncements ?? [],
  claimedXlmSwaps: Set<string> = globalStore.__veloceClaimedXlmSwaps ?? new Set<string>()
): void {
  const spend = globalStore.__veloceDailyRelaySpend ?? new Map<string, bigint>();
  const payload = JSON.stringify({
    sessions: Array.from(sessions.values()).slice(-MAX_STORED_SESSIONS),
    relayIntents: Array.from(intents.values()).slice(-5_000),
    dailySponsorSpend: Object.fromEntries(spend.entries().map(([day, amount]) => [day, amount.toString()])),
    stealthAnnouncements: announcements.slice(0, MAX_STEALTH_ANNOUNCEMENTS),
    claimedXlmSwaps: Array.from(claimedXlmSwaps).slice(-2_000),
  }, null, 2);
  fs.writeFileSync(DB_TEMP_PATH, payload, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(DB_TEMP_PATH, DB_FILE_PATH);
}

function getClaimedXlmSwapsSet(): Set<string> {
  if (!globalStore.__veloceClaimedXlmSwaps) {
    globalStore.__veloceClaimedXlmSwaps = new Set<string>();
    try {
      if (fs.existsSync(DB_FILE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf8")) as {
          claimedXlmSwaps?: string[];
        };
        for (const txHash of parsed.claimedXlmSwaps ?? []) {
          if (typeof txHash === "string" && txHash) {
            globalStore.__veloceClaimedXlmSwaps.add(txHash.toLowerCase());
          }
        }
      }
    } catch {
      // Keep empty in-memory set if temp file cannot be parsed.
    }
  }
  return globalStore.__veloceClaimedXlmSwaps;
}

export async function claimXlmSwapTx(xlmDepositTxHash: string): Promise<boolean> {
  const normalized = xlmDepositTxHash.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    return false;
  }
  return withRelayIntentLock(() => {
    const swaps = getClaimedXlmSwapsSet();
    if (swaps.has(normalized)) {
      return false;
    }
    swaps.add(normalized);
    try {
      persistDatabase(
        getSessionMap(),
        getRelayIntentMap(),
        globalStore.__veloceStealthAnnouncements ?? [],
        swaps
      );
    } catch {
      swaps.delete(normalized);
      return false;
    }
    return true;
  });
}

export async function releaseXlmSwapTx(xlmDepositTxHash: string): Promise<void> {
  const normalized = xlmDepositTxHash.trim().toLowerCase();
  await withRelayIntentLock(() => {
    const swaps = getClaimedXlmSwapsSet();
    if (!swaps.delete(normalized)) return;
    try {
      persistDatabase(
        getSessionMap(),
        getRelayIntentMap(),
        globalStore.__veloceStealthAnnouncements ?? [],
        swaps
      );
    } catch {
      // Non-fatal persistence fallback.
    }
  });
}

function getRelayIntentMap(): Map<string, RelayIntentRecord> {
  if (!globalStore.__veloceRelayIntents) globalStore.__veloceRelayIntents = new Map();
  if (!globalStore.__veloceRelayIntentLoaded) {
    globalStore.__veloceRelayIntentLoaded = true;
    try {
      if (fs.existsSync(DB_FILE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf8")) as {
          relayIntents?: RelayIntentRecord[];
          dailySponsorSpend?: Record<string, string>;
        };
        for (const intent of parsed.relayIntents ?? []) {
          if (intent && typeof intent.intentId === "string") {
            globalStore.__veloceRelayIntents.set(intent.intentId, intent);
          }
        }
        if (!globalStore.__veloceDailyRelaySpend) {
          globalStore.__veloceDailyRelaySpend = new Map(Object.entries(parsed.dailySponsorSpend ?? {}).map(([day, amount]) => [day, BigInt(amount)]));
        }
      }
    } catch {
      // Keep the in-memory store available if a prior temp file is corrupt or unavailable.
    }
  }
  return globalStore.__veloceRelayIntents;
}

export async function reserveDailyRelaySpend(day: string, amount: bigint, cap: bigint): Promise<boolean> {
  return withRelayIntentLock(() => {
    const spend = globalStore.__veloceDailyRelaySpend ??= new Map<string, bigint>();
    const current = spend.get(day) ?? 0n;
    if (amount < 0n || current + amount > cap) return false;
    spend.set(day, current + amount);
    try { persistCurrentDatabase(); }
    catch { spend.set(day, current); return false; }
    return true;
  });
}

export async function releaseDailyRelaySpend(day: string, amount: bigint): Promise<void> {
  await withRelayIntentLock(() => {
    const spend = globalStore.__veloceDailyRelaySpend ??= new Map<string, bigint>();
    spend.set(day, (spend.get(day) ?? 0n) > amount ? (spend.get(day) ?? 0n) - amount : 0n);
    persistCurrentDatabase();
  });
}

async function withRelayIntentLock<T>(work: () => T | Promise<T>): Promise<T> {
  const previous = globalStore.__veloceDbWriteQueue ?? Promise.resolve();
  let release!: () => void;
  globalStore.__veloceDbWriteQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous.catch(() => undefined);
  try {
    return await work();
  } finally {
    release();
  }
}

function getStealthAnnouncementList(): StealthAnnouncementRecord[] {
  if (!globalStore.__veloceStealthAnnouncements) {
    globalStore.__veloceStealthAnnouncements = [];
  }
  if (!globalStore.__veloceStealthLoaded) {
    globalStore.__veloceStealthLoaded = true;
    try {
      if (fs.existsSync(DB_FILE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE_PATH, "utf8")) as {
          stealthAnnouncements?: StealthAnnouncementRecord[];
        };
        if (Array.isArray(parsed.stealthAnnouncements)) {
          globalStore.__veloceStealthAnnouncements = parsed.stealthAnnouncements.filter(
            (row): row is StealthAnnouncementRecord =>
              Boolean(
                row &&
                  typeof row === "object" &&
                  typeof row.ephemeralPubKey === "string" &&
                  typeof row.viewTag === "string" &&
                  typeof row.stealthAddress === "string" &&
                  typeof row.burnTxHash === "string"
              )
          );
        }
      }
    } catch {
      // Ignore corrupt temp cache cleanly.
    }
  }
  return globalStore.__veloceStealthAnnouncements;
}

function persistCurrentDatabase(): void {
  const sessions = globalStore.__velocePublicSessions ?? new Map<string, PublicVeloceSessionRecord>();
  persistDatabase(
    sessions,
    getRelayIntentMap(),
    getStealthAnnouncementList(),
    getClaimedXlmSwapsSet()
  );
}

export async function claimRelayIntent(input: Omit<RelayIntentRecord, "state" | "createdAt" | "updatedAt">): Promise<
  | { kind: "claimed"; record: RelayIntentRecord }
  | { kind: "existing"; record: RelayIntentRecord }
> {
  return withRelayIntentLock(() => {
    const intents = getRelayIntentMap();
    const existing = intents.get(input.intentId);
    if (existing) {
      if (existing.smartAccountId !== input.smartAccountId || existing.hostFuncHash !== input.hostFuncHash) {
        throw new Error("Intent identity does not match its original bridge request.");
      }
      return { kind: "existing", record: existing };
    }
    const now = new Date().toISOString();
    const record: RelayIntentRecord = { ...input, state: "pending", createdAt: now, updatedAt: now };
    intents.set(record.intentId, record);
    try {
      persistCurrentDatabase();
    } catch {
      intents.delete(record.intentId);
      throw new Error("Could not durably claim relay intent.");
    }
    return { kind: "claimed", record };
  });
}

export async function updateRelayIntent(
  intentId: string,
  update: Partial<Pick<RelayIntentRecord, "state" | "txHash" | "ledger">>
): Promise<RelayIntentRecord | undefined> {
  return withRelayIntentLock(() => {
    const intents = getRelayIntentMap();
    const existing = intents.get(intentId);
    if (!existing) return undefined;
    const updated = { ...existing, ...update, updatedAt: new Date().toISOString() };
    intents.set(intentId, updated);
    persistCurrentDatabase();
    return updated;
  });
}

export async function getRelayIntent(intentId: string): Promise<RelayIntentRecord | undefined> {
  return withRelayIntentLock(() => getRelayIntentMap().get(intentId));
}

export async function resetRelayIntentStoreForTests(): Promise<void> {
  await withRelayIntentLock(() => {
    globalStore.__veloceRelayIntents = new Map();
    globalStore.__veloceRelayIntentLoaded = true;
    persistCurrentDatabase();
  });
}

export function reloadRelayIntentStoreForTests(): void {
  delete globalStore.__veloceRelayIntents;
  delete globalStore.__veloceRelayIntentLoaded;
  delete globalStore.__veloceDailyRelaySpend;
  getRelayIntentMap();
}

function getSessionMap(): Map<string, PublicVeloceSessionRecord> {
  if (!globalStore.__velocePublicSessions) {
    globalStore.__velocePublicSessions = new Map();
  }
  if (!globalStore.__veloceDbLoaded) {
    globalStore.__veloceDbLoaded = true;
    try {
      if (fs.existsSync(DB_FILE_PATH)) {
        const raw = fs.readFileSync(DB_FILE_PATH, "utf8");
        const parsed = JSON.parse(raw) as PublicSessionEvent[] | PublicVeloceSessionRecord[] | { sessions?: PublicVeloceSessionRecord[] };
        const rows = Array.isArray(parsed) ? parsed : parsed.sessions ?? [];
        if (Array.isArray(rows)) {
          for (const row of rows) {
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
    persistDatabase(map, getRelayIntentMap(), getStealthAnnouncementList());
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
  if (
    /"(sessionSecret|privateKeyJwk|DEPLOYER_SECRET|OZ_RELAYER_API_KEY|spendPrivKey|viewPrivKey|stealthPrivateKey|ephemeralSecret|privateKey|secret)"/.test(
      serialized
    )
  ) {
    throw new Error("Refusing to accept private key material on session endpoint.");
  }
}

export function listStealthAnnouncements(
  recipientMainAddress?: string
): StealthAnnouncementRecord[] {
  const all = [...getStealthAnnouncementList()];
  const filterAddr = recipientMainAddress?.trim().toLowerCase();
  if (!filterAddr) {
    return all;
  }
  return all.filter(
    (row) => row.recipientMainAddress?.trim().toLowerCase() === filterAddr
  );
}

export function publishStealthAnnouncement(input: {
  ephemeralPubKey: string;
  viewTag: string;
  stealthAddress: string;
  burnTxHash: string;
  amountUsdc: string;
  timestamp?: string;
  recipientMainAddress?: string;
  baseTxHash?: string;
  claimed?: boolean;
  claimTxHash?: string;
}): StealthAnnouncementRecord {
  assertNoSecretMaterial(input);

  const ephemeralPubKey = input.ephemeralPubKey.trim();
  const viewTag = input.viewTag.trim().toLowerCase();
  const stealthAddress = input.stealthAddress.trim();
  const burnTxHash = input.burnTxHash.trim();
  const amountUsdc = input.amountUsdc.trim();
  const recipientMainAddress = input.recipientMainAddress?.trim().toLowerCase();
  const baseTxHash = input.baseTxHash?.trim();
  const claimTxHash = input.claimTxHash?.trim();

  if (!/^0x(02|03)[0-9a-fA-F]{64}$/.test(ephemeralPubKey)) {
    throw new Error("Invalid compressed secp256k1 ephemeralPubKey (expected 0x02/03...).");
  }
  if (!/^0x[0-9a-fA-F]{2}$/.test(viewTag)) {
    throw new Error("Invalid 1-byte stealth viewTag (expected 0xHH).");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(stealthAddress)) {
    throw new Error("Invalid Base Sepolia stealthAddress (expected 0x...).");
  }
  if (recipientMainAddress && !/^0x[0-9a-fA-F]{40}$/.test(recipientMainAddress)) {
    throw new Error("Invalid recipientMainAddress (expected 0x...).");
  }
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(burnTxHash)) {
    throw new Error("Invalid burnTxHash (expected 64-hex hash).");
  }
  if (baseTxHash && !/^0x[0-9a-fA-F]{64}$/.test(baseTxHash)) {
    throw new Error("Invalid baseTxHash (expected 0x-prefixed 64-hex hash).");
  }
  if (claimTxHash && !/^0x[0-9a-fA-F]{64}$/.test(claimTxHash)) {
    throw new Error("Invalid claimTxHash (expected 0x-prefixed 64-hex hash).");
  }
  if (!/^\d+(?:\.\d{1,7})?$/.test(amountUsdc)) {
    throw new Error("Invalid amountUsdc for stealth announcement.");
  }

  const list = getStealthAnnouncementList();
  const existing = list.find(
    (row) =>
      row.burnTxHash.toLowerCase() === burnTxHash.toLowerCase() &&
      row.stealthAddress.toLowerCase() === stealthAddress.toLowerCase()
  );
  if (existing) {
    return existing;
  }

  const record: StealthAnnouncementRecord = {
    id: crypto.randomUUID(),
    ephemeralPubKey: `0x${ephemeralPubKey.slice(2).toLowerCase()}`,
    viewTag,
    stealthAddress,
    burnTxHash,
    amountUsdc,
    timestamp: input.timestamp ?? new Date().toISOString(),
    ...(recipientMainAddress ? { recipientMainAddress } : {}),
    ...(baseTxHash ? { baseTxHash } : {}),
    claimed: Boolean(input.claimed),
    ...(claimTxHash ? { claimTxHash } : {}),
  };

  const next = [record, ...list].slice(0, MAX_STEALTH_ANNOUNCEMENTS);
  globalStore.__veloceStealthAnnouncements = next;
  persistCurrentDatabase();
  return record;
}

export function updateStealthAnnouncement(
  filter: {
    id?: string;
    burnTxHash?: string;
    stealthAddress?: string;
  },
  patch: {
    baseTxHash?: string;
    claimed?: boolean;
    claimTxHash?: string;
  }
): StealthAnnouncementRecord | null {
  assertNoSecretMaterial({ filter, patch });
  const list = getStealthAnnouncementList();
  const idx = list.findIndex((row) => {
    if (filter.id && row.id === filter.id) return true;
    if (filter.burnTxHash && filter.stealthAddress) {
      return (
        row.burnTxHash.toLowerCase() === filter.burnTxHash.trim().toLowerCase() &&
        row.stealthAddress.toLowerCase() ===
          filter.stealthAddress.trim().toLowerCase()
      );
    }
    return false;
  });
  if (idx === -1) return null;

  const current = list[idx];
  const nextRecord: StealthAnnouncementRecord = {
    ...current,
    ...(typeof patch.baseTxHash === "string" &&
    /^0x[0-9a-fA-F]{64}$/.test(patch.baseTxHash.trim())
      ? { baseTxHash: patch.baseTxHash.trim() }
      : {}),
    ...(typeof patch.claimed === "boolean" ? { claimed: patch.claimed } : {}),
    ...(typeof patch.claimTxHash === "string" &&
    /^0x[0-9a-fA-F]{64}$/.test(patch.claimTxHash.trim())
      ? { claimTxHash: patch.claimTxHash.trim(), claimed: true }
      : {}),
  };

  const nextList = [...list];
  nextList[idx] = nextRecord;
  globalStore.__veloceStealthAnnouncements = nextList;
  persistCurrentDatabase();
  return nextRecord;
}

export async function resetStealthAnnouncementsForTests(): Promise<void> {
  await withRelayIntentLock(() => {
    globalStore.__veloceStealthAnnouncements = [];
    globalStore.__veloceStealthLoaded = true;
    persistCurrentDatabase();
  });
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

  const existingEvents = existing?.events ?? [];
  const duplicateEvent = Boolean(nextEvent && hasDuplicatePublicSessionEvent(existingEvents, nextEvent));
  const events = [
    ...(nextEvent && !duplicateEvent ? [nextEvent] : []),
    ...existingEvents,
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

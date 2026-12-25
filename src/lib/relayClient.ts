import type { xdr } from "@stellar/stellar-sdk";
import { Api as RpcApi, type Server as RpcServer } from "@stellar/stellar-sdk/rpc";

export type RelaySubmissionOutcome =
  | { status: "confirmed"; txHash: string; ledger?: number }
  | { status: "failed"; txHash?: string; message: string }
  | { status: "pending"; txHash: string; message: string }
  | { status: "unknown"; txHash?: string; message: string };

type RelayResponse = {
  success?: boolean;
  error?: string;
  errorCode?: string;
  data?: { hash?: string; status?: string };
  details?: unknown;
};

type IntentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface BrowserBridgeIntent {
  intentId: string;
  smartAccountId: string;
  hostFuncHash: string;
  state: "created" | "submitted" | "confirmed" | "failed" | "unknown";
  txHash?: string;
  ledger?: number;
  updatedAt: string;
}

function getBrowserStorage(): IntentStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

async function routerIntentStorageKey(hostFunc: xdr.HostFunction): Promise<string> {
  const bytes = new TextEncoder().encode(hostFunc.toXdr("base64"));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return `veloce:router-bridge:${hex}`;
}

async function hostFunctionHash(hostFunc: xdr.HostFunction): Promise<string> {
  const raw = hostFunc.toXDR();
  const bytes = new Uint8Array(raw).buffer as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function intentKey(smartAccountId: string, intentId: string): string {
  return `veloce:bridge-intent:${smartAccountId}:${intentId}`;
}

function activeIntentKey(smartAccountId: string): string {
  return `veloce:bridge-active-intent:${smartAccountId}`;
}

function sanitizeOutcomeMessage(message: string): string {
  return message
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED]")
    .replace(/[A-Za-z0-9+/]{80,}={0,2}/g, "[REDACTED_XDR]");
}

function announceIntent(intent: BrowserBridgeIntent): void {
  try {
    const channel = new BroadcastChannel(`veloce:bridge:${intent.smartAccountId}`);
    channel.postMessage(intent);
    channel.close();
  } catch {
    // Storage events remain the cross-tab fallback.
  }
}

export async function startNewBridgeIntent(
  smartAccountId: string,
  hostFunc: xdr.HostFunction,
  storage: IntentStorage | undefined = getBrowserStorage()
): Promise<BrowserBridgeIntent> {
  if (!storage) throw new Error("Bridge intent storage is unavailable; refusing to submit.");
  const createOrReuse = async (): Promise<BrowserBridgeIntent> => {
  const activeKey = activeIntentKey(smartAccountId);
  const hash = await hostFunctionHash(hostFunc);
  const activeId = storage.getItem(activeKey);
  if (activeId) {
    const key = intentKey(smartAccountId, activeId);
    let current: BrowserBridgeIntent | undefined;
    try { current = JSON.parse(storage.getItem(key) ?? "null") as BrowserBridgeIntent | undefined; } catch { current = undefined; }
    const hasValidHash = typeof current?.txHash === "string" && /^[0-9a-f]{64}$/i.test(current.txHash);
    if (current && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(current.intentId) && (current.state === "created" || hasValidHash)) {
      if (current.state === "confirmed") {
        storage.removeItem(activeKey);
      } else {
        if (current.hostFuncHash !== hash) {
          throw new Error("An earlier bridge intent is unresolved. Reconcile or explicitly clear that intent before starting another.");
        }
        return current;
      }
    } else {
      // A corrupt lock without a valid transaction hash is safe to clear locally; server intent remains authoritative.
      storage.removeItem(key);
      storage.removeItem(activeKey);
    }
  }
  const intent: BrowserBridgeIntent = {
    intentId: crypto.randomUUID(), smartAccountId, hostFuncHash: hash, state: "created", updatedAt: new Date().toISOString(),
  };
  storage.setItem(intentKey(smartAccountId, intent.intentId), JSON.stringify(intent));
  storage.setItem(activeKey, intent.intentId);
  announceIntent(intent);
  return intent;
  };
  try {
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    if (locks) return await locks.request(`veloce:bridge-intent:${smartAccountId}`, createOrReuse);
  } catch {
    // The server-side intent claim remains the final cross-tab submission guard.
  }
  return createOrReuse();
}

export function clearFailedBridgeIntent(
  smartAccountId: string,
  intentId: string,
  storage: IntentStorage | undefined = getBrowserStorage()
): boolean {
  if (!storage) return false;
  try {
    const key = intentKey(smartAccountId, intentId);
    const record = JSON.parse(storage.getItem(key) ?? "null") as BrowserBridgeIntent | null;
    if (!record || record.state !== "failed") return false;
    storage.removeItem(key);
    if (storage.getItem(activeIntentKey(smartAccountId)) === intentId) storage.removeItem(activeIntentKey(smartAccountId));
    return true;
  } catch {
    return false;
  }
}

export function clearActiveFailedBridgeIntent(
  smartAccountId: string,
  storage: IntentStorage | undefined = getBrowserStorage()
): boolean {
  if (!storage) return false;
  try {
    const intentId = storage.getItem(activeIntentKey(smartAccountId));
    return intentId ? clearFailedBridgeIntent(smartAccountId, intentId, storage) : false;
  } catch {
    return false;
  }
}

/**
 * Clears any locally recorded failed, unbroadcast (`created` without `txHash`),
 * hashless `unknown`, or corrupt bridge intent lock for `smartAccountId` while
 * preserving active `submitted` or `unknown` intents that already hold a 64-hex `txHash`.
 */
export function clearStaleOrFailedBridgeIntent(
  smartAccountId: string,
  storage: IntentStorage | undefined = getBrowserStorage()
): boolean {
  if (!storage || !smartAccountId) return false;
  try {
    const activeKey = activeIntentKey(smartAccountId);
    const intentId = storage.getItem(activeKey);
    if (!intentId) return false;
    const key = intentKey(smartAccountId, intentId);
    const raw = storage.getItem(key);
    if (!raw) {
      storage.removeItem(activeKey);
      return true;
    }
    let record: BrowserBridgeIntent | null = null;
    try {
      record = JSON.parse(raw) as BrowserBridgeIntent | null;
    } catch {
      record = null;
    }
    if (!record) {
      storage.removeItem(key);
      storage.removeItem(activeKey);
      return true;
    }
    const hasValidHash =
      typeof record.txHash === "string" && /^[0-9a-f]{64}$/i.test(record.txHash);
    if (
      record.state === "failed" ||
      record.state === "confirmed" ||
      (!hasValidHash && record.state !== "submitted")
    ) {
      storage.removeItem(key);
      storage.removeItem(activeKey);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function subscribeToBridgeIntents(
  smartAccountId: string,
  listener: (intent: BrowserBridgeIntent) => void
): () => void {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(`veloce:bridge:${smartAccountId}`);
    channel.onmessage = (event: MessageEvent<BrowserBridgeIntent>) => {
      if (event.data?.smartAccountId === smartAccountId) listener(event.data);
    };
  } catch { /* BroadcastChannel is optional. */ }
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(`veloce:bridge-intent:${smartAccountId}:`) && event.newValue) {
      try { listener(JSON.parse(event.newValue) as BrowserBridgeIntent); } catch { /* Ignore malformed cross-tab updates. */ }
    }
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    channel?.close();
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

const DEFINITIVE_PRE_SUBMISSION_REJECTIONS = new Set([
  "INVALID_PARAMS",
  "INVALID_XDR",
  "FORBIDDEN_AUTH",
  "FORBIDDEN_CONTRACT",
  "FORBIDDEN_OPERATION",
  "FEE_LIMIT_EXCEEDED",
  "SIMULATION_FAILED",
  "INVALID_CONFIG",
  "UNAUTHORIZED",
  "INVALID_QUOTE",
  "QUOTE_EXPIRED",
]);

/** Runs secondary work after an authoritative confirmation without changing that outcome. */
export async function runPostConfirmationTasks<T>(
  outcome: T,
  tasks: Array<() => unknown | Promise<unknown>>
): Promise<T> {
  await Promise.all(tasks.map(async (task, taskIndex) => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(task),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("secondary-task-timeout")), 5_000);
        }),
      ]);
    } catch {
      // Keep diagnostics generic: don't log transaction payloads, addresses, or error internals.
      try {
        console.warn("Veloce post-confirmation task failed", { taskIndex });
      } catch {
        // Diagnostics must not alter the confirmed transaction outcome.
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }));
  return outcome;
}

export function hasMatchingPublicEvent(
  existing: Array<{ kind: string; txHash?: string }>,
  next: { kind: string; txHash?: string }
): boolean {
  return Boolean(next.txHash && existing.some(
    (event) => event.kind === next.kind && event.txHash === next.txHash
  ));
}

function safeStore(
  storage: IntentStorage | undefined,
  key: string | undefined,
  value: unknown
): void {
  if (!storage || !key) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Never let browser storage change the transaction result.
  }
}

function safeRemove(storage: IntentStorage | undefined, key: string | undefined): boolean {
  if (!storage || !key) return true;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export async function reconcileRelayTransaction(
  rpc: RpcServer,
  txHash: string,
  attempts = 8,
  timeoutMs = 10_000,
  outerSignal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<RelaySubmissionOutcome> {
  const controller = new AbortController();
  const abortFromOuter = () => controller.abort();
  if (outerSignal?.aborted) controller.abort();
  else outerSignal?.addEventListener("abort", abortFromOuter, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const serverUrl = (rpc as unknown as { serverURL?: URL }).serverURL;
    if (!serverUrl) return { status: "unknown", txHash, message: "RPC endpoint is unavailable for safe reconciliation." };
    const rpcFetch = (rpc as unknown as { reconciliationFetch?: typeof fetch }).reconciliationFetch ?? fetchImpl;
    let lastStatus = "NOT_FOUND";
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (controller.signal.aborted) return { status: "pending", txHash, message: "Transaction reconciliation was cancelled; outcome remains unresolved." };
      const response = await rpcFetch(serverUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ jsonrpc: "2.0", id: attempt + 1, method: "getTransaction", params: { hash: txHash } }),
      });
      if (controller.signal.aborted) return { status: "pending", txHash, message: "Transaction reconciliation was cancelled; outcome remains unresolved." };
      if (!response.ok) throw new Error("RPC status lookup failed.");
      const payload = await response.json() as { result?: { status?: string; ledger?: number }; error?: unknown };
      const result = payload.result;
      lastStatus = result?.status ?? (payload.error ? "UNKNOWN" : "NOT_FOUND");
      if (lastStatus === RpcApi.GetTransactionStatus.SUCCESS) return { status: "confirmed", txHash, ledger: result?.ledger };
      if (lastStatus === RpcApi.GetTransactionStatus.FAILED) return { status: "failed", txHash, message: "Transaction failed on-chain." };
      if (attempt + 1 < attempts) {
        await new Promise<void>((resolve) => {
          const delay = Math.min(50 * (2 ** attempt), 250);
          const timer = setTimeout(resolve, delay);
          controller.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    }
    return lastStatus === "NOT_FOUND"
      ? { status: "pending", txHash, message: "Transaction is not indexed yet; its outcome remains unresolved." }
      : { status: "unknown", txHash, message: "RPC returned an unrecognized transaction status." };
  } catch {
    return {
      status: controller.signal.aborted ? "pending" : "unknown",
      txHash,
      message: controller.signal.aborted ? "Transaction reconciliation timed out or was cancelled; outcome remains unresolved." : "Transaction status could not be determined.",
    };
  } finally {
    clearTimeout(timeoutId);
    outerSignal?.removeEventListener("abort", abortFromOuter);
  }
}

/** Reconciles an existing browser intent without contacting the relay. */
export async function reconcileRouterBridgeIntent(
  rpc: RpcServer,
  hostFunc: xdr.HostFunction,
  options: { storage?: IntentStorage } = {}
): Promise<RelaySubmissionOutcome | undefined> {
  const storage = options.storage ?? getBrowserStorage();
  if (!storage) {
    return { status: "unknown", message: "Bridge intent storage is unavailable; refusing to submit." };
  }
  let storageKey: string;
  let previous: string | null;
  try {
    storageKey = await routerIntentStorageKey(hostFunc);
    previous = storage.getItem(storageKey);
  } catch {
    return { status: "unknown", message: "Could not read the bridge retry lock; refusing to submit." };
  }
  if (!previous) return undefined;

  let txHash: string | undefined;
  try {
    const parsed = JSON.parse(previous) as { txHash?: unknown };
    if (typeof parsed.txHash === "string" && /^[0-9a-fA-F]{64}$/.test(parsed.txHash)) {
      txHash = parsed.txHash.toLowerCase();
    }
  } catch {
    // A corrupt unresolved lock remains blocked until it can be manually reconciled.
  }
  if (!txHash) {
    return {
      status: "unknown",
      message: "This bridge intent has no usable transaction hash. Check relay/RPC records before clearing its local lock.",
    };
  }

  const reconciled = await reconcileRelayTransaction(rpc, txHash);
  if (reconciled.status === "confirmed") {
    safeStore(storage, storageKey, { state: "confirmed", txHash, ledger: reconciled.ledger });
  } else if (reconciled.status === "failed") {
    if (!safeRemove(storage, storageKey)) safeStore(storage, storageKey, { state: "failed", txHash });
  } else {
    safeStore(storage, storageKey, { state: reconciled.status, txHash });
  }
  return reconciled;
}

function getRelayTransactionHash(json: RelayResponse): string | undefined {
  const dataHash = json.data?.hash;
  const details = json.details;
  const detailsHash =
    details && typeof details === "object" && "hash" in details
      ? (details as { hash?: unknown }).hash
      : undefined;
  const candidate = typeof dataHash === "string" ? dataHash : detailsHash;
  return typeof candidate === "string" && /^[0-9a-fA-F]{64}$/.test(candidate)
    ? candidate.toLowerCase()
    : undefined;
}

export async function submitFuncAuthViaRelayWithOutcome(
  rpc: RpcServer,
  hostFunc: xdr.HostFunction,
  authEntries: xdr.SorobanAuthorizationEntry[],
  fetchImpl: typeof fetch = fetch,
  options: {
    routerBridgeIntent?: boolean;
    storage?: IntentStorage;
    intentId?: string;
    smartAccountId?: string;
    endpoint?: string;
    extraBody?: Record<string, unknown>;
  } = {}
): Promise<RelaySubmissionOutcome> {
  const storage = options.storage ?? getBrowserStorage();
  let storageKey: string | undefined;
  let activeIntent: BrowserBridgeIntent | undefined;
  if (options.intentId && options.smartAccountId) {
    if (!storage) return { status: "unknown", message: "Bridge intent storage is unavailable; refusing to submit." };
    try {
      const raw = storage.getItem(intentKey(options.smartAccountId, options.intentId));
      activeIntent = raw ? JSON.parse(raw) as BrowserBridgeIntent : undefined;
    } catch {
      return { status: "unknown", message: "Could not read the bridge intent; refusing to submit." };
    }
    if (!activeIntent || activeIntent.smartAccountId !== options.smartAccountId || activeIntent.intentId !== options.intentId) {
      return { status: "unknown", message: "Bridge intent is missing or invalid; refusing to submit." };
    }
    storageKey = intentKey(options.smartAccountId, options.intentId);
    if (activeIntent.state === "confirmed") return activeIntent.txHash
      ? { status: "confirmed", txHash: activeIntent.txHash, ledger: activeIntent.ledger }
      : { status: "unknown", message: "Confirmed bridge intent has no transaction hash." };
    if (activeIntent.state === "failed") return { status: "failed", txHash: activeIntent.txHash, message: "This bridge intent already failed. Explicitly clear it before starting another payment." };
    if (activeIntent.state === "unknown" && !activeIntent.txHash) return { status: "unknown", message: "This bridge intent has no transaction hash. Check relay records or explicitly clear it before retrying." };
    if (activeIntent.txHash) {
      const existing = await reconcileRelayTransaction(rpc, activeIntent.txHash);
      if (existing.status !== "failed" && existing.status !== "confirmed") return existing;
      if (existing.status === "confirmed") {
        const done: BrowserBridgeIntent = { ...activeIntent, state: "confirmed", txHash: existing.txHash, ledger: existing.ledger, updatedAt: new Date().toISOString() };
        safeStore(storage, storageKey, done);
        if (storage.getItem(activeIntentKey(options.smartAccountId)) === options.intentId) safeRemove(storage, activeIntentKey(options.smartAccountId));
        announceIntent(done);
        return existing;
      }
      const failed: BrowserBridgeIntent = { ...activeIntent, state: "failed", txHash: existing.txHash, updatedAt: new Date().toISOString() };
      safeStore(storage, storageKey, failed);
      announceIntent(failed);
      return existing;
    }
  }
  if (options.routerBridgeIntent && !storage) {
    return {
      status: "unknown",
      message: "Could not persist a bridge retry lock in this browser; refusing to submit.",
    };
  }
  if (options.routerBridgeIntent && storage) {
    try {
      storageKey = await routerIntentStorageKey(hostFunc);
    } catch {
      return { status: "unknown", message: "Could not create the bridge retry lock; refusing to submit." };
    }
    const reconciled = await reconcileRouterBridgeIntent(rpc, hostFunc, { storage });
    if (reconciled) return reconciled;
    try {
      storage.setItem(storageKey, JSON.stringify({ state: "unresolved" }));
    } catch {
      return { status: "unknown", message: "Could not persist the bridge retry lock; refusing to submit." };
    }
  }

  const finish = (outcome: RelaySubmissionOutcome): RelaySubmissionOutcome => {
    if (activeIntent && storageKey && storage) {
      const nextState: BrowserBridgeIntent["state"] = outcome.status === "confirmed" ? "confirmed" : outcome.status === "failed" ? "failed" : outcome.status === "pending" ? "submitted" : outcome.status;
      const next: BrowserBridgeIntent = { ...activeIntent, state: nextState, txHash: outcome.txHash ?? activeIntent.txHash, ledger: outcome.status === "confirmed" ? outcome.ledger : activeIntent.ledger, updatedAt: new Date().toISOString() };
      safeStore(storage, storageKey, next);
      if (next.state === "confirmed" && storage.getItem(activeIntentKey(next.smartAccountId)) === next.intentId) safeRemove(storage, activeIntentKey(next.smartAccountId));
      announceIntent(next);
    }
    if (!activeIntent && storageKey && storage) {
      if (outcome.status === "confirmed") {
        // Keep a terminal idempotency record so an identical intent cannot be submitted twice.
        safeStore(storage, storageKey, {
          state: "confirmed",
          txHash: outcome.txHash,
          ledger: outcome.ledger,
        });
      } else if (outcome.status === "failed") {
        if (!safeRemove(storage, storageKey)) {
          safeStore(storage, storageKey, {
            state: "failed",
            txHash: outcome.txHash,
          });
        }
      } else {
        safeStore(storage, storageKey, { state: outcome.status, txHash: outcome.txHash });
      }
    }
    return outcome;
  };

  let res: Response;
  let json: RelayResponse;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90_000);
  try {
    res = await fetchImpl(options.endpoint ?? "/api/veloce/relay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        ...(options.extraBody ?? {}),
        func: hostFunc.toXdr("base64"),
        auth: authEntries.map((entry) => entry.toXdr("base64")),
        intentId: options.intentId,
      }),
    });
    json = (await res.json()) as RelayResponse;
  } catch (error) {
    return finish({
      status: "unknown",
      message: error instanceof Error ? error.message : "Relay response was lost.",
    });
  } finally {
    clearTimeout(timeoutId);
  }

  const txHash = getRelayTransactionHash(json);
  if (txHash) {
    // Preserve a reconciliation handle before any status lookup or terminal write can fail.
    safeStore(storage, storageKey, { state: "submitted", txHash });
  }
  if (!res.ok || !json.success || !txHash) {
    const message = json.error || `Relayer submission failed (HTTP ${res.status})`;
    if (txHash) {
      const reconciled = await reconcileRelayTransaction(rpc, txHash);
      if (reconciled.status === "pending" && json.errorCode === "ONCHAIN_FAILED") {
        return finish({ status: "unknown", txHash, message: "Relay reported an on-chain failure but RPC has not verified it." });
      }
      return finish(reconciled);
    }
    if (DEFINITIVE_PRE_SUBMISSION_REJECTIONS.has(json.errorCode ?? "")) {
      return finish({ status: "failed", message: sanitizeOutcomeMessage(message) });
    }
    return finish({ status: "unknown", txHash, message: sanitizeOutcomeMessage(message) });
  }

  if (json.data?.status === "confirmed") {
    const reconciled = await reconcileRelayTransaction(rpc, txHash, 15, 17_000);
    if (reconciled.status === "pending") {
      return finish({ ...reconciled, message: "Relay reported confirmation; waiting for Testnet RPC indexing. Do not retry." });
    }
    return finish(reconciled);
  }
  if (json.data?.status === "failed") {
    const reconciled = await reconcileRelayTransaction(rpc, txHash);
    return finish(reconciled.status === "pending"
      ? { status: "unknown", txHash, message: "Relay reported failure but RPC has not verified an on-chain failure." }
      : reconciled);
  }
  const reconciled = await reconcileRelayTransaction(rpc, txHash);
  if (reconciled.status === "pending" && (json.data?.status === "pending" || json.data?.status === "submitted")) {
    return finish(reconciled);
  }
  return finish(reconciled.status === "pending"
    ? { status: "unknown", txHash, message: "Relay outcome was unrecognized and RPC has not confirmed the transaction." }
    : reconciled);
}

export async function submitFuncAuthViaRelay(
  rpc: RpcServer,
  hostFunc: xdr.HostFunction,
  authEntries: xdr.SorobanAuthorizationEntry[],
  fetchImpl: typeof fetch = fetch
): Promise<{ txHash: string; ledger?: number }> {
  const outcome = await submitFuncAuthViaRelayWithOutcome(
    rpc,
    hostFunc,
    authEntries,
    fetchImpl
  );
  if (outcome.status !== "confirmed") {
    throw new Error(
      outcome.status === "failed"
        ? outcome.message
        : `Relay transaction outcome ${outcome.status};${outcome.txHash ? ` transaction ${outcome.txHash}` : ""} ${outcome.message}`
    );
  }
  return { txHash: outcome.txHash, ledger: outcome.ledger };
}

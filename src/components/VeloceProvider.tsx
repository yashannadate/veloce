"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { SmartAccountKit } from "smart-account-kit";
import { StrKey } from "@stellar/stellar-sdk";
import { PartialDualRuleSetupError } from "@/sdk/smartAccount";
import {
  DEFAULT_RULE_TTL_LEDGERS,
  createBrowserPasskeyWallet,
  disconnectBrowserPasskeyWallet,
  executeNegativeAttackProof,
  executeOwnerBumpInstanceTtl,
  executeOwnerDeposit,
  executeOwnerFeeForwarderBridge,
  executeOwnerRouterBridge,
  executeOwnerSacTransfer,
  executeOwnerWithdraw,
  executeSessionAtomicDeposit,
  executeSessionSwapAsset,
  extractAuthErrorSummary,
  fetchRelayerHealth,
  fetchSmartAccountSnapshot,
  formatStroopsToUsdc,
  getOrCreateBrowserSessionSigner,
  installInstantSwapRule,
  installSingleSpendingLimitRule,
  readLastConnectedWalletMeta,
  reconnectBrowserPasskeyWallet,
  recordPublicSessionEvent,
  restoreBrowserPasskeyWallet,
  revokeSessionDualRules,
  rotateBrowserSessionSigner,
  ruleMatchesSessionPublicKey,
  shortAddress,
  usdcAmountToStroops,
  type BrowserSessionSignerState,
  type RelayerHealthStatus,
  type SmartAccountSnapshot,
} from "@/lib/orchestrator";
import type { PublicSessionEvent } from "@/lib/db";
import type { SignedFeeQuote } from "@/lib/feeForwarder";
import { clearStaleOrFailedBridgeIntent, hasMatchingPublicEvent, runPostConfirmationTasks, subscribeToBridgeIntents } from "@/lib/relayClient";
import type { VeloceTabKey } from "@/sdk/VeloceModal";

type ErrorActionContext =
  | "deposit"
  | "ownerDeposit"
  | "transfer"
  | "swap"
  | "bridge"
  | "policy"
  | "withdraw"
  | "wallet"
  | "security"
  | "ttl";

const ACTIVITY_LOG_STORAGE_PREFIX = "veloce:activity-log:v1:";

function parseStrictPositiveStroops(raw: string): bigint | null {
  const cleaned = raw.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    return null;
  }
  const [whole, frac = ""] = cleaned.split(".");
  const stroops = BigInt(`${whole}${frac.padEnd(7, "0")}`);
  return stroops > 0n ? stroops : null;
}

function isValidStellarRecipient(address: string): boolean {
  const trimmed = address.trim();
  return (
    StrKey.isValidEd25519PublicKey(trimmed) ||
    StrKey.isValidContract(trimmed) ||
    StrKey.isValidMed25519PublicKey(trimmed)
  );
}

function readLocalActivityEvents(accountId: string): PublicSessionEvent[] {
  if (typeof window === "undefined" || !accountId) return [];
  try {
    const raw = window.localStorage.getItem(
      `${ACTIVITY_LOG_STORAGE_PREFIX}${accountId}`
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PublicSessionEvent[]) : [];
  } catch {
    return [];
  }
}

function writeLocalActivityEvents(
  accountId: string,
  events: PublicSessionEvent[]
): void {
  if (typeof window === "undefined" || !accountId) return;
  try {
    window.localStorage.setItem(
      `${ACTIVITY_LOG_STORAGE_PREFIX}${accountId}`,
      JSON.stringify(events.slice(0, 60))
    );
  } catch {
    // Non-fatal localStorage persistence fallback.
  }
}

function mergeActivityEvents(
  primary: PublicSessionEvent[],
  secondary: PublicSessionEvent[]
): PublicSessionEvent[] {
  const merged: PublicSessionEvent[] = [];
  for (const evt of [...primary, ...secondary]) {
    if (!evt || typeof evt.id !== "string" || typeof evt.title !== "string") {
      continue;
    }
    const duplicateById = merged.some((row) => row.id === evt.id);
    if (duplicateById || hasMatchingPublicEvent(merged, evt)) {
      continue;
    }
    merged.push(evt);
  }
  merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return merged.slice(0, 60);
}

function clearUnbroadcastBridgeIntent(accountId: string): boolean {
  return clearStaleOrFailedBridgeIntent(accountId);
}

function redactAndShortenMessage(raw: string): string {
  return raw
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED]")
    .replace(/\b([CG][A-Z2-7]{55})\b/g, (m) => shortAddress(m, 4, 4));
}

function sanitizeUiError(
  err: unknown,
  fallback: string,
  actionContext?: ErrorActionContext
): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (!raw) return fallback;
  if (/Session key changed or policy not active/i.test(raw)) {
    return "Spending limit signer changed or limit is paused - re-enable your limit on /policy.";
  }
  if (
    /FEE_LIMIT_EXCEEDED|exceeds elevated cap|resource fee .* exceeds|HTTP 413/i.test(
      raw
    )
  ) {
    return "Relayer transaction fee cap exceeded. Verify OZ_MAX_RESOURCE_FEE_STROOPS=3000000000 and retry.";
  }
  if (/WebAuthn.*cancel|NotAllowedError|AbortError|timed out or was not allowed/i.test(raw)) {
    return "Biometric passkey prompt was cancelled or timed out. Please try again.";
  }
  if (/SecurityError|rpId|origin/i.test(raw)) {
    return "Passkeys require HTTPS or localhost. Open the app directly at http://localhost:3000.";
  }
  if (/No WebAuthn passkey|CREDENTIAL_NOT_FOUND|CredentialNotFound/i.test(raw)) {
    return "No saved passkey wallet found in this browser. Create a passkey wallet first.";
  }
  if (/FORBIDDEN_AUTH|FORBIDDEN_CONTRACT|FORBIDDEN_OPERATION|INVALID_XDR/i.test(raw)) {
    return `Relayer blocked transaction: ${redactAndShortenMessage(raw).slice(0, 180)}`;
  }
  if (
    actionContext === "deposit" &&
    /CapExceeded|Error\(Contract,\s*#14\b\)|remaining spending policy cap/i.test(
      raw
    )
  ) {
    return "Requested deposit exceeds your remaining spending policy cap.";
  }
  if (/WrongRecipient|Error\(Contract,\s*#11\b\)/i.test(raw)) {
    return "Blocked by on-chain policy: recipient address does not match the Protected Vault.";
  }
  if (/InvalidFunction|Error\(Contract,\s*#8\b\)/i.test(raw)) {
    return "Blocked by on-chain policy: delegated sessions only allow direct USDC transfers.";
  }
  if (
    actionContext === "withdraw" &&
    /InsufficientBalance|Error\(Contract,\s*#4\b\)/i.test(raw)
  ) {
    return "Withdrawal amount exceeds your Protected Vault balance.";
  }
  if (
    actionContext === "withdraw" &&
    /ZeroAmount|Error\(Contract,\s*#3\b\)|Amount must be greater than zero/i.test(
      raw
    )
  ) {
    return "Enter a valid USDC amount greater than zero.";
  }
  if (
    actionContext === "ownerDeposit" &&
    /InvalidAmount|ZeroAmount|Error\(Contract,\s*#3\b\)|Amount must be greater than zero/i.test(
      raw
    )
  ) {
    return "Enter a valid USDC amount greater than zero.";
  }
  if (
    actionContext === "transfer" &&
    /Error\(Contract,\s*#13\b\)|account entry not found|MissingEntry/i.test(raw)
  ) {
    return "Recipient Stellar account is unfunded or missing a trustline on Testnet.";
  }
  if (
    actionContext === "swap" &&
    /InsufficientBalance|resulting balance|balance is not sufficient|Error\(Contract,\s*#10\b\)/i.test(
      raw
    )
  ) {
    return "Insufficient XLM balance for this swap.";
  }
  if (
    actionContext === "transfer" &&
    /Recipient cannot be|Enter a valid Stellar recipient/i.test(raw)
  ) {
    return raw;
  }
  if (
    (actionContext === "deposit" || actionContext === "policy") &&
    /PolicyExpired|Error\(Contract,\s*#13\b\)|Session expired \(/i.test(raw)
  ) {
    return "Your spending policy window has expired. Authorize a fresh policy to continue.";
  }
  if (
    actionContext === "security" &&
    /PolicyExpired|Session expired \(/i.test(raw)
  ) {
    return "Your spending policy window has expired. Authorize a fresh policy to continue.";
  }
  if (
    actionContext === "bridge" &&
    /Error\(Contract,\s*#13\b\)/i.test(raw)
  ) {
    return "USDC balance or trustline check failed on Stellar Testnet. Confirm your Passkey Wallet holds sufficient USDC and retry.";
  }
  if (
    actionContext === "bridge" &&
    /Error\(Auth|InvalidAction/i.test(raw)
  ) {
    return "Passkey authorization failed or expired. Reconnect your passkey wallet and retry.";
  }
  if (
    actionContext !== "bridge" &&
    /NoAuthenticatedSigners|Error\(Contract,\s*#5\b\)|SignerNotFound|Error\(Contract,\s*#2004\b\)|InvalidAction|Error\(Auth/i.test(
      raw
    )
  ) {
    const summary = extractAuthErrorSummary(raw);
    return `Authorization rejected (${summary}). Re-enable your spending limit on /policy.`;
  }
  if (
    actionContext !== "bridge" &&
    /NotInstalled|Error\(Contract,\s*#2\b\)|ContextRuleNotFound|Error\(Contract,\s*#3000\b\)/i.test(
      raw
    )
  ) {
    return "Spending limit rule is currently paused - enable your limit on /policy.";
  }
  if (
    /InsufficientBalance|resulting balance|balance is not sufficient|Error\(Contract,\s*#10\b\)|insufficient.*balance/i.test(
      raw
    )
  ) {
    return actionContext === "transfer"
      ? "Insufficient Spendable Wallet USDC for this transfer."
      : "Insufficient USDC balance in your Passkey Wallet for this deposit.";
  }
  if (/Failed to fetch|NetworkError|ECONNREFUSED|ETIMEDOUT|timeout/i.test(raw)) {
    return "Network request to Stellar Testnet failed or timed out. Please check your connection and retry.";
  }
  if (/Relayer is not configured|UNAUTHORIZED/i.test(raw)) {
    return "Gas sponsorship relayer is not configured on the server.";
  }
  if (/Enter a valid|must be greater than zero|valid smart account/i.test(raw)) {
    return raw;
  }
  const cleaned = redactAndShortenMessage(raw);
  if (
    actionContext === "deposit" &&
    (/Deposit simulation failed|Soroban RPC simulation failed|Relayer submission failed|failed on-chain/i.test(
      cleaned
    ) ||
      cleaned.length <= 200)
  ) {
    return cleaned.slice(0, 200);
  }
  if (
    actionContext === "withdraw" &&
    (/HostError|\[\d+\]|Owner withdraw failed/i.test(raw) ||
      /\b[CGS][A-Z2-7]{20,}\b/.test(cleaned) ||
      /stack|XDR/i.test(cleaned))
  ) {
    return fallback;
  }
  if (/\b[CGS][A-Z2-7]{20,}\b/.test(cleaned) || /stack|XDR|HostError/i.test(cleaned)) {
    return fallback;
  }
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

export interface ActionBanner {
  tone: "success" | "error" | "info";
  title: string;
  detail: string;
  txHash?: string;
}

export interface AttackOutcome {
  kind: "wrong_recipient" | "approve_bypass";
  errorSummary: string;
  txHash?: string;
  onChainSubmitted: boolean;
}

export interface PolicyOperationProgress {
  kind: "setup" | "revoke";
  currentStep: number;
  totalSteps: number;
  phase: "awaiting_passkey" | "confirming_on_chain";
  stepTitle: string;
  stepDescription: string;
}

export interface LatestCrossChainTx {
  txHash: string;
  recipientEvmAddress: string;
  amountUsdc: string;
  timestamp: string;
}

const LATEST_CROSSCHAIN_TX_KEY = "veloce:latest-crosschain-tx:v1";

interface VeloceContextValue {
  relayerHealth: RelayerHealthStatus | null;
  kit: SmartAccountKit | null;
  smartAccountId: string;
  isOwnerConnected: boolean;
  sessionKeyMatchesPolicy: boolean;
  snapshot: SmartAccountSnapshot | null;
  sessionSigner: BrowserSessionSignerState;
  liveEvents: PublicSessionEvent[];
  busyAction: string | null;
  isSyncing: boolean;
  lastSyncedAt: string | null;
  banner: ActionBanner | null;
  policyProgress: PolicyOperationProgress | null;
  setBanner: (banner: ActionBanner | null) => void;
  lastTxHash?: string;
  latestCrossChainTx: LatestCrossChainTx | null;
  modalOpen: boolean;
  modalTab: VeloceTabKey;
  openModal: (tab?: VeloceTabKey) => void;
  closeModal: () => void;
  attackResult: AttackOutcome | null;
  refreshSnapshot: (targetId?: string) => Promise<void>;
  inspectAccount: (targetId: string) => Promise<void>;
  createWalletAction: () => Promise<void>;
  reconnectWalletAction: () => Promise<void>;
  signOutAction: () => Promise<void>;
  setupPolicyAction: (capUsdc: string, ttlLedgers?: number) => Promise<void>;
  revokePolicyAction: () => Promise<void>;
  sessionDepositAction: (amountUsdc: string) => Promise<void>;
  runSecurityCheckAction: (
    kind: "wrong_recipient" | "approve_bypass"
  ) => Promise<void>;
  ownerDepositAction: (amountUsdc: string) => Promise<void>;
  ownerWithdrawAction: (amountUsdc: string) => Promise<void>;
  ownerTransferAction: (
    recipientAddress: string,
    amount: string,
    asset?: "USDC" | "XLM"
  ) => Promise<boolean>;
  enableSwapSessionAction: (asset: "USDC" | "XLM") => Promise<boolean>;
  swapAssetsAction: (
    direction: "xlm_to_usdc" | "usdc_to_xlm",
    amountDecimal: string
  ) => Promise<boolean>;
  swapXlmToUsdcAction: () => Promise<boolean>;
  routerBridgeAction: (params: {
    amountUsdc: string;
    recipientEvmAddress: string;
    maxCctpFeeUsdc: string;
    useFeeForwarder?: boolean;
    quote?: SignedFeeQuote & { feeForwarderConfigured?: boolean };
    stealthAnnouncement?: {
      ephemeralPubKey: string;
      viewTag: string;
      stealthAddress: string;
      recipientMainAddress?: string;
    };
  }) => Promise<string | undefined>;
  clearFailedBridgeIntentAction: () => void;
  resetBridgeModeStateAction: () => void;
  renewVaultStorageAction: () => Promise<void>;
  rotateSessionKeyAction: () => void;
  recordActivityEvent: (
    evt: Omit<PublicSessionEvent, "id" | "timestamp">
  ) => Promise<void>;
}

const VeloceContext = createContext<VeloceContextValue | null>(null);

export function VeloceProvider({ children }: { children: React.ReactNode }) {
  const [relayerHealth, setRelayerHealth] =
    useState<RelayerHealthStatus | null>(null);
  const [kit, setKit] = useState<SmartAccountKit | null>(null);
  const [smartAccountId, setSmartAccountId] = useState<string>("");
  const [snapshot, setSnapshot] = useState<SmartAccountSnapshot | null>(null);
  const [sessionSigner, setSessionSigner] =
    useState<BrowserSessionSignerState>({
      publicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      secret: "",
    });
  const [liveEvents, setLiveEvents] = useState<PublicSessionEvent[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [banner, setBanner] = useState<ActionBanner | null>(null);
  const [policyProgress, setPolicyProgress] =
    useState<PolicyOperationProgress | null>(null);
  const [lastTxHash, setLastTxHash] = useState<string | undefined>(undefined);
  const [latestCrossChainTx, setLatestCrossChainTx] =
    useState<LatestCrossChainTx | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<VeloceTabKey>("passkey");
  const [attackResult, setAttackResult] = useState<AttackOutcome | null>(null);

  const isSyncingRef = useRef(false);
  const busyActionRef = useRef<string | null>(null);
  const kitRef = useRef<SmartAccountKit | null>(null);
  const sessionPubRef = useRef<string>("");

  const smartAccountIdRef = useRef<string>("");

  useEffect(() => {
    busyActionRef.current = busyAction;
  }, [busyAction]);

  useEffect(() => {
    smartAccountIdRef.current = smartAccountId;
  }, [smartAccountId]);

  useEffect(() => {
    kitRef.current = kit;
  }, [kit]);

  useEffect(() => {
    sessionPubRef.current = sessionSigner.publicKey;
  }, [sessionSigner.publicKey]);

  useEffect(() => {
    if (!smartAccountId) return;
    return subscribeToBridgeIntents(smartAccountId, (intent) => {
      if (intent.txHash) setLastTxHash(intent.txHash);
      if (intent.state === "submitted" || intent.state === "unknown") {
        setBanner({
          tone: "info",
          title: "Pending / Unresolved",
          detail: "Another tab updated this bridge intent. Reconcile its transaction status before starting another payment.",
          txHash: intent.txHash,
        });
      }
    });
  }, [smartAccountId]);

  const pushEvent = useCallback(
    (evt: Omit<PublicSessionEvent, "id" | "timestamp">) => {
      const next: PublicSessionEvent = {
        ...evt,
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        timestamp: new Date().toISOString(),
      };
      setLiveEvents((prev) => {
        const merged = mergeActivityEvents([next], prev);
        const activeId = smartAccountIdRef.current;
        if (activeId) {
          writeLocalActivityEvents(activeId, merged);
        }
        return merged;
      });
    },
    []
  );

  const loadSnapshot = useCallback(
    async (
      targetId: string,
      activeKit?: SmartAccountKit | null,
      preferredUsdcRuleId?: number,
      preferredVaultRuleId?: number,
      options?: { background?: boolean }
    ) => {
      if (!targetId) return;
      if (options?.background && isSyncingRef.current) {
        return;
      }
      isSyncingRef.current = true;
      setIsSyncing(true);
      try {
        try {
          const snap = await fetchSmartAccountSnapshot({
            smartAccountId: targetId,
            kit: activeKit,
            preferredUsdcRuleId,
            preferredVaultRuleId,
            sessionPublicKey: sessionPubRef.current || undefined,
          });
          setSnapshot(snap);
          setLastSyncedAt(new Date().toISOString());
        } catch {
          // Non-fatal fallback when Testnet RPC snapshot read is temporarily unavailable.
          console.warn("Veloce wallet snapshot refresh failed");
        }
        const localEvents = readLocalActivityEvents(targetId);
        if (localEvents.length > 0) {
          setLiveEvents((prev) => mergeActivityEvents(prev, localEvents));
        }
        try {
          const res = await fetch(
            `/api/veloce/session?smartAccountId=${encodeURIComponent(targetId)}`,
            { cache: "no-store" }
          );
          const json = (await res.json()) as {
            success?: boolean;
            data?: { sessions?: Array<{ events?: PublicSessionEvent[] }> };
          };
          const serverEvents = json.data?.sessions?.[0]?.events ?? [];
          if (serverEvents.length > 0 || localEvents.length > 0) {
            const combined = mergeActivityEvents(localEvents, serverEvents);
            setLiveEvents(combined);
            writeLocalActivityEvents(targetId, combined);
          }
        } catch {
          // Non-fatal local session log fallback.
          console.warn("Veloce session activity refresh failed");
        }
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!active) return;
      const signer = getOrCreateBrowserSessionSigner();
      sessionPubRef.current = signer.publicKey;
      setSessionSigner(signer);

      try {
        const rawLatest = window.localStorage.getItem(LATEST_CROSSCHAIN_TX_KEY);
        if (rawLatest) {
          const parsed = JSON.parse(rawLatest) as Partial<LatestCrossChainTx>;
          if (typeof parsed.txHash === "string" && parsed.txHash.length >= 64) {
            setLatestCrossChainTx({
              txHash: parsed.txHash,
              recipientEvmAddress: parsed.recipientEvmAddress ?? "",
              amountUsdc: parsed.amountUsdc ?? "",
              timestamp: parsed.timestamp ?? new Date().toISOString(),
            });
          }
        }
      } catch {
        // Ignore malformed cross-chain receipt metadata.
      }

      const saved = readLastConnectedWalletMeta();
      if (saved?.smartAccountId) {
        setSmartAccountId(saved.smartAccountId);
        const restored = await restoreBrowserPasskeyWallet();
        if (!active) return;
        if (restored) {
          setKit(restored.kit);
          setSmartAccountId(restored.smartAccountId);
          void loadSnapshot(restored.smartAccountId, restored.kit);
        } else {
          void loadSnapshot(saved.smartAccountId, null);
        }
      }
    })();

    fetchRelayerHealth()
      .then((health) => {
        if (active) setRelayerHealth(health);
      })
      .catch(() => {
        if (active) {
          setRelayerHealth({
            ok: false,
            network: "testnet",
            mode: "unconfigured",
            elevatedResourceFeeCapStroops: "20000000",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [loadSnapshot]);

  // Auto-dismiss viewport toast notifications after 4 seconds
  useEffect(() => {
    if (!banner) return;
    const timer = window.setTimeout(() => {
      setBanner((current) => (current === banner ? null : current));
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [banner]);

  // Visibility-aware background polling (every 6s) plus immediate focus/visibility sync
  useEffect(() => {
    if (!smartAccountId) return;

    const triggerBackgroundSync = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (isSyncingRef.current || busyActionRef.current !== null) {
        return;
      }
      void loadSnapshot(
        smartAccountId,
        kitRef.current,
        undefined,
        undefined,
        { background: true }
      );
    };

    const intervalId = window.setInterval(triggerBackgroundSync, 6000);
    window.addEventListener("focus", triggerBackgroundSync);
    document.addEventListener("visibilitychange", triggerBackgroundSync);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", triggerBackgroundSync);
      document.removeEventListener("visibilitychange", triggerBackgroundSync);
    };
  }, [smartAccountId, loadSnapshot]);

  const openModal = useCallback((tab: VeloceTabKey = "passkey") => {
    setModalTab(tab);
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const refreshSnapshot = useCallback(
    async (targetId?: string) => {
      const id = targetId || smartAccountId;
      if (!id) return;
      setBusyAction("refresh");
      try {
        await loadSnapshot(id, kit);
      } finally {
        setBusyAction(null);
      }
    },
    [smartAccountId, kit, loadSnapshot]
  );

  const inspectAccount = useCallback(
    async (targetId: string) => {
      const trimmed = targetId.trim();
      if (!trimmed.startsWith("C")) {
        setBanner({
          tone: "error",
          title: "Invalid Account Format",
          detail: "Please enter a valid smart account identifier.",
        });
        return;
      }
      setBusyAction("refresh");
      try {
        setSmartAccountId(trimmed);
        await loadSnapshot(trimmed, kit);
        setBanner({
          tone: "info",
          title: "Account Loaded",
          detail: "Synced live balances and spending rules.",
        });
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Unable to Load Account",
          detail: sanitizeUiError(
            err,
            "Could not load wallet snapshot from Stellar Testnet."
          ),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [kit, loadSnapshot]
  );

  const createWalletAction = useCallback(async () => {
    if (busyActionRef.current) return;
    busyActionRef.current = "createWallet";
    setBusyAction("createWallet");
    setBanner(null);
    try {
      const created = await createBrowserPasskeyWallet({
        userName: `veloce-user-${Date.now().toString().slice(-4)}`,
        nickname: "Veloce Passkey",
      });
      setKit(created.kit);
      setSmartAccountId(created.smartAccountId);
      if (created.deployTxHash) setLastTxHash(created.deployTxHash);
      await loadSnapshot(created.smartAccountId, created.kit);
      pushEvent({
        kind: "wallet_created",
        title: "Passkey Wallet Created",
        detail: "Non-custodial biometric wallet deployed with zero gas fee.",
        txHash: created.deployTxHash,
        status: "success",
      });
      setBanner({
        tone: "success",
        title: "Passkey Created!",
        detail: "Secured on this device - no seed phrase needed.",
        txHash: created.deployTxHash,
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Wallet Creation Failed",
        detail: sanitizeUiError(
          err,
          "Could not complete biometric wallet creation. Please try again."
        ),
      });
    } finally {
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }, [loadSnapshot, pushEvent]);

  const reconnectWalletAction = useCallback(async () => {
    if (busyActionRef.current) return;
    busyActionRef.current = "reconnectWallet";
    setBusyAction("reconnectWallet");
    setBanner(null);
    try {
      const reconnected = await reconnectBrowserPasskeyWallet();
      setKit(reconnected.kit);
      setSmartAccountId(reconnected.smartAccountId);
      await loadSnapshot(reconnected.smartAccountId, reconnected.kit);
      pushEvent({
        kind: "wallet_reconnected",
        title: "Passkey Wallet Connected",
        detail: "Restored biometric owner control for your wallet.",
        status: "info",
      });
      setBanner({
        tone: "success",
        title: "Signed In",
        detail: "Owner passkey controls restored for this browser session.",
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Sign In Failed",
        detail: sanitizeUiError(
          err,
          "Could not reconnect your passkey wallet in this browser."
        ),
      });
    } finally {
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }, [loadSnapshot, pushEvent]);

  const signOutAction = useCallback(async () => {
    setBusyAction("signOut");
    try {
      await disconnectBrowserPasskeyWallet(kit);
      kitRef.current = null;
      setKit(null);
      setSmartAccountId("");
      setSnapshot(null);
      setLiveEvents([]);
      setAttackResult(null);
      setLastTxHash(undefined);
      setLatestCrossChainTx(null);
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(LATEST_CROSSCHAIN_TX_KEY);
      }
      setBanner({
        tone: "info",
        title: "Signed Out",
        detail: "Passkey session cleared from this browser.",
      });
    } finally {
      setBusyAction(null);
    }
  }, [kit]);

  const setupPolicyAction = useCallback(
    async (capUsdc: string, ttlLedgers = DEFAULT_RULE_TTL_LEDGERS) => {
      if (busyActionRef.current) return;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Passkey Authorization Required",
          detail:
            "Create or reconnect your passkey wallet first to sign a spending policy.",
        });
        return;
      }
      if (!parseStrictPositiveStroops(capUsdc)) {
        setBanner({
          tone: "error",
          title: "Invalid Daily Limit",
          detail: "Enter a positive USDC spending limit greater than zero.",
        });
        return;
      }
      setBusyAction("setupDualRules");
      busyActionRef.current = "setupDualRules";
      setBanner(null);
      setPolicyProgress({
        kind: "setup",
        currentStep: 1,
        totalSteps: 1,
        phase: "awaiting_passkey",
        stepTitle: "Confirm with Your Passkey",
        stepDescription:
          "One biometric confirmation activates your daily USDC spending limit on-chain.",
      });
      try {
        const res = await installSingleSpendingLimitRule({
          kit,
          smartAccountId,
          sessionPublicKey: sessionSigner.publicKey,
          maxCapUsdc: capUsdc,
          ttlLedgers,
          onProgress: ({ phase }) => {
            setPolicyProgress({
              kind: "setup",
              currentStep: 1,
              totalSteps: 1,
              phase,
              stepTitle:
                phase === "awaiting_passkey"
                  ? "Confirm with Your Passkey"
                  : "Activating Limit on Stellar",
              stepDescription:
                phase === "awaiting_passkey"
                  ? "One biometric confirmation activates your daily USDC spending limit on-chain."
                  : "Confirming your daily spending limit on Stellar Testnet...",
            });
          },
        });
        setLastTxHash(res.usdcRuleTxHash);
        await loadSnapshot(smartAccountId, kit, res.usdcRuleId);
        pushEvent({
          kind: "dual_rules_installed",
          title: `Daily Limit Active ($${capUsdc}/day)`,
          detail: `Enabled up to $${capUsdc} USDC daily limit on-chain.`,
          txHash: res.usdcRuleTxHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: "Spending Limit Saved",
          detail: `Active - Up to $${capUsdc}/day.`,
          txHash: res.usdcRuleTxHash,
        });
      } catch (err) {
        if (err instanceof PartialDualRuleSetupError) {
          await loadSnapshot(smartAccountId, kit, err.usdcRuleId);
          setBanner({
            tone: "error",
            title: "Spending Limit Setup Incomplete",
            detail: "Please try enabling your spending limit again.",
            txHash: err.usdcRuleTxHash,
          });
        } else {
          setBanner({
            tone: "error",
            title: "Could Not Enable Spending Limit",
            detail: sanitizeUiError(
              err,
              "Could not activate spending limit. Please try again.",
              "policy"
            ),
          });
        }
      } finally {
        setPolicyProgress(null);
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, sessionSigner.publicKey, loadSnapshot, pushEvent]
  );

  const revokePolicyAction = useCallback(async () => {
    if (busyActionRef.current) return;
    if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
      setBanner({
        tone: "error",
        title: "Passkey Authorization Required",
        detail: "Sign in with your passkey wallet to pause spending limits.",
      });
      return;
    }

    const primaryRuleId =
      snapshot?.usdcRule?.id ?? snapshot?.vaultRule?.id ?? undefined;

    setBusyAction("revokeRules");
    busyActionRef.current = "revokeRules";
    setBanner(null);
    setPolicyProgress({
      kind: "revoke",
      currentStep: 1,
      totalSteps: 1,
      phase: "awaiting_passkey",
      stepTitle: "Confirm Passkey to Pause Limit",
      stepDescription:
        "One biometric confirmation pauses your active spending limit immediately.",
    });
    try {
      const res = await revokeSessionDualRules({
        kit,
        smartAccountId,
        usdcRuleId: primaryRuleId,
        vaultRuleId: undefined,
        sessionPublicKey: sessionSigner.publicKey,
        onProgress: ({ phase }) => {
          setPolicyProgress({
            kind: "revoke",
            currentStep: 1,
            totalSteps: 1,
            phase,
            stepTitle:
              phase === "awaiting_passkey"
                ? "Confirm Passkey to Pause Limit"
                : "Pausing Spending Limit...",
            stepDescription:
              phase === "awaiting_passkey"
                ? "One biometric confirmation pauses your active spending limit immediately."
                : "Updating your on-chain limit status on Stellar Testnet...",
          });
        },
      });
      if (res.txHashes[0]) setLastTxHash(res.txHashes[0]);
      await loadSnapshot(smartAccountId, kit);
      pushEvent({
        kind: "rules_revoked",
        title: "Paused Spending Limit",
        detail: "Automated spending limit is now paused on-chain.",
        txHash: res.txHashes[0],
        status: "success",
      });
      setBanner({
        tone: "success",
        title: "Spending Limit Paused",
        detail: "Spending limit paused. Your wallet and vault funds remain safe.",
        txHash: res.txHashes[0],
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Could Not Pause Limit",
        detail: sanitizeUiError(
          err,
          "Could not pause active spending limit. Please retry passkey confirmation."
        ),
      });
    } finally {
      setPolicyProgress(null);
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }, [kit, smartAccountId, snapshot, sessionSigner.publicKey, loadSnapshot, pushEvent]);

  const sessionKeyMatchesPolicy = Boolean(
    snapshot?.usdcRule &&
      snapshot.policyConfig.installed &&
      sessionSigner.secret &&
      ruleMatchesSessionPublicKey(snapshot.usdcRule, sessionSigner.publicKey)
  );

  const sessionDepositAction = useCallback(
    async (amountUsdc: string) => {
      if (
        !smartAccountId ||
        !snapshot?.usdcRule ||
        !snapshot?.vaultRule ||
        !snapshot.policyConfig.installed
      ) {
        setBanner({
          tone: "error",
          title: "Spending Limit Required",
          detail:
            "Spending limit rule is currently paused - re-enable it on /policy.",
        });
        return;
      }
      if (!sessionKeyMatchesPolicy) {
        setBanner({
          tone: "error",
          title: "Spending Limit Re-Sync Needed",
          detail:
            "Spending limit signer changed or limit is paused - re-enable it on /policy.",
        });
        return;
      }

      let requestedStroops: bigint;
      try {
        requestedStroops = usdcAmountToStroops(amountUsdc);
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Invalid Deposit Amount",
          detail: sanitizeUiError(err, "Enter a valid positive USDC amount.", "deposit"),
        });
        return;
      }

      if (snapshot.usdcBalanceStroops < requestedStroops) {
        setBanner({
          tone: "error",
          title: "Insufficient Wallet USDC",
          detail: `Insufficient USDC balance in your Passkey Wallet ($${formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)} available for a $${amountUsdc} deposit).`,
        });
        return;
      }

      const remainingCap =
        snapshot.policyConfig.maxCapStroops > snapshot.policyConfig.spentStroops
          ? snapshot.policyConfig.maxCapStroops - snapshot.policyConfig.spentStroops
          : 0n;
      if (requestedStroops > remainingCap) {
        setBanner({
          tone: "error",
          title: "Spending Cap Exceeded",
          detail: `Requested deposit exceeds your remaining spending policy cap ($${formatStroopsToUsdc(remainingCap, 2)} remaining).`,
        });
        return;
      }

      setBusyAction("sessionDeposit");
      setBanner(null);
      try {
        const expiryLedger =
          snapshot.policyConfig.expiryLedger ??
          snapshot.usdcRule.valid_until ??
          snapshot.latestLedger + 1000;
        const res = await executeSessionAtomicDeposit({
          smartAccountId,
          sessionSecret: sessionSigner.secret,
          depositAmountUsdc: amountUsdc,
          usdcRuleId: snapshot.usdcRule.id,
          vaultRuleId: snapshot.vaultRule.id,
          expiryLedger,
          usdcRule: snapshot.usdcRule,
          vaultRule: snapshot.vaultRule,
        });
        setLastTxHash(res.txHash);
        await loadSnapshot(
          smartAccountId,
          kit,
          snapshot.usdcRule.id,
          snapshot.vaultRule.id
        );
        pushEvent({
          kind: "deposit_executed",
          title: `Automated Deposit ($${amountUsdc} USDC)`,
          detail: "Executed seamlessly via session authorization with no biometric prompt.",
          txHash: res.txHash,
          ledger: res.ledger,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: `Deposited $${amountUsdc} USDC to Vault`,
          detail: "Balances and cumulative spending usage updated.",
          txHash: res.txHash,
        });
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Automated Deposit Failed",
          detail: sanitizeUiError(
            err,
            "Automated deposit failed. Check your session authorization, wallet USDC balance, and relayer connection.",
            "deposit"
          ),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      smartAccountId,
      snapshot,
      sessionKeyMatchesPolicy,
      sessionSigner.secret,
      kit,
      loadSnapshot,
      pushEvent,
    ]
  );

  const runSecurityCheckAction = useCallback(
    async (kind: "wrong_recipient" | "approve_bypass") => {
      if (!smartAccountId || !snapshot?.usdcRule) {
        setBanner({
          tone: "error",
          title: "Active Policy Required",
          detail:
            "Connect a wallet with an active spending policy to run live guardrail verification.",
        });
        return;
      }
      setBusyAction(
        kind === "wrong_recipient" ? "attackRecipient" : "attackApprove"
      );
      setAttackResult(null);
      try {
        const expiryLedger =
          snapshot.policyConfig.expiryLedger ??
          snapshot.usdcRule.valid_until ??
          snapshot.latestLedger + 1000;
        const res = await executeNegativeAttackProof({
          kind,
          smartAccountId,
          sessionSecret: sessionSigner.secret,
          usdcRuleId: snapshot.usdcRule.id,
          expiryLedger,
          amountUsdc: "1",
        });
        setAttackResult({
          kind,
          errorSummary:
            kind === "wrong_recipient"
              ? "Blocked unauthorized destination transfer"
              : "Blocked unauthorized token approval request",
          txHash: res.txHash,
          onChainSubmitted: res.onChainSubmitted,
        });
        if (res.txHash) setLastTxHash(res.txHash);
        await loadSnapshot(
          smartAccountId,
          kit,
          snapshot.usdcRule.id,
          snapshot.vaultRule?.id
        );
        pushEvent({
          kind: "attack_blocked",
          title:
            kind === "wrong_recipient"
              ? "Blocked Unauthorized Recipient"
              : "Blocked Token Approval Bypass",
          detail: "Rejected by on-chain spending policy; balances remained untouched.",
          txHash: res.txHash,
          status: "blocked",
        });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err ?? "");
        const policyRejected =
          /WrongRecipient|InvalidFunction|InvalidAction|InvalidArguments|Error\(Auth|Error\(Contract,\s*#(8|9|11)\b/i.test(
            rawMsg
          );
        if (policyRejected) {
          const matchedHash = /\b([0-9a-fA-F]{64})\b/.exec(rawMsg)?.[1];
          setAttackResult({
            kind,
            errorSummary:
              kind === "wrong_recipient"
                ? "Blocked unauthorized external recipient transfer"
                : "Blocked unauthorized token approval request",
            txHash: matchedHash,
            onChainSubmitted: Boolean(matchedHash),
          });
          if (matchedHash) setLastTxHash(matchedHash);
          await loadSnapshot(
            smartAccountId,
            kit,
            snapshot.usdcRule.id,
            snapshot.vaultRule?.id
          );
          pushEvent({
            kind: "attack_blocked",
            title:
              kind === "wrong_recipient"
                ? "Blocked Unauthorized Recipient"
                : "Blocked Token Approval Bypass",
            detail:
              "Rejected by on-chain spending policy; balances remained untouched.",
            txHash: matchedHash,
            status: "blocked",
          });
        } else {
          setBanner({
            tone: "error",
            title: "Security Check Interrupted",
            detail: sanitizeUiError(
              err,
              "Could not complete guardrail verification check.",
              "security"
            ),
          });
        }
      } finally {
        setBusyAction(null);
      }
    },
    [smartAccountId, snapshot, sessionSigner.secret, kit, loadSnapshot, pushEvent]
  );

  const ownerDepositAction = useCallback(
    async (amountUsdc: string) => {
      if (busyActionRef.current) return;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Vault deposits require your biometric passkey approval. Reconnect your wallet first.",
        });
        return;
      }
      const parsedStroops = parseStrictPositiveStroops(amountUsdc);
      if (!parsedStroops) {
        setBanner({
          tone: "error",
          title: "Invalid Amount",
          detail: "Enter a valid positive USDC amount (up to 7 decimal places).",
        });
        return;
      }
      if (snapshot && parsedStroops > snapshot.usdcBalanceStroops) {
        setBanner({
          tone: "error",
          title: "Insufficient Wallet USDC",
          detail: `Deposit amount exceeds your Spendable Wallet USDC ($${formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)}).`,
        });
        return;
      }
      busyActionRef.current = "ownerDeposit";
      setBusyAction("ownerDeposit");
      setBanner(null);
      try {
        const res = await executeOwnerDeposit({
          kit,
          smartAccountId,
          amountUsdc,
        });
        setLastTxHash(res.txHash);
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "deposit_executed",
          title: `Deposited $${amountUsdc} USDC to Vault`,
          detail: "Moved spendable wallet USDC into your Protected Vault.",
          txHash: res.txHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: "Vault Deposit",
          detail: `Deposited $${amountUsdc} USDC into Protected Vault.`,
          txHash: res.txHash,
        });
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Vault Deposit Failed",
          detail: sanitizeUiError(
            err,
            "Could not complete vault deposit. Verify wallet balance and passkey confirmation.",
            "ownerDeposit"
          ),
        });
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, snapshot, loadSnapshot, pushEvent]
  );

  const ownerWithdrawAction = useCallback(
    async (amountUsdc: string) => {
      if (busyActionRef.current) return;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Withdrawals require your biometric passkey approval. Reconnect your wallet first.",
        });
        return;
      }
      const parsedStroops = parseStrictPositiveStroops(amountUsdc);
      if (!parsedStroops) {
        setBanner({
          tone: "error",
          title: "Invalid Amount",
          detail: "Enter a valid positive USDC amount (up to 7 decimal places).",
        });
        return;
      }
      if (snapshot && parsedStroops > snapshot.vaultBalanceStroops) {
        setBanner({
          tone: "error",
          title: "Insufficient Vault Balance",
          detail: `Withdrawal amount exceeds your Protected Vault ($${formatStroopsToUsdc(snapshot.vaultBalanceStroops, 2)}).`,
        });
        return;
      }
      busyActionRef.current = "ownerWithdraw";
      setBusyAction("ownerWithdraw");
      setBanner(null);
      try {
        const res = await executeOwnerWithdraw({
          kit,
          smartAccountId,
          amountUsdc,
        });
        setLastTxHash(res.txHash);
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "owner_withdraw",
          title: `Owner Withdrawal ($${amountUsdc} USDC)`,
          detail: "Returned deposited funds back to your passkey wallet.",
          txHash: res.txHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: "Vault Withdrawal",
          detail: `Withdrew $${amountUsdc} USDC back to your spendable wallet.`,
          txHash: res.txHash,
        });
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Withdrawal Failed",
          detail: sanitizeUiError(
            err,
            "Could not complete owner withdrawal. Verify vault balance and passkey confirmation.",
            "withdraw"
          ),
        });
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, snapshot, loadSnapshot, pushEvent]
  );

  const ownerTransferAction = useCallback(
    async (
      recipientAddress: string,
      amount: string,
      asset: "USDC" | "XLM" = "USDC"
    ): Promise<boolean> => {
      if (busyActionRef.current) return false;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            `Sending ${asset} requires your biometric passkey approval. Reconnect your wallet first.`,
        });
        return false;
      }
      const trimmedRecipient = recipientAddress.trim();
      if (!isValidStellarRecipient(trimmedRecipient)) {
        setBanner({
          tone: "error",
          title: "Invalid Recipient Address",
          detail: "Enter a valid Stellar G..., C..., or M... address.",
        });
        return false;
      }
      if (trimmedRecipient === smartAccountId) {
        setBanner({
          tone: "error",
          title: "Invalid Recipient Address",
          detail: "Recipient cannot be your own passkey wallet.",
        });
        return false;
      }
      const parsedStroops = parseStrictPositiveStroops(amount);
      if (!parsedStroops) {
        setBanner({
          tone: "error",
          title: "Invalid Amount",
          detail: `Enter a valid positive ${asset} amount (up to 7 decimal places).`,
        });
        return false;
      }
      const availableBalance =
        asset === "XLM"
          ? snapshot?.xlmBalanceStroops
          : snapshot?.usdcBalanceStroops;
      if (
        snapshot &&
        availableBalance !== undefined &&
        parsedStroops > availableBalance
      ) {
        setBanner({
          tone: "error",
          title: `Insufficient ${asset} Balance`,
          detail: `Amount exceeds your available ${asset} balance (${formatStroopsToUsdc(availableBalance, 2)} ${asset}).`,
        });
        return false;
      }
      busyActionRef.current = "ownerTransfer";
      setBusyAction("ownerTransfer");
      setBanner(null);
      try {
        const res = await executeOwnerSacTransfer({
          kit,
          smartAccountId,
          recipientAddress: trimmedRecipient,
          amount,
          asset,
        });
        setLastTxHash(res.txHash);
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "deposit_executed",
          title:
            asset === "USDC" ? `Sent $${amount} USDC` : `Sent ${amount} XLM`,
          detail: `Sent from spendable wallet to ${shortAddress(res.recipientAddress)}.`,
          txHash: res.txHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: `Send ${asset} Complete`,
          detail:
            asset === "USDC"
              ? `Sent $${amount} USDC from your spendable wallet.`
              : `Sent ${amount} XLM from your spendable wallet ($0.00 User XLM fee).`,
          txHash: res.txHash,
        });
        return true;
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Transfer Failed",
          detail: sanitizeUiError(
            err,
            `Could not send ${asset}. Verify recipient address, wallet balance, and passkey approval.`,
            "transfer"
          ),
        });
        return false;
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, snapshot, loadSnapshot, pushEvent]
  );

  const enableSwapSessionAction = useCallback(
    async (asset: "USDC" | "XLM"): Promise<boolean> => {
      if (busyActionRef.current) return false;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Sign in with your passkey wallet once to unlock passkey-free swaps.",
        });
        return false;
      }

      busyActionRef.current = "enableSwapRule";
      setBusyAction("enableSwapRule");
      setBanner(null);
      try {
        const res = await installInstantSwapRule({
          kit,
          smartAccountId,
          sessionPublicKey: sessionSigner.publicKey,
          asset,
        });
        setLastTxHash(res.txHash);
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "dual_rules_installed",
          title: `Enabled Instant ${asset} Swaps`,
          detail: `Authorized passkey-free ${asset} swaps for this browser session.`,
          txHash: res.txHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: `Instant ${asset} Swaps Enabled`,
          detail: `You can now swap ${asset} repeatedly with zero passkey prompts.`,
          txHash: res.txHash,
        });
        return true;
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Could Not Enable Instant Swaps",
          detail: sanitizeUiError(
            err,
            `Could not authorize passkey-free ${asset} swaps right now.`,
            "policy"
          ),
        });
        return false;
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, sessionSigner.publicKey, loadSnapshot, pushEvent]
  );

  const swapAssetsAction = useCallback(
    async (
      direction: "xlm_to_usdc" | "usdc_to_xlm",
      amountDecimal: string
    ): Promise<boolean> => {
      if (busyActionRef.current) return false;
      const inAsset = direction === "xlm_to_usdc" ? "XLM" : "USDC";
      const outAsset = direction === "xlm_to_usdc" ? "USDC" : "XLM";
      if (!smartAccountId || !snapshot) {
        setBanner({
          tone: "error",
          title: "Wallet Not Ready",
          detail: "Load your wallet balances before swapping.",
        });
        return false;
      }
      if (!sessionSigner.secret) {
        setBanner({
          tone: "error",
          title: "Session Not Ready",
          detail: "Refresh the page to initialize your browser swap session.",
        });
        return false;
      }
      const parsedStroops = parseStrictPositiveStroops(amountDecimal);
      if (!parsedStroops || parsedStroops < 100_000n) {
        setBanner({
          tone: "error",
          title: "Invalid Swap Amount",
          detail:
            direction === "xlm_to_usdc"
              ? "Minimum swap amount is 0.01 XLM."
              : "Minimum swap amount is $0.01 USDC.",
        });
        return false;
      }
      const availableBalance =
        direction === "xlm_to_usdc"
          ? snapshot.xlmBalanceStroops
          : snapshot.usdcBalanceStroops;
      if (parsedStroops > availableBalance) {
        setBanner({
          tone: "error",
          title: `Insufficient ${inAsset} to Swap`,
          detail: `Swap amount exceeds your available ${inAsset} balance (${formatStroopsToUsdc(availableBalance, 2)} ${inAsset}).`,
        });
        return false;
      }

      let activeSwapRule =
        direction === "usdc_to_xlm" ? snapshot.swapUsdcRule : snapshot.swapXlmRule;
      if (!activeSwapRule && (!kit || !kit.isConnected || kit.contractId !== smartAccountId)) {
        setBanner({
          tone: "error",
          title: "Passkey Sign-In Required",
          detail: "Reconnect your passkey wallet before completing this swap.",
        });
        return false;
      }

      busyActionRef.current = "swapXlm";
      setBusyAction("swapXlm");
      setBanner(null);
      try {
        if (!activeSwapRule && kit) {
          const installed = await installInstantSwapRule({
            kit,
            smartAccountId,
            sessionPublicKey: sessionSigner.publicKey,
            asset: inAsset,
          });
          activeSwapRule = installed.rule;
        }
        if (!activeSwapRule) {
          throw new Error("Could not provision swap session authorization.");
        }

        const res = await executeSessionSwapAsset({
          smartAccountId,
          sessionSecret: sessionSigner.secret,
          direction,
          amountStroops: parsedStroops,
          swapRule: activeSwapRule,
        });
        setLastTxHash(res.deliveryTxHash);
        await loadSnapshot(smartAccountId, kit);
        const title =
          direction === "xlm_to_usdc"
            ? `Converted ${res.swappedInFormatted} XLM to $${res.swappedOutFormatted} USDC`
            : `Converted $${res.swappedInFormatted} USDC to ${res.swappedOutFormatted} XLM`;
        pushEvent({
          kind: "deposit_executed",
          title,
          detail: `Swapped via Stellar DEX with $0.00 User XLM fee.`,
          txHash: res.deliveryTxHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title,
          detail: "Your Spendable Wallet USDC and Native XLM balances have been updated.",
          txHash: res.deliveryTxHash,
        });
        return true;
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Swap Failed",
          detail: sanitizeUiError(
            err,
            `Could not convert ${inAsset} to ${outAsset} right now. Please try again.`,
            "swap"
          ),
        });
        return false;
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, snapshot, sessionSigner.publicKey, sessionSigner.secret, loadSnapshot, pushEvent]
  );

  const swapXlmToUsdcAction = useCallback(async (): Promise<boolean> => {
    const availableXlmStroops = snapshot?.xlmBalanceStroops ?? 0n;
    const xlmStr = formatStroopsToUsdc(availableXlmStroops, 7).replace(
      /\.?0+$/,
      ""
    );
    return swapAssetsAction("xlm_to_usdc", xlmStr || "0");
  }, [snapshot?.xlmBalanceStroops, swapAssetsAction]);

  const clearFailedBridgeIntentAction = useCallback(() => {
    const cleared = smartAccountId
      ? clearStaleOrFailedBridgeIntent(smartAccountId)
      : false;
    if (!cleared) {
      setBanner((current) => {
        if (
          current?.title === "Bridge Preparation Failed" ||
          current?.title === "CCTP Bridge Failed" ||
          current?.title === "Bridge Outcome Unknown"
        ) {
          return {
            tone: "info",
            title: "Ready to Send USDC",
            detail: "Cleared previous bridge error state. You can send a new transfer.",
          };
        }
        return {
          tone: "info",
          title: "Bridge Intent Not Cleared",
          detail:
            "A pending transaction hash is still awaiting confirmation; wait or reconcile before sending another transfer.",
        };
      });
      return;
    }
    setBanner({
      tone: "info",
      title: "Failed Bridge Intent Cleared",
      detail: "You can now switch modes and send a new USDC transfer.",
    });
  }, [smartAccountId]);

  const resetBridgeModeStateAction = useCallback(() => {
    if (smartAccountId) {
      clearStaleOrFailedBridgeIntent(smartAccountId);
    }
    setBanner((current) => {
      if (!current) return null;
      const bridgeTitles = new Set([
        "CCTP Bridge Failed",
        "Bridge Preparation Failed",
        "Bridge Outcome Unknown",
        "USDC Service Quote Required",
        "USDC Fee Forwarding Unavailable",
        "Insufficient Wallet USDC",
        "Invalid Bridge Amount",
        "Failed Bridge Intent Cleared",
        "Bridge Intent Not Cleared",
        "Ready to Send USDC",
      ]);
      return bridgeTitles.has(current.title) ? null : current;
    });
  }, [smartAccountId]);

  const routerBridgeAction = useCallback(
    async (params: {
      amountUsdc: string;
      recipientEvmAddress: string;
      maxCctpFeeUsdc: string;
      useFeeForwarder?: boolean;
      quote?: SignedFeeQuote & { feeForwarderConfigured?: boolean };
      stealthAnnouncement?: {
        ephemeralPubKey: string;
        viewTag: string;
        stealthAddress: string;
        recipientMainAddress?: string;
      };
    }): Promise<string | undefined> => {
      if (busyActionRef.current) return undefined;
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Connect the matching passkey wallet before authorizing a CCTP bridge.",
        });
        return undefined;
      }

      if (!snapshot) {
        setBanner({
          tone: "error",
          title: "Wallet Balance Unavailable",
          detail: "Refresh the Testnet wallet snapshot before preparing a bridge.",
        });
        return undefined;
      }

      if (params.useFeeForwarder) {
        if (!params.quote) {
          setBanner({
            tone: "error",
            title: "USDC Service Quote Required",
            detail: "Fetch an active USDC service fee quote before submitting via FeeForwarder.",
          });
          return undefined;
        }
        if (params.quote.feeForwarderConfigured === false) {
          setBanner({
            tone: "error",
            title: "USDC Fee Forwarding Unavailable",
            detail:
              "USDC fee forwarding is not active on this network yet. Switch to Direct Router in the fee panel to send via VeloceRouter.",
          });
          return undefined;
        }
      }

      let amountStroops: bigint;
      try {
        amountStroops = usdcAmountToStroops(params.amountUsdc);
      } catch (err) {
        setBanner({
          tone: "error",
          title: "Invalid Bridge Amount",
          detail: sanitizeUiError(err, "Enter a positive USDC amount.", "bridge"),
        });
        return undefined;
      }
      const requiredStroops =
        params.useFeeForwarder && params.quote
          ? BigInt(params.quote.totalUsdcStroops)
          : amountStroops;
      if (snapshot.usdcBalanceStroops < requiredStroops) {
        setBanner({
          tone: "error",
          title: "Insufficient Wallet USDC",
          detail: `Passkey Wallet has $${formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)} available (requires $${formatStroopsToUsdc(requiredStroops, 2)} USDC).`,
        });
        return undefined;
      }

      // Clean up any stale pre-flight (`created` without `txHash`) or previously failed lock before starting.
      clearUnbroadcastBridgeIntent(smartAccountId);

      setBusyAction("routerBridge");
      busyActionRef.current = "routerBridge";
      setBanner(null);
      try {
        const result =
          params.useFeeForwarder && params.quote
            ? await executeOwnerFeeForwarderBridge({
                kit,
                smartAccountId,
                quote: params.quote,
                recipientEvmAddress: params.recipientEvmAddress,
                maxCctpFeeUsdc: params.maxCctpFeeUsdc,
              })
            : await executeOwnerRouterBridge({
                kit,
                smartAccountId,
                amountUsdc: params.amountUsdc,
                recipientEvmAddress: params.recipientEvmAddress,
                maxCctpFeeUsdc: params.maxCctpFeeUsdc,
              });
        if (result.outcome.txHash) setLastTxHash(result.outcome.txHash);
        if (result.outcome.status === "pending") {
          setBanner({
            tone: "info",
            title: "Bridge Transaction Pending",
            detail: `${result.outcome.message} Keep the same bridge details and select the button again to reconcile; no new submission occurs while this intent is unresolved.`,
            txHash: result.outcome.txHash,
          });
          return undefined;
        }
        if (result.outcome.status === "unknown") {
          setBanner({
            tone: "error",
            title: "Bridge Outcome Unknown",
            detail: `${result.outcome.message} Keep the same bridge details and select the button again to reconcile; no new submission occurs while this intent is unresolved.`,
            txHash: result.outcome.txHash,
          });
          return undefined;
        }
        if (result.outcome.status === "failed") {
          setBanner({
            tone: "error",
            title: "CCTP Bridge Failed",
            detail: result.outcome.message,
            txHash: result.outcome.txHash,
          });
          return undefined;
        }
        const confirmedOutcome = result.outcome;
        if (confirmedOutcome.status !== "confirmed") return undefined;
        const nextCrossChainTx: LatestCrossChainTx = {
          txHash: confirmedOutcome.txHash,
          recipientEvmAddress: params.recipientEvmAddress,
          amountUsdc: params.amountUsdc,
          timestamp: new Date().toISOString(),
        };
        setLatestCrossChainTx(nextCrossChainTx);
        if (typeof window !== "undefined") {
          window.localStorage.setItem(
            LATEST_CROSSCHAIN_TX_KEY,
            JSON.stringify(nextCrossChainTx)
          );
        }
        const sentFormatted = Number(params.amountUsdc).toFixed(2);
        const feeFormatted = params.quote
          ? formatStroopsToUsdc(BigInt(params.quote.feeStroops), 2)
          : "0.25";
        setBanner({
          tone: "success",
          title: params.useFeeForwarder
            ? "USDC Transfer Sent (USDC Fee Paid)"
            : "USDC Transfer Sent (Free Sponsored Gas)",
          detail: params.useFeeForwarder
            ? `Sent $${sentFormatted} USDC + $${feeFormatted} service fee to Base Sepolia with $0.00 User XLM.`
            : `Sent $${sentFormatted} USDC to Base Sepolia with $0.00 User XLM.`,
          txHash: confirmedOutcome.txHash,
        });
        await runPostConfirmationTasks(confirmedOutcome, [
          () => loadSnapshot(smartAccountId, kit),
          () =>
            params.stealthAnnouncement
              ? fetch("/api/veloce/stealth-announcements", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    ephemeralPubKey: params.stealthAnnouncement.ephemeralPubKey,
                    viewTag: params.stealthAnnouncement.viewTag,
                    stealthAddress: params.stealthAnnouncement.stealthAddress,
                    burnTxHash: confirmedOutcome.txHash,
                    amountUsdc: params.amountUsdc,
                    recipientMainAddress:
                      params.stealthAnnouncement.recipientMainAddress,
                  }),
                })
              : Promise.resolve(),
          () => pushEvent({
            kind: "cctp_bridge_initiated",
            title: `Stellar Burn Confirmed: ${params.amountUsdc} USDC`,
            detail: params.stealthAnnouncement
              ? `VeloceRouter burn confirmed for one-time Base Sepolia stealth address ${params.stealthAnnouncement.stealthAddress}; announcement published.`
              : `VeloceRouter burn confirmed on Stellar Testnet for ${params.recipientEvmAddress}; Circle attestation and destination settlement are separate pending steps.`,
            txHash: confirmedOutcome.txHash,
            ledger: confirmedOutcome.ledger,
            status: "success",
          }),
        ]);
        return confirmedOutcome.txHash;
      } catch (err) {
        // Pre-flight failure or cancelled passkey prompt before broadcast: clear local pre-flight lock so retries work immediately.
        clearUnbroadcastBridgeIntent(smartAccountId);
        setBanner({
          tone: "error",
          title: "Bridge Preparation Failed",
          detail: sanitizeUiError(
            err,
            "Could not prepare or authorize the USDC transfer.",
            "bridge"
          ),
        });
        return undefined;
      } finally {
        busyActionRef.current = null;
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, snapshot, loadSnapshot, pushEvent]
  );

  const renewVaultStorageAction = useCallback(async () => {
    if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
      setBanner({
        tone: "error",
        title: "Owner Passkey Required",
        detail: "Reconnect your passkey wallet first to renew vault balance longevity.",
      });
      return;
    }
    setBusyAction("bumpTtl");
    try {
      const res = await executeOwnerBumpInstanceTtl({
        kit,
        smartAccountId,
        vaultBalanceStroops: snapshot?.vaultBalanceStroops ?? 0n,
      });
      if (res.txHash) {
        setLastTxHash(res.txHash);
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "ttl_bumped",
          title: "Renewed Vault Storage Window",
          detail: "Extended persistent vault storage duration.",
          txHash: res.txHash,
          status: "success",
        });
      }
      setBanner({
        tone: res.txHash ? "success" : "info",
        title: res.txHash ? "Storage Renewed" : "Vault Admin Protection Active",
        detail: res.txHash
          ? "Vault storage expiration was extended."
          : "Global vault maintenance requires vault administration; your personal balance renews automatically on deposit or withdrawal.",
        txHash: res.txHash,
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Storage Renewal Failed",
        detail: sanitizeUiError(
          err,
          "Could not extend vault storage longevity at this time.",
          "ttl"
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }, [kit, smartAccountId, snapshot, loadSnapshot, pushEvent]);

  const rotateSessionKeyAction = useCallback(() => {
    setSessionSigner(rotateBrowserSessionSigner());
    setBanner({
      tone: "info",
      title: "Device Key Refreshed",
      detail:
        "Generated a fresh device key. Enable a spending limit on /policy if needed.",
    });
  }, []);

  const recordActivityEvent = useCallback(
    async (evt: Omit<PublicSessionEvent, "id" | "timestamp">) => {
      pushEvent(evt);
      if (smartAccountId) {
        await recordPublicSessionEvent({
          smartAccountId,
          event: evt,
        });
      }
    },
    [pushEvent, smartAccountId]
  );

  const isOwnerConnected =
    Boolean(kit?.isConnected) && kit?.contractId === smartAccountId;

  return (
    <VeloceContext.Provider
      value={{
        relayerHealth,
        kit,
        smartAccountId,
        isOwnerConnected,
        sessionKeyMatchesPolicy,
        snapshot,
        sessionSigner,
        liveEvents,
        busyAction,
        isSyncing,
        lastSyncedAt,
        banner,
        policyProgress,
        setBanner,
        lastTxHash,
        latestCrossChainTx,
        modalOpen,
        modalTab,
        openModal,
        closeModal,
        attackResult,
        refreshSnapshot,
        inspectAccount,
        createWalletAction,
        reconnectWalletAction,
        signOutAction,
        setupPolicyAction,
        revokePolicyAction,
        sessionDepositAction,
        runSecurityCheckAction,
        ownerDepositAction,
        ownerWithdrawAction,
        ownerTransferAction,
        enableSwapSessionAction,
        swapAssetsAction,
        swapXlmToUsdcAction,
        routerBridgeAction,
        clearFailedBridgeIntentAction,
        resetBridgeModeStateAction,
        renewVaultStorageAction,
        rotateSessionKeyAction,
        recordActivityEvent,
      }}
    >
      {children}
    </VeloceContext.Provider>
  );
}

export function useVeloce(): VeloceContextValue {
  const ctx = useContext(VeloceContext);
  if (!ctx) {
    throw new Error("useVeloce must be used inside <VeloceProvider>");
  }
  return ctx;
}

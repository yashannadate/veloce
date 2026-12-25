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
import { PartialDualRuleSetupError } from "@/sdk/smartAccount";
import {
  DEFAULT_RULE_TTL_LEDGERS,
  createBrowserPasskeyWallet,
  executeNegativeAttackProof,
  executeOwnerBumpInstanceTtl,
  executeOwnerFeeForwarderBridge,
  executeOwnerRouterBridge,
  executeOwnerWithdraw,
  executeSessionAtomicDeposit,
  extractAuthErrorSummary,
  fetchRelayerHealth,
  fetchSmartAccountSnapshot,
  formatStroopsToUsdc,
  getOrCreateBrowserSessionSigner,
  installSessionDualRules,
  readLastConnectedWalletMeta,
  reconnectBrowserPasskeyWallet,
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

const DEFAULT_DEMO_ACCOUNT =
  "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";

type ErrorActionContext =
  | "deposit"
  | "bridge"
  | "policy"
  | "withdraw"
  | "wallet"
  | "security"
  | "ttl";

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
    return "Session key changed or policy not active—click Re-Authorize Policy on /policy.";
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
    return `Session authorization rejected (${summary}). Session key changed or policy not active—click Re-Authorize Policy on /policy.`;
  }
  if (
    actionContext !== "bridge" &&
    /NotInstalled|Error\(Contract,\s*#2\b\)|ContextRuleNotFound|Error\(Contract,\s*#3000\b\)/i.test(
      raw
    )
  ) {
    return "Spending policy rule is not active on-chain—click Re-Authorize Policy on /policy.";
  }
  if (
    /InsufficientBalance|resulting balance|balance is not sufficient|Error\(Contract,\s*#10\b\)|insufficient.*balance/i.test(
      raw
    )
  ) {
    return "Insufficient USDC balance in your Passkey Wallet for this deposit.";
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
  modalOpen: boolean;
  modalTab: VeloceTabKey;
  openModal: (tab?: VeloceTabKey) => void;
  closeModal: () => void;
  attackResult: AttackOutcome | null;
  refreshSnapshot: (targetId?: string) => Promise<void>;
  inspectAccount: (targetId: string) => Promise<void>;
  createWalletAction: () => Promise<void>;
  reconnectWalletAction: () => Promise<void>;
  setupPolicyAction: (capUsdc: string, ttlLedgers?: number) => Promise<void>;
  revokePolicyAction: () => Promise<void>;
  sessionDepositAction: (amountUsdc: string) => Promise<void>;
  runSecurityCheckAction: (
    kind: "wrong_recipient" | "approve_bypass"
  ) => Promise<void>;
  ownerWithdrawAction: (amountUsdc: string) => Promise<void>;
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
    };
  }) => Promise<string | undefined>;
  clearFailedBridgeIntentAction: () => void;
  resetBridgeModeStateAction: () => void;
  renewVaultStorageAction: () => Promise<void>;
  rotateSessionKeyAction: () => void;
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
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<VeloceTabKey>("passkey");
  const [attackResult, setAttackResult] = useState<AttackOutcome | null>(null);

  const isSyncingRef = useRef(false);
  const busyActionRef = useRef<string | null>(null);
  const kitRef = useRef<SmartAccountKit | null>(null);
  const sessionPubRef = useRef<string>("");

  useEffect(() => {
    busyActionRef.current = busyAction;
  }, [busyAction]);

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
        if (hasMatchingPublicEvent(prev, next)) {
          return prev;
        }
        return [next, ...prev].slice(0, 40);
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
        try {
          const res = await fetch(
            `/api/veloce/session?smartAccountId=${encodeURIComponent(targetId)}`,
            { cache: "no-store" }
          );
          const json = (await res.json()) as {
            success?: boolean;
            data?: { sessions?: Array<{ events?: PublicSessionEvent[] }> };
          };
          const serverEvents = json.data?.sessions?.[0]?.events;
          if (Array.isArray(serverEvents) && serverEvents.length > 0) {
            setLiveEvents(serverEvents);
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
    void Promise.resolve().then(() => {
      if (!active) return;
      const signer = getOrCreateBrowserSessionSigner();
      sessionPubRef.current = signer.publicKey;
      setSessionSigner(signer);
      const saved = readLastConnectedWalletMeta();
      const initialAccount = saved?.smartAccountId || DEFAULT_DEMO_ACCOUNT;
      setSmartAccountId(initialAccount);
      void loadSnapshot(initialAccount, null);
    });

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
        title: "Passkey Wallet Ready",
        detail:
          "Your biometric wallet is deployed. Next, configure a spending policy to enable automated deposits.",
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
      setBusyAction(null);
    }
  }, [loadSnapshot, pushEvent]);

  const reconnectWalletAction = useCallback(async () => {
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
        title: "Wallet Reconnected",
        detail: "Owner passkey controls are active in this browser session.",
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Reconnect Failed",
        detail: sanitizeUiError(
          err,
          "Could not reconnect your passkey wallet in this browser."
        ),
      });
    } finally {
      setBusyAction(null);
    }
  }, [loadSnapshot, pushEvent]);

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
      setBusyAction("setupDualRules");
      busyActionRef.current = "setupDualRules";
      setBanner(null);
      setPolicyProgress({
        kind: "setup",
        currentStep: 1,
        totalSteps: 2,
        phase: "awaiting_passkey",
        stepTitle: "Step 1 of 2: Approve Spending Cap Rule",
        stepDescription:
          "Confirm with your passkey to lock your cumulative USDC limit and transfers-only policy on-chain.",
      });
      try {
        const res = await installSessionDualRules({
          kit,
          smartAccountId,
          sessionPublicKey: sessionSigner.publicKey,
          maxCapUsdc: capUsdc,
          ttlLedgers,
          onProgress: ({ step, totalSteps, phase }) => {
            setPolicyProgress({
              kind: "setup",
              currentStep: step,
              totalSteps,
              phase,
              stepTitle:
                step === 1
                  ? "Step 1 of 2: Approve Spending Cap Rule"
                  : "Step 2 of 2: Pair Protected Vault Access",
              stepDescription:
                step === 1
                  ? phase === "awaiting_passkey"
                    ? "Confirm with your passkey to lock your cumulative USDC limit and transfers-only policy on-chain."
                    : "Confirming your spending cap rule on Stellar Testnet before Step 2..."
                  : phase === "awaiting_passkey"
                    ? "First confirmation succeeded. Confirm once more with your passkey to pair your Protected Vault so automated deposits work."
                    : "Activating your Protected Vault rule on Stellar Testnet...",
            });
          },
        });
        setLastTxHash(res.vaultRuleTxHash);
        await loadSnapshot(
          smartAccountId,
          kit,
          res.usdcRuleId,
          res.vaultRuleId
        );
        pushEvent({
          kind: "dual_rules_installed",
          title: `Authorized $${capUsdc} USDC Policy`,
          detail: "Spending cap, vault lock, and expiration active on-chain.",
          txHash: res.vaultRuleTxHash,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: "Spending Policy Activated",
          detail: `Automated deposits are now capped at $${capUsdc} USDC.`,
          txHash: res.vaultRuleTxHash,
        });
      } catch (err) {
        if (err instanceof PartialDualRuleSetupError) {
          await loadSnapshot(smartAccountId, kit, err.usdcRuleId);
          setBanner({
            tone: "error",
            title: "Partial Policy Setup",
            detail:
              "Spending policy rule installed, but the paired vault rule did not finish. Refresh or revoke before retrying.",
            txHash: err.usdcRuleTxHash,
          });
        } else {
          setBanner({
            tone: "error",
            title: "Policy Authorization Failed",
            detail: sanitizeUiError(
              err,
              "Could not activate spending policy. Verify passkey approval and gas sponsor status.",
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
        detail: "Reconnect your passkey wallet to revoke active session access.",
      });
      return;
    }
    const knownCount = [snapshot?.usdcRule?.id, snapshot?.vaultRule?.id].filter(
      (id): id is number => typeof id === "number"
    ).length;
    const initialTotal = knownCount === 1 ? 1 : 2;

    setBusyAction("revokeRules");
    busyActionRef.current = "revokeRules";
    setBanner(null);
    setPolicyProgress({
      kind: "revoke",
      currentStep: 1,
      totalSteps: initialTotal,
      phase: "awaiting_passkey",
      stepTitle:
        initialTotal === 1
          ? "Confirm Passkey to Revoke Access"
          : "Step 1 of 2: Disable Spending Rule",
      stepDescription:
        initialTotal === 1
          ? "Confirm with your passkey to remove the remaining session permission on-chain."
          : "Confirm with your passkey to disable session USDC spending immediately (followed by clearing vault access).",
    });
    try {
      const res = await revokeSessionDualRules({
        kit,
        smartAccountId,
        usdcRuleId: snapshot?.usdcRule?.id,
        vaultRuleId: snapshot?.vaultRule?.id,
        sessionPublicKey: sessionSigner.publicKey,
        onProgress: ({ step, totalSteps, phase }) => {
          setPolicyProgress({
            kind: "revoke",
            currentStep: step,
            totalSteps,
            phase,
            stepTitle:
              totalSteps === 1
                ? "Confirm Passkey to Revoke Access"
                : `Step ${step} of ${totalSteps}: ${
                    step === 1
                      ? "Disable Spending Rule"
                      : "Clear Vault Execution Rule"
                  }`,
            stepDescription:
              totalSteps === 1
                ? phase === "awaiting_passkey"
                  ? "Confirm with your passkey to remove the remaining session permission on-chain."
                  : "Confirming revocation on Stellar Testnet..."
                : step === 1
                  ? phase === "awaiting_passkey"
                    ? "Confirm with your passkey to disable session USDC spending immediately."
                    : "Disabling spending rule on Stellar Testnet before Step 2..."
                  : phase === "awaiting_passkey"
                    ? "First rule removed. Confirm once more with your passkey to finish clearing vault permissions."
                    : "Finalizing full session revocation on Stellar Testnet...",
          });
        },
      });
      if (res.txHashes[0]) setLastTxHash(res.txHashes[0]);
      await loadSnapshot(smartAccountId, kit);
      pushEvent({
        kind: "rules_revoked",
        title: "Session Access Revoked",
        detail: "Owner passkey disabled automated transfers on-chain.",
        txHash: res.txHashes[0],
        status: "success",
      });
      setBanner({
        tone: "success",
        title: "Session Access Revoked",
        detail: "Automated session signers can no longer move funds.",
        txHash: res.txHashes[0],
      });
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Revocation Failed",
        detail: sanitizeUiError(
          err,
          "Could not revoke active session access. Please retry passkey confirmation."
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
      snapshot?.vaultRule &&
      snapshot.policyConfig.installed &&
      sessionSigner.secret &&
      ruleMatchesSessionPublicKey(snapshot.usdcRule, sessionSigner.publicKey) &&
      ruleMatchesSessionPublicKey(snapshot.vaultRule, sessionSigner.publicKey)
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
          title: "Active Policy Required",
          detail:
            "Session key changed or policy not active—click Re-Authorize Policy on /policy.",
        });
        return;
      }
      if (!sessionKeyMatchesPolicy) {
        setBanner({
          tone: "error",
          title: "Session Key Mismatch",
          detail:
            "Session key changed or policy not active—click Re-Authorize Policy on /policy.",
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

  const ownerWithdrawAction = useCallback(
    async (amountUsdc: string) => {
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Withdrawals require your biometric passkey approval. Reconnect your wallet first.",
        });
        return;
      }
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
          title: `Withdrew $${amountUsdc} USDC`,
          detail: "Funds returned to your primary passkey wallet.",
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
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, loadSnapshot, pushEvent]
  );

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
              ? fetch("/api/veloce/session", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    action: "publish_stealth_announcement",
                    ephemeralPubKey: params.stealthAnnouncement.ephemeralPubKey,
                    viewTag: params.stealthAnnouncement.viewTag,
                    stealthAddress: params.stealthAnnouncement.stealthAddress,
                    burnTxHash: confirmedOutcome.txHash,
                    amountUsdc: params.amountUsdc,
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
      title: "Session Credential Rotated",
      detail:
        "Generated a fresh browser session key. Authorize a policy if you want this new session key active on-chain.",
    });
  }, []);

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
        modalOpen,
        modalTab,
        openModal,
        closeModal,
        attackResult,
        refreshSnapshot,
        inspectAccount,
        createWalletAction,
        reconnectWalletAction,
        setupPolicyAction,
        revokePolicyAction,
        sessionDepositAction,
        runSecurityCheckAction,
        ownerWithdrawAction,
        routerBridgeAction,
        clearFailedBridgeIntentAction,
        resetBridgeModeStateAction,
        renewVaultStorageAction,
        rotateSessionKeyAction,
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

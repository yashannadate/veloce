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
  executeOwnerRouterBridge,
  executeOwnerWithdraw,
  executeSessionAtomicDeposit,
  fetchRelayerHealth,
  fetchSmartAccountSnapshot,
  formatStroopsToUsdc,
  getOrCreateBrowserSessionSigner,
  installSessionDualRules,
  readLastConnectedWalletMeta,
  reconnectBrowserPasskeyWallet,
  revokeSessionDualRules,
  rotateBrowserSessionSigner,
  usdcAmountToStroops,
  type BrowserSessionSignerState,
  type RelayerHealthStatus,
  type SmartAccountSnapshot,
} from "@/lib/orchestrator";
import type { PublicSessionEvent } from "@/lib/db";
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

function sanitizeUiError(
  err: unknown,
  fallback: string,
  actionContext?: ErrorActionContext
): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (!raw) return fallback;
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
  if (/PolicyExpired|Error\(Contract,\s*#13\b\)|Session expired \(/i.test(raw)) {
    return "Your spending policy window has expired. Authorize a fresh policy to continue.";
  }
  if (/InsufficientBalance|resulting balance|insufficient.*balance/i.test(raw)) {
    return "Insufficient USDC balance for this operation.";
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
  // Never surface raw C.../G.../S... addresses, XDR, or HostError traces in the UI.
  if (
    /\b[CGS][A-Z2-7]{20,}\b/.test(raw) ||
    /HostError|Error\(|trapped|XDR|stack/i.test(raw)
  ) {
    return fallback;
  }
  return raw.length > 160 ? fallback : raw;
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

interface VeloceContextValue {
  relayerHealth: RelayerHealthStatus | null;
  kit: SmartAccountKit | null;
  smartAccountId: string;
  isOwnerConnected: boolean;
  snapshot: SmartAccountSnapshot | null;
  sessionSigner: BrowserSessionSignerState;
  liveEvents: PublicSessionEvent[];
  busyAction: string | null;
  isSyncing: boolean;
  lastSyncedAt: string | null;
  banner: ActionBanner | null;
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
  }) => Promise<void>;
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
  const [lastTxHash, setLastTxHash] = useState<string | undefined>(undefined);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<VeloceTabKey>("passkey");
  const [attackResult, setAttackResult] = useState<AttackOutcome | null>(null);

  const isSyncingRef = useRef(false);
  const busyActionRef = useRef<string | null>(null);
  const kitRef = useRef<SmartAccountKit | null>(null);

  useEffect(() => {
    busyActionRef.current = busyAction;
  }, [busyAction]);

  useEffect(() => {
    kitRef.current = kit;
  }, [kit]);

  const pushEvent = useCallback(
    (evt: Omit<PublicSessionEvent, "id" | "timestamp">) => {
      const next: PublicSessionEvent = {
        ...evt,
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        timestamp: new Date().toISOString(),
      };
      setLiveEvents((prev) => [next, ...prev].slice(0, 40));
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
          });
          setSnapshot(snap);
          setLastSyncedAt(new Date().toISOString());
        } catch {
          // Non-fatal fallback when Testnet RPC snapshot read is temporarily unavailable.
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
      setSessionSigner(getOrCreateBrowserSessionSigner());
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
      setBanner(null);
      try {
        const res = await installSessionDualRules({
          kit,
          smartAccountId,
          sessionPublicKey: sessionSigner.publicKey,
          maxCapUsdc: capUsdc,
          ttlLedgers,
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
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, sessionSigner.publicKey, loadSnapshot, pushEvent]
  );

  const revokePolicyAction = useCallback(async () => {
    if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
      setBanner({
        tone: "error",
        title: "Passkey Authorization Required",
        detail: "Reconnect your passkey wallet to revoke active session access.",
      });
      return;
    }
    setBusyAction("revokeRules");
    setBanner(null);
    try {
      const res = await revokeSessionDualRules({
        kit,
        smartAccountId,
        usdcRuleId: snapshot?.usdcRule?.id,
        vaultRuleId: snapshot?.vaultRule?.id,
        sessionPublicKey: sessionSigner.publicKey,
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
      setBusyAction(null);
    }
  }, [kit, smartAccountId, snapshot, sessionSigner.publicKey, loadSnapshot, pushEvent]);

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
            "Authorize a spending policy first before executing automated deposits.",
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
            "Could not complete automated deposit. Verify USDC balance and active policy cap.",
            "deposit"
          ),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [smartAccountId, snapshot, sessionSigner.secret, kit, loadSnapshot, pushEvent]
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
            "Could not complete owner withdrawal. Verify vault balance and passkey confirmation."
          ),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [kit, smartAccountId, loadSnapshot, pushEvent]
  );

  const routerBridgeAction = useCallback(
    async (params: {
      amountUsdc: string;
      recipientEvmAddress: string;
      maxCctpFeeUsdc: string;
    }) => {
      if (!kit || !kit.isConnected || kit.contractId !== smartAccountId) {
        setBanner({
          tone: "error",
          title: "Owner Passkey Required",
          detail:
            "Connect the matching passkey wallet before authorizing a CCTP bridge.",
        });
        return;
      }

      if (!snapshot) {
        setBanner({
          tone: "error",
          title: "Wallet Balance Unavailable",
          detail: "Refresh the Testnet wallet snapshot before preparing a bridge.",
        });
        return;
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
        return;
      }
      if (snapshot.usdcBalanceStroops < amountStroops) {
        setBanner({
          tone: "error",
          title: "Insufficient Wallet USDC",
          detail: `Passkey Wallet has ${formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)} available for this bridge.`,
        });
        return;
      }

      setBusyAction("routerBridge");
      setBanner(null);
      try {
        const result = await executeOwnerRouterBridge({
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
            detail: `${result.outcome.message} Do not retry this bridge while its outcome is unresolved.`,
            txHash: result.outcome.txHash,
          });
          return;
        }
        if (result.outcome.status === "unknown") {
          setBanner({
            tone: "error",
            title: "Bridge Outcome Unknown",
            detail: `${result.outcome.message} Do not retry until this transaction is reconciled.`,
            txHash: result.outcome.txHash,
          });
          return;
        }
        if (result.outcome.status === "failed") {
          setBanner({
            tone: "error",
            title: "CCTP Bridge Failed",
            detail: result.outcome.message,
            txHash: result.outcome.txHash,
          });
          return;
        }
        await loadSnapshot(smartAccountId, kit);
        pushEvent({
          kind: "cctp_bridge_initiated",
          title: `Stellar to Base Sepolia: ${params.amountUsdc} USDC`,
          detail: `Passkey-authorized VeloceRouter call accepted for ${params.recipientEvmAddress}.`,
          txHash: result.outcome.txHash,
          ledger: result.outcome.ledger,
          status: "success",
        });
        setBanner({
          tone: "success",
          title: "CCTP Bridge Initiated",
          detail:
            "VeloceRouter accepted the Stellar Testnet burn request. Track Circle attestation before destination settlement.",
          txHash: result.outcome.txHash,
        });
      } catch (err) {
        setBanner({
          tone: "error",
          title: "CCTP Bridge Failed",
          detail: sanitizeUiError(
            err,
            "Could not prepare or submit the passkey-authorized VeloceRouter call.",
            "bridge"
          ),
        });
      } finally {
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
        snapshot,
        sessionSigner,
        liveEvents,
        busyAction,
        isSyncing,
        lastSyncedAt,
        banner,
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

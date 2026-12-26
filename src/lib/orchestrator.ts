import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  contract,
  hash,
  nativeToScVal,
  rpc as StellarRpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Api as RpcApi } from "@stellar/stellar-sdk/rpc";
import {
  Ed25519Signer,
  SmartAccountKit,
  createCallContractContext,
  createEd25519Signer,
  signAuthEntryWithSigners,
  type ContextRule,
} from "smart-account-kit";
import {
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_RECIPIENT_POLICY_ID,
  DEFAULT_RULE_TTL_LEDGERS,
  DEFAULT_TESTNET_ED25519_VERIFIER,
  DEFAULT_TESTNET_USDC_SAC,
  createVeloceKit,
  createWallet,
  getVeloceEnvConfig,
  listAllSmartAccountRules,
  resolveUsdcPolicyRuleId,
  revokeExecutorRule,
  setupExecutorDualRules,
  submitUsdcPolicyRule,
} from "@/sdk/smartAccount";
import {
  DEFAULT_TESTNET_ROUTER_ADMIN,
  DEFAULT_TESTNET_TOKEN_MESSENGER_MINTER,
  DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH,
  VeloceRouterService,
  prepareAndAuthorizeRouterBridge,
  type PreparedRouterBridge,
} from "@/lib/veloceRouter";
import {
  buildFeeForwarderBridgeHostFunction,
  parseBridgeUsdcStroops,
  prepareAndAuthorizeFeeForwarderBridge,
  type SignedFeeQuote,
} from "@/lib/feeForwarder";
import {
  submitFuncAuthViaRelay,
  submitFuncAuthViaRelayWithOutcome,
  reconcileRouterBridgeIntent,
  runPostConfirmationTasks,
  startNewBridgeIntent,
  reconcileRelayTransaction,
  type RelaySubmissionOutcome,
} from "@/lib/relayClient";
import type { PublicSessionEvent } from "@/lib/db";
import { assertSessionDepositAuthorizationTree, verifyNegativeAttackSubmission } from "@/lib/authorizationValidation";

const READ_ONLY_SOURCE_G =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const SESSION_SIGNER_STORAGE_KEY = "veloce:browser-session-signer:v1";
const LAST_WALLET_STORAGE_KEY = "veloce:last-smart-account:v1";
const PASSKEY_SESSION_STORAGE_KEY = "veloce:passkey-session:v1";
const ATTACK_FEE_SOURCE_STORAGE_KEY = "veloce:attack-ephemeral-g:v1";
const ATTACK_TX_RESOURCE_FEE = "10000000";

export interface VerifiedTestnetProof {
  step: number;
  label: string;
  txHash: string;
  status: "SUCCESS" | "FAILED_BLOCKED";
  ledger?: number;
  summary: string;
}

/**
 * All 8 verified Phase 1-2 Stellar Testnet transactions on deployed v2 contracts
 * (SmartAccount: CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY).
 */
export const VERIFIED_TESTNET_PROOFS: VerifiedTestnetProof[] = [
  {
    step: 1,
    label: "Smart Account Deploy (stellar-accounts v0.7.3)",
    txHash: "1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122",
    status: "SUCCESS",
    summary:
      "Deployed P-256 passkey smart account CDZVZSUALL... on Stellar Testnet with 0 user XLM.",
  },
  {
    step: 2,
    label: "Install USDC RecipientCapPolicy Rule (#1, 100 USDC cap)",
    txHash: "bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e",
    status: "SUCCESS",
    summary:
      "Attached CallContract(USDC_SAC) rule veloce-usdc-cap bound to DemoVault, max_cap=1000000000, valid_until=6387084.",
  },
  {
    step: 3,
    label: "Install DemoVault Execution Rule (#2)",
    txHash: "e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa",
    status: "SUCCESS",
    summary:
      "Attached paired CallContract(DemoVault) rule veloce-vault-exec matching session signer & valid_until=6387084.",
  },
  {
    step: 4,
    label: "Authorized Session Deposit (2.0 USDC -> DemoVault)",
    txHash: "863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10",
    status: "SUCCESS",
    ledger: 6370609,
    summary:
      "Atomic DemoVault::deposit -> nested USDC::transfer signed only by Ed25519 session key (contextRuleIds=[2,1]); spent=20000000.",
  },
  {
    step: 5,
    label: "Negative Proof: Wrong Recipient (USDC::transfer -> attacker)",
    txHash: "069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598",
    status: "FAILED_BLOCKED",
    ledger: 6370614,
    summary:
      "On-chain rejection HostError: Error(Auth, InvalidAction) via RecipientCapPolicy (#11 WrongRecipient); balances & spent unchanged.",
  },
  {
    step: 6,
    label: "Negative Proof: approve() Bypass Attempt",
    txHash: "2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326",
    status: "FAILED_BLOCKED",
    ledger: 6370615,
    summary:
      "On-chain rejection HostError: Error(Auth, InvalidAction) via RecipientCapPolicy (#8 InvalidFunction); balances & spent unchanged.",
  },
  {
    step: 7,
    label: "Owner Passkey Revocation - Rule #1 (USDC + RecipientCapPolicy)",
    txHash: "8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d",
    status: "SUCCESS",
    ledger: 6370621,
    summary:
      "Owner passkey removed rule #1 and uninstalled RecipientCapPolicy config (get_config now returns Error #2).",
  },
  {
    step: 8,
    label: "Owner Passkey Revocation - Rule #2 (DemoVault Execution)",
    txHash: "1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e",
    status: "SUCCESS",
    ledger: 6370623,
    summary:
      "Owner passkey removed paired DemoVault rule #2 (both rules return Error #3000).",
  },
];

export interface RelayerHealthStatus {
  ok: boolean;
  network: string;
  mode: "openzeppelin-channels" | "testnet-rpc-fallback" | "unconfigured";
  elevatedResourceFeeCapStroops: string;
}

export interface BrowserSessionSignerState {
  publicKey: string;
  secret: string;
}

export interface PolicyConfigSnapshot {
  installed: boolean;
  usdcToken?: string;
  vault?: string;
  maxCapStroops: bigint;
  spentStroops: bigint;
  expiryLedger?: number;
  errorText?: string;
}

export interface SmartAccountSnapshot {
  smartAccountId: string;
  latestLedger: number;
  usdcBalanceStroops: bigint;
  xlmBalanceStroops: bigint;
  vaultBalanceStroops: bigint;
  vaultAdmin: string;
  rules: ContextRule[];
  usdcRule?: ContextRule;
  vaultRule?: ContextRule;
  swapUsdcRule?: ContextRule;
  swapXlmRule?: ContextRule;
  policyConfig: PolicyConfigSnapshot;
  policyBadgeStatus: "ACTIVE" | "PARTIAL" | "REVOKED";
}

export function stellarExpertTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export function stellarExpertContractUrl(contractId: string): string {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}

export function formatStroopsToUsdc(stroops: bigint, decimals = 2): string {
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0");
  const trimmedFrac = frac.slice(0, decimals);
  return `${negative ? "-" : ""}${whole.toString()}${decimals > 0 ? `.${trimmedFrac}` : ""}`;
}

export function usdcAmountToStroops(input: string): bigint {
  const cleaned = input.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(cleaned)) {
    throw new Error("Enter a valid positive USDC amount (up to 7 decimal places).");
  }
  const [whole, frac = ""] = cleaned.split(".");
  const stroops = BigInt(`${whole}${frac.padEnd(7, "0")}`);
  if (stroops <= 0n) {
    throw new Error("Amount must be greater than zero.");
  }
  return stroops;
}

export function shortAddress(address: string, head = 6, tail = 6): string {
  if (address.length <= head + tail + 3) {
    return address;
  }
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

export function extractAuthErrorSummary(rawError: string): string {
  const hostMatch = /HostError:\s*Error\(([^)]+)\)/.exec(rawError);
  if (hostMatch) {
    return `Error(${hostMatch[1]})`;
  }
  if (/WrongRecipient|#11\b/i.test(rawError)) {
    return "Error(Contract, #11 / WrongRecipient)";
  }
  if (/InvalidFunction|#8\b/i.test(rawError)) {
    return "Error(Contract, #8 / InvalidFunction)";
  }
  if (/InvalidArguments|#9\b/i.test(rawError)) {
    return "Error(Contract, #9 / InvalidArguments)";
  }
  return rawError.slice(0, 140);
}

export async function fetchRelayerHealth(): Promise<RelayerHealthStatus> {
  const res = await fetch("/api/veloce/relay", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Relayer health check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as RelayerHealthStatus;
}

export function getOrCreateBrowserSessionSigner(): BrowserSessionSignerState {
  if (typeof window === "undefined") {
    const kp = Keypair.random();
    return { publicKey: kp.publicKey(), secret: kp.secret() };
  }
  const existingRaw = window.sessionStorage.getItem(SESSION_SIGNER_STORAGE_KEY);
  if (existingRaw) {
    try {
      const parsed = JSON.parse(existingRaw) as Partial<BrowserSessionSignerState>;
      if (
        typeof parsed.secret === "string" &&
        StrKey.isValidEd25519SecretSeed(parsed.secret)
      ) {
        const kp = Keypair.fromSecret(parsed.secret);
        return { publicKey: kp.publicKey(), secret: kp.secret() };
      }
    } catch {
      // Regenerate clean keypair below if malformed.
    }
  }
  const kp = Keypair.random();
  const next = { publicKey: kp.publicKey(), secret: kp.secret() };
  window.sessionStorage.setItem(SESSION_SIGNER_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function rotateBrowserSessionSigner(): BrowserSessionSignerState {
  const kp = Keypair.random();
  const next = { publicKey: kp.publicKey(), secret: kp.secret() };
  if (typeof window !== "undefined") {
    window.sessionStorage.setItem(SESSION_SIGNER_STORAGE_KEY, JSON.stringify(next));
  }
  return next;
}

export interface PersistedPasskeySession {
  smartAccountId: string;
  contractAddress: string;
  credentialId?: string;
  publicKey?: string;
}

function uint8ArrayToHex(bytes?: Uint8Array): string | undefined {
  if (!bytes || bytes.length === 0) return undefined;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function saveLastConnectedWalletMeta(meta: {
  smartAccountId: string;
  credentialId?: string;
  publicKey?: string;
}): void {
  if (typeof window === "undefined") return;
  const session: PersistedPasskeySession = {
    smartAccountId: meta.smartAccountId,
    contractAddress: meta.smartAccountId,
    credentialId: meta.credentialId,
    publicKey: meta.publicKey,
  };
  window.localStorage.setItem(
    PASSKEY_SESSION_STORAGE_KEY,
    JSON.stringify(session)
  );
  window.localStorage.setItem(LAST_WALLET_STORAGE_KEY, JSON.stringify(session));
}

export function readLastConnectedWalletMeta():
  | PersistedPasskeySession
  | undefined {
  if (typeof window === "undefined") return undefined;
  const raw =
    window.localStorage.getItem(PASSKEY_SESSION_STORAGE_KEY) ||
    window.localStorage.getItem(LAST_WALLET_STORAGE_KEY);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as {
      smartAccountId?: unknown;
      contractAddress?: unknown;
      credentialId?: unknown;
      publicKey?: unknown;
    };
    const contract =
      typeof parsed.contractAddress === "string" &&
      StrKey.isValidContract(parsed.contractAddress)
        ? parsed.contractAddress
        : typeof parsed.smartAccountId === "string" &&
            StrKey.isValidContract(parsed.smartAccountId)
          ? parsed.smartAccountId
          : undefined;
    if (contract) {
      return {
        smartAccountId: contract,
        contractAddress: contract,
        credentialId:
          typeof parsed.credentialId === "string"
            ? parsed.credentialId
            : undefined,
        publicKey:
          typeof parsed.publicKey === "string" ? parsed.publicKey : undefined,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function clearLastConnectedWalletMeta(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(PASSKEY_SESSION_STORAGE_KEY);
  window.localStorage.removeItem(LAST_WALLET_STORAGE_KEY);
}

export async function recordPublicSessionEvent(payload: {
  smartAccountId: string;
  credentialId?: string;
  sessionPublicKey?: string;
  usdcRuleId?: number;
  vaultRuleId?: number;
  maxCapStroops?: string;
  expiryLedger?: number;
  policyStatus?: "active" | "partial" | "revoked" | "unconfigured";
  cctpBurnTxHash?: string;
  cctpSourceDomain?: number;
  sepAnchorDomain?: string;
  event?: Omit<PublicSessionEvent, "id" | "timestamp">;
}): Promise<void> {
  try {
    const response = await fetch("/api/veloce/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      console.warn("Veloce session event persistence failed", { status: response.status });
    }
  } catch {
    // Non-blocking audit log persistence; report only generic diagnostics.
    console.warn("Veloce session event persistence request failed");
  }
}

export async function createBrowserPasskeyWallet(params: {
  userName?: string;
  nickname?: string;
}): Promise<{
  kit: SmartAccountKit;
  smartAccountId: string;
  credentialId: string;
  deployTxHash?: string;
}> {
  const kit = createVeloceKit();
  const userLabel =
    params.userName?.trim() ||
    `veloce-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}@veloce.app`;

  const result = await createWallet(kit, {
    appName: "Veloce",
    userName: userLabel,
    nickname: params.nickname?.trim() || "Veloce Passkey",
    autoFund: false,
  });

  if (!result.contractId) {
    throw new Error("SmartAccount deployment succeeded without returning a contractId.");
  }

  // Ensure kit is cleanly connected to the new C... contract.
  await kit.connectWallet({
    contractId: result.contractId,
    credentialId: result.credentialId,
  });

  const deployTxHash =
    result.submitResult && result.submitResult.success
      ? result.submitResult.hash
      : undefined;
  const publicKeyHex = uint8ArrayToHex(result.publicKey);

  saveLastConnectedWalletMeta({
    smartAccountId: result.contractId,
    credentialId: result.credentialId,
    publicKey: publicKeyHex,
  });

  await recordPublicSessionEvent({
    smartAccountId: result.contractId,
    credentialId: result.credentialId,
    policyStatus: "unconfigured",
    event: {
      kind: "wallet_created",
      title: "Created WebAuthn Passkey Smart Account",
      detail: `Deployed C... smart account ${shortAddress(result.contractId)} with 0 XLM gas sponsorship.`,
      txHash: deployTxHash,
      status: "success",
    },
  });

  return {
    kit,
    smartAccountId: result.contractId,
    credentialId: result.credentialId,
    deployTxHash,
  };
}

export async function reconnectBrowserPasskeyWallet(params?: {
  contractId?: string;
  credentialId?: string;
  fresh?: boolean;
}): Promise<{
  kit: SmartAccountKit;
  smartAccountId: string;
  credentialId?: string;
}> {
  const kit = createVeloceKit();
  const saved = readLastConnectedWalletMeta();
  const targetContract =
    params?.contractId?.trim() || saved?.smartAccountId || undefined;
  const targetCred =
    params?.credentialId?.trim() || saved?.credentialId || undefined;

  const connected = await kit.connectWallet(
    params?.fresh
      ? { fresh: true }
      : targetContract && targetCred
        ? { contractId: targetContract, credentialId: targetCred, prompt: true }
        : { prompt: true }
  );

  if (!connected?.contractId) {
    throw new Error(
      "No WebAuthn passkey session found in this browser. Create a passkey wallet first or enter a known C... contract ID."
    );
  }

  const credRecord = connected.credentialId
    ? (await kit.credentials.getForWallet().catch(() => [])).find(
        (c) => c.credentialId === connected.credentialId
      ) ?? null
    : null;
  const publicKeyHex =
    uint8ArrayToHex(credRecord?.publicKey) ?? saved?.publicKey;

  saveLastConnectedWalletMeta({
    smartAccountId: connected.contractId,
    credentialId: connected.credentialId,
    publicKey: publicKeyHex,
  });

  await recordPublicSessionEvent({
    smartAccountId: connected.contractId,
    credentialId: connected.credentialId,
    event: {
      kind: "wallet_reconnected",
      title: "Reconnected Smart Account via Passkey",
      detail: `Restored connection to ${shortAddress(connected.contractId)}.`,
      status: "info",
    },
  });

  return {
    kit,
    smartAccountId: connected.contractId,
    credentialId: connected.credentialId,
  };
}

export async function restoreBrowserPasskeyWallet(): Promise<{
  kit: SmartAccountKit;
  smartAccountId: string;
  credentialId?: string;
} | null> {
  const saved = readLastConnectedWalletMeta();
  if (!saved) return null;
  const kit = createVeloceKit();
  try {
    const connected = await kit.connectWallet();
    if (connected?.contractId) {
      const credRecord = connected.credentialId
        ? (await kit.credentials.getForWallet().catch(() => [])).find(
            (c) => c.credentialId === connected.credentialId
          ) ?? null
        : null;
      const publicKeyHex =
        uint8ArrayToHex(credRecord?.publicKey) ?? saved.publicKey;
      saveLastConnectedWalletMeta({
        smartAccountId: connected.contractId,
        credentialId: connected.credentialId,
        publicKey: publicKeyHex,
      });
      return {
        kit,
        smartAccountId: connected.contractId,
        credentialId: connected.credentialId,
      };
    }
  } catch {
    // Silent session restore is best-effort; caller falls back cleanly.
  }
  return null;
}

export async function disconnectBrowserPasskeyWallet(
  kit?: SmartAccountKit | null
): Promise<void> {
  clearLastConnectedWalletMeta();
  if (kit) {
    try {
      await kit.disconnect();
    } catch {
      // Ignore disconnect errors when wiping client session state.
    }
  }
}

async function simulateReadContractCall(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): Promise<{
  ok: true;
  retval?: xdr.ScVal;
  readOnlyKeys: xdr.LedgerKey[];
} | { ok: false; errorText: string }> {
  const c = new Contract(contractId);
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(c.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim)) {
    return { ok: false, errorText: sim.error };
  }
  return {
    ok: true,
    retval: sim.result?.retval,
    readOnlyKeys: sim.transactionData.getFootprint().readOnly,
  };
}

async function readRulesViaRawRpc(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  smartAccountId: string
): Promise<ContextRule[]> {
  const instance = await rpc.getContractData(
    smartAccountId,
    xdr.ScVal.scvLedgerKeyContractInstance()
  );
  if (instance.val.type !== "contractData") return [];
  const val = instance.val.contractData.val;
  if (val.type !== "scvContractInstance") return [];

  let nextId = 0;
  for (const entry of val.instance.storage ?? []) {
    const keyNative = scValToNative(entry.key) as unknown;
    const isNext =
      keyNative === "NextId" ||
      (Array.isArray(keyNative) && keyNative[0] === "NextId");
    if (isNext) {
      const n = scValToNative(entry.val) as unknown;
      if (typeof n === "number" && Number.isInteger(n) && n >= 0) {
        nextId = n;
      }
      break;
    }
  }

  const rules: ContextRule[] = [];
  for (let id = 0; id < nextId; id += 1) {
    const res = await simulateReadContractCall(
      rpc,
      networkPassphrase,
      smartAccountId,
      "get_context_rule",
      [nativeToScVal(id, { type: "u32" })]
    );
    if (res.ok && res.retval) {
      const rule = scValToNative(res.retval) as ContextRule;
      rules.push(rule);
    }
  }
  return rules;
}

export function ruleMatchesSessionPublicKey(
  rule: ContextRule | undefined,
  sessionPublicKey: string,
  ed25519VerifierAddress = DEFAULT_TESTNET_ED25519_VERIFIER
): boolean {
  if (!rule || !sessionPublicKey || !StrKey.isValidEd25519PublicKey(sessionPublicKey)) {
    return false;
  }
  const expectedBytes = Keypair.fromPublicKey(sessionPublicKey).rawPublicKey();
  return rule.signers.some((signer) => {
    if (signer.tag !== "External") return false;
    const [verifier, keyBytes] = signer.values;
    if (verifier !== ed25519VerifierAddress) return false;
    const arr = keyBytes instanceof Uint8Array ? keyBytes : Uint8Array.from(keyBytes);
    if (arr.length !== expectedBytes.length) return false;
    return arr.every((b, idx) => b === expectedBytes[idx]);
  });
}

export async function fetchSmartAccountSnapshot(params: {
  smartAccountId: string;
  kit?: SmartAccountKit | null;
  preferredUsdcRuleId?: number;
  preferredVaultRuleId?: number;
  sessionPublicKey?: string;
}): Promise<SmartAccountSnapshot> {
  const env = getVeloceEnvConfig();
  const rpc = params.kit?.rpc ?? new StellarRpc.Server(env.rpcUrl);
  const latestLedger = (await rpc.getLatestLedger()).sequence;

  const [usdcBalRes, xlmBalRes, vaultBalRes, vaultAdminRes] = await Promise.all([
    simulateReadContractCall(
      rpc,
      env.networkPassphrase,
      env.usdcTokenId,
      "balance",
      [Address.fromString(params.smartAccountId).toScVal()]
    ),
    simulateReadContractCall(
      rpc,
      env.networkPassphrase,
      env.nativeXlmSacId,
      "balance",
      [Address.fromString(params.smartAccountId).toScVal()]
    ),
    simulateReadContractCall(
      rpc,
      env.networkPassphrase,
      env.demoVaultId,
      "balance",
      [Address.fromString(params.smartAccountId).toScVal()]
    ),
    simulateReadContractCall(
      rpc,
      env.networkPassphrase,
      env.demoVaultId,
      "admin",
      []
    ),
  ]);

  const usdcBalanceStroops =
    usdcBalRes.ok && usdcBalRes.retval
      ? BigInt(scValToNative(usdcBalRes.retval))
      : 0n;
  const xlmBalanceStroops =
    xlmBalRes.ok && xlmBalRes.retval
      ? BigInt(scValToNative(xlmBalRes.retval))
      : 0n;
  const vaultBalanceStroops =
    vaultBalRes.ok && vaultBalRes.retval
      ? BigInt(scValToNative(vaultBalRes.retval))
      : 0n;
  const vaultAdmin =
    vaultAdminRes.ok && vaultAdminRes.retval
      ? String(scValToNative(vaultAdminRes.retval))
      : "";

  let rules: ContextRule[] = [];
  if (
    params.kit?.isConnected &&
    params.kit.contractId === params.smartAccountId
  ) {
    try {
      rules = await listAllSmartAccountRules(params.kit);
    } catch {
      rules = await readRulesViaRawRpc(
        rpc,
        env.networkPassphrase,
        params.smartAccountId
      );
    }
  } else {
    rules = await readRulesViaRawRpc(
      rpc,
      env.networkPassphrase,
      params.smartAccountId
    );
  }

  const activeRules = rules.filter(
    (r) =>
      r.valid_until === undefined ||
      r.valid_until === null ||
      r.valid_until >= latestLedger
  );

  const matchingUsdcRules = activeRules.filter(
    (r) =>
      r.context_type.tag === "CallContract" &&
      r.context_type.values[0] === env.usdcTokenId &&
      r.policies.includes(env.recipientPolicyId)
  );
  const usdcRule =
    (params.preferredUsdcRuleId !== undefined
      ? activeRules.find((r) => r.id === params.preferredUsdcRuleId)
      : undefined) ??
    (params.sessionPublicKey
      ? [...matchingUsdcRules]
          .reverse()
          .find((r) =>
            ruleMatchesSessionPublicKey(
              r,
              params.sessionPublicKey!,
              env.ed25519VerifierAddress
            )
          )
      : undefined) ??
    matchingUsdcRules[matchingUsdcRules.length - 1];

  const matchingVaultRules = activeRules.filter(
    (r) =>
      r.context_type.tag === "CallContract" &&
      r.context_type.values[0] === env.demoVaultId
  );
  const vaultRule =
    (params.preferredVaultRuleId !== undefined
      ? activeRules.find((r) => r.id === params.preferredVaultRuleId)
      : undefined) ??
    (params.sessionPublicKey
      ? [...matchingVaultRules]
          .reverse()
          .find((r) =>
            ruleMatchesSessionPublicKey(
              r,
              params.sessionPublicKey!,
              env.ed25519VerifierAddress
            )
          )
      : undefined) ??
    matchingVaultRules[matchingVaultRules.length - 1];

  const swapUsdcRule = params.sessionPublicKey
    ? [...activeRules]
        .reverse()
        .find(
          (r) =>
            r.context_type.tag === "CallContract" &&
            r.context_type.values[0] === env.usdcTokenId &&
            r.policies.length === 0 &&
            ruleMatchesSessionPublicKey(
              r,
              params.sessionPublicKey!,
              env.ed25519VerifierAddress
            )
        )
    : undefined;

  const swapXlmRule = params.sessionPublicKey
    ? [...activeRules]
        .reverse()
        .find(
          (r) =>
            r.context_type.tag === "CallContract" &&
            r.context_type.values[0] === env.nativeXlmSacId &&
            r.policies.length === 0 &&
            ruleMatchesSessionPublicKey(
              r,
              params.sessionPublicKey!,
              env.ed25519VerifierAddress
            )
        )
    : undefined;

  let policyConfig: PolicyConfigSnapshot = {
    installed: false,
    maxCapStroops: 0n,
    spentStroops: 0n,
    errorText: "No active USDC RecipientCapPolicy context rule attached.",
  };

  if (usdcRule) {
    const pRes = await simulateReadContractCall(
      rpc,
      env.networkPassphrase,
      env.recipientPolicyId,
      "get_config",
      [
        Address.fromString(params.smartAccountId).toScVal(),
        nativeToScVal(usdcRule.id, { type: "u32" }),
      ]
    );
    if (pRes.ok && pRes.retval) {
      const decoded = scValToNative(pRes.retval) as {
        usdc_token: string;
        vault: string;
        max_cap: bigint | number | string;
        spent: bigint | number | string;
        expiry_ledger: number;
      };
      policyConfig = {
        installed: true,
        usdcToken: decoded.usdc_token,
        vault: decoded.vault,
        maxCapStroops: BigInt(decoded.max_cap),
        spentStroops: BigInt(decoded.spent),
        expiryLedger: Number(decoded.expiry_ledger),
      };
    } else if (!pRes.ok) {
      policyConfig = {
        installed: false,
        maxCapStroops: 0n,
        spentStroops: 0n,
        errorText: pRes.errorText,
      };
    }
  }

  const policyBadgeStatus: SmartAccountSnapshot["policyBadgeStatus"] =
    usdcRule && policyConfig.installed
      ? "ACTIVE"
      : usdcRule || vaultRule
        ? "PARTIAL"
        : "REVOKED";

  return {
    smartAccountId: params.smartAccountId,
    latestLedger,
    usdcBalanceStroops,
    xlmBalanceStroops,
    vaultBalanceStroops,
    vaultAdmin,
    rules: activeRules,
    usdcRule,
    vaultRule,
    swapUsdcRule,
    swapXlmRule,
    policyConfig,
    policyBadgeStatus,
  };
}

export async function installSingleSpendingLimitRule(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  sessionPublicKey: string;
  maxCapUsdc: string;
  ttlLedgers?: number;
  onProgress?: (progress: {
    step: number;
    totalSteps: number;
    phase: "awaiting_passkey" | "confirming_on_chain";
  }) => void;
}): Promise<{
  usdcRuleId: number;
  expiryLedger: number;
  usdcRuleTxHash: string;
}> {
  const maxCapStroops = usdcAmountToStroops(params.maxCapUsdc);
  const ttlLedgers = params.ttlLedgers ?? DEFAULT_RULE_TTL_LEDGERS;
  const latestLedger = await params.kit.rpc.getLatestLedger();
  const expiryLedger = latestLedger.sequence + ttlLedgers;

  params.onProgress?.({
    step: 1,
    totalSteps: 1,
    phase: "awaiting_passkey",
  });
  const { usdcRuleTxHash } = await submitUsdcPolicyRule(params.kit, {
    sessionPublicKey: params.sessionPublicKey,
    sessionSignerType: "ed25519",
    maxCapStroops,
    expiryLedger,
  });
  params.onProgress?.({
    step: 1,
    totalSteps: 1,
    phase: "confirming_on_chain",
  });
  const usdcRuleId = await resolveUsdcPolicyRuleId(params.kit, {
    txHash: usdcRuleTxHash,
    sessionPublicKey: params.sessionPublicKey,
    expiryLedger,
  });

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    sessionPublicKey: params.sessionPublicKey,
    usdcRuleId,
    maxCapStroops: maxCapStroops.toString(),
    expiryLedger,
    policyStatus: "active",
    event: {
      kind: "dual_rules_installed",
      title: `Daily Spending Limit Enabled ($${params.maxCapUsdc} USDC)`,
      detail: `Spending limit set up to $${params.maxCapUsdc} USDC until ledger ${expiryLedger}.`,
      txHash: usdcRuleTxHash,
      status: "success",
    },
  });

  return { usdcRuleId, expiryLedger, usdcRuleTxHash };
}

export async function installSessionDualRules(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  sessionPublicKey: string;
  maxCapUsdc: string;
  ttlLedgers?: number;
  onProgress?: (progress: {
    step: number;
    totalSteps: number;
    phase: "awaiting_passkey" | "confirming_on_chain";
    ruleId?: number;
  }) => void;
}) {
  const maxCapStroops = usdcAmountToStroops(params.maxCapUsdc);
  const ttlLedgers = params.ttlLedgers ?? DEFAULT_RULE_TTL_LEDGERS;

  const setup = await setupExecutorDualRules(params.kit, {
    sessionPublicKey: params.sessionPublicKey,
    sessionSignerType: "ed25519",
    maxCapStroops,
    ttlLedgers,
    onProgress: params.onProgress,
  });

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    sessionPublicKey: params.sessionPublicKey,
    usdcRuleId: setup.usdcRuleId,
    vaultRuleId: setup.vaultRuleId,
    maxCapStroops: maxCapStroops.toString(),
    expiryLedger: setup.expiryLedger,
    policyStatus: "active",
    event: {
      kind: "dual_rules_installed",
      title: `Signed Dual Policy Rules (#${setup.usdcRuleId} & #${setup.vaultRuleId})`,
      detail: `USDC Cap: ${params.maxCapUsdc} USDC, expiry ledger ${setup.expiryLedger}.`,
      txHash: setup.usdcRuleTxHash,
      status: "success",
    },
  });

  return setup;
}

export async function revokeSessionDualRules(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  usdcRuleId?: number;
  vaultRuleId?: number;
  sessionPublicKey?: string;
  onProgress?: (progress: {
    step: number;
    totalSteps: number;
    phase: "awaiting_passkey" | "confirming_on_chain";
    ruleId?: number;
  }) => void;
}) {
  const explicitIds = [params.usdcRuleId, params.vaultRuleId].filter(
    (id): id is number => typeof id === "number"
  );
  const revoked = await revokeExecutorRule(params.kit, {
    ruleIds: explicitIds.length > 0 ? explicitIds : undefined,
    sessionPublicKey: params.sessionPublicKey,
    onProgress: params.onProgress,
  });

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    policyStatus: "revoked",
    event: {
      kind: "rules_revoked",
      title: "Owner Passkey Revoked Executor Rules",
      detail: `Removed rule IDs [${revoked.revokedRuleIds.join(", ")}] & uninstalled RecipientCapPolicy.`,
      txHash: revoked.txHashes[0],
      status: "success",
    },
  });

  return revoked;
}

export async function executeOwnerRouterBridge(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  amountUsdc: string;
  recipientEvmAddress: string;
  maxCctpFeeUsdc: string;
}): Promise<{
  outcome: RelaySubmissionOutcome;
  amountStroops: bigint;
  maxCctpFeeStroops: bigint;
  intentId: string;
}> {
  const env = getVeloceEnvConfig();
  const service = new VeloceRouterService(params.kit.rpc, {
    contractId: env.routerContractId,
    usdcTokenId: env.usdcTokenId,
    tokenMessengerMinterId: DEFAULT_TESTNET_TOKEN_MESSENGER_MINTER,
    expectedAdmin: DEFAULT_TESTNET_ROUTER_ADMIN,
    expectedWasmHash: DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH,
    networkPassphrase: env.networkPassphrase,
  });
  const intent = service.createBridgeIntent({
    smartAccountId: params.smartAccountId,
    amountUsdc: params.amountUsdc,
    recipientEvmAddress: params.recipientEvmAddress,
    maxCctpFeeUsdc: params.maxCctpFeeUsdc,
  });
  const browserIntent = await startNewBridgeIntent(params.smartAccountId, intent.hostFunction);
  let prepared: PreparedRouterBridge | undefined;
  let outcome: RelaySubmissionOutcome | undefined;
  if (browserIntent.state !== "created") {
    outcome = await reconcileRouterBridgeIntent(params.kit.rpc, intent.hostFunction);
    if (!outcome && browserIntent.txHash) outcome = await reconcileRelayTransaction(params.kit.rpc, browserIntent.txHash);
    if (!outcome && browserIntent.state === "failed") outcome = { status: "failed", txHash: browserIntent.txHash, message: "This bridge intent already failed. Explicitly clear it before starting another payment." };
    if (!outcome && browserIntent.state === "unknown") outcome = { status: "unknown", txHash: browserIntent.txHash, message: "This bridge intent remains unresolved; no new submission was attempted." };
  }
  if (!outcome) {
    const authorized = await prepareAndAuthorizeRouterBridge({
      kit: params.kit,
      smartAccountId: params.smartAccountId,
      service,
      amountUsdc: params.amountUsdc,
      recipientEvmAddress: params.recipientEvmAddress,
      maxCctpFeeUsdc: params.maxCctpFeeUsdc,
    });
    prepared = authorized;
    outcome = await submitFuncAuthViaRelayWithOutcome(
      params.kit.rpc,
      authorized.hostFunction,
      [authorized.authorization],
      fetch,
      { intentId: browserIntent.intentId, smartAccountId: params.smartAccountId }
    );
  }

  if (outcome?.status === "confirmed") {
    const feeDetail = prepared
      ? ` CCTP minimum fee was ${prepared.minimumCctpFeeStroops} stroops; user maximum was ${intent.maxCctpFeeStroops} stroops.`
      : ` User maximum CCTP fee was ${intent.maxCctpFeeStroops} stroops.`;
    await runPostConfirmationTasks(outcome, [() => recordPublicSessionEvent({
        smartAccountId: params.smartAccountId,
        cctpBurnTxHash: outcome.txHash,
        cctpSourceDomain: 27,
        event: {
          kind: "cctp_bridge_initiated",
          title: `Stellar Burn Confirmed: ${params.amountUsdc} USDC`,
          detail: `VeloceRouter burn confirmed on Stellar Testnet to ${intent.recipientEvmAddress}; Circle attestation and destination settlement remain separate steps.${feeDetail}`,
          txHash: outcome.txHash,
          ledger: outcome.ledger,
          status: "success",
        },
      })]);
  }

  return {
    outcome: outcome ?? {
      status: "unknown",
      message: "Bridge outcome could not be reconciled safely.",
    },
    amountStroops: intent.amountStroops,
    maxCctpFeeStroops: intent.maxCctpFeeStroops,
    intentId: browserIntent.intentId,
  };
}

export async function executeOwnerFeeForwarderBridge(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  quote: SignedFeeQuote;
  recipientEvmAddress: string;
  maxCctpFeeUsdc: string;
}): Promise<{
  outcome: RelaySubmissionOutcome;
  amountStroops: bigint;
  feeStroops: bigint;
  intentId: string;
}> {
  const env = getVeloceEnvConfig();
  const bridgeAmountStroops = BigInt(params.quote.bridgeAmountStroops);
  const feeAmountStroops = BigInt(params.quote.feeStroops);
  const maxCctpFeeStroops = parseBridgeUsdcStroops(
    params.maxCctpFeeUsdc,
    "Maximum CCTP fee",
    true
  );

  const hostFunction = buildFeeForwarderBridgeHostFunction({
    feeForwarderContractId: params.quote.feeForwarderContractId,
    smartAccountId: params.smartAccountId,
    bridgeAmountStroops,
    feeAmountStroops,
    quoteExpiryLedger: params.quote.quoteExpiryLedger,
    recipientEvmAddress: params.recipientEvmAddress,
    maxCctpFeeStroops,
  });

  const browserIntent = await startNewBridgeIntent(
    params.smartAccountId,
    hostFunction
  );
  let outcome: RelaySubmissionOutcome | undefined;

  if (browserIntent.state !== "created") {
    if (browserIntent.txHash) {
      outcome = await reconcileRelayTransaction(
        params.kit.rpc,
        browserIntent.txHash
      );
    }
    if (!outcome && browserIntent.state === "failed") {
      outcome = {
        status: "failed",
        txHash: browserIntent.txHash,
        message:
          "This FeeForwarder bridge intent already failed. Explicitly clear it before starting another payment.",
      };
    }
    if (!outcome && browserIntent.state === "unknown") {
      outcome = {
        status: "unknown",
        txHash: browserIntent.txHash,
        message:
          "This FeeForwarder bridge intent remains unresolved; no new submission was attempted.",
      };
    }
  }

  if (!outcome) {
    const authorized = await prepareAndAuthorizeFeeForwarderBridge({
      kit: params.kit,
      smartAccountId: params.smartAccountId,
      quote: params.quote,
      recipientEvmAddress: params.recipientEvmAddress,
      maxCctpFeeUsdc: params.maxCctpFeeUsdc,
      networkPassphrase: env.networkPassphrase,
      usdcSacId: env.usdcTokenId,
    });
    outcome = await submitFuncAuthViaRelayWithOutcome(
      params.kit.rpc,
      authorized.hostFunction,
      [authorized.authorization],
      fetch,
      {
        intentId: browserIntent.intentId,
        smartAccountId: params.smartAccountId,
        endpoint: "/api/veloce/pay",
        extraBody: { quote: params.quote },
      }
    );
  }

  if (outcome.status === "confirmed") {
    await runPostConfirmationTasks(outcome, [
      () =>
        recordPublicSessionEvent({
          smartAccountId: params.smartAccountId,
          cctpBurnTxHash: outcome.txHash,
          cctpSourceDomain: 27,
          event: {
            kind: "cctp_bridge_initiated",
            title: `USDC-Fee Stellar Burn Confirmed`,
            detail: `FeeForwarder collected USDC service fee and initiated VeloceRouter burn to ${params.recipientEvmAddress} with $0.00 user XLM.`,
            txHash: outcome.txHash,
            ledger: outcome.ledger,
            status: "success",
          },
        }),
    ]);
  }

  return {
    outcome,
    amountStroops: bridgeAmountStroops,
    feeStroops: feeAmountStroops,
    intentId: browserIntent.intentId,
  };
}

export async function executeSessionAtomicDeposit(params: {
  smartAccountId: string;
  sessionSecret: string;
  depositAmountUsdc: string;
  usdcRuleId: number;
  vaultRuleId: number;
  expiryLedger: number;
  usdcRule?: ContextRule;
  vaultRule?: ContextRule;
}): Promise<{ txHash: string; ledger?: number; amountStroops: bigint }> {
  const env = getVeloceEnvConfig();
  if (!params.sessionSecret || !StrKey.isValidEd25519SecretSeed(params.sessionSecret)) {
    throw new Error(
      "Spending limit signer changed or limit is paused - enable your spending limit on /policy."
    );
  }
  const sessionPub = Keypair.fromSecret(params.sessionSecret).publicKey();
  if (
    (params.usdcRule &&
      !ruleMatchesSessionPublicKey(
        params.usdcRule,
        sessionPub,
        env.ed25519VerifierAddress
      )) ||
    (params.vaultRule &&
      !ruleMatchesSessionPublicKey(
        params.vaultRule,
        sessionPub,
        env.ed25519VerifierAddress
      ))
  ) {
    throw new Error(
      "Spending limit signer changed or limit is paused - enable your spending limit on /policy."
    );
  }

  const rpc = new StellarRpc.Server(env.rpcUrl);
  const amountStroops = usdcAmountToStroops(params.depositAmountUsdc);
  const latestLedger = (await rpc.getLatestLedger()).sequence;

  if (latestLedger >= params.expiryLedger) {
    throw new Error(
      `PolicyExpired: Session expired (current ledger ${latestLedger} >= expiry ${params.expiryLedger}).`
    );
  }

  const depositOp = new Contract(env.demoVaultId).call(
    "deposit",
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(amountStroops, { type: "i128" })
  );
  const op = depositOp as unknown as xdr.Operation;
  if (op.body.type !== "invokeHostFunction") {
    throw new Error("Expected invokeHostFunction operation for DemoVault::deposit");
  }
  const hostFunc = op.body.invokeHostFunctionOp.hostFunction;

  const recTx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase: env.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(30)
    .build();

  const recSim = await rpc.simulateTransaction(recTx);
  if (RpcApi.isSimulationError(recSim)) {
    throw new Error(`Deposit simulation failed: ${recSim.error}`);
  }
  const rawAuths = recSim.result?.auth ?? [];
  if (rawAuths.length !== 1) {
    throw new Error(`Expected 1 auth entry for DemoVault::deposit, got ${rawAuths.length}`);
  }

  assertSessionDepositAuthorizationTree(rawAuths[0], {
    smartAccountId: params.smartAccountId,
    vaultContractId: env.demoVaultId,
    usdcTokenId: env.usdcTokenId,
    amountStroops,
  });

  const sessionSigner = Ed25519Signer.fromSecret(
    params.sessionSecret,
    env.ed25519VerifierAddress
  );
  const authExp = Math.min(params.expiryLedger, latestLedger + 120);
  const signedAuth = await signAuthEntryWithSigners(rawAuths[0], [sessionSigner], {
    networkPassphrase: env.networkPassphrase,
    expiration: authExp,
    contextRuleIds: [params.vaultRuleId, params.usdcRuleId],
    authDigestScheme: "legacy-concat",
  });

  const { txHash, ledger } = await submitFuncAuthViaRelay(rpc, hostFunc, [signedAuth]);

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "deposit_executed",
      title: `Session Auto-Deposit: ${params.depositAmountUsdc} USDC -> DemoVault`,
      detail: `Atomic DemoVault::deposit signed by Ed25519 session key (rules [${params.vaultRuleId}, ${params.usdcRuleId}]).`,
      txHash,
      ledger,
      status: "success",
    },
  });

  return { txHash, ledger, amountStroops };
}

async function getContractInstanceAndCodeKeys(
  rpc: StellarRpc.Server,
  contractId: string
): Promise<xdr.LedgerKey[]> {
  const keys: xdr.LedgerKey[] = [new Contract(contractId).getFootprint()];
  const entry = await rpc.getContractData(
    contractId,
    xdr.ScVal.scvLedgerKeyContractInstance()
  );
  if (entry.val.type === "contractData") {
    const val = entry.val.contractData.val;
    if (
      val.type === "scvContractInstance" &&
      val.instance.executable.type === "contractExecutableWasm"
    ) {
      keys.push(
        xdr.LedgerKey.contractCode(
          new xdr.LedgerKeyContractCode({ hash: val.instance.executable.wasmHash })
        )
      );
    }
  }
  return keys;
}

async function getOrCreateAttackFeeInnerKeypair(
  rpc: StellarRpc.Server
): Promise<Keypair | null> {
  if (typeof window === "undefined") return null;
  let kp: Keypair;
  const saved = window.sessionStorage.getItem(ATTACK_FEE_SOURCE_STORAGE_KEY);
  if (saved && StrKey.isValidEd25519SecretSeed(saved)) {
    kp = Keypair.fromSecret(saved);
  } else {
    kp = Keypair.random();
    window.sessionStorage.setItem(ATTACK_FEE_SOURCE_STORAGE_KEY, kp.secret());
  }

  try {
    await rpc.getAccount(kp.publicKey());
    return kp;
  } catch {
    const res = await fetch(
      `https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`,
      { cache: "no-store" }
    );
    if (!res.ok) {
      return null;
    }
    return kp;
  }
}

export async function executeNegativeAttackProof(params: {
  kind: "wrong_recipient" | "approve_bypass";
  smartAccountId: string;
  sessionSecret: string;
  usdcRuleId: number;
  expiryLedger: number;
  amountUsdc?: string;
}): Promise<{
  blocked: true;
  errorSummary: string;
  rawError: string;
  txHash?: string;
  onChainSubmitted: boolean;
}> {
  const env = getVeloceEnvConfig();
  const rpc = new StellarRpc.Server(env.rpcUrl);
  const amountStroops = usdcAmountToStroops(params.amountUsdc || "1");
  const latestLedger = (await rpc.getLatestLedger()).sequence;
  if (latestLedger >= params.expiryLedger) {
    throw new Error(
      `PolicyExpired: Session expired (current ledger ${latestLedger} >= expiry ${params.expiryLedger}).`
    );
  }
  const authExp = Math.min(params.expiryLedger, latestLedger + 120);

  const deterministicAttacker = Keypair.fromRawEd25519Seed(
    hash(Buffer.from("veloce-browser-attack-simulator", "utf8"))
  ).publicKey();

  const attackOp =
    params.kind === "wrong_recipient"
      ? new Contract(env.usdcTokenId).call(
          "transfer",
          Address.fromString(params.smartAccountId).toScVal(),
          Address.fromString(env.routerContractId).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" })
        )
      : new Contract(env.usdcTokenId).call(
          "approve",
          Address.fromString(params.smartAccountId).toScVal(),
          Address.fromString(deterministicAttacker).toScVal(),
          nativeToScVal(amountStroops, { type: "i128" }),
          nativeToScVal(authExp, { type: "u32" })
        );

  const op = attackOp as unknown as xdr.Operation;
  if (op.body.type !== "invokeHostFunction") {
    throw new Error("Expected invokeHostFunction operation for negative test.");
  }
  const hostFunc = op.body.invokeHostFunctionOp.hostFunction;

  const recTx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase: env.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(30)
    .build();

  const recSim = await rpc.simulateTransaction(recTx);
  if (RpcApi.isSimulationError(recSim) || !recSim.result?.auth?.length) {
    const simErr = RpcApi.isSimulationError(recSim)
      ? recSim.error
      : "no auth entries returned";
    if (
      /WrongRecipient|InvalidFunction|InvalidAction|InvalidArguments|Error\(Auth|Error\(Contract,\s*#(8|9|11)\b/i.test(
        simErr
      )
    ) {
      return {
        blocked: true,
        errorSummary: extractAuthErrorSummary(simErr),
        rawError: simErr,
        onChainSubmitted: false,
      };
    }
    throw new Error(`Attack recording simulation unexpected error: ${simErr}`);
  }

  const sessionSigner = Ed25519Signer.fromSecret(
    params.sessionSecret,
    env.ed25519VerifierAddress
  );
  const signedAuth = await signAuthEntryWithSigners(
    recSim.result.auth[0],
    [sessionSigner],
    {
      networkPassphrase: env.networkPassphrase,
      expiration: authExp,
      contextRuleIds: [params.usdcRuleId],
      authDigestScheme: "legacy-concat",
    }
  );

  // Confirm signed Soroban simulation rejects with Auth / Policy error.
  const signedSimTx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase: env.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({ func: hostFunc, auth: [signedAuth] })
    )
    .setTimeout(30)
    .build();
  const signedSim = await rpc.simulateTransaction(signedSimTx);
  if (!RpcApi.isSimulationError(signedSim)) {
    throw new Error("SECURITY VIOLATION: Attack simulation unexpectedly succeeded!");
  }

  const rawError = signedSim.error;
  const errorSummary = extractAuthErrorSummary(rawError);
  let txHash: string | undefined;
  let onChainSubmitted = false;
  let onChainDetail = " (rejected by Soroban simulation)";

  // Attempt live Testnet submission via relayer { xdr } fee-bump to capture an on-chain FAILED TX hash.
  try {
    const innerKp = await getOrCreateAttackFeeInnerKeypair(rpc);
    if (innerKp) {
      const innerAccount = await rpc.getAccount(innerKp.publicKey());
      const [ruleSim, policySim, verifierKeys] = await Promise.all([
        simulateReadContractCall(
          rpc,
          env.networkPassphrase,
          params.smartAccountId,
          "get_context_rule",
          [nativeToScVal(params.usdcRuleId, { type: "u32" })]
        ),
        simulateReadContractCall(
          rpc,
          env.networkPassphrase,
          env.recipientPolicyId,
          "get_config",
          [
            Address.fromString(params.smartAccountId).toScVal(),
            nativeToScVal(params.usdcRuleId, { type: "u32" }),
          ]
        ),
        getContractInstanceAndCodeKeys(rpc, env.ed25519VerifierAddress),
      ]);

      const recFootprint = recSim.transactionData.getFootprint();
      const policyKeys = policySim.ok ? policySim.readOnlyKeys : [];
      const policyRwKeys = policyKeys.filter(
        (k) =>
          k.type !== "contractData" ||
          k.contractData.key.type !== "scvLedgerKeyContractInstance"
      );
      const rwMap = new Map<string, xdr.LedgerKey>();
      for (const k of [...recFootprint.readWrite, ...policyRwKeys]) {
        rwMap.set(k.toXdr("base64"), k);
      }
      const roMap = new Map<string, xdr.LedgerKey>();
      for (const k of [
        ...recFootprint.readOnly,
        ...(ruleSim.ok ? ruleSim.readOnlyKeys : []),
        ...verifierKeys,
        ...policyKeys,
      ]) {
        const b64 = k.toXdr("base64");
        if (!rwMap.has(b64)) roMap.set(b64, k);
      }

      const recRes = recSim.transactionData.build().resources;
      const sorobanData = new SorobanDataBuilder()
        .setFootprint(Array.from(roMap.values()), Array.from(rwMap.values()))
        .setResources(
          recRes.instructions + 25_000_000,
          recRes.diskReadBytes + 120_000,
          recRes.writeBytes + 20_000
        )
        .setResourceFee(ATTACK_TX_RESOURCE_FEE)
        .build();

      const totalFee = (
        BigInt(BASE_FEE) + BigInt(ATTACK_TX_RESOURCE_FEE)
      ).toString();
      const explicitTx = new TransactionBuilder(innerAccount, {
        fee: totalFee,
        networkPassphrase: env.networkPassphrase,
      })
        .addOperation(
          Operation.invokeHostFunction({ func: hostFunc, auth: [signedAuth] })
        )
        .setSorobanData(sorobanData)
        .setTimeout(60)
        .build();
      explicitTx.sign(innerKp);

      const relayRes = await fetch("/api/veloce/relay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ xdr: explicitTx.toXdr() }),
      });
      const relayJson = (await relayRes.json()) as {
        success?: boolean;
        data?: { hash?: string };
        details?: { hash?: string };
      };
      txHash = relayJson.data?.hash || relayJson.details?.hash;
      if (txHash) {
        const verification = await verifyNegativeAttackSubmission(rpc, txHash);
        onChainSubmitted = verification.onChainSubmitted;
        onChainDetail = ` (${verification.detail})`;
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("SECURITY ALERT:")) throw err;
    // Preserve clean simulation rejection even if ephemeral Testnet Friendbot is unavailable.
  }

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "attack_blocked",
      title:
        params.kind === "wrong_recipient"
          ? "Blocked: Wrong-Recipient USDC Transfer"
          : "Blocked: Unauthorized USDC approve() Call",
      detail: `${errorSummary}${onChainDetail}`,
      txHash,
      status: "blocked",
    },
  });

  return {
    blocked: true,
    errorSummary,
    rawError,
    txHash,
    onChainSubmitted,
  };
}

export async function executeOwnerWithdraw(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  amountUsdc: string;
}): Promise<{ txHash: string; amountStroops: bigint }> {
  const env = getVeloceEnvConfig();
  const amountStroops = usdcAmountToStroops(params.amountUsdc);

  const op = new Contract(env.demoVaultId).call(
    "withdraw",
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(amountStroops, { type: "i128" })
  );
  const assembled = await contract.AssembledTransaction.buildWithOp(op, {
    contractId: env.demoVaultId,
    networkPassphrase: env.networkPassphrase,
    rpcUrl: env.rpcUrl,
    server: params.kit.rpc,
    timeoutInSeconds: 60,
    method: "withdraw",
    parseResultXdr: (val) => val,
  });

  if (assembled.simulation && RpcApi.isSimulationError(assembled.simulation)) {
    throw new Error(assembled.simulation.error);
  }

  const submitRes = await params.kit.signAndSubmit(assembled);
  if (!submitRes.success) {
    throw new Error(submitRes.error.message || `Owner withdraw failed [${submitRes.error.code}]`);
  }

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "owner_withdraw",
      title: `Owner Withdraw: ${params.amountUsdc} USDC from DemoVault`,
      detail: `Passkey-signed DemoVault::withdraw back to ${shortAddress(params.smartAccountId)}.`,
      txHash: submitRes.hash,
      status: "success",
    },
  });

  return { txHash: submitRes.hash, amountStroops };
}

export async function executeOwnerDeposit(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  amountUsdc: string;
}): Promise<{ txHash: string; amountStroops: bigint }> {
  const env = getVeloceEnvConfig();
  const amountStroops = usdcAmountToStroops(params.amountUsdc);

  const op = new Contract(env.demoVaultId).call(
    "deposit",
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(amountStroops, { type: "i128" })
  );
  const assembled = await contract.AssembledTransaction.buildWithOp(op, {
    contractId: env.demoVaultId,
    networkPassphrase: env.networkPassphrase,
    rpcUrl: env.rpcUrl,
    server: params.kit.rpc,
    timeoutInSeconds: 60,
    method: "deposit",
    parseResultXdr: (val) => val,
  });

  if (assembled.simulation && RpcApi.isSimulationError(assembled.simulation)) {
    throw new Error(assembled.simulation.error);
  }

  const submitRes = await params.kit.signAndSubmit(assembled);
  if (!submitRes.success) {
    throw new Error(submitRes.error.message || `Owner deposit failed [${submitRes.error.code}]`);
  }

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "deposit_executed",
      title: `Vault Deposit: ${params.amountUsdc} USDC -> DemoVault`,
      detail: `Passkey-signed DemoVault::deposit from ${shortAddress(params.smartAccountId)}.`,
      txHash: submitRes.hash,
      status: "success",
    },
  });

  return { txHash: submitRes.hash, amountStroops };
}

export async function executeOwnerSacTransfer(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  recipientAddress: string;
  amount: string;
  asset: "USDC" | "XLM";
}): Promise<{
  txHash: string;
  amountStroops: bigint;
  recipientAddress: string;
  asset: "USDC" | "XLM";
}> {
  const env = getVeloceEnvConfig();
  const amountStroops = usdcAmountToStroops(params.amount);
  const recipient = params.recipientAddress.trim();
  const contractId =
    params.asset === "XLM" ? env.nativeXlmSacId : env.usdcTokenId;

  if (
    !StrKey.isValidEd25519PublicKey(recipient) &&
    !StrKey.isValidContract(recipient) &&
    !StrKey.isValidMed25519PublicKey(recipient)
  ) {
    throw new Error("Enter a valid Stellar recipient address (G..., C..., or M...).");
  }
  if (recipient === params.smartAccountId) {
    throw new Error("Recipient cannot be your own passkey wallet.");
  }

  const op = new Contract(contractId).call(
    "transfer",
    Address.fromString(params.smartAccountId).toScVal(),
    Address.fromString(recipient).toScVal(),
    nativeToScVal(amountStroops, { type: "i128" })
  );
  const assembled = await contract.AssembledTransaction.buildWithOp(op, {
    contractId,
    networkPassphrase: env.networkPassphrase,
    rpcUrl: env.rpcUrl,
    server: params.kit.rpc,
    timeoutInSeconds: 60,
    method: "transfer",
    parseResultXdr: (val) => val,
  });

  if (assembled.simulation && RpcApi.isSimulationError(assembled.simulation)) {
    throw new Error(assembled.simulation.error);
  }

  const submitRes = await params.kit.signAndSubmit(assembled);
  if (!submitRes.success) {
    throw new Error(
      submitRes.error.message || `${params.asset} transfer failed [${submitRes.error.code}]`
    );
  }

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "deposit_executed",
      title: `Sent ${params.amount} ${params.asset}`,
      detail: `Passkey-signed ${params.asset} transfer to ${shortAddress(recipient)}.`,
      txHash: submitRes.hash,
      status: "success",
    },
  });

  return {
    txHash: submitRes.hash,
    amountStroops,
    recipientAddress: recipient,
    asset: params.asset,
  };
}

export async function executeOwnerUsdcTransfer(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  recipientAddress: string;
  amountUsdc: string;
}): Promise<{ txHash: string; amountStroops: bigint; recipientAddress: string }> {
  return executeOwnerSacTransfer({
    kit: params.kit,
    smartAccountId: params.smartAccountId,
    recipientAddress: params.recipientAddress,
    amount: params.amountUsdc,
    asset: "USDC",
  });
}

export async function installInstantSwapRule(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  sessionPublicKey: string;
  asset: "USDC" | "XLM";
  ttlLedgers?: number;
}): Promise<{
  ruleId: number;
  expiryLedger: number;
  txHash: string;
  rule: ContextRule;
}> {
  if (!params.kit.isConnected || params.kit.contractId !== params.smartAccountId) {
    throw new Error("Connect your passkey wallet before enabling instant swaps.");
  }
  const env = getVeloceEnvConfig();
  const contractId =
    params.asset === "USDC" ? env.usdcTokenId : env.nativeXlmSacId;
  const ruleName =
    params.asset === "USDC" ? "veloce-swap-usdc" : "veloce-swap-xlm";
  const latestLedger = (await params.kit.rpc.getLatestLedger()).sequence;
  const expiryLedger = latestLedger + (params.ttlLedgers ?? DEFAULT_RULE_TTL_LEDGERS);
  const rawPubkey = Keypair.fromPublicKey(params.sessionPublicKey).rawPublicKey();
  const sessionSigner = createEd25519Signer(env.ed25519VerifierAddress, rawPubkey);

  const tx = await params.kit.rules.add(
    createCallContractContext(contractId),
    ruleName,
    [sessionSigner],
    new Map(),
    expiryLedger
  );
  const submitRes = await params.kit.signAndSubmitAdmin(tx);
  if (!submitRes.success) {
    throw new Error(
      submitRes.error.message ||
        `Instant ${params.asset} swap rule setup failed [${submitRes.error.code}]`
    );
  }

  const allRules = await listAllSmartAccountRules(params.kit);
  const matched = [...allRules]
    .reverse()
    .find(
      (r) =>
        r.name === ruleName &&
        r.context_type.tag === "CallContract" &&
        r.context_type.values[0] === contractId &&
        r.policies.length === 0 &&
        ruleMatchesSessionPublicKey(
          r,
          params.sessionPublicKey,
          env.ed25519VerifierAddress
        )
    );

  if (!matched) {
    throw new Error(`Could not verify installed ${params.asset} swap rule on-chain.`);
  }

  return {
    ruleId: matched.id,
    expiryLedger,
    txHash: submitRes.hash,
    rule: matched,
  };
}

export async function executeSessionSwapAsset(params: {
  smartAccountId: string;
  sessionSecret: string;
  direction: "xlm_to_usdc" | "usdc_to_xlm";
  amountStroops: bigint;
  swapRule: ContextRule;
}): Promise<{
  direction: "xlm_to_usdc" | "usdc_to_xlm";
  depositTxHash: string;
  swapTxHash: string;
  deliveryTxHash: string;
  swappedInFormatted: string;
  swappedOutFormatted: string;
  swappedOutStroops: bigint;
  swappedXlmFormatted: string;
  swappedUsdcFormatted: string;
  swappedUsdcStroops: bigint;
}> {
  const env = getVeloceEnvConfig();
  if (!params.sessionSecret || !StrKey.isValidEd25519SecretSeed(params.sessionSecret)) {
    throw new Error(
      "Instant swap session is inactive - enable instant swaps inside the Swap dialog."
    );
  }
  const sessionPub = Keypair.fromSecret(params.sessionSecret).publicKey();
  const expectedContractId =
    params.direction === "xlm_to_usdc" ? env.nativeXlmSacId : env.usdcTokenId;
  if (
    params.swapRule.context_type.tag !== "CallContract" ||
    params.swapRule.context_type.values[0] !== expectedContractId ||
    !ruleMatchesSessionPublicKey(
      params.swapRule,
      sessionPub,
      env.ed25519VerifierAddress
    )
  ) {
    throw new Error(
      "Instant swap session does not match this browser - re-enable instant swaps."
    );
  }

  if (params.amountStroops < 100_000n) {
    throw new Error(
      params.direction === "xlm_to_usdc"
        ? "Minimum XLM amount to swap is 0.01 XLM."
        : "Minimum USDC amount to swap is $0.01 USDC."
    );
  }

  const rpc = new StellarRpc.Server(env.rpcUrl);
  const latestLedger = (await rpc.getLatestLedger()).sequence;
  const expiryLedger =
    params.swapRule.valid_until ?? latestLedger + 1000;
  if (latestLedger >= expiryLedger) {
    throw new Error("Instant swap session expired. Re-enable instant swaps to continue.");
  }

  const prepRes = await fetch("/api/veloce/swap-xlm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "prepare",
      direction: params.direction,
      amountStroops: params.amountStroops.toString(),
    }),
  });
  const prepJson = (await prepRes.json()) as {
    ok?: boolean;
    error?: string;
    quote?: {
      swapSettlementAddress: string;
      minOutStroops?: string;
      minUsdcStroops?: string;
      inFormatted?: string;
      expectedOutFormatted?: string;
      xlmFormatted: string;
      expectedUsdcFormatted: string;
    };
  };
  if (!prepRes.ok || !prepJson.ok || !prepJson.quote) {
    throw new Error(
      prepJson.error || "Could not prepare Stellar DEX swap quote."
    );
  }

  const swapSettlementAddress = prepJson.quote.swapSettlementAddress;
  const minOutStroops =
    prepJson.quote.minOutStroops ?? prepJson.quote.minUsdcStroops ?? "1";

  const transferOp = new Contract(expectedContractId).call(
    "transfer",
    Address.fromString(params.smartAccountId).toScVal(),
    Address.fromString(swapSettlementAddress).toScVal(),
    nativeToScVal(params.amountStroops, { type: "i128" })
  );
  const op = transferOp as unknown as xdr.Operation;
  if (op.body.type !== "invokeHostFunction") {
    throw new Error("Expected invokeHostFunction operation for swap transfer.");
  }
  const hostFunc = op.body.invokeHostFunctionOp.hostFunction;

  const recTx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase: env.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(30)
    .build();

  const recSim = await rpc.simulateTransaction(recTx);
  if (RpcApi.isSimulationError(recSim)) {
    throw new Error(`Swap simulation failed: ${recSim.error}`);
  }
  const rawAuths = recSim.result?.auth ?? [];
  if (rawAuths.length !== 1) {
    throw new Error(
      `Expected 1 auth entry for swap transfer, got ${rawAuths.length}`
    );
  }

  const sessionSigner = Ed25519Signer.fromSecret(
    params.sessionSecret,
    env.ed25519VerifierAddress
  );
  const authExp = Math.min(expiryLedger, latestLedger + 120);
  const signedAuth = await signAuthEntryWithSigners(rawAuths[0], [sessionSigner], {
    networkPassphrase: env.networkPassphrase,
    expiration: authExp,
    contextRuleIds: [params.swapRule.id],
    authDigestScheme: "legacy-concat",
  });

  const { txHash: depositTxHash } = await submitFuncAuthViaRelay(
    rpc,
    hostFunc,
    [signedAuth]
  );

  const settleRes = await fetch("/api/veloce/swap-xlm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "settle",
      direction: params.direction,
      smartAccountId: params.smartAccountId,
      depositTxHash,
      minOutStroops,
    }),
  });
  const settleJson = (await settleRes.json()) as {
    ok?: boolean;
    error?: string;
    swapTxHash?: string;
    deliveryTxHash?: string;
    swappedInFormatted?: string;
    swappedOutFormatted?: string;
    swappedOutStroops?: string;
    swappedXlmFormatted?: string;
    swappedUsdcFormatted?: string;
    swappedUsdcStroops?: string;
  };
  if (
    !settleRes.ok ||
    !settleJson.ok ||
    !settleJson.deliveryTxHash ||
    (!settleJson.swappedOutFormatted && !settleJson.swappedUsdcFormatted)
  ) {
    throw new Error(
      settleJson.error || "Could not complete Stellar DEX swap settlement."
    );
  }

  const swappedInFormatted =
    settleJson.swappedInFormatted ||
    prepJson.quote.inFormatted ||
    prepJson.quote.xlmFormatted;
  const swappedOutFormatted =
    settleJson.swappedOutFormatted ||
    settleJson.swappedUsdcFormatted ||
    prepJson.quote.expectedOutFormatted ||
    prepJson.quote.expectedUsdcFormatted;
  const swappedXlmFormatted =
    settleJson.swappedXlmFormatted ||
    (params.direction === "xlm_to_usdc"
      ? swappedInFormatted
      : swappedOutFormatted);
  const swappedUsdcFormatted =
    settleJson.swappedUsdcFormatted ||
    (params.direction === "xlm_to_usdc"
      ? swappedOutFormatted
      : swappedInFormatted);

  await recordPublicSessionEvent({
    smartAccountId: params.smartAccountId,
    event: {
      kind: "deposit_executed",
      title:
        params.direction === "xlm_to_usdc"
          ? `Converted ${swappedInFormatted} XLM to $${swappedOutFormatted} USDC`
          : `Converted $${swappedInFormatted} USDC to ${swappedOutFormatted} XLM`,
      detail: `Prompt-free Stellar DEX swap settled with $0.00 User XLM fee.`,
      txHash: settleJson.deliveryTxHash,
      status: "success",
    },
  });

  return {
    direction: params.direction,
    depositTxHash,
    swapTxHash: settleJson.swapTxHash || depositTxHash,
    deliveryTxHash: settleJson.deliveryTxHash,
    swappedInFormatted,
    swappedOutFormatted,
    swappedOutStroops: BigInt(
      settleJson.swappedOutStroops || settleJson.swappedUsdcStroops || "0"
    ),
    swappedXlmFormatted,
    swappedUsdcFormatted,
    swappedUsdcStroops: BigInt(settleJson.swappedUsdcStroops || "0"),
  };
}

export async function executeOwnerBumpInstanceTtl(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  vaultBalanceStroops: bigint;
}): Promise<{
  mode: "instance_bumped" | "balance_bumped" | "admin_guarded";
  txHash?: string;
  message: string;
}> {
  const env = getVeloceEnvConfig();
  const adminRes = await simulateReadContractCall(
    params.kit.rpc,
    env.networkPassphrase,
    env.demoVaultId,
    "admin",
    []
  );
  const vaultAdmin =
    adminRes.ok && adminRes.retval ? String(scValToNative(adminRes.retval)) : "";

  if (vaultAdmin === params.smartAccountId) {
    const op = new Contract(env.demoVaultId).call("bump_instance_ttl");
    const assembled = await contract.AssembledTransaction.buildWithOp(op, {
      contractId: env.demoVaultId,
      networkPassphrase: env.networkPassphrase,
      rpcUrl: env.rpcUrl,
      server: params.kit.rpc,
      timeoutInSeconds: 60,
      method: "bump_instance_ttl",
      parseResultXdr: (val) => val,
    });
    const res = await params.kit.signAndSubmit(assembled);
    if (!res.success) {
      throw new Error(`bump_instance_ttl failed: ${res.error.message}`);
    }
    return {
      mode: "instance_bumped",
      txHash: res.hash,
      message: "DemoVault instance TTL renewed to network maximum.",
    };
  }

  // If the connected user is not the vault admin (GDEIELNS56...) and has a vault balance,
  // bump their user-authorized persistent balance TTL (DemoVault::bump_balance_ttl),
  // otherwise surface the exact admin-auth guard on DemoVault::bump_instance_ttl().
  if (params.vaultBalanceStroops > 0n) {
    const balOp = new Contract(env.demoVaultId).call(
      "bump_balance_ttl",
      Address.fromString(params.smartAccountId).toScVal()
    );
    const assembled = await contract.AssembledTransaction.buildWithOp(balOp, {
      contractId: env.demoVaultId,
      networkPassphrase: env.networkPassphrase,
      rpcUrl: env.rpcUrl,
      server: params.kit.rpc,
      timeoutInSeconds: 60,
      method: "bump_balance_ttl",
      parseResultXdr: (val) => val,
    });
    const res = await params.kit.signAndSubmit(assembled);
    if (!res.success) {
      throw new Error(`bump_balance_ttl failed: ${res.error.message}`);
    }
    await recordPublicSessionEvent({
      smartAccountId: params.smartAccountId,
      event: {
        kind: "ttl_bumped",
        title: "Renewed Persistent Vault Balance TTL",
        detail: `DemoVault::bump_instance_ttl requires vault admin (${shortAddress(vaultAdmin)}); renewed user persistent balance TTL via DemoVault::bump_balance_ttl.`,
        txHash: res.hash,
        status: "success",
      },
    });
    return {
      mode: "balance_bumped",
      txHash: res.hash,
      message: `DemoVault::bump_instance_ttl() requires admin auth (${shortAddress(vaultAdmin)}); renewed your user balance TTL via DemoVault::bump_balance_ttl() instead.`,
    };
  }

  return {
    mode: "admin_guarded",
    message: `DemoVault::bump_instance_ttl() is strictly guarded by admin.require_auth() for vault admin ${shortAddress(vaultAdmin)}. Deposit USDC first to enable user-authorized DemoVault::bump_balance_ttl().`,
  };
}

export {
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_RECIPIENT_POLICY_ID,
  DEFAULT_RULE_TTL_LEDGERS,
  DEFAULT_TESTNET_ED25519_VERIFIER,
  DEFAULT_TESTNET_USDC_SAC,
};

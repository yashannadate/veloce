import {
  Address,
  Keypair,
  Networks,
  StrKey,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ContractError,
  IndexedDBStorage,
  LEDGERS_PER_DAY,
  MemoryStorage,
  SmartAccountErrorCode,
  SmartAccountKit,
  createCallContractContext,
  createDelegatedSigner,
  createEd25519Signer,
  type ContextRule,
  type CreateWalletResult,
  type SmartAccountConfig,
  type TransactionResult,
} from "smart-account-kit";
import { DEFAULT_TESTNET_VELOCE_ROUTER_ID } from "@/lib/veloceRouter";

/**
 * Canonical OpenZeppelin stellar-accounts v0.7.3 smart-account WASM hash
 * (`legacy-concat` auth digest scheme, built in smart-account-kit's
 * KNOWN_AUTH_DIGEST_SCHEMES table).
 */
export const STELLAR_ACCOUNTS_V073_WASM_HASH =
  "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f";

/** Canonical OpenZeppelin Testnet WebAuthn secp256r1 verifier contract. */
export const DEFAULT_TESTNET_WEBAUTHN_VERIFIER =
  "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

/** Canonical OpenZeppelin Testnet Ed25519 verifier contract. */
export const DEFAULT_TESTNET_ED25519_VERIFIER =
  "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";

/** Canonical Stellar Testnet USDC SAC contract address. */
export const DEFAULT_TESTNET_USDC_SAC =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** Deployed finalized DemoVault Testnet contract address. */
export const DEFAULT_DEMO_VAULT_ID =
  "CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4";

/** Deployed finalized RecipientCapPolicy Testnet contract address. */
export const DEFAULT_RECIPIENT_POLICY_ID =
  "CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH";

/** Native XLM SAC on Stellar Testnet (used when auto-funding via Friendbot). */
export const DEFAULT_TESTNET_NATIVE_XLM_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const VELOCE_USDC_RULE_NAME = "veloce-usdc-cap";
export const VELOCE_VAULT_RULE_NAME = "veloce-vault-exec";
export const DEFAULT_RULE_TTL_LEDGERS = LEDGERS_PER_DAY; // 17,280 (~24h)

export interface VeloceEnvironmentConfig {
  rpcUrl: string;
  networkPassphrase: string;
  accountWasmHash: string;
  webauthnVerifierAddress: string;
  ed25519VerifierAddress: string;
  usdcTokenId: string;
  demoVaultId: string;
  recipientPolicyId: string;
  routerContractId: string;
  nativeXlmSacId: string;
  relayerUrl: string;
}

export interface CreateVeloceWalletOptions {
  appName?: string;
  userName: string;
  nickname?: string;
  autoFund?: boolean;
}

export interface PolicyStepProgress {
  step: number;
  totalSteps: number;
  phase: "awaiting_passkey" | "confirming_on_chain";
  ruleId?: number;
}

export interface SetupExecutorDualRulesParams {
  /** Session public key (`G...` Ed25519 public key). */
  sessionPublicKey: string;
  /** Signer mode on-chain: `ed25519` external verifier (default) or `delegated` G-address. */
  sessionSignerType?: "ed25519" | "delegated";
  /** Maximum cumulative USDC transfer cap in 7-decimal stroops (e.g. `100_0000000n`). */
  maxCapStroops: bigint | number;
  /** Rule & policy lifetime in ledgers from current ledger (defaults to `17280`). */
  ttlLedgers?: number;
  /** Optional progress callback notified before each on-chain signature/confirmation step. */
  onProgress?: (progress: PolicyStepProgress) => void;
}

export interface DualRuleSetupResult {
  usdcRuleId: number;
  vaultRuleId: number;
  expiryLedger: number;
  usdcRuleTxHash: string;
  vaultRuleTxHash: string;
}

export type DualRuleFailureStage =
  | "vault_submission_failed"
  | "vault_submission_ambiguous"
  | "vault_rule_id_verification_failed";

export class RuleSubmissionAmbiguousError extends Error {
  readonly ruleName: string;
  readonly txHash?: string;

  constructor(params: { ruleName: string; txHash?: string; reason: string }) {
    super(
      params.txHash
        ? `${params.ruleName} submission has ambiguous on-chain status (tx ${params.txHash}): ${params.reason}. Check transaction status and on-chain rules before retrying.`
        : `${params.ruleName} submission ended with ambiguous on-chain status (no tx hash returned): ${params.reason}. Check on-chain rules before retrying.`
    );
    this.name = "RuleSubmissionAmbiguousError";
    this.ruleName = params.ruleName;
    this.txHash = params.txHash;
  }
}

export class RuleIdVerificationError extends Error {
  readonly ruleName: string;
  readonly txHash: string;
  readonly matchingRuleIds?: number[];

  constructor(params: {
    ruleName: string;
    txHash: string;
    matchingRuleIds?: number[];
    reason: string;
  }) {
    super(
      `Committed transaction ${params.txHash} for "${params.ruleName}" could not verify a unique rule ID: ${params.reason}`
    );
    this.name = "RuleIdVerificationError";
    this.ruleName = params.ruleName;
    this.txHash = params.txHash;
    this.matchingRuleIds = params.matchingRuleIds;
  }
}

export class PartialDualRuleSetupError extends Error {
  readonly smartAccountId: string;
  readonly usdcRuleId: number;
  readonly usdcRuleTxHash: string;
  readonly expiryLedger: number;
  readonly sessionPublicKey: string;
  readonly sessionSignerType: "ed25519" | "delegated";
  readonly failureStage: DualRuleFailureStage;
  readonly vaultRuleTxHash?: string;

  constructor(params: {
    smartAccountId: string;
    usdcRuleId: number;
    usdcRuleTxHash: string;
    expiryLedger: number;
    sessionPublicKey: string;
    sessionSignerType: "ed25519" | "delegated";
    failureStage: DualRuleFailureStage;
    vaultRuleTxHash?: string;
    cause: unknown;
  }) {
    const reason =
      params.cause instanceof Error ? params.cause.message : String(params.cause);
    const stageSummary =
      params.failureStage === "vault_submission_failed"
        ? `paired DemoVault rule was NOT committed (${reason}). Only USDC rule #${params.usdcRuleId} is active; revoke #${params.usdcRuleId} or install only the missing DemoVault rule.`
        : params.failureStage === "vault_rule_id_verification_failed"
          ? `paired DemoVault transaction ${params.vaultRuleTxHash ?? "(unknown)"} COMMITTED, but rule-ID verification failed (${reason}). Do NOT treat this as partial_usdc_only; check on-chain rules first.`
          : `paired DemoVault submission is AMBIGUOUS (${params.vaultRuleTxHash ? `tx ${params.vaultRuleTxHash}` : "no tx hash"}; ${reason}). Do NOT assume only USDC is installed; verify transaction status and on-chain rules first.`;
    super(
      `Dual-rule setup interrupted on ${params.smartAccountId}: USDC RecipientCapPolicy rule #${params.usdcRuleId} committed (tx ${params.usdcRuleTxHash}), and ${stageSummary}`
    );
    this.name = "PartialDualRuleSetupError";
    this.smartAccountId = params.smartAccountId;
    this.usdcRuleId = params.usdcRuleId;
    this.usdcRuleTxHash = params.usdcRuleTxHash;
    this.expiryLedger = params.expiryLedger;
    this.sessionPublicKey = params.sessionPublicKey;
    this.sessionSignerType = params.sessionSignerType;
    this.failureStage = params.failureStage;
    this.vaultRuleTxHash = params.vaultRuleTxHash;
    this.cause = params.cause;
  }
}

export interface RevokeExecutorRuleParams {
  /** Explicit rule IDs to remove. When omitted, discovers active Veloce session rules. */
  ruleIds?: number[];
  /** Optional session public key (`G...`) to match and revoke only rules containing it. */
  sessionPublicKey?: string;
  /** Optional progress callback notified before each on-chain revocation step. */
  onProgress?: (progress: PolicyStepProgress) => void;
}

export interface RevokeExecutorRuleResult {
  revokedRuleIds: number[];
  txHashes: string[];
}

export function getVeloceEnvConfig(
  overrides: Partial<VeloceEnvironmentConfig> = {}
): VeloceEnvironmentConfig {
  return {
    rpcUrl:
      overrides.rpcUrl ??
      process.env.NEXT_PUBLIC_STELLAR_RPC_URL ??
      "https://soroban-testnet.stellar.org",
    networkPassphrase: overrides.networkPassphrase ?? Networks.TESTNET,
    accountWasmHash:
      overrides.accountWasmHash ??
      process.env.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH ??
      STELLAR_ACCOUNTS_V073_WASM_HASH,
    webauthnVerifierAddress:
      overrides.webauthnVerifierAddress ??
      process.env.NEXT_PUBLIC_WEBAUTHN_VERIFIER_ADDRESS ??
      DEFAULT_TESTNET_WEBAUTHN_VERIFIER,
    ed25519VerifierAddress:
      overrides.ed25519VerifierAddress ??
      process.env.NEXT_PUBLIC_ED25519_VERIFIER_ADDRESS ??
      DEFAULT_TESTNET_ED25519_VERIFIER,
    usdcTokenId:
      overrides.usdcTokenId ??
      process.env.NEXT_PUBLIC_USDC_SAC_ID ??
      DEFAULT_TESTNET_USDC_SAC,
    demoVaultId:
      overrides.demoVaultId ??
      process.env.NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID ??
      DEFAULT_DEMO_VAULT_ID,
    recipientPolicyId:
      overrides.recipientPolicyId ??
      process.env.NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID ??
      DEFAULT_RECIPIENT_POLICY_ID,
    routerContractId:
      overrides.routerContractId ??
      process.env.NEXT_PUBLIC_VELOCE_ROUTER_CONTRACT_ID ??
      DEFAULT_TESTNET_VELOCE_ROUTER_ID,
    nativeXlmSacId:
      overrides.nativeXlmSacId ??
      process.env.NEXT_PUBLIC_NATIVE_XLM_SAC_ID ??
      DEFAULT_TESTNET_NATIVE_XLM_SAC,
    relayerUrl:
      overrides.relayerUrl ??
      process.env.NEXT_PUBLIC_RELAYER_URL ??
      "/api/veloce/relay",
  };
}

/**
 * Instantiates a `SmartAccountKit` client pinned to OpenZeppelin `stellar-accounts`
 * v0.7.3 (`legacy-concat` digest scheme) and wired to Veloce's `/api/veloce/relay` route.
 */
export function createVeloceKit(
  overrides: Partial<VeloceEnvironmentConfig> &
    Partial<SmartAccountConfig> = {}
): SmartAccountKit {
  const env = getVeloceEnvConfig(overrides);
  const storage =
    overrides.storage ??
    (typeof window !== "undefined"
      ? new IndexedDBStorage()
      : new MemoryStorage());

  return new SmartAccountKit({
    rpcUrl: env.rpcUrl,
    networkPassphrase: env.networkPassphrase,
    accountWasmHash: env.accountWasmHash,
    acceptedWasmHashes: overrides.acceptedWasmHashes ?? [env.accountWasmHash],
    acceptedBirthWasmHashes: overrides.acceptedBirthWasmHashes ?? [
      env.accountWasmHash,
    ],
    webauthnVerifierAddress: env.webauthnVerifierAddress,
    ed25519VerifierAddress: env.ed25519VerifierAddress,
    relayerUrl: env.relayerUrl,
    contextRuleProbe: overrides.contextRuleProbe ?? { enabled: true },
    storage,
    rpName: overrides.rpName ?? "Veloce",
    ...overrides,
  });
}

/**
 * Encodes `RecipientCapParams` in Soroban canonical alphabetical field order:
 * `{ expiry_ledger: u32, max_cap: i128, usdc_token: Address, vault: Address }`.
 */
export function encodeRecipientCapParams(params: {
  usdcToken: string;
  vault: string;
  maxCapStroops: bigint | number;
  expiryLedger: number;
}): xdr.ScVal {
  const maxCap =
    typeof params.maxCapStroops === "bigint"
      ? params.maxCapStroops
      : BigInt(Math.trunc(params.maxCapStroops));

  if (maxCap <= 0n) {
    throw new Error("maxCapStroops must be strictly positive");
  }
  if (!Number.isInteger(params.expiryLedger) || params.expiryLedger <= 0) {
    throw new Error("expiryLedger must be a positive integer");
  }
  if (!StrKey.isValidContract(params.usdcToken)) {
    throw new Error(`Invalid USDC SAC address: ${params.usdcToken}`);
  }
  if (!StrKey.isValidContract(params.vault)) {
    throw new Error(`Invalid vault address: ${params.vault}`);
  }

  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("expiry_ledger"),
      val: xdr.ScVal.scvU32(params.expiryLedger),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_cap"),
      val: nativeToScVal(maxCap, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("usdc_token"),
      val: new Address(params.usdcToken).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("vault"),
      val: new Address(params.vault).toScVal(),
    }),
  ]);
}

function buildSessionSigner(
  sessionPublicKey: string,
  signerType: "ed25519" | "delegated",
  ed25519VerifierAddress: string
) {
  if (!StrKey.isValidEd25519PublicKey(sessionPublicKey)) {
    throw new Error(`Invalid Stellar G... public key: ${sessionPublicKey}`);
  }
  if (signerType === "delegated") {
    return createDelegatedSigner(sessionPublicKey);
  }
  const rawPubkey = Keypair.fromPublicKey(sessionPublicKey).rawPublicKey();
  return createEd25519Signer(ed25519VerifierAddress, rawPubkey);
}

function extractRuleIdFromScVal(retval?: xdr.ScVal): number | undefined {
  if (!retval) {
    return undefined;
  }
  const decoded = scValToNative(retval) as { id?: unknown } | undefined;
  if (typeof decoded?.id === "number" && Number.isInteger(decoded.id)) {
    return decoded.id;
  }
  if (
    typeof decoded?.id === "bigint" &&
    decoded.id >= 0n &&
    decoded.id <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(decoded.id);
  }
  return undefined;
}

/**
 * Reads `SmartAccountStorageKey::NextId` directly from the smart account's
 * Soroban instance storage so enumeration covers `0 .. NextId - 1` without
 * relying on `smart-account-kit`'s default `maxRuleId = 8` probe cap.
 */
export async function readSmartAccountNextRuleId(
  kit: SmartAccountKit
): Promise<number | undefined> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before reading instance state");
  }
  const instance = await kit.rpc.getContractData(
    kit.contractId,
    xdr.ScVal.scvLedgerKeyContractInstance()
  );
  if (instance.val.type !== "contractData") {
    return undefined;
  }
  const val = instance.val.contractData.val;
  if (val.type !== "scvContractInstance") {
    return undefined;
  }
  const storageEntries = val.instance.storage ?? [];
  for (const entry of storageEntries) {
    const keyNative = scValToNative(entry.key) as unknown;
    const isNextIdKey =
      keyNative === "NextId" ||
      (Array.isArray(keyNative) &&
        keyNative.length === 1 &&
        keyNative[0] === "NextId");
    if (isNextIdKey) {
      const nextId = scValToNative(entry.val) as unknown;
      if (typeof nextId === "number" && Number.isInteger(nextId) && nextId >= 0) {
        return nextId;
      }
    }
  }
  return undefined;
}

function isRuleNotFoundError(err: unknown): boolean {
  if (err instanceof ContractError && err.contractCode === 3000) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /ContextRuleNotFound/i.test(msg) ||
    /Error\(Contract,\s*#3000\)/i.test(msg) ||
    /Rule \d+ not found/i.test(msg)
  );
}

/**
 * Enumerates ALL active context rules on the connected smart account across
 * the full allocated ID range `0 .. NextId - 1` (from instance storage),
 * never stopping at a short `maxRuleId = 8` or 3-miss gap.
 */
export async function listAllSmartAccountRules(
  kit: SmartAccountKit
): Promise<ContextRule[]> {
  const probeConfigured =
    (kit as unknown as { probeRuleIds?: unknown }).probeRuleIds !== undefined;
  if (!kit.indexer && !probeConfigured) {
    // Delegate so SDK emits its canonical configuration error if neither exists
    // and instance NextId probing was deliberately turned off.
    return kit.rules.list();
  }

  let nextId: number | undefined;
  try {
    nextId = await readSmartAccountNextRuleId(kit);
  } catch {
    nextId = undefined;
  }

  if (nextId !== undefined) {
    const latestLedger = (await kit.rpc.getLatestLedger()).sequence;
    const rules: ContextRule[] = [];
    for (let id = 0; id < nextId; id += 1) {
      try {
        const { result: rule } = await kit.rules.get(id);
        if (
          rule.valid_until === undefined ||
          rule.valid_until === null ||
          rule.valid_until >= latestLedger
        ) {
          rules.push(rule);
        }
      } catch (err) {
        if (!isRuleNotFoundError(err)) {
          throw err;
        }
      }
    }
    return rules;
  }

  return kit.rules.list();
}

async function resolveInstalledRuleId(
  kit: SmartAccountKit,
  options: {
    txHash: string;
    expectedName: string;
    expectedContractId: string;
    expectedPolicyId?: string;
    sessionPublicKey: string;
    ed25519VerifierAddress: string;
    expiryLedger: number;
  }
): Promise<number> {
  // 1. Prefer the committed on-chain returnValue from add_context_rule().
  // Simulation retval is intentionally NOT treated as authoritative proof.
  let getTxError: string | undefined;
  try {
    const committed = await kit.rpc.getTransaction(options.txHash);
    if (committed.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new RuleIdVerificationError({
        ruleName: options.expectedName,
        txHash: options.txHash,
        reason: "getTransaction reported FAILED status on-chain",
      });
    }
    if (committed.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const committedId = extractRuleIdFromScVal(committed.returnValue);
      if (committedId !== undefined) {
        return committedId;
      }
      getTxError = "getTransaction SUCCESS response had no decodable rule id returnValue";
    } else {
      getTxError = `getTransaction returned status ${committed.status}`;
    }
  } catch (err) {
    if (err instanceof RuleIdVerificationError) {
      throw err;
    }
    getTxError = err instanceof Error ? err.message : String(err);
  }

  // 2. Fall back strictly to full on-chain rule enumeration (never count() - 1 or simulation).
  let activeRules: ContextRule[];
  try {
    activeRules = await listAllSmartAccountRules(kit);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new RuleIdVerificationError({
      ruleName: options.expectedName,
      txHash: options.txHash,
      reason: `rule-ID verification is unavailable (${getTxError ?? "committed returnValue unavailable"}; on-chain enumeration failed: ${reason})`,
    });
  }

  const matches = activeRules.filter(
    (rule) =>
      rule.name === options.expectedName &&
      rule.context_type.tag === "CallContract" &&
      rule.context_type.values[0] === options.expectedContractId &&
      rule.valid_until === options.expiryLedger &&
      (options.expectedPolicyId
        ? rule.policies.includes(options.expectedPolicyId)
        : rule.policies.length === 0) &&
      ruleMatchesSession(
        rule,
        options.sessionPublicKey,
        options.ed25519VerifierAddress
      )
  );

  if (matches.length === 1) {
    return matches[0].id;
  }

  if (matches.length > 1) {
    const matchingRuleIds = matches.map((r) => r.id);
    throw new RuleIdVerificationError({
      ruleName: options.expectedName,
      txHash: options.txHash,
      matchingRuleIds,
      reason: `ambiguous on-chain enumeration found ${matches.length} matching rules [${matchingRuleIds.join(", ")}]`,
    });
  }

  throw new RuleIdVerificationError({
    ruleName: options.expectedName,
    txHash: options.txHash,
    reason: `no matching active rule found on-chain (${getTxError ?? "committed returnValue unavailable"})`,
  });
}

const PRE_SUBMIT_FAILURE_CODES = new Set<SmartAccountErrorCode>([
  SmartAccountErrorCode.INVALID_CONFIG,
  SmartAccountErrorCode.MISSING_CONFIG,
  SmartAccountErrorCode.WALLET_NOT_CONNECTED,
  SmartAccountErrorCode.CREDENTIAL_NOT_FOUND,
  SmartAccountErrorCode.WEBAUTHN_AUTHENTICATION_FAILED,
  SmartAccountErrorCode.WEBAUTHN_CANCELLED,
  SmartAccountErrorCode.WEBAUTHN_NOT_SUPPORTED,
  SmartAccountErrorCode.TRANSACTION_SIMULATION_FAILED,
  SmartAccountErrorCode.SIGNER_NOT_FOUND,
  SmartAccountErrorCode.SIGNER_INVALID,
  SmartAccountErrorCode.POLICY_NOT_FOUND,
  SmartAccountErrorCode.INVALID_ADDRESS,
  SmartAccountErrorCode.INVALID_AMOUNT,
  SmartAccountErrorCode.INVALID_INPUT,
  SmartAccountErrorCode.SESSION_EXPIRED,
  SmartAccountErrorCode.SESSION_INVALID,
  SmartAccountErrorCode.CONTRACT_ERROR,
]);

async function resolveSubmittedRuleTxHash(
  kit: SmartAccountKit,
  result: TransactionResult,
  ruleName: string
): Promise<string> {
  if (result.success) {
    return result.hash;
  }

  const msg = `[${result.error.code}] ${result.error.message}`;
  if (result.hash) {
    try {
      const txInfo = await kit.rpc.getTransaction(result.hash);
      if (txInfo.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return result.hash;
      }
      if (txInfo.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`${ruleName} failed on-chain (tx ${result.hash}): ${msg}`);
      }
    } catch (lookupErr) {
      if (
        lookupErr instanceof Error &&
        lookupErr.message.startsWith(`${ruleName} failed on-chain`)
      ) {
        throw lookupErr;
      }
    }
    throw new RuleSubmissionAmbiguousError({
      ruleName,
      txHash: result.hash,
      reason: msg,
    });
  }

  if (
    PRE_SUBMIT_FAILURE_CODES.has(result.error.code) ||
    /No simulation data or auth entries/i.test(result.error.message) ||
    /Simulation failed/i.test(result.error.message) ||
    /Re-simulation failed/i.test(result.error.message)
  ) {
    throw new Error(`${ruleName} failed before submission ${msg}`);
  }

  throw new RuleSubmissionAmbiguousError({
    ruleName,
    reason: msg,
  });
}

function assertTxSuccess(result: TransactionResult, label: string): string {
  if (!result.success) {
    throw new Error(
      `${label} failed [${result.error.code}]: ${result.error.message}`
    );
  }
  return result.hash;
}

/**
 * Creates and deploys a new WebAuthn passkey-controlled `C...` smart account
 * on Stellar Testnet via Veloce's relayer.
 */
export async function createWallet(
  kit: SmartAccountKit,
  options: CreateVeloceWalletOptions,
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<
  CreateWalletResult & {
    submitResult?: TransactionResult;
    fundResult?: TransactionResult & { amount?: number };
  }
> {
  const env = getVeloceEnvConfig(envOverrides);
  const result = await kit.createWallet(
    options.appName ?? "Veloce",
    options.userName,
    {
      nickname: options.nickname,
      autoSubmit: true,
      autoFund: options.autoFund ?? false,
      nativeTokenContract: env.nativeXlmSacId,
    }
  );

  if (result.submitResult && !result.submitResult.success) {
    throw new Error(
      `Smart account deployment failed [${result.submitResult.error.code}]: ${result.submitResult.error.message}`
    );
  }

  return result;
}

/**
 * Submits only the `CallContract(USDC_SAC)` + `RecipientCapPolicy` context-rule
 * transaction and returns its committed transaction hash (separated from rule-ID verification).
 */
export async function submitUsdcPolicyRule(
  kit: SmartAccountKit,
  params: {
    sessionPublicKey: string;
    sessionSignerType?: "ed25519" | "delegated";
    maxCapStroops: bigint | number;
    expiryLedger: number;
  },
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<{ usdcRuleTxHash: string }> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before configuring rules");
  }

  const env = getVeloceEnvConfig(envOverrides);
  const sessionSigner = buildSessionSigner(
    params.sessionPublicKey,
    params.sessionSignerType ?? "ed25519",
    env.ed25519VerifierAddress
  );

  const recipientCapParamsScVal = encodeRecipientCapParams({
    usdcToken: env.usdcTokenId,
    vault: env.demoVaultId,
    maxCapStroops: params.maxCapStroops,
    expiryLedger: params.expiryLedger,
  });

  const usdcPolicies = new Map<string, xdr.ScVal>([
    [env.recipientPolicyId, recipientCapParamsScVal],
  ]);

  const usdcRuleTx = await kit.rules.add(
    createCallContractContext(env.usdcTokenId),
    VELOCE_USDC_RULE_NAME,
    [sessionSigner],
    usdcPolicies,
    params.expiryLedger
  );
  const usdcRuleSubmit = await kit.signAndSubmitAdmin(usdcRuleTx);
  const usdcRuleTxHash = await resolveSubmittedRuleTxHash(
    kit,
    usdcRuleSubmit,
    "Attach USDC RecipientCapPolicy rule"
  );
  return { usdcRuleTxHash };
}

/**
 * Resolves the on-chain rule ID for an already-submitted USDC RecipientCapPolicy tx.
 */
export async function resolveUsdcPolicyRuleId(
  kit: SmartAccountKit,
  params: {
    txHash: string;
    sessionPublicKey: string;
    expiryLedger: number;
  },
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<number> {
  const env = getVeloceEnvConfig(envOverrides);
  return resolveInstalledRuleId(kit, {
    txHash: params.txHash,
    expectedName: VELOCE_USDC_RULE_NAME,
    expectedContractId: env.usdcTokenId,
    expectedPolicyId: env.recipientPolicyId,
    sessionPublicKey: params.sessionPublicKey,
    ed25519VerifierAddress: env.ed25519VerifierAddress,
    expiryLedger: params.expiryLedger,
  });
}

/**
 * Submits only the paired `CallContract(DEMO_VAULT_ID)` execution rule transaction
 * and returns its transaction hash immediately upon submission success.
 */
export async function submitDemoVaultRule(
  kit: SmartAccountKit,
  params: {
    sessionPublicKey: string;
    sessionSignerType?: "ed25519" | "delegated";
    expiryLedger: number;
  },
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<{ vaultRuleTxHash: string }> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before configuring rules");
  }

  const env = getVeloceEnvConfig(envOverrides);
  const sessionSigner = buildSessionSigner(
    params.sessionPublicKey,
    params.sessionSignerType ?? "ed25519",
    env.ed25519VerifierAddress
  );

  const vaultRuleTx = await kit.rules.add(
    createCallContractContext(env.demoVaultId),
    VELOCE_VAULT_RULE_NAME,
    [sessionSigner],
    new Map(),
    params.expiryLedger
  );
  const vaultRuleSubmit = await kit.signAndSubmitAdmin(vaultRuleTx);
  const vaultRuleTxHash = await resolveSubmittedRuleTxHash(
    kit,
    vaultRuleSubmit,
    "Attach DemoVault execution rule"
  );
  return { vaultRuleTxHash };
}

/**
 * Resolves the on-chain rule ID for an already-submitted DemoVault rule tx.
 */
export async function resolveDemoVaultRuleId(
  kit: SmartAccountKit,
  params: {
    txHash: string;
    sessionPublicKey: string;
    expiryLedger: number;
  },
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<number> {
  const env = getVeloceEnvConfig(envOverrides);
  return resolveInstalledRuleId(kit, {
    txHash: params.txHash,
    expectedName: VELOCE_VAULT_RULE_NAME,
    expectedContractId: env.demoVaultId,
    sessionPublicKey: params.sessionPublicKey,
    ed25519VerifierAddress: env.ed25519VerifierAddress,
    expiryLedger: params.expiryLedger,
  });
}

/**
 * Installs only the paired `CallContract(DEMO_VAULT_ID)` execution rule for an
 * existing session signer and `expiryLedger` (separating submission from rule-ID verification).
 */
export async function installDemoVaultRule(
  kit: SmartAccountKit,
  params: {
    sessionPublicKey: string;
    sessionSignerType?: "ed25519" | "delegated";
    expiryLedger: number;
  },
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<{ vaultRuleId: number; vaultRuleTxHash: string }> {
  const { vaultRuleTxHash } = await submitDemoVaultRule(
    kit,
    params,
    envOverrides
  );
  const vaultRuleId = await resolveDemoVaultRuleId(
    kit,
    {
      txHash: vaultRuleTxHash,
      sessionPublicKey: params.sessionPublicKey,
      expiryLedger: params.expiryLedger,
    },
    envOverrides
  );

  return { vaultRuleId, vaultRuleTxHash };
}

/**
 * Configures both bounded session rules in two sequential authenticated transactions:
 * 1) `CallContract(USDC_SAC)` with `RecipientCapPolicy` pinned to `DEMO_VAULT_ID`,
 *    `max_cap`, and `expiry_ledger = currentLedger + ttlLedgers`.
 * 2) `CallContract(DEMO_VAULT_ID)` for the same session signer bounded by `expiry_ledger`.
 *
 * Fail-closed expiry semantics: OpenZeppelin `stellar-accounts` accepts a rule at
 * `current_ledger <= valid_until`, whereas `RecipientCapPolicy` rejects at
 * `current_ledger >= expiry_ledger` (closing one ledger earlier).
 *
 * Throws `PartialDualRuleSetupError` distinguishing definite non-commit vs ambiguous
 * DemoVault submission vs committed DemoVault tx with failed rule-ID resolution.
 */
export async function setupExecutorDualRules(
  kit: SmartAccountKit,
  params: SetupExecutorDualRulesParams,
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<DualRuleSetupResult> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before configuring rules");
  }

  const latestLedger = await kit.rpc.getLatestLedger();
  const ttlLedgers = params.ttlLedgers ?? DEFAULT_RULE_TTL_LEDGERS;
  const expiryLedger = latestLedger.sequence + ttlLedgers;
  const signerType = params.sessionSignerType ?? "ed25519";

  // Rule A: submit then resolve committed rule ID
  params.onProgress?.({ step: 1, totalSteps: 2, phase: "awaiting_passkey" });
  const { usdcRuleTxHash } = await submitUsdcPolicyRule(
    kit,
    {
      sessionPublicKey: params.sessionPublicKey,
      sessionSignerType: signerType,
      maxCapStroops: params.maxCapStroops,
      expiryLedger,
    },
    envOverrides
  );
  params.onProgress?.({ step: 1, totalSteps: 2, phase: "confirming_on_chain" });
  const usdcRuleId = await resolveUsdcPolicyRuleId(
    kit,
    {
      txHash: usdcRuleTxHash,
      sessionPublicKey: params.sessionPublicKey,
      expiryLedger,
    },
    envOverrides
  );

  // Rule B: submit first, then resolve committed rule ID separately.
  let vaultRuleTxHash: string | undefined;
  try {
    params.onProgress?.({ step: 2, totalSteps: 2, phase: "awaiting_passkey" });
    ({ vaultRuleTxHash } = await submitDemoVaultRule(
      kit,
      {
        sessionPublicKey: params.sessionPublicKey,
        sessionSignerType: signerType,
        expiryLedger,
      },
      envOverrides
    ));
  } catch (cause) {
    if (cause instanceof RuleSubmissionAmbiguousError) {
      throw new PartialDualRuleSetupError({
        smartAccountId: kit.contractId,
        usdcRuleId,
        usdcRuleTxHash,
        expiryLedger,
        sessionPublicKey: params.sessionPublicKey,
        sessionSignerType: signerType,
        failureStage: "vault_submission_ambiguous",
        vaultRuleTxHash: cause.txHash,
        cause,
      });
    }
    throw new PartialDualRuleSetupError({
      smartAccountId: kit.contractId,
      usdcRuleId,
      usdcRuleTxHash,
      expiryLedger,
      sessionPublicKey: params.sessionPublicKey,
      sessionSignerType: signerType,
      failureStage: "vault_submission_failed",
      cause,
    });
  }

  try {
    params.onProgress?.({ step: 2, totalSteps: 2, phase: "confirming_on_chain" });
    const vaultRuleId = await resolveDemoVaultRuleId(
      kit,
      {
        txHash: vaultRuleTxHash,
        sessionPublicKey: params.sessionPublicKey,
        expiryLedger,
      },
      envOverrides
    );

    return {
      usdcRuleId,
      vaultRuleId,
      expiryLedger,
      usdcRuleTxHash,
      vaultRuleTxHash,
    };
  } catch (cause) {
    throw new PartialDualRuleSetupError({
      smartAccountId: kit.contractId,
      usdcRuleId,
      usdcRuleTxHash,
      expiryLedger,
      sessionPublicKey: params.sessionPublicKey,
      sessionSignerType: signerType,
      failureStage: "vault_rule_id_verification_failed",
      vaultRuleTxHash,
      cause,
    });
  }
}

function ruleMatchesSession(
  rule: ContextRule,
  sessionPublicKey: string | undefined,
  ed25519VerifierAddress: string
): boolean {
  if (!sessionPublicKey) {
    return (
      rule.name === VELOCE_USDC_RULE_NAME ||
      rule.name === VELOCE_VAULT_RULE_NAME
    );
  }

  const expectedEd25519 = buildSessionSigner(
    sessionPublicKey,
    "ed25519",
    ed25519VerifierAddress
  );
  const expectedDelegated = buildSessionSigner(
    sessionPublicKey,
    "delegated",
    ed25519VerifierAddress
  );

  return rule.signers.some((signer) => {
    if (signer.tag === "Delegated" && expectedDelegated.tag === "Delegated") {
      return signer.values === expectedDelegated.values;
    }
    if (signer.tag === "External" && expectedEd25519.tag === "External") {
      const [verifier, keyBytes] = signer.values;
      const [expectedVerifier, expectedBytes] = expectedEd25519.values;
      if (verifier !== expectedVerifier || keyBytes.length !== expectedBytes.length) {
        return false;
      }
      return keyBytes.every((b, idx) => b === expectedBytes[idx]);
    }
    return false;
  });
}

/**
 * Owner passkey revocation: removes the executor/session signer's rules on-chain.
 */
export async function revokeExecutorRule(
  kit: SmartAccountKit,
  params: RevokeExecutorRuleParams = {},
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<RevokeExecutorRuleResult> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before revoking rules");
  }

  const env = getVeloceEnvConfig(envOverrides);
  let targetRuleIds = params.ruleIds;

  if (!targetRuleIds) {
    const activeRules = await listAllSmartAccountRules(kit);
    targetRuleIds = activeRules
      .filter((rule) =>
        ruleMatchesSession(
          rule,
          params.sessionPublicKey,
          env.ed25519VerifierAddress
        )
      )
      .map((rule) => rule.id);
  }

  const uniqueRuleIds = Array.from(new Set(targetRuleIds));
  const totalSteps = uniqueRuleIds.length;
  const revokedRuleIds: number[] = [];
  const txHashes: string[] = [];

  for (const [index, ruleId] of uniqueRuleIds.entries()) {
    const step = index + 1;
    params.onProgress?.({
      step,
      totalSteps,
      phase: "awaiting_passkey",
      ruleId,
    });
    const removeTx = await kit.rules.remove(ruleId);
    const submitRes = await kit.signAndSubmitAdmin(removeTx);
    params.onProgress?.({
      step,
      totalSteps,
      phase: "confirming_on_chain",
      ruleId,
    });
    const hash = assertTxSuccess(submitRes, `Remove context rule #${ruleId}`);
    revokedRuleIds.push(ruleId);
    txHashes.push(hash);
  }

  return {
    revokedRuleIds,
    txHashes,
  };
}

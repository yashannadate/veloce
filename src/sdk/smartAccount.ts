import {
  Address,
  Keypair,
  Networks,
  StrKey,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  IndexedDBStorage,
  LEDGERS_PER_DAY,
  MemoryStorage,
  SmartAccountKit,
  createCallContractContext,
  createDelegatedSigner,
  createEd25519Signer,
  type ContextRule,
  type CreateWalletResult,
  type SmartAccountConfig,
  type TransactionResult,
} from "smart-account-kit";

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
  nativeXlmSacId: string;
  relayerUrl: string;
}

export interface CreateVeloceWalletOptions {
  appName?: string;
  userName: string;
  nickname?: string;
  autoFund?: boolean;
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
}

export interface DualRuleSetupResult {
  usdcRuleId: number;
  vaultRuleId: number;
  expiryLedger: number;
  usdcRuleTxHash: string;
  vaultRuleTxHash: string;
}

export interface RevokeExecutorRuleParams {
  /** Explicit rule IDs to remove. When omitted, discovers active Veloce session rules. */
  ruleIds?: number[];
  /** Optional session public key (`G...`) to match and revoke only rules containing it. */
  sessionPublicKey?: string;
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

function extractCreatedRuleId(tx: {
  simulationData?: { result?: { retval?: xdr.ScVal } };
}): number | undefined {
  const retval = tx.simulationData?.result?.retval;
  if (!retval) {
    return undefined;
  }
  const decoded = scValToNative(retval) as { id?: number } | undefined;
  return typeof decoded?.id === "number" ? decoded.id : undefined;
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
 * Configures both bounded session rules in one passkey-authorized flow:
 * 1) `CallContract(USDC_SAC)` with `RecipientCapPolicy` pinned to `DEMO_VAULT_ID`,
 *    `max_cap`, and `expiry_ledger = currentLedger + 17280`.
 * 2) `CallContract(DEMO_VAULT_ID)` for the same session signer bounded by `expiry_ledger`.
 */
export async function setupExecutorDualRules(
  kit: SmartAccountKit,
  params: SetupExecutorDualRulesParams,
  envOverrides: Partial<VeloceEnvironmentConfig> = {}
): Promise<DualRuleSetupResult> {
  if (!kit.isConnected || !kit.contractId) {
    throw new Error("SmartAccountKit must be connected before configuring rules");
  }

  const env = getVeloceEnvConfig(envOverrides);
  const latestLedger = await kit.rpc.getLatestLedger();
  const ttlLedgers = params.ttlLedgers ?? DEFAULT_RULE_TTL_LEDGERS;
  const expiryLedger = latestLedger.sequence + ttlLedgers;

  const sessionSigner = buildSessionSigner(
    params.sessionPublicKey,
    params.sessionSignerType ?? "ed25519",
    env.ed25519VerifierAddress
  );

  // Rule A: CallContract(USDC_SAC) + RecipientCapPolicy
  const recipientCapParamsScVal = encodeRecipientCapParams({
    usdcToken: env.usdcTokenId,
    vault: env.demoVaultId,
    maxCapStroops: params.maxCapStroops,
    expiryLedger,
  });

  const usdcPolicies = new Map<string, xdr.ScVal>([
    [env.recipientPolicyId, recipientCapParamsScVal],
  ]);

  const usdcRuleTx = await kit.rules.add(
    createCallContractContext(env.usdcTokenId),
    VELOCE_USDC_RULE_NAME,
    [sessionSigner],
    usdcPolicies,
    expiryLedger
  );
  const usdcRuleSubmit = await kit.signAndSubmitAdmin(usdcRuleTx);
  const usdcRuleTxHash = assertTxSuccess(
    usdcRuleSubmit,
    "Attach USDC RecipientCapPolicy rule"
  );
  const usdcRuleId =
    extractCreatedRuleId(usdcRuleTx) ?? (await kit.rules.count()) - 1;

  // Rule B: CallContract(DEMO_VAULT_ID) bounded by the same expiry_ledger
  const vaultRuleTx = await kit.rules.add(
    createCallContractContext(env.demoVaultId),
    VELOCE_VAULT_RULE_NAME,
    [sessionSigner],
    new Map(),
    expiryLedger
  );
  const vaultRuleSubmit = await kit.signAndSubmitAdmin(vaultRuleTx);
  const vaultRuleTxHash = assertTxSuccess(
    vaultRuleSubmit,
    "Attach DemoVault execution rule"
  );
  const vaultRuleId =
    extractCreatedRuleId(vaultRuleTx) ?? (await kit.rules.count()) - 1;

  return {
    usdcRuleId,
    vaultRuleId,
    expiryLedger,
    usdcRuleTxHash,
    vaultRuleTxHash,
  };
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
    const activeRules = await kit.rules.list();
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

  const revokedRuleIds: number[] = [];
  const txHashes: string[] = [];

  for (const ruleId of targetRuleIds) {
    const removeTx = await kit.rules.remove(ruleId);
    const submitRes = await kit.signAndSubmitAdmin(removeTx);
    const hash = assertTxSuccess(submitRes, `Remove context rule #${ruleId}`);
    revokedRuleIds.push(ruleId);
    txHashes.push(hash);
  }

  return {
    revokedRuleIds,
    txHashes,
  };
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc as StellarRpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Api as RpcApi } from "@stellar/stellar-sdk/rpc";
import {
  Ed25519Signer,
  MemoryStorage,
  resimulateAndAssemble,
  signAuthEntryWithSigners,
  type ContextRule,
  type StoredCredential,
} from "smart-account-kit";
import {
  createVeloceKit,
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_RECIPIENT_POLICY_ID,
  DEFAULT_TESTNET_USDC_SAC,
  listAllSmartAccountRules,
  revokeExecutorRule,
} from "../src/sdk/smartAccount";

/**
 * Veloce Phase 2: Session-Key Enforcement, Negative Policy Proof & Revocation Verification
 *
 * Uses the EXISTING deployed Testnet smart account, rules (#1 USDC + #2 DemoVault),
 * V2 contracts, and `scripts/testnet-session.secret` journal created by Phase 1
 * (`scripts/verify-smart-account-policy.ts`).
 *
 * SAFETY DEFAULTS:
 * - All on-chain write stages are DISABLED by default (read-only preflight + auth-tree
 *   and simulation inspection only).
 * - Explicit confirmation env flags must be set for any write transaction:
 *     CONFIRM_DEPOSIT=1            -> Atomic DemoVault::deposit(smartAccount, amount)
 *     CONFIRM_NEGATIVE_ATTACKER=1  -> On-chain USDC::transfer(smartAccount, attacker, amount)
 *     CONFIRM_NEGATIVE_APPROVE=1   -> On-chain USDC::approve(smartAccount, spender, amount, exp)
 *     CONFIRM_REVOKE=1             -> Owner-authorized revocation of BOTH rules (#1 and #2)
 * - NEVER calls Friendbot, NEVER performs automatic USDC swaps/funding, NEVER auto-retries
 *   ambiguous transactions, and NEVER prints or leaks session/passkey/fee-payer secrets.
 */

const SESSION_STATE_PATH = path.resolve(
  process.cwd(),
  "scripts",
  "testnet-session.secret"
);
const LOCK_FILE_PATH = path.resolve(
  process.cwd(),
  "scripts",
  "testnet-session.lock.secret"
);
const DEFAULT_RP_ID = process.env.VELOCE_WEBAUTHN_RP_ID?.trim() || "localhost";
const DEFAULT_ORIGIN =
  process.env.VELOCE_WEBAUTHN_ORIGIN?.trim() || "http://localhost:3000";
const READ_ONLY_SOURCE_PUBLIC_KEY =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEFAULT_DEPOSIT_AMOUNT_STROOPS = 10_0000000n; // 10 USDC (7 decimals)
const DEFAULT_NEGATIVE_AMOUNT_STROOPS = 1_0000000n; // 1 USDC (7 decimals)
const NEGATIVE_TX_RESOURCE_FEE_STROOPS = "10000000"; // 1.0 XLM (within 2.0 XLM cap)
const AUTH_EXPIRATION_BUFFER_LEDGERS = 120;

type SessionStatus =
  | "deploying_account"
  | "account_deployed"
  | "submitting_usdc_rule"
  | "usdc_tx_ambiguous"
  | "usdc_tx_submitted_id_unverified"
  | "usdc_rule_confirmed"
  | "submitting_vault_rule"
  | "vault_tx_ambiguous"
  | "vault_tx_submitted_id_unverified"
  | "partial_usdc_only"
  | "dual_rules_installed_pending_verification"
  | "verified_dual_rules"
  | "revoked_usdc";

interface LockMetadata {
  lockId: string;
  pid: number;
  hostname: string;
  createdAt: string;
  mode: string;
}

interface SoftwareTestPasskeyMaterial {
  credentialId: string;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
}

interface SerializedStoredCredential
  extends Omit<StoredCredential, "publicKey"> {
  publicKeyBase64Url: string;
}

interface PersistedSessionState {
  version: 2;
  sessionRunId: string;
  checkpointSeq: number;
  status: SessionStatus;
  feePayerMode?: "relayer" | "configured" | "ephemeral";
  feePayerPublicKey?: string;
  smartAccountId?: string;
  credentialId: string;
  deployTxHash?: string;
  usdcRuleId?: number;
  usdcRuleTxHash?: string;
  vaultRuleId?: number | null;
  vaultRuleTxHash?: string | null;
  revokeTxHashes?: string[];
  expiryLedger?: number;
  maxCapStroops: string;
  ttlLedgers: number;
  sessionPublicKey: string;
  sessionSecret: string;
  softwareTestPasskey: SoftwareTestPasskeyMaterial;
  storedCredential?: SerializedStoredCredential;
  lastError?: string;
  contracts: {
    demoVaultId: string;
    recipientPolicyId: string;
    usdcSacId: string;
    ed25519VerifierAddress: string;
    rpcUrl: string;
  };
}

interface VerifiedJournal extends PersistedSessionState {
  smartAccountId: string;
  usdcRuleId: number;
  vaultRuleId: number;
  expiryLedger: number;
  storedCredential: SerializedStoredCredential;
}

interface PolicyConfigView {
  found: true;
  usdc_token: string;
  vault: string;
  max_cap: bigint;
  spent: bigint;
  expiry_ledger: number;
  simReadOnlyKeys: xdr.LedgerKey[];
}

interface PolicyConfigMissing {
  found: false;
  errorText: string;
}

type PolicyConfigResult = PolicyConfigView | PolicyConfigMissing;

interface EnforcementFlags {
  confirmDeposit: boolean;
  confirmNegativeAttacker: boolean;
  confirmNegativeApprove: boolean;
  confirmRevoke: boolean;
  depositAmountStroops: bigint;
  negativeAmountStroops: bigint;
  attackerAddress: string;
  spenderAddress: string;
}

const sensitiveValues = new Set<string>();

function registerSensitive(value?: string): void {
  if (value && value.length >= 8) {
    sensitiveValues.add(value);
  }
}

function sanitizeText(input: unknown): string {
  let text =
    input instanceof Error
      ? `${input.name}: ${input.message}`
      : String(input);
  text = text.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
  for (const secret of sensitiveValues) {
    if (text.includes(secret)) {
      text = text.split(secret).join("[REDACTED]");
    }
  }
  return text;
}

function isEnabledFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function parsePositiveBigIntEnv(
  name: string,
  fallback: bigint
): bigint {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a positive integer string in stroops.`);
  }
  const parsed = BigInt(raw);
  if (parsed <= 0n) {
    throw new Error(`${name} must be greater than zero.`);
  }
  return parsed;
}

function deterministicPublicKey(label: string): string {
  const seed = hash(Buffer.from(label, "utf8"));
  return Keypair.fromRawEd25519Seed(seed).publicKey();
}

function parseFlags(): EnforcementFlags {
  const depositAmountStroops = parsePositiveBigIntEnv(
    "DEPOSIT_AMOUNT_STROOPS",
    DEFAULT_DEPOSIT_AMOUNT_STROOPS
  );
  const negativeAmountStroops = parsePositiveBigIntEnv(
    "NEGATIVE_AMOUNT_STROOPS",
    DEFAULT_NEGATIVE_AMOUNT_STROOPS
  );

  const attackerAddress =
    process.env.NEGATIVE_ATTACKER_ADDRESS?.trim() ||
    deterministicPublicKey("veloce-test-attacker-recipient");
  const spenderAddress =
    process.env.NEGATIVE_SPENDER_ADDRESS?.trim() ||
    deterministicPublicKey("veloce-test-unapproved-spender");

  if (!StrKey.isValidEd25519PublicKey(attackerAddress) && !StrKey.isValidContract(attackerAddress)) {
    throw new Error(`Invalid NEGATIVE_ATTACKER_ADDRESS: ${attackerAddress}`);
  }
  if (!StrKey.isValidEd25519PublicKey(spenderAddress) && !StrKey.isValidContract(spenderAddress)) {
    throw new Error(`Invalid NEGATIVE_SPENDER_ADDRESS: ${spenderAddress}`);
  }

  return {
    confirmDeposit: isEnabledFlag(process.env.CONFIRM_DEPOSIT),
    confirmNegativeAttacker: isEnabledFlag(process.env.CONFIRM_NEGATIVE_ATTACKER),
    confirmNegativeApprove: isEnabledFlag(process.env.CONFIRM_NEGATIVE_APPROVE),
    confirmRevoke: isEnabledFlag(process.env.CONFIRM_REVOKE),
    depositAmountStroops,
    negativeAmountStroops,
    attackerAddress,
    spenderAddress,
  };
}

function acquireExclusiveLock(mode: string): LockMetadata {
  fs.mkdirSync(path.dirname(LOCK_FILE_PATH), { recursive: true });
  const meta: LockMetadata = {
    lockId: crypto.randomUUID(),
    pid: process.pid,
    hostname: os.hostname(),
    createdAt: new Date().toISOString(),
    mode,
  };
  const serialized = `${JSON.stringify(meta, null, 2)}\n`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      LOCK_FILE_PATH,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      process.platform !== "win32" ? 0o600 : 0o666
    );
    fs.writeSync(fd, serialized, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return meta;
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close cleanup failure
      }
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      let existingInfo = "(unreadable lock metadata)";
      try {
        const existing = JSON.parse(
          fs.readFileSync(LOCK_FILE_PATH, "utf8")
        ) as Partial<LockMetadata>;
        existingInfo = `pid=${existing.pid ?? "?"} host=${existing.hostname ?? "?"} mode=${existing.mode ?? "?"} createdAt=${existing.createdAt ?? "?"}`;
      } catch {
        // Keep unreadable fallback
      }
      throw new Error(
        `Refusing to run: exclusive lock ${LOCK_FILE_PATH} already exists (${existingInfo}). Stale locks are NEVER auto-removed; confirm no verification script is running, inspect scripts/testnet-session.secret, and manually remove ${LOCK_FILE_PATH} before retrying.`
      );
    }
    throw err;
  }
}

function releaseExclusiveLock(lock: LockMetadata): void {
  if (!fs.existsSync(LOCK_FILE_PATH)) {
    return;
  }
  try {
    const onDisk = JSON.parse(
      fs.readFileSync(LOCK_FILE_PATH, "utf8")
    ) as Partial<LockMetadata>;
    if (onDisk.lockId !== lock.lockId) {
      console.error(
        `[LOCK WARNING] Skipping lock cleanup: ${LOCK_FILE_PATH} lockId does not match current process ownership.`
      );
      return;
    }
    fs.unlinkSync(LOCK_FILE_PATH);
  } catch (err) {
    console.error(
      `[LOCK WARNING] Could not safely verify/remove ${LOCK_FILE_PATH}: ${sanitizeText(err)}`
    );
  }
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function fromBase64Url(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

function deserializeStoredCredential(
  serialized: SerializedStoredCredential
): StoredCredential {
  const { publicKeyBase64Url, ...rest } = serialized;
  return {
    ...rest,
    publicKey: fromBase64Url(publicKeyBase64Url),
  };
}

function writeJournalFileAtomically(state: PersistedSessionState): void {
  const dir = path.dirname(SESSION_STATE_PATH);
  const uniqueSuffix = `${process.pid}-${Date.now()}-${crypto.randomUUID()}.tmp.secret`;
  const tempPath = path.join(dir, `.testnet-session.${uniqueSuffix}`);
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  let fd: number | undefined;

  try {
    fd = fs.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      process.platform !== "win32" ? 0o600 : 0o666
    );
    fs.writeSync(fd, serialized, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    try {
      fs.renameSync(tempPath, SESSION_STATE_PATH);
    } catch (renameErr) {
      const code = (renameErr as NodeJS.ErrnoException)?.code;
      if (
        process.platform === "win32" &&
        (code === "EPERM" || code === "EACCES")
      ) {
        // Windows NTFS ACLs granted with (R,W) lack DELETE permission needed for
        // MoveFileExW/renameSync overwrite. Under our exclusive lockfile, safely flush
        // the already-validated payload in place and clean up tempPath.
        let destFd: number | undefined;
        try {
          destFd = fs.openSync(
            SESSION_STATE_PATH,
            fs.constants.O_WRONLY | fs.constants.O_TRUNC
          );
          fs.writeSync(destFd, serialized, 0, "utf8");
          fs.fsyncSync(destFd);
          fs.closeSync(destFd);
          destFd = undefined;
        } finally {
          if (destFd !== undefined) {
            try {
              fs.closeSync(destFd);
            } catch {
              // Ignore close failure
            }
          }
        }
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } else {
        throw renameErr;
      }
    }

    if (process.platform !== "win32") {
      try {
        const dirFd = fs.openSync(dir, fs.constants.O_RDONLY);
        try {
          fs.fsyncSync(dirFd);
        } finally {
          fs.closeSync(dirFd);
        }
      } catch {
        // Best-effort directory fsync
      }
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore temp cleanup failure
      }
    }
    throw err;
  }
}

function readRawJournal(): PersistedSessionState {
  if (!fs.existsSync(SESSION_STATE_PATH)) {
    throw new Error(
      `Missing execution journal at ${SESSION_STATE_PATH}. Run scripts/verify-smart-account-policy.ts first to create and verify a Testnet smart account.`
    );
  }
  const raw = fs.readFileSync(SESSION_STATE_PATH, "utf8");
  const parsed = JSON.parse(raw) as Partial<PersistedSessionState>;

  registerSensitive(parsed.sessionSecret);
  if (typeof parsed.softwareTestPasskey?.privateKeyJwk?.d === "string") {
    registerSensitive(parsed.softwareTestPasskey.privateKeyJwk.d);
  }

  if (parsed.version !== 2) {
    throw new Error(
      `Unsupported journal version (${String(parsed.version)}); expected version 2.`
    );
  }
  if (!parsed.sessionRunId || typeof parsed.checkpointSeq !== "number") {
    throw new Error("Journal missing sessionRunId or numeric checkpointSeq.");
  }
  if (!parsed.contracts?.demoVaultId || !parsed.contracts?.recipientPolicyId || !parsed.contracts?.usdcSacId) {
    throw new Error("Journal missing required V2 contract addresses.");
  }

  if (
    parsed.contracts.demoVaultId !== DEFAULT_DEMO_VAULT_ID ||
    parsed.contracts.recipientPolicyId !== DEFAULT_RECIPIENT_POLICY_ID ||
    parsed.contracts.usdcSacId !== DEFAULT_TESTNET_USDC_SAC
  ) {
    throw new Error(
      `Journal contract IDs do not match pinned V2 Testnet deployment (DemoVault=${DEFAULT_DEMO_VAULT_ID}, Policy=${DEFAULT_RECIPIENT_POLICY_ID}, USDC=${DEFAULT_TESTNET_USDC_SAC}).`
    );
  }

  return parsed as PersistedSessionState;
}

function requireVerifiedJournal(raw: PersistedSessionState): VerifiedJournal {
  if (
    !raw.smartAccountId ||
    !StrKey.isValidContract(raw.smartAccountId) ||
    raw.usdcRuleId === undefined ||
    raw.vaultRuleId === undefined ||
    raw.vaultRuleId === null ||
    raw.expiryLedger === undefined ||
    !raw.storedCredential ||
    !raw.sessionSecret ||
    !StrKey.isValidEd25519SecretSeed(raw.sessionSecret) ||
    !raw.softwareTestPasskey?.credentialId ||
    !raw.softwareTestPasskey?.privateKeyJwk?.d
  ) {
    throw new Error(
      `Journal at ${SESSION_STATE_PATH} (status "${raw.status}") is incomplete for enforcement verification.`
    );
  }

  const derivedPublic = Keypair.fromSecret(raw.sessionSecret).publicKey();
  if (derivedPublic !== raw.sessionPublicKey) {
    throw new Error(
      "Journal sessionSecret does not derive the recorded sessionPublicKey."
    );
  }

  return raw as VerifiedJournal;
}

function promoteJournalRevoked(
  expectedRunId: string,
  expectedSeq: number,
  revokeTxHashes: string[]
): PersistedSessionState {
  const onDisk = readRawJournal();
  if (onDisk.sessionRunId !== expectedRunId) {
    throw new Error("Journal sessionRunId changed concurrently; refusing update.");
  }
  if (onDisk.checkpointSeq !== expectedSeq) {
    throw new Error(
      `Journal checkpointSeq conflict (expected ${expectedSeq}, found ${onDisk.checkpointSeq}).`
    );
  }
  if (onDisk.status !== "verified_dual_rules") {
    throw new Error(
      `Journal status changed unexpectedly to "${onDisk.status}" before revoke commit.`
    );
  }

  const next: PersistedSessionState = {
    ...onDisk,
    checkpointSeq: expectedSeq + 1,
    status: "revoked_usdc",
    revokeTxHashes,
  };
  writeJournalFileAtomically(next);
  return next;
}

function derEncodeInteger(bytes: Uint8Array): Uint8Array {
  let offset = 0;
  while (offset < bytes.length - 1 && bytes[offset] === 0) {
    offset += 1;
  }
  const trimmed = bytes.subarray(offset);
  const needsZeroPrefix = (trimmed[0] & 0x80) !== 0;
  const out = new Uint8Array(
    2 + trimmed.length + (needsZeroPrefix ? 1 : 0)
  );
  out[0] = 0x02;
  out[1] = trimmed.length + (needsZeroPrefix ? 1 : 0);
  if (needsZeroPrefix) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function p1363ToDer(sig: Uint8Array): Uint8Array {
  if (sig.length !== 64) {
    throw new Error(`Expected 64-byte P-256 signature, got ${sig.length}`);
  }
  const r = derEncodeInteger(sig.subarray(0, 32));
  const s = derEncodeInteger(sig.subarray(32, 64));
  const der = new Uint8Array(2 + r.length + s.length);
  der[0] = 0x30;
  der[1] = r.length + s.length;
  der.set(r, 2);
  der.set(s, 2 + r.length);
  return der;
}

async function createSoftwareTestPasskeyAdapter(
  rpId: string,
  origin: string,
  material: SoftwareTestPasskeyMaterial
) {
  const privateKey = await crypto.webcrypto.subtle.importKey(
    "jwk",
    material.privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"]
  );
  if (typeof material.privateKeyJwk.d === "string") {
    registerSensitive(material.privateKeyJwk.d);
  }

  return {
    startRegistration: async () => {
      throw new Error(
        "Registration is disabled during Phase 2 enforcement verification."
      );
    },
    startAuthentication: async ({
      optionsJSON,
    }: {
      optionsJSON: { challenge: string; rpId?: string };
    }) => {
      const effectiveRpId = optionsJSON.rpId ?? rpId;
      const clientDataJson = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: optionsJSON.challenge,
          origin,
          crossOrigin: false,
        }),
        "utf8"
      );
      const rpIdHash = hash(Buffer.from(effectiveRpId, "utf8"));
      const flagsAndCounter = Uint8Array.from([0x05, 0x00, 0x00, 0x00, 0x01]);
      const authenticatorData = new Uint8Array(37);
      authenticatorData.set(rpIdHash, 0);
      authenticatorData.set(flagsAndCounter, 32);

      const clientDataHash = hash(clientDataJson);
      const signedBytes = new Uint8Array(
        authenticatorData.length + clientDataHash.length
      );
      signedBytes.set(authenticatorData, 0);
      signedBytes.set(clientDataHash, authenticatorData.length);

      const rawSig = new Uint8Array(
        await crypto.webcrypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          privateKey,
          signedBytes
        )
      );
      const derSig = p1363ToDer(rawSig);

      return {
        id: material.credentialId,
        rawId: material.credentialId,
        type: "public-key" as const,
        clientExtensionResults: {},
        response: {
          authenticatorData: toBase64Url(authenticatorData),
          clientDataJSON: toBase64Url(clientDataJson),
          signature: toBase64Url(derSig),
        },
      };
    },
  };
}

interface DirectFeePayer {
  keypair: Keypair;
  publicKey: string;
}

async function resolveDirectFeePayerIfPresent(
  rpc: StellarRpc.Server
): Promise<DirectFeePayer | undefined> {
  const configuredSecret =
    process.env.DEPLOYER_SECRET?.trim() ||
    process.env.RELAYER_FALLBACK_SECRET?.trim();
  if (!configuredSecret) {
    return undefined;
  }
  registerSensitive(configuredSecret);
  if (!StrKey.isValidEd25519SecretSeed(configuredSecret)) {
    throw new Error(
      "Configured DEPLOYER_SECRET / RELAYER_FALLBACK_SECRET is not a valid Stellar S... secret."
    );
  }
  const keypair = Keypair.fromSecret(configuredSecret);
  // Confirm account exists on Testnet (never auto-fund with Friendbot).
  await rpc.getAccount(keypair.publicKey());
  return { keypair, publicKey: keypair.publicKey() };
}

async function readTokenBalance(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  tokenId: string,
  accountId: string
): Promise<bigint> {
  const contract = new Contract(tokenId);
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      contract.call("balance", Address.fromString(accountId).toScVal())
    )
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim) || !sim.result?.retval) {
    throw new Error(
      `USDC_SAC::balance(${accountId}) simulation failed: ${
        RpcApi.isSimulationError(sim) ? sim.error : "missing retval"
      }`
    );
  }
  return BigInt(scValToNative(sim.result.retval));
}

async function readVaultBalance(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  vaultId: string,
  accountId: string
): Promise<bigint> {
  const contract = new Contract(vaultId);
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      contract.call("balance", Address.fromString(accountId).toScVal())
    )
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim) || !sim.result?.retval) {
    throw new Error(
      `DemoVault::balance(${accountId}) simulation failed: ${
        RpcApi.isSimulationError(sim) ? sim.error : "missing retval"
      }`
    );
  }
  return BigInt(scValToNative(sim.result.retval));
}

async function readPolicyConfig(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  policyId: string,
  smartAccountId: string,
  contextRuleId: number
): Promise<PolicyConfigResult> {
  const contract = new Contract(policyId);
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      contract.call(
        "get_config",
        Address.fromString(smartAccountId).toScVal(),
        nativeToScVal(contextRuleId, { type: "u32" })
      )
    )
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim) || !sim.result?.retval) {
    return {
      found: false,
      errorText: RpcApi.isSimulationError(sim)
        ? sim.error
        : "get_config returned no value",
    };
  }

  const decoded = scValToNative(sim.result.retval) as {
    usdc_token: string;
    vault: string;
    max_cap: bigint | number | string;
    spent: bigint | number | string;
    expiry_ledger: number;
  };
  const footprint = sim.transactionData.getFootprint();
  return {
    found: true,
    usdc_token: decoded.usdc_token,
    vault: decoded.vault,
    max_cap: BigInt(decoded.max_cap),
    spent: BigInt(decoded.spent),
    expiry_ledger: Number(decoded.expiry_ledger),
    simReadOnlyKeys: footprint.readOnly,
  };
}

function summarizeInvocation(invocation: xdr.SorobanAuthorizedInvocation): {
  contractId: string;
  fnName: string;
  args: unknown[];
  subInvocations: ReturnType<typeof summarizeInvocation>[];
} {
  const fn = invocation.function;
  if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") {
    throw new Error(
      `Expected contract function authorization, got ${fn.type}`
    );
  }
  const contractFn = fn.contractFn;
  return {
    contractId: Address.fromScAddress(contractFn.contractAddress).toString(),
    fnName: contractFn.functionName.toString(),
    args: contractFn.args.map((arg: xdr.ScVal) => scValToNative(arg)),
    subInvocations: invocation.subInvocations.map((sub: xdr.SorobanAuthorizedInvocation) =>
      summarizeInvocation(sub)
    ),
  };
}

function assertAtomicDepositAuthTree(
  entry: xdr.SorobanAuthorizationEntry,
  expected: {
    smartAccountId: string;
    demoVaultId: string;
    usdcSacId: string;
    amountStroops: bigint;
    vaultRuleId: number;
    usdcRuleId: number;
  }
): void {
  const summary = summarizeInvocation(entry.rootInvocation);

  if (
    summary.contractId !== expected.demoVaultId ||
    summary.fnName !== "deposit"
  ) {
    throw new Error(
      `Root auth invocation mismatch: expected ${expected.demoVaultId}::deposit, got ${summary.contractId}::${summary.fnName}`
    );
  }
  if (
    summary.args.length !== 2 ||
    summary.args[0] !== expected.smartAccountId ||
    BigInt(summary.args[1] as bigint | number | string) !== expected.amountStroops
  ) {
    throw new Error(
      `Root deposit args mismatch: expected [${expected.smartAccountId}, ${expected.amountStroops}], got ${JSON.stringify(
        summary.args,
        (_k, v) => (typeof v === "bigint" ? v.toString() : v)
      )}`
    );
  }
  if (summary.subInvocations.length !== 1) {
    throw new Error(
      `Expected exactly 1 nested USDC transfer sub-invocation under DemoVault::deposit, got ${summary.subInvocations.length}`
    );
  }

  const nested = summary.subInvocations[0];
  if (nested.contractId !== expected.usdcSacId || nested.fnName !== "transfer") {
    throw new Error(
      `Nested auth invocation mismatch: expected ${expected.usdcSacId}::transfer, got ${nested.contractId}::${nested.fnName}`
    );
  }
  if (
    nested.args.length !== 3 ||
    nested.args[0] !== expected.smartAccountId ||
    nested.args[1] !== expected.demoVaultId ||
    BigInt(nested.args[2] as bigint | number | string) !== expected.amountStroops
  ) {
    throw new Error(
      `Nested USDC transfer args mismatch: expected [${expected.smartAccountId}, ${expected.demoVaultId}, ${expected.amountStroops}], got ${JSON.stringify(
        nested.args,
        (_k, v) => (typeof v === "bigint" ? v.toString() : v)
      )}`
    );
  }
  if (nested.subInvocations.length !== 0) {
    throw new Error(
      `Expected zero deeper sub-invocations beneath USDC SAC transfer, got ${nested.subInvocations.length}`
    );
  }

  // Verify pre-order alignment: [vaultRuleId (index 0: root), usdcRuleId (index 1: nested)]
  const expectedRuleIds = [expected.vaultRuleId, expected.usdcRuleId];
  if (expectedRuleIds[0] !== 2 || expectedRuleIds[1] !== 1) {
    throw new Error(
      `Unexpected contextRuleIds alignment for [DemoVault, USDC]: ${JSON.stringify(expectedRuleIds)} (expected [2, 1]).`
    );
  }
}

function ruleMatchesSessionEd25519(
  rule: ContextRule,
  sessionPublicKey: string,
  ed25519VerifierAddress: string
): boolean {
  const expectedRaw = Keypair.fromPublicKey(sessionPublicKey).rawPublicKey();
  return rule.signers.some((signer: ContextRule["signers"][number]) => {
    if (signer.tag !== "External") {
      return false;
    }
    const [verifier, bytes] = signer.values;
    return (
      verifier === ed25519VerifierAddress &&
      bytes.length === expectedRaw.length &&
      bytes.every((b: number, idx: number) => b === expectedRaw[idx])
    );
  });
}

async function getContractInstanceAndCodeKeys(
  rpc: StellarRpc.Server,
  contractId: string
): Promise<xdr.LedgerKey[]> {
  const instanceKey = new Contract(contractId).getFootprint();
  const keys: xdr.LedgerKey[] = [instanceKey];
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
      const wasmHash = val.instance.executable.wasmHash;
      keys.push(
        xdr.LedgerKey.contractCode(
          new xdr.LedgerKeyContractCode({ hash: wasmHash })
        )
      );
    }
  }
  return keys;
}

async function getSmartAccountRuleFootprintKeys(
  rpc: StellarRpc.Server,
  networkPassphrase: string,
  smartAccountId: string,
  ruleId: number
): Promise<xdr.LedgerKey[]> {
  const smartAccount = new Contract(smartAccountId);
  const tx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      smartAccount.call(
        "get_context_rule",
        nativeToScVal(ruleId, { type: "u32" })
      )
    )
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim)) {
    throw new Error(
      `Failed to read context rule #${ruleId} footprint: ${sim.error}`
    );
  }
  return sim.transactionData.getFootprint().readOnly;
}

function deduplicateFootprint(
  readOnlyCandidates: xdr.LedgerKey[],
  readWriteCandidates: xdr.LedgerKey[]
): { readOnly: xdr.LedgerKey[]; readWrite: xdr.LedgerKey[] } {
  const rwMap = new Map<string, xdr.LedgerKey>();
  for (const key of readWriteCandidates) {
    rwMap.set(key.toXdr("base64"), key);
  }
  const roMap = new Map<string, xdr.LedgerKey>();
  for (const key of readOnlyCandidates) {
    const b64 = key.toXdr("base64");
    if (!rwMap.has(b64)) {
      roMap.set(b64, key);
    }
  }
  return {
    readOnly: Array.from(roMap.values()),
    readWrite: Array.from(rwMap.values()),
  };
}

async function submitDirectRpcAndPoll(
  rpc: StellarRpc.Server,
  tx: Transaction,
  feePayer: DirectFeePayer,
  label: string
): Promise<
  | { status: "SUCCESS"; hash: string; ledger: number }
  | { status: "FAILED"; hash: string; ledger?: number; resultXdr?: string }
  | { status: "AMBIGUOUS"; hash: string; reason: string }
> {
  tx.sign(feePayer.keypair);
  const sendRes = await rpc.sendTransaction(tx);
  if (sendRes.status === "ERROR") {
    throw new Error(
      `${label} rejected by RPC preflight (${sendRes.hash}): ${
        sendRes.errorResult?.toXdr("base64") ?? "sendTransaction ERROR"
      }`
    );
  }

  const hashHex = sendRes.hash;
  console.log(`  Submitted ${label} txHash: ${hashHex}`);
  const pollRes = await rpc.pollTransaction(hashHex, { attempts: 15 });

  if (pollRes.status === RpcApi.GetTransactionStatus.SUCCESS) {
    return {
      status: "SUCCESS",
      hash: hashHex,
      ledger: pollRes.ledger,
    };
  }
  if (pollRes.status === RpcApi.GetTransactionStatus.FAILED) {
    return {
      status: "FAILED",
      hash: hashHex,
      ledger: pollRes.ledger,
      resultXdr: pollRes.resultXdr?.toXdr("base64"),
    };
  }
  return {
    status: "AMBIGUOUS",
    hash: hashHex,
    reason: `Transaction confirmation timed out with status ${pollRes.status}. NEVER auto-retry; inspect Testnet RPC/Horizon for txHash=${hashHex}.`,
  };
}

async function submitViaRelayerAndPoll(
  rpc: StellarRpc.Server,
  relayerUrl: string,
  hostFunc: xdr.HostFunction,
  signedAuthEntries: xdr.SorobanAuthorizationEntry[],
  label: string
): Promise<
  | { status: "SUCCESS"; hash: string; ledger: number }
  | { status: "FAILED"; hash: string; ledger?: number; resultXdr?: string }
  | { status: "AMBIGUOUS"; hash: string; reason: string }
> {
  const res = await fetch(relayerUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      func: hostFunc.toXdr("base64"),
      auth: signedAuthEntries.map((a) => a.toXdr("base64")),
    }),
  });
  const body = (await res.json()) as {
    success?: boolean;
    hash?: string;
    error?: string;
  };
  if (!res.ok || !body.success || !body.hash) {
    throw new Error(
      `${label} relayer submission failed (HTTP ${res.status}): ${sanitizeText(
        body.error ?? "unknown relayer error"
      )}`
    );
  }
  const hashHex = body.hash.trim();
  console.log(`  Submitted ${label} via relayer txHash: ${hashHex}`);
  const pollRes = await rpc.pollTransaction(hashHex, { attempts: 15 });
  if (pollRes.status === RpcApi.GetTransactionStatus.SUCCESS) {
    return { status: "SUCCESS", hash: hashHex, ledger: pollRes.ledger };
  }
  if (pollRes.status === RpcApi.GetTransactionStatus.FAILED) {
    return {
      status: "FAILED",
      hash: hashHex,
      ledger: pollRes.ledger,
      resultXdr: pollRes.resultXdr?.toXdr("base64"),
    };
  }
  return {
    status: "AMBIGUOUS",
    hash: hashHex,
    reason: `Relayed tx confirmation timed out (${pollRes.status}). NEVER auto-retry; inspect txHash=${hashHex}.`,
  };
}

async function prepareSignedCall(params: {
  rpc: StellarRpc.Server;
  networkPassphrase: string;
  hostFunc: xdr.HostFunction;
  signer: Ed25519Signer;
  contextRuleIds: number[];
  expirationLedger: number;
  label: string;
}) {
  const recordingTx = new TransactionBuilder(
    new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"),
    { fee: BASE_FEE, networkPassphrase: params.networkPassphrase }
  )
    .addOperation(
      Operation.invokeHostFunction({ func: params.hostFunc, auth: [] })
    )
    .setTimeout(30)
    .build();

  const recordingSim = await params.rpc.simulateTransaction(recordingTx);
  if (RpcApi.isSimulationError(recordingSim)) {
    throw new Error(
      `${params.label} recording simulation failed: ${recordingSim.error}`
    );
  }

  const rawAuthEntries = recordingSim.result?.auth ?? [];
  if (rawAuthEntries.length !== 1) {
    throw new Error(
      `${params.label} expected exactly 1 auth entry from recording simulation, got ${rawAuthEntries.length}`
    );
  }

  const signedAuth = await signAuthEntryWithSigners(
    rawAuthEntries[0],
    [params.signer],
    {
      networkPassphrase: params.networkPassphrase,
      expiration: params.expirationLedger,
      contextRuleIds: params.contextRuleIds,
      authDigestScheme: "legacy-concat",
    }
  );

  const signedResimTx = new TransactionBuilder(
    new Account(READ_ONLY_SOURCE_PUBLIC_KEY, "0"),
    { fee: BASE_FEE, networkPassphrase: params.networkPassphrase }
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: params.hostFunc,
        auth: [signedAuth],
      })
    )
    .setTimeout(30)
    .build();

  const signedSim = await params.rpc.simulateTransaction(signedResimTx);

  return {
    recordingSim,
    rawAuthEntry: rawAuthEntries[0],
    signedAuthEntry: signedAuth,
    signedSim,
  };
}

function buildExplicitFailingTransaction(params: {
  sourceAccount: Account;
  networkPassphrase: string;
  hostFunc: xdr.HostFunction;
  signedAuthEntry: xdr.SorobanAuthorizationEntry;
  recordingSim: RpcApi.SimulateTransactionSuccessResponse;
  extraReadOnlyKeys: xdr.LedgerKey[];
  extraReadWriteKeys: xdr.LedgerKey[];
}): Transaction {
  const recFootprint = params.recordingSim.transactionData.getFootprint();
  const { readOnly, readWrite } = deduplicateFootprint(
    [...recFootprint.readOnly, ...params.extraReadOnlyKeys],
    [...recFootprint.readWrite, ...params.extraReadWriteKeys]
  );

  const recResources = params.recordingSim.transactionData.build().resources;
  const instructions = recResources.instructions + 25_000_000;
  const readBytes = recResources.diskReadBytes + 120_000;
  const writeBytes = recResources.writeBytes + 20_000;

  const sorobanData = new SorobanDataBuilder()
    .setFootprint(readOnly, readWrite)
    .setResources(instructions, readBytes, writeBytes)
    .setResourceFee(NEGATIVE_TX_RESOURCE_FEE_STROOPS)
    .build();

  const totalFee = (
    BigInt(BASE_FEE) + BigInt(NEGATIVE_TX_RESOURCE_FEE_STROOPS)
  ).toString();

  return new TransactionBuilder(params.sourceAccount, {
    fee: totalFee,
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: params.hostFunc,
        auth: [params.signedAuthEntry],
      })
    )
    .setSorobanData(sorobanData)
    .setTimeout(60)
    .build();
}

async function run(): Promise<void> {
  if (process.env.OZ_RELAYER_API_KEY?.trim()) {
    registerSensitive(process.env.OZ_RELAYER_API_KEY.trim());
  }
  const flags = parseFlags();
  const anyWriteEnabled =
    flags.confirmDeposit ||
    flags.confirmNegativeAttacker ||
    flags.confirmNegativeApprove ||
    flags.confirmRevoke;

  const lockMode = anyWriteEnabled ? "write-gated" : "read-only-preflight";
  const lock = acquireExclusiveLock(lockMode);

  try {
    const rawJournal = readRawJournal();
    if (rawJournal.status === "revoked_usdc") {
      console.log(
        "Journal status is already \"revoked_usdc\". No active session rules remain to test."
      );
      return;
    }
    if (rawJournal.status !== "verified_dual_rules") {
      throw new Error(
        `Journal status is "${rawJournal.status}". Reconcile via scripts/verify-smart-account-policy.ts (VELOCE_RECOVERY_ACTION=check-state) until status is "verified_dual_rules" before running Phase 2.`
      );
    }

    const journal = requireVerifiedJournal(rawJournal);
    const {
      smartAccountId,
      usdcRuleId,
      vaultRuleId,
      expiryLedger,
      sessionPublicKey,
      sessionSecret,
      contracts,
    } = journal;

    if (
      flags.attackerAddress === contracts.demoVaultId ||
      flags.attackerAddress === contracts.usdcSacId ||
      flags.attackerAddress === smartAccountId
    ) {
      throw new Error("NEGATIVE_ATTACKER_ADDRESS must differ from DemoVault, USDC SAC, and SmartAccount.");
    }

    const relayerUrl = process.env.VELOCE_RELAYER_URL?.trim() || undefined;
    const rpc = new StellarRpc.Server(contracts.rpcUrl);
    const directFeePayer = await resolveDirectFeePayerIfPresent(rpc);

    console.log("=== Veloce Phase 2: Session Enforcement Verification ===");
    console.log(
      "Execution Mode:    ",
      anyWriteEnabled
        ? "CONFIRMED WRITE STAGES ENABLED (see flags below)"
        : "READ-ONLY PREFLIGHT + AUTH-TREE DRY INSPECTION (all writes OFF by default)"
    );
    console.log("Smart Account:     ", smartAccountId);
    console.log("Session Signer:    ", sessionPublicKey);
    console.log("DemoVault:         ", contracts.demoVaultId);
    console.log("RecipientCapPolicy:", contracts.recipientPolicyId);
    console.log("USDC SAC:          ", contracts.usdcSacId);
    console.log("Confirmed Flags:   ", {
      CONFIRM_DEPOSIT: flags.confirmDeposit,
      CONFIRM_NEGATIVE_ATTACKER: flags.confirmNegativeAttacker,
      CONFIRM_NEGATIVE_APPROVE: flags.confirmNegativeApprove,
      CONFIRM_REVOKE: flags.confirmRevoke,
    });

    // -----------------------------------------------------------------------
    // 1. Read-Only Preflight (Always Runs)
    // -----------------------------------------------------------------------
    const latestLedger = await rpc.getLatestLedger();
    const remainingLedgers = expiryLedger - latestLedger.sequence;
    console.log("\n[Preflight 1] Ledger & Expiry:");
    console.log(
      `  latestLedger=${latestLedger.sequence}, expiryLedger=${expiryLedger}, remaining=${remainingLedgers}`
    );
    if (latestLedger.sequence >= expiryLedger) {
      throw new Error(
        `Session expired on-chain (latestLedger ${latestLedger.sequence} >= expiryLedger ${expiryLedger}). RecipientCapPolicy fails closed at expiryLedger.`
      );
    }

    const storage = new MemoryStorage();
    await storage.save(deserializeStoredCredential(journal.storedCredential));

    const kit = createVeloceKit({
      rpcUrl: contracts.rpcUrl,
      demoVaultId: contracts.demoVaultId,
      recipientPolicyId: contracts.recipientPolicyId,
      usdcTokenId: contracts.usdcSacId,
      ed25519VerifierAddress: contracts.ed25519VerifierAddress,
      relayerUrl: relayerUrl ?? "",
      deployerSecret: directFeePayer?.keypair.secret(),
      indexerUrl: false,
      rpId: DEFAULT_RP_ID,
      allowedOrigins: [DEFAULT_ORIGIN],
      storage,
      webAuthn: await createSoftwareTestPasskeyAdapter(
        DEFAULT_RP_ID,
        DEFAULT_ORIGIN,
        journal.softwareTestPasskey
      ),
    });
    await kit.connectWallet({
      contractId: smartAccountId,
      credentialId: journal.credentialId,
    });

    const activeRules = await listAllSmartAccountRules(kit);
    const usdcRule = activeRules.find((r) => r.id === usdcRuleId);
    const vaultRule = activeRules.find((r) => r.id === vaultRuleId);
    if (!usdcRule && !vaultRule) {
      const alreadyRevokedPolicy = await readPolicyConfig(
        rpc,
        Networks.TESTNET,
        contracts.recipientPolicyId,
        smartAccountId,
        usdcRuleId
      );
      if (
        !alreadyRevokedPolicy.found &&
        flags.confirmRevoke &&
        !flags.confirmDeposit &&
        !flags.confirmNegativeAttacker &&
        !flags.confirmNegativeApprove
      ) {
        let recentRevokeHashes: string[] = [];
        try {
          const ev = await rpc.getEvents({
            startLedger: Math.max(1, latestLedger.sequence - 5_000),
            filters: [{ contractIds: [smartAccountId] }],
            limit: 50,
          });
          recentRevokeHashes = Array.from(
            new Set(ev.events.map((item) => item.txHash).filter(Boolean))
          ).slice(-2);
        } catch {
          // Best-effort txHash lookup only
        }
        console.log("\n[Execute 4] Both rules #1 and #2 + RecipientCapPolicy::get_config are ALREADY removed on-chain.", {
          recentRevokeHashes,
          policyConfigAfter: alreadyRevokedPolicy.errorText,
        });
        promoteJournalRevoked(
          journal.sessionRunId,
          journal.checkpointSeq,
          recentRevokeHashes
        );
        console.log("  Journal synchronized to status=\"revoked_usdc\".");
        return;
      }
    }
    if (!usdcRule || !vaultRule) {
      throw new Error(
        `Expected active rules #${usdcRuleId} and #${vaultRuleId}, found IDs [${activeRules
          .map((r) => r.id)
          .join(", ")}]`
      );
    }

    if (
      !ruleMatchesSessionEd25519(
        usdcRule,
        sessionPublicKey,
        contracts.ed25519VerifierAddress
      ) ||
      !ruleMatchesSessionEd25519(
        vaultRule,
        sessionPublicKey,
        contracts.ed25519VerifierAddress
      )
    ) {
      throw new Error("Active rules do not match the journal Ed25519 session signer.");
    }
    if (
      usdcRule.valid_until !== expiryLedger ||
      vaultRule.valid_until !== expiryLedger
    ) {
      throw new Error(
        `Rule expiry mismatch: usdc=${usdcRule.valid_until}, vault=${vaultRule.valid_until}, expected=${expiryLedger}`
      );
    }

    const usdcBalanceBefore = await readTokenBalance(
      rpc,
      Networks.TESTNET,
      contracts.usdcSacId,
      smartAccountId
    );
    const vaultBalanceBefore = await readVaultBalance(
      rpc,
      Networks.TESTNET,
      contracts.demoVaultId,
      smartAccountId
    );
    const policyBefore = await readPolicyConfig(
      rpc,
      Networks.TESTNET,
      contracts.recipientPolicyId,
      smartAccountId,
      usdcRuleId
    );
    if (!policyBefore.found) {
      throw new Error(
        `RecipientCapPolicy::get_config missing for (${smartAccountId}, #${usdcRuleId}): ${policyBefore.errorText}`
      );
    }

    console.log("\n[Preflight 2] Active Rules & Balances:");
    console.log(`  USDC Rule (#${usdcRuleId}):`, {
      name: usdcRule.name,
      contextType: usdcRule.context_type,
      policies: usdcRule.policies,
      validUntil: usdcRule.valid_until,
    });
    console.log(`  Vault Rule (#${vaultRuleId}):`, {
      name: vaultRule.name,
      contextType: vaultRule.context_type,
      policies: vaultRule.policies,
      validUntil: vaultRule.valid_until,
    });
    console.log(`  SmartAccount USDC balance:  ${usdcBalanceBefore.toString()} stroops`);
    console.log(`  DemoVault user balance:     ${vaultBalanceBefore.toString()} stroops`);
    console.log(`  Policy get_config:`, {
      usdc_token: policyBefore.usdc_token,
      vault: policyBefore.vault,
      max_cap: policyBefore.max_cap.toString(),
      spent: policyBefore.spent.toString(),
      expiry_ledger: policyBefore.expiry_ledger,
    });

    // -----------------------------------------------------------------------
    // 2. Build & Inspect Authorization Trees (Dry-Run Inspection Always Runs)
    // -----------------------------------------------------------------------
    const sessionSigner = Ed25519Signer.fromSecret(
      sessionSecret,
      contracts.ed25519VerifierAddress
    );
    const authExpiration = Math.min(
      expiryLedger,
      latestLedger.sequence + AUTH_EXPIRATION_BUFFER_LEDGERS
    );

    const depositOp = new Contract(contracts.demoVaultId).call(
      "deposit",
      Address.fromString(smartAccountId).toScVal(),
      nativeToScVal(flags.depositAmountStroops, { type: "i128" })
    );
    const depositInvokeOp = depositOp as unknown as xdr.Operation;
    if (depositInvokeOp.body.type !== "invokeHostFunction") {
      throw new Error("Expected invokeHostFunction operation for DemoVault::deposit");
    }
    const depositHostFunc = depositInvokeOp.body.invokeHostFunctionOp.hostFunction;

    const preparedDeposit = await prepareSignedCall({
      rpc,
      networkPassphrase: Networks.TESTNET,
      hostFunc: depositHostFunc,
      signer: sessionSigner,
      contextRuleIds: [vaultRuleId, usdcRuleId], // [2, 1]
      expirationLedger: authExpiration,
      label: "DemoVault::deposit",
    });

    assertAtomicDepositAuthTree(preparedDeposit.rawAuthEntry, {
      smartAccountId,
      demoVaultId: contracts.demoVaultId,
      usdcSacId: contracts.usdcSacId,
      amountStroops: flags.depositAmountStroops,
      vaultRuleId,
      usdcRuleId,
    });

    const depositAuthTree = summarizeInvocation(
      preparedDeposit.signedAuthEntry.rootInvocation
    );
    console.log("\n[Inspection 1] Atomic DemoVault::deposit Auth Tree (contextRuleIds=[2, 1]):");
    console.log(
      JSON.stringify(
        depositAuthTree,
        (_k, v) => (typeof v === "bigint" ? v.toString() : v),
        2
      )
    );
    if (RpcApi.isSimulationError(preparedDeposit.signedSim)) {
      console.log(
        `  Signed simulation status: FAILED (${sanitizeText(
          preparedDeposit.signedSim.error
        )})`
      );
      if (usdcBalanceBefore < flags.depositAmountStroops) {
        console.log(
          `  NOTE: Smart account USDC balance (${usdcBalanceBefore}) < deposit amount (${flags.depositAmountStroops}). Fund Testnet USDC first before setting CONFIRM_DEPOSIT=1.`
        );
      }
    } else {
      console.log("  Signed simulation status: SUCCESS (ready for atomic on-chain deposit)");
    }

    // Negative Test A preparation: USDC::transfer(smartAccount, attacker, amount)
    const attackerTransferOp = new Contract(contracts.usdcSacId).call(
      "transfer",
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(flags.attackerAddress).toScVal(),
      nativeToScVal(flags.negativeAmountStroops, { type: "i128" })
    );
    const attackerInvokeOp = attackerTransferOp as unknown as xdr.Operation;
    if (attackerInvokeOp.body.type !== "invokeHostFunction") {
      throw new Error("Expected invokeHostFunction operation for USDC::transfer");
    }
    const attackerHostFunc = attackerInvokeOp.body.invokeHostFunctionOp.hostFunction;
    const preparedAttacker = await prepareSignedCall({
      rpc,
      networkPassphrase: Networks.TESTNET,
      hostFunc: attackerHostFunc,
      signer: sessionSigner,
      contextRuleIds: [usdcRuleId], // [1]
      expirationLedger: authExpiration,
      label: "Negative::USDC::transfer(attacker)",
    });
    if (!RpcApi.isSimulationError(preparedAttacker.signedSim)) {
      throw new Error(
        "CRITICAL SECURITY FAILURE: Attacker transfer simulation did NOT fail!"
      );
    }
    console.log("\n[Inspection 2] Negative Test A (USDC::transfer -> attacker, contextRuleIds=[1]):");
    console.log(
      `  Signed simulation status: REJECTED as expected -> ${sanitizeText(
        preparedAttacker.signedSim.error
      )}`
    );

    // Negative Test B preparation: USDC::approve(smartAccount, spender, amount, expLedger)
    const approveOp = new Contract(contracts.usdcSacId).call(
      "approve",
      Address.fromString(smartAccountId).toScVal(),
      Address.fromString(flags.spenderAddress).toScVal(),
      nativeToScVal(flags.negativeAmountStroops, { type: "i128" }),
      nativeToScVal(authExpiration, { type: "u32" })
    );
    const approveInvokeOp = approveOp as unknown as xdr.Operation;
    if (approveInvokeOp.body.type !== "invokeHostFunction") {
      throw new Error("Expected invokeHostFunction operation for USDC::approve");
    }
    const approveHostFunc = approveInvokeOp.body.invokeHostFunctionOp.hostFunction;
    const preparedApprove = await prepareSignedCall({
      rpc,
      networkPassphrase: Networks.TESTNET,
      hostFunc: approveHostFunc,
      signer: sessionSigner,
      contextRuleIds: [usdcRuleId], // [1]
      expirationLedger: authExpiration,
      label: "Negative::USDC::approve",
    });
    if (!RpcApi.isSimulationError(preparedApprove.signedSim)) {
      throw new Error(
        "CRITICAL SECURITY FAILURE: USDC::approve simulation did NOT fail!"
      );
    }
    console.log("\n[Inspection 3] Negative Test B (USDC::approve, contextRuleIds=[1]):");
    console.log(
      `  Signed simulation status: REJECTED as expected -> ${sanitizeText(
        preparedApprove.signedSim.error
      )}`
    );

    if (!anyWriteEnabled) {
      console.log(
        "\nPreflight + dry-run auth-tree inspection completed with ZERO Testnet transactions submitted."
      );
      return;
    }

    // -----------------------------------------------------------------------
    // 3. Confirmed Write Stages
    // -----------------------------------------------------------------------
    let currentUsdcBalance = usdcBalanceBefore;
    let currentVaultBalance = vaultBalanceBefore;
    let currentSpent = policyBefore.spent;

    // Stage 1: Atomic DemoVault::deposit
    if (flags.confirmDeposit) {
      console.log("\n[Execute 1] Atomic DemoVault::deposit(smartAccount, amount)...");
      if (currentUsdcBalance < flags.depositAmountStroops) {
        throw new Error(
          `Cannot execute deposit: SmartAccount USDC balance (${currentUsdcBalance}) < requested deposit (${flags.depositAmountStroops}). Fund Testnet USDC first.`
        );
      }
      if (currentSpent + flags.depositAmountStroops > policyBefore.max_cap) {
        throw new Error(
          `Cannot execute deposit: spent (${currentSpent}) + deposit (${flags.depositAmountStroops}) exceeds max_cap (${policyBefore.max_cap}).`
        );
      }
      if (RpcApi.isSimulationError(preparedDeposit.signedSim)) {
        throw new Error(
          `Refusing deposit submission because signed simulation failed: ${sanitizeText(
            preparedDeposit.signedSim.error
          )}`
        );
      }

      let depositResult:
        | { status: "SUCCESS"; hash: string; ledger: number }
        | { status: "FAILED"; hash: string; ledger?: number; resultXdr?: string }
        | { status: "AMBIGUOUS"; hash: string; reason: string };

      if (relayerUrl && !directFeePayer) {
        depositResult = await submitViaRelayerAndPoll(
          rpc,
          relayerUrl,
          depositHostFunc,
          [preparedDeposit.signedAuthEntry],
          "DemoVault::deposit"
        );
      } else if (directFeePayer) {
        const sourceAccount = await rpc.getAccount(directFeePayer.publicKey);
        const assembledDepositTx = await resimulateAndAssemble(
          { rpc, networkPassphrase: Networks.TESTNET, timeoutInSeconds: 60 },
          sourceAccount,
          depositHostFunc,
          [preparedDeposit.signedAuthEntry]
        );
        depositResult = await submitDirectRpcAndPoll(
          rpc,
          assembledDepositTx,
          directFeePayer,
          "DemoVault::deposit"
        );
      } else {
        throw new Error(
          "CONFIRM_DEPOSIT=1 requires DEPLOYER_SECRET / RELAYER_FALLBACK_SECRET or VELOCE_RELAYER_URL."
        );
      }

      if (depositResult.status === "AMBIGUOUS") {
        throw new Error(depositResult.reason);
      }
      if (depositResult.status !== "SUCCESS") {
        throw new Error(
          `Atomic DemoVault::deposit FAILED on-chain (${depositResult.hash}): ${
            depositResult.resultXdr ?? "no resultXdr"
          }`
        );
      }

      const afterUsdc = await readTokenBalance(
        rpc,
        Networks.TESTNET,
        contracts.usdcSacId,
        smartAccountId
      );
      const afterVault = await readVaultBalance(
        rpc,
        Networks.TESTNET,
        contracts.demoVaultId,
        smartAccountId
      );
      const afterPolicy = await readPolicyConfig(
        rpc,
        Networks.TESTNET,
        contracts.recipientPolicyId,
        smartAccountId,
        usdcRuleId
      );
      if (!afterPolicy.found) {
        throw new Error("Policy config unexpectedly missing after deposit.");
      }
      if (
        afterUsdc !== currentUsdcBalance - flags.depositAmountStroops ||
        afterVault !== currentVaultBalance + flags.depositAmountStroops ||
        afterPolicy.spent !== currentSpent + flags.depositAmountStroops
      ) {
        throw new Error(
          `Post-deposit state mismatch: usdc=${afterUsdc}, vault=${afterVault}, spent=${afterPolicy.spent}`
        );
      }

      currentUsdcBalance = afterUsdc;
      currentVaultBalance = afterVault;
      currentSpent = afterPolicy.spent;
      console.log(
        `  CONFIRMED ON-CHAIN (ledger ${depositResult.ledger}, tx ${depositResult.hash}):`
      );
      console.log(
        `    USDC balance: ${currentUsdcBalance}, DemoVault balance: ${currentVaultBalance}, Policy spent: ${currentSpent}`
      );
    }

    // Collect shared __check_auth footprint keys if any on-chain negative test is enabled
    let checkAuthExtraReadOnly: xdr.LedgerKey[] = [];
    let checkAuthExtraReadWrite: xdr.LedgerKey[] = [];
    if (flags.confirmNegativeAttacker || flags.confirmNegativeApprove) {
      if (!directFeePayer) {
        throw new Error(
          "On-chain negative test submission requires DEPLOYER_SECRET or RELAYER_FALLBACK_SECRET for direct RPC submission (relayers drop simulation-failing transactions before submission)."
        );
      }
      const ruleKeys = await getSmartAccountRuleFootprintKeys(
        rpc,
        Networks.TESTNET,
        smartAccountId,
        usdcRuleId
      );
      const verifierKeys = await getContractInstanceAndCodeKeys(
        rpc,
        contracts.ed25519VerifierAddress
      );
      const policyKeys = policyBefore.simReadOnlyKeys;
      const policyNonInstanceKeys = policyKeys.filter(
        (k) =>
          k.type !== "contractData" ||
          k.contractData.key.type !== "scvLedgerKeyContractInstance"
      );
      checkAuthExtraReadOnly = [...ruleKeys, ...verifierKeys, ...policyKeys];
      checkAuthExtraReadWrite = [...policyNonInstanceKeys];
    }

    // Stage 2: Negative Test A (USDC::transfer to attacker)
    if (flags.confirmNegativeAttacker && directFeePayer) {
      console.log("\n[Execute 2] Submitting Negative Test A (USDC::transfer -> attacker) on-chain...");
      const sourceAccount = await rpc.getAccount(directFeePayer.publicKey);
      const negTx = buildExplicitFailingTransaction({
        sourceAccount,
        networkPassphrase: Networks.TESTNET,
        hostFunc: attackerHostFunc,
        signedAuthEntry: preparedAttacker.signedAuthEntry,
        recordingSim: preparedAttacker.recordingSim,
        extraReadOnlyKeys: checkAuthExtraReadOnly,
        extraReadWriteKeys: checkAuthExtraReadWrite,
      });

      const negRes = await submitDirectRpcAndPoll(
        rpc,
        negTx,
        directFeePayer,
        "Negative::USDC::transfer(attacker)"
      );
      if (negRes.status === "AMBIGUOUS") {
        throw new Error(negRes.reason);
      }
      if (negRes.status !== "FAILED") {
        throw new Error(
          `CRITICAL SECURITY FAILURE: Attacker transfer SUCCEEDED on-chain (${negRes.hash})!`
        );
      }

      const postUsdc = await readTokenBalance(
        rpc,
        Networks.TESTNET,
        contracts.usdcSacId,
        smartAccountId
      );
      const postVault = await readVaultBalance(
        rpc,
        Networks.TESTNET,
        contracts.demoVaultId,
        smartAccountId
      );
      const postPolicy = await readPolicyConfig(
        rpc,
        Networks.TESTNET,
        contracts.recipientPolicyId,
        smartAccountId,
        usdcRuleId
      );
      if (
        !postPolicy.found ||
        postUsdc !== currentUsdcBalance ||
        postVault !== currentVaultBalance ||
        postPolicy.spent !== currentSpent
      ) {
        throw new Error("State changed unexpectedly after failed attacker transfer!");
      }
      console.log(
        `  CONFIRMED ON-CHAIN REJECTION (FAILED ledger ${negRes.ledger}, tx ${negRes.hash}); balances & spent unchanged (${currentSpent}).`
      );
    }

    // Stage 3: Negative Test B (USDC::approve)
    if (flags.confirmNegativeApprove && directFeePayer) {
      console.log("\n[Execute 3] Submitting Negative Test B (USDC::approve) on-chain...");
      const sourceAccount = await rpc.getAccount(directFeePayer.publicKey);
      const approveTx = buildExplicitFailingTransaction({
        sourceAccount,
        networkPassphrase: Networks.TESTNET,
        hostFunc: approveHostFunc,
        signedAuthEntry: preparedApprove.signedAuthEntry,
        recordingSim: preparedApprove.recordingSim,
        extraReadOnlyKeys: checkAuthExtraReadOnly,
        extraReadWriteKeys: checkAuthExtraReadWrite,
      });

      const approveRes = await submitDirectRpcAndPoll(
        rpc,
        approveTx,
        directFeePayer,
        "Negative::USDC::approve"
      );
      if (approveRes.status === "AMBIGUOUS") {
        throw new Error(approveRes.reason);
      }
      if (approveRes.status !== "FAILED") {
        throw new Error(
          `CRITICAL SECURITY FAILURE: USDC::approve SUCCEEDED on-chain (${approveRes.hash})!`
        );
      }

      const postUsdc = await readTokenBalance(
        rpc,
        Networks.TESTNET,
        contracts.usdcSacId,
        smartAccountId
      );
      const postVault = await readVaultBalance(
        rpc,
        Networks.TESTNET,
        contracts.demoVaultId,
        smartAccountId
      );
      const postPolicy = await readPolicyConfig(
        rpc,
        Networks.TESTNET,
        contracts.recipientPolicyId,
        smartAccountId,
        usdcRuleId
      );
      if (
        !postPolicy.found ||
        postUsdc !== currentUsdcBalance ||
        postVault !== currentVaultBalance ||
        postPolicy.spent !== currentSpent
      ) {
        throw new Error("State changed unexpectedly after failed USDC::approve!");
      }
      console.log(
        `  CONFIRMED ON-CHAIN REJECTION (FAILED ledger ${approveRes.ledger}, tx ${approveRes.hash}); balances & spent unchanged (${currentSpent}).`
      );
    }

    // Stage 4: Owner-Authorized Revocation (BOTH rules #1 and #2)
    if (flags.confirmRevoke) {
      console.log("\n[Execute 4] Owner-authorized revocation of rules #1 and #2...");
      if (!relayerUrl && !directFeePayer) {
        throw new Error(
          "CONFIRM_REVOKE=1 requires DEPLOYER_SECRET / RELAYER_FALLBACK_SECRET or VELOCE_RELAYER_URL."
        );
      }
      const revokeResult = await revokeExecutorRule(
        kit,
        { ruleIds: [usdcRuleId, vaultRuleId] },
        {
          demoVaultId: contracts.demoVaultId,
          recipientPolicyId: contracts.recipientPolicyId,
          usdcTokenId: contracts.usdcSacId,
          ed25519VerifierAddress: contracts.ed25519VerifierAddress,
          rpcUrl: contracts.rpcUrl,
          relayerUrl: relayerUrl ?? "",
        }
      );

      const postRevokeRules = await listAllSmartAccountRules(kit);
      const remainingSessionRule = postRevokeRules.find(
        (r) => r.id === usdcRuleId || r.id === vaultRuleId
      );
      if (remainingSessionRule) {
        throw new Error(
          `Rule #${remainingSessionRule.id} still active on-chain after revokeExecutorRule!`
        );
      }
      const postRevokePolicy = await readPolicyConfig(
        rpc,
        Networks.TESTNET,
        contracts.recipientPolicyId,
        smartAccountId,
        usdcRuleId
      );
      if (postRevokePolicy.found) {
        throw new Error(
          `RecipientCapPolicy::get_config still exists for rule #${usdcRuleId} after revocation!`
        );
      }

      console.log("  CONFIRMED ON-CHAIN REVOCATION:", {
        revokedRuleIds: revokeResult.revokedRuleIds,
        txHashes: revokeResult.txHashes,
        policyConfigAfter: postRevokePolicy.errorText,
      });
      promoteJournalRevoked(
        journal.sessionRunId,
        journal.checkpointSeq,
        revokeResult.txHashes
      );
      console.log("  Journal synchronized to status=\"revoked_usdc\".");
    }
  } finally {
    releaseExclusiveLock(lock);
  }
}

run().catch((err) => {
  console.error("ENFORCEMENT VERIFICATION FAILED:", sanitizeText(err));
  process.exitCode = 1;
});

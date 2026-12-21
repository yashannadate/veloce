/**
 * Minimal Testnet integration script verifying:
 * 1. Fresh smart-account deployment via smart-account-kit@0.11.1 + stellar-accounts@0.7.3
 *    using a software-generated P-256 WebAuthn test credential
 * 2. Sequential installation of:
 *    - Tx 2: CallContract(USDC_SAC) + RecipientCapPolicy
 *    - Tx 3: CallContract(DemoVault) bounded by matching expiry_ledger
 * 3. On-chain rule inspection & read-only RecipientCapPolicy::get_config verification
 * 4. Real exclusive OS lockfile (`scripts/testnet-session.lock.secret`) + crash-safe
 *    execution journal (`scripts/testnet-session.secret`), with explicit recovery via
 *    VELOCE_RECOVERY_ACTION ('check-state', 'complete-vault', 'revoke-usdc').
 *
 * Security & scope notes:
 * - Uses a software P-256 WebCrypto credential (NOT a real browser/hardware passkey).
 *   Does NOT verify browser or hardware passkey UX.
 * - Never prints, commits, or embeds private keys/secrets in logs or error messages.
 * - Performs NO USDC deposits, token transfers, vault withdrawals, or session transactions.
 *
 * Run manually:
 *   npx --yes tsx scripts/verify-smart-account-policy.ts
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  hash,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Server as RpcServer, Api as RpcApi } from "@stellar/stellar-sdk/rpc";
import {
  MemoryStorage,
  createEd25519Signer,
  type ContextRule,
  type StoredCredential,
} from "smart-account-kit";
import {
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_RECIPIENT_POLICY_ID,
  DEFAULT_TESTNET_ED25519_VERIFIER,
  DEFAULT_TESTNET_USDC_SAC,
  RuleSubmissionAmbiguousError,
  VELOCE_USDC_RULE_NAME,
  VELOCE_VAULT_RULE_NAME,
  createVeloceKit,
  createWallet,
  listAllSmartAccountRules,
  resolveDemoVaultRuleId,
  resolveUsdcPolicyRuleId,
  revokeExecutorRule,
  submitDemoVaultRule,
  submitUsdcPolicyRule,
} from "../src/sdk/smartAccount";

const FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEFAULT_RP_ID = "localhost";
const DEFAULT_ORIGIN = "http://localhost:3000";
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
const READ_ONLY_SIM_PUBLIC_KEY = Keypair.fromRawEd25519Seed(
  hash(Buffer.from("veloce-read-only-sim", "utf8"))
).publicKey();

type SessionStatus =
  | "deploying_account"
  | "account_deployed"
  | "submitting_usdc_rule"
  | "usdc_tx_ambiguous"
  | "usdc_tx_submitted_id_unverified"
  | "usdc_rule_confirmed"
  | "submitting_vault_rule"
  | "partial_usdc_only"
  | "vault_tx_ambiguous"
  | "vault_tx_submitted_id_unverified"
  | "dual_rules_installed_pending_verification"
  | "verified_dual_rules"
  | "revoked_usdc";

type RecoveryAction = "check-state" | "complete-vault" | "revoke-usdc";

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

interface JournalHandle {
  sessionRunId: string;
  checkpointSeq: number;
}

/** Tracks runtime secret values solely so sanitizeText() can redact them from any output. */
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
    // O_CREAT | O_EXCL enforces atomic OS-level mutual exclusion on Windows NTFS & POSIX.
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
        // Ignore close error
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
        `Refusing to run: exclusive lock ${LOCK_FILE_PATH} already exists (${existingInfo}). Another run may be active, or an earlier crash left a stale lock. Stale locks are NEVER auto-removed; confirm no verification process is running, inspect scripts/testnet-session.secret, and manually remove ${LOCK_FILE_PATH} before retrying.`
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

/** Converts WebCrypto IEEE P1363 64-byte (r || s) P-256 signature to ASN.1 DER. */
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

/**
 * Software-generated WebAuthn P-256 (secp256r1) TEST credential adapter for Node.js.
 *
 * SDK compatibility note (`smart-account-kit@0.11.1/dist/utils.js`):
 * `extractPublicKeyFromAttestation(response)` reads `response.publicKey` (raw 65-byte
 * P-256 or SPKI base64url, validated via `crypto.subtle.importKey`) and does not parse
 * `response.attestationObject`, so passing an empty `attestationObject` alongside raw
 * `response.publicKey` is explicitly supported by the installed SDK.
 *
 * IMPORTANT: This simulates a passkey in software for Node verification and is NOT a
 * real browser or hardware passkey.
 */
async function createSoftwareTestPasskeyAdapter(
  rpId: string,
  origin: string,
  existing?: SoftwareTestPasskeyMaterial
) {
  let publicKey: crypto.webcrypto.CryptoKey;
  let privateKey: crypto.webcrypto.CryptoKey;
  let credentialId: string;
  let publicKeyJwk: JsonWebKey;
  let privateKeyJwk: JsonWebKey;

  if (existing) {
    publicKey = await crypto.webcrypto.subtle.importKey(
      "jwk",
      existing.publicKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["verify"]
    );
    privateKey = await crypto.webcrypto.subtle.importKey(
      "jwk",
      existing.privateKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign"]
    );
    credentialId = existing.credentialId;
    publicKeyJwk = existing.publicKeyJwk;
    privateKeyJwk = existing.privateKeyJwk;
    if (typeof existing.privateKeyJwk.d === "string") {
      registerSensitive(existing.privateKeyJwk.d);
    }
  } else {
    const generated = await crypto.webcrypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    );
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;
    credentialId = toBase64Url(crypto.randomBytes(32));
    publicKeyJwk = await crypto.webcrypto.subtle.exportKey("jwk", publicKey);
    privateKeyJwk = await crypto.webcrypto.subtle.exportKey("jwk", privateKey);
    if (typeof privateKeyJwk.d === "string") {
      registerSensitive(privateKeyJwk.d);
    }
  }

  const rawPublicKey = new Uint8Array(
    await crypto.webcrypto.subtle.exportKey("raw", publicKey)
  );

  return {
    credentialId,
    material: {
      credentialId,
      publicKeyJwk,
      privateKeyJwk,
    } satisfies SoftwareTestPasskeyMaterial,
    startRegistration: async ({
      optionsJSON,
    }: {
      optionsJSON: { challenge: string };
    }) => {
      const clientDataJson = Buffer.from(
        JSON.stringify({
          type: "webauthn.create",
          challenge: optionsJSON.challenge,
          origin,
          crossOrigin: false,
        }),
        "utf8"
      );

      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key" as const,
        clientExtensionResults: {},
        response: {
          clientDataJSON: toBase64Url(clientDataJson),
          attestationObject: toBase64Url(new Uint8Array(0)),
          publicKey: toBase64Url(rawPublicKey),
          publicKeyAlgorithm: -7,
          transports: ["internal" as const],
        },
      };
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
      // Flags 0x05 = UP (0x01) | UV (0x04), signCount = 1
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
        id: credentialId,
        rawId: credentialId,
        type: "public-key" as const,
        clientExtensionResults: {},
        response: {
          clientDataJSON: toBase64Url(clientDataJson),
          authenticatorData: toBase64Url(authenticatorData),
          signature: toBase64Url(derSig),
          userHandle: "",
        },
      };
    },
  };
}

function parseKeypairSafely(secret: string, label: string): Keypair {
  registerSensitive(secret);
  try {
    return Keypair.fromSecret(secret);
  } catch {
    throw new Error(
      `Invalid ${label} format: expected a valid Stellar S... secret key`
    );
  }
}

function parsePositiveBigInt(value: string, label: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a positive integer string`);
  }
  const parsed = BigInt(value);
  if (parsed <= 0n) {
    throw new Error(`${label} must be strictly greater than zero`);
  }
  return parsed;
}

function serializeStoredCredential(
  cred: StoredCredential
): SerializedStoredCredential {
  const { publicKey, ...rest } = cred;
  return {
    ...rest,
    publicKeyBase64Url: toBase64Url(publicKey),
  };
}

function deserializeStoredCredential(
  raw: SerializedStoredCredential
): StoredCredential {
  const { publicKeyBase64Url, ...rest } = raw;
  return {
    ...rest,
    publicKey: fromBase64Url(publicKeyBase64Url),
  };
}

function registerJournalSecrets(state: Partial<PersistedSessionState>): void {
  registerSensitive(state.sessionSecret);
  if (typeof state.softwareTestPasskey?.privateKeyJwk?.d === "string") {
    registerSensitive(state.softwareTestPasskey.privateKeyJwk.d);
  }
}

function loadExistingSessionState(): PersistedSessionState | null {
  if (!fs.existsSync(SESSION_STATE_PATH)) {
    return null;
  }

  let parsed: PersistedSessionState;
  try {
    parsed = JSON.parse(
      fs.readFileSync(SESSION_STATE_PATH, "utf8")
    ) as PersistedSessionState;
  } catch {
    throw new Error(
      `Existing session journal at ${SESSION_STATE_PATH} could not be parsed cleanly. Inspect or archive it manually; refusing to overwrite.`
    );
  }

  registerJournalSecrets(parsed);
  return parsed;
}

function createInitialJournalAtomically(
  payload: PersistedSessionState
): JournalHandle {
  fs.mkdirSync(path.dirname(SESSION_STATE_PATH), { recursive: true });
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  // Atomic exclusive creation ("wx") prevents overwriting any existing session.
  fs.writeFileSync(SESSION_STATE_PATH, serialized, {
    encoding: "utf8",
    flag: "wx",
    ...(process.platform !== "win32" ? { mode: 0o600 } : {}),
  });
  return {
    sessionRunId: payload.sessionRunId,
    checkpointSeq: payload.checkpointSeq,
  };
}

function advanceJournalAtomically(
  handle: JournalHandle,
  expectedStatuses: readonly SessionStatus[],
  updater: (prev: PersistedSessionState) => Omit<PersistedSessionState, "checkpointSeq">
): PersistedSessionState {
  const current = loadExistingSessionState();
  if (!current) {
    throw new Error(
      `Execution journal missing at ${SESSION_STATE_PATH}; refusing to fabricate state.`
    );
  }
  if (
    current.version !== 2 ||
    current.sessionRunId !== handle.sessionRunId ||
    current.checkpointSeq !== handle.checkpointSeq
  ) {
    throw new Error(
      `Journal concurrency/version mismatch at ${SESSION_STATE_PATH} (expected run ${handle.sessionRunId} seq ${handle.checkpointSeq}, found run ${current.sessionRunId} seq ${current.checkpointSeq}).`
    );
  }
  if (!expectedStatuses.includes(current.status)) {
    throw new Error(
      `Unexpected journal status "${current.status}" at checkpoint ${current.checkpointSeq}; expected one of [${expectedStatuses.join(", ")}].`
    );
  }

  const next: PersistedSessionState = {
    ...updater(current),
    checkpointSeq: current.checkpointSeq + 1,
  };
  registerJournalSecrets(next);

  const dir = path.dirname(SESSION_STATE_PATH);
  // Keep *.secret suffix so even an interrupted temp file matches .gitignore's *.secret rule.
  const tmpName = `testnet-session.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp.secret`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(next, null, 2)}\n`;

  let fd: number | undefined;
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      process.platform !== "win32" ? 0o600 : 0o666
    );
    fs.writeSync(fd, serialized, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.renameSync(tmpPath, SESSION_STATE_PATH);
    } catch (renameErr) {
      const code = (renameErr as NodeJS.ErrnoException)?.code;
      if (
        process.platform === "win32" &&
        (code === "EPERM" || code === "EACCES")
      ) {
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
              // Ignore close error
            }
          }
        }
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } else {
        throw renameErr;
      }
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error during cleanup
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup error
    }
    throw err;
  }

  handle.checkpointSeq = next.checkpointSeq;
  return next;
}

function printSessionFileSecurityNote(): void {
  console.log(
    `Execution journal + secrets retained in ${SESSION_STATE_PATH} (git-ignored via *.secret; secrets omitted from stdout).`
  );
  if (process.platform === "win32") {
    console.log(
      "  Windows NTFS notice: Node's POSIX mode 0o600 does NOT restrict NTFS ACLs on Windows (inherited folder permissions remain). Restrict access with: icacls scripts\\testnet-session.secret /inheritance:r /grant:r \"$($env:USERNAME):(M)\" and delete this file when verification finishes."
    );
  }
}

function resolveRecoveryAction(): RecoveryAction | undefined {
  const raw = process.env.VELOCE_RECOVERY_ACTION?.trim();
  if (!raw) {
    return undefined;
  }
  if (raw === "check-state" || raw === "complete-vault" || raw === "revoke-usdc") {
    return raw;
  }
  throw new Error(
    `Unsupported VELOCE_RECOVERY_ACTION "${raw}". Allowed values: check-state, complete-vault, revoke-usdc.`
  );
}

function describeRecoveryGuidance(state: PersistedSessionState): string {
  switch (state.status) {
    case "deploying_account": {
      const feePayerHint = state.feePayerPublicKey
        ? ` Check fee-payer ${state.feePayerPublicKey} on Horizon/Testnet Explorer (https://horizon-testnet.stellar.org/accounts/${state.feePayerPublicKey}/transactions) before archiving/removing this journal.`
        : " Inspect your Testnet deployer's transaction history before archiving/removing this journal.";
      return `Account deployment started and did not complete cleanly (an absent tx hash does NOT prove deployment failed).${feePayerHint}`;
    }
    case "account_deployed":
      return "Smart account deployed cleanly, before any rule installation. Run VELOCE_RECOVERY_ACTION=check-state to inspect on-chain state or archive this journal.";
    case "submitting_usdc_rule":
    case "usdc_tx_ambiguous":
    case "usdc_tx_submitted_id_unverified":
      return "USDC rule submission is unconfirmed/unverified. Run VELOCE_RECOVERY_ACTION=check-state first to inspect tx status and on-chain rules before retrying.";
    case "usdc_rule_confirmed":
    case "partial_usdc_only":
      return `Only USDC rule #${state.usdcRuleId ?? "?"} is installed (DemoVault rule did not commit). Run VELOCE_RECOVERY_ACTION=complete-vault (if before expiryLedger ${state.expiryLedger ?? "?"}) or VELOCE_RECOVERY_ACTION=revoke-usdc.`;
    case "submitting_vault_rule":
    case "vault_tx_ambiguous":
    case "vault_tx_submitted_id_unverified":
      return `DemoVault transaction ${state.vaultRuleTxHash ? `(tx ${state.vaultRuleTxHash}) ` : ""}may already have committed. Do NOT install DemoVault again yet; run VELOCE_RECOVERY_ACTION=check-state first to verify tx status and active on-chain rules.`;
    case "dual_rules_installed_pending_verification":
      return "Both rules committed, but final read-back verification has not passed yet. Run VELOCE_RECOVERY_ACTION=check-state to complete on-chain read-back verification.";
    case "verified_dual_rules":
    case "revoked_usdc":
      return `Session already reached terminal state "${state.status}". Archive or remove ${SESSION_STATE_PATH} only if you intentionally want a new Testnet verification account.`;
  }
}

function validateRecoveryJournal(
  state: PersistedSessionState
): { maxCapStroops: bigint } {
  if (state.version !== 2) {
    throw new Error(
      `Unsupported journal version at ${SESSION_STATE_PATH}; expected version 2.`
    );
  }
  if (
    !state.sessionRunId ||
    typeof state.checkpointSeq !== "number" ||
    !state.credentialId ||
    !state.sessionPublicKey ||
    !state.sessionSecret ||
    !state.softwareTestPasskey ||
    !Number.isInteger(state.ttlLedgers) ||
    state.ttlLedgers <= 0 ||
    !state.contracts?.demoVaultId ||
    !state.contracts?.recipientPolicyId ||
    !state.contracts?.usdcSacId ||
    !state.contracts?.ed25519VerifierAddress ||
    !state.contracts?.rpcUrl
  ) {
    throw new Error(
      `Journal at ${SESSION_STATE_PATH} is missing required recovery metadata.`
    );
  }
  if (!state.maxCapStroops) {
    throw new Error(
      `Journal at ${SESSION_STATE_PATH} is missing saved maxCapStroops; refusing recovery with ambient environment defaults.`
    );
  }
  const savedCap = parsePositiveBigInt(
    state.maxCapStroops,
    "journal maxCapStroops"
  );
  if (
    process.env.MAX_CAP_STROOPS?.trim() &&
    process.env.MAX_CAP_STROOPS.trim() !== state.maxCapStroops
  ) {
    console.warn(
      `[Recovery] Ignoring current MAX_CAP_STROOPS env override; using saved original cap ${savedCap.toString()} stroops from journal.`
    );
  }
  return { maxCapStroops: savedCap };
}

function resolveSessionKeypair(): {
  keypair: Keypair;
  source: "env" | "generated";
} {
  const configuredSecret = process.env.SESSION_SECRET?.trim();
  const configuredPublic = process.env.SESSION_PUBLIC_KEY?.trim();

  if (configuredPublic && !configuredSecret) {
    throw new Error(
      "SESSION_PUBLIC_KEY was provided without SESSION_SECRET. Supply SESSION_SECRET (or omit both to generate a full Ed25519 session keypair)."
    );
  }

  if (configuredSecret) {
    const keypair = parseKeypairSafely(configuredSecret, "SESSION_SECRET");
    if (configuredPublic && keypair.publicKey() !== configuredPublic) {
      throw new Error(
        "SESSION_PUBLIC_KEY does not match the provided SESSION_SECRET."
      );
    }
    return { keypair, source: "env" };
  }

  const generated = Keypair.random();
  registerSensitive(generated.secret());
  return { keypair: generated, source: "generated" };
}

type FeePayerResolution =
  | { mode: "relayer"; relayerUrl: string; simSourcePublicKey: string }
  | {
      mode: "configured";
      secret: string;
      publicKey: string;
      simSourcePublicKey: string;
    }
  | {
      mode: "ephemeral";
      secret: string;
      publicKey: string;
      simSourcePublicKey: string;
    };

async function resolveFeePayer(
  rpcUrl: string,
  relayerUrl?: string
): Promise<FeePayerResolution> {
  if (relayerUrl) {
    return {
      mode: "relayer",
      relayerUrl,
      simSourcePublicKey: READ_ONLY_SIM_PUBLIC_KEY,
    };
  }

  const configuredDeployer = process.env.DEPLOYER_SECRET?.trim();
  const configuredFallback = process.env.RELAYER_FALLBACK_SECRET?.trim();
  const configured = configuredDeployer || configuredFallback;
  const label = configuredDeployer
    ? "DEPLOYER_SECRET"
    : "RELAYER_FALLBACK_SECRET";

  if (configured) {
    const kp = parseKeypairSafely(configured, label);
    const rpc = new RpcServer(rpcUrl);
    try {
      await rpc.getAccount(kp.publicKey());
    } catch (err) {
      throw new Error(
        `Configured fee-payer ${kp.publicKey()} could not be loaded on ${rpcUrl} (ensure it is funded on Testnet): ${sanitizeText(err)}`
      );
    }
    return {
      mode: "configured",
      secret: configured,
      publicKey: kp.publicKey(),
      simSourcePublicKey: kp.publicKey(),
    };
  }

  const kp = Keypair.random();
  registerSensitive(kp.secret());
  const fbRes = await fetch(
    `${FRIENDBOT_URL}?addr=${encodeURIComponent(kp.publicKey())}`
  );
  if (!fbRes.ok) {
    throw new Error(
      `Friendbot failed to fund ephemeral Testnet fee-payer ${kp.publicKey()} (${fbRes.status})`
    );
  }
  return {
    mode: "ephemeral",
    secret: kp.secret(),
    publicKey: kp.publicKey(),
    simSourcePublicKey: kp.publicKey(),
  };
}

async function readRecipientPolicyConfig(
  kit: ReturnType<typeof createVeloceKit>,
  policyContractId: string,
  smartAccountId: string,
  contextRuleId: number,
  callerPublicKey: string
) {
  const tx = new TransactionBuilder(new Account(callerPublicKey, "0"), {
    fee: BASE_FEE,
    networkPassphrase: kit.networkPassphrase,
  })
    .addOperation(
      new Contract(policyContractId).call(
        "get_config",
        new Address(smartAccountId).toScVal(),
        xdr.ScVal.scvU32(contextRuleId)
      )
    )
    .setTimeout(30)
    .build();

  const sim = await kit.rpc.simulateTransaction(tx);
  if (!RpcApi.isSimulationSuccess(sim) || !sim.result?.retval) {
    throw new Error(
      `get_config simulation failed: ${"error" in sim ? sanitizeText(sim.error) : "no retval"}`
    );
  }

  return scValToNative(sim.result.retval) as {
    usdc_token: string;
    vault: string;
    max_cap: bigint | number;
    spent: bigint | number;
    expiry_ledger: bigint | number;
  };
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Verification failed: ${message}`);
  }
}

function signersIncludeEd25519(
  signers: Array<{ tag: string; values: readonly unknown[] }>,
  verifierAddress: string,
  publicKey: string
): boolean {
  const expected = createEd25519Signer(
    verifierAddress,
    Keypair.fromPublicKey(publicKey).rawPublicKey()
  );
  if (expected.tag !== "External") {
    return false;
  }
  const [expectedVerifier, expectedBytes] = expected.values;
  return signers.some((signer) => {
    if (signer.tag !== "External" || signer.values.length < 2) {
      return false;
    }
    const verifier = signer.values[0];
    const keyBytes = signer.values[1];
    if (
      typeof verifier !== "string" ||
      !(keyBytes instanceof Uint8Array) ||
      verifier !== expectedVerifier ||
      keyBytes.length !== expectedBytes.length
    ) {
      return false;
    }
    return keyBytes.every((b, idx) => b === expectedBytes[idx]);
  });
}

function findMatchingRules(
  rules: ContextRule[],
  options: {
    name: string;
    targetContractId: string;
    expiryLedger: number;
    expectedPolicyId?: string;
    ed25519VerifierAddress: string;
    sessionPublicKey: string;
  }
): ContextRule[] {
  return rules.filter(
    (rule) =>
      rule.name === options.name &&
      rule.context_type.tag === "CallContract" &&
      rule.context_type.values[0] === options.targetContractId &&
      rule.valid_until === options.expiryLedger &&
      (options.expectedPolicyId
        ? rule.policies.includes(options.expectedPolicyId)
        : rule.policies.length === 0) &&
      signersIncludeEd25519(
        rule.signers,
        options.ed25519VerifierAddress,
        options.sessionPublicKey
      )
  );
}

async function verifyPolicyConfigOnChain(options: {
  kit: ReturnType<typeof createVeloceKit>;
  recipientPolicyId: string;
  smartAccountId: string;
  usdcRuleId: number;
  demoVaultId: string;
  usdcSacId: string;
  maxCapStroops: bigint;
  expiryLedger: number;
  simSourcePublicKey: string;
}) {
  const policyConfig = await readRecipientPolicyConfig(
    options.kit,
    options.recipientPolicyId,
    options.smartAccountId,
    options.usdcRuleId,
    options.simSourcePublicKey
  );

  assertCondition(
    policyConfig.vault === options.demoVaultId,
    `Expected vault ${options.demoVaultId}, got ${policyConfig.vault}`
  );
  assertCondition(
    policyConfig.usdc_token === options.usdcSacId,
    `Expected usdc_token ${options.usdcSacId}, got ${policyConfig.usdc_token}`
  );
  assertCondition(
    BigInt(policyConfig.max_cap) === options.maxCapStroops,
    `Expected max_cap ${options.maxCapStroops}, got ${policyConfig.max_cap}`
  );
  assertCondition(
    Number(policyConfig.expiry_ledger) === options.expiryLedger,
    `Expected expiry_ledger ${options.expiryLedger}, got ${policyConfig.expiry_ledger}`
  );
  assertCondition(
    BigInt(policyConfig.spent) === 0n,
    `Expected initial spent == 0, got ${policyConfig.spent}`
  );

  return policyConfig;
}

async function verifyRulesAndPolicyOnChain(options: {
  kit: ReturnType<typeof createVeloceKit>;
  smartAccountId: string;
  usdcRuleId: number;
  vaultRuleId: number;
  expiryLedger: number;
  usdcSacId: string;
  demoVaultId: string;
  recipientPolicyId: string;
  ed25519VerifierAddress: string;
  sessionPublicKey: string;
  maxCapStroops: bigint;
  simSourcePublicKey: string;
}) {
  const [{ result: usdcRule }, { result: vaultRule }] = await Promise.all([
    options.kit.rules.get(options.usdcRuleId),
    options.kit.rules.get(options.vaultRuleId),
  ]);

  assertCondition(
    usdcRule.name === VELOCE_USDC_RULE_NAME &&
      usdcRule.context_type.tag === "CallContract" &&
      usdcRule.context_type.values[0] === options.usdcSacId,
    "USDC rule name/context_type must target USDC SAC"
  );
  assertCondition(
    usdcRule.policies.includes(options.recipientPolicyId),
    "USDC rule must attach RecipientCapPolicy"
  );
  assertCondition(
    signersIncludeEd25519(
      usdcRule.signers,
      options.ed25519VerifierAddress,
      options.sessionPublicKey
    ),
    "USDC rule must authorize the expected Ed25519 session signer"
  );
  assertCondition(
    vaultRule.name === VELOCE_VAULT_RULE_NAME &&
      vaultRule.context_type.tag === "CallContract" &&
      vaultRule.context_type.values[0] === options.demoVaultId,
    "Vault rule name/context_type must target DemoVault"
  );
  assertCondition(
    signersIncludeEd25519(
      vaultRule.signers,
      options.ed25519VerifierAddress,
      options.sessionPublicKey
    ),
    "Vault rule must authorize the expected Ed25519 session signer"
  );
  assertCondition(
    usdcRule.valid_until === options.expiryLedger &&
      vaultRule.valid_until === options.expiryLedger,
    "Both rules must share matching expiryLedger"
  );

  console.log("\n[Read 1] Verified On-Chain Context Rules:");
  console.log("  USDC Rule: ", {
    id: usdcRule.id,
    name: usdcRule.name,
    contextType: usdcRule.context_type,
    policies: usdcRule.policies,
    validUntil: usdcRule.valid_until,
  });
  console.log("  Vault Rule:", {
    id: vaultRule.id,
    name: vaultRule.name,
    contextType: vaultRule.context_type,
    policies: vaultRule.policies,
    validUntil: vaultRule.valid_until,
  });

  const policyConfig = await verifyPolicyConfigOnChain({
    kit: options.kit,
    recipientPolicyId: options.recipientPolicyId,
    smartAccountId: options.smartAccountId,
    usdcRuleId: options.usdcRuleId,
    demoVaultId: options.demoVaultId,
    usdcSacId: options.usdcSacId,
    maxCapStroops: options.maxCapStroops,
    expiryLedger: options.expiryLedger,
    simSourcePublicKey: options.simSourcePublicKey,
  });

  console.log("\n[Read 2] Verified RecipientCapPolicy::get_config:");
  console.log({
    smartAccount: options.smartAccountId,
    contextRuleId: options.usdcRuleId,
    usdc_token: policyConfig.usdc_token,
    vault: policyConfig.vault,
    max_cap: policyConfig.max_cap.toString(),
    spent: policyConfig.spent.toString(),
    expiry_ledger: Number(policyConfig.expiry_ledger),
  });
}

async function executeDemoVaultStepCheckpointed(options: {
  kit: ReturnType<typeof createVeloceKit>;
  handle: JournalHandle;
  savedCap: bigint;
  simSourcePublicKey: string;
}): Promise<void> {
  const { kit, handle } = options;
  let state = advanceJournalAtomically(
    handle,
    ["usdc_rule_confirmed", "partial_usdc_only"],
    (prev) => ({
      ...prev,
      status: "submitting_vault_rule",
      lastError: undefined,
    })
  );

  const expiryLedger = state.expiryLedger;
  if (
    expiryLedger === undefined ||
    state.usdcRuleId === undefined ||
    !state.smartAccountId
  ) {
    throw new Error(
      "Journal missing expiryLedger/usdcRuleId/smartAccountId before DemoVault rule step."
    );
  }

  let vaultRuleTxHash: string;
  try {
    ({ vaultRuleTxHash } = await submitDemoVaultRule(
      kit,
      {
        sessionPublicKey: state.sessionPublicKey,
        sessionSignerType: "ed25519",
        expiryLedger,
      },
      {
        demoVaultId: state.contracts.demoVaultId,
        recipientPolicyId: state.contracts.recipientPolicyId,
        usdcTokenId: state.contracts.usdcSacId,
        ed25519VerifierAddress: state.contracts.ed25519VerifierAddress,
        rpcUrl: state.contracts.rpcUrl,
      }
    ));
  } catch (err) {
    if (err instanceof RuleSubmissionAmbiguousError) {
      advanceJournalAtomically(handle, ["submitting_vault_rule"], (prev) => ({
        ...prev,
        status: "vault_tx_ambiguous",
        vaultRuleTxHash: err.txHash ?? prev.vaultRuleTxHash ?? null,
        lastError: sanitizeText(err),
      }));
      console.error("\n[AMBIGUOUS DEMOVAULT SUBMISSION]");
      console.error("  smartAccountId: ", state.smartAccountId);
      console.error("  usdcRuleId:     ", state.usdcRuleId);
      console.error("  vaultRuleTxHash:", err.txHash ?? "(none returned)");
      console.error(
        "  Recovery:        DemoVault tx may already have committed. Run VELOCE_RECOVERY_ACTION=check-state before attempting another installation."
      );
      printSessionFileSecurityNote();
      throw err;
    }

    advanceJournalAtomically(handle, ["submitting_vault_rule"], (prev) => ({
      ...prev,
      status: "partial_usdc_only",
      lastError: sanitizeText(err),
    }));
    console.error("\n[PARTIAL USDC-ONLY INSTALLATION CONFIRMED]");
    console.error("  smartAccountId:", state.smartAccountId);
    console.error("  usdcRuleId:    ", state.usdcRuleId);
    console.error("  usdcRuleTxHash:", state.usdcRuleTxHash);
    console.error("  expiryLedger:  ", expiryLedger);
    console.error(
      "  Recovery:       DemoVault tx did NOT commit. Set $env:VELOCE_RECOVERY_ACTION='complete-vault' or 'revoke-usdc' and re-run."
    );
    printSessionFileSecurityNote();
    throw err;
  }

  // Submission succeeded: preserve vaultRuleTxHash immediately before resolving rule ID.
  state = advanceJournalAtomically(handle, ["submitting_vault_rule"], (prev) => ({
    ...prev,
    status: "vault_tx_submitted_id_unverified",
    vaultRuleTxHash,
    lastError: undefined,
  }));

  let vaultRuleId: number;
  try {
    vaultRuleId = await resolveDemoVaultRuleId(
      kit,
      {
        txHash: vaultRuleTxHash,
        sessionPublicKey: state.sessionPublicKey,
        expiryLedger,
      },
      {
        demoVaultId: state.contracts.demoVaultId,
        recipientPolicyId: state.contracts.recipientPolicyId,
        usdcTokenId: state.contracts.usdcSacId,
        ed25519VerifierAddress: state.contracts.ed25519VerifierAddress,
        rpcUrl: state.contracts.rpcUrl,
      }
    );
  } catch (err) {
    advanceJournalAtomically(
      handle,
      ["vault_tx_submitted_id_unverified"],
      (prev) => ({
        ...prev,
        lastError: sanitizeText(err),
      })
    );
    console.error("\n[DEMOVAULT TX COMMITTED — RULE-ID VERIFICATION FAILED]");
    console.error("  smartAccountId: ", state.smartAccountId);
    console.error("  usdcRuleId:     ", state.usdcRuleId);
    console.error("  vaultRuleTxHash:", vaultRuleTxHash);
    console.error(
      "  Recovery:        DemoVault tx committed on-chain; NOT labeled partial_usdc_only. Run VELOCE_RECOVERY_ACTION=check-state to inspect on-chain rules."
    );
    printSessionFileSecurityNote();
    throw err;
  }

  // Both rules installed & IDs resolved -> persist intermediate state BEFORE read-back verification.
  state = advanceJournalAtomically(
    handle,
    ["vault_tx_submitted_id_unverified"],
    (prev) => ({
      ...prev,
      status: "dual_rules_installed_pending_verification",
      vaultRuleId,
      vaultRuleTxHash,
      lastError: undefined,
    })
  );

  console.log("\n[Tx 2-3] Dual Context Rules Installed (pending read-back verification):");
  console.log("  usdcRuleId:     ", state.usdcRuleId);
  console.log("  usdcRuleTxHash: ", state.usdcRuleTxHash);
  console.log("  vaultRuleId:    ", vaultRuleId);
  console.log("  vaultRuleTxHash:", vaultRuleTxHash);
  console.log("  expiryLedger:   ", expiryLedger);

  await verifyRulesAndPolicyOnChain({
    kit,
    smartAccountId: state.smartAccountId!,
    usdcRuleId: state.usdcRuleId!,
    vaultRuleId,
    expiryLedger,
    usdcSacId: state.contracts.usdcSacId,
    demoVaultId: state.contracts.demoVaultId,
    recipientPolicyId: state.contracts.recipientPolicyId,
    ed25519VerifierAddress: state.contracts.ed25519VerifierAddress,
    sessionPublicKey: state.sessionPublicKey,
    maxCapStroops: options.savedCap,
    simSourcePublicKey: options.simSourcePublicKey,
  });

  // Promote to verified_dual_rules ONLY after full on-chain read-back passes.
  advanceJournalAtomically(
    handle,
    ["dual_rules_installed_pending_verification"],
    (prev) => ({
      ...prev,
      status: "verified_dual_rules",
      lastError: undefined,
    })
  );
}

async function reconcileUsdcStateReadOnly(options: {
  kit: ReturnType<typeof createVeloceKit>;
  handle: JournalHandle;
  existing: PersistedSessionState;
  activeRules: ContextRule[];
  savedCap: bigint;
  simSourcePublicKey: string;
}): Promise<void> {
  const { kit, handle, existing } = options;
  if (existing.expiryLedger === undefined || !existing.smartAccountId) {
    throw new Error(
      `Journal at "${existing.status}" is missing expiryLedger or smartAccountId for USDC reconciliation.`
    );
  }

  let usdcTxStatus: string | undefined;
  if (existing.usdcRuleTxHash) {
    const tx = await kit.rpc.getTransaction(existing.usdcRuleTxHash);
    usdcTxStatus = tx.status;
    console.log("USDC tx status:     ", tx.status, existing.usdcRuleTxHash);
  }

  const matchingUsdc = findMatchingRules(options.activeRules, {
    name: VELOCE_USDC_RULE_NAME,
    targetContractId: existing.contracts.usdcSacId,
    expiryLedger: existing.expiryLedger,
    expectedPolicyId: existing.contracts.recipientPolicyId,
    ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
    sessionPublicKey: existing.sessionPublicKey,
  });

  if (matchingUsdc.length > 1) {
    throw new Error(
      `Ambiguous on-chain state: found multiple matching USDC rules [${matchingUsdc.map((r) => r.id).join(", ")}] on ${existing.smartAccountId}. Inspect manually before proceeding.`
    );
  }

  if (matchingUsdc.length === 1) {
    const usdcRuleId = matchingUsdc[0].id;
    await verifyPolicyConfigOnChain({
      kit,
      recipientPolicyId: existing.contracts.recipientPolicyId,
      smartAccountId: existing.smartAccountId,
      usdcRuleId,
      demoVaultId: existing.contracts.demoVaultId,
      usdcSacId: existing.contracts.usdcSacId,
      maxCapStroops: options.savedCap,
      expiryLedger: existing.expiryLedger,
      simSourcePublicKey: options.simSourcePublicKey,
    });

    advanceJournalAtomically(
      handle,
      [
        "submitting_usdc_rule",
        "usdc_tx_ambiguous",
        "usdc_tx_submitted_id_unverified",
      ],
      (prev) => ({
        ...prev,
        status: "usdc_rule_confirmed",
        usdcRuleId,
        lastError: undefined,
      })
    );
    console.log(
      `\n[check-state] Verified unique USDC rule #${usdcRuleId} and RecipientCapPolicy::get_config. Journal advanced to usdc_rule_confirmed. Run VELOCE_RECOVERY_ACTION=complete-vault (if before expiryLedger) to attach DemoVault.`
    );
    printSessionFileSecurityNote();
    return;
  }

  // Zero matching USDC rules found on-chain: only confirmed FAILED proves non-commit.
  if (
    existing.usdcRuleTxHash &&
    usdcTxStatus === RpcApi.GetTransactionStatus.FAILED
  ) {
    advanceJournalAtomically(
      handle,
      [
        "submitting_usdc_rule",
        "usdc_tx_ambiguous",
        "usdc_tx_submitted_id_unverified",
      ],
      (prev) => ({
        ...prev,
        status: "account_deployed",
        usdcRuleId: undefined,
        usdcRuleTxHash: undefined,
        expiryLedger: undefined,
        lastError: `Confirmed FAILED on-chain USDC tx ${existing.usdcRuleTxHash}.`,
      })
    );
    console.log(
      "\n[check-state] Confirmed USDC tx FAILED on-chain; reverted journal cleanly to account_deployed (did not auto-resubmit)."
    );
    printSessionFileSecurityNote();
    return;
  }

  // Preserve ambiguity when NOT_FOUND or missing hash.
  if (existing.status === "submitting_usdc_rule") {
    advanceJournalAtomically(handle, ["submitting_usdc_rule"], (prev) => ({
      ...prev,
      status: "usdc_tx_ambiguous",
      lastError: `Preserved USDC ambiguity during check-state (tx status: ${usdcTxStatus ?? "no hash"}).`,
    }));
  }
  throw new Error(
    `USDC rule status remains unresolved (${usdcTxStatus ?? "no tx hash saved"}, 0 visible matching rules). Re-run VELOCE_RECOVERY_ACTION=check-state after ledger close or inspect ${existing.smartAccountId} manually.`
  );
}

async function reconcileVaultStateReadOnly(options: {
  kit: ReturnType<typeof createVeloceKit>;
  handle: JournalHandle;
  existing: PersistedSessionState;
  activeRules: ContextRule[];
  savedCap: bigint;
  simSourcePublicKey: string;
}): Promise<void> {
  const { kit, handle, existing } = options;
  if (
    existing.expiryLedger === undefined ||
    existing.usdcRuleId === undefined ||
    !existing.smartAccountId
  ) {
    throw new Error(
      `Journal at "${existing.status}" is missing expiryLedger, usdcRuleId, or smartAccountId for DemoVault reconciliation.`
    );
  }

  let vaultTxStatus: string | undefined;
  if (existing.vaultRuleTxHash) {
    const tx = await kit.rpc.getTransaction(existing.vaultRuleTxHash);
    vaultTxStatus = tx.status;
    console.log("DemoVault tx status:", tx.status, existing.vaultRuleTxHash);
  }

  const matchingVault = findMatchingRules(options.activeRules, {
    name: VELOCE_VAULT_RULE_NAME,
    targetContractId: existing.contracts.demoVaultId,
    expiryLedger: existing.expiryLedger,
    ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
    sessionPublicKey: existing.sessionPublicKey,
  });

  if (matchingVault.length > 1) {
    throw new Error(
      `Ambiguous on-chain state: found multiple DemoVault rules [${matchingVault.map((r) => r.id).join(", ")}] on ${existing.smartAccountId}. Inspect manually before modifying rules.`
    );
  }

  if (matchingVault.length === 1) {
    const vaultRuleId = matchingVault[0].id;
    advanceJournalAtomically(
      handle,
      [
        "submitting_vault_rule",
        "vault_tx_ambiguous",
        "vault_tx_submitted_id_unverified",
      ],
      (prev) => ({
        ...prev,
        status: "dual_rules_installed_pending_verification",
        vaultRuleId,
        lastError: undefined,
      })
    );
    await verifyRulesAndPolicyOnChain({
      kit,
      smartAccountId: existing.smartAccountId,
      usdcRuleId: existing.usdcRuleId,
      vaultRuleId,
      expiryLedger: existing.expiryLedger,
      usdcSacId: existing.contracts.usdcSacId,
      demoVaultId: existing.contracts.demoVaultId,
      recipientPolicyId: existing.contracts.recipientPolicyId,
      ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
      sessionPublicKey: existing.sessionPublicKey,
      maxCapStroops: options.savedCap,
      simSourcePublicKey: options.simSourcePublicKey,
    });
    advanceJournalAtomically(
      handle,
      ["dual_rules_installed_pending_verification"],
      (prev) => ({ ...prev, status: "verified_dual_rules" })
    );
    console.log(
      "\n[check-state] DemoVault commit confirmed & journal promoted to verified_dual_rules."
    );
    printSessionFileSecurityNote();
    return;
  }

  // Strictly require a confirmed FAILED tx result before marking partial_usdc_only.
  if (
    existing.vaultRuleTxHash &&
    vaultTxStatus === RpcApi.GetTransactionStatus.FAILED
  ) {
    advanceJournalAtomically(
      handle,
      [
        "submitting_vault_rule",
        "vault_tx_ambiguous",
        "vault_tx_submitted_id_unverified",
      ],
      (prev) => ({
        ...prev,
        status: "partial_usdc_only",
        vaultRuleTxHash: null,
        vaultRuleId: null,
        lastError: `Confirmed FAILED on-chain DemoVault tx ${existing.vaultRuleTxHash}.`,
      })
    );
    console.log(
      "\n[check-state] Confirmed DemoVault tx FAILED on-chain and rule is absent; updated status to partial_usdc_only. You may now run VELOCE_RECOVERY_ACTION=complete-vault or revoke-usdc."
    );
    printSessionFileSecurityNote();
    return;
  }

  // Missing hash OR NOT_FOUND must remain unresolved — NEVER downgrade to partial_usdc_only.
  if (existing.status === "submitting_vault_rule") {
    advanceJournalAtomically(handle, ["submitting_vault_rule"], (prev) => ({
      ...prev,
      status: "vault_tx_ambiguous",
      lastError: `Preserved DemoVault ambiguity during check-state (tx status: ${vaultTxStatus ?? "no hash"}).`,
    }));
  }
  throw new Error(
    `DemoVault rule remains unresolved (${vaultTxStatus ?? "no tx hash saved"}, 0 visible matching rules). Keeping status ambiguous; re-run VELOCE_RECOVERY_ACTION=check-state after ledger close or verify manually on ${existing.smartAccountId}.`
  );
}

async function runRecovery(options: {
  existing: PersistedSessionState;
  action: RecoveryAction;
}): Promise<void> {
  const { existing, action } = options;
  const { maxCapStroops: savedCap } = validateRecoveryJournal(existing);

  if (existing.status === "deploying_account") {
    const feePayerHint = existing.feePayerPublicKey
      ? ` Inspect Testnet transactions for fee-payer ${existing.feePayerPublicKey} (https://horizon-testnet.stellar.org/accounts/${existing.feePayerPublicKey}/transactions) before archiving ${SESSION_STATE_PATH}.`
      : ` Inspect your Testnet deployer's recent transactions manually before archiving ${SESSION_STATE_PATH}.`;
    throw new Error(
      `Journal is at "deploying_account" (crashed before createWallet saved smartAccountId/deployTxHash; absent tx hash does NOT prove deployment failed).${feePayerHint}`
    );
  }
  if (!existing.smartAccountId || !existing.storedCredential) {
    throw new Error(
      `Journal at ${SESSION_STATE_PATH} (status "${existing.status}") lacks smartAccountId or storedCredential for recovery.`
    );
  }

  const relayerUrl = process.env.VELOCE_RELAYER_URL?.trim() || undefined;
  const feePayer = await resolveFeePayer(existing.contracts.rpcUrl, relayerUrl);
  const webAuthn = await createSoftwareTestPasskeyAdapter(
    DEFAULT_RP_ID,
    DEFAULT_ORIGIN,
    existing.softwareTestPasskey
  );
  const storage = new MemoryStorage();
  await storage.save(deserializeStoredCredential(existing.storedCredential));

  const kit = createVeloceKit({
    rpcUrl: existing.contracts.rpcUrl,
    demoVaultId: existing.contracts.demoVaultId,
    recipientPolicyId: existing.contracts.recipientPolicyId,
    usdcTokenId: existing.contracts.usdcSacId,
    ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
    relayerUrl: feePayer.mode === "relayer" ? feePayer.relayerUrl : undefined,
    deployerSecret: feePayer.mode === "relayer" ? undefined : feePayer.secret,
    storage,
    indexerUrl: false,
    rpId: DEFAULT_RP_ID,
    allowedOrigins: [DEFAULT_ORIGIN],
    webAuthn,
  });

  await kit.connectWallet({
    contractId: existing.smartAccountId,
    credentialId: existing.credentialId,
  });

  const handle: JournalHandle = {
    sessionRunId: existing.sessionRunId,
    checkpointSeq: existing.checkpointSeq,
  };

  console.log(`=== Veloce Session Recovery (${action}) ===`);
  console.log("Smart Account:", existing.smartAccountId);
  console.log("Journal State:", `${existing.status} (seq ${existing.checkpointSeq})`);
  console.log("Saved Cap:    ", savedCap.toString(), "stroops");

  if (action === "check-state") {
    const activeRules = await listAllSmartAccountRules(kit);
    console.log(
      "On-chain active rules (full NextId scan):",
      activeRules.map((r) => ({
        id: r.id,
        name: r.name,
        contextType: r.context_type,
        policies: r.policies,
        validUntil: r.valid_until,
      }))
    );

    if (
      existing.status === "submitting_usdc_rule" ||
      existing.status === "usdc_tx_ambiguous" ||
      existing.status === "usdc_tx_submitted_id_unverified"
    ) {
      await reconcileUsdcStateReadOnly({
        kit,
        handle,
        existing,
        activeRules,
        savedCap,
        simSourcePublicKey: feePayer.simSourcePublicKey,
      });
      return;
    }

    if (
      existing.status === "submitting_vault_rule" ||
      existing.status === "vault_tx_ambiguous" ||
      existing.status === "vault_tx_submitted_id_unverified"
    ) {
      await reconcileVaultStateReadOnly({
        kit,
        handle,
        existing,
        activeRules,
        savedCap,
        simSourcePublicKey: feePayer.simSourcePublicKey,
      });
      return;
    }

    if (
      existing.status === "dual_rules_installed_pending_verification" &&
      existing.usdcRuleId !== undefined &&
      existing.vaultRuleId !== undefined &&
      existing.vaultRuleId !== null &&
      existing.expiryLedger !== undefined
    ) {
      await verifyRulesAndPolicyOnChain({
        kit,
        smartAccountId: existing.smartAccountId,
        usdcRuleId: existing.usdcRuleId,
        vaultRuleId: existing.vaultRuleId,
        expiryLedger: existing.expiryLedger,
        usdcSacId: existing.contracts.usdcSacId,
        demoVaultId: existing.contracts.demoVaultId,
        recipientPolicyId: existing.contracts.recipientPolicyId,
        ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
        sessionPublicKey: existing.sessionPublicKey,
        maxCapStroops: savedCap,
        simSourcePublicKey: feePayer.simSourcePublicKey,
      });
      advanceJournalAtomically(
        handle,
        ["dual_rules_installed_pending_verification"],
        (prev) => ({ ...prev, status: "verified_dual_rules" })
      );
      console.log(
        "\n[check-state] Read-back succeeded; promoted journal to verified_dual_rules."
      );
      printSessionFileSecurityNote();
      return;
    }

    if (existing.usdcRuleTxHash) {
      const tx = await kit.rpc.getTransaction(existing.usdcRuleTxHash);
      console.log("USDC tx status:     ", tx.status, existing.usdcRuleTxHash);
    }
    if (existing.vaultRuleTxHash) {
      const tx = await kit.rpc.getTransaction(existing.vaultRuleTxHash);
      console.log("DemoVault tx status:", tx.status, existing.vaultRuleTxHash);
    }
    console.log("\n[check-state] Guidance:", describeRecoveryGuidance(existing));
    return;
  }

  if (action === "revoke-usdc") {
    if (existing.usdcRuleId === undefined) {
      throw new Error(
        `Cannot revoke USDC rule: journal status "${existing.status}" has no usdcRuleId.`
      );
    }
    if (
      existing.status !== "usdc_rule_confirmed" &&
      existing.status !== "partial_usdc_only" &&
      existing.status !== "vault_tx_ambiguous" &&
      existing.status !== "vault_tx_submitted_id_unverified" &&
      existing.status !== "dual_rules_installed_pending_verification" &&
      existing.status !== "verified_dual_rules"
    ) {
      throw new Error(
        `Refusing revoke-usdc from status "${existing.status}". Run VELOCE_RECOVERY_ACTION=check-state first.`
      );
    }
    const revoked = await revokeExecutorRule(
      kit,
      { ruleIds: [existing.usdcRuleId] },
      {
        demoVaultId: existing.contracts.demoVaultId,
        recipientPolicyId: existing.contracts.recipientPolicyId,
        usdcTokenId: existing.contracts.usdcSacId,
        ed25519VerifierAddress: existing.contracts.ed25519VerifierAddress,
        rpcUrl: existing.contracts.rpcUrl,
      }
    );
    advanceJournalAtomically(
      handle,
      [existing.status],
      (prev) => ({
        ...prev,
        status: "revoked_usdc",
        revokeTxHashes: revoked.txHashes,
      })
    );
    console.log("\n[Recovery] Revoked USDC rule:", revoked);
    printSessionFileSecurityNote();
    return;
  }

  // action === "complete-vault"
  if (
    existing.status !== "partial_usdc_only" &&
    existing.status !== "usdc_rule_confirmed"
  ) {
    throw new Error(
      `Refusing complete-vault from status "${existing.status}". Only "partial_usdc_only" or "usdc_rule_confirmed" allows installing DemoVault. Run VELOCE_RECOVERY_ACTION=check-state first if a tx may have submitted.`
    );
  }
  if (existing.expiryLedger === undefined) {
    throw new Error("Journal missing expiryLedger for complete-vault.");
  }

  const latestLedger = await kit.rpc.getLatestLedger();
  if (latestLedger.sequence >= existing.expiryLedger) {
    throw new Error(
      `Cannot complete DemoVault rule at ledger ${latestLedger.sequence}: RecipientCapPolicy enforces strict current_ledger < expiry_ledger and is already expired at or after ${existing.expiryLedger} (fail-closed, one ledger earlier than OpenZeppelin's valid_until >= current_ledger). Run VELOCE_RECOVERY_ACTION=revoke-usdc instead.`
    );
  }

  await executeDemoVaultStepCheckpointed({
    kit,
    handle,
    savedCap,
    simSourcePublicKey: feePayer.simSourcePublicKey,
  });

  printSessionFileSecurityNote();
  console.log("SUCCESS: Recovered and verified dual-rule Testnet setup.");
}

async function main() {
  const demoVaultId =
    process.env.NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID?.trim() ||
    process.env.DEMO_VAULT_CONTRACT_ID?.trim() ||
    DEFAULT_DEMO_VAULT_ID;
  const recipientPolicyId =
    process.env.NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID?.trim() ||
    process.env.RECIPIENT_POLICY_CONTRACT_ID?.trim() ||
    DEFAULT_RECIPIENT_POLICY_ID;
  const usdcSacId =
    process.env.NEXT_PUBLIC_USDC_SAC_ID?.trim() ||
    process.env.USDC_SAC_ID?.trim() ||
    DEFAULT_TESTNET_USDC_SAC;
  const ed25519VerifierAddress =
    process.env.NEXT_PUBLIC_ED25519_VERIFIER_ADDRESS?.trim() ||
    DEFAULT_TESTNET_ED25519_VERIFIER;
  const rpcUrl =
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL?.trim() ||
    process.env.STELLAR_RPC_URL?.trim() ||
    "https://soroban-testnet.stellar.org";
  const relayerUrl = process.env.VELOCE_RELAYER_URL?.trim() || undefined;
  const maxCapStroops = parsePositiveBigInt(
    process.env.MAX_CAP_STROOPS?.trim() || "1000000000",
    "MAX_CAP_STROOPS"
  );
  const ttlLedgers = Number(process.env.RULE_TTL_LEDGERS?.trim() || "17280");
  if (!Number.isInteger(ttlLedgers) || ttlLedgers <= 0) {
    throw new Error("RULE_TTL_LEDGERS must be a positive integer");
  }
  const recoveryAction = resolveRecoveryAction();

  // Acquire exclusive process lock BEFORE inspecting journals or causing any Testnet side effect.
  const lock = acquireExclusiveLock(recoveryAction ?? "fresh");
  try {
    const existingJournal = loadExistingSessionState();
    if (existingJournal) {
      if (recoveryAction) {
        await runRecovery({
          existing: existingJournal,
          action: recoveryAction,
        });
        return;
      }

      console.error("\n[INCOMPLETE OR EXISTING EXECUTION JOURNAL DETECTED]");
      console.error("  Journal File: ", SESSION_STATE_PATH);
      console.error(
        "  Status:       ",
        `${existingJournal.status} (seq ${existingJournal.checkpointSeq ?? "?"})`
      );
      console.error(
        "  Smart Account:",
        existingJournal.smartAccountId ?? "(not recorded)"
      );
      console.error(
        "  Fee Payer:    ",
        existingJournal.feePayerPublicKey ?? "(not recorded)"
      );
      console.error(
        "  Deploy TX:    ",
        existingJournal.deployTxHash ?? "(not recorded)"
      );
      console.error(
        "  USDC Rule:    ",
        existingJournal.usdcRuleId ?? "(none)",
        existingJournal.usdcRuleTxHash ?? ""
      );
      console.error(
        "  Vault Rule:   ",
        existingJournal.vaultRuleId ?? "(none)",
        existingJournal.vaultRuleTxHash ?? ""
      );
      console.error(
        "  Expiry Ledger:",
        existingJournal.expiryLedger ?? "(not computed)"
      );
      console.error(
        "  Saved Cap:    ",
        existingJournal.maxCapStroops ?? "(missing)"
      );
      console.error(
        "  Session Key:  ",
        existingJournal.sessionPublicKey ?? "(missing)"
      );
      console.error(
        "  Next Step:    ",
        describeRecoveryGuidance(existingJournal)
      );
      throw new Error(
        `Refusing to deploy another smart account or overwrite ${SESSION_STATE_PATH} while status is "${existingJournal.status}".`
      );
    }

    if (recoveryAction) {
      throw new Error(
        `VELOCE_RECOVERY_ACTION=${recoveryAction} was requested, but no execution journal exists at ${SESSION_STATE_PATH}.`
      );
    }

    const session = resolveSessionKeypair();
    const sessionPublicKey = session.keypair.publicKey();
    const webAuthn = await createSoftwareTestPasskeyAdapter(
      DEFAULT_RP_ID,
      DEFAULT_ORIGIN
    );

    // Checkpoint 0 BEFORE any Friendbot call or account deployment.
    let state: PersistedSessionState = {
      version: 2,
      sessionRunId: crypto.randomUUID(),
      checkpointSeq: 0,
      status: "deploying_account",
      credentialId: webAuthn.credentialId,
      maxCapStroops: maxCapStroops.toString(),
      ttlLedgers,
      sessionPublicKey,
      sessionSecret: session.keypair.secret(),
      softwareTestPasskey: webAuthn.material,
      contracts: {
        demoVaultId,
        recipientPolicyId,
        usdcSacId,
        ed25519VerifierAddress,
        rpcUrl,
      },
    };
    const handle = createInitialJournalAtomically(state);

    const feePayer = await resolveFeePayer(rpcUrl, relayerUrl);
    state = advanceJournalAtomically(handle, ["deploying_account"], (prev) => ({
      ...prev,
      feePayerMode: feePayer.mode,
      feePayerPublicKey:
        feePayer.mode === "relayer" ? undefined : feePayer.publicKey,
    }));

    const storage = new MemoryStorage();
    const kit = createVeloceKit({
      rpcUrl,
      demoVaultId,
      recipientPolicyId,
      usdcTokenId: usdcSacId,
      ed25519VerifierAddress,
      relayerUrl: feePayer.mode === "relayer" ? feePayer.relayerUrl : undefined,
      deployerSecret: feePayer.mode === "relayer" ? undefined : feePayer.secret,
      storage,
      indexerUrl: false,
      rpId: DEFAULT_RP_ID,
      allowedOrigins: [DEFAULT_ORIGIN],
      webAuthn,
    });

    console.log("=== Veloce Testnet Smart-Account + Policy Verification ===");
    console.log("DemoVault:         ", demoVaultId);
    console.log("RecipientCapPolicy:", recipientPolicyId);
    console.log("USDC SAC:          ", usdcSacId);
    console.log(
      "Passkey Auth:       Software-generated P-256 WebAuthn TEST credential (not a real browser/hardware passkey)"
    );
    console.log(
      "Session Signer:    ",
      `${sessionPublicKey} (${session.source} Ed25519 keypair; secret retained out-of-band, never printed)`
    );
    console.log(
      "Fee-Payer Mode:    ",
      feePayer.mode === "relayer"
        ? `Relayer-sponsored (${feePayer.relayerUrl})`
        : feePayer.mode === "configured"
          ? `Configured Testnet fee-payer (${feePayer.publicKey})`
          : `Ephemeral Friendbot-funded Testnet fee-payer (${feePayer.publicKey})`
    );
    console.log(
      "Expiry Boundary:    Both rules use expiryLedger = current + ttlLedgers (fail-closed: policy closes at expiryLedger - 1 while OpenZeppelin valid_until includes expiryLedger)."
    );

    // Tx 1: Deploy Testnet smart account
    let walletRes;
    try {
      walletRes = await createWallet(
        kit,
        {
          appName: "Veloce",
          userName: `veloce-verify-${Date.now()}`,
          nickname: "Veloce Software Test Credential",
          autoFund: false,
        },
        { demoVaultId, recipientPolicyId, usdcTokenId: usdcSacId, rpcUrl }
      );
    } catch (err) {
      advanceJournalAtomically(handle, ["deploying_account"], (prev) => ({
        ...prev,
        lastError: sanitizeText(err),
      }));
      throw err;
    }

    const deployTxHash =
      walletRes.submitResult && walletRes.submitResult.success
        ? walletRes.submitResult.hash
        : "(manual)";

    assertCondition(
      kit.isConnected && kit.contractId === walletRes.contractId,
      "Kit should be connected"
    );

    const storedCred = await storage.get(walletRes.credentialId);
    if (!storedCred) {
      throw new Error(
        "Expected newly created credential to be stored in MemoryStorage"
      );
    }
    const serializedCred = serializeStoredCredential(storedCred);

    // Checkpoint 1: immediately persist account ID, credential ID, and deploy tx hash.
    state = advanceJournalAtomically(handle, ["deploying_account"], (prev) => ({
      ...prev,
      status: "account_deployed",
      smartAccountId: walletRes.contractId,
      credentialId: walletRes.credentialId,
      deployTxHash,
      storedCredential: serializedCred,
      lastError: undefined,
    }));

    console.log("\n[Tx 1] Smart Account Deployed:");
    console.log("  contractId:  ", walletRes.contractId);
    console.log("  credentialId:", walletRes.credentialId);
    console.log("  deployTxHash:", deployTxHash);

    // Compute expiry & checkpoint before Tx 2
    const latestLedger = await kit.rpc.getLatestLedger();
    const expiryLedger = latestLedger.sequence + ttlLedgers;

    state = advanceJournalAtomically(handle, ["account_deployed"], (prev) => ({
      ...prev,
      status: "submitting_usdc_rule",
      expiryLedger,
    }));

    // Tx 2 Submit: CallContract(USDC_SAC) + RecipientCapPolicy
    let usdcRuleTxHash: string;
    try {
      ({ usdcRuleTxHash } = await submitUsdcPolicyRule(
        kit,
        {
          sessionPublicKey,
          sessionSignerType: "ed25519",
          maxCapStroops,
          expiryLedger,
        },
        {
          demoVaultId,
          recipientPolicyId,
          usdcTokenId: usdcSacId,
          ed25519VerifierAddress,
          rpcUrl,
        }
      ));
    } catch (err) {
      if (err instanceof RuleSubmissionAmbiguousError) {
        advanceJournalAtomically(handle, ["submitting_usdc_rule"], (prev) => ({
          ...prev,
          status: "usdc_tx_ambiguous",
          usdcRuleTxHash: err.txHash,
          lastError: sanitizeText(err),
        }));
        throw err;
      }
      advanceJournalAtomically(handle, ["submitting_usdc_rule"], (prev) => ({
        ...prev,
        status: "account_deployed",
        lastError: sanitizeText(err),
      }));
      throw err;
    }

    state = advanceJournalAtomically(handle, ["submitting_usdc_rule"], (prev) => ({
      ...prev,
      status: "usdc_tx_submitted_id_unverified",
      usdcRuleTxHash,
    }));

    const usdcRuleId = await resolveUsdcPolicyRuleId(
      kit,
      {
        txHash: usdcRuleTxHash,
        sessionPublicKey,
        expiryLedger,
      },
      {
        demoVaultId,
        recipientPolicyId,
        usdcTokenId: usdcSacId,
        ed25519VerifierAddress,
        rpcUrl,
      }
    );

    // Checkpoint 2: immediately persist confirmed USDC rule ID, tx hash, expiry, cap.
    state = advanceJournalAtomically(
      handle,
      ["usdc_tx_submitted_id_unverified"],
      (prev) => ({
        ...prev,
        status: "usdc_rule_confirmed",
        usdcRuleId,
        usdcRuleTxHash,
        expiryLedger,
      })
    );

    // Tx 3 & Read-Back Verification
    await executeDemoVaultStepCheckpointed({
      kit,
      handle,
      savedCap: maxCapStroops,
      simSourcePublicKey: feePayer.simSourcePublicKey,
    });

    printSessionFileSecurityNote();
    console.log(
      "SUCCESS: Smart-account + RecipientCapPolicy Testnet setup verified (no session transfers executed)."
    );
  } finally {
    releaseExclusiveLock(lock);
  }
}

main().catch((err) => {
  console.error("Integration verification failed:", sanitizeText(err));
  process.exit(1);
});

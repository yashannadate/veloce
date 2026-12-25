import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Api as RpcApi, type Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { SmartAccountKit } from "smart-account-kit";
import {
  BASE_SEPOLIA_CCTP_DOMAIN,
  BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD,
  DEFAULT_TESTNET_ROUTER_ADMIN,
  STROOPS_PER_BASE_USDC_UNIT,
  resolveOwnerContextRuleIdsForAuthEntry,
} from "./veloceRouter.ts";
import { extractAuthorizedCredentialAddress } from "./authorizationValidation.ts";

export const DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS = 2_500_000n; // $0.25 USDC service fee
export const DEFAULT_FEE_FORWARDER_BPS = 10n; // 0.10% service fee
export const DEFAULT_FEE_FORWARDER_MIN_FEE_STROOPS = 10_000n; // $0.001 USDC floor
export const DEFAULT_QUOTE_TTL_LEDGERS = 120;
const MAX_I128 = (1n << 127n) - 1n;
const READ_ONLY_SOURCE_G =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const DEFAULT_TESTNET_FEE_FORWARDER_ID = StrKey.encodeContract(
  Uint8Array.from({ length: 32 }, (_, idx) => (idx === 0 ? 0xf2 : idx))
);

export const DEFAULT_TESTNET_FEE_COLLECTOR = DEFAULT_TESTNET_ROUTER_ADMIN;

export interface SignedFeeQuote {
  quoteId: string;
  bridgeAmountStroops: string;
  feeStroops: string;
  totalUsdcStroops: string;
  quoteExpiryLedger: number;
  feeCollector: string;
  feeForwarderContractId: string;
  relayerXlmSponsored: true;
  issuedAt: string;
  signature: string;
}

export interface FeeForwarderEnvConfig {
  feeForwarderContractId: string;
  feeCollector: string;
  usdcTokenId: string;
  smartAccountWasmHash: string;
  isDeployedAddressConfigured: boolean;
}

function getProcessQuoteSecretFallback(): string {
  const g = globalThis as unknown as { __veloceQuoteSecret?: string };
  if (!g.__veloceQuoteSecret) {
    const randomBytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(randomBytes);
    g.__veloceQuoteSecret = bytesToHex(randomBytes);
  }
  return g.__veloceQuoteSecret;
}

export function getFeeQuoteSigningSecret(explicitSecret?: string): string {
  if (explicitSecret?.trim()) {
    return explicitSecret.trim();
  }
  const fromEnv =
    process.env.VELOCE_QUOTE_SIGNING_SECRET?.trim() ||
    process.env.RELAYER_FALLBACK_SECRET?.trim() ||
    process.env.OZ_RELAYER_API_KEY?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return getProcessQuoteSecretFallback();
}

export function getFeeForwarderEnvConfig(overrides?: {
  feeForwarderContractId?: string;
  feeCollector?: string;
  usdcTokenId?: string;
  smartAccountWasmHash?: string;
}): FeeForwarderEnvConfig {
  const configuredContract =
    overrides?.feeForwarderContractId?.trim() ||
    process.env.FEE_FORWARDER_CONTRACT_ID?.trim() ||
    process.env.NEXT_PUBLIC_FEE_FORWARDER_CONTRACT_ID?.trim();

  const feeForwarderContractId =
    configuredContract || DEFAULT_TESTNET_FEE_FORWARDER_ID;
  const feeCollector =
    overrides?.feeCollector?.trim() ||
    process.env.VELOCE_FEE_COLLECTOR?.trim() ||
    process.env.NEXT_PUBLIC_VELOCE_FEE_COLLECTOR?.trim() ||
    DEFAULT_TESTNET_FEE_COLLECTOR;
  const usdcTokenId =
    overrides?.usdcTokenId?.trim() ||
    process.env.USDC_SAC_ID?.trim() ||
    process.env.NEXT_PUBLIC_USDC_SAC_ID?.trim() ||
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  const smartAccountWasmHash = (
    overrides?.smartAccountWasmHash?.trim() ||
    process.env.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH?.trim() ||
    "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f"
  ).toLowerCase();

  return {
    feeForwarderContractId,
    feeCollector,
    usdcTokenId,
    smartAccountWasmHash,
    isDeployedAddressConfigured: Boolean(configuredContract),
  };
}

export function parseBridgeUsdcStroops(
  input: string,
  label = "Bridge amount",
  allowZero = false
): bigint {
  const cleaned = input.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    throw new Error(`${label} must be a decimal USDC amount with up to 7 places.`);
  }
  const [whole, fraction = ""] = cleaned.split(".");
  const amount = BigInt(`${whole}${fraction.padEnd(7, "0")}`);
  if (amount > MAX_I128) {
    throw new Error(`${label} exceeds Soroban i128 range.`);
  }
  if (!allowZero && amount <= 0n) {
    throw new Error(`${label} must be greater than zero.`);
  }
  if (amount % STROOPS_PER_BASE_USDC_UNIT !== 0n) {
    throw new Error(`${label} must use at most 6 decimal places for Base USDC.`);
  }
  return amount;
}

export function calculateUsdcServiceFeeStroops(bridgeAmountStroops: bigint): bigint {
  if (
    bridgeAmountStroops <= 0n ||
    bridgeAmountStroops % STROOPS_PER_BASE_USDC_UNIT !== 0n
  ) {
    throw new Error(
      "Bridge amount must be a positive multiple of 10 stroops (6-decimal aligned)."
    );
  }
  const bpsFee = (bridgeAmountStroops * DEFAULT_FEE_FORWARDER_BPS) / 10_000n;
  const raw = DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS + bpsFee;
  const quantized = raw - (raw % STROOPS_PER_BASE_USDC_UNIT);
  return quantized < DEFAULT_FEE_FORWARDER_MIN_FEE_STROOPS
    ? DEFAULT_FEE_FORWARDER_MIN_FEE_STROOPS
    : quantized;
}

export function formatStroopsDecimal(stroops: bigint, decimals = 2): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, "0");
  return `${whole.toString()}.${frac.slice(0, decimals)}`;
}

function canonicalQuoteMessage(
  quote: Omit<SignedFeeQuote, "signature">
): string {
  return [
    "veloce:fee-quote:v1",
    quote.quoteId,
    quote.feeForwarderContractId,
    quote.feeCollector,
    quote.bridgeAmountStroops,
    quote.feeStroops,
    quote.totalUsdcStroops,
    String(quote.quoteExpiryLedger),
    quote.relayerXlmSponsored ? "1" : "0",
    quote.issuedAt,
  ].join("|");
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function createSignedFeeQuote(params: {
  bridgeAmountStroops: bigint;
  currentLedger: number;
  ttlLedgers?: number;
  feeCollector?: string;
  feeForwarderContractId?: string;
  quoteId?: string;
  issuedAt?: string;
  signingSecret?: string;
}): SignedFeeQuote {
  if (!Number.isInteger(params.currentLedger) || params.currentLedger < 0) {
    throw new Error("currentLedger must be a non-negative integer.");
  }
  const ttl = params.ttlLedgers ?? DEFAULT_QUOTE_TTL_LEDGERS;
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new Error("Quote TTL must be a positive ledger count.");
  }

  const env = getFeeForwarderEnvConfig({
    feeForwarderContractId: params.feeForwarderContractId,
    feeCollector: params.feeCollector,
  });

  if (!StrKey.isValidContract(env.feeForwarderContractId)) {
    throw new Error("Invalid FeeForwarder contract ID (C...).");
  }
  try {
    Address.fromString(env.feeCollector);
  } catch {
    throw new Error("Invalid feeCollector Stellar address.");
  }

  const feeStroops = calculateUsdcServiceFeeStroops(params.bridgeAmountStroops);
  const totalUsdcStroops = params.bridgeAmountStroops + feeStroops;

  const unsigned: Omit<SignedFeeQuote, "signature"> = {
    quoteId: params.quoteId ?? globalThis.crypto.randomUUID(),
    bridgeAmountStroops: params.bridgeAmountStroops.toString(),
    feeStroops: feeStroops.toString(),
    totalUsdcStroops: totalUsdcStroops.toString(),
    quoteExpiryLedger: params.currentLedger + ttl,
    feeCollector: env.feeCollector,
    feeForwarderContractId: env.feeForwarderContractId,
    relayerXlmSponsored: true,
    issuedAt: params.issuedAt ?? new Date().toISOString(),
  };

  const secret = getFeeQuoteSigningSecret(params.signingSecret);
  const mac = hmac(
    sha256,
    utf8ToBytes(secret),
    utf8ToBytes(canonicalQuoteMessage(unsigned))
  );

  return {
    ...unsigned,
    signature: bytesToHex(mac),
  };
}

export function verifySignedFeeQuote(params: {
  quote: unknown;
  currentLedger: number;
  expectedFeeForwarderContractId?: string;
  expectedFeeCollector?: string;
  signingSecret?: string;
}):
  | { ok: true; quote: SignedFeeQuote }
  | { ok: false; code: "INVALID_QUOTE" | "QUOTE_EXPIRED"; error: string } {
  const q = params.quote as Partial<SignedFeeQuote> | null;
  if (!q || typeof q !== "object") {
    return { ok: false, code: "INVALID_QUOTE", error: "Fee quote is required." };
  }

  if (
    typeof q.quoteId !== "string" ||
    !q.quoteId.trim() ||
    typeof q.bridgeAmountStroops !== "string" ||
    typeof q.feeStroops !== "string" ||
    typeof q.totalUsdcStroops !== "string" ||
    typeof q.quoteExpiryLedger !== "number" ||
    !Number.isInteger(q.quoteExpiryLedger) ||
    typeof q.feeCollector !== "string" ||
    typeof q.feeForwarderContractId !== "string" ||
    q.relayerXlmSponsored !== true ||
    typeof q.issuedAt !== "string" ||
    typeof q.signature !== "string" ||
    !/^[0-9a-f]{64}$/i.test(q.signature)
  ) {
    return { ok: false, code: "INVALID_QUOTE", error: "Malformed fee quote fields." };
  }

  let bridgeAmount: bigint;
  let feeAmount: bigint;
  let totalAmount: bigint;
  try {
    bridgeAmount = BigInt(q.bridgeAmountStroops);
    feeAmount = BigInt(q.feeStroops);
    totalAmount = BigInt(q.totalUsdcStroops);
  } catch {
    return { ok: false, code: "INVALID_QUOTE", error: "Invalid integer amounts in fee quote." };
  }

  if (
    bridgeAmount <= 0n ||
    bridgeAmount % STROOPS_PER_BASE_USDC_UNIT !== 0n ||
    feeAmount <= 0n ||
    totalAmount !== bridgeAmount + feeAmount
  ) {
    return { ok: false, code: "INVALID_QUOTE", error: "Inconsistent amounts in fee quote." };
  }

  if (
    params.expectedFeeForwarderContractId &&
    q.feeForwarderContractId !== params.expectedFeeForwarderContractId
  ) {
    return {
      ok: false,
      code: "INVALID_QUOTE",
      error: "Fee quote targets an unexpected FeeForwarder contract.",
    };
  }

  if (
    params.expectedFeeCollector &&
    q.feeCollector !== params.expectedFeeCollector
  ) {
    return {
      ok: false,
      code: "INVALID_QUOTE",
      error: "Fee quote targets an unexpected fee collector.",
    };
  }

  const secret = getFeeQuoteSigningSecret(params.signingSecret);
  const expectedSig = bytesToHex(
    hmac(
      sha256,
      utf8ToBytes(secret),
      utf8ToBytes(
        canonicalQuoteMessage({
          quoteId: q.quoteId,
          bridgeAmountStroops: q.bridgeAmountStroops,
          feeStroops: q.feeStroops,
          totalUsdcStroops: q.totalUsdcStroops,
          quoteExpiryLedger: q.quoteExpiryLedger,
          feeCollector: q.feeCollector,
          feeForwarderContractId: q.feeForwarderContractId,
          relayerXlmSponsored: true,
          issuedAt: q.issuedAt,
        })
      )
    )
  );

  if (!constantTimeEqualHex(q.signature.toLowerCase(), expectedSig)) {
    return {
      ok: false,
      code: "INVALID_QUOTE",
      error: "Fee quote signature verification failed.",
    };
  }

  if (params.currentLedger > q.quoteExpiryLedger) {
    return {
      ok: false,
      code: "QUOTE_EXPIRED",
      error: `Fee quote expired at ledger ${q.quoteExpiryLedger} (current ledger ${params.currentLedger}).`,
    };
  }

  return { ok: true, quote: q as SignedFeeQuote };
}

function parseRecipientBytes(recipient: string): Uint8Array {
  const cleaned = recipient.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(cleaned)) {
    throw new Error("Enter a valid 20-byte Base Sepolia EVM recipient address.");
  }
  const bytes = Uint8Array.from(
    cleaned.slice(2).match(/.{2}/g) ?? [],
    (b) => Number.parseInt(b, 16)
  );
  if (bytes.length !== 20 || bytes.every((b) => b === 0)) {
    throw new Error("Recipient EVM address cannot be zero.");
  }
  return bytes;
}

export function buildFeeForwarderBridgeHostFunction(params: {
  feeForwarderContractId: string;
  smartAccountId: string;
  bridgeAmountStroops: bigint;
  feeAmountStroops: bigint;
  quoteExpiryLedger: number;
  recipientEvmAddress: string;
  maxCctpFeeStroops: bigint;
}): xdr.HostFunction {
  if (!StrKey.isValidContract(params.feeForwarderContractId)) {
    throw new Error("Invalid FeeForwarder contract ID.");
  }
  const recipientBytes = parseRecipientBytes(params.recipientEvmAddress);
  if (
    params.maxCctpFeeStroops < 0n ||
    params.maxCctpFeeStroops >= params.bridgeAmountStroops ||
    params.maxCctpFeeStroops % STROOPS_PER_BASE_USDC_UNIT !== 0n
  ) {
    throw new Error("Invalid maxCctpFeeStroops for Base Sepolia bridge.");
  }
  const op = new Contract(params.feeForwarderContractId).call(
    "forward_bridge",
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(params.bridgeAmountStroops, { type: "i128" }),
    nativeToScVal(params.feeAmountStroops, { type: "i128" }),
    nativeToScVal(params.quoteExpiryLedger, { type: "u32" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_DOMAIN, { type: "u32" }),
    nativeToScVal(recipientBytes, { type: "bytes" }),
    nativeToScVal(params.maxCctpFeeStroops, { type: "i128" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD, { type: "u32" })
  );
  if (op.body.type !== "invokeHostFunction") {
    throw new Error("Failed to construct FeeForwarder::forward_bridge host function.");
  }
  return op.body.invokeHostFunctionOp.hostFunction;
}

function sameScVal(left: xdr.ScVal, right: xdr.ScVal): boolean {
  const a = left.toXDR();
  const b = right.toXDR();
  return a.length === b.length && a.every((byte, idx) => byte === b[idx]);
}

function assertTransferSubInvocation(
  sub: xdr.SorobanAuthorizedInvocation,
  expectedUsdcSacId: string,
  expectedFrom: string,
  expectedTo: string,
  expectedAmount: bigint
): boolean {
  if (sub.subInvocations.length !== 0) return false;
  if (sub.function.type !== "sorobanAuthorizedFunctionTypeContractFn") return false;
  const fn = sub.function.contractFn;
  if (
    Address.fromScAddress(fn.contractAddress).toString() !== expectedUsdcSacId ||
    fn.functionName.toString() !== "transfer" ||
    fn.args.length !== 3
  ) {
    return false;
  }
  const expectedArgs = [
    Address.fromString(expectedFrom).toScVal(),
    Address.fromString(expectedTo).toScVal(),
    nativeToScVal(expectedAmount, { type: "i128" }),
  ];
  return fn.args.every((arg, i) => sameScVal(arg, expectedArgs[i]));
}

export function assertFeeForwarderAuthorizationEntry(
  entry: xdr.SorobanAuthorizationEntry,
  params: {
    smartAccountId: string;
    feeForwarderContractId: string;
    feeCollector: string;
    usdcSacId: string;
    bridgeAmountStroops: bigint;
    feeAmountStroops: bigint;
    quoteExpiryLedger: number;
    recipientEvmAddress: string;
    maxCctpFeeStroops: bigint;
  }
): void {
  const reject = (reason: string, code = "FORBIDDEN_AUTH"): never => {
    const err = new Error(reason) as Error & { code: string };
    err.code = code;
    throw err;
  };

  if (entry.credentials.type === "sorobanCredentialsSourceAccount") {
    return reject("SourceAccount credentials are forbidden on FeeForwarder bridges.");
  }
  const credentialAddress = extractAuthorizedCredentialAddress(entry.credentials);
  if (!credentialAddress) {
    return reject("Only SorobanCredentials::Address or AddressV2 is permitted on FeeForwarder bridges.");
  }
  if (credentialAddress !== params.smartAccountId) {
    return reject("Authorization credential address does not match sender smart account.");
  }

  const recipientBytes = parseRecipientBytes(params.recipientEvmAddress);
  const expectedRootArgs = [
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(params.bridgeAmountStroops, { type: "i128" }),
    nativeToScVal(params.feeAmountStroops, { type: "i128" }),
    nativeToScVal(params.quoteExpiryLedger, { type: "u32" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_DOMAIN, { type: "u32" }),
    nativeToScVal(recipientBytes, { type: "bytes" }),
    nativeToScVal(params.maxCctpFeeStroops, { type: "i128" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD, { type: "u32" }),
  ];

  const root = entry.rootInvocation;
  if (
    root.function.type !== "sorobanAuthorizedFunctionTypeContractFn" ||
    Address.fromScAddress(root.function.contractFn.contractAddress).toString() !==
      params.feeForwarderContractId ||
    root.function.contractFn.functionName.toString() !== "forward_bridge" ||
    root.function.contractFn.args.length !== expectedRootArgs.length ||
    root.function.contractFn.args.some((arg, i) => !sameScVal(arg, expectedRootArgs[i])) ||
    root.subInvocations.length !== 2
  ) {
    return reject(
      "Authorization tree must match FeeForwarder::forward_bridge and its two USDC transfers."
    );
  }

  const [feeTransfer, bridgeTransfer] = root.subInvocations;
  if (
    !assertTransferSubInvocation(
      feeTransfer,
      params.usdcSacId,
      params.smartAccountId,
      params.feeCollector,
      params.feeAmountStroops
    ) ||
    !assertTransferSubInvocation(
      bridgeTransfer,
      params.usdcSacId,
      params.smartAccountId,
      params.feeForwarderContractId,
      params.bridgeAmountStroops
    )
  ) {
    return reject(
      "Sub-invocations must match exact USDC fee transfer and FeeForwarder bridge transfer."
    );
  }
}

export async function assertFeeForwarderAuthorizationTree(params: {
  hostFunc: xdr.HostFunction;
  authEntries: xdr.SorobanAuthorizationEntry[];
  rpc: RpcServer;
  quote: SignedFeeQuote;
  usdcSacId: string;
  smartAccountWasmHash: string;
  sponsorPublicKeys?: Set<string>;
}): Promise<{ smartAccountId: string }> {
  const reject = (reason: string, code = "FORBIDDEN_AUTH"): never => {
    const err = new Error(reason) as Error & { code: string };
    err.code = code;
    throw err;
  };

  if (params.hostFunc.type !== "hostFunctionTypeInvokeContract") {
    return reject("Only FeeForwarder::forward_bridge invocations are permitted.", "FORBIDDEN_OPERATION");
  }

  const hostCall = params.hostFunc.invokeContract;
  const targetContract = Address.fromScAddress(hostCall.contractAddress).toString();
  if (targetContract !== params.quote.feeForwarderContractId) {
    return reject(
      `Contract ${targetContract} is not permitted on /api/veloce/pay (only FeeForwarder allowed).`,
      "FORBIDDEN_CONTRACT"
    );
  }
  if (
    hostCall.functionName.toString() !== "forward_bridge" ||
    hostCall.args.length !== 8
  ) {
    return reject("Only FeeForwarder::forward_bridge with 8 arguments is permitted.", "FORBIDDEN_OPERATION");
  }

  if (params.authEntries.length !== 1) {
    return reject("Exactly one address-authenticated authorization entry is required.");
  }

  const entry = params.authEntries[0];
  if (entry.credentials.type === "sorobanCredentialsSourceAccount") {
    return reject("SourceAccount credentials are forbidden on /api/veloce/pay.");
  }
  const credentialAddress = extractAuthorizedCredentialAddress(entry.credentials);
  if (!credentialAddress) {
    return reject("Only SorobanCredentials::Address or AddressV2 is permitted on /api/veloce/pay.");
  }

  const args = hostCall.args;
  if (
    args[0].type !== "scvAddress" ||
    args[1].type !== "scvI128" ||
    args[2].type !== "scvI128" ||
    args[3].type !== "scvU32" ||
    args[4].type !== "scvU32" ||
    args[5].type !== "scvBytes" ||
    args[6].type !== "scvI128" ||
    args[7].type !== "scvU32"
  ) {
    return reject("Unexpected argument types for FeeForwarder::forward_bridge.", "INVALID_PARAMS");
  }

  const smartAccountId = Address.fromScAddress(args[0].address).toString();
  if (!StrKey.isValidContract(smartAccountId)) {
    return reject("Sender must be a verified C... passkey smart account.", "FORBIDDEN_CONTRACT");
  }
  if (credentialAddress !== smartAccountId) {
    return reject("Authorization credential address does not match sender smart account.");
  }

  if (
    params.sponsorPublicKeys &&
    (params.sponsorPublicKeys.has(smartAccountId) ||
      params.sponsorPublicKeys.has(params.quote.feeCollector))
  ) {
    return reject("Relay sponsor key cannot be a sender or collector override.");
  }

  const bridgeAmount = scValToNative(args[1]);
  const feeAmount = scValToNative(args[2]);
  const expiryLedger = scValToNative(args[3]);
  const domain = scValToNative(args[4]);
  const recipient = scValToNative(args[5]);
  const maxCctpFee = scValToNative(args[6]);
  const finality = scValToNative(args[7]);

  if (
    typeof bridgeAmount !== "bigint" ||
    bridgeAmount !== BigInt(params.quote.bridgeAmountStroops) ||
    typeof feeAmount !== "bigint" ||
    feeAmount !== BigInt(params.quote.feeStroops) ||
    expiryLedger !== params.quote.quoteExpiryLedger ||
    domain !== BASE_SEPOLIA_CCTP_DOMAIN ||
    !(recipient instanceof Uint8Array) ||
    recipient.length !== 20 ||
    recipient.every((b) => b === 0) ||
    typeof maxCctpFee !== "bigint" ||
    maxCctpFee < 0n ||
    maxCctpFee >= bridgeAmount ||
    maxCctpFee % STROOPS_PER_BASE_USDC_UNIT !== 0n ||
    finality !== BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD
  ) {
    return reject("Host function arguments do not match the signed USDC fee quote.", "INVALID_QUOTE");
  }

  // Verify smart account WASM hash matches pinned v0.7.3 smart-account build.
  try {
    const instance = await params.rpc.getContractData(
      smartAccountId,
      xdr.ScVal.scvLedgerKeyContractInstance()
    );
    const data =
      instance.val.type === "contractData"
        ? instance.val.contractData.val
        : undefined;
    const executable =
      data?.type === "scvContractInstance"
        ? data.instance.executable
        : undefined;
    const actualHash =
      executable?.type === "contractExecutableWasm"
        ? Buffer.from(executable.wasmHash.toBytes()).toString("hex").toLowerCase()
        : undefined;
    if (actualHash !== params.smartAccountWasmHash.toLowerCase()) {
      return reject(
        "Sender contract does not match pinned Veloce smart-account WASM.",
        "FORBIDDEN_CONTRACT"
      );
    }
  } catch {
    return reject(
      "Could not verify sender smart-account WASM on Soroban RPC.",
      "FORBIDDEN_CONTRACT"
    );
  }

  const root = entry.rootInvocation;
  if (
    root.function.type !== "sorobanAuthorizedFunctionTypeContractFn" ||
    Address.fromScAddress(root.function.contractFn.contractAddress).toString() !==
      params.quote.feeForwarderContractId ||
    root.function.contractFn.functionName.toString() !== "forward_bridge" ||
    root.function.contractFn.args.length !== hostCall.args.length ||
    root.function.contractFn.args.some((arg, i) => !sameScVal(arg, hostCall.args[i])) ||
    root.subInvocations.length !== 2
  ) {
    return reject(
      "Authorization tree must match FeeForwarder::forward_bridge and its two USDC transfers."
    );
  }

  const [feeTransfer, bridgeTransfer] = root.subInvocations;
  if (
    !assertTransferSubInvocation(
      feeTransfer,
      params.usdcSacId,
      smartAccountId,
      params.quote.feeCollector,
      feeAmount
    ) ||
    !assertTransferSubInvocation(
      bridgeTransfer,
      params.usdcSacId,
      smartAccountId,
      params.quote.feeForwarderContractId,
      bridgeAmount
    )
  ) {
    return reject(
      "Sub-invocations must match exact USDC fee transfer and FeeForwarder bridge transfer."
    );
  }

  return { smartAccountId };
}

export async function prepareAndAuthorizeFeeForwarderBridge(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  quote: SignedFeeQuote;
  recipientEvmAddress: string;
  maxCctpFeeUsdc: string;
  networkPassphrase: string;
  usdcSacId: string;
}): Promise<{
  hostFunction: xdr.HostFunction;
  authorization: xdr.SorobanAuthorizationEntry;
  maxCctpFeeStroops: bigint;
}> {
  if (!params.kit.isConnected || params.kit.contractId !== params.smartAccountId) {
    throw new Error("Reconnect your passkey wallet before authorizing this USDC-fee bridge.");
  }

  const maxCctpFeeStroops = parseBridgeUsdcStroops(
    params.maxCctpFeeUsdc,
    "Maximum CCTP fee",
    true
  );

  const hostFunction = buildFeeForwarderBridgeHostFunction({
    feeForwarderContractId: params.quote.feeForwarderContractId,
    smartAccountId: params.smartAccountId,
    bridgeAmountStroops: BigInt(params.quote.bridgeAmountStroops),
    feeAmountStroops: BigInt(params.quote.feeStroops),
    quoteExpiryLedger: params.quote.quoteExpiryLedger,
    recipientEvmAddress: params.recipientEvmAddress,
    maxCctpFeeStroops,
  });

  const probeTx = new TransactionBuilder(new Account(READ_ONLY_SOURCE_G, "0"), {
    fee: BASE_FEE,
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunction, auth: [] }))
    .setTimeout(30)
    .build();

  const sim = await params.kit.rpc.simulateTransaction(probeTx);
  if (RpcApi.isSimulationError(sim)) {
    throw new Error(`FeeForwarder simulation failed: ${sim.error}`);
  }
  const authEntries = sim.result?.auth ?? [];
  if (authEntries.length !== 1) {
    throw new Error(
      `Expected 1 authorization entry from FeeForwarder simulation, got ${authEntries.length}.`
    );
  }

  assertFeeForwarderAuthorizationEntry(authEntries[0], {
    smartAccountId: params.smartAccountId,
    feeForwarderContractId: params.quote.feeForwarderContractId,
    feeCollector: params.quote.feeCollector,
    usdcSacId: params.usdcSacId,
    bridgeAmountStroops: BigInt(params.quote.bridgeAmountStroops),
    feeAmountStroops: BigInt(params.quote.feeStroops),
    quoteExpiryLedger: params.quote.quoteExpiryLedger,
    recipientEvmAddress: params.recipientEvmAddress,
    maxCctpFeeStroops,
  });

  const contextRuleIds = await resolveOwnerContextRuleIdsForAuthEntry(
    params.kit,
    authEntries[0]
  );
  const latestLedger = await params.kit.rpc.getLatestLedger();
  if (latestLedger.sequence > params.quote.quoteExpiryLedger) {
    throw new Error("Fee quote expired before passkey signing; request a fresh quote.");
  }

  const authorization = await params.kit.signAuthEntry(authEntries[0], {
    expiration: Math.min(latestLedger.sequence + 120, params.quote.quoteExpiryLedger),
    contextRuleIds,
  });

  return { hostFunction, authorization, maxCctpFeeStroops };
}

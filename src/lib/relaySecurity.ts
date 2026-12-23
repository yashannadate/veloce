import {
  Address,
  FeeBumpTransaction,
  Keypair,
  MuxedAccount,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { Server as RpcServer } from "@stellar/stellar-sdk/rpc";

export const DEFAULT_SMART_ACCOUNT_WASM_HASH =
  "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f";
export const DEFAULT_USDC_SAC_ID =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const DEFAULT_DEMO_VAULT_ID =
  "CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4";
export const DEFAULT_RECIPIENT_POLICY_ID =
  "CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH";

export type RelayRequestBody =
  | { mode: "func"; func: string; auth: string[] }
  | { mode: "xdr"; xdr: string };

export class RelayHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode: string,
    readonly details?: unknown
  ) {
    super(message);
  }
}

export interface RelayScopeConfig {
  smartAccountWasmHash: string;
  usdcSacId: string;
  staticContracts: Set<string>;
  sponsorPublicKey?: string;
  sponsorPublicKeys: Set<string>;
  allowedXdrSourceKeys?: Set<string>;
}

/**
 * Normalizes a Stellar `M...` (`MuxedAccount`) address to its underlying
 * `G...` Ed25519 account ID so sponsor and allowlist checks cannot be bypassed
 * via muxed address aliases.
 */
export function normalizeStellarAddress(address: string): string {
  const trimmed = address.trim();
  if (StrKey.isValidMed25519PublicKey(trimmed)) {
    return MuxedAccount.fromAddress(trimmed, "0").baseAccount().accountId();
  }
  return trimmed;
}

function parseConfiguredAccountKeySet(
  raw: string | undefined,
  envName: string
): Set<string> {
  const keys = new Set<string>();
  if (!raw || !raw.trim()) {
    return keys;
  }

  for (const token of raw.split(/[\s,]+/)) {
    const trimmed = token.trim();
    if (!trimmed) {
      continue;
    }
    if (
      !StrKey.isValidEd25519PublicKey(trimmed) &&
      !StrKey.isValidMed25519PublicKey(trimmed)
    ) {
      throw new RelayHttpError(
        `${envName} contains an invalid Stellar account key`,
        500,
        "INVALID_CONFIG"
      );
    }
    keys.add(normalizeStellarAddress(trimmed));
  }

  return keys;
}

export function getConfiguredSponsorPublicKey(
  fallbackSecret = process.env.RELAYER_FALLBACK_SECRET?.trim()
): string | undefined {
  if (!fallbackSecret || !StrKey.isValidEd25519SecretSeed(fallbackSecret)) {
    return undefined;
  }
  return Keypair.fromSecret(fallbackSecret).publicKey();
}

export function getConfiguredSponsorPublicKeys(overrides?: {
  fallbackSecret?: string;
  sponsorPublicKeys?: string[];
}): Set<string> {
  const sponsorPublicKeys = new Set<string>();
  const fallbackSponsor = getConfiguredSponsorPublicKey(
    overrides?.fallbackSecret
  );
  if (fallbackSponsor) {
    sponsorPublicKeys.add(fallbackSponsor);
  }

  const configuredList = overrides?.sponsorPublicKeys
    ? overrides.sponsorPublicKeys.join(",")
    : process.env.OZ_SPONSOR_PUBLIC_KEYS;
  for (const key of parseConfiguredAccountKeySet(
    configuredList,
    "OZ_SPONSOR_PUBLIC_KEYS"
  )) {
    sponsorPublicKeys.add(key);
  }

  return sponsorPublicKeys;
}

export function getAllowedVeloceScope(overrides?: {
  smartAccountWasmHash?: string;
  usdcSacId?: string;
  staticContracts?: Set<string>;
  fallbackSecret?: string;
  sponsorPublicKeys?: string[];
  allowedXdrSourceKeys?: string[];
  ozApiKey?: string;
  requireKnownSponsorKeys?: boolean;
}): RelayScopeConfig {
  const smartAccountWasmHash = (
    overrides?.smartAccountWasmHash ??
    (process.env.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH?.trim() ||
      DEFAULT_SMART_ACCOUNT_WASM_HASH)
  ).toLowerCase();

  const usdcSacId =
    overrides?.usdcSacId ??
    (process.env.USDC_SAC_ID?.trim() ||
      process.env.NEXT_PUBLIC_USDC_SAC_ID?.trim() ||
      DEFAULT_USDC_SAC_ID);

  const staticContracts =
    overrides?.staticContracts ??
    new Set(
      [
        usdcSacId,
        process.env.DEMO_VAULT_CONTRACT_ID?.trim() ||
          process.env.NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID?.trim() ||
          DEFAULT_DEMO_VAULT_ID,
        process.env.RECIPIENT_POLICY_CONTRACT_ID?.trim() ||
          process.env.NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID?.trim() ||
          DEFAULT_RECIPIENT_POLICY_ID,
      ].filter(Boolean)
    );

  const sponsorPublicKey = getConfiguredSponsorPublicKey(
    overrides?.fallbackSecret
  );
  const sponsorPublicKeys = getConfiguredSponsorPublicKeys(overrides);

  const ozConfigured = Boolean(
    overrides?.ozApiKey !== undefined
      ? overrides.ozApiKey.trim()
      : process.env.OZ_RELAYER_API_KEY?.trim()
  );
  const requireKnownSponsors =
    overrides?.requireKnownSponsorKeys ??
    process.env.RELAY_REQUIRE_KNOWN_SPONSOR_KEYS?.trim() === "1";
  if (requireKnownSponsors && ozConfigured && sponsorPublicKeys.size === 0) {
    throw new RelayHttpError(
      "OZ_SPONSOR_PUBLIC_KEYS or RELAYER_FALLBACK_SECRET must be configured when RELAY_REQUIRE_KNOWN_SPONSOR_KEYS is enabled",
      500,
      "INVALID_CONFIG"
    );
  }

  const allowedRaw = overrides?.allowedXdrSourceKeys
    ? overrides.allowedXdrSourceKeys.join(",")
    : process.env.RELAY_ALLOWED_XDR_SOURCE_KEYS;
  const parsedAllowlist = parseConfiguredAccountKeySet(
    allowedRaw,
    "RELAY_ALLOWED_XDR_SOURCE_KEYS"
  );

  return {
    smartAccountWasmHash,
    usdcSacId,
    staticContracts,
    sponsorPublicKey,
    sponsorPublicKeys,
    allowedXdrSourceKeys:
      parsedAllowlist.size > 0 || overrides?.allowedXdrSourceKeys !== undefined
        ? parsedAllowlist
        : undefined,
  };
}

export function parseRelayBody(raw: unknown): RelayRequestBody {
  if (!raw || typeof raw !== "object") {
    throw new RelayHttpError(
      "Request body must be a JSON object",
      400,
      "INVALID_PARAMS"
    );
  }

  const record = raw as Record<string, unknown>;

  if (typeof record.xdr === "string") {
    const trimmed = record.xdr.trim();
    if (!trimmed) {
      throw new RelayHttpError(
        "xdr must be a non-empty base64 string",
        400,
        "INVALID_XDR"
      );
    }
    return { mode: "xdr", xdr: trimmed };
  }

  if (typeof record.func === "string" && Array.isArray(record.auth)) {
    const func = record.func.trim();
    if (!func) {
      throw new RelayHttpError(
        "func must be a non-empty base64 HostFunction XDR string",
        400,
        "INVALID_PARAMS"
      );
    }
    if (
      !record.auth.every(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0
      )
    ) {
      throw new RelayHttpError(
        "auth must be an array of non-empty base64 SorobanAuthorizationEntry XDR strings",
        400,
        "INVALID_PARAMS"
      );
    }
    return {
      mode: "func",
      func,
      auth: record.auth.map((entry) => entry.trim()),
    };
  }

  throw new RelayHttpError(
    "Expected either { func, auth } or { xdr } payload",
    400,
    "INVALID_PARAMS"
  );
}

export function decodeFuncAndAuth(
  funcB64: string,
  authB64: string[]
): {
  hostFunc: xdr.HostFunction;
  authEntries: xdr.SorobanAuthorizationEntry[];
} {
  try {
    const hostFunc = xdr.HostFunction.fromXDR(funcB64, "base64");
    const authEntries = authB64.map((entry) =>
      xdr.SorobanAuthorizationEntry.fromXDR(entry, "base64")
    );
    return { hostFunc, authEntries };
  } catch (err) {
    throw new RelayHttpError(
      "Malformed base64 Soroban func or auth XDR",
      400,
      "INVALID_XDR",
      err instanceof Error ? err.message : String(err)
    );
  }
}

export function decodeTransactionXdr(
  xdrB64: string,
  networkPassphrase: string
): Transaction | FeeBumpTransaction {
  try {
    return TransactionBuilder.fromXdr(xdrB64, networkPassphrase);
  } catch (err) {
    throw new RelayHttpError(
      "Malformed base64 transaction XDR",
      400,
      "INVALID_XDR",
      err instanceof Error ? err.message : String(err)
    );
  }
}

function collectAddressesFromScVal(val: xdr.ScVal, out: Set<string>): void {
  switch (val.type) {
    case "scvAddress": {
      out.add(
        normalizeStellarAddress(Address.fromScAddress(val.address).toString())
      );
      return;
    }
    case "scvVec": {
      for (const item of val.vec ?? []) {
        collectAddressesFromScVal(item, out);
      }
      return;
    }
    case "scvMap": {
      for (const entry of val.map ?? []) {
        collectAddressesFromScVal(entry.key, out);
        collectAddressesFromScVal(entry.val, out);
      }
      return;
    }
    default:
      return;
  }
}

function collectAddressesFromHostFunction(
  hostFunc: xdr.HostFunction,
  out: Set<string>
): void {
  if (hostFunc.type === "hostFunctionTypeInvokeContract") {
    out.add(
      normalizeStellarAddress(
        Address.fromScAddress(hostFunc.invokeContract.contractAddress).toString()
      )
    );
    for (const arg of hostFunc.invokeContract.args ?? []) {
      collectAddressesFromScVal(arg, out);
    }
    return;
  }

  if (hostFunc.type === "hostFunctionTypeCreateContract") {
    const create = hostFunc.createContract;
    if (create.contractIdPreimage.type === "contractIdPreimageFromAddress") {
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(
            create.contractIdPreimage.fromAddress.address
          ).toString()
        )
      );
    }
    return;
  }

  if (hostFunc.type === "hostFunctionTypeCreateContractV2") {
    const create = hostFunc.createContractV2;
    if (create.contractIdPreimage.type === "contractIdPreimageFromAddress") {
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(
            create.contractIdPreimage.fromAddress.address
          ).toString()
        )
      );
    }
    for (const arg of create.constructorArgs ?? []) {
      collectAddressesFromScVal(arg, out);
    }
  }
}

function walkAuthorizedInvocation(
  invocation: xdr.SorobanAuthorizedInvocation,
  visitor: (node: xdr.SorobanAuthorizedInvocation) => void
): void {
  visitor(invocation);
  for (const sub of invocation.subInvocations ?? []) {
    walkAuthorizedInvocation(sub, visitor);
  }
}

function collectAddressesFromInvocation(
  invocation: xdr.SorobanAuthorizedInvocation,
  out: Set<string>
): void {
  walkAuthorizedInvocation(invocation, (node) => {
    const fn = node.function;
    if (fn.type === "sorobanAuthorizedFunctionTypeContractFn") {
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(fn.contractFn.contractAddress).toString()
        )
      );
      for (const arg of fn.contractFn.args ?? []) {
        collectAddressesFromScVal(arg, out);
      }
      return;
    }

    if (
      fn.type === "sorobanAuthorizedFunctionTypeCreateContractHostFn"
    ) {
      const create = fn.createContractHostFn;
      if (create.contractIdPreimage.type === "contractIdPreimageFromAddress") {
        out.add(
          normalizeStellarAddress(
            Address.fromScAddress(
              create.contractIdPreimage.fromAddress.address
            ).toString()
          )
        );
      }
      return;
    }

    if (
      fn.type === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn"
    ) {
      const create = fn.createContractV2HostFn;
      if (create.contractIdPreimage.type === "contractIdPreimageFromAddress") {
        out.add(
          normalizeStellarAddress(
            Address.fromScAddress(
              create.contractIdPreimage.fromAddress.address
            ).toString()
          )
        );
      }
      for (const arg of create.constructorArgs ?? []) {
        collectAddressesFromScVal(arg, out);
      }
    }
  });
}

function collectCredentialAddresses(
  credentials: xdr.SorobanCredentials,
  out: Set<string>
): void {
  switch (credentials.type) {
    case "sorobanCredentialsSourceAccount":
      return;
    case "sorobanCredentialsAddress":
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(credentials.address.address).toString()
        )
      );
      return;
    case "sorobanCredentialsAddressV2":
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(credentials.addressV2.address).toString()
        )
      );
      return;
    case "sorobanCredentialsAddressWithDelegates": {
      const awd = credentials.addressWithDelegates;
      out.add(
        normalizeStellarAddress(
          Address.fromScAddress(awd.addressCredentials.address).toString()
        )
      );
      const visitDelegate = (delegate: xdr.SorobanDelegateSignature) => {
        out.add(
          normalizeStellarAddress(
            Address.fromScAddress(delegate.address).toString()
          )
        );
        for (const nested of delegate.nestedDelegates ?? []) {
          visitDelegate(nested);
        }
      };
      for (const delegate of awd.delegates ?? []) {
        visitDelegate(delegate);
      }
      return;
    }
  }
}

function assertInvocationTreeDoesNotTargetSponsor(
  hostFunc: xdr.HostFunction,
  authEntries: xdr.SorobanAuthorizationEntry[],
  sponsorPublicKeys: Set<string>
): void {
  if (sponsorPublicKeys.size === 0) {
    return;
  }

  const hostAddresses = new Set<string>();
  collectAddressesFromHostFunction(hostFunc, hostAddresses);
  for (const sponsorKey of sponsorPublicKeys) {
    if (hostAddresses.has(sponsorKey)) {
      throw new RelayHttpError(
        "Relayed host function cannot target a relay sponsor account",
        403,
        "FORBIDDEN_AUTH"
      );
    }
  }

  for (const entry of authEntries) {
    const credAddresses = new Set<string>();
    collectCredentialAddresses(entry.credentials, credAddresses);
    for (const sponsorKey of sponsorPublicKeys) {
      if (credAddresses.has(sponsorKey)) {
        throw new RelayHttpError(
          "Authorization credentials cannot target a relay sponsor account",
          403,
          "FORBIDDEN_AUTH"
        );
      }
    }

    const invAddresses = new Set<string>();
    collectAddressesFromInvocation(entry.rootInvocation, invAddresses);
    for (const sponsorKey of sponsorPublicKeys) {
      if (invAddresses.has(sponsorKey)) {
        throw new RelayHttpError(
          "Authorization invocation tree cannot target a relay sponsor account",
          403,
          "FORBIDDEN_AUTH"
        );
      }
    }
  }
}

export async function assertAllowedHostFunction(
  hostFunc: xdr.HostFunction,
  rpc: RpcServer,
  scope: RelayScopeConfig
): Promise<void> {
  const { smartAccountWasmHash, staticContracts } = scope;

  if (
    hostFunc.type === "hostFunctionTypeCreateContract" ||
    hostFunc.type === "hostFunctionTypeCreateContractV2"
  ) {
    const executable =
      hostFunc.type === "hostFunctionTypeCreateContractV2"
        ? hostFunc.createContractV2.executable
        : hostFunc.createContract.executable;
    if (executable.type !== "contractExecutableWasm") {
      throw new RelayHttpError(
        "Unsupported contract executable type for relay",
        403,
        "FORBIDDEN_CONTRACT"
      );
    }
    const wasmHash = Buffer.from(executable.wasmHash.toBytes()).toString("hex");
    if (wasmHash.toLowerCase() !== smartAccountWasmHash) {
      throw new RelayHttpError(
        `Relayer only deploys pinned smart-account WASM (${smartAccountWasmHash}), got ${wasmHash}`,
        403,
        "FORBIDDEN_CONTRACT"
      );
    }
    return;
  }

  if (hostFunc.type === "hostFunctionTypeInvokeContract") {
    const target = Address.fromScAddress(
      hostFunc.invokeContract.contractAddress
    ).toString();
    if (staticContracts.has(target)) {
      return;
    }

    // Also allow invocations against verified Veloce smart accounts (v0.7.3 WASM hash).
    try {
      const instance = await rpc.getContractData(
        target,
        xdr.ScVal.scvLedgerKeyContractInstance()
      );
      if (instance.val.type === "contractData") {
        const val = instance.val.contractData.val;
        if (
          val.type === "scvContractInstance" &&
          val.instance.executable.type === "contractExecutableWasm"
        ) {
          const actualHash = Buffer.from(
            val.instance.executable.wasmHash.toBytes()
          )
            .toString("hex")
            .toLowerCase();
          if (actualHash === smartAccountWasmHash) {
            return;
          }
        }
      }
    } catch {
      // Fall through to rejection below.
    }

    throw new RelayHttpError(
      `Contract ${target} is not in Veloce's allowed Testnet relay scope`,
      403,
      "FORBIDDEN_CONTRACT"
    );
  }

  throw new RelayHttpError(
    `Unsupported Soroban host function type "${hostFunc.type}" for relay`,
    403,
    "FORBIDDEN_OPERATION"
  );
}

/**
 * Validates payload authorization scope per submission mode:
 * - `{ func, auth }`: relayer/sponsor builds and signs the transaction source account,
 *   so `SorobanCredentials::SourceAccount` and empty `authEntries` are unconditionally forbidden.
 * - `{ xdr }`: caller supplies a signed regular `Transaction` (never a `FeeBumpTransaction`).
 *   Unsigned XDRs (`tx.signatures.length === 0`) are unconditionally rejected so callers
 *   cannot bypass `{ func, auth }` checks via OpenZeppelin Channels' unsigned-XDR fallback.
 *   `tx.source` is normalized (`M...` muxed -> base `G...`) before checking sponsor deny
 *   sets (`RELAYER_FALLBACK_SECRET`, `OZ_SPONSOR_PUBLIC_KEYS`) and optional allowlist
 *   (`RELAY_ALLOWED_XDR_SOURCE_KEYS`).
 *
 * Security note (OZ-only / public endpoint): when `OZ_RELAYER_API_KEY` is used without
 * `RELAYER_FALLBACK_SECRET` or `OZ_SPONSOR_PUBLIC_KEYS`, remote pool/channel addresses are
 * unknown locally unless `RELAY_REQUIRE_KNOWN_SPONSOR_KEYS=1` is set; additionally,
 * `/api/veloce/relay` currently has no user-session authentication or IP/daily rate limiting.
 */
export async function validateRelayPayloadScope(
  body: RelayRequestBody,
  rpc: RpcServer,
  networkPassphrase: string,
  scopeOverrides?: {
    smartAccountWasmHash?: string;
    usdcSacId?: string;
    staticContracts?: Set<string>;
    fallbackSecret?: string;
    sponsorPublicKeys?: string[];
    allowedXdrSourceKeys?: string[];
    ozApiKey?: string;
    requireKnownSponsorKeys?: boolean;
  }
): Promise<void> {
  const scope = getAllowedVeloceScope(scopeOverrides);

  if (body.mode === "func") {
    const { hostFunc, authEntries } = decodeFuncAndAuth(body.func, body.auth);

    for (const entry of authEntries) {
      if (entry.credentials.type === "sorobanCredentialsSourceAccount") {
        throw new RelayHttpError(
          "SourceAccount authorization credentials are forbidden in { func, auth } relay mode",
          403,
          "FORBIDDEN_AUTH"
        );
      }
    }

    if (authEntries.length === 0) {
      throw new RelayHttpError(
        "Explicit non-SourceAccount authorization entries are required in { func, auth } relay mode",
        403,
        "FORBIDDEN_AUTH"
      );
    }

    assertInvocationTreeDoesNotTargetSponsor(
      hostFunc,
      authEntries,
      scope.sponsorPublicKeys
    );

    await assertAllowedHostFunction(hostFunc, rpc, scope);
    return;
  }

  const tx = decodeTransactionXdr(body.xdr, networkPassphrase);
  if (tx instanceof FeeBumpTransaction) {
    throw new RelayHttpError(
      "Nested FeeBumpTransaction is not supported",
      400,
      "INVALID_XDR"
    );
  }

  if (tx.operations.length !== 1 || tx.operations[0].type !== "invokeHostFunction") {
    throw new RelayHttpError(
      "Relayed XDR must contain exactly one Soroban invokeHostFunction operation",
      403,
      "FORBIDDEN_OPERATION"
    );
  }

  if (tx.signatures.length === 0) {
    throw new RelayHttpError(
      "Relayed XDR transaction must already be signed by its inner source account",
      403,
      "FORBIDDEN_AUTH"
    );
  }

  const normalizedSource = normalizeStellarAddress(tx.source);
  if (scope.sponsorPublicKeys.has(normalizedSource)) {
    throw new RelayHttpError(
      "Inner transaction source account cannot be a relay sponsor account",
      403,
      "FORBIDDEN_AUTH"
    );
  }

  if (
    scope.allowedXdrSourceKeys &&
    !scope.allowedXdrSourceKeys.has(normalizedSource)
  ) {
    throw new RelayHttpError(
      "Inner transaction source account is not in the configured XDR source allowlist",
      403,
      "FORBIDDEN_AUTH"
    );
  }

  const op = tx.operations[0];
  const authEntries = op.auth ?? [];

  assertInvocationTreeDoesNotTargetSponsor(
    op.func,
    authEntries,
    scope.sponsorPublicKeys
  );

  await assertAllowedHostFunction(op.func, rpc, scope);
}

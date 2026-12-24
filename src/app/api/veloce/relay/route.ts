import { NextRequest, NextResponse } from "next/server";
import {
  ChannelsClient,
  PluginExecutionError,
  PluginTransportError,
} from "@openzeppelin/relayer-plugin-channels";
import {
  Account,
  FeeBumpTransaction,
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  Api as RpcApi,
  Server as RpcServer,
  assembleTransaction,
} from "@stellar/stellar-sdk/rpc";
import {
  RelayHttpError,
  type RelayRequestBody,
  decodeFuncAndAuth,
  decodeTransactionXdr,
  parseRelayBody,
  validateRelayPayloadScope,
} from "@/lib/relaySecurity";
import { claimRelayIntent, releaseDailyRelaySpend, reserveDailyRelaySpend, updateRelayIntent } from "@/lib/db";
import { createHash } from "node:crypto";
import { isRelayPayloadWithinLimit, MAX_RELAY_REQUEST_BYTES, SlidingWindowRateLimiter } from "@/lib/relayAdmission";

export const runtime = "nodejs";

const DEFAULT_CHANNELS_BASE_URL = "https://channels.openzeppelin.com/testnet";
const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEFAULT_NETWORK_PASSPHRASE = Networks.TESTNET;

/**
 * Elevated resource-fee cap (300 XLM = 3,000,000,000 stroops) to accommodate
 * fresh smart-account deploys and WebAuthn secp256r1 + dual-rule __check_auth invocations.
 */
const DEFAULT_ELEVATED_RESOURCE_FEE_CAP_STROOPS = 3_000_000_000n;
const FALLBACK_BASE_FEE_STROOPS = "1000000";
const IP_LIMIT = 20;
const ACCOUNT_LIMIT = 10;
const requestLimiter = new SlidingWindowRateLimiter();

function takeRateLimit(key: string, limit: number): boolean {
  return requestLimiter.take(key, limit);
}

function getDailySponsorCap(): bigint {
  const raw = process.env.RELAY_DAILY_MAX_XLM_STROOPS?.trim();
  if (!raw) return 5_000_000_000n;
  try { const cap = BigInt(raw); if (cap <= 0n) throw new Error(); return cap; }
  catch { throw new RelayHttpError("RELAY_DAILY_MAX_XLM_STROOPS must be a positive integer", 500, "INVALID_CONFIG"); }
}

function dailySpendKey(): string { return new Date().toISOString().slice(0, 10); }

async function reserveDailySpend(amount: bigint): Promise<() => Promise<void>> {
  const key = dailySpendKey();
  if (!await reserveDailyRelaySpend(key, amount, getDailySponsorCap())) {
    throw new RelayHttpError("Daily sponsor fee cap exceeded", 429, "DAILY_SPONSOR_CAP_EXCEEDED");
  }
  return () => releaseDailyRelaySpend(key, amount);
}

function getPayloadSmartAccount(body: RelayRequestBody): string | undefined {
  try {
    if (body.mode === "func") {
      const { authEntries } = decodeFuncAndAuth(body.func, body.auth);
      const credential = authEntries[0]?.credentials;
      return credential?.type === "sorobanCredentialsAddress"
        ? Address.fromScAddress(credential.address.address).toString() : undefined;
    }
  } catch { return undefined; }
  return undefined;
}

function getHostFunctionHash(body: RelayRequestBody): string | undefined {
  if (body.mode !== "func") return undefined;
  return createHash("sha256").update(Buffer.from(body.func, "base64")).digest("hex");
}

async function reconcileSubmittedHash(rpc: RpcServer, hash: string): Promise<"confirmed" | "failed" | "pending" | "unknown"> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const url = (rpc as unknown as { serverURL?: URL }).serverURL;
    if (!url) return "unknown";
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (controller.signal.aborted) return "pending";
      const response = await fetch(url.toString(), {
        method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ jsonrpc: "2.0", id: attempt + 1, method: "getTransaction", params: { hash } }),
      });
      if (controller.signal.aborted) return "pending";
      if (!response.ok) return "unknown";
      const data = await response.json() as { result?: { status?: string }; error?: unknown };
      const status = data.result?.status;
      if (status === RpcApi.GetTransactionStatus.SUCCESS) return "confirmed";
      if (status === RpcApi.GetTransactionStatus.FAILED) return "failed";
      if (attempt < 7) await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250 * (2 ** attempt), 1_500)));
    }
    return "pending";
  } catch {
    return controller.signal.aborted ? "pending" : "unknown";
  } finally {
    clearTimeout(timeout);
  }
}

async function estimateRelayFee(body: RelayRequestBody, rpc: RpcServer, networkPassphrase: string, cap: bigint): Promise<bigint> {
  if (body.mode === "xdr") return extractTransactionResourceFee(decodeTransactionXdr(body.xdr, networkPassphrase)) + BigInt(FALLBACK_BASE_FEE_STROOPS);
  try {
    const { hostFunc, authEntries } = decodeFuncAndAuth(body.func, body.auth);
    const configuredSource = process.env.DEPLOYER_PUBLIC_KEY?.trim();
    const source = configuredSource && StrKey.isValidEd25519PublicKey(configuredSource)
      ? await rpc.getAccount(configuredSource).catch(() => new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0"))
      : new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
    const probe = new TransactionBuilder(source, { fee: FALLBACK_BASE_FEE_STROOPS, networkPassphrase })
      .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: authEntries })).setTimeout(60).build();
    const sim = await rpc.simulateTransaction(probe);
    return RpcApi.isSimulationSuccess(sim) ? BigInt(sim.minResourceFee) + BigInt(FALLBACK_BASE_FEE_STROOPS) : cap;
  } catch { return cap; }
}

function sanitizeRelayString(text: string): string {
  let out = text.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
  for (const secret of [
    process.env.OZ_RELAYER_API_KEY?.trim(),
    process.env.RELAYER_FALLBACK_SECRET?.trim(),
  ]) {
    if (secret && secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

function getRpcUrl(): string {
  return process.env.STELLAR_RPC_URL?.trim() || DEFAULT_RPC_URL;
}

function getNetworkPassphrase(): string {
  return (
    process.env.STELLAR_NETWORK_PASSPHRASE?.trim() || DEFAULT_NETWORK_PASSPHRASE
  );
}

function getElevatedResourceFeeCap(): bigint {
  const raw = process.env.OZ_MAX_RESOURCE_FEE_STROOPS?.trim();
  if (!raw) {
    return DEFAULT_ELEVATED_RESOURCE_FEE_CAP_STROOPS;
  }
  try {
    const parsed = BigInt(raw);
    if (parsed <= 0n) {
      throw new Error("non-positive");
    }
    return parsed;
  } catch {
    throw new RelayHttpError(
      "OZ_MAX_RESOURCE_FEE_STROOPS must be a positive integer",
      500,
      "INVALID_CONFIG"
    );
  }
}

function extractTransactionResourceFee(
  tx: Transaction | FeeBumpTransaction
): bigint {
  const envelope = tx.toEnvelope();
  if (envelope.type === "envelopeTypeTx") {
    const ext = envelope.value.tx.ext;
    if (ext.type === "sorobanData") {
      return BigInt(ext.value.resourceFee.toString());
    }
    return 0n;
  }
  if (envelope.type === "envelopeTypeTxFeeBump") {
    const innerExt = envelope.value.tx.innerTx.value.tx.ext;
    if (innerExt.type === "sorobanData") {
      return BigInt(innerExt.value.resourceFee.toString());
    }
    return 0n;
  }
  return 0n;
}

async function ensureFriendbotFunded(
  rpc: RpcServer,
  publicKey: string
) {
  try {
    return await rpc.getAccount(publicKey);
  } catch {
    const friendbotUrl = `${DEFAULT_FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`;
    const res = await fetch(friendbotUrl, { cache: "no-store" });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new RelayHttpError(
        `Friendbot funding failed for fallback relayer ${publicKey}: ${res.status} ${body}`,
        503,
        "POOL_CAPACITY"
      );
    }
    return rpc.getAccount(publicKey);
  }
}

async function submitViaOpenZeppelinChannels(
  apiKey: string,
  body: RelayRequestBody,
  rpc: RpcServer,
  networkPassphrase: string,
  resourceFeeCap: bigint,
  onSubmitted?: (hash: string) => Promise<void>
) {
  // Pre-check resource fees against our elevated smart-account __check_auth cap.
  if (body.mode === "xdr") {
    const tx = decodeTransactionXdr(body.xdr, networkPassphrase);
    const declaredResourceFee = extractTransactionResourceFee(tx);
    if (declaredResourceFee > resourceFeeCap) {
      throw new RelayHttpError(
        `Transaction resource fee ${declaredResourceFee.toString()} exceeds cap ${resourceFeeCap.toString()}`,
        413,
        "FEE_LIMIT_EXCEEDED"
      );
    }
  } else {
    decodeFuncAndAuth(body.func, body.auth);
  }

  const baseUrl =
    process.env.OZ_CHANNELS_BASE_URL?.trim() || DEFAULT_CHANNELS_BASE_URL;
  const client = new ChannelsClient({
    baseUrl,
    apiKey,
    timeout: 60_000,
  });

  // Avoid Next.js fetch cache incompatibility with axios fetch adapter.
  const axiosClient = (
    client as unknown as {
      axiosClient?: { defaults: { fetchOptions?: RequestInit } };
    }
  ).axiosClient;
  if (axiosClient) {
    axiosClient.defaults.fetchOptions = {
      ...axiosClient.defaults.fetchOptions,
      cache: "no-store",
    };
  }

  // Probe Soroban simulation read-only if a funded account is available (never triggers Friendbot).
  if (body.mode === "func") {
    const { hostFunc, authEntries } = decodeFuncAndAuth(body.func, body.auth);
    const simAddr =
      process.env.DEPLOYER_PUBLIC_KEY?.trim() ||
      "GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN";
    const simSource = await rpc
      .getAccount(Keypair.fromPublicKey(simAddr).publicKey())
      .catch(() => null);

    if (simSource) {
      const probeTx = new TransactionBuilder(simSource, {
        fee: FALLBACK_BASE_FEE_STROOPS,
        networkPassphrase,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: hostFunc,
            auth: authEntries,
          })
        )
        .setTimeout(60)
        .build();

      const sim = await rpc.simulateTransaction(probeTx);
      if (RpcApi.isSimulationError(sim)) {
        throw new RelayHttpError(
          `Simulation failed: ${sim.error}`,
          400,
          "SIMULATION_FAILED",
          sim.error
        );
      }
      if (RpcApi.isSimulationSuccess(sim)) {
        const minResourceFee = BigInt(sim.minResourceFee);
        if (minResourceFee > resourceFeeCap) {
          throw new RelayHttpError(
            `Simulated resource fee ${minResourceFee.toString()} exceeds elevated cap ${resourceFeeCap.toString()}`,
            413,
            "FEE_LIMIT_EXCEEDED"
          );
        }
      }
    }
  }

  const result =
    body.mode === "xdr"
      ? await client.submitTransaction({ xdr: body.xdr })
      : await client.submitSorobanTransaction({
          func: body.func,
          auth: body.auth,
        });

  if (!result.hash) {
    throw new RelayHttpError(
      "OpenZeppelin Channels did not return a transaction hash; outcome unresolved",
      502,
      "SUBMISSION_UNKNOWN"
    );
  }

  await onSubmitted?.(result.hash);

  return {
    provider: "openzeppelin-channels" as const,
    transactionId: result.transactionId ?? result.hash,
    hash: result.hash,
    status: result.status ?? "submitted",
  };
}

async function submitViaTestnetRpcFallback(
  fallbackSecret: string,
  body: RelayRequestBody,
  rpc: RpcServer,
  networkPassphrase: string,
  resourceFeeCap: bigint,
  onSubmitted?: (hash: string) => Promise<void>
) {
  if (!StrKey.isValidEd25519SecretSeed(fallbackSecret)) {
    throw new RelayHttpError(
      "RELAYER_FALLBACK_SECRET is not a valid Stellar S... secret key",
      500,
      "INVALID_CONFIG"
    );
  }

  const sponsorKeypair = Keypair.fromSecret(fallbackSecret);
  const sponsorAccount = await ensureFriendbotFunded(
    rpc,
    sponsorKeypair.publicKey()
  );

  let finalTx: Transaction | FeeBumpTransaction;

  if (body.mode === "xdr") {
    const innerTx = decodeTransactionXdr(body.xdr, networkPassphrase);
    if (innerTx instanceof FeeBumpTransaction) {
      throw new RelayHttpError(
        "Nested FeeBumpTransaction is not supported",
        400,
        "INVALID_XDR"
      );
    }
    const resourceFee = extractTransactionResourceFee(innerTx);
    if (resourceFee > resourceFeeCap) {
      throw new RelayHttpError(
        `Transaction resource fee ${resourceFee.toString()} exceeds elevated cap ${resourceFeeCap.toString()}`,
        413,
        "FEE_LIMIT_EXCEEDED"
      );
    }
    const maxBumpFee = (
      resourceFee + BigInt(FALLBACK_BASE_FEE_STROOPS)
    ).toString();
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      sponsorKeypair.publicKey(),
      maxBumpFee,
      innerTx,
      networkPassphrase
    );
    feeBump.sign(sponsorKeypair);
    finalTx = feeBump;
  } else {
    const { hostFunc, authEntries } = decodeFuncAndAuth(body.func, body.auth);
    const rawTx = new TransactionBuilder(sponsorAccount, {
      fee: FALLBACK_BASE_FEE_STROOPS,
      networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: hostFunc,
          auth: authEntries,
        })
      )
      .setTimeout(60)
      .build();

    const sim = await rpc.simulateTransaction(rawTx);
    if (RpcApi.isSimulationError(sim)) {
      throw new RelayHttpError(
        `Soroban RPC simulation failed: ${sim.error}`,
        400,
        "SIMULATION_FAILED",
        sim.error
      );
    }
    if (!RpcApi.isSimulationSuccess(sim)) {
      throw new RelayHttpError(
        "Soroban RPC simulation did not succeed",
        400,
        "SIMULATION_FAILED",
        sim
      );
    }

    const minResourceFee = BigInt(sim.minResourceFee);
    if (minResourceFee > resourceFeeCap) {
      throw new RelayHttpError(
        `Simulated resource fee ${minResourceFee.toString()} exceeds elevated cap ${resourceFeeCap.toString()}`,
        413,
        "FEE_LIMIT_EXCEEDED"
      );
    }

    const normalizedTx = TransactionBuilder.fromXdr(
      rawTx.toXdr(),
      networkPassphrase
    ) as Transaction;
    const assembled = RpcApi.isSimulationRestore(sim)
      ? await rpc.prepareTransaction(normalizedTx)
      : assembleTransaction(normalizedTx, sim).build();

    assembled.sign(sponsorKeypair);
    finalTx = assembled;
  }

  const resourceFee = extractTransactionResourceFee(finalTx);
  const releaseReservation = await reserveDailySpend(resourceFee + BigInt(FALLBACK_BASE_FEE_STROOPS));
  const sendRes = await rpc.sendTransaction(finalTx);
  if (sendRes.status === "ERROR") {
    await releaseReservation();
    throw new RelayHttpError(
      "Soroban RPC rejected transaction before acceptance",
      400,
      "PRE_SUBMISSION_REJECTED"
    );
  }
  await onSubmitted?.(sendRes.hash);

  const polled = await rpc.pollTransaction(sendRes.hash, {
    attempts: 15,
  });

  if (polled.status === RpcApi.GetTransactionStatus.FAILED) {
    throw new RelayHttpError(
      "Transaction failed on-chain.",
      400,
      "ONCHAIN_FAILED",
      { hash: sendRes.hash }
    );
  }

  return {
    provider: "testnet-rpc-fallback" as const,
    transactionId: sendRes.hash,
    hash: sendRes.hash,
    status:
      polled.status === RpcApi.GetTransactionStatus.SUCCESS
        ? "confirmed"
        : "pending",
  };
}

export async function GET() {
  const hasOzApiKey = Boolean(process.env.OZ_RELAYER_API_KEY?.trim());
  const hasFallbackSecret = Boolean(process.env.RELAYER_FALLBACK_SECRET?.trim());

  return NextResponse.json({
    ok: hasOzApiKey || hasFallbackSecret,
    network: "testnet",
    mode: hasOzApiKey
      ? "openzeppelin-channels"
      : hasFallbackSecret
        ? "testnet-rpc-fallback"
        : "unconfigured",
    elevatedResourceFeeCapStroops: getElevatedResourceFeeCap().toString(),
  });
}

export async function POST(request: NextRequest) {
  let claimedIntentId: string | undefined;
  let submittedHash: string | undefined;
  let reservedRelease: (() => Promise<void>) | undefined;
  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_RELAY_REQUEST_BYTES) throw new RelayHttpError("Relay payload exceeds 64 KB", 413, "PAYLOAD_TOO_LARGE");
    let jsonBody: unknown;
    let raw: string;
    try { raw = await request.text(); } catch {
      throw new RelayHttpError("Invalid JSON body", 400, "INVALID_PARAMS");
    }
    if (!isRelayPayloadWithinLimit(raw)) throw new RelayHttpError("Relay payload exceeds 64 KB", 413, "PAYLOAD_TOO_LARGE");
    try { jsonBody = JSON.parse(raw); } catch {
      throw new RelayHttpError("Invalid JSON body", 400, "INVALID_PARAMS");
    }

    const parsedBody = parseRelayBody(jsonBody);
    const clientIp = request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (!takeRateLimit(`ip:${clientIp}`, IP_LIMIT)) throw new RelayHttpError("Relay request rate limit exceeded", 429, "RATE_LIMITED");
    const smartAccountId = getPayloadSmartAccount(parsedBody);
    if (parsedBody.intentId && (!smartAccountId || parsedBody.mode !== "func")) {
      throw new RelayHttpError("Idempotent relay intents require address-authenticated Soroban function payloads", 400, "INVALID_PARAMS");
    }
    if (smartAccountId && !takeRateLimit(`account:${smartAccountId}`, ACCOUNT_LIMIT)) throw new RelayHttpError("Relay account request rate limit exceeded", 429, "RATE_LIMITED");
    if (parsedBody.intentId && !takeRateLimit(`intent:${parsedBody.intentId}`, ACCOUNT_LIMIT)) throw new RelayHttpError("Relay intent request rate limit exceeded", 429, "RATE_LIMITED");
    const rpc = new RpcServer(getRpcUrl());
    const networkPassphrase = getNetworkPassphrase();
    const resourceFeeCap = getElevatedResourceFeeCap();
    await validateRelayPayloadScope(parsedBody, rpc, networkPassphrase);

    if (parsedBody.intentId) {
      const hostFuncHash = getHostFunctionHash(parsedBody);
      if (!hostFuncHash || !smartAccountId) throw new RelayHttpError("Invalid bridge intent identity", 400, "INVALID_PARAMS");
      const claim = await claimRelayIntent({ intentId: parsedBody.intentId, smartAccountId, hostFuncHash });
      if (claim.kind === "existing") {
        const existing = claim.record;
        if (existing.state === "pending" && !existing.txHash) throw new RelayHttpError("This intent is already being submitted", 409, "INTENT_IN_FLIGHT");
        if (!existing.txHash) throw new RelayHttpError("Existing intent has no transaction hash and remains unresolved", 409, "INTENT_IN_FLIGHT");
        const status = await reconcileSubmittedHash(rpc, existing.txHash);
        if (status === "confirmed") await updateRelayIntent(existing.intentId, { state: "confirmed", txHash: existing.txHash });
        else if (status === "failed") await updateRelayIntent(existing.intentId, { state: "failed", txHash: existing.txHash });
        return NextResponse.json({ success: true, data: { provider: "intent-store", transactionId: existing.txHash, hash: existing.txHash, status } });
      }
      claimedIntentId = parsedBody.intentId;
    }

    const onSubmitted = async (hash: string) => {
      submittedHash = hash;
      if (claimedIntentId) await updateRelayIntent(claimedIntentId, { state: "submitted", txHash: hash });
    };

    const ozApiKey = process.env.OZ_RELAYER_API_KEY?.trim();
    if (ozApiKey) {
      const reservation = await reserveDailySpend(await estimateRelayFee(parsedBody, rpc, networkPassphrase, resourceFeeCap));
      reservedRelease = reservation;
      const data = await submitViaOpenZeppelinChannels(
        ozApiKey,
        parsedBody,
        rpc,
        networkPassphrase,
        resourceFeeCap,
        onSubmitted
      );
      reservedRelease = undefined;
      if (claimedIntentId) await updateRelayIntent(claimedIntentId, { state: data.status === "confirmed" ? "confirmed" : "submitted", txHash: data.hash });
      return NextResponse.json({ success: true, data });
    }

    const fallbackSecret = process.env.RELAYER_FALLBACK_SECRET?.trim();
    if (!fallbackSecret) {
      throw new RelayHttpError(
        "Relayer is not configured: set OZ_RELAYER_API_KEY or RELAYER_FALLBACK_SECRET",
        500,
        "UNAUTHORIZED"
      );
    }

    const data = await submitViaTestnetRpcFallback(
      fallbackSecret,
      parsedBody,
      rpc,
      networkPassphrase,
      resourceFeeCap,
      onSubmitted
    );
    if (claimedIntentId) await updateRelayIntent(claimedIntentId, { state: data.status === "confirmed" ? "confirmed" : "submitted", txHash: data.hash });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    if (claimedIntentId && !submittedHash && error instanceof RelayHttpError && ["SIMULATION_FAILED", "FEE_LIMIT_EXCEEDED", "INVALID_XDR", "INVALID_PARAMS", "PRE_SUBMISSION_REJECTED", "UNAUTHORIZED", "INVALID_CONFIG"].includes(error.errorCode)) {
      await updateRelayIntent(claimedIntentId, { state: "failed" }).catch(() => undefined);
    }
    if (reservedRelease && !submittedHash && error instanceof RelayHttpError && ["SIMULATION_FAILED", "FEE_LIMIT_EXCEEDED", "FORBIDDEN_AUTH", "FORBIDDEN_CONTRACT", "FORBIDDEN_OPERATION", "INVALID_CONFIG", "INVALID_PARAMS", "INVALID_XDR"].includes(error.errorCode)) await reservedRelease();
    if (error instanceof RelayHttpError) {
      return NextResponse.json(
        {
          success: false,
          error: sanitizeRelayString(error.message),
          errorCode: error.errorCode,
          ...(error.details && typeof error.details === "object" && "hash" in error.details ? { details: { hash: (error.details as { hash: string }).hash } } : {}),
        },
        { status: error.status }
      );
    }
    if (error instanceof PluginExecutionError) {
      return NextResponse.json(
        {
          success: false,
          error: sanitizeRelayString(error.message),
          errorCode: error.errorDetails?.code ?? "RELAY_EXECUTION_FAILED",
        },
        { status: 400 }
      );
    }
    if (error instanceof PluginTransportError) {
      return NextResponse.json(
        {
          success: false,
          error: sanitizeRelayString(error.message),
          errorCode: "POOL_CAPACITY",
        },
        { status: error.statusCode || 502 }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: sanitizeRelayString(
          error instanceof Error ? error.message : "Relayer request failed"
        ),
        errorCode: submittedHash ? "SUBMISSION_UNKNOWN" : "RELAY_UNAVAILABLE",
        ...(submittedHash ? { details: { hash: submittedHash } } : {}),
      },
      { status: 500 }
    );
  }
}

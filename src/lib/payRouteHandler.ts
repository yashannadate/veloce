import { createHash } from "node:crypto";
import {
  ChannelsClient,
  PluginExecutionError,
  PluginTransportError,
} from "@openzeppelin/relayer-plugin-channels";
import {
  Account,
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
  decodeFuncAndAuth,
  getConfiguredSponsorPublicKeys,
} from "./relaySecurity.ts";
import {
  claimRelayIntent,
  releaseDailyRelaySpend,
  reserveDailyRelaySpend,
  updateRelayIntent,
} from "./db.ts";
import {
  MAX_RELAY_REQUEST_BYTES,
  SlidingWindowRateLimiter,
  isRelayPayloadWithinLimit,
} from "./relayAdmission.ts";
import {
  assertFeeForwarderAuthorizationTree,
  createSignedFeeQuote,
  getFeeForwarderEnvConfig,
  parseBridgeUsdcStroops,
  verifySignedFeeQuote,
} from "./feeForwarder.ts";

export interface PayJsonResult {
  status: number;
  body: Record<string, unknown>;
}

const DEFAULT_CHANNELS_BASE_URL = "https://channels.openzeppelin.com/testnet";
const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEFAULT_NETWORK_PASSPHRASE = Networks.TESTNET;
const DEFAULT_ELEVATED_RESOURCE_FEE_CAP_STROOPS = 3_000_000_000n;
const FALLBACK_BASE_FEE_STROOPS = "1000000";
const IP_LIMIT = 20;
const ACCOUNT_LIMIT = 10;
const payLimiter = new SlidingWindowRateLimiter();

export interface PayRouteDeps {
  rpc?: RpcServer;
  getLatestLedger?: () => Promise<number>;
  signingSecret?: string;
  feeForwarderContractId?: string;
  feeCollector?: string;
  usdcTokenId?: string;
  smartAccountWasmHash?: string;
  sponsorPublicKeys?: string[];
  limiter?: SlidingWindowRateLimiter;
  submitAuthorizedCall?: (params: {
    func: string;
    auth: string[];
    rpc: RpcServer;
    networkPassphrase: string;
    resourceFeeCap: bigint;
    onSubmitted: (hash: string) => Promise<void>;
  }) => Promise<{
    provider: "openzeppelin-channels" | "testnet-rpc-fallback";
    transactionId: string;
    hash: string;
    status: string;
  }>;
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
  if (!raw) return DEFAULT_ELEVATED_RESOURCE_FEE_CAP_STROOPS;
  try {
    const parsed = BigInt(raw);
    if (parsed <= 0n) throw new Error("non-positive");
    return parsed;
  } catch {
    throw new RelayHttpError(
      "OZ_MAX_RESOURCE_FEE_STROOPS must be a positive integer",
      500,
      "INVALID_CONFIG"
    );
  }
}

function getDailySponsorCap(): bigint {
  const raw = process.env.RELAY_DAILY_MAX_XLM_STROOPS?.trim();
  if (!raw) return 5_000_000_000n;
  try {
    const cap = BigInt(raw);
    if (cap <= 0n) throw new Error("non-positive");
    return cap;
  } catch {
    throw new RelayHttpError(
      "RELAY_DAILY_MAX_XLM_STROOPS must be a positive integer",
      500,
      "INVALID_CONFIG"
    );
  }
}

function dailySpendKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function sanitizePayError(text: string): string {
  let out = text.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
  for (const secret of [
    process.env.OZ_RELAYER_API_KEY?.trim(),
    process.env.RELAYER_FALLBACK_SECRET?.trim(),
    process.env.VELOCE_QUOTE_SIGNING_SECRET?.trim(),
  ]) {
    if (secret && secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

async function ensureFriendbotFunded(rpc: RpcServer, publicKey: string) {
  try {
    return await rpc.getAccount(publicKey);
  } catch {
    const friendbotUrl = `${DEFAULT_FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`;
    const res = await fetch(friendbotUrl, { cache: "no-store" });
    if (!res.ok) {
      throw new RelayHttpError(
        `Friendbot funding failed for fallback relayer ${publicKey}`,
        503,
        "POOL_CAPACITY"
      );
    }
    return rpc.getAccount(publicKey);
  }
}

async function estimateRelayFee(
  funcB64: string,
  authB64: string[],
  rpc: RpcServer,
  networkPassphrase: string,
  cap: bigint
): Promise<bigint> {
  try {
    const { hostFunc, authEntries } = decodeFuncAndAuth(funcB64, authB64);
    const configuredSource = process.env.DEPLOYER_PUBLIC_KEY?.trim();
    const source =
      configuredSource && StrKey.isValidEd25519PublicKey(configuredSource)
        ? await rpc
            .getAccount(configuredSource)
            .catch(
              () =>
                new Account(
                  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
                  "0"
                )
            )
        : new Account(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            "0"
          );
    const probe = new TransactionBuilder(source, {
      fee: FALLBACK_BASE_FEE_STROOPS,
      networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({ func: hostFunc, auth: authEntries })
      )
      .setTimeout(60)
      .build();
    const sim = await rpc.simulateTransaction(probe);
    return RpcApi.isSimulationSuccess(sim)
      ? BigInt(sim.minResourceFee) + BigInt(FALLBACK_BASE_FEE_STROOPS)
      : cap;
  } catch {
    return cap;
  }
}

async function submitAuthorizedPayCall(params: {
  func: string;
  auth: string[];
  rpc: RpcServer;
  networkPassphrase: string;
  resourceFeeCap: bigint;
  onSubmitted: (hash: string) => Promise<void>;
}): Promise<{
  provider: "openzeppelin-channels" | "testnet-rpc-fallback";
  transactionId: string;
  hash: string;
  status: string;
}> {
  const ozApiKey = process.env.OZ_RELAYER_API_KEY?.trim();
  const { hostFunc, authEntries } = decodeFuncAndAuth(params.func, params.auth);

  if (ozApiKey) {
    const baseUrl =
      process.env.OZ_CHANNELS_BASE_URL?.trim() || DEFAULT_CHANNELS_BASE_URL;
    const client = new ChannelsClient({
      baseUrl,
      apiKey: ozApiKey,
      timeout: 60_000,
    });
    const result = await client.submitSorobanTransaction({
      func: params.func,
      auth: params.auth,
    });
    if (!result.hash) {
      throw new RelayHttpError(
        "OpenZeppelin Channels did not return a transaction hash",
        502,
        "SUBMISSION_UNKNOWN"
      );
    }
    await params.onSubmitted(result.hash);
    return {
      provider: "openzeppelin-channels",
      transactionId: result.transactionId ?? result.hash,
      hash: result.hash,
      status: result.status ?? "submitted",
    };
  }

  const fallbackSecret = process.env.RELAYER_FALLBACK_SECRET?.trim();
  if (!fallbackSecret) {
    throw new RelayHttpError(
      "Relayer is not configured: set OZ_RELAYER_API_KEY or RELAYER_FALLBACK_SECRET",
      500,
      "UNAUTHORIZED"
    );
  }
  if (!StrKey.isValidEd25519SecretSeed(fallbackSecret)) {
    throw new RelayHttpError(
      "RELAYER_FALLBACK_SECRET is not a valid Stellar S... secret key",
      500,
      "INVALID_CONFIG"
    );
  }

  const sponsorKeypair = Keypair.fromSecret(fallbackSecret);
  const sponsorAccount = await ensureFriendbotFunded(
    params.rpc,
    sponsorKeypair.publicKey()
  );

  const rawTx = new TransactionBuilder(sponsorAccount, {
    fee: FALLBACK_BASE_FEE_STROOPS,
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({ func: hostFunc, auth: authEntries })
    )
    .setTimeout(60)
    .build();

  const sim = await params.rpc.simulateTransaction(rawTx);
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
      "SIMULATION_FAILED"
    );
  }

  const minResourceFee = BigInt(sim.minResourceFee);
  if (minResourceFee > params.resourceFeeCap) {
    throw new RelayHttpError(
      `Simulated resource fee ${minResourceFee.toString()} exceeds elevated cap ${params.resourceFeeCap.toString()}`,
      413,
      "FEE_LIMIT_EXCEEDED"
    );
  }

  const normalizedTx = TransactionBuilder.fromXdr(
    rawTx.toXdr(),
    params.networkPassphrase
  ) as Transaction;
  const assembled = RpcApi.isSimulationRestore(sim)
    ? await params.rpc.prepareTransaction(normalizedTx)
    : assembleTransaction(normalizedTx, sim).build();
  assembled.sign(sponsorKeypair);

  const sendRes = await params.rpc.sendTransaction(assembled);
  if (sendRes.status === "ERROR") {
    throw new RelayHttpError(
      "Soroban RPC rejected FeeForwarder transaction before acceptance",
      400,
      "PRE_SUBMISSION_REJECTED"
    );
  }
  await params.onSubmitted(sendRes.hash);

  const polled = await params.rpc.pollTransaction(sendRes.hash, {
    attempts: 15,
  });
  if (polled.status === RpcApi.GetTransactionStatus.FAILED) {
    throw new RelayHttpError("FeeForwarder transaction failed on-chain.", 400, "ONCHAIN_FAILED", {
      hash: sendRes.hash,
    });
  }

  return {
    provider: "testnet-rpc-fallback",
    transactionId: sendRes.hash,
    hash: sendRes.hash,
    status:
      polled.status === RpcApi.GetTransactionStatus.SUCCESS
        ? "confirmed"
        : "pending",
  };
}

export async function handlePayGet(
  request: Pick<Request, "url">,
  deps: PayRouteDeps = {}
): Promise<PayJsonResult> {
  try {
    const { searchParams } = new URL(request.url);
    const amountUsdc = searchParams.get("amountUsdc")?.trim() || "25";
    const bridgeAmountStroops = parseBridgeUsdcStroops(
      amountUsdc,
      "Bridge amount",
      false
    );

    const rpc = deps.rpc ?? new RpcServer(getRpcUrl());
    const currentLedger = deps.getLatestLedger
      ? await deps.getLatestLedger()
      : (await rpc.getLatestLedger()).sequence;

    const feeEnv = getFeeForwarderEnvConfig({
      feeForwarderContractId: deps.feeForwarderContractId,
      feeCollector: deps.feeCollector,
      usdcTokenId: deps.usdcTokenId,
      smartAccountWasmHash: deps.smartAccountWasmHash,
    });

    const quote = createSignedFeeQuote({
      bridgeAmountStroops,
      currentLedger,
      feeCollector: feeEnv.feeCollector,
      feeForwarderContractId: feeEnv.feeForwarderContractId,
      signingSecret: deps.signingSecret,
    });

    return {
      status: 200,
      body: {
        success: true,
        data: {
          ...quote,
          feeForwarderConfigured: feeEnv.isDeployedAddressConfigured,
        },
      },
    };
  } catch (error) {
    return {
      status: 400,
      body: {
        success: false,
        error: sanitizePayError(
          error instanceof Error ? error.message : "Failed to generate USDC fee quote"
        ),
      },
    };
  }
}

export async function handlePayPost(
  request: Pick<Request, "headers" | "text">,
  deps: PayRouteDeps = {}
): Promise<PayJsonResult> {
  let claimedIntentId: string | undefined;
  let submittedHash: string | undefined;
  let reservedDay: string | undefined;
  let reservedAmount = 0n;

  try {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (contentLength > MAX_RELAY_REQUEST_BYTES) {
      throw new RelayHttpError(
        "Pay request payload exceeds 64 KB",
        413,
        "PAYLOAD_TOO_LARGE"
      );
    }

    const raw = await request.text();
    if (!isRelayPayloadWithinLimit(raw)) {
      throw new RelayHttpError(
        "Pay request payload exceeds 64 KB",
        413,
        "PAYLOAD_TOO_LARGE"
      );
    }

    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(raw);
    } catch {
      throw new RelayHttpError("Invalid JSON body", 400, "INVALID_PARAMS");
    }

    if (!jsonBody || typeof jsonBody !== "object") {
      throw new RelayHttpError(
        "Request body must be a JSON object",
        400,
        "INVALID_PARAMS"
      );
    }

    const record = jsonBody as Record<string, unknown>;
    if ("xdr" in record) {
      throw new RelayHttpError(
        "/api/veloce/pay permits only signed { func, auth, quote } FeeForwarder calls",
        403,
        "FORBIDDEN_OPERATION"
      );
    }

    const func = typeof record.func === "string" ? record.func.trim() : "";
    const authRaw = Array.isArray(record.auth) ? record.auth : [];
    const auth = authRaw.every(
      (entry): entry is string => typeof entry === "string" && entry.trim().length > 0
    )
      ? authRaw.map((entry) => entry.trim())
      : [];

    if (!func || auth.length === 0 || auth.length !== authRaw.length) {
      throw new RelayHttpError(
        "Signed { func, auth } entries for FeeForwarder::forward_bridge are required",
        403,
        "FORBIDDEN_AUTH"
      );
    }

    const intentId =
      typeof record.intentId === "string" && record.intentId.trim()
        ? record.intentId.trim()
        : undefined;
    if (
      intentId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        intentId
      )
    ) {
      throw new RelayHttpError(
        "intentId must be a valid UUIDv4",
        400,
        "INVALID_PARAMS"
      );
    }

    const limiter = deps.limiter ?? payLimiter;
    const clientIp =
      request.headers.get("x-real-ip")?.trim() ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown";
    if (!limiter.take(`pay:ip:${clientIp}`, IP_LIMIT)) {
      throw new RelayHttpError(
        "Pay endpoint rate limit exceeded",
        429,
        "RATE_LIMITED"
      );
    }

    const rpc = deps.rpc ?? new RpcServer(getRpcUrl());
    const networkPassphrase = getNetworkPassphrase();
    const resourceFeeCap = getElevatedResourceFeeCap();
    const currentLedger = deps.getLatestLedger
      ? await deps.getLatestLedger()
      : (await rpc.getLatestLedger()).sequence;

    const feeEnv = getFeeForwarderEnvConfig({
      feeForwarderContractId: deps.feeForwarderContractId,
      feeCollector: deps.feeCollector,
      usdcTokenId: deps.usdcTokenId,
      smartAccountWasmHash: deps.smartAccountWasmHash,
    });

    const quoteCheck = verifySignedFeeQuote({
      quote: record.quote,
      currentLedger,
      expectedFeeForwarderContractId: feeEnv.feeForwarderContractId,
      expectedFeeCollector: feeEnv.feeCollector,
      signingSecret: deps.signingSecret,
    });
    if (!quoteCheck.ok) {
      throw new RelayHttpError(
        quoteCheck.error,
        quoteCheck.code === "QUOTE_EXPIRED" ? 400 : 403,
        quoteCheck.code
      );
    }

    const { hostFunc, authEntries } = decodeFuncAndAuth(func, auth);
    const sponsorKeys = getConfiguredSponsorPublicKeys({
      sponsorPublicKeys: deps.sponsorPublicKeys,
    });

    let smartAccountId: string;
    try {
      const checked = await assertFeeForwarderAuthorizationTree({
        hostFunc,
        authEntries,
        rpc,
        quote: quoteCheck.quote,
        usdcSacId: feeEnv.usdcTokenId,
        smartAccountWasmHash: feeEnv.smartAccountWasmHash,
        sponsorPublicKeys: sponsorKeys,
      });
      smartAccountId = checked.smartAccountId;
    } catch (err) {
      const code =
        err instanceof Error && "code" in err && typeof err.code === "string"
          ? err.code
          : "FORBIDDEN_AUTH";
      throw new RelayHttpError(
        err instanceof Error ? err.message : "FeeForwarder validation failed",
        code === "INVALID_PARAMS" || code === "INVALID_QUOTE" ? 400 : 403,
        code
      );
    }

    if (!limiter.take(`pay:account:${smartAccountId}`, ACCOUNT_LIMIT)) {
      throw new RelayHttpError(
        "Pay account rate limit exceeded",
        429,
        "RATE_LIMITED"
      );
    }

    if (intentId) {
      if (!limiter.take(`pay:intent:${intentId}`, ACCOUNT_LIMIT)) {
        throw new RelayHttpError(
          "Pay intent rate limit exceeded",
          429,
          "RATE_LIMITED"
        );
      }
      const hostFuncHash = createHash("sha256")
        .update(Buffer.from(func, "base64"))
        .digest("hex");
      const claim = await claimRelayIntent({
        intentId,
        smartAccountId,
        hostFuncHash,
      });
      if (claim.kind === "existing") {
        const existing = claim.record;
        if (existing.state === "pending" && !existing.txHash) {
          throw new RelayHttpError(
            "This payment intent is already in flight",
            409,
            "INTENT_IN_FLIGHT"
          );
        }
        return {
          status: 200,
          body: {
            success: true,
            data: {
              provider: "intent-store",
              transactionId: existing.txHash ?? existing.intentId,
              hash: existing.txHash ?? existing.intentId,
              status: existing.state,
            },
          },
        };
      }
      claimedIntentId = intentId;
    }

    const estimatedFee = deps.submitAuthorizedCall
      ? BigInt(FALLBACK_BASE_FEE_STROOPS)
      : await estimateRelayFee(func, auth, rpc, networkPassphrase, resourceFeeCap);

    const spendKey = dailySpendKey();
    if (
      !(await reserveDailyRelaySpend(
        spendKey,
        estimatedFee,
        getDailySponsorCap()
      ))
    ) {
      throw new RelayHttpError(
        "Daily sponsor fee cap exceeded",
        429,
        "DAILY_SPONSOR_CAP_EXCEEDED"
      );
    }
    reservedDay = spendKey;
    reservedAmount = estimatedFee;

    const onSubmitted = async (hash: string) => {
      submittedHash = hash;
      if (claimedIntentId) {
        await updateRelayIntent(claimedIntentId, {
          state: "submitted",
          txHash: hash,
        });
      }
    };

    const submitFn = deps.submitAuthorizedCall ?? submitAuthorizedPayCall;
    const data = await submitFn({
      func,
      auth,
      rpc,
      networkPassphrase,
      resourceFeeCap,
      onSubmitted,
    });

    if (claimedIntentId) {
      await updateRelayIntent(claimedIntentId, {
        state: data.status === "confirmed" ? "confirmed" : "submitted",
        txHash: data.hash,
      });
    }

    return {
      status: 200,
      body: {
        success: true,
        data: {
          ...data,
          quoteId: quoteCheck.quote.quoteId,
          feeStroops: quoteCheck.quote.feeStroops,
          relayerXlmSponsored: true,
        },
      },
    };
  } catch (error) {
    if (
      reservedDay &&
      reservedAmount > 0n &&
      !submittedHash &&
      error instanceof RelayHttpError &&
      [
        "SIMULATION_FAILED",
        "FEE_LIMIT_EXCEEDED",
        "PRE_SUBMISSION_REJECTED",
        "INVALID_PARAMS",
        "INVALID_CONFIG",
        "UNAUTHORIZED",
      ].includes(error.errorCode)
    ) {
      await releaseDailyRelaySpend(reservedDay, reservedAmount).catch(() => undefined);
    }
    if (
      claimedIntentId &&
      !submittedHash &&
      error instanceof RelayHttpError &&
      [
        "SIMULATION_FAILED",
        "FEE_LIMIT_EXCEEDED",
        "PRE_SUBMISSION_REJECTED",
        "INVALID_PARAMS",
        "INVALID_CONFIG",
        "UNAUTHORIZED",
      ].includes(error.errorCode)
    ) {
      await updateRelayIntent(claimedIntentId, { state: "failed" }).catch(
        () => undefined
      );
    }

    if (error instanceof RelayHttpError) {
      return {
        status: error.status,
        body: {
          success: false,
          error: sanitizePayError(error.message),
          errorCode: error.errorCode,
        },
      };
    }
    if (error instanceof PluginExecutionError) {
      return {
        status: 400,
        body: {
          success: false,
          error: sanitizePayError(error.message),
          errorCode: error.errorDetails?.code ?? "RELAY_EXECUTION_FAILED",
        },
      };
    }
    if (error instanceof PluginTransportError) {
      return {
        status: error.statusCode || 502,
        body: {
          success: false,
          error: sanitizePayError(error.message),
          errorCode: "POOL_CAPACITY",
        },
      };
    }

    return {
      status: 500,
      body: {
        success: false,
        error: sanitizePayError(
          error instanceof Error ? error.message : "FeeForwarder pay request failed"
        ),
        errorCode: submittedHash ? "SUBMISSION_UNKNOWN" : "RELAY_UNAVAILABLE",
      },
    };
  }
}

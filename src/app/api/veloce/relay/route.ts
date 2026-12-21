import { NextRequest, NextResponse } from "next/server";
import {
  ChannelsClient,
  PluginExecutionError,
  PluginTransportError,
} from "@openzeppelin/relayer-plugin-channels";
import {
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  Api as RpcApi,
  Server as RpcServer,
  assembleTransaction,
} from "@stellar/stellar-sdk/rpc";

export const runtime = "nodejs";

const DEFAULT_CHANNELS_BASE_URL = "https://channels.openzeppelin.com/testnet";
const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_FRIENDBOT_URL = "https://friendbot.stellar.org";
const DEFAULT_NETWORK_PASSPHRASE = Networks.TESTNET;

/**
 * Elevated resource-fee cap (2 XLM = 20,000,000 stroops) to accommodate
 * WebAuthn secp256r1 + custom policy __check_auth invocations.
 */
const DEFAULT_ELEVATED_RESOURCE_FEE_CAP_STROOPS = 20_000_000n;
const FALLBACK_BASE_FEE_STROOPS = "1000000";

type RelayRequestBody =
  | { mode: "func"; func: string; auth: string[] }
  | { mode: "xdr"; xdr: string };

class RelayHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errorCode: string,
    readonly details?: unknown
  ) {
    super(message);
  }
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

function parseRelayBody(raw: unknown): RelayRequestBody {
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

function decodeFuncAndAuth(funcB64: string, authB64: string[]): {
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

function decodeTransactionXdr(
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
  resourceFeeCap: bigint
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

  // If func+auth exceeds default channel simulation heuristics, verify simulation
  // fits our elevated smart-account cap before submitting.
  if (body.mode === "func") {
    const { hostFunc, authEntries } = decodeFuncAndAuth(body.func, body.auth);
    const simSource = await ensureFriendbotFunded(
      rpc,
      Keypair.fromPublicKey(
        process.env.DEPLOYER_PUBLIC_KEY?.trim() ||
          "GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN"
      ).publicKey()
    ).catch(() => null);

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
      "OpenZeppelin Channels did not return a transaction hash",
      502,
      "ONCHAIN_FAILED",
      result
    );
  }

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
  resourceFeeCap: bigint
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

  const sendRes = await rpc.sendTransaction(finalTx);
  if (sendRes.status === "ERROR") {
    throw new RelayHttpError(
      `Soroban RPC rejected transaction (${sendRes.errorResult?.toXdr("base64") ?? "ERROR"})`,
      400,
      "ONCHAIN_FAILED",
      sendRes
    );
  }

  const polled = await rpc.pollTransaction(sendRes.hash, {
    attempts: 15,
  });

  if (polled.status === RpcApi.GetTransactionStatus.FAILED) {
    throw new RelayHttpError(
      `Transaction failed on-chain: ${polled.resultXdr?.toXdr("base64") ?? sendRes.hash}`,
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
  try {
    let jsonBody: unknown;
    try {
      jsonBody = await request.json();
    } catch {
      throw new RelayHttpError("Invalid JSON body", 400, "INVALID_PARAMS");
    }

    const parsedBody = parseRelayBody(jsonBody);
    const rpc = new RpcServer(getRpcUrl());
    const networkPassphrase = getNetworkPassphrase();
    const resourceFeeCap = getElevatedResourceFeeCap();

    const ozApiKey = process.env.OZ_RELAYER_API_KEY?.trim();
    if (ozApiKey) {
      const data = await submitViaOpenZeppelinChannels(
        ozApiKey,
        parsedBody,
        rpc,
        networkPassphrase,
        resourceFeeCap
      );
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
      resourceFeeCap
    );
    return NextResponse.json({ success: true, data });
  } catch (error) {
    if (error instanceof RelayHttpError) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          errorCode: error.errorCode,
          details: error.details,
        },
        { status: error.status }
      );
    }
    if (error instanceof PluginExecutionError) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          errorCode: error.errorDetails?.code ?? "ONCHAIN_FAILED",
          details: error.errorDetails?.details,
        },
        { status: 400 }
      );
    }
    if (error instanceof PluginTransportError) {
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          errorCode: "POOL_CAPACITY",
        },
        { status: error.statusCode || 502 }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Relayer request failed",
        errorCode: "ONCHAIN_FAILED",
      },
      { status: 500 }
    );
  }
}

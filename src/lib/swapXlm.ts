import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import {
  Address,
  Asset,
  FeeBumpTransaction,
  Horizon,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  Api as RpcApi,
  Server as RpcServer,
  assembleTransaction,
} from "@stellar/stellar-sdk/rpc";
import { claimXlmSwapTx, releaseXlmSwapTx } from "./db.ts";
import {
  DEFAULT_NATIVE_XLM_SAC_ID,
  DEFAULT_USDC_SAC_ID,
} from "./relaySecurity.ts";

const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org/";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const FALLBACK_BASE_FEE_STROOPS = "1000000";
const MIN_SWAP_STROOPS = 100_000n; // 0.01 XLM or $0.01 USDC

export type SwapDirection = "xlm_to_usdc" | "usdc_to_xlm";

let escrowQueue: Promise<void> = Promise.resolve();

function withEscrowLock<T>(work: () => Promise<T>): Promise<T> {
  const next = escrowQueue.then(work, work);
  escrowQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function getRpcUrl(): string {
  return (
    process.env.STELLAR_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_STELLAR_RPC_URL?.trim() ||
    DEFAULT_RPC_URL
  );
}

export function getHorizonUrl(): string {
  return process.env.STELLAR_HORIZON_URL?.trim() || DEFAULT_HORIZON_URL;
}

export function getNetworkPassphrase(): string {
  return process.env.STELLAR_NETWORK_PASSPHRASE?.trim() || Networks.TESTNET;
}

export function getUsdcSacId(): string {
  return (
    process.env.USDC_SAC_ID?.trim() ||
    process.env.NEXT_PUBLIC_USDC_SAC_ID?.trim() ||
    DEFAULT_USDC_SAC_ID
  );
}

export function getNativeXlmSacId(): string {
  return (
    process.env.NATIVE_XLM_SAC_ID?.trim() ||
    process.env.NEXT_PUBLIC_NATIVE_XLM_SAC_ID?.trim() ||
    DEFAULT_NATIVE_XLM_SAC_ID
  );
}

export function formatStroops7(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0");
  return `${sign}${whole}.${frac}`;
}

export function formatStroops2(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = ((stroops % 10_000_000n) / 100_000n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

export function parseStroops7(decimal: string): bigint {
  const cleaned = decimal.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    throw new Error(`Invalid Stellar 7-decimal amount: ${decimal}`);
  }
  const [whole, frac = ""] = cleaned.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

/**
 * Derives a dedicated deterministic non-sponsor swap escrow account from the
 * configured fallback relayer secret so user-signed SAC transfers never
 * touch the sponsor keypair guarded by `/api/veloce/relay`.
 */
export function deriveSwapEscrowKeypair(
  sponsorSecret = process.env.RELAYER_FALLBACK_SECRET?.trim()
): Keypair {
  const overrideSeed = process.env.VELOCE_SWAP_ESCROW_SECRET?.trim();
  if (overrideSeed && StrKey.isValidEd25519SecretSeed(overrideSeed)) {
    return Keypair.fromSecret(overrideSeed);
  }
  if (!sponsorSecret || !StrKey.isValidEd25519SecretSeed(sponsorSecret)) {
    throw new Error("Server swap settlement key is not configured.");
  }
  const sponsorKp = Keypair.fromSecret(sponsorSecret);
  const seedBytes = sha256(
    utf8ToBytes(`veloce:xlm-swap-escrow:v1:${sponsorSecret}`)
  );
  const escrowKp = Keypair.fromRawEd25519Seed(Buffer.from(seedBytes));
  if (escrowKp.publicKey() === sponsorKp.publicKey()) {
    throw new Error("Derived swap escrow key must not match sponsor key.");
  }
  return escrowKp;
}

export interface SwapQuote {
  direction: SwapDirection;
  inStroops: string;
  inFormatted: string;
  expectedOutStroops: string;
  expectedOutFormatted: string;
  minOutStroops: string;
  swapSettlementAddress: string;
  // Backwards-compatible aliases for xlm_to_usdc callers
  xlmStroops: string;
  xlmFormatted: string;
  expectedUsdcStroops: string;
  expectedUsdcFormatted: string;
  minUsdcStroops: string;
  path: Array<{ asset_type: string; asset_code?: string; asset_issuer?: string }>;
}

export async function fetchLiveSwapQuote(params: {
  direction: SwapDirection;
  amountStroops: bigint;
  swapSettlementAddress: string;
  horizonUrl?: string;
}): Promise<SwapQuote> {
  if (params.amountStroops < MIN_SWAP_STROOPS) {
    throw new Error(
      params.direction === "xlm_to_usdc"
        ? "Minimum XLM amount to swap is 0.01 XLM."
        : "Minimum USDC amount to swap is $0.01 USDC."
    );
  }
  const horizonBase = params.horizonUrl ?? getHorizonUrl();
  const amountStr = formatStroops7(params.amountStroops);
  const queryUrl = new URL(`${horizonBase}/paths/strict-send`);
  if (params.direction === "xlm_to_usdc") {
    queryUrl.searchParams.set("source_asset_type", "native");
    queryUrl.searchParams.set("source_amount", amountStr);
    queryUrl.searchParams.set("destination_assets", `USDC:${USDC_ISSUER}`);
  } else {
    queryUrl.searchParams.set("source_asset_type", "credit_alphanum4");
    queryUrl.searchParams.set("source_asset_code", "USDC");
    queryUrl.searchParams.set("source_asset_issuer", USDC_ISSUER);
    queryUrl.searchParams.set("source_amount", amountStr);
    queryUrl.searchParams.set("destination_assets", "native");
  }

  const response = await fetch(queryUrl.toString(), {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error("Could not fetch live Stellar DEX rate.");
  }
  const payload = (await response.json()) as {
    _embedded?: {
      records?: Array<{
        destination_amount?: string;
        path?: Array<{
          asset_type: string;
          asset_code?: string;
          asset_issuer?: string;
        }>;
      }>;
    };
  };
  const best = payload._embedded?.records?.[0];
  if (!best || typeof best.destination_amount !== "string") {
    throw new Error(
      "No live Stellar Testnet DEX liquidity path found for this amount."
    );
  }
  const expectedOutStroops = parseStroops7(best.destination_amount);
  if (expectedOutStroops <= 0n) {
    throw new Error("Stellar DEX returned a zero output quote.");
  }
  const minOutStroops =
    expectedOutStroops > 100n ? (expectedOutStroops * 95n) / 100n : 1n;

  const inFormatted = formatStroops2(params.amountStroops);
  const expectedOutFormatted = formatStroops2(expectedOutStroops);

  return {
    direction: params.direction,
    inStroops: params.amountStroops.toString(),
    inFormatted,
    expectedOutStroops: expectedOutStroops.toString(),
    expectedOutFormatted,
    minOutStroops: minOutStroops.toString(),
    swapSettlementAddress: params.swapSettlementAddress,
    xlmStroops:
      params.direction === "xlm_to_usdc"
        ? params.amountStroops.toString()
        : expectedOutStroops.toString(),
    xlmFormatted:
      params.direction === "xlm_to_usdc" ? inFormatted : expectedOutFormatted,
    expectedUsdcStroops:
      params.direction === "xlm_to_usdc"
        ? expectedOutStroops.toString()
        : params.amountStroops.toString(),
    expectedUsdcFormatted:
      params.direction === "xlm_to_usdc" ? expectedOutFormatted : inFormatted,
    minUsdcStroops: minOutStroops.toString(),
    path: Array.isArray(best.path) ? best.path : [],
  };
}

interface HorizonAccountLite {
  sequence: string;
  balances: Array<{
    asset_type: string;
    asset_code?: string;
    asset_issuer?: string;
    balance: string;
  }>;
}

async function loadHorizonAccount(
  horizonBase: string,
  publicKey: string
): Promise<HorizonAccountLite | null> {
  const res = await fetch(
    `${horizonBase}/accounts/${encodeURIComponent(publicKey)}`,
    { cache: "no-store" }
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error("Failed to query Stellar Horizon account state.");
  }
  return (await res.json()) as HorizonAccountLite;
}

function getUsdcBalanceStroops(account: HorizonAccountLite): bigint {
  const usdc = account.balances.find(
    (b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER
  );
  if (!usdc) return 0n;
  return parseStroops7(usdc.balance);
}

function getNativeXlmBalanceStroops(account: HorizonAccountLite): bigint {
  const xlm = account.balances.find((b) => b.asset_type === "native");
  if (!xlm) return 0n;
  return parseStroops7(xlm.balance);
}

async function ensureEscrowAccountReady(params: {
  escrowKeypair: Keypair;
  sponsorKeypair: Keypair;
  horizon: Horizon.Server;
  horizonBase: string;
  networkPassphrase: string;
}): Promise<HorizonAccountLite> {
  let escrowAcc = await loadHorizonAccount(
    params.horizonBase,
    params.escrowKeypair.publicKey()
  );

  if (!escrowAcc) {
    const fbUrl = new URL(FRIENDBOT_URL);
    fbUrl.searchParams.set("addr", params.escrowKeypair.publicKey());
    const fbRes = await fetch(fbUrl.toString(), { cache: "no-store" }).catch(
      () => null
    );
    if (!fbRes || !fbRes.ok) {
      const sponsorAcc = await loadHorizonAccount(
        params.horizonBase,
        params.sponsorKeypair.publicKey()
      );
      if (!sponsorAcc) {
        const fbSponsor = new URL(FRIENDBOT_URL);
        fbSponsor.searchParams.set("addr", params.sponsorKeypair.publicKey());
        await fetch(fbSponsor.toString(), { cache: "no-store" });
      }
      const freshSponsor = await params.horizon.loadAccount(
        params.sponsorKeypair.publicKey()
      );
      const createTx = new TransactionBuilder(freshSponsor, {
        fee: String(await params.horizon.fetchBaseFee()),
        networkPassphrase: params.networkPassphrase,
      })
        .addOperation(
          Operation.createAccount({
            destination: params.escrowKeypair.publicKey(),
            startingBalance: "5",
          })
        )
        .setTimeout(60)
        .build();
      createTx.sign(params.sponsorKeypair);
      await params.horizon.submitTransaction(createTx);
    }
    escrowAcc = await loadHorizonAccount(
      params.horizonBase,
      params.escrowKeypair.publicKey()
    );
  }

  if (!escrowAcc) {
    throw new Error("Could not initialize swap escrow account on Stellar Testnet.");
  }

  const hasUsdcTrust = escrowAcc.balances.some(
    (b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER
  );
  if (!hasUsdcTrust) {
    const escrowLoaded = await params.horizon.loadAccount(
      params.escrowKeypair.publicKey()
    );
    const trustTx = new TransactionBuilder(escrowLoaded, {
      fee: String(await params.horizon.fetchBaseFee()),
      networkPassphrase: params.networkPassphrase,
    })
      .addOperation(
        Operation.changeTrust({
          asset: new Asset("USDC", USDC_ISSUER),
        })
      )
      .setTimeout(60)
      .build();
    trustTx.sign(params.escrowKeypair);
    await params.horizon.submitTransaction(trustTx);
    const reloaded = await loadHorizonAccount(
      params.horizonBase,
      params.escrowKeypair.publicKey()
    );
    if (!reloaded) {
      throw new Error("Swap escrow account unavailable after USDC trustline setup.");
    }
    return reloaded;
  }

  return escrowAcc;
}

export function extractVerifiedSwapDepositTransfer(params: {
  envelopeXdr: xdr.TransactionEnvelope;
  networkPassphrase: string;
  expectedSacId: string;
  expectedFrom: string;
  expectedTo: string;
}): bigint {
  const parsed = TransactionBuilder.fromXdr(
    params.envelopeXdr,
    params.networkPassphrase
  );
  const innerTx =
    parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;

  for (const op of innerTx.operations) {
    if (op.type !== "invokeHostFunction") continue;
    const hf = (op as unknown as { func: xdr.HostFunction }).func;
    if (hf.type !== "hostFunctionTypeInvokeContract") continue;
    const target = Address.fromScAddress(
      hf.invokeContract.contractAddress
    ).toString();
    if (
      target !== params.expectedSacId ||
      hf.invokeContract.functionName.toString() !== "transfer" ||
      hf.invokeContract.args.length !== 3
    ) {
      continue;
    }
    const [fromVal, toVal, amountVal] = hf.invokeContract.args;
    if (
      fromVal.type !== "scvAddress" ||
      toVal.type !== "scvAddress" ||
      amountVal.type !== "scvI128"
    ) {
      continue;
    }
    const fromAddr = Address.fromScAddress(fromVal.address).toString();
    const toAddr = Address.fromScAddress(toVal.address).toString();
    const amount = scValToNative(amountVal);
    if (
      fromAddr === params.expectedFrom &&
      toAddr === params.expectedTo &&
      typeof amount === "bigint" &&
      amount >= MIN_SWAP_STROOPS
    ) {
      return amount;
    }
  }

  throw new Error(
    "Transaction did not transfer funds to the Veloce swap settlement account."
  );
}

export function extractVerifiedXlmDepositTransfer(params: {
  envelopeXdr: xdr.TransactionEnvelope;
  networkPassphrase: string;
  nativeXlmSacId: string;
  expectedFrom: string;
  expectedTo: string;
}): bigint {
  return extractVerifiedSwapDepositTransfer({
    envelopeXdr: params.envelopeXdr,
    networkPassphrase: params.networkPassphrase,
    expectedSacId: params.nativeXlmSacId,
    expectedFrom: params.expectedFrom,
    expectedTo: params.expectedTo,
  });
}

function parseDirection(raw: unknown): SwapDirection {
  return raw === "usdc_to_xlm" ? "usdc_to_xlm" : "xlm_to_usdc";
}

export interface SwapRouteResult {
  status: number;
  body: Record<string, unknown>;
}

export async function handleSwapXlmGet(
  request: Pick<Request, "url">
): Promise<SwapRouteResult> {
  try {
    const { searchParams } = new URL(request.url);
    const direction = parseDirection(searchParams.get("direction"));
    const rawStroops =
      searchParams.get("amountStroops")?.trim() ||
      searchParams.get("xlmStroops")?.trim() ||
      "";
    if (!/^\d+$/.test(rawStroops)) {
      return {
        status: 400,
        body: { ok: false, error: "Valid amountStroops integer is required." },
      };
    }
    const amountStroops = BigInt(rawStroops);
    const escrowKp = deriveSwapEscrowKeypair();
    const quote = await fetchLiveSwapQuote({
      direction,
      amountStroops,
      swapSettlementAddress: escrowKp.publicKey(),
    });
    return { status: 200, body: { ok: true, quote } };
  } catch (err) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Could not load Stellar DEX swap quote.",
      },
    };
  }
}

export async function handleSwapXlmPost(
  request: Pick<Request, "json">
): Promise<SwapRouteResult> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON payload." } };
  }

  const fallbackSecret = process.env.RELAYER_FALLBACK_SECRET?.trim();
  if (!fallbackSecret || !StrKey.isValidEd25519SecretSeed(fallbackSecret)) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "Swap relayer is not configured on this server.",
      },
    };
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";
  const direction = parseDirection(body.direction);
  const sponsorKp = Keypair.fromSecret(fallbackSecret);
  const escrowKp = deriveSwapEscrowKeypair(fallbackSecret);
  const horizonBase = getHorizonUrl();
  const horizon = new Horizon.Server(horizonBase);
  const networkPassphrase = getNetworkPassphrase();

  if (action === "prepare") {
    const rawStroops =
      body.amountStroops !== undefined
        ? String(body.amountStroops).trim()
        : body.xlmStroops !== undefined
          ? String(body.xlmStroops).trim()
          : "";
    if (!/^\d+$/.test(rawStroops)) {
      return {
        status: 400,
        body: { ok: false, error: "Valid amountStroops integer is required." },
      };
    }
    const amountStroops = BigInt(rawStroops);
    if (amountStroops < MIN_SWAP_STROOPS) {
      return {
        status: 400,
        body: {
          ok: false,
          error:
            direction === "xlm_to_usdc"
              ? "Minimum XLM amount to swap is 0.01 XLM."
              : "Minimum USDC amount to swap is $0.01 USDC.",
        },
      };
    }

    try {
      const [quote] = await Promise.all([
        fetchLiveSwapQuote({
          direction,
          amountStroops,
          swapSettlementAddress: escrowKp.publicKey(),
          horizonUrl: horizonBase,
        }),
        withEscrowLock(() =>
          ensureEscrowAccountReady({
            escrowKeypair: escrowKp,
            sponsorKeypair: sponsorKp,
            horizon,
            horizonBase,
            networkPassphrase,
          })
        ),
      ]);
      return { status: 200, body: { ok: true, quote } };
    } catch (err) {
      return {
        status: 502,
        body: {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not prepare Stellar DEX swap.",
        },
      };
    }
  }

  if (action === "settle") {
    const smartAccountId =
      typeof body.smartAccountId === "string"
        ? body.smartAccountId.trim()
        : "";
    const depositTxHash =
      typeof body.depositTxHash === "string"
        ? body.depositTxHash.trim()
        : typeof body.xlmDepositTxHash === "string"
          ? body.xlmDepositTxHash.trim()
          : "";
    const minOutRaw =
      body.minOutStroops !== undefined
        ? String(body.minOutStroops).trim()
        : body.minUsdcStroops !== undefined
          ? String(body.minUsdcStroops).trim()
          : "1";

    if (!StrKey.isValidContract(smartAccountId)) {
      return {
        status: 400,
        body: { ok: false, error: "Valid smartAccountId (C...) is required." },
      };
    }
    if (!/^[0-9a-fA-F]{64}$/.test(depositTxHash)) {
      return {
        status: 400,
        body: { ok: false, error: "Valid 64-hex depositTxHash is required." },
      };
    }

    const minOutStroops = /^\d+$/.test(minOutRaw) ? BigInt(minOutRaw) : 1n;

    const claimed = await claimXlmSwapTx(depositTxHash);
    if (!claimed) {
      return {
        status: 409,
        body: {
          ok: false,
          error: "This deposit transaction was already swapped.",
        },
      };
    }

    let swapSubmitted = false;
    try {
      const rpc = new RpcServer(getRpcUrl());
      const txStatus = await rpc.getTransaction(depositTxHash);
      if (txStatus.status !== RpcApi.GetTransactionStatus.SUCCESS) {
        throw new Error(
          "Deposit transaction is not confirmed on Stellar Testnet yet."
        );
      }

      const expectedInputSacId =
        direction === "xlm_to_usdc" ? getNativeXlmSacId() : getUsdcSacId();
      const verifiedInStroops = extractVerifiedSwapDepositTransfer({
        envelopeXdr: txStatus.envelopeXdr,
        networkPassphrase,
        expectedSacId: expectedInputSacId,
        expectedFrom: smartAccountId,
        expectedTo: escrowKp.publicKey(),
      });

      const quote = await fetchLiveSwapQuote({
        direction,
        amountStroops: verifiedInStroops,
        swapSettlementAddress: escrowKp.publicKey(),
        horizonUrl: horizonBase,
      });

      const dexResult = await withEscrowLock(async () => {
        const readyEscrow = await ensureEscrowAccountReady({
          escrowKeypair: escrowKp,
          sponsorKeypair: sponsorKp,
          horizon,
          horizonBase,
          networkPassphrase,
        });
        const usdcBefore = getUsdcBalanceStroops(readyEscrow);
        const xlmBefore = getNativeXlmBalanceStroops(readyEscrow);

        const escrowHorizonAcc = await horizon.loadAccount(
          escrowKp.publicKey()
        );
        const destMinStroops =
          BigInt(quote.minOutStroops) < minOutStroops
            ? BigInt(quote.minOutStroops)
            : minOutStroops;
        const usdcAsset = new Asset("USDC", USDC_ISSUER);
        const sendAsset = direction === "xlm_to_usdc" ? Asset.native() : usdcAsset;
        const destAsset = direction === "xlm_to_usdc" ? usdcAsset : Asset.native();
        const pathAssets = quote.path
          .filter((p) => p.asset_type !== "native" && p.asset_code && p.asset_issuer)
          .map((p) => new Asset(p.asset_code!, p.asset_issuer!));

        const dexTx = new TransactionBuilder(escrowHorizonAcc, {
          fee: String(await horizon.fetchBaseFee()),
          networkPassphrase,
        })
          .addOperation(
            Operation.pathPaymentStrictSend({
              sendAsset,
              sendAmount: formatStroops7(verifiedInStroops),
              destination: escrowKp.publicKey(),
              destAsset,
              destMin: formatStroops7(destMinStroops > 0n ? destMinStroops : 1n),
              path: pathAssets,
            })
          )
          .setTimeout(60)
          .build();
        dexTx.sign(escrowKp);

        const dexSubmit = await horizon.submitTransaction(dexTx);
        swapSubmitted = true;

        const afterEscrow = await loadHorizonAccount(
          horizonBase,
          escrowKp.publicKey()
        );
        const feeChargedStroops = BigInt(
          String(
            (dexSubmit as { fee_charged?: string | number }).fee_charged ?? 0
          )
        );

        let receivedOutStroops: bigint;
        if (direction === "xlm_to_usdc") {
          const usdcAfter = afterEscrow ? getUsdcBalanceStroops(afterEscrow) : 0n;
          receivedOutStroops =
            usdcAfter > usdcBefore
              ? usdcAfter - usdcBefore
              : BigInt(quote.expectedOutStroops);
        } else {
          const xlmAfter = afterEscrow
            ? getNativeXlmBalanceStroops(afterEscrow)
            : 0n;
          receivedOutStroops =
            xlmAfter + feeChargedStroops > xlmBefore
              ? xlmAfter + feeChargedStroops - xlmBefore
              : BigInt(quote.expectedOutStroops);
        }

        if (receivedOutStroops <= 0n) {
          throw new Error("DEX swap completed with zero output.");
        }

        const payoutSacId =
          direction === "xlm_to_usdc" ? getUsdcSacId() : getNativeXlmSacId();
        const escrowRpcAcc = await rpc.getAccount(escrowKp.publicKey());
        const deliverRaw = new TransactionBuilder(escrowRpcAcc, {
          fee: FALLBACK_BASE_FEE_STROOPS,
          networkPassphrase,
        })
          .addOperation(
            Operation.invokeContractFunction({
              contract: payoutSacId,
              function: "transfer",
              args: [
                Address.fromString(escrowKp.publicKey()).toScVal(),
                Address.fromString(smartAccountId).toScVal(),
                nativeToScVal(receivedOutStroops, { type: "i128" }),
              ],
            })
          )
          .setTimeout(60)
          .build();

        const sim = await rpc.simulateTransaction(deliverRaw);
        if (RpcApi.isSimulationError(sim)) {
          throw new Error("Failed to simulate swap payout to smart account.");
        }
        const prepared = RpcApi.isSimulationRestore(sim)
          ? await rpc.prepareTransaction(deliverRaw)
          : assembleTransaction(deliverRaw, sim).build();
        prepared.sign(escrowKp);

        const payoutSend = await rpc.sendTransaction(prepared);
        if (payoutSend.status === "ERROR") {
          throw new Error("Swap payout transaction was rejected.");
        }
        const payoutRes = await rpc.pollTransaction(payoutSend.hash, {
          attempts: 30,
        });
        if (payoutRes.status !== RpcApi.GetTransactionStatus.SUCCESS) {
          throw new Error(
            "Swap payout is still confirming on Testnet. Check Activity shortly."
          );
        }

        const inFormatted = formatStroops2(verifiedInStroops);
        const outFormatted = formatStroops2(receivedOutStroops);

        return {
          direction,
          swapTxHash: dexSubmit.hash,
          deliveryTxHash: payoutSend.hash,
          swappedInStroops: verifiedInStroops.toString(),
          swappedInFormatted: inFormatted,
          swappedOutStroops: receivedOutStroops.toString(),
          swappedOutFormatted: outFormatted,
          swappedXlmFormatted:
            direction === "xlm_to_usdc" ? inFormatted : outFormatted,
          swappedUsdcFormatted:
            direction === "xlm_to_usdc" ? outFormatted : inFormatted,
          swappedUsdcStroops:
            direction === "xlm_to_usdc"
              ? receivedOutStroops.toString()
              : verifiedInStroops.toString(),
        };
      });

      return { status: 200, body: { ok: true, ...dexResult } };
    } catch (err) {
      if (!swapSubmitted) {
        await releaseXlmSwapTx(depositTxHash);
      }
      return {
        status: 502,
        body: {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not complete Stellar DEX swap settlement.",
        },
      };
    }
  }

  return {
    status: 400,
    body: { ok: false, error: "Unsupported swap action." },
  };
}

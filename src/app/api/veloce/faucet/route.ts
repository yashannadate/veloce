import {
  Account,
  Address,
  Asset,
  Horizon,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import {
  Api as RpcApi,
  Server as RpcServer,
  assembleTransaction,
} from "@stellar/stellar-sdk/rpc";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_NETWORK_PASSPHRASE = Networks.TESTNET;
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org/";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC_SAC =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const NATIVE_XLM_SAC =
  process.env.NATIVE_XLM_SAC_ID?.trim() ||
  process.env.NEXT_PUBLIC_NATIVE_XLM_SAC_ID?.trim() ||
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const CLAIM_AMOUNT_STROOPS = 250_000_000n;
const MIN_SPONSOR_USDC_STROOPS = 250_000_000n;
const MIN_SPONSOR_XLM_STROOPS = 300_000_000n;
const CLAIM_COOLDOWN_MS = 60_000;
const FALLBACK_BASE_FEE_STROOPS = "1000000";

interface HorizonAccount {
  sequence: string;
  balances: Array<{
    asset_type: string;
    asset_code?: string;
    asset_issuer?: string;
    balance: string;
  }>;
}

class FaucetError extends Error {
  constructor(
    message: string,
    readonly status: number = 500
  ) {
    super(message);
    this.name = "FaucetError";
  }
}

const claimTimes = new Map<string, number>();
let sponsorQueue: Promise<void> = Promise.resolve();

function getRpcUrl(): string {
  return process.env.STELLAR_RPC_URL?.trim() || DEFAULT_RPC_URL;
}

function getNetworkPassphrase(): string {
  return (
    process.env.STELLAR_NETWORK_PASSPHRASE?.trim() ||
    DEFAULT_NETWORK_PASSPHRASE
  );
}

function claimAddress(address: string): boolean {
  const now = Date.now();
  for (const [claimedAddress, claimedAt] of claimTimes) {
    if (now - claimedAt >= CLAIM_COOLDOWN_MS) claimTimes.delete(claimedAddress);
  }

  const lastClaimAt = claimTimes.get(address);
  if (lastClaimAt !== undefined && now - lastClaimAt < CLAIM_COOLDOWN_MS) {
    return false;
  }

  claimTimes.set(address, now);
  if (claimTimes.size > 10_000) {
    const oldestAddress = claimTimes.keys().next().value;
    if (oldestAddress) claimTimes.delete(oldestAddress);
  }
  return true;
}

function withSponsorLock<T>(action: () => Promise<T>): Promise<T> {
  const result = sponsorQueue.then(action, action);
  sponsorQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

async function loadHorizonAccount(
  publicKey: string
): Promise<HorizonAccount | null> {
  const response = await fetch(
    `${HORIZON_URL}/accounts/${encodeURIComponent(publicKey)}`,
    { cache: "no-store" }
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new FaucetError("Could not check the funding account on Testnet.", 502);
  }
  return (await response.json()) as HorizonAccount;
}

async function ensureSponsorFunded(
  publicKey: string
): Promise<HorizonAccount> {
  let account = await loadHorizonAccount(publicKey);
  if (account) return account;

  const friendbotUrl = new URL(FRIENDBOT_URL);
  friendbotUrl.searchParams.set("addr", publicKey);
  const response = await fetch(friendbotUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new FaucetError("Could not initialize the Testnet funding account.", 502);
  }

  account = await loadHorizonAccount(publicKey);
  if (!account) {
    throw new FaucetError("The Testnet funding account is not available yet.", 502);
  }
  return account;
}

function amountToStroops(amount: string): bigint {
  const [whole, fractional = ""] = amount.split(".");
  return BigInt(whole) * 10_000_000n +
    BigInt(fractional.padEnd(7, "0").slice(0, 7));
}

async function ensureSponsorUsdc(
  keypair: Keypair,
  account: HorizonAccount,
  horizon: Horizon.Server,
  networkPassphrase: string
): Promise<void> {
  const sponsorPublicKey = keypair.publicKey();
  const usdcAsset = new Asset("USDC", USDC_ISSUER);
  const usdcBalance = account.balances.find(
    (balance) =>
      balance.asset_code === "USDC" &&
      balance.asset_issuer === USDC_ISSUER
  );
  if (
    usdcBalance &&
    amountToStroops(usdcBalance.balance) >= MIN_SPONSOR_USDC_STROOPS
  ) {
    return;
  }

  const transaction = new TransactionBuilder(
    new Account(sponsorPublicKey, account.sequence),
    {
      fee: String(await horizon.fetchBaseFee()),
      networkPassphrase,
    }
  );
  if (!usdcBalance) {
    transaction.addOperation(Operation.changeTrust({ asset: usdcAsset }));
  }
  transaction.addOperation(
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "2000",
      destination: sponsorPublicKey,
      destAsset: usdcAsset,
      destAmount: "100",
      path: [],
    })
  );

  const signedTransaction = transaction.setTimeout(60).build();
  signedTransaction.sign(keypair);
  try {
    await horizon.submitTransaction(signedTransaction);
  } catch {
    throw new FaucetError(
      "The funding account could not replenish its Testnet USDC balance.",
      503
    );
  }
}

async function ensureSponsorXlm(
  keypair: Keypair,
  account: HorizonAccount
): Promise<void> {
  const xlmEntry = account.balances.find((b) => b.asset_type === "native");
  const xlmStroops = xlmEntry ? amountToStroops(xlmEntry.balance) : 0n;
  if (xlmStroops >= MIN_SPONSOR_XLM_STROOPS) {
    return;
  }
  const fbUrl = new URL(FRIENDBOT_URL);
  fbUrl.searchParams.set("addr", keypair.publicKey());
  const res = await fetch(fbUrl, { cache: "no-store" });
  if (!res.ok) {
    throw new FaucetError(
      "The Testnet sponsor account could not replenish native XLM.",
      503
    );
  }
}

async function submitSacTransfer(
  keypair: Keypair,
  recipient: string,
  sacContractId: string,
  assetLabel: "USDC" | "XLM",
  rpc: RpcServer,
  networkPassphrase: string
): Promise<string> {
  const sponsorPublicKey = keypair.publicKey();
  const sponsorAccount = await rpc.getAccount(sponsorPublicKey);
  const rawTransaction = new TransactionBuilder(sponsorAccount, {
    fee: FALLBACK_BASE_FEE_STROOPS,
    networkPassphrase,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: sacContractId,
        function: "transfer",
        args: [
          Address.fromString(sponsorPublicKey).toScVal(),
          Address.fromString(recipient).toScVal(),
          nativeToScVal(CLAIM_AMOUNT_STROOPS, { type: "i128" }),
        ],
      })
    )
    .setTimeout(60)
    .build();

  const simulation = await rpc.simulateTransaction(rawTransaction);
  if (RpcApi.isSimulationError(simulation)) {
    throw new FaucetError(`Testnet ${assetLabel} transfer simulation failed.`, 502);
  }
  if (
    !RpcApi.isSimulationSuccess(simulation) &&
    !RpcApi.isSimulationRestore(simulation)
  ) {
    throw new FaucetError(`Testnet ${assetLabel} transfer could not be prepared.`, 502);
  }

  const preparedTransaction = RpcApi.isSimulationRestore(simulation)
    ? await rpc.prepareTransaction(rawTransaction)
    : assembleTransaction(rawTransaction, simulation).build();
  preparedTransaction.sign(keypair);

  const submission = await rpc.sendTransaction(preparedTransaction);
  if (submission.status === "ERROR") {
    throw new FaucetError(`Testnet ${assetLabel} transfer was rejected.`, 502);
  }

  const result = await rpc.pollTransaction(submission.hash, { attempts: 30 });
  if (result.status === RpcApi.GetTransactionStatus.FAILED) {
    throw new FaucetError(`Testnet ${assetLabel} transfer failed on-chain.`, 502);
  }
  if (result.status !== RpcApi.GetTransactionStatus.SUCCESS) {
    throw new FaucetError(
      `Testnet ${assetLabel} transfer is still processing. Please check the wallet shortly.`,
      504
    );
  }
  return submission.hash;
}

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new FaucetError("Request body must be valid JSON.", 400);
    }

    if (
      typeof body !== "object" ||
      body === null ||
      !("address" in body) ||
      typeof body.address !== "string"
    ) {
      throw new FaucetError("A smart account address is required.", 400);
    }

    const address = body.address.trim();
    if (!StrKey.isValidContract(address)) {
      throw new FaucetError("Enter a valid smart account address.", 400);
    }
    const rawAsset =
      "asset" in body && typeof body.asset === "string"
        ? body.asset.trim().toUpperCase()
        : "USDC";
    if (rawAsset !== "USDC" && rawAsset !== "XLM") {
      throw new FaucetError("Unsupported Testnet faucet asset.", 400);
    }
    const asset: "USDC" | "XLM" = rawAsset;

    const fallbackSecret = process.env.RELAYER_FALLBACK_SECRET?.trim();
    if (!fallbackSecret || !StrKey.isValidEd25519SecretSeed(fallbackSecret)) {
      throw new FaucetError("Testnet funding is not configured.", 503);
    }
    if (!claimAddress(`${asset}:${address}`)) {
      throw new FaucetError(
        `This wallet has already claimed Testnet ${asset}. Try again in 60 seconds.`,
        429
      );
    }

    const keypair = Keypair.fromSecret(fallbackSecret);
    const rpc = new RpcServer(getRpcUrl());
    const horizon = new Horizon.Server(HORIZON_URL);
    const networkPassphrase = getNetworkPassphrase();

    const hash = await withSponsorLock(async () => {
      const sponsorAccount = await ensureSponsorFunded(keypair.publicKey());
      if (asset === "XLM") {
        await ensureSponsorXlm(keypair, sponsorAccount);
        return submitSacTransfer(
          keypair,
          address,
          NATIVE_XLM_SAC,
          "XLM",
          rpc,
          networkPassphrase
        );
      }
      await ensureSponsorUsdc(
        keypair,
        sponsorAccount,
        horizon,
        networkPassphrase
      );
      return submitSacTransfer(
        keypair,
        address,
        USDC_SAC,
        "USDC",
        rpc,
        networkPassphrase
      );
    });

    return NextResponse.json({ ok: true, hash, asset, amount: "25.00" });
  } catch (error) {
    if (error instanceof FaucetError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Testnet USDC faucet request failed:", error);
    return NextResponse.json(
      {
        ok: false,
        error: "Testnet funding is temporarily unavailable. Please try again.",
      },
      { status: 500 }
    );
  }
}

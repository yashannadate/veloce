import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { CCTP_SOURCE_CHAINS, STELLAR_TESTNET_CCTP_DOMAIN, fetchCctpV2Attestation } from "./cctp.ts";
import { BASE_SEPOLIA_RPC_URL, settleBaseSepoliaCctp } from "./settleBase.ts";

export const BASE_SEPOLIA_USDC_ADDRESS = CCTP_SOURCE_CHAINS["base-sepolia"].usdcAddress as Address;

const USDC_EIP3009_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
  },
  {
    type: "function",
    name: "transferWithAuthorization",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
] as const;

export interface ClaimStealthResult {
  status: number;
  body: {
    ok: boolean;
    txHash?: string;
    reason?: string;
  };
}

export interface ClaimStealthDeps {
  relayerKey?: string;
  rpcUrl?: string;
  submitTransferWithAuth?: (params: {
    relayerKey: Hex;
    from: Address;
    to: Address;
    value: bigint;
    validAfter: bigint;
    validBefore: bigint;
    nonce: Hex;
    v: number;
    r: Hex;
    s: Hex;
    rpcUrl: string;
    burnTxHash?: string;
  }) => Promise<{ txHash: string }>;
}

async function defaultSubmitTransferWithAuth(params: {
  relayerKey: Hex;
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
  v: number;
  r: Hex;
  s: Hex;
  rpcUrl: string;
  burnTxHash?: string;
}): Promise<{ txHash: string }> {
  const account = privateKeyToAccount(params.relayerKey);
  const transport = http(params.rpcUrl, { timeout: 25_000 });
  const publicClient = createPublicClient({ chain: baseSepolia, transport });
  const walletClient = createWalletClient({ account, chain: baseSepolia, transport });

  const ethBalance = await publicClient.getBalance({ address: account.address });
  if (ethBalance === 0n) {
    throw new Error("INSUFFICIENT_FUNDS_ZERO_ETH");
  }

  let usdcBalance = await publicClient.readContract({
    address: BASE_SEPOLIA_USDC_ADDRESS,
    abi: USDC_EIP3009_ABI,
    functionName: "balanceOf",
    args: [params.from],
  });

  if (usdcBalance < params.value && params.burnTxHash) {
    const attestation = await fetchCctpV2Attestation({
      sourceDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
      burnTxHash: params.burnTxHash,
    }).catch(() => null);
    if (
      attestation?.status === "complete" &&
      attestation.message &&
      attestation.attestation &&
      attestation.attestation !== "PENDING"
    ) {
      await settleBaseSepoliaCctp(
        {
          message: attestation.message,
          attestation: attestation.attestation,
          recipient: params.from,
        },
        { relayerKey: params.relayerKey, rpcUrl: params.rpcUrl }
      );
      usdcBalance = await publicClient.readContract({
        address: BASE_SEPOLIA_USDC_ADDRESS,
        abi: USDC_EIP3009_ABI,
        functionName: "balanceOf",
        args: [params.from],
      });
    }
  }

  if (usdcBalance < params.value) {
    throw new Error("STEALTH_USDC_NOT_SETTLED_YET");
  }

  await publicClient.simulateContract({
    account,
    address: BASE_SEPOLIA_USDC_ADDRESS,
    abi: USDC_EIP3009_ABI,
    functionName: "transferWithAuthorization",
    args: [
      params.from,
      params.to,
      params.value,
      params.validAfter,
      params.validBefore,
      params.nonce,
      params.v,
      params.r,
      params.s,
    ],
  });

  const txHash = await walletClient.writeContract({
    account,
    address: BASE_SEPOLIA_USDC_ADDRESS,
    abi: USDC_EIP3009_ABI,
    functionName: "transferWithAuthorization",
    args: [
      params.from,
      params.to,
      params.value,
      params.validAfter,
      params.validBefore,
      params.nonce,
      params.v,
      params.r,
      params.s,
    ],
  });

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
    timeout: 45_000,
  });

  if (receipt.status !== "success") {
    throw new Error("CLAIM_TX_REVERTED");
  }

  return { txHash };
}

export async function claimStealthUsdcTransfer(
  body: Record<string, unknown>,
  deps: ClaimStealthDeps = {}
): Promise<ClaimStealthResult> {
  const from = typeof body.from === "string" ? body.from.trim() : "";
  const to = typeof body.to === "string" ? body.to.trim() : "";
  const valueRaw = typeof body.value === "string" ? body.value.trim() : "";
  const validAfterRaw =
    typeof body.validAfter === "string" ? body.validAfter.trim() : "0";
  const validBeforeRaw =
    typeof body.validBefore === "string" ? body.validBefore.trim() : "";
  const nonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
  const r = typeof body.r === "string" ? body.r.trim() : "";
  const s = typeof body.s === "string" ? body.s.trim() : "";
  const vNum = typeof body.v === "number" ? body.v : Number(body.v);
  const burnTxHash =
    typeof body.burnTxHash === "string" ? body.burnTxHash.trim() : undefined;

  if (
    !/^0x[a-fA-F0-9]{40}$/.test(from) ||
    !/^0x[a-fA-F0-9]{40}$/.test(to) ||
    !/^\d+$/.test(valueRaw) ||
    !/^\d+$/.test(validAfterRaw) ||
    !/^\d+$/.test(validBeforeRaw) ||
    !/^0x[a-fA-F0-9]{64}$/.test(nonce) ||
    !/^0x[a-fA-F0-9]{64}$/.test(r) ||
    !/^0x[a-fA-F0-9]{64}$/.test(s) ||
    !Number.isInteger(vNum) ||
    vNum < 0 ||
    vNum > 28
  ) {
    return {
      status: 400,
      body: {
        ok: false,
        reason: "Invalid EIP-3009 claim payload.",
      },
    };
  }

  const value = BigInt(valueRaw);
  const validAfter = BigInt(validAfterRaw);
  const validBefore = BigInt(validBeforeRaw);
  if (value <= 0n || validBefore <= validAfter) {
    return {
      status: 400,
      body: {
        ok: false,
        reason: "Claim amount and authorization window must be positive.",
      },
    };
  }

  const rawKey = (
    deps.relayerKey ??
    process.env.BASE_SEPOLIA_RELAYER_KEY ??
    ""
  ).trim();
  const normalizedKey = rawKey
    ? ((rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as string)
    : "";

  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    return {
      status: 200,
      body: {
        ok: false,
        reason:
          "Server Base Sepolia relayer key (BASE_SEPOLIA_RELAYER_KEY) is not configured yet.",
      },
    };
  }

  const rpcUrl =
    deps.rpcUrl || process.env.BASE_SEPOLIA_RPC_URL || BASE_SEPOLIA_RPC_URL;
  const submitFn = deps.submitTransferWithAuth ?? defaultSubmitTransferWithAuth;

  try {
    const { txHash } = await submitFn({
      relayerKey: normalizedKey as Hex,
      from: from as Address,
      to: to as Address,
      value,
      validAfter,
      validBefore,
      nonce: nonce as Hex,
      v: vNum,
      r: r as Hex,
      s: s as Hex,
      rpcUrl,
      burnTxHash,
    });
    return {
      status: 200,
      body: {
        ok: true,
        txHash,
      },
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? "");
    if (/INSUFFICIENT_FUNDS_ZERO_ETH|insufficient funds/i.test(rawMsg)) {
      return {
        status: 200,
        body: {
          ok: false,
          reason:
            "Server Base Sepolia relayer needs Sepolia ETH gas to execute this claim.",
        },
      };
    }
    if (/STEALTH_USDC_NOT_SETTLED_YET/i.test(rawMsg)) {
      return {
        status: 200,
        body: {
          ok: false,
          reason:
            "Waiting for Base Sepolia USDC delivery to finish before claiming. Retry in ~10s.",
        },
      };
    }
    if (/authorization is used|already used/i.test(rawMsg)) {
      return {
        status: 200,
        body: {
          ok: false,
          reason: "This stealth transfer authorization has already been claimed.",
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: false,
        reason: "Could not claim this private payment right now. Please try again.",
      },
    };
  }
}

import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { checkBaseSepoliaUsdcDelivery } from "./cctp.ts";

export const BASE_SEPOLIA_RPC_URL = "https://sepolia.base.org";
export const BASE_SEPOLIA_MESSAGE_TRANSMITTER_V1 =
  "0x7865fAfC2db2093669d92c0F33AeEF291086BEFD" as const;
export const BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2 =
  "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275" as const;

const RECEIVE_MESSAGE_ABI = [
  {
    type: "function",
    name: "receiveMessage",
    stateMutability: "nonpayable",
    inputs: [
      { name: "message", type: "bytes" },
      { name: "attestation", type: "bytes" },
    ],
    outputs: [{ name: "success", type: "bool" }],
  },
] as const;

export interface SettleBaseResult {
  status: number;
  body: {
    ok: boolean;
    txHash?: string;
    alreadySettled?: boolean;
    fallbackRequired?: boolean;
    reason?: string;
  };
}

export interface SettleBaseDeps {
  relayerKey?: string;
  rpcUrl?: string;
  submitReceiveMessage?: (params: {
    relayerKey: Hex;
    contractAddress: Hex;
    message: Hex;
    attestation: Hex;
    rpcUrl: string;
  }) => Promise<{ txHash: string }>;
}

function isValidHexBytes(value: unknown, minBytes = 1): value is Hex {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!/^0x([0-9a-fA-F]{2})+$/.test(trimmed)) return false;
  return (trimmed.length - 2) / 2 >= minBytes;
}

export function resolveBaseSepoliaMessageTransmitter(
  messageHex: Hex
): typeof BASE_SEPOLIA_MESSAGE_TRANSMITTER_V1 | typeof BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2 {
  const versionHex = messageHex.slice(2, 10);
  const version = Number.parseInt(versionHex, 16);
  if (version === 0) {
    return BASE_SEPOLIA_MESSAGE_TRANSMITTER_V1;
  }
  return BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2;
}

async function defaultSubmitReceiveMessage(params: {
  relayerKey: Hex;
  contractAddress: Hex;
  message: Hex;
  attestation: Hex;
  rpcUrl: string;
}): Promise<{ txHash: string }> {
  const account = privateKeyToAccount(params.relayerKey);
  const transport = http(params.rpcUrl, { timeout: 25_000 });
  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport,
  });
  const walletClient = createWalletClient({
    account,
    chain: baseSepolia,
    transport,
  });

  const ethBalance = await publicClient.getBalance({
    address: account.address,
  });
  if (ethBalance === 0n) {
    throw new Error("INSUFFICIENT_FUNDS_ZERO_ETH");
  }

  await publicClient.simulateContract({
    account,
    address: params.contractAddress,
    abi: RECEIVE_MESSAGE_ABI,
    functionName: "receiveMessage",
    args: [params.message, params.attestation],
  });

  const txHash = await walletClient.writeContract({
    account,
    address: params.contractAddress,
    abi: RECEIVE_MESSAGE_ABI,
    functionName: "receiveMessage",
    args: [params.message, params.attestation],
  });

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
    timeout: 45_000,
  });

  if (receipt.status !== "success") {
    throw new Error("BASE_SEPOLIA_TX_REVERTED");
  }

  return { txHash };
}

export async function settleBaseSepoliaCctp(
  body: Record<string, unknown>,
  deps: SettleBaseDeps = {}
): Promise<SettleBaseResult> {
  const messageRaw = typeof body.message === "string" ? body.message.trim() : "";
  const attestationRaw =
    typeof body.attestation === "string" ? body.attestation.trim() : "";
  const recipientRaw =
    typeof body.recipient === "string" ? body.recipient.trim() : "";

  if (!isValidHexBytes(messageRaw, 4) || !isValidHexBytes(attestationRaw, 32)) {
    return {
      status: 400,
      body: {
        ok: false,
        fallbackRequired: false,
        reason: "Valid 0x-prefixed CCTP message and attestation payloads are required.",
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
        fallbackRequired: true,
        reason:
          "Server Base Sepolia relayer key (BASE_SEPOLIA_RELAYER_KEY) is not configured. Complete settlement in your browser wallet.",
      },
    };
  }

  const contractAddress = resolveBaseSepoliaMessageTransmitter(messageRaw);
  const rpcUrl = deps.rpcUrl || process.env.BASE_SEPOLIA_RPC_URL || BASE_SEPOLIA_RPC_URL;
  const submitFn = deps.submitReceiveMessage ?? defaultSubmitReceiveMessage;

  try {
    const { txHash } = await submitFn({
      relayerKey: normalizedKey as Hex,
      contractAddress,
      message: messageRaw,
      attestation: attestationRaw,
      rpcUrl,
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

    if (/INSUFFICIENT_FUNDS_ZERO_ETH|insufficient funds|gas required exceeds allowance/i.test(rawMsg)) {
      return {
        status: 200,
        body: {
          ok: false,
          fallbackRequired: true,
          reason:
            "Server Base Sepolia relayer lacks Sepolia ETH gas. Complete delivery in your browser wallet.",
        },
      };
    }

    if (/nonce already used|already received/i.test(rawMsg)) {
      if (/^0x[a-fA-F0-9]{40}$/.test(recipientRaw)) {
        const delivery = await checkBaseSepoliaUsdcDelivery({
          recipientAddress: recipientRaw,
          rpcUrl,
        }).catch(() => null);
        if (delivery?.mintTxHash) {
          return {
            status: 200,
            body: {
              ok: true,
              txHash: delivery.mintTxHash,
              alreadySettled: true,
            },
          };
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          alreadySettled: true,
          reason: "USDC delivery has already been finalized on Base Sepolia.",
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: false,
        fallbackRequired: true,
        reason:
          "Automatic Base Sepolia delivery could not complete right now. Complete delivery in your browser wallet.",
      },
    };
  }
}

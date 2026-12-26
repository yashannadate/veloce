import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

export type CctpChainKey =
  | "base-sepolia"
  | "arbitrum-sepolia"
  | "ethereum-sepolia"
  | "op-sepolia"
  | "polygon-amoy";

export interface CctpSourceChainConfig {
  key: CctpChainKey;
  label: string;
  chainId: number;
  domainId: number;
  usdcAddress: string;
  tokenMessengerV2: string;
  estimatedFinalitySeconds: number;
  explorerTxBaseUrl: string;
}

export const STELLAR_TESTNET_CCTP_DOMAIN = 27;
export const CIRCLE_IRIS_V2_SANDBOX_URL = "https://iris-api-sandbox.circle.com";
export const BASE_SEPOLIA_RPC_URL = "https://sepolia.base.org";
export const BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2 =
  "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275";
export const STELLAR_CCTP_FORWARDER_PLACEHOLDER =
  "CCTP V2 Forwarder (Testnet Orchestration Preview)";

export const CCTP_SOURCE_CHAINS: Record<CctpChainKey, CctpSourceChainConfig> = {
  "base-sepolia": {
    key: "base-sepolia",
    label: "Base Sepolia",
    chainId: 84532,
    domainId: 6,
    usdcAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    tokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    estimatedFinalitySeconds: 20,
    explorerTxBaseUrl: "https://sepolia.basescan.org/tx/",
  },
  "arbitrum-sepolia": {
    key: "arbitrum-sepolia",
    label: "Arbitrum Sepolia",
    chainId: 421614,
    domainId: 3,
    usdcAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    tokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    estimatedFinalitySeconds: 18,
    explorerTxBaseUrl: "https://sepolia.arbiscan.io/tx/",
  },
  "ethereum-sepolia": {
    key: "ethereum-sepolia",
    label: "Ethereum Sepolia",
    chainId: 11155111,
    domainId: 0,
    usdcAddress: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    estimatedFinalitySeconds: 120,
    explorerTxBaseUrl: "https://sepolia.etherscan.io/tx/",
  },
  "op-sepolia": {
    key: "op-sepolia",
    label: "OP Sepolia",
    chainId: 11155420,
    domainId: 2,
    usdcAddress: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
    tokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    estimatedFinalitySeconds: 20,
    explorerTxBaseUrl: "https://sepolia-optimism.etherscan.io/tx/",
  },
  "polygon-amoy": {
    key: "polygon-amoy",
    label: "Polygon Amoy",
    chainId: 80002,
    domainId: 7,
    usdcAddress: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582",
    tokenMessengerV2: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
    estimatedFinalitySeconds: 30,
    explorerTxBaseUrl: "https://amoy.polygonscan.com/tx/",
  },
};

export const CCTP_DESTINATION_CHAINS: CctpSourceChainConfig[] = [
  CCTP_SOURCE_CHAINS["base-sepolia"],
  CCTP_SOURCE_CHAINS["ethereum-sepolia"],
  CCTP_SOURCE_CHAINS["arbitrum-sepolia"],
  CCTP_SOURCE_CHAINS["op-sepolia"],
  CCTP_SOURCE_CHAINS["polygon-amoy"],
];

export function getCctpExplorerName(chainKey: CctpChainKey): string {
  switch (chainKey) {
    case "base-sepolia":
      return "BaseScan";
    case "ethereum-sepolia":
      return "Etherscan";
    case "arbitrum-sepolia":
      return "Arbiscan";
    case "op-sepolia":
      return "OP Etherscan";
    case "polygon-amoy":
      return "PolygonScan";
  }
}

export function getCctpExplorerAddressUrl(
  chainKey: CctpChainKey,
  address: string
): string {
  const base = CCTP_SOURCE_CHAINS[chainKey].explorerTxBaseUrl.replace(/\/tx\/$/, "");
  return `${base}/address/${address}#tokentxns`;
}

export type CctpAttestationState =
  | "pending_confirmations"
  | "complete"
  | "not_found"
  | "error";

export interface CctpAttestationResult {
  status: CctpAttestationState;
  sourceDomainId: number;
  destinationDomainId: number;
  burnTxHash: string;
  attestation?: string;
  message?: string;
  nonce?: string;
  eventNonce?: string;
  irisEndpoint: string;
  note: string;
}

export interface CctpForwarderPreview {
  mode: "preview";
  sourceChain: CctpSourceChainConfig;
  destinationDomainId: number;
  stellarRecipient: string;
  demoVaultId: string;
  amountUsdc: string;
  amountStroops: string;
  burnTxHash?: string;
  hookPayload: {
    action: "deposit_after_mint";
    recipient: string;
    targetVault: string;
    enforcedBy: "RecipientCapPolicy";
    maxFeeUsdc: string;
  };
  steps: Array<{
    step: number;
    label: string;
    status: "ready" | "pending_external" | "preview";
    detail: string;
  }>;
}

export function isValidEvmTxHash(hash: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(hash.trim());
}

export function isValidStellarTxHash(hash: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(hash.trim());
}

export function encodeReceiveMessageCalldata(
  messageHex: string,
  attestationHex: string
): string {
  const cleanMsg = messageHex.trim().replace(/^0x/i, "");
  const cleanAtt = attestationHex.trim().replace(/^0x/i, "");
  if (
    cleanMsg.length === 0 ||
    cleanMsg.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(cleanMsg) ||
    cleanAtt.length === 0 ||
    cleanAtt.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(cleanAtt)
  ) {
    throw new Error("Invalid CCTP message or attestation hex payload.");
  }

  const msgBytes = hexToBytes(cleanMsg);
  const attBytes = hexToBytes(cleanAtt);
  const msgPadLen = Math.ceil(msgBytes.length / 32) * 32;
  const attPadLen = Math.ceil(attBytes.length / 32) * 32;

  const selector = keccak_256(
    new TextEncoder().encode("receiveMessage(bytes,bytes)")
  ).slice(0, 4);

  const offset1 = 64;
  const offset2 = 64 + 32 + msgPadLen;
  const totalBytes = 4 + 32 + 32 + 32 + msgPadLen + 32 + attPadLen;
  const out = new Uint8Array(totalBytes);

  const writeUint256 = (offset: number, value: number) => {
    const hex = value.toString(16).padStart(64, "0");
    out.set(hexToBytes(hex), offset);
  };

  out.set(selector, 0);
  writeUint256(4, offset1);
  writeUint256(36, offset2);
  writeUint256(68, msgBytes.length);
  out.set(msgBytes, 100);
  const attLenOffset = 100 + msgPadLen;
  writeUint256(attLenOffset, attBytes.length);
  out.set(attBytes, attLenOffset + 32);

  return `0x${bytesToHex(out)}`;
}

export interface BaseSepoliaDeliveryStatus {
  recipientAddress: string;
  delivered: boolean;
  mintTxHash?: string;
  blockNumber?: number;
  balanceUsdc: string;
  explorerAddressUrl: string;
  explorerTxUrl?: string;
}

export async function checkBaseSepoliaUsdcDelivery(params: {
  recipientAddress: string;
  rpcUrl?: string;
}): Promise<BaseSepoliaDeliveryStatus> {
  const recipient = params.recipientAddress.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(recipient)) {
    throw new Error("Valid 20-byte Base Sepolia EVM address is required.");
  }

  const rpcUrl = params.rpcUrl || BASE_SEPOLIA_RPC_URL;
  const usdcAddress = CCTP_SOURCE_CHAINS["base-sepolia"].usdcAddress;
  const explorerAddressUrl = `https://sepolia.basescan.org/address/${recipient}#tokentxns`;
  const paddedRecipient = `0x${recipient.slice(2).toLowerCase().padStart(64, "0")}`;

  const jsonRpc = async (method: string, rpcParams: unknown[]) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: rpcParams }),
        cache: "no-store",
        signal: controller.signal,
      });
      const json = (await res.json()) as { result?: unknown };
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  };

  let balanceUsdc = "0.00";
  let mintTxHash: string | undefined;
  let blockNumber: number | undefined;

  try {
    const balanceSelector = bytesToHex(
      keccak_256(new TextEncoder().encode("balanceOf(address)")).slice(0, 4)
    );
    const callData = `0x${balanceSelector}${paddedRecipient.slice(2)}`;
    const [rawBal, rawBlock] = await Promise.all([
      jsonRpc("eth_call", [{ to: usdcAddress, data: callData }, "latest"]),
      jsonRpc("eth_blockNumber", []),
    ]);

    if (typeof rawBal === "string" && /^0x[0-9a-fA-F]+$/.test(rawBal)) {
      const units = BigInt(rawBal);
      const whole = units / 1_000_000n;
      const frac = (units % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
      balanceUsdc = `${whole}.${frac}`;
    }

    if (typeof rawBlock === "string" && /^0x[0-9a-fA-F]+$/.test(rawBlock)) {
      const latest = Number.parseInt(rawBlock, 16);
      const fromBlock = Math.max(0, latest - 600);
      const transferTopic = `0x${bytesToHex(
        keccak_256(new TextEncoder().encode("Transfer(address,address,uint256)"))
      )}`;
      const zeroTopic = `0x${"0".repeat(64)}`;
      const rawLogs = await jsonRpc("eth_getLogs", [
        {
          address: usdcAddress,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: "latest",
          topics: [transferTopic, zeroTopic, paddedRecipient],
        },
      ]);
      if (Array.isArray(rawLogs) && rawLogs.length > 0) {
        const latestLog = rawLogs[rawLogs.length - 1] as {
          transactionHash?: unknown;
          blockNumber?: unknown;
        };
        if (typeof latestLog.transactionHash === "string") {
          mintTxHash = latestLog.transactionHash;
        }
        if (
          typeof latestLog.blockNumber === "string" &&
          /^0x[0-9a-fA-F]+$/.test(latestLog.blockNumber)
        ) {
          blockNumber = Number.parseInt(latestLog.blockNumber, 16);
        }
      }
    }
  } catch {
    // Non-fatal Base Sepolia RPC lookup fallback.
  }

  return {
    recipientAddress: recipient,
    delivered: Boolean(mintTxHash),
    mintTxHash,
    blockNumber,
    balanceUsdc,
    explorerAddressUrl,
    explorerTxUrl: mintTxHash
      ? `https://sepolia.basescan.org/tx/${mintTxHash}`
      : undefined,
  };
}

export function usdcDecimalToStroopsString(amountUsdc: string): string {
  const cleaned = amountUsdc.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(cleaned)) {
    throw new Error("Enter a valid positive USDC amount (up to 7 decimals).");
  }
  const [whole, frac = ""] = cleaned.split(".");
  const raw = BigInt(`${whole}${frac.padEnd(7, "0")}`);
  if (raw <= 0n) {
    throw new Error("USDC amount must be greater than zero.");
  }
  return raw.toString();
}

export function buildCctpForwarderPreview(params: {
  sourceChainKey: CctpChainKey;
  stellarRecipient: string;
  demoVaultId: string;
  amountUsdc: string;
  burnTxHash?: string;
}): CctpForwarderPreview {
  const chain = CCTP_SOURCE_CHAINS[params.sourceChainKey];
  const amountStroops = usdcDecimalToStroopsString(params.amountUsdc);
  const burnTxHash = params.burnTxHash?.trim() || undefined;
  if (burnTxHash && !isValidEvmTxHash(burnTxHash)) {
    throw new Error("EVM burn hash must be a 0x-prefixed 64-hex string.");
  }

  return {
    mode: "preview",
    sourceChain: chain,
    destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
    stellarRecipient: params.stellarRecipient,
    demoVaultId: params.demoVaultId,
    amountUsdc: params.amountUsdc.trim(),
    amountStroops,
    burnTxHash,
    hookPayload: {
      action: "deposit_after_mint",
      recipient: params.stellarRecipient,
      targetVault: params.demoVaultId,
      enforcedBy: "RecipientCapPolicy",
      maxFeeUsdc: "0.05",
    },
    steps: [
      {
        step: 1,
        label: burnTxHash
          ? `Resume from EVM Burn Hash (${chain.label})`
          : `Burn USDC on ${chain.label} (Domain ${chain.domainId})`,
        status: burnTxHash ? "ready" : "pending_external",
        detail: burnTxHash
          ? `Using burn tx ${burnTxHash.slice(0, 12)}...${burnTxHash.slice(-8)}`
          : `Call depositForBurn on ${chain.tokenMessengerV2} targeting Stellar Domain ${STELLAR_TESTNET_CCTP_DOMAIN}.`,
      },
      {
        step: 2,
        label: "Fetch Circle Iris V2 Attestation",
        status: "ready",
        detail: `Query ${CIRCLE_IRIS_V2_SANDBOX_URL}/v2/messages/${chain.domainId} for MessageSent payload.`,
      },
      {
        step: 3,
        label: "CctpForwarder Mint + Policy-Guarded DemoVault Deposit",
        status: "preview",
        detail: `Mint native USDC SAC to ${params.stellarRecipient.slice(0, 8)}... then trigger atomic DemoVault::deposit.`,
      },
    ],
  };
}

export async function fetchCctpV2Attestation(params: {
  sourceDomainId: number;
  burnTxHash: string;
  irisBaseUrl?: string;
}): Promise<CctpAttestationResult> {
  const burnTxHash = params.burnTxHash.trim();
  const isStellarDomain = params.sourceDomainId === STELLAR_TESTNET_CCTP_DOMAIN;
  if (
    isStellarDomain
      ? !isValidStellarTxHash(burnTxHash) && !isValidEvmTxHash(burnTxHash)
      : !isValidEvmTxHash(burnTxHash)
  ) {
    throw new Error(
      isStellarDomain
        ? "Stellar transfer hash must be a 64-character hex string."
        : "Burn transaction hash must be a 0x-prefixed 64-hex hash."
    );
  }
  if (!Number.isInteger(params.sourceDomainId) || params.sourceDomainId < 0) {
    throw new Error("Invalid CCTP source domain ID.");
  }

  const baseUrl = (params.irisBaseUrl || CIRCLE_IRIS_V2_SANDBOX_URL).replace(
    /\/+$/,
    ""
  );
  const irisEndpoint = `${baseUrl}/v2/messages/${params.sourceDomainId}?transactionHash=${encodeURIComponent(
    burnTxHash
  )}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    const response = await fetch(irisEndpoint, {
      cache: "no-store",
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (response.status === 404) {
      return {
        status: "not_found",
        sourceDomainId: params.sourceDomainId,
        destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
        burnTxHash,
        irisEndpoint,
        note: "Burn hash not yet indexed on Circle Iris V2 Sandbox. Confirm the EVM burn transaction finalized on the selected testnet.",
      };
    }

    if (!response.ok) {
      return {
        status: "error",
        sourceDomainId: params.sourceDomainId,
        destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
        burnTxHash,
        irisEndpoint,
        note: `Circle Iris V2 Sandbox returned HTTP ${response.status}.`,
      };
    }

    const payload = (await response.json()) as {
      messages?: Array<{
        status?: string;
        attestation?: string;
        message?: string;
        nonce?: string;
        eventNonce?: string;
      }>;
    };
    const msg = payload.messages?.[0];
    if (!msg) {
      return {
        status: "not_found",
        sourceDomainId: params.sourceDomainId,
        destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
        burnTxHash,
        irisEndpoint,
        note: "Circle Iris V2 Sandbox returned an empty messages array for this hash.",
      };
    }

    const isComplete =
      msg.status === "complete" &&
      typeof msg.attestation === "string" &&
      msg.attestation !== "PENDING";

    return {
      status: isComplete ? "complete" : "pending_confirmations",
      sourceDomainId: params.sourceDomainId,
      destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
      burnTxHash,
      attestation: msg.attestation,
      message: msg.message,
      nonce: msg.nonce,
      eventNonce: msg.eventNonce,
      irisEndpoint,
      note: isComplete
        ? params.sourceDomainId === STELLAR_TESTNET_CCTP_DOMAIN
          ? "Attestation verified by Circle Iris V2 Sandbox. Ready for Base Sepolia USDC delivery via MessageTransmitterV2."
          : "Attestation verified by Circle Iris V2 Sandbox. Ready for Stellar CctpForwarder minting once Testnet CCTP forwarder is deployed."
        : `Iris status: ${msg.status ?? "pending_confirmations"}. Waiting for block finality.`,
    };
  } catch (err) {
    return {
      status: "error",
      sourceDomainId: params.sourceDomainId,
      destinationDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
      burnTxHash,
      irisEndpoint,
      note:
        err instanceof Error
          ? `Iris V2 lookup interrupted: ${err.message}`
          : "Iris V2 lookup failed.",
    };
  }
}

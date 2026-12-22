export type CctpChainKey =
  | "base-sepolia"
  | "arbitrum-sepolia"
  | "ethereum-sepolia"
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

export const STELLAR_TESTNET_CCTP_DOMAIN = 11;
export const CIRCLE_IRIS_V2_SANDBOX_URL = "https://iris-api-sandbox.circle.com";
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
  if (!isValidEvmTxHash(burnTxHash)) {
    throw new Error("Burn transaction hash must be a 0x-prefixed 64-hex hash.");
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
        ? "Attestation verified by Circle Iris V2 Sandbox. Ready for Stellar CctpForwarder minting once Testnet CCTP forwarder is deployed."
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

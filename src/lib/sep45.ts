export interface SepAnchorConfig {
  id: string;
  name: string;
  homeDomain: string;
  supportedMethods: string[];
  currencies: string[];
  network: "testnet";
  notes: string;
}

export interface AnchorTomlDiscoveryResult {
  reachable: boolean;
  homeDomain: string;
  tomlUrl: string;
  webAuthEndpoint?: string;
  webAuthContractId?: string;
  transferServerSep24?: string;
  networkPassphrase?: string;
  error?: string;
}

export interface Sep45SessionPreview {
  anchor: SepAnchorConfig;
  smartAccountId: string;
  amountUsdc: string;
  paymentMethod: "debit_card" | "bank_ach" | "sepa_instant";
  sep24InteractiveParams: {
    asset_code: "USDC";
    account: string;
    amount: string;
    lang: "en";
  };
  sep45AuthPreview: {
    protocol: "SEP-45 (Web Authentication for Smart Accounts C...)";
    contractId: string;
    homeDomain: string;
    signerRule: "Temporary SEP-45 / Owner WebAuthn auth check";
    status: "preview_only";
  };
}

export const SEP_ANCHOR_DIRECTORY: SepAnchorConfig[] = [
  {
    id: "stellar-testanchor",
    name: "Stellar Reference Testnet Anchor",
    homeDomain: "testanchor.stellar.org",
    supportedMethods: ["bank_ach", "debit_card"],
    currencies: ["USD -> USDC"],
    network: "testnet",
    notes: "Official SDF SEP-24/SEP-10 reference sandbox anchor on Testnet.",
  },
  {
    id: "veloce-sep45-preview",
    name: "Veloce SEP-45 C-Account Ramp Preview",
    homeDomain: "testanchor.stellar.org",
    supportedMethods: ["debit_card", "bank_ach", "sepa_instant"],
    currencies: ["USD / EUR -> USDC SAC"],
    network: "testnet",
    notes:
      "Demonstrates SEP-45 contract-account authentication payload generation targeting SmartAccount (C...).",
  },
];

function normalizeAnchorDomain(domain: string): string {
  const cleaned = domain.trim().toLowerCase().replace(/^https?:\/\//, "");
  if (
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned) ||
    cleaned.includes("..") ||
    cleaned.includes("/")
  ) {
    throw new Error("Anchor homeDomain must be a valid public hostname.");
  }
  return cleaned;
}

function parseTomlValue(tomlText: string, key: string): string | undefined {
  const pattern = new RegExp(`^\\s*${key}\\s*=\\s*"([^"\\r\\n]+)"`, "m");
  const match = pattern.exec(tomlText);
  return match?.[1]?.trim();
}

export async function discoverAnchorToml(
  rawDomain: string
): Promise<AnchorTomlDiscoveryResult> {
  const homeDomain = normalizeAnchorDomain(rawDomain);
  const tomlUrl = `https://${homeDomain}/.well-known/stellar.toml`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7_000);
    const res = await fetch(tomlUrl, {
      cache: "no-store",
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) {
      return {
        reachable: false,
        homeDomain,
        tomlUrl,
        error: `Anchor stellar.toml returned HTTP ${res.status}`,
      };
    }

    const body = await res.text();
    return {
      reachable: true,
      homeDomain,
      tomlUrl,
      webAuthEndpoint: parseTomlValue(body, "WEB_AUTH_ENDPOINT"),
      webAuthContractId: parseTomlValue(body, "WEB_AUTH_FOR_CONTRACTS_ENDPOINT"),
      transferServerSep24: parseTomlValue(body, "TRANSFER_SERVER_SEP0024"),
      networkPassphrase: parseTomlValue(body, "NETWORK_PASSPHRASE"),
    };
  } catch (err) {
    return {
      reachable: false,
      homeDomain,
      tomlUrl,
      error:
        err instanceof Error
          ? `TOML lookup failed: ${err.message}`
          : "TOML lookup failed",
    };
  }
}

export function buildSep45SessionPreview(params: {
  anchorId: string;
  smartAccountId: string;
  amountUsdc: string;
  paymentMethod: "debit_card" | "bank_ach" | "sepa_instant";
}): Sep45SessionPreview {
  const anchor =
    SEP_ANCHOR_DIRECTORY.find((item) => item.id === params.anchorId) ??
    SEP_ANCHOR_DIRECTORY[0];

  const amount = params.amountUsdc.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    throw new Error("Enter a valid positive fiat/USDC ramp amount.");
  }

  return {
    anchor,
    smartAccountId: params.smartAccountId,
    amountUsdc: amount,
    paymentMethod: params.paymentMethod,
    sep24InteractiveParams: {
      asset_code: "USDC",
      account: params.smartAccountId,
      amount,
      lang: "en",
    },
    sep45AuthPreview: {
      protocol: "SEP-45 (Web Authentication for Smart Accounts C...)",
      contractId: params.smartAccountId,
      homeDomain: anchor.homeDomain,
      signerRule: "Temporary SEP-45 / Owner WebAuthn auth check",
      status: "preview_only",
    },
  };
}

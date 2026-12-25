import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Api as RpcApi, type Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import type { ContextRule, SmartAccountKit } from "smart-account-kit";

export const DEFAULT_TESTNET_VELOCE_ROUTER_ID =
  "CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3";
export const DEFAULT_TESTNET_ROUTER_ADMIN =
  "GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN";
export const DEFAULT_TESTNET_TOKEN_MESSENGER_MINTER =
  "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP";
export const DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH =
  "fafe84852c17d1d0d20765794f7f82fd18c120117a5334a2340a10a37f4f0902";
export const BASE_SEPOLIA_CCTP_DOMAIN = 6;
export const BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD = 2000;
export const STROOPS_PER_BASE_USDC_UNIT = 10n;
const MAX_I128 = (1n << 127n) - 1n;

const READ_ONLY_SOURCE_G =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export interface VeloceRouterConfig {
  contractId: string;
  usdcTokenId: string;
  tokenMessengerMinterId: string;
  expectedAdmin: string;
  expectedWasmHash: string;
  networkPassphrase: string;
}

export interface VeloceRouterConfiguration {
  admin: string;
  usdcToken: string;
  tokenMessengerMinter: string;
}

export interface PrepareRouterBridgeInput {
  smartAccountId: string;
  amountUsdc: string;
  recipientEvmAddress: string;
  maxCctpFeeUsdc: string;
}

export interface PreparedRouterBridge {
  hostFunction: xdr.HostFunction;
  amountStroops: bigint;
  maxCctpFeeStroops: bigint;
  minimumCctpFeeStroops: bigint;
  recipientEvmAddress: string;
  configuration: VeloceRouterConfiguration;
}

export interface RouterBridgeIntent {
  hostFunction: xdr.HostFunction;
  amountStroops: bigint;
  maxCctpFeeStroops: bigint;
  recipientEvmAddress: string;
}

function parseUsdcStroops(
  input: string,
  label: string,
  allowZero: boolean
): bigint {
  const cleaned = input.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    throw new Error(`${label} must be a decimal USDC amount with up to 7 places.`);
  }
  const [whole, fraction = ""] = cleaned.split(".");
  const amount = BigInt(`${whole}${fraction.padEnd(7, "0")}`);
  if (amount > MAX_I128) {
    throw new Error(`${label} exceeds the maximum amount supported by Soroban i128.`);
  }
  if (!allowZero && amount <= 0n) {
    throw new Error(`${label} must be greater than zero.`);
  }
  if (amount % STROOPS_PER_BASE_USDC_UNIT !== 0n) {
    throw new Error(`${label} must use at most 6 decimal places for Base USDC.`);
  }
  return amount;
}

function parseRecipientBytes(recipient: string): Uint8Array {
  const cleaned = recipient.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(cleaned)) {
    throw new Error("Enter a valid 20-byte Base Sepolia EVM recipient address.");
  }
  const bytes = Uint8Array.from(
    cleaned.slice(2).match(/.{2}/g) ?? [],
    (byte) => Number.parseInt(byte, 16)
  );
  if (bytes.length !== 20 || bytes.every((byte) => byte === 0)) {
    throw new Error("Recipient address cannot be the zero address.");
  }
  return bytes;
}

function addressFromScVal(value: xdr.ScVal, label: string): string {
  if (value.type !== "scvAddress") {
    throw new Error(`Router ${label} getter returned a non-address value.`);
  }
  return Address.fromScAddress(value.address).toString();
}

function bigintFromScVal(value: xdr.ScVal, label: string): bigint {
  const native = scValToNative(value);
  try {
    return BigInt(String(native));
  } catch {
    throw new Error(`CCTP ${label} returned an invalid integer.`);
  }
}

function isAddress(address: string): boolean {
  try {
    Address.fromString(address);
    return true;
  } catch {
    return false;
  }
}

function sameScVal(left: xdr.ScVal, right: xdr.ScVal): boolean {
  const leftBytes = left.toXDR();
  const rightBytes = right.toXDR();
  return (
    leftBytes.length === rightBytes.length &&
    leftBytes.every((byte, index) => byte === rightBytes[index])
  );
}

export class VeloceRouterService {
  readonly rpc: RpcServer;
  readonly config: VeloceRouterConfig;

  constructor(rpc: RpcServer, config: VeloceRouterConfig) {
    this.rpc = rpc;
    this.config = config;
    for (const [label, address] of [
      ["router contract", config.contractId],
      ["USDC token", config.usdcTokenId],
      ["TokenMessengerMinter", config.tokenMessengerMinterId],
      ["router admin", config.expectedAdmin],
    ] as const) {
      if (!isAddress(address)) {
        throw new Error(`Invalid ${label} address in VeloceRouter configuration.`);
      }
    }
  }

  private async simulate(
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<xdr.ScVal> {
    const operation = new Contract(contractId).call(method, ...args);
    const tx = new TransactionBuilder(
      new Account(READ_ONLY_SOURCE_G, "0"),
      {
        fee: BASE_FEE,
        networkPassphrase: this.config.networkPassphrase,
      }
    )
      .addOperation(operation)
      .setTimeout(30)
      .build();
    const result = await this.rpc.simulateTransaction(tx);
    if (RpcApi.isSimulationError(result)) {
      throw new Error(`${method} simulation failed: ${result.error}`);
    }
    if (!result.result?.retval) {
      throw new Error(`${method} simulation returned no result.`);
    }
    return result.result.retval;
  }

  async getConfiguration(): Promise<VeloceRouterConfiguration> {
    const [admin, usdcToken, tokenMessengerMinter] = await Promise.all([
      this.simulate(this.config.contractId, "admin", []),
      this.simulate(this.config.contractId, "usdc_token", []),
      this.simulate(this.config.contractId, "token_messenger_minter", []),
    ]);
    return {
      admin: addressFromScVal(admin, "admin"),
      usdcToken: addressFromScVal(usdcToken, "usdc_token"),
      tokenMessengerMinter: addressFromScVal(
        tokenMessengerMinter,
        "token_messenger_minter"
      ),
    };
  }

  async verifyDeployedWasm(): Promise<void> {
    const instance = await this.rpc.getContractData(
      this.config.contractId,
      xdr.ScVal.scvLedgerKeyContractInstance()
    );
    if (
      instance.val.type !== "contractData" ||
      instance.val.contractData.val.type !== "scvContractInstance" ||
      instance.val.contractData.val.instance.executable.type !==
        "contractExecutableWasm"
    ) {
      throw new Error("Configured VeloceRouter has no deployed WASM contract instance.");
    }
    const actualHash = Array.from(
      instance.val.contractData.val.instance.executable.wasmHash.toBytes(),
      (byte) => byte.toString(16).padStart(2, "0")
    ).join("");
    if (actualHash !== this.config.expectedWasmHash.toLowerCase()) {
      throw new Error("Deployed VeloceRouter WASM hash does not match the pinned Testnet build.");
    }
  }

  async getMinimumCctpFee(amountStroops: bigint): Promise<bigint> {
    if (amountStroops <= 0n || amountStroops % STROOPS_PER_BASE_USDC_UNIT !== 0n) {
      throw new Error("Bridge amount must be positive and Base USDC precision aligned.");
    }
    const result = await this.simulate(
      this.config.tokenMessengerMinterId,
      "get_min_fee_amount",
      [
        Address.fromString(this.config.usdcTokenId).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" }),
      ]
    );
    const fee = bigintFromScVal(result, "minimum fee");
    if (fee < 0n || fee >= amountStroops) {
      throw new Error("CCTP returned a minimum fee outside the valid bridge amount range.");
    }
    return fee;
  }

  createBridgeIntent(input: PrepareRouterBridgeInput): RouterBridgeIntent {
    let smartAccount: Address;
    try {
      smartAccount = Address.fromString(input.smartAccountId.trim());
    } catch {
      throw new Error("Connect a valid passkey smart account before bridging.");
    }
    const amountStroops = parseUsdcStroops(input.amountUsdc, "Amount", false);
    const maxCctpFeeStroops = parseUsdcStroops(
      input.maxCctpFeeUsdc,
      "Maximum CCTP fee",
      true
    );
    if (maxCctpFeeStroops >= amountStroops) {
      throw new Error("Maximum CCTP fee must be less than the bridge amount.");
    }
    const recipientBytes = parseRecipientBytes(input.recipientEvmAddress);

    const operation = new Contract(this.config.contractId).call(
      "bridge_usdc",
      smartAccount.toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
      nativeToScVal(BASE_SEPOLIA_CCTP_DOMAIN, { type: "u32" }),
      nativeToScVal(recipientBytes, { type: "bytes" }),
      nativeToScVal(maxCctpFeeStroops, { type: "i128" }),
      nativeToScVal(BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD, { type: "u32" })
    );
    if (operation.body.type !== "invokeHostFunction") {
      throw new Error("Could not prepare VeloceRouter::bridge_usdc invocation.");
    }
    return {
      hostFunction: operation.body.invokeHostFunctionOp.hostFunction,
      amountStroops,
      maxCctpFeeStroops,
      recipientEvmAddress: input.recipientEvmAddress.trim(),
    };
  }

  async prepareBridge(input: PrepareRouterBridgeInput): Promise<PreparedRouterBridge> {
    const intent = this.createBridgeIntent(input);

    await this.verifyDeployedWasm();
    const configuration = await this.getConfiguration();
    if (configuration.admin !== this.config.expectedAdmin) {
      throw new Error("Deployed VeloceRouter admin does not match Testnet configuration.");
    }
    if (configuration.usdcToken !== this.config.usdcTokenId) {
      throw new Error("Deployed VeloceRouter USDC token does not match Testnet configuration.");
    }
    if (configuration.tokenMessengerMinter !== this.config.tokenMessengerMinterId) {
      throw new Error(
        "Deployed VeloceRouter TokenMessengerMinter does not match Testnet configuration."
      );
    }

    const minimumCctpFeeStroops = await this.getMinimumCctpFee(intent.amountStroops);
    if (intent.maxCctpFeeStroops < minimumCctpFeeStroops) {
      throw new Error(
        `Maximum CCTP fee (${intent.maxCctpFeeStroops}) is below the current minimum (${minimumCctpFeeStroops}) stroops.`
      );
    }
    return {
      ...intent,
      minimumCctpFeeStroops,
      configuration,
    };
  }
}

export function assertRouterBridgeAuthorizationEntry(
  entry: xdr.SorobanAuthorizationEntry,
  params: {
    smartAccountId: string;
    routerContractId: string;
    usdcTokenId: string;
    amountStroops: bigint;
    recipientEvmAddress: string;
    maxCctpFeeStroops: bigint;
  }
): void {
  const fail = (): never => {
    throw new Error("Passkey authorization simulation returned an unexpected router call tree.");
  };
  const credentials = entry.credentials;
  const credentialAddress =
    credentials.type === "sorobanCredentialsAddress"
      ? Address.fromScAddress(credentials.address.address).toString()
      : credentials.type === "sorobanCredentialsAddressV2"
        ? Address.fromScAddress(credentials.addressV2.address).toString()
        : undefined;
  if (credentialAddress !== params.smartAccountId) {
    fail();
  }

  const root = entry.rootInvocation;
  const rootFn = root.function;
  if (rootFn.type !== "sorobanAuthorizedFunctionTypeContractFn") return fail();
  const routerCall = rootFn.contractFn;
  if (
    Address.fromScAddress(routerCall.contractAddress).toString() !==
      params.routerContractId ||
    routerCall.functionName.toString() !== "bridge_usdc" ||
    routerCall.args.length !== 6
  ) {
    fail();
  }
  const expectedRecipient = parseRecipientBytes(params.recipientEvmAddress);
  const expectedRootArgs = [
    Address.fromString(params.smartAccountId).toScVal(),
    nativeToScVal(params.amountStroops, { type: "i128" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_DOMAIN, { type: "u32" }),
    nativeToScVal(expectedRecipient, { type: "bytes" }),
    nativeToScVal(params.maxCctpFeeStroops, { type: "i128" }),
    nativeToScVal(BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD, { type: "u32" }),
  ];
  if (
    routerCall.args.some(
      (arg, index) =>
        !sameScVal(arg, expectedRootArgs[index])
    )
  ) {
    fail();
  }

  const expectedTransferArgs = [
    Address.fromString(params.smartAccountId).toScVal(),
    Address.fromString(params.routerContractId).toScVal(),
    nativeToScVal(params.amountStroops, { type: "i128" }),
  ];
  if (root.subInvocations.length !== 1) {
    fail();
  }
  const transferInvocation = root.subInvocations[0];
  if (
    transferInvocation.function.type !==
      "sorobanAuthorizedFunctionTypeContractFn" ||
    Address.fromScAddress(
      transferInvocation.function.contractFn.contractAddress
    ).toString() !== params.usdcTokenId ||
    transferInvocation.function.contractFn.functionName.toString() !== "transfer" ||
    transferInvocation.function.contractFn.args.length !== expectedTransferArgs.length ||
    !transferInvocation.function.contractFn.args.every((arg, index) =>
      sameScVal(arg, expectedTransferArgs[index])
    ) ||
    transferInvocation.subInvocations.length !== 0
  ) {
    fail();
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function extractWebAuthnSignerCredentialId(
  signer: ContextRule["signers"][number]
): string | null {
  if (signer.tag !== "External") {
    return null;
  }
  const keyData = signer.values[1];
  if (!(keyData instanceof Uint8Array) || keyData.length <= 65) {
    return null;
  }
  return bytesToBase64Url(keyData.subarray(65));
}

function collectInvocationContractTargets(
  invocation: xdr.SorobanAuthorizedInvocation,
  out: string[] = []
): string[] {
  if (invocation.function.type === "sorobanAuthorizedFunctionTypeContractFn") {
    out.push(
      Address.fromScAddress(
        invocation.function.contractFn.contractAddress
      ).toString()
    );
  }
  for (const sub of invocation.subInvocations ?? []) {
    collectInvocationContractTargets(sub, out);
  }
  return out;
}

/**
 * Resolves one smart-account `context_rule_id` per invocation in `entry.rootInvocation`
 * (pre-order traversal) matching the connected owner passkey signer, defaulting to `0`
 * (the wallet's `Default` owner passkey rule) when no rule-list override applies.
 */
export async function resolveOwnerContextRuleIdsForAuthEntry(
  kit: SmartAccountKit,
  entry: xdr.SorobanAuthorizationEntry
): Promise<number[]> {
  const targets = collectInvocationContractTargets(entry.rootInvocation);
  if (targets.length === 0) {
    return [0];
  }

  let rules: ContextRule[] = [];
  if (typeof kit.rules?.list === "function") {
    try {
      rules = await kit.rules.list();
    } catch {
      rules = [];
    }
  }

  const credentialId = kit.credentialId;
  const passkeyRules = rules.filter((rule) =>
    credentialId
      ? rule.signers.some(
          (signer) => extractWebAuthnSignerCredentialId(signer) === credentialId
        )
      : rule.signers.some(
          (signer) => extractWebAuthnSignerCredentialId(signer) !== null
        )
  );
  const candidateRules =
    passkeyRules.length > 0
      ? passkeyRules
      : rules.filter((rule) => rule.signers.length > 0);

  if (candidateRules.length === 0) {
    return targets.map(() => 0);
  }

  const pickBest = (matches: ContextRule[]): number | undefined => {
    if (matches.length === 0) return undefined;
    const withoutPolicies = matches.find((rule) => rule.policies.length === 0);
    return (withoutPolicies ?? matches[0]).id;
  };

  const defaultRuleId =
    pickBest(
      candidateRules.filter((rule) => rule.context_type.tag === "Default")
    ) ?? 0;

  return targets.map((targetContractId) => {
    const specificMatches = candidateRules.filter(
      (rule) =>
        rule.context_type.tag === "CallContract" &&
        rule.context_type.values[0] === targetContractId
    );
    return pickBest(specificMatches) ?? defaultRuleId;
  });
}

export async function prepareAndAuthorizeRouterBridge(params: {
  kit: SmartAccountKit;
  smartAccountId: string;
  service: VeloceRouterService;
  amountUsdc: string;
  recipientEvmAddress: string;
  maxCctpFeeUsdc: string;
}): Promise<PreparedRouterBridge & { authorization: xdr.SorobanAuthorizationEntry }> {
  if (!params.kit.isConnected || params.kit.contractId !== params.smartAccountId) {
    throw new Error("Reconnect the matching passkey wallet before authorizing this bridge.");
  }
  const prepared = await params.service.prepareBridge({
    smartAccountId: params.smartAccountId,
    amountUsdc: params.amountUsdc,
    recipientEvmAddress: params.recipientEvmAddress,
    maxCctpFeeUsdc: params.maxCctpFeeUsdc,
  });
  const tx = new TransactionBuilder(
    new Account(READ_ONLY_SOURCE_G, "0"),
    {
      fee: BASE_FEE,
      networkPassphrase: params.service.config.networkPassphrase,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: prepared.hostFunction,
        auth: [],
      })
    )
    .setTimeout(30)
    .build();
  const simulation = await params.kit.rpc.simulateTransaction(tx);
  if (RpcApi.isSimulationError(simulation)) {
    throw new Error(`VeloceRouter bridge simulation failed: ${simulation.error}`);
  }
  const authEntries = simulation.result?.auth ?? [];
  if (authEntries.length !== 1) {
    throw new Error(
      `Expected one passkey authorization entry for VeloceRouter::bridge_usdc, received ${authEntries.length}.`
    );
  }
  assertRouterBridgeAuthorizationEntry(authEntries[0], {
    smartAccountId: params.smartAccountId,
    routerContractId: params.service.config.contractId,
    usdcTokenId: params.service.config.usdcTokenId,
    amountStroops: prepared.amountStroops,
    recipientEvmAddress: prepared.recipientEvmAddress,
    maxCctpFeeStroops: prepared.maxCctpFeeStroops,
  });
  const contextRuleIds = await resolveOwnerContextRuleIdsForAuthEntry(
    params.kit,
    authEntries[0]
  );
  const latestLedger = await params.kit.rpc.getLatestLedger();
  const expirationLedger = latestLedger.sequence + 120;
  const authorization = await params.kit.signAuthEntry(authEntries[0], {
    expiration: expirationLedger,
    contextRuleIds,
  });
  const latestAfterApproval = await params.kit.rpc.getLatestLedger();
  if (expirationLedger - latestAfterApproval.sequence < 15) {
    throw new Error("Passkey approval took too long; prepare and authorize the bridge again before submission.");
  }
  return { ...prepared, authorization };
}

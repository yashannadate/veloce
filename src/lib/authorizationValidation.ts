import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Server as RpcServer } from "@stellar/stellar-sdk/rpc";
export { assertRouterBridgeAuthorizationEntry } from "./veloceRouter.ts";

export function extractAuthorizedCredentialAddress(
  credentials: xdr.SorobanCredentials
): string | undefined {
  if (credentials.type === "sorobanCredentialsAddress") {
    return Address.fromScAddress(credentials.address.address).toString();
  }
  if (credentials.type === "sorobanCredentialsAddressV2") {
    return Address.fromScAddress(credentials.addressV2.address).toString();
  }
  return undefined;
}

export function assertSessionDepositAuthorizationTree(
  entry: xdr.SorobanAuthorizationEntry,
  expected: { smartAccountId: string; vaultContractId: string; usdcTokenId: string; amountStroops: bigint }
): void {
  const fail = (): never => { throw new Error("Unexpected complete DemoVault::deposit authorization tree."); };
  const same = (left: xdr.ScVal, right: xdr.ScVal) => {
    const a = left.toXDR(); const b = right.toXDR();
    return a.length === b.length && a.every((value, index) => value === b[index]);
  };
  const credentialAddress = extractAuthorizedCredentialAddress(entry.credentials);
  if (credentialAddress !== expected.smartAccountId) fail();
  const root = entry.rootInvocation;
  if (root.function.type !== "sorobanAuthorizedFunctionTypeContractFn") fail();
  const rootFn = (root.function as xdr.SorobanAuthorizedFunctionContractFn).contractFn;
  const rootArgs = [
    Address.fromString(expected.smartAccountId).toScVal(),
    nativeToScVal(expected.amountStroops, { type: "i128" }),
  ];
  if (Address.fromScAddress(rootFn.contractAddress).toString() !== expected.vaultContractId ||
      rootFn.functionName.toString() !== "deposit" || rootFn.args.length !== rootArgs.length ||
      !rootFn.args.every((arg, index) => same(arg, rootArgs[index])) || root.subInvocations.length !== 1) fail();
  const transfer = root.subInvocations[0];
  if (transfer.function.type !== "sorobanAuthorizedFunctionTypeContractFn") fail();
  const transferFn = (transfer.function as xdr.SorobanAuthorizedFunctionContractFn).contractFn;
  const transferArgs = [
    Address.fromString(expected.smartAccountId).toScVal(),
    Address.fromString(expected.vaultContractId).toScVal(),
    nativeToScVal(expected.amountStroops, { type: "i128" }),
  ];
  if (Address.fromScAddress(transferFn.contractAddress).toString() !== expected.usdcTokenId ||
      transferFn.functionName.toString() !== "transfer" || transferFn.args.length !== transferArgs.length ||
      !transferFn.args.every((arg, index) => same(arg, transferArgs[index])) || transfer.subInvocations.length !== 0) fail();
}

export async function verifyNegativeAttackSubmission(
  rpc: RpcServer,
  txHash: string
): Promise<{ onChainSubmitted: boolean; detail: string }> {
  const serverURL = (rpc as unknown as { serverURL?: URL }).serverURL;
  if (!serverURL) return { onChainSubmitted: false, detail: "submission outcome unresolved; RPC verification required" };
  const rpcFetch = (rpc as unknown as { reconciliationFetch?: typeof fetch }).reconciliationFetch ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let state = "NOT_FOUND";
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (controller.signal.aborted) break;
      const response = await rpcFetch(serverURL.toString(), {
        method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ jsonrpc: "2.0", id: attempt + 1, method: "getTransaction", params: { hash: txHash } }),
      });
      if (!response.ok) break;
      const payload = await response.json() as { result?: { status?: string } };
      state = payload.result?.status ?? state;
      if (state === "SUCCESS" || state === "FAILED") break;
      if (attempt < 7) await new Promise<void>((resolve) => setTimeout(resolve, 50 * (2 ** attempt)));
    }
  } catch {
    state = "UNKNOWN";
  } finally {
    clearTimeout(timeout);
  }
  if (state === "SUCCESS") {
    throw new Error("SECURITY ALERT: Negative attack transaction unexpectedly succeeded on-chain.");
  }
  if (state === "FAILED") return { onChainSubmitted: true, detail: "submitted; RPC confirmed on-chain failure" };
  if (state === "NOT_FOUND") return { onChainSubmitted: true, detail: "submitted; awaiting on-chain failure confirmation" };
  return { onChainSubmitted: false, detail: "submission outcome unresolved; RPC verification required" };
}

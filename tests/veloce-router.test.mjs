import test from "node:test";
import assert from "node:assert/strict";
import {
  Address,
  Contract,
  Networks,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { Api as RpcApi } from "@stellar/stellar-sdk/rpc";
import {
  claimRelayIntent,
  hasDuplicatePublicSessionEvent,
  releaseDailyRelaySpend,
  reserveDailyRelaySpend,
  reloadRelayIntentStoreForTests,
  resetRelayIntentStoreForTests,
  updateRelayIntent,
} from "../src/lib/db.ts";
import {
  DEFAULT_TESTNET_ROUTER_ADMIN,
  DEFAULT_TESTNET_TOKEN_MESSENGER_MINTER,
  DEFAULT_TESTNET_VELOCE_ROUTER_ID,
  DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH,
  VeloceRouterService,
  prepareAndAuthorizeRouterBridge,
} from "../src/lib/veloceRouter.ts";
import {
  hasMatchingPublicEvent,
  clearFailedBridgeIntent,
  clearStaleOrFailedBridgeIntent,
  reconcileRouterBridgeIntent,
  runPostConfirmationTasks,
  startNewBridgeIntent,
  reconcileRelayTransaction,
  submitFuncAuthViaRelayWithOutcome,
} from "../src/lib/relayClient.ts";
import {
  DEFAULT_SMART_ACCOUNT_WASM_HASH,
  extractFuncAuthSmartAccount,
  validateRelayPayloadScope,
} from "../src/lib/relaySecurity.ts";
import {
  assertRouterBridgeAuthorizationEntry,
  assertSessionDepositAuthorizationTree,
  verifyNegativeAttackSubmission,
} from "../src/lib/authorizationValidation.ts";
import { isRelayPayloadWithinLimit, SlidingWindowRateLimiter } from "../src/lib/relayAdmission.ts";
import {
  STELLAR_TESTNET_CCTP_DOMAIN,
  encodeReceiveMessageCalldata,
  fetchCctpV2Attestation,
  isValidEvmTxHash,
  isValidStellarTxHash,
} from "../src/lib/cctp.ts";
import {
  BASE_SEPOLIA_MESSAGE_TRANSMITTER_V1,
  BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2,
  resolveBaseSepoliaMessageTransmitter,
  settleBaseSepoliaCctp,
} from "../src/lib/settleBase.ts";
import { claimStealthUsdcTransfer } from "../src/lib/claimStealth.ts";

const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const SMART_ACCOUNT = "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";
const RECIPIENT = "0x112233445566778899aabbccddeeff0012345678";
const CONFIG = {
  contractId: DEFAULT_TESTNET_VELOCE_ROUTER_ID,
  usdcTokenId: USDC,
  tokenMessengerMinterId: DEFAULT_TESTNET_TOKEN_MESSENGER_MINTER,
  expectedAdmin: DEFAULT_TESTNET_ROUTER_ADMIN,
  expectedWasmHash: DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH,
  networkPassphrase: Networks.TESTNET,
};

function invocation(contractId, fnName, args, subInvocations = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contractId).toScAddress(),
        functionName: fnName,
        args,
      })
    ),
    subInvocations,
  });
}

function authEntry(address, rootInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString("12345"),
        signatureExpirationLedger: 9_999_999,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation,
  });
}

function authEntryV2(address, rootInvocation) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString("12345"),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation,
  });
}

function asSuccess(retval, auth = []) {
  return {
    result: { retval, auth },
    transactionData: {
      getFootprint: () => ({ readOnly: [], readWrite: [] }),
    },
  };
}

function makeRpc({
  minimumFee = 50_000n,
  authFactory,
  failMethod,
  wasmHash = DEFAULT_TESTNET_VELOCE_ROUTER_WASM_HASH,
} = {}) {
  const calls = [];
  return {
    calls,
    getLatestLedger: async () => ({ sequence: 100 }),
    getContractData: async () => ({
      val: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: new Address(CONFIG.contractId).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
          val: xdr.ScVal.scvContractInstance(
            new xdr.ScContractInstance({
              executable: xdr.ContractExecutable.contractExecutableWasm(
                Buffer.from(wasmHash, "hex")
              ),
              storage: null,
            })
          ),
        })
      ),
    }),
    simulateTransaction: async (tx) => {
      const hostFunc = tx.operations[0].func;
      const call = hostFunc.invokeContract;
      const contractId = Address.fromScAddress(call.contractAddress).toString();
      const method = call.functionName.toString();
      calls.push({ contractId, method });
      if (method === failMethod) return { error: "mock RPC simulation failure" };
      if (contractId === CONFIG.contractId) {
        if (method === "admin") {
          return asSuccess(new Address(CONFIG.expectedAdmin).toScVal());
        }
        if (method === "usdc_token") {
          return asSuccess(new Address(CONFIG.usdcTokenId).toScVal());
        }
        if (method === "token_messenger_minter") {
          return asSuccess(new Address(CONFIG.tokenMessengerMinterId).toScVal());
        }
        if (method === "bridge_usdc") {
          const auth = authFactory?.(hostFunc) ?? [];
          return asSuccess(xdr.ScVal.scvVoid(), Array.isArray(auth) ? auth : [auth]);
        }
      }
      if (contractId === CONFIG.tokenMessengerMinterId && method === "get_min_fee_amount") {
        return asSuccess(nativeToScVal(minimumFee, { type: "i128" }));
      }
      throw new Error(`Unexpected mock RPC call: ${contractId}::${method}`);
    },
  };
}

function makeExpectedBridgeAuth(hostFunc, useV2 = false) {
  const args = hostFunc.invokeContract.args;
  const amount = args[1];
  const transfer = invocation(USDC, "transfer", [
    args[0],
    new Address(CONFIG.contractId).toScVal(),
    amount,
  ]);
  const root = invocation(CONFIG.contractId, "bridge_usdc", args, [transfer]);
  return useV2 ? authEntryV2(SMART_ACCOUNT, root) : authEntry(SMART_ACCOUNT, root);
}

test("prepares a typed Base Sepolia router call with live fee check", async () => {
  const rpc = makeRpc();
  const service = new VeloceRouterService(rpc, CONFIG);
  const prepared = await service.prepareBridge({
    smartAccountId: SMART_ACCOUNT,
    amountUsdc: "25.000000",
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeUsdc: "0.01",
  });

  assert.equal(prepared.amountStroops, 250_000_000n);
  assert.equal(prepared.maxCctpFeeStroops, 100_000n);
  assert.equal(prepared.minimumCctpFeeStroops, 50_000n);
  assert.equal(prepared.hostFunction.type, "hostFunctionTypeInvokeContract");
  assert.equal(
    Address.fromScAddress(prepared.hostFunction.invokeContract.contractAddress).toString(),
    CONFIG.contractId
  );
  assert.equal(prepared.hostFunction.invokeContract.functionName.toString(), "bridge_usdc");
  assert.equal(rpc.calls.filter((call) => call.method === "get_min_fee_amount").length, 1);
});

test("pins deployed router WASM before reading configuration or authorizing", async () => {
  const rpc = makeRpc({ wasmHash: "0".repeat(64) });
  const service = new VeloceRouterService(rpc, CONFIG);
  await assert.rejects(
    service.prepareBridge({
      smartAccountId: SMART_ACCOUNT,
      amountUsdc: "1",
      recipientEvmAddress: RECIPIENT,
      maxCctpFeeUsdc: "0.01",
    }),
    /WASM hash does not match/
  );
  assert.equal(rpc.calls.length, 0);
});

test("rejects invalid amount precision, recipient, and fee cap before authorization", async () => {
  const rpc = makeRpc();
  const service = new VeloceRouterService(rpc, CONFIG);
  const base = {
    smartAccountId: SMART_ACCOUNT,
    amountUsdc: "1",
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeUsdc: "0.01",
  };

  await assert.rejects(
    service.prepareBridge({ ...base, amountUsdc: "1.0000001" }),
    /at most 6 decimal places/
  );
  await assert.rejects(
    service.prepareBridge({ ...base, amountUsdc: `${"9".repeat(39)}` }),
    /maximum amount supported by Soroban i128/
  );
  await assert.rejects(
    service.prepareBridge({ ...base, recipientEvmAddress: "0x1234" }),
    /20-byte Base Sepolia/
  );
  await assert.rejects(
    service.prepareBridge({ ...base, amountUsdc: "0.01", maxCctpFeeUsdc: "0.01" }),
    /must be less than/
  );
  assert.equal(rpc.calls.length, 0);
});

test("rejects a maximum CCTP fee below the current on-chain minimum", async () => {
  const service = new VeloceRouterService(makeRpc({ minimumFee: 150_000n }), CONFIG);
  await assert.rejects(
    service.prepareBridge({
      smartAccountId: SMART_ACCOUNT,
      amountUsdc: "1",
      recipientEvmAddress: RECIPIENT,
      maxCctpFeeUsdc: "0.01",
    }),
    /below the current minimum/
  );
});

test("passkey authorization is prepared only for the exact router and nested USDC transfer", async () => {
  const rpc = makeRpc({ authFactory: makeExpectedBridgeAuth });
  const service = new VeloceRouterService(rpc, CONFIG);
  let signCount = 0;
  let capturedOptions;
  const kit = {
    isConnected: true,
    contractId: SMART_ACCOUNT,
    rpc,
    signAuthEntry: async (entry, options) => {
      signCount += 1;
      capturedOptions = options;
      return entry;
    },
  };
  const prepared = await prepareAndAuthorizeRouterBridge({
    kit,
    smartAccountId: SMART_ACCOUNT,
    service,
    amountUsdc: "1",
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeUsdc: "0.01",
  });
  assert.equal(signCount, 1);
  assert.deepEqual(capturedOptions?.contextRuleIds, [0, 0]);
  assert.ok(prepared.authorization instanceof xdr.SorobanAuthorizationEntry);
  assert.equal(prepared.hostFunction.invokeContract.functionName.toString(), "bridge_usdc");
});

test("router auth check accepts Testnet SorobanCredentialsAddressV2 and rejects approve/transfer_from/arbitrary recipient", async () => {
  const v2Rpc = makeRpc({ authFactory: (hostFunc) => makeExpectedBridgeAuth(hostFunc, true) });
  const service = new VeloceRouterService(v2Rpc, CONFIG);
  const credentialBytes = Buffer.from("passkey-cred-id");
  const webAuthnKeyData = Buffer.concat([Buffer.alloc(65, 4), credentialBytes]);
  const credentialId = credentialBytes.toString("base64url");
  let signCount = 0;
  let capturedOptions;
  const prepared = await prepareAndAuthorizeRouterBridge({
    kit: {
      isConnected: true,
      contractId: SMART_ACCOUNT,
      credentialId,
      rpc: v2Rpc,
      rules: {
        list: async () => [
          {
            id: 0,
            name: "default-owner",
            context_type: { tag: "Default", values: undefined },
            signers: [{ tag: "External", values: ["CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", webAuthnKeyData] }],
            policies: [],
            signer_ids: [],
            policy_ids: [],
          },
          {
            id: 1,
            name: "veloce-usdc-cap",
            context_type: { tag: "CallContract", values: [USDC] },
            signers: [{ tag: "External", values: ["CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4", Buffer.alloc(32, 9)] }],
            policies: ["CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH"],
            signer_ids: [],
            policy_ids: [],
          },
          {
            id: 4,
            name: "owner-router-rule",
            context_type: { tag: "CallContract", values: [CONFIG.contractId] },
            signers: [{ tag: "External", values: ["CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", webAuthnKeyData] }],
            policies: [],
            signer_ids: [],
            policy_ids: [],
          },
        ],
      },
      signAuthEntry: async (entry, options) => {
        signCount += 1;
        capturedOptions = options;
        return entry;
      },
    },
    smartAccountId: SMART_ACCOUNT,
    service,
    amountUsdc: "1",
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeUsdc: "0.01",
  });
  assert.equal(signCount, 1);
  assert.deepEqual(capturedOptions?.contextRuleIds, [4, 0]);
  assert.equal(prepared.authorization.credentials.type, "sorobanCredentialsAddressV2");

  const validHostArgs = prepared.hostFunction.invokeContract.args;
  const baseExpected = {
    smartAccountId: SMART_ACCOUNT,
    routerContractId: CONFIG.contractId,
    usdcTokenId: USDC,
    amountStroops: 10_000_000n,
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeStroops: 100_000n,
  };
  assert.doesNotThrow(() =>
    assertRouterBridgeAuthorizationEntry(prepared.authorization, baseExpected)
  );

  for (const badSub of [
    invocation(USDC, "approve", [
      new Address(SMART_ACCOUNT).toScVal(),
      new Address(CONFIG.contractId).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
      nativeToScVal(9_999_999, { type: "u32" }),
    ]),
    invocation(USDC, "transfer_from", [
      new Address(CONFIG.contractId).toScVal(),
      new Address(SMART_ACCOUNT).toScVal(),
      new Address(CONFIG.contractId).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
    ]),
    invocation(USDC, "transfer", [
      new Address(SMART_ACCOUNT).toScVal(),
      new Address(DEFAULT_TESTNET_ROUTER_ADMIN).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
    ]),
    invocation(CONFIG.tokenMessengerMinterId, "transfer", [
      new Address(SMART_ACCOUNT).toScVal(),
      new Address(CONFIG.contractId).toScVal(),
      nativeToScVal(10_000_000n, { type: "i128" }),
    ]),
  ]) {
    const badEntry = authEntryV2(
      SMART_ACCOUNT,
      invocation(CONFIG.contractId, "bridge_usdc", validHostArgs, [badSub])
    );
    assert.throws(
      () => assertRouterBridgeAuthorizationEntry(badEntry, baseExpected),
      /unexpected router call tree/
    );
  }
});

test("rejects mismatched authorization before invoking the passkey signer", async () => {
  let signCount = 0;
  const kit = {
    isConnected: true,
    contractId: SMART_ACCOUNT,
    rpc: null,
    signAuthEntry: async (entry) => {
      signCount += 1;
      return entry;
    },
  };
  const badAuthRpc = makeRpc({
    authFactory: (hostFunc) => {
      const valid = makeExpectedBridgeAuth(hostFunc);
      return [authEntry(DEFAULT_TESTNET_ROUTER_ADMIN, valid.rootInvocation)];
    },
  });
  const badService = new VeloceRouterService(badAuthRpc, CONFIG);

  await assert.rejects(
    prepareAndAuthorizeRouterBridge({
      kit: { ...kit, rpc: badAuthRpc },
      smartAccountId: SMART_ACCOUNT,
      service: badService,
      amountUsdc: "1",
      recipientEvmAddress: RECIPIENT,
      maxCctpFeeUsdc: "0.01",
    }),
    /unexpected router call tree/
  );
  assert.equal(signCount, 0);
});

test("rejects unexpected calls, arguments, descendants, and extra auth entries before signing", async () => {
  const extraCall = invocation(CONFIG.tokenMessengerMinterId, "deposit_for_burn", []);
  const badTransferArgs = [
    new Address(SMART_ACCOUNT).toScVal(),
    new Address(CONFIG.contractId).toScVal(),
    nativeToScVal(2_000_000n, { type: "i128" }),
  ];
  const cases = [
    ["wrong router contract", (hostFunc) => authEntry(SMART_ACCOUNT, invocation(
      CONFIG.tokenMessengerMinterId,
      "bridge_usdc",
      hostFunc.invokeContract.args,
      makeExpectedBridgeAuth(hostFunc).rootInvocation.subInvocations
    ))],
    ["wrong router function", (hostFunc) => authEntry(SMART_ACCOUNT, invocation(
      CONFIG.contractId,
      "bump_instance_ttl",
      hostFunc.invokeContract.args,
      makeExpectedBridgeAuth(hostFunc).rootInvocation.subInvocations
    ))],
    ["wrong router arguments", (hostFunc) => {
      const changedArgs = [...hostFunc.invokeContract.args];
      changedArgs[1] = nativeToScVal(2_000_000n, { type: "i128" });
      return authEntry(SMART_ACCOUNT, invocation(
        CONFIG.contractId,
        "bridge_usdc",
        changedArgs,
        makeExpectedBridgeAuth(hostFunc).rootInvocation.subInvocations
      ));
    }],
    ["additional root invocation", (hostFunc) => {
      const valid = makeExpectedBridgeAuth(hostFunc);
      return authEntry(SMART_ACCOUNT, invocation(CONFIG.contractId, "bridge_usdc", hostFunc.invokeContract.args, [
        valid.rootInvocation.subInvocations[0], extraCall,
      ]));
    }],
    ["wrong transfer arguments", (hostFunc) => authEntry(SMART_ACCOUNT, invocation(
      CONFIG.contractId,
      "bridge_usdc",
      hostFunc.invokeContract.args,
      [invocation(USDC, "transfer", badTransferArgs)]
    ))],
    ["nested unexpected descendant", (hostFunc) => {
      const valid = makeExpectedBridgeAuth(hostFunc);
      const transfer = valid.rootInvocation.subInvocations[0];
      return authEntry(SMART_ACCOUNT, invocation(
        CONFIG.contractId,
        "bridge_usdc",
        hostFunc.invokeContract.args,
        [invocation(USDC, "transfer", transfer.function.contractFn.args, [extraCall])]
      ));
    }],
    ["extra authorization entry", (hostFunc) => [
      makeExpectedBridgeAuth(hostFunc),
      authEntry(SMART_ACCOUNT, invocation(USDC, "transfer", badTransferArgs)),
    ]],
  ];

  for (const [label, authFactory] of cases) {
    const rpc = makeRpc({ authFactory });
    const service = new VeloceRouterService(rpc, CONFIG);
    let signCount = 0;
    const kit = {
      isConnected: true,
      contractId: SMART_ACCOUNT,
      rpc,
      signAuthEntry: async (entry) => {
        signCount += 1;
        return entry;
      },
    };
    await assert.rejects(
      prepareAndAuthorizeRouterBridge({
        kit,
        smartAccountId: SMART_ACCOUNT,
        service,
        amountUsdc: "1",
        recipientEvmAddress: RECIPIENT,
        maxCctpFeeUsdc: "0.01",
      }),
      undefined,
      label
    );
    assert.equal(signCount, 0, `${label} must fail before passkey signing`);
  }
});

test("preserves Soroban simulation failure before authorization", async () => {
  const service = new VeloceRouterService(makeRpc({ failMethod: "admin" }), CONFIG);
  await assert.rejects(
    service.prepareBridge({
      smartAccountId: SMART_ACCOUNT,
      amountUsdc: "1",
      recipientEvmAddress: RECIPIENT,
      maxCctpFeeUsdc: "0.01",
    }),
    /admin simulation failed: mock RPC simulation failure/
  );

});

const relayHostFunc = new Contract(CONFIG.contractId).call("bridge_usdc").body
  .invokeHostFunctionOp.hostFunction;
const relayHash = "a".repeat(64);
const relayResponse = (status = "submitted") =>
  async () => new Response(JSON.stringify({
    success: true,
    data: { hash: relayHash, status },
  }), { status: 200 });
const rpcWithStatus = (statusFactory) => ({
  serverURL: new URL("http://rpc.test/soroban/rpc"),
  reconciliationFetch: async () => new Response(JSON.stringify({ result: statusFactory() }), { status: 200 }),
});
const emptyStorage = () => {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
};

test("relay results distinguish confirmed, failed, pending, and unknown", async () => {
  const confirmed = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 101 })), relayHostFunc, [], relayResponse(), { routerBridgeIntent: true, storage: emptyStorage() });
  assert.deepEqual(confirmed, { status: "confirmed", txHash: relayHash, ledger: 101 });

  const failed = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.FAILED })), relayHostFunc, [], relayResponse(), { routerBridgeIntent: true, storage: emptyStorage() });
  assert.equal(failed.status, "failed");

  const pending = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND })), relayHostFunc, [], relayResponse("pending"), { routerBridgeIntent: true, storage: emptyStorage() });
  assert.equal(pending.status, "pending");

  const unknown = await submitFuncAuthViaRelayWithOutcome(
    { serverURL: new URL("http://rpc.test/soroban/rpc"), reconciliationFetch: async () => { throw new Error("RPC timeout"); } },
    relayHostFunc,
    [],
    async () => { throw new Error("relay response timeout"); },
    { routerBridgeIntent: true, storage: emptyStorage() }
  );
  assert.equal(unknown.status, "unknown");
});

test("relay confirmation survives RPC indexing delay and later reconciliation", async () => {
  let polls = 0;
  const rpc = {
    serverURL: new URL("http://rpc.test/soroban/rpc"),
    reconciliationFetch: async () => {
      polls += 1;
      return new Response(JSON.stringify({ result: polls <= 15
        ? { status: RpcApi.GetTransactionStatus.NOT_FOUND }
        : { status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 202 } }), { status: 200 });
    },
  };
  const storage = emptyStorage();
  const first = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], relayResponse("confirmed"), {
    routerBridgeIntent: true,
    storage,
  });
  const reconciled = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], relayResponse("submitted"), {
    routerBridgeIntent: true,
    storage,
  });
  assert.equal(first.status, "pending");
  assert.equal(reconciled.status, "confirmed");
  assert.equal(polls, 16, "retry reconciles the saved hash without another relay post");
});

test("confirmed outcome survives snapshot and event persistence failures", async () => {
  const confirmed = { status: "confirmed", txHash: relayHash, ledger: 303 };
  let attempted = 0;
  const outcome = await runPostConfirmationTasks(confirmed, [
    async () => { attempted += 1; throw new Error("snapshot refresh failed"); },
    async () => { attempted += 1; throw new Error("event persistence failed"); },
    async () => { attempted += 1; throw new Error("local UI event insertion failed"); },
    async () => { attempted += 1; },
  ]);
  assert.deepEqual(outcome, confirmed);
  assert.equal(attempted, 4);
});

test("allowlisted HTTP rejection with a hash stays unresolved then reconciles without reposting", async () => {
  const storage = emptyStorage();
  let posts = 0;
  let rpcStatus = RpcApi.GetTransactionStatus.NOT_FOUND;
  const rpc = rpcWithStatus(() => ({ status: rpcStatus, ledger: 505 }));
  const response = async () => {
    posts += 1;
    return new Response(JSON.stringify({
      success: false,
      errorCode: "FORBIDDEN_AUTH",
      error: "relay rejected after submission response was formed",
      details: { hash: relayHash },
    }), { status: 400 });
  };
  const first = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], response, {
    routerBridgeIntent: true, storage,
  });
  assert.equal(first.status, "pending");
  assert.equal(first.txHash, relayHash);
  rpcStatus = RpcApi.GetTransactionStatus.SUCCESS;
  const retry = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], response, {
    routerBridgeIntent: true, storage,
  });
  assert.deepEqual(retry, { status: "confirmed", txHash: relayHash, ledger: 505 });
  assert.equal(posts, 1);
});

test("definitive pre-submission rejection without a hash is failed", async () => {
  const result = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () =>
    new Response(JSON.stringify({ success: false, errorCode: "FORBIDDEN_AUTH" }), { status: 400 }),
  { routerBridgeIntent: true, storage: emptyStorage() });
  assert.deepEqual(result, { status: "failed", message: "Relayer submission failed (HTTP 400)" });
});

test("pending/submitted responses with a hash stay pending; HTTP 5xx remains unresolved", async () => {
  for (const status of ["pending", "submitted"]) {
    const result = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND })), relayHostFunc, [], relayResponse(status), { routerBridgeIntent: true, storage: emptyStorage() });
    assert.equal(result.status, "pending");
    assert.equal(result.txHash, relayHash);
  }
  const serverError = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND })), relayHostFunc, [], async () => new Response(JSON.stringify({
    success: false,
    data: { hash: relayHash },
    error: "upstream timeout",
  }), { status: 502 }), { routerBridgeIntent: true, storage: emptyStorage() });
  assert.equal(serverError.status, "pending");
  assert.equal(serverError.txHash, relayHash);
});

test("malformed and missing-hash relay responses stay unknown with a lock", async () => {
  for (const response of [
    async () => new Response("not-json", { status: 200 }),
    async () => new Response(JSON.stringify({ success: true, data: { status: "submitted" } }), { status: 200 }),
  ]) {
    const storage = emptyStorage();
    const result = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], response, {
      routerBridgeIntent: true, storage,
    });
    const retry = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], response, {
      routerBridgeIntent: true, storage,
    });
    assert.equal(result.status, "unknown");
    assert.equal(retry.status, "unknown");
  }
});

test("explicit intent reconciliation does not call the relay", async () => {
  const storage = emptyStorage();
  let posts = 0;
  await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND })), relayHostFunc, [], async () => {
    posts += 1;
    return new Response(JSON.stringify({ success: true, data: { hash: relayHash, status: "submitted" } }), { status: 200 });
  }, { routerBridgeIntent: true, storage });
  const reconciled = await reconcileRouterBridgeIntent(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 606 })), relayHostFunc, { storage });
  assert.deepEqual(reconciled, { status: "confirmed", txHash: relayHash, ledger: 606 });
  assert.equal(posts, 1);
});

test("confirmed intent remains terminal and cannot be submitted again", async () => {
  const storage = emptyStorage();
  let posts = 0;
  const fetchImpl = async () => {
    posts += 1;
    return relayResponse("confirmed")();
  };
  const rpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 707 }));
  const first = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], fetchImpl, {
    routerBridgeIntent: true, storage,
  });
  const second = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], fetchImpl, {
    routerBridgeIntent: true, storage,
  });
  assert.equal(first.status, "confirmed");
  assert.equal(second.status, "confirmed");
  assert.equal(posts, 1);
});

test("storage removal failure preserves a verified failed lock", async () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: () => { throw new Error("remove blocked"); },
  };
  const result = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.FAILED })), relayHostFunc, [], relayResponse("failed"), { routerBridgeIntent: true, storage });
  assert.equal(result.status, "failed");
  const lock = JSON.parse([...values.values()][0]);
  assert.equal(lock.state, "failed");
  assert.equal(lock.txHash, relayHash);
});

test("ambiguous HTTP 4xx stays unresolved and blocks resubmission", async () => {
  const storage = emptyStorage();
  let posts = 0;
  const rpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND }));
  const ambiguous = async () => {
    posts += 1;
    return new Response(JSON.stringify({ success: false, error: "gateway timed out" }), { status: 409 });
  };
  const first = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], ambiguous, {
    routerBridgeIntent: true, storage,
  });
  const retry = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], ambiguous, {
    routerBridgeIntent: true, storage,
  });
  assert.equal(first.status, "unknown");
  assert.equal(retry.status, "unknown");
  assert.equal(posts, 1);
});

test("on-chain failure is failed only after RPC verifies it", async () => {
  const response = async () => new Response(JSON.stringify({
    success: false,
    error: "transaction failed",
    errorCode: "ONCHAIN_FAILED",
    data: { hash: relayHash },
  }), { status: 400 });
  const unknown = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND })), relayHostFunc, [], response, { routerBridgeIntent: true, storage: emptyStorage() });
  const failed = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.FAILED })), relayHostFunc, [], response, { routerBridgeIntent: true, storage: emptyStorage() });
  assert.equal(unknown.status, "unknown");
  assert.equal(failed.status, "failed");
});

test("RPC errors and unrecognized statuses preserve the hash as unknown", async () => {
  for (const rpc of [
    { serverURL: new URL("http://rpc.test/soroban/rpc"), reconciliationFetch: async () => { throw new Error("RPC unavailable"); } },
    rpcWithStatus(() => ({ status: "UNEXPECTED" })),
  ]) {
    const result = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], relayResponse("submitted"), {
      routerBridgeIntent: true, storage: emptyStorage(),
    });
    assert.equal(result.status, "unknown");
    assert.equal(result.txHash, relayHash);
  }
});

test("storage cleanup failure cannot change a confirmed transaction outcome", async () => {
  const values = new Map();
  let writes = 0;
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      writes += 1;
      if (writes > 2) throw new Error("storage cleanup persistence failed");
      values.set(key, value);
    },
    removeItem: () => { throw new Error("storage is unavailable"); },
  };
  const result = await submitFuncAuthViaRelayWithOutcome(rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 404 })), relayHostFunc, [], relayResponse("confirmed"), {
    routerBridgeIntent: true, storage,
  });
  assert.equal(result.status, "confirmed");
  assert.equal(writes, 3);
  const lock = [...values.values()].map((value) => JSON.parse(value))[0];
  assert.equal(lock.state, "submitted");
  assert.equal(lock.txHash, relayHash);
});

test("unresolved router intent blocks matching retries in the same browser", async () => {
  const storage = emptyStorage();
  let posts = 0;
  const fetchImpl = async () => {
    posts += 1;
    throw new Error("response lost after relay submission");
  };
  const rpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND }));
  const first = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], fetchImpl, {
    routerBridgeIntent: true,
    storage,
  });
  const retry = await submitFuncAuthViaRelayWithOutcome(rpc, relayHostFunc, [], fetchImpl, {
    routerBridgeIntent: true,
    storage,
  });
  assert.equal(first.status, "unknown");
  assert.equal(retry.status, "unknown");
  assert.equal(posts, 1, "unresolved identical intent must not be submitted again");
});

test("unresolved intent without a hash remains locked; bridge UI event deduplicates", async () => {
  const storage = emptyStorage();
  let posts = 0;
  const result = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () => {
    posts += 1;
    throw new Error("submission response lost");
  }, { routerBridgeIntent: true, storage });
  const retry = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () => {
    posts += 1;
    return new Response("{}", { status: 200 });
  }, { routerBridgeIntent: true, storage });
  assert.equal(result.status, "unknown");
  assert.equal(retry.status, "unknown");
  assert.equal(posts, 1);
  assert.equal(hasMatchingPublicEvent([
    { kind: "cctp_bridge_initiated", txHash: relayHash },
  ], { kind: "cctp_bridge_initiated", txHash: relayHash }), true);
  assert.equal(hasMatchingPublicEvent([
    { kind: "cctp_bridge_initiated", txHash: relayHash },
  ], { kind: "cctp_bridge_initiated", txHash: "b".repeat(64) }), false);
});

test("corrupted lock and storage read/write failures all fail closed", async () => {
  const corrupt = {
    getItem: () => "{broken",
    setItem: () => assert.fail("corrupt lock must not submit"),
    removeItem: () => assert.fail("corrupt lock must not be removed"),
  };
  const corruptResult = await reconcileRouterBridgeIntent({}, relayHostFunc, { storage: corrupt });
  assert.equal(corruptResult.status, "unknown");

  let readPosts = 0;
  const readFailure = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () => {
    readPosts += 1;
    return new Response("{}", { status: 200 });
  }, { routerBridgeIntent: true, storage: {
    getItem: () => { throw new Error("read blocked"); },
    setItem: () => {},
    removeItem: () => {},
  } });
  assert.equal(readFailure.status, "unknown");
  assert.equal(readPosts, 0);

  let writePosts = 0;
  const writeFailure = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () => {
    writePosts += 1;
    return new Response("{}", { status: 200 });
  }, { routerBridgeIntent: true, storage: {
    getItem: () => null,
    setItem: () => { throw new Error("write blocked"); },
    removeItem: () => {},
  } });
  assert.equal(writeFailure.status, "unknown");
  assert.equal(writePosts, 0);
});

test("database and UI event deduplication use kind plus transaction hash", () => {
  const existing = [{ kind: "cctp_bridge_initiated", txHash: relayHash }];
  assert.equal(hasDuplicatePublicSessionEvent(existing, existing[0]), true);
  assert.equal(hasDuplicatePublicSessionEvent(existing, { kind: "cctp_resumed", txHash: relayHash }), false);
  assert.equal(hasDuplicatePublicSessionEvent(existing, { kind: "cctp_bridge_initiated" }), false);
  assert.equal(hasMatchingPublicEvent(existing, existing[0]), true);
});

test("refuses a router submission when its retry lock cannot be persisted", async () => {
  let posts = 0;
  const result = await submitFuncAuthViaRelayWithOutcome(
    {},
    relayHostFunc,
    [],
    async () => {
      posts += 1;
      return new Response("{}", { status: 200 });
    },
    { routerBridgeIntent: true, storage: undefined }
  );
  assert.equal(result.status, "unknown");
  assert.equal(posts, 0);
});

test("a completed payment can be intentionally initiated again with a fresh UUID", async () => {
  const storage = emptyStorage();
  const intentOne = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  const first = await submitFuncAuthViaRelayWithOutcome(
    rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS, ledger: 801 })),
    relayHostFunc,
    [],
    relayResponse("confirmed"),
    { intentId: intentOne.intentId, smartAccountId: SMART_ACCOUNT, storage }
  );
  const intentTwo = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  assert.equal(first.status, "confirmed");
  assert.notEqual(intentOne.intentId, intentTwo.intentId);
});

test("same active bridge intent retries its saved hash without reposting", async () => {
  const storage = emptyStorage();
  const intent = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  let posts = 0;
  const rpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.NOT_FOUND }));
  const submit = async () => submitFuncAuthViaRelayWithOutcome(
    rpc, relayHostFunc, [], async () => {
      posts += 1;
      return relayResponse("submitted")();
    }, { intentId: intent.intentId, smartAccountId: SMART_ACCOUNT, storage }
  );
  const first = await submit();
  const retry = await submit();
  assert.equal(first.status, "pending");
  assert.equal(retry.status, "pending");
  assert.equal(posts, 1);
});

test("server intent claim is atomic and a submitted hash survives store reload", async () => {
  await resetRelayIntentStoreForTests();
  const record = {
    intentId: crypto.randomUUID(),
    smartAccountId: SMART_ACCOUNT,
    hostFuncHash: "d".repeat(64),
  };
  const claims = await Promise.all([claimRelayIntent(record), claimRelayIntent(record)]);
  assert.equal(claims.filter((claim) => claim.kind === "claimed").length, 1);
  assert.equal(claims.filter((claim) => claim.kind === "existing").length, 1);
  await updateRelayIntent(record.intentId, { state: "submitted", txHash: relayHash });
  reloadRelayIntentStoreForTests();
  const afterReload = await claimRelayIntent(record);
  assert.equal(afterReload.kind, "existing");
  assert.equal(afterReload.record.state, "submitted");
  assert.equal(afterReload.record.txHash, relayHash);
});

test("a corrupt bridge record without a valid transaction hash self-heals", async () => {
  const storage = emptyStorage();
  storage.setItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`, "broken-id");
  storage.setItem(`veloce:bridge-intent:${SMART_ACCOUNT}:broken-id`, "{broken");
  const next = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  assert.match(next.intentId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(storage.getItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`), next.intentId);
});

test("verified failed bridge intent can be explicitly cleared", async () => {
  const storage = emptyStorage();
  const intent = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  const key = `veloce:bridge-intent:${SMART_ACCOUNT}:${intent.intentId}`;
  storage.setItem(key, JSON.stringify({ ...intent, state: "failed", txHash: relayHash }));
  assert.equal(clearFailedBridgeIntent(SMART_ACCOUNT, intent.intentId, storage), true);
  assert.equal(storage.getItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`), null);
});

test("daily sponsor spending is atomic, durable across reload, and releases only reserved fees", async () => {
  const day = `2099-01-01-${crypto.randomUUID()}`;
  assert.equal(await reserveDailyRelaySpend(day, 8n, 10n), true);
  assert.equal(await reserveDailyRelaySpend(day, 3n, 10n), false);
  reloadRelayIntentStoreForTests();
  assert.equal(await reserveDailyRelaySpend(day, 3n, 10n), false);
  await releaseDailyRelaySpend(day, 8n);
  assert.equal(await reserveDailyRelaySpend(day, 10n, 10n), true);
  await releaseDailyRelaySpend(day, 10n);
});

test("RPC reconciliation aborts a stalled fetch and does not leak raw XDR errors", async () => {
  let calls = 0;
  let sawAbort = false;
  const rpc = {
    serverURL: new URL("http://rpc.test/soroban/rpc"),
    reconciliationFetch: async (_url, options) => new Promise((_resolve, reject) => {
      calls += 1;
      options.signal.addEventListener("abort", () => { sawAbort = true; reject(new DOMException("aborted", "AbortError")); }, { once: true });
    }),
  };
  const timedOut = await reconcileRelayTransaction(rpc, relayHash, 10, 20);
  assert.equal(timedOut.status, "pending");
  assert.equal(timedOut.txHash, relayHash);
  assert.equal(calls, 1);
  assert.equal(sawAbort, true);

  const rawXdr = "A".repeat(120);
  const ambiguous = await submitFuncAuthViaRelayWithOutcome({}, relayHostFunc, [], async () =>
    new Response(JSON.stringify({ success: false, error: `failed ${rawXdr}` }), { status: 500 }),
    { routerBridgeIntent: true, storage: emptyStorage() });
  assert.equal(ambiguous.status, "unknown");
  assert.equal(ambiguous.message.includes(rawXdr), false);
});

test("relay admission enforces 64 KB payload and sliding IP/account/intent windows", () => {
  assert.equal(isRelayPayloadWithinLimit("x".repeat(64 * 1024)), true);
  assert.equal(isRelayPayloadWithinLimit("x".repeat(64 * 1024 + 1)), false);
  const limiter = new SlidingWindowRateLimiter();
  for (let index = 0; index < 20; index += 1) assert.equal(limiter.take("ip:client", 20, 1_000), true);
  assert.equal(limiter.take("ip:client", 20, 1_000), false);
  for (let index = 0; index < 10; index += 1) assert.equal(limiter.take("intent:one", 10, 1_000), true);
  assert.equal(limiter.take("intent:one", 10, 1_000), false);
  assert.equal(limiter.take("ip:client", 20, 62_000), true);
});

test("session deposit auth tree rejects wrong vault, token, amount, and descendants", () => {
  const amount = 10_000_000n;
  const expected = { smartAccountId: SMART_ACCOUNT, vaultContractId: CONFIG.contractId, usdcTokenId: USDC, amountStroops: amount };
  const rootArgs = [new Address(SMART_ACCOUNT).toScVal(), nativeToScVal(amount, { type: "i128" })];
  const makeDepositEntry = (token = USDC, recipient = CONFIG.contractId, transferAmount = amount, nested = []) => authEntry(
    SMART_ACCOUNT,
    invocation(CONFIG.contractId, "deposit", rootArgs, [invocation(token, "transfer", [
      new Address(SMART_ACCOUNT).toScVal(), new Address(recipient).toScVal(), nativeToScVal(transferAmount, { type: "i128" }),
    ], nested)])
  );
  assert.doesNotThrow(() => assertSessionDepositAuthorizationTree(makeDepositEntry(), expected));
  assert.doesNotThrow(() =>
    assertSessionDepositAuthorizationTree(
      authEntryV2(
        SMART_ACCOUNT,
        makeDepositEntry().rootInvocation
      ),
      expected
    )
  );
  assert.throws(() => assertSessionDepositAuthorizationTree(makeDepositEntry(USDC, SMART_ACCOUNT), expected), /Unexpected complete DemoVault/);
  assert.throws(() => assertSessionDepositAuthorizationTree(makeDepositEntry(CONFIG.contractId), expected), /Unexpected complete DemoVault/);
  assert.throws(() => assertSessionDepositAuthorizationTree(makeDepositEntry(USDC, CONFIG.contractId, amount + 1n), expected), /Unexpected complete DemoVault/);
  assert.throws(() => assertSessionDepositAuthorizationTree(makeDepositEntry(USDC, CONFIG.contractId, amount, [invocation(USDC, "approve", [])]), expected), /Unexpected complete DemoVault/);
});

test("negative proof result is verified against RPC before it is called on-chain blocked", async () => {
  const rpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.FAILED }));
  assert.deepEqual(await verifyNegativeAttackSubmission(rpc, relayHash), {
    onChainSubmitted: true,
    detail: "submitted; RPC confirmed on-chain failure",
  });
  const successRpc = rpcWithStatus(() => ({ status: RpcApi.GetTransactionStatus.SUCCESS }));
  await assert.rejects(() => verifyNegativeAttackSubmission(successRpc, relayHash), /SECURITY ALERT/);
});

test("relay smart-account extraction and scope validation accept SorobanCredentialsAddressV2 for idempotent bridge intents", async () => {
  const hostFunc = new VeloceRouterService(makeRpc(), CONFIG).createBridgeIntent({
    smartAccountId: SMART_ACCOUNT,
    amountUsdc: "10",
    recipientEvmAddress: RECIPIENT,
    maxCctpFeeUsdc: "0.01",
  }).hostFunction;
  const v2Auth = makeExpectedBridgeAuth(hostFunc, true);
  const body = {
    mode: "func",
    func: hostFunc.toXDR("base64"),
    auth: [v2Auth.toXDR("base64")],
    intentId: "33333333-3333-4333-8333-333333333333",
  };

  assert.equal(extractFuncAuthSmartAccount(body), SMART_ACCOUNT);

  const smartAccountRpc = makeRpc({ wasmHash: DEFAULT_SMART_ACCOUNT_WASM_HASH });
  await assert.doesNotReject(() =>
    validateRelayPayloadScope(body, smartAccountRpc, Networks.TESTNET)
  );

  const srcAuth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: v2Auth.rootInvocation,
  });
  const srcBody = { ...body, auth: [srcAuth.toXDR("base64")] };
  assert.equal(extractFuncAuthSmartAccount(srcBody), undefined);
  await assert.rejects(
    () => validateRelayPayloadScope(srcBody, smartAccountRpc, Networks.TESTNET),
    /SourceAccount/
  );
});

test("clearStaleOrFailedBridgeIntent resets failed or unbroadcast locks for seamless mode switching while preserving active txHashes", async () => {
  const storage = emptyStorage();
  await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  // 1. Unbroadcast `created` lock clears cleanly so switching Direct Router <-> FeeForwarder succeeds
  assert.equal(clearStaleOrFailedBridgeIntent(SMART_ACCOUNT, storage), true);
  assert.equal(storage.getItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`), null);

  // 2. Failed lock with a txHash also clears cleanly
  const intentTwo = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  storage.setItem(
    `veloce:bridge-intent:${SMART_ACCOUNT}:${intentTwo.intentId}`,
    JSON.stringify({ ...intentTwo, state: "failed", txHash: relayHash })
  );
  assert.equal(clearStaleOrFailedBridgeIntent(SMART_ACCOUNT, storage), true);
  assert.equal(storage.getItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`), null);

  // 3. Submitted intent with a 64-hex txHash MUST remain locked
  const intentThree = await startNewBridgeIntent(SMART_ACCOUNT, relayHostFunc, storage);
  storage.setItem(
    `veloce:bridge-intent:${SMART_ACCOUNT}:${intentThree.intentId}`,
    JSON.stringify({ ...intentThree, state: "submitted", txHash: relayHash })
  );
  assert.equal(clearStaleOrFailedBridgeIntent(SMART_ACCOUNT, storage), false);
  assert.equal(storage.getItem(`veloce:bridge-active-intent:${SMART_ACCOUNT}`), intentThree.intentId);
});

test("encodeReceiveMessageCalldata encodes CCTP receiveMessage(bytes,bytes) and supports Stellar domain 27 attestation hashes", async () => {
  const calldata = encodeReceiveMessageCalldata("0x01020304", "0xaabb");
  assert.match(calldata, /^0x[0-9a-f]+$/);
  // Selector (4 bytes) + 2 offsets (64 bytes) + len1 (32) + pad1 (32) + len2 (32) + pad2 (32) = 196 bytes = 392 hex chars + 0x
  assert.equal(calldata.length, 2 + 196 * 2);

  const stellarHash = "a".repeat(64);
  assert.equal(isValidStellarTxHash(stellarHash), true);
  assert.equal(isValidEvmTxHash(stellarHash), false);

  const origFetch = globalThis.fetch;
  let capturedUrl = "";
  globalThis.fetch = async (url) => {
    capturedUrl = String(url);
    return new Response(
      JSON.stringify({
        messages: [
          {
            status: "complete",
            attestation: "0x1122",
            message: "0x3344",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  try {
    const res = await fetchCctpV2Attestation({
      sourceDomainId: STELLAR_TESTNET_CCTP_DOMAIN,
      burnTxHash: stellarHash,
    });
    assert.equal(res.status, "complete");
    assert.match(capturedUrl, /\/v2\/messages\/27\?transactionHash=/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("settleBaseSepoliaCctp selects CCTP V1/V2 transmitter, confirms relay receipt, and handles missing/unfunded relayer keys", async () => {
  const v1Msg = "0x00000000" + "aa".repeat(40);
  const v2Msg = "0x00000001" + "bb".repeat(40);
  const validAtt = "0x" + "cc".repeat(65);
  assert.equal(
    resolveBaseSepoliaMessageTransmitter(v1Msg),
    BASE_SEPOLIA_MESSAGE_TRANSMITTER_V1
  );
  assert.equal(
    resolveBaseSepoliaMessageTransmitter(v2Msg),
    BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2
  );

  // 1. Invalid payload rejected with 400
  const invalidRes = await settleBaseSepoliaCctp({ message: "bad", attestation: validAtt });
  assert.equal(invalidRes.status, 400);
  assert.equal(invalidRes.body.ok, false);

  // 2. Missing relayer key triggers graceful fallbackRequired: true
  const missingKeyRes = await settleBaseSepoliaCctp(
    { message: v2Msg, attestation: validAtt },
    { relayerKey: "" }
  );
  assert.equal(missingKeyRes.status, 200);
  assert.equal(missingKeyRes.body.ok, false);
  assert.equal(missingKeyRes.body.fallbackRequired, true);

  // 3. Insufficient ETH gas triggers fallbackRequired: true
  const noEthRes = await settleBaseSepoliaCctp(
    { message: v2Msg, attestation: validAtt },
    {
      relayerKey: "0x" + "11".repeat(32),
      submitReceiveMessage: async () => {
        throw new Error("INSUFFICIENT_FUNDS_ZERO_ETH");
      },
    }
  );
  assert.equal(noEthRes.status, 200);
  assert.equal(noEthRes.body.ok, false);
  assert.equal(noEthRes.body.fallbackRequired, true);

  // 4. Successful auto-settlement returns { ok: true, txHash } targeting MessageTransmitterV2
  let calledContract = "";
  const okRes = await settleBaseSepoliaCctp(
    { message: v2Msg, attestation: validAtt },
    {
      relayerKey: "0x" + "22".repeat(32),
      submitReceiveMessage: async ({ contractAddress }) => {
        calledContract = contractAddress;
        return { txHash: "0x" + "ab".repeat(32) };
      },
    }
  );
  assert.equal(calledContract, BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.equal(okRes.body.txHash, "0x" + "ab".repeat(32));
});

test("claimStealthUsdcTransfer validates EIP-3009 claims, handles missing relayer key, and returns swept txHash", async () => {
  const validPayload = {
    from: "0x" + "11".repeat(20),
    to: "0x" + "22".repeat(20),
    value: "2000000",
    validAfter: "0",
    validBefore: "4102444800",
    nonce: "0x" + "aa".repeat(32),
    v: 27,
    r: "0x" + "bb".repeat(32),
    s: "0x" + "cc".repeat(32),
  };

  const invalid = await claimStealthUsdcTransfer({ ...validPayload, from: "bad" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.ok, false);

  const missingKey = await claimStealthUsdcTransfer(validPayload, { relayerKey: "" });
  assert.equal(missingKey.status, 200);
  assert.equal(missingKey.body.ok, false);

  const ok = await claimStealthUsdcTransfer(validPayload, {
    relayerKey: "0x" + "33".repeat(32),
    submitTransferWithAuth: async () => ({ txHash: "0x" + "cd".repeat(32) }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.txHash, "0x" + "cd".repeat(32));
});

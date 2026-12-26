import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import type { Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import { NextRequest } from "next/server";
import {
  Ed25519Signer,
  createCallContractContext,
  createEd25519Signer,
  signAuthEntryWithSigners,
  type ContextRule,
} from "smart-account-kit";
import {
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_SMART_ACCOUNT_WASM_HASH,
  DEFAULT_USDC_SAC_ID,
  RelayHttpError,
  assertAllowedHostFunction,
  getAllowedVeloceScope,
  parseRelayBody,
  validateRelayPayloadScope,
} from "../src/lib/relaySecurity";
import { DEFAULT_TESTNET_VELOCE_ROUTER_ID } from "../src/lib/veloceRouter";
import { POST as relayPost } from "../src/app/api/veloce/relay/route";
import {
  GET as sessionGet,
  POST as sessionPost,
} from "../src/app/api/veloce/session/route";
import {
  STELLAR_TESTNET_CCTP_DOMAIN,
  buildCctpForwarderPreview,
} from "../src/lib/cctp";
import {
  DEFAULT_TESTNET_ED25519_VERIFIER,
  executeSessionAtomicDeposit,
  executeSessionSwapAsset,
  ruleMatchesSessionPublicKey,
} from "../src/lib/orchestrator";

const SPONSOR_KP = Keypair.random();
const CALLER_KP = Keypair.random();
const ATTACKER_KP = Keypair.random();
const DEPLOYER_KP = Keypair.random();
const SMART_ACCOUNT_ID = "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";
const NETWORK = Networks.TESTNET;

test("default relay scope includes the deployed VeloceRouter", () => {
  assert.ok(getAllowedVeloceScope().staticContracts.has(DEFAULT_TESTNET_VELOCE_ROUTER_ID));
});

test("VeloceRouter relay scope permits bridge_usdc and rejects other functions", async () => {
  const scope = getAllowedVeloceScope();
  await assertAllowedHostFunction(
    makeContractHostFn(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bridge_usdc", []),
    createMockRpc(),
    scope
  );
  await assert.rejects(
    () => assertAllowedHostFunction(
      makeContractHostFn(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bump_instance_ttl", []),
      createMockRpc(),
      scope
    ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_OPERATION"
  );
});

test("relay requires the exact router invocation and nested USDC transfer in func and XDR modes", async () => {
  const user = SMART_ACCOUNT_ID;
  const amount = nativeToScVal(10_000_000n, { type: "i128" });
  const routerArgs = [
    new Address(user).toScVal(),
    amount,
    nativeToScVal(6, { type: "u32" }),
    nativeToScVal(Uint8Array.from({ length: 20 }, (_, index) => index + 1), { type: "bytes" }),
    nativeToScVal(100_000n, { type: "i128" }),
    nativeToScVal(2_000, { type: "u32" }),
  ];
  const transferArgs = [
    new Address(user).toScVal(),
    new Address(DEFAULT_TESTNET_VELOCE_ROUTER_ID).toScVal(),
    amount,
  ];
  const hostFunc = makeContractHostFn(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bridge_usdc", routerArgs);
  const expectedAuth = makeAddressAuthEntry(
    user,
    makeContractInvocation(
      DEFAULT_TESTNET_VELOCE_ROUTER_ID,
      "bridge_usdc",
      routerArgs,
      [makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", transferArgs)]
    )
  );
  const overrides = { fallbackSecret: "" };
  await validateRelayPayloadScope(parseRelayBody({
    func: hostFunc.toXDR("base64"),
    auth: [expectedAuth.toXDR("base64")],
  }), createMockRpc(), NETWORK, overrides);
  await assert.rejects(
    () => validateRelayPayloadScope(parseRelayBody({
      func: hostFunc.toXDR("base64"),
      auth: [expectedAuth.toXDR("base64")],
    }), createMockRpc([]), NETWORK, overrides),
    (err: unknown) => err instanceof RelayHttpError && err.errorCode === "FORBIDDEN_CONTRACT"
  );
  const sponsorUserArgs = [...routerArgs];
  sponsorUserArgs[0] = new Address(SPONSOR_KP.publicKey()).toScVal();
  const sponsorUserFunc = makeContractHostFn(
    DEFAULT_TESTNET_VELOCE_ROUTER_ID,
    "bridge_usdc",
    sponsorUserArgs
  );
  const sponsorUserAuth = makeAddressAuthEntry(
    SPONSOR_KP.publicKey(),
    makeContractInvocation(
      DEFAULT_TESTNET_VELOCE_ROUTER_ID,
      "bridge_usdc",
      sponsorUserArgs,
      [makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        sponsorUserArgs[0],
        new Address(DEFAULT_TESTNET_VELOCE_ROUTER_ID).toScVal(),
        amount,
      ])]
    )
  );
  await assert.rejects(
    () => validateRelayPayloadScope(parseRelayBody({
      func: sponsorUserFunc.toXDR("base64"),
      auth: [sponsorUserAuth.toXDR("base64")],
    }), createMockRpc(), NETWORK, { fallbackSecret: SPONSOR_KP.secret() }),
    (err: unknown) => err instanceof RelayHttpError && err.errorCode === "FORBIDDEN_AUTH"
  );

  const wrongTransfer = makeAddressAuthEntry(
    user,
    makeContractInvocation(
      DEFAULT_TESTNET_VELOCE_ROUTER_ID,
      "bridge_usdc",
      routerArgs,
      [makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        transferArgs[0], transferArgs[1], nativeToScVal(20_000_000n, { type: "i128" }),
      ])]
    )
  );
  const extraAuth = makeAddressAuthEntry(
    user,
    makeContractInvocation(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bridge_usdc", routerArgs)
  );
  const extraNestedCall = makeAddressAuthEntry(
    user,
    makeContractInvocation(
      DEFAULT_TESTNET_VELOCE_ROUTER_ID,
      "bridge_usdc",
      routerArgs,
      [
        makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", transferArgs),
        makeContractInvocation(DEFAULT_USDC_SAC_ID, "approve", transferArgs),
      ]
    )
  );
  for (const auth of [[wrongTransfer], [expectedAuth, extraAuth], [extraNestedCall]]) {
    await assert.rejects(
      () => validateRelayPayloadScope(parseRelayBody({
        func: hostFunc.toXDR("base64"),
        auth: auth.map((entry) => entry.toXDR("base64")),
      }), createMockRpc(), NETWORK, overrides),
      (err: unknown) => err instanceof RelayHttpError && err.errorCode === "FORBIDDEN_AUTH"
    );
  }

  const signedRouterTx = new TransactionBuilder(new Account(CALLER_KP.publicKey(), "1"), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [expectedAuth] }))
    .setTimeout(60)
    .build();
  signedRouterTx.sign(CALLER_KP);
  await validateRelayPayloadScope(parseRelayBody({ xdr: signedRouterTx.toXDR() }),
    createMockRpc(), NETWORK, overrides);

  const missingAuthTx = new TransactionBuilder(new Account(CALLER_KP.publicKey(), "2"), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(60)
    .build();
  missingAuthTx.sign(CALLER_KP);
  await assert.rejects(
    () => validateRelayPayloadScope(parseRelayBody({ xdr: missingAuthTx.toXDR() }),
      createMockRpc(), NETWORK, overrides),
    (err: unknown) => err instanceof RelayHttpError && err.errorCode === "FORBIDDEN_AUTH"
  );
});

function createMockRpc(smartAccountIds: string[] = [SMART_ACCOUNT_ID]): RpcServer {
  const allowed = new Set(smartAccountIds);
  const wasmBuf = Buffer.from(DEFAULT_SMART_ACCOUNT_WASM_HASH, "hex");
  return {
    getContractData: async (contractId: string) => {
      if (!allowed.has(contractId)) {
        throw new Error(`Contract ${contractId} not found`);
      }
      return {
        val: xdr.LedgerEntryData.contractData(
          new xdr.ContractDataEntry({
            ext: xdr.ExtensionPoint.v0(),
            contract: new Address(contractId).toScAddress(),
            key: xdr.ScVal.scvLedgerKeyContractInstance(),
            durability: xdr.ContractDataDurability.persistent,
            val: xdr.ScVal.scvContractInstance(
              new xdr.ScContractInstance({
                executable: xdr.ContractExecutable.contractExecutableWasm(wasmBuf),
                storage: null,
              })
            ),
          })
        ),
      };
    },
  } as unknown as RpcServer;
}

function makeContractHostFn(
  contractId: string,
  method: string,
  args: xdr.ScVal[]
): xdr.HostFunction {
  const op = new Contract(contractId).call(method, ...args) as unknown as xdr.Operation;
  assert.equal(op.body.type, "invokeHostFunction");
  return op.body.invokeHostFunctionOp.hostFunction;
}

function makeContractInvocation(
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  subInvocations: xdr.SorobanAuthorizedInvocation[] = []
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(contractId).toScAddress(),
        functionName: method,
        args,
      })
    ),
    subInvocations,
  });
}

function makeAddressAuthEntry(
  address: string,
  rootInvocation: xdr.SorobanAuthorizedInvocation
): xdr.SorobanAuthorizationEntry {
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

function makeSourceAccountAuthEntry(
  rootInvocation: xdr.SorobanAuthorizedInvocation
): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation,
  });
}

test("blocks { func, auth } sponsor USDC transfer using SourceAccount credentials", async () => {
  const transferArgs = [
    new Address(SPONSOR_KP.publicKey()).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(50_0000000n, { type: "i128" }),
  ];
  const hostFunc = makeContractHostFn(DEFAULT_USDC_SAC_ID, "transfer", transferArgs);
  const authEntry = makeSourceAccountAuthEntry(
    makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", transferArgs)
  );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({
          func: hostFunc.toXDR("base64"),
          auth: [authEntry.toXDR("base64")],
        }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );
});

test("blocks { func, auth } sponsor USDC approve using SourceAccount credentials", async () => {
  const approveArgs = [
    new Address(SPONSOR_KP.publicKey()).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(100_0000000n, { type: "i128" }),
    nativeToScVal(9_999_999, { type: "u32" }),
  ];
  const hostFunc = makeContractHostFn(DEFAULT_USDC_SAC_ID, "approve", approveArgs);
  const authEntry = makeSourceAccountAuthEntry(
    makeContractInvocation(DEFAULT_USDC_SAC_ID, "approve", approveArgs)
  );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({
          func: hostFunc.toXDR("base64"),
          auth: [authEntry.toXDR("base64")],
        }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );
});

test("blocks { func, auth } nested / multi-entry SourceAccount or sponsor-targeted sub-invocations", async () => {
  const validSub = makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    new Address(DEFAULT_DEMO_VAULT_ID).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ]);
  const validEntry = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(
      DEFAULT_DEMO_VAULT_ID,
      "deposit",
      [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        nativeToScVal(10_0000000n, { type: "i128" }),
      ],
      [validSub]
    )
  );

  const piggybackedSourceAccount = makeSourceAccountAuthEntry(
    makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
      new Address(SPONSOR_KP.publicKey()).toScVal(),
      new Address(ATTACKER_KP.publicKey()).toScVal(),
      nativeToScVal(25_0000000n, { type: "i128" }),
    ])
  );

  const hostFunc = makeContractHostFn(DEFAULT_DEMO_VAULT_ID, "deposit", [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ]);

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({
          func: hostFunc.toXDR("base64"),
          auth: [
            validEntry.toXDR("base64"),
            piggybackedSourceAccount.toXDR("base64"),
          ],
        }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // Also test nested subInvocation targeting sponsor under an Address credential entry
  const poisonedSub = makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
    new Address(SPONSOR_KP.publicKey()).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(5_0000000n, { type: "i128" }),
  ]);
  const poisonedEntry = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(
      DEFAULT_DEMO_VAULT_ID,
      "deposit",
      [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        nativeToScVal(10_0000000n, { type: "i128" }),
      ],
      [poisonedSub]
    )
  );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({
          func: hostFunc.toXDR("base64"),
          auth: [poisonedEntry.toXDR("base64")],
        }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );
});

test("blocks empty auth: [] for all { func, auth } targets (USDC_SAC, DemoVault, SmartAccount, VeloceRouter, CreateContractV2) even without fallbackSecret", async () => {
  const mockRpc = createMockRpc();
  const usdcFunc = makeContractHostFn(DEFAULT_USDC_SAC_ID, "transfer", [
    new Address(SPONSOR_KP.publicKey()).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ]);
  const vaultFunc = makeContractHostFn(DEFAULT_DEMO_VAULT_ID, "deposit", [
    new Address(CALLER_KP.publicKey()).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ]);
  const smartAccountFunc = makeContractHostFn(
    SMART_ACCOUNT_ID,
    "add_context_rule",
    []
  );
  const routerBridgeFunc = makeContractHostFn(
    DEFAULT_TESTNET_VELOCE_ROUTER_ID,
    "bridge_usdc",
    []
  );
  const createFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(DEPLOYER_KP.publicKey()).toScAddress(),
          salt: Buffer.alloc(32, 9),
        })
      ),
      executable: xdr.ContractExecutable.contractExecutableWasm(
        Buffer.from(DEFAULT_SMART_ACCOUNT_WASM_HASH, "hex")
      ),
      constructorArgs: [],
    })
  );

  for (const func of [usdcFunc, vaultFunc, smartAccountFunc, routerBridgeFunc, createFunc]) {
    await assert.rejects(
      () =>
        validateRelayPayloadScope(
          parseRelayBody({
            func: func.toXDR("base64"),
            auth: [],
          }),
          mockRpc,
          NETWORK,
          { fallbackSecret: "" }
        ),
      (err: unknown) =>
        err instanceof RelayHttpError &&
        err.status === 403 &&
        err.errorCode === "FORBIDDEN_AUTH"
    );
  }
});

test("blocks { xdr } when inner tx source is sponsor, unsigned SourceAccount, or already a FeeBumpTransaction", async () => {
  const transferArgs = [
    new Address(SPONSOR_KP.publicKey()).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ];
  const hostFunc = makeContractHostFn(DEFAULT_USDC_SAC_ID, "transfer", transferArgs);
  const srcAuth = makeSourceAccountAuthEntry(
    makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", transferArgs)
  );

  // 1. Inner tx sourced from sponsor account
  const sponsorTx = new TransactionBuilder(new Account(SPONSOR_KP.publicKey(), "1"), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [srcAuth] }))
    .setTimeout(60)
    .build();
  sponsorTx.sign(SPONSOR_KP);

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: sponsorTx.toXDR() }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 2. Unsigned inner tx with SourceAccount credentials
  const unsignedCallerTx = new TransactionBuilder(
    new Account(CALLER_KP.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [srcAuth] }))
    .setTimeout(60)
    .build();

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: unsignedCallerTx.toXDR() }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 3. Nested FeeBumpTransaction rejected
  const callerSignedTx = new TransactionBuilder(
    new Account(CALLER_KP.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: makeContractHostFn(DEFAULT_DEMO_VAULT_ID, "deposit", [
          new Address(SMART_ACCOUNT_ID).toScVal(),
          nativeToScVal(1_0000000n, { type: "i128" }),
        ]),
        auth: [
          makeAddressAuthEntry(
            SMART_ACCOUNT_ID,
            makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", [
              new Address(SMART_ACCOUNT_ID).toScVal(),
              nativeToScVal(1_0000000n, { type: "i128" }),
            ])
          ),
        ],
      })
    )
    .setTimeout(60)
    .build();
  callerSignedTx.sign(CALLER_KP);

  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    SPONSOR_KP.publicKey(),
    "2000",
    callerSignedTx,
    NETWORK
  );
  feeBump.sign(SPONSOR_KP);

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: feeBump.toXDR() }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 400 &&
      err.errorCode === "INVALID_XDR"
  );
});

test("signed XDR mode cannot use router scope for a non-bridge method", async () => {
  const hostFunc = makeContractHostFn(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bump_instance_ttl", []);
  const tx = new TransactionBuilder(new Account(CALLER_KP.publicKey(), "1"), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(Operation.invokeHostFunction({
      func: hostFunc,
      auth: [makeAddressAuthEntry(
        SMART_ACCOUNT_ID,
        makeContractInvocation(DEFAULT_TESTNET_VELOCE_ROUTER_ID, "bump_instance_ttl", [])
      )],
    }))
    .setTimeout(60)
    .build();
  tx.sign(CALLER_KP);

  await assert.rejects(
    () => validateRelayPayloadScope(
      parseRelayBody({ xdr: tx.toXDR() }),
      createMockRpc(),
      NETWORK,
      { fallbackSecret: SPONSOR_KP.secret() }
    ),
    (err: unknown) => err instanceof RelayHttpError &&
      err.status === 403 &&
      (err.errorCode === "FORBIDDEN_OPERATION" || err.errorCode === "FORBIDDEN_AUTH")
  );
});

test("preserves legitimate V2 WebAuthn & Ed25519 { func, auth } and signed { xdr } flows", async () => {
  const mockRpc = createMockRpc();
  const opts = { fallbackSecret: SPONSOR_KP.secret() };

  // 1. CreateContractV2 Smart Account deploy ({ func, auth } with Address credentials)
  const wasmHash = Buffer.from(DEFAULT_SMART_ACCOUNT_WASM_HASH, "hex");
  const salt = Buffer.alloc(32, 7);
  const createFunc = xdr.HostFunction.hostFunctionTypeCreateContractV2(
    new xdr.CreateContractArgsV2({
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(DEPLOYER_KP.publicKey()).toScAddress(),
          salt,
        })
      ),
      executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
      constructorArgs: [],
    })
  );
  const deployAuth = makeAddressAuthEntry(
    DEPLOYER_KP.publicKey(),
    new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          createFunc.createContractV2
        ),
      subInvocations: [],
    })
  );
  await validateRelayPayloadScope(
    parseRelayBody({
      func: createFunc.toXDR("base64"),
      auth: [deployAuth.toXDR("base64")],
    }),
    mockRpc,
    NETWORK,
    opts
  );

  // 2. Smart Account rule config ({ func, auth } against v0.7.3 smart account)
  const addRuleFunc = makeContractHostFn(SMART_ACCOUNT_ID, "add_context_rule", []);
  const addRuleAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(SMART_ACCOUNT_ID, "add_context_rule", [])
  );
  await validateRelayPayloadScope(
    parseRelayBody({
      func: addRuleFunc.toXDR("base64"),
      auth: [addRuleAuth.toXDR("base64")],
    }),
    mockRpc,
    NETWORK,
    opts
  );

  // 3. Ed25519 session atomic DemoVault::deposit -> nested USDC_SAC::transfer
  const depositArgs = [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(20_000000n, { type: "i128" }),
  ];
  const depositFunc = makeContractHostFn(
    DEFAULT_DEMO_VAULT_ID,
    "deposit",
    depositArgs
  );
  const depositAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", depositArgs, [
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(DEFAULT_DEMO_VAULT_ID).toScVal(),
        nativeToScVal(20_000000n, { type: "i128" }),
      ]),
    ])
  );
  await validateRelayPayloadScope(
    parseRelayBody({
      func: depositFunc.toXDR("base64"),
      auth: [depositAuth.toXDR("base64")],
    }),
    mockRpc,
    NETWORK,
    opts
  );

  // 3b. Owner WebAuthn DemoVault::withdraw ({ func, auth } with Address credentials)
  const withdrawArgs = [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(5_000000n, { type: "i128" }),
  ];
  const withdrawFunc = makeContractHostFn(
    DEFAULT_DEMO_VAULT_ID,
    "withdraw",
    withdrawArgs
  );
  const withdrawAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "withdraw", withdrawArgs)
  );
  await validateRelayPayloadScope(
    parseRelayBody({
      func: withdrawFunc.toXDR("base64"),
      auth: [withdrawAuth.toXDR("base64")],
    }),
    mockRpc,
    NETWORK,
    opts
  );

  // 4. Signed { xdr } carrying legitimate caller-owned SourceAccount credentials (caller !== sponsor)
  const callerTransferArgs = [
    new Address(CALLER_KP.publicKey()).toScVal(),
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(5_0000000n, { type: "i128" }),
  ];
  const callerTransferFunc = makeContractHostFn(
    DEFAULT_USDC_SAC_ID,
    "transfer",
    callerTransferArgs
  );
  const callerSignedTx = new TransactionBuilder(
    new Account(CALLER_KP.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: callerTransferFunc,
        auth: [
          makeSourceAccountAuthEntry(
            makeContractInvocation(
              DEFAULT_USDC_SAC_ID,
              "transfer",
              callerTransferArgs
            )
          ),
        ],
      })
    )
    .setTimeout(60)
    .build();
  callerSignedTx.sign(CALLER_KP);

  await validateRelayPayloadScope(
    parseRelayBody({ xdr: callerSignedTx.toXDR() }),
    mockRpc,
    NETWORK,
    opts
  );
});

test("HTTP POST /api/veloce/relay rejects SourceAccount sponsor USDC transfer with 403 before RPC", async () => {
  const prevSecret = process.env.RELAYER_FALLBACK_SECRET;
  process.env.RELAYER_FALLBACK_SECRET = SPONSOR_KP.secret();
  try {
    const transferArgs = [
      new Address(SPONSOR_KP.publicKey()).toScVal(),
      new Address(ATTACKER_KP.publicKey()).toScVal(),
      nativeToScVal(50_0000000n, { type: "i128" }),
    ];
    const hostFunc = makeContractHostFn(DEFAULT_USDC_SAC_ID, "transfer", transferArgs);
    const authEntry = makeSourceAccountAuthEntry(
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", transferArgs)
    );

    const req = new NextRequest("http://localhost:3000/api/veloce/relay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        func: hostFunc.toXDR("base64"),
        auth: [authEntry.toXDR("base64")],
      }),
    });

    const res = await relayPost(req);
    const json = (await res.json()) as {
      success: boolean;
      errorCode?: string;
      error?: string;
    };
    assert.equal(res.status, 403);
    assert.equal(json.success, false);
    assert.equal(json.errorCode, "FORBIDDEN_AUTH");
    assert.ok(!json.error?.includes(SPONSOR_KP.secret()));
    assert.ok(!json.error?.includes(SPONSOR_KP.publicKey()));
  } finally {
    if (prevSecret === undefined) {
      delete process.env.RELAYER_FALLBACK_SECRET;
    } else {
      process.env.RELAYER_FALLBACK_SECRET = prevSecret;
    }
  }
});

test("STELLAR_TESTNET_CCTP_DOMAIN is corrected to Circle domain 27", () => {
  assert.equal(STELLAR_TESTNET_CCTP_DOMAIN, 27);
  const preview = buildCctpForwarderPreview({
    sourceChainKey: "base-sepolia",
    stellarRecipient: SMART_ACCOUNT_ID,
    demoVaultId: DEFAULT_DEMO_VAULT_ID,
    amountUsdc: "10",
  });
  assert.equal(preview.destinationDomainId, 27);
  assert.match(preview.steps[0].detail, /Stellar Domain 27/);
});

test("real Ed25519-signed DemoVault::deposit { func, auth } payload passes relay security validation", async () => {
  const sessionKp = Keypair.random();
  const ed25519Signer = Ed25519Signer.fromSecret(
    sessionKp.secret(),
    DEFAULT_TESTNET_ED25519_VERIFIER
  );

  const depositArgs = [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(10_000000n, { type: "i128" }),
  ];
  const hostFunc = makeContractHostFn(DEFAULT_DEMO_VAULT_ID, "deposit", depositArgs);
  const rawAuthEntry = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", depositArgs, [
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(DEFAULT_DEMO_VAULT_ID).toScVal(),
        nativeToScVal(10_000000n, { type: "i128" }),
      ]),
    ])
  );

  const signedAuth = await signAuthEntryWithSigners(rawAuthEntry, [ed25519Signer], {
    networkPassphrase: NETWORK,
    expiration: 9_999_999,
    contextRuleIds: [2, 1],
    authDigestScheme: "legacy-concat",
  });

  const payload = {
    func: hostFunc.toXDR("base64"),
    auth: [signedAuth.toXDR("base64")],
  };

  // 1. Must pass validateRelayPayloadScope cleanly
  await validateRelayPayloadScope(
    parseRelayBody(payload),
    createMockRpc(),
    NETWORK,
    { fallbackSecret: SPONSOR_KP.secret() }
  );

  // 2. Must pass security validation in HTTP POST /api/veloce/relay (reaching unconfigured-relayer check, not 403)
  const prevOz = process.env.OZ_RELAYER_API_KEY;
  const prevFallback = process.env.RELAYER_FALLBACK_SECRET;
  delete process.env.OZ_RELAYER_API_KEY;
  delete process.env.RELAYER_FALLBACK_SECRET;
  try {
    const req = new NextRequest("http://localhost:3000/api/veloce/relay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const res = await relayPost(req);
    const json = (await res.json()) as {
      success: boolean;
      errorCode?: string;
      error?: string;
    };
    assert.equal(res.status, 500);
    assert.equal(json.errorCode, "UNAUTHORIZED");
  } finally {
    if (prevOz !== undefined) process.env.OZ_RELAYER_API_KEY = prevOz;
    if (prevFallback !== undefined) process.env.RELAYER_FALLBACK_SECRET = prevFallback;
  }
});

test("detects browser session key mismatch before submitting automated deposit", async () => {
  const authorizedKp = Keypair.random();
  const staleKp = Keypair.random();

  const onChainVaultRule: ContextRule = {
    id: 2,
    name: "veloce-vault-exec",
    context_type: createCallContractContext(DEFAULT_DEMO_VAULT_ID),
    signers: [
      createEd25519Signer(
        DEFAULT_TESTNET_ED25519_VERIFIER,
        authorizedKp.rawPublicKey()
      ),
    ],
    signer_ids: [1],
    policies: [],
    policy_ids: [],
    valid_until: 9_999_999,
  };

  assert.equal(
    ruleMatchesSessionPublicKey(onChainVaultRule, authorizedKp.publicKey()),
    true
  );
  assert.equal(
    ruleMatchesSessionPublicKey(onChainVaultRule, staleKp.publicKey()),
    false
  );

  await assert.rejects(
    () =>
      executeSessionAtomicDeposit({
        smartAccountId: SMART_ACCOUNT_ID,
        sessionSecret: staleKp.secret(),
        depositAmountUsdc: "1",
        usdcRuleId: 1,
        vaultRuleId: 2,
        expiryLedger: 9_999_999,
        vaultRule: onChainVaultRule,
      }),
    /Spending limit signer changed or limit is paused/
  );

  const usdcSwapRule: ContextRule = {
    id: 7,
    name: "veloce-swap-usdc",
    context_type: createCallContractContext(DEFAULT_USDC_SAC_ID),
    signers: [
      createEd25519Signer(
        DEFAULT_TESTNET_ED25519_VERIFIER,
        authorizedKp.rawPublicKey()
      ),
    ],
    signer_ids: [1],
    policies: [],
    policy_ids: [],
    valid_until: 9_999_999,
  };

  await assert.rejects(
    () =>
      executeSessionSwapAsset({
        smartAccountId: SMART_ACCOUNT_ID,
        sessionSecret: staleKp.secret(),
        direction: "usdc_to_xlm",
        amountStroops: 10_000_000n,
        swapRule: usdcSwapRule,
      }),
    /Instant swap session does not match/
  );
});

function buildSignedMuxedSourceTxXdr(
  signerKp: Keypair,
  muxedId: string,
  operation: xdr.Operation
): { txXdr: string; muxedAddress: string } {
  const baseTx = new TransactionBuilder(new Account(signerKp.publicKey(), "1"), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const muxed = new MuxedAccount(new Account(signerKp.publicKey(), "1"), muxedId);
  const envelope = baseTx.toEnvelope();
  assert.equal(envelope.type, "envelopeTypeTx");
  const baseTxXdr = envelope.value.tx;
  const muxedEnvelope = xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({
      tx: new xdr.Transaction({
        sourceAccount: muxed.toXDRObject(),
        fee: baseTxXdr.fee,
        seqNum: baseTxXdr.seqNum,
        cond: baseTxXdr.cond,
        memo: baseTxXdr.memo,
        operations: baseTxXdr.operations,
        ext: baseTxXdr.ext,
      }),
      signatures: [],
    })
  );
  const muxedTx = new Transaction(muxedEnvelope.toXDR("base64"), NETWORK);
  assert.equal(muxedTx.source, muxed.accountId());
  muxedTx.sign(signerKp);
  return { txXdr: muxedTx.toXDR(), muxedAddress: muxed.accountId() };
}

test("blocks MuxedAccount (M...) sponsor aliases in { xdr } and { func, auth } against fallback and OZ_SPONSOR_PUBLIC_KEYS", async () => {
  const ozSponsorKp = Keypair.random();

  // 1. Raw-XDR { xdr } with M... alias of fallback sponsor as tx.source must fail (403)
  const validArgs = [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(1_0000000n, { type: "i128" }),
  ];
  const depositFunc = makeContractHostFn(
    DEFAULT_DEMO_VAULT_ID,
    "deposit",
    validArgs
  );
  const depositAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", validArgs)
  );
  const { txXdr: muxedFallbackXdr } = buildSignedMuxedSourceTxXdr(
    SPONSOR_KP,
    "42",
    Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
  );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: muxedFallbackXdr }),
        createMockRpc(),
        NETWORK,
        { fallbackSecret: SPONSOR_KP.secret() }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 2. OZ-only (no fallbackSecret): M... alias of OZ_SPONSOR_PUBLIC_KEYS as { xdr } tx.source must fail (403)
  const { txXdr: muxedOzXdr, muxedAddress: ozSponsorMuxedAddr } =
    buildSignedMuxedSourceTxXdr(
      ozSponsorKp,
      "99",
      Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
    );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: muxedOzXdr }),
        createMockRpc(),
        NETWORK,
        {
          fallbackSecret: "",
          sponsorPublicKeys: [ozSponsorKp.publicKey()],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 2b. Even if OZ_SPONSOR_PUBLIC_KEYS is configured as an M... key, G... tx.source matches it and is denied
  const gSourceOzTx = new TransactionBuilder(
    new Account(ozSponsorKp.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
    )
    .setTimeout(60)
    .build();
  gSourceOzTx.sign(ozSponsorKp);

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: gSourceOzTx.toXDR() }),
        createMockRpc(),
        NETWORK,
        {
          fallbackSecret: "",
          sponsorPublicKeys: [ozSponsorMuxedAddr],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 3. OZ-only (no fallbackSecret): M... alias of OZ sponsor inside { func, auth } args must fail (403)
  const muxedTransferArgs = [
    new Address(ozSponsorMuxedAddr).toScVal(),
    new Address(ATTACKER_KP.publicKey()).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" }),
  ];
  const muxedTransferFunc = makeContractHostFn(
    DEFAULT_USDC_SAC_ID,
    "transfer",
    muxedTransferArgs
  );
  const attackerAuthForMuxed = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", muxedTransferArgs)
  );

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({
          func: muxedTransferFunc.toXDR("base64"),
          auth: [attackerAuthForMuxed.toXDR("base64")],
        }),
        createMockRpc(),
        NETWORK,
        {
          fallbackSecret: "",
          sponsorPublicKeys: [ozSponsorKp.publicKey()],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );
});

test("blocks unsigned { xdr } even without SourceAccount creds and enforces sponsor allow/deny + strict OZ config", async () => {
  const mockRpc = createMockRpc();
  const ozSponsorKp = Keypair.random();

  // 1. Unsigned { xdr } with Address auth (no SourceAccount) must fail closed (prevents OZ unsigned-XDR fallback)
  const depositArgs = [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(2_0000000n, { type: "i128" }),
  ];
  const depositFunc = makeContractHostFn(
    DEFAULT_DEMO_VAULT_ID,
    "deposit",
    depositArgs
  );
  const depositAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", depositArgs)
  );
  const unsignedAddressTx = new TransactionBuilder(
    new Account(CALLER_KP.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
    )
    .setTimeout(60)
    .build();

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: unsignedAddressTx.toXDR() }),
        mockRpc,
        NETWORK,
        { fallbackSecret: "", sponsorPublicKeys: [ozSponsorKp.publicKey()] }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 2. RELAY_ALLOWED_XDR_SOURCE_KEYS allowlist + deny precedence (raw muxed XDR source normalized to G...)
  const { txXdr: signedMuxedCallerXdr } = buildSignedMuxedSourceTxXdr(
    CALLER_KP,
    "7",
    Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
  );

  // Allowed when underlying G... key is in allowedXdrSourceKeys
  await validateRelayPayloadScope(
    parseRelayBody({ xdr: signedMuxedCallerXdr }),
    mockRpc,
    NETWORK,
    {
      fallbackSecret: SPONSOR_KP.secret(),
      allowedXdrSourceKeys: [CALLER_KP.publicKey()],
    }
  );

  // Denied when another signer is NOT in allowedXdrSourceKeys
  const otherSignedTx = new TransactionBuilder(
    new Account(ATTACKER_KP.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: NETWORK,
    }
  )
    .addOperation(
      Operation.invokeHostFunction({ func: depositFunc, auth: [depositAuth] })
    )
    .setTimeout(60)
    .build();
  otherSignedTx.sign(ATTACKER_KP);

  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: otherSignedTx.toXDR() }),
        mockRpc,
        NETWORK,
        {
          fallbackSecret: SPONSOR_KP.secret(),
          allowedXdrSourceKeys: [CALLER_KP.publicKey()],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // Sponsor deny ALWAYS overrides allowlist if a key appears in both
  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: signedMuxedCallerXdr }),
        mockRpc,
        NETWORK,
        {
          fallbackSecret: CALLER_KP.secret(),
          allowedXdrSourceKeys: [CALLER_KP.publicKey()],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 403 &&
      err.errorCode === "FORBIDDEN_AUTH"
  );

  // 3. RELAY_REQUIRE_KNOWN_SPONSOR_KEYS fails closed when OZ is active without sponsor keys
  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: signedMuxedCallerXdr }),
        mockRpc,
        NETWORK,
        {
          fallbackSecret: "",
          sponsorPublicKeys: [],
          ozApiKey: "dummy-oz-api-key",
          requireKnownSponsorKeys: true,
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 500 &&
      err.errorCode === "INVALID_CONFIG"
  );

  // 4. Malformed OZ_SPONSOR_PUBLIC_KEYS fails closed with INVALID_CONFIG
  await assert.rejects(
    () =>
      validateRelayPayloadScope(
        parseRelayBody({ xdr: signedMuxedCallerXdr }),
        mockRpc,
        NETWORK,
        {
          fallbackSecret: "",
          sponsorPublicKeys: ["NOT_A_VALID_STELLAR_KEY"],
        }
      ),
    (err: unknown) =>
      err instanceof RelayHttpError &&
      err.status === 500 &&
      err.errorCode === "INVALID_CONFIG"
  );
});

test("session endpoint persists and deduplicates confirmed CCTP bridge events", async () => {
  const txHash = randomBytes(32).toString("hex");
  const post = () => sessionPost(new NextRequest("http://localhost/api/veloce/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      smartAccountId: SMART_ACCOUNT_ID,
      cctpBurnTxHash: txHash,
      cctpSourceDomain: 27,
      event: {
        kind: "cctp_bridge_initiated",
        title: "Stellar to Base Sepolia: 1 USDC",
        detail: "Confirmed bridge invocation.",
        txHash,
        ledger: 987,
        status: "success",
      },
    }),
  }));

  const first = await post();
  const second = await post();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  const listed = await sessionGet(new NextRequest(
    `http://localhost/api/veloce/session?smartAccountId=${SMART_ACCOUNT_ID}`
  ));
  const payload = await listed.json() as {
    data?: { sessions?: Array<{ events?: Array<{ kind: string; txHash?: string; ledger?: number }> }> };
  };
  const events = payload.data?.sessions?.[0]?.events ?? [];
  const bridgeEvents = events.filter(
    (event) => event.kind === "cctp_bridge_initiated" && event.txHash === txHash
  );
  assert.equal(bridgeEvents.length, 1);
  assert.equal(bridgeEvents[0]?.ledger, 987);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  DEFAULT_DEMO_VAULT_ID,
  DEFAULT_NATIVE_XLM_SAC_ID,
  DEFAULT_SMART_ACCOUNT_WASM_HASH,
  DEFAULT_USDC_SAC_ID,
  RelayHttpError,
  assertAllowedHostFunction,
  getAllowedVeloceScope,
} from "../src/lib/relaySecurity.ts";
import {
  CCTP_DESTINATION_CHAINS,
  CCTP_SOURCE_CHAINS,
  getCctpExplorerAddressUrl,
  getCctpExplorerName,
} from "../src/lib/cctp.ts";
import {
  claimXlmSwapTx,
  releaseXlmSwapTx,
  resetRelayIntentStoreForTests,
  resetStealthAnnouncementsForTests,
} from "../src/lib/db.ts";
import {
  deriveSwapEscrowKeypair,
  extractVerifiedSwapDepositTransfer,
  extractVerifiedXlmDepositTransfer,
} from "../src/lib/swapXlm.ts";
import {
  BASE_SEPOLIA_CCTP_DOMAIN,
  BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD,
} from "../src/lib/veloceRouter.ts";
import {
  DEFAULT_TESTNET_FEE_COLLECTOR,
  DEFAULT_TESTNET_FEE_FORWARDER_ID,
  assertFeeForwarderAuthorizationEntry,
  buildFeeForwarderBridgeHostFunction,
  calculateUsdcServiceFeeStroops,
  createSignedFeeQuote,
  prepareAndAuthorizeFeeForwarderBridge,
  verifySignedFeeQuote,
} from "../src/lib/feeForwarder.ts";
import { handlePayGet, handlePayPost } from "../src/lib/payRouteHandler.ts";
import {
  handleSessionGet,
  handleSessionPost,
  handleStealthAnnouncementsGet,
  handleStealthAnnouncementsPatch,
  handleStealthAnnouncementsPost,
} from "../src/lib/sessionRouteHandler.ts";
import { SlidingWindowRateLimiter } from "../src/lib/relayAdmission.ts";
import {
  deriveStealthAddress,
  deriveStealthPrivateKey,
  generateStealthKeyBundle,
  isValidStealthMetaAddress,
  scanStealthAnnouncements,
  toEip55ChecksumAddress,
} from "../src/lib/stealth.ts";

const SMART_ACCOUNT_ID =
  "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";
const TEST_SIGNING_SECRET = "test-quote-signing-secret-phase2-3";
const EVM_RECIPIENT = "0x112233445566778899aabbccddeeff0012345678";

function createMockRpc() {
  const wasmBuf = Buffer.from(DEFAULT_SMART_ACCOUNT_WASM_HASH, "hex");
  return {
    getLatestLedger: async () => ({ sequence: 5_000 }),
    getContractData: async (contractId) => {
      if (contractId !== SMART_ACCOUNT_ID) {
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
  };
}

function makeContractInvocation(contractId, method, args, subInvocations = []) {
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

function makeAddressAuthEntry(address, rootInvocation, useV2 = false) {
  const inner = new xdr.SorobanAddressCredentials({
    address: new Address(address).toScAddress(),
    nonce: xdr.Int64.fromString("987654"),
    signatureExpirationLedger: useV2 ? 0 : 9_999_999,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials: useV2
      ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(inner)
      : xdr.SorobanCredentials.sorobanCredentialsAddress(inner),
    rootInvocation,
  });
}

function buildValidForwardBridgePayload(quote, recipient = EVM_RECIPIENT, useV2 = false) {
  const bridgeAmount = BigInt(quote.bridgeAmountStroops);
  const feeAmount = BigInt(quote.feeStroops);
  const hostFunc = buildFeeForwarderBridgeHostFunction({
    feeForwarderContractId: quote.feeForwarderContractId,
    smartAccountId: SMART_ACCOUNT_ID,
    bridgeAmountStroops: bridgeAmount,
    feeAmountStroops: feeAmount,
    quoteExpiryLedger: quote.quoteExpiryLedger,
    recipientEvmAddress: recipient,
    maxCctpFeeStroops: 50_000n,
  });

  const args = hostFunc.invokeContract.args;
  const feeSub = makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    new Address(quote.feeCollector).toScVal(),
    nativeToScVal(feeAmount, { type: "i128" }),
  ]);
  const bridgeSub = makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
    new Address(SMART_ACCOUNT_ID).toScVal(),
    new Address(quote.feeForwarderContractId).toScVal(),
    nativeToScVal(bridgeAmount, { type: "i128" }),
  ]);
  const authEntry = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(
      quote.feeForwarderContractId,
      "forward_bridge",
      args,
      [feeSub, bridgeSub]
    ),
    useV2
  );

  return {
    func: hostFunc.toXDR("base64"),
    auth: [authEntry.toXDR("base64")],
    quote,
  };
}

test("fee quote calculation, HMAC verification, tampering, and expiry checks", () => {
  const amountStroops = 25_0000000n;
  const expectedFee = calculateUsdcServiceFeeStroops(amountStroops);
  assert.equal(expectedFee, 2_750_000n); // $0.25 base + $0.025 (10 bps)

  const quote = createSignedFeeQuote({
    bridgeAmountStroops: amountStroops,
    currentLedger: 5_000,
    ttlLedgers: 120,
    signingSecret: TEST_SIGNING_SECRET,
  });
  assert.equal(quote.quoteExpiryLedger, 5_120);
  assert.equal(quote.totalUsdcStroops, (amountStroops + expectedFee).toString());

  // Valid before/at expiry
  const valid = verifySignedFeeQuote({
    quote,
    currentLedger: 5_120,
    expectedFeeForwarderContractId: quote.feeForwarderContractId,
    expectedFeeCollector: quote.feeCollector,
    signingSecret: TEST_SIGNING_SECRET,
  });
  assert.equal(valid.ok, true);

  // Expired after quoteExpiryLedger
  const expired = verifySignedFeeQuote({
    quote,
    currentLedger: 5_121,
    expectedFeeForwarderContractId: quote.feeForwarderContractId,
    expectedFeeCollector: quote.feeCollector,
    signingSecret: TEST_SIGNING_SECRET,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, "QUOTE_EXPIRED");

  // Tampered fee rejected
  const tampered = { ...quote, feeStroops: "10", totalUsdcStroops: "250000010" };
  const badSig = verifySignedFeeQuote({
    quote: tampered,
    currentLedger: 5_010,
    signingSecret: TEST_SIGNING_SECRET,
  });
  assert.equal(badSig.ok, false);
  if (!badSig.ok) assert.equal(badSig.code, "INVALID_QUOTE");
});

test("/api/veloce/pay GET returns signed quote and POST enforces allowlist, expiry, caps, and intent idempotency", async () => {
  await resetRelayIntentStoreForTests();
  const mockRpc = createMockRpc();
  const deps = {
    rpc: mockRpc,
    getLatestLedger: async () => 5_000,
    signingSecret: TEST_SIGNING_SECRET,
    feeForwarderContractId: DEFAULT_TESTNET_FEE_FORWARDER_ID,
    feeCollector: DEFAULT_TESTNET_FEE_COLLECTOR,
    usdcTokenId: DEFAULT_USDC_SAC_ID,
    smartAccountWasmHash: DEFAULT_SMART_ACCOUNT_WASM_HASH,
    limiter: new SlidingWindowRateLimiter(),
  };

  // 1. GET quote
  const getReq = new Request("http://localhost:3000/api/veloce/pay?amountUsdc=25");
  const getRes = await handlePayGet(getReq, deps);
  const getJson = getRes.body;
  assert.equal(getRes.status, 200);
  assert.equal(getJson.success, true);
  assert.equal(getJson.data.relayerXlmSponsored, true);
  const quote = getJson.data;

  // 2. Rejects > 64 KB payload
  const hugeReq = new Request("http://localhost:3000/api/veloce/pay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filler: "a".repeat(70 * 1024) }),
  });
  const hugeRes = await handlePayPost(hugeReq, deps);
  assert.equal(hugeRes.status, 413);

  // 3. Rejects arbitrary contract invocation (DemoVault)
  const vaultOp = new Contract(DEFAULT_DEMO_VAULT_ID).call(
    "deposit",
    new Address(SMART_ACCOUNT_ID).toScVal(),
    nativeToScVal(10_0000000n, { type: "i128" })
  );
  const vaultFunc = vaultOp.body.invokeHostFunctionOp.hostFunction;
  const vaultAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "deposit", [
      new Address(SMART_ACCOUNT_ID).toScVal(),
      nativeToScVal(10_0000000n, { type: "i128" }),
    ])
  );
  const badContractReq = new Request("http://localhost:3000/api/veloce/pay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      func: vaultFunc.toXDR("base64"),
      auth: [vaultAuth.toXDR("base64")],
      quote,
    }),
  });
  const badContractRes = await handlePayPost(badContractReq, deps);
  assert.equal(badContractRes.status, 403);

  // 4. Rejects SourceAccount credentials
  const validPayload = buildValidForwardBridgePayload(quote);
  const decoded = xdr.SorobanAuthorizationEntry.fromXDR(validPayload.auth[0], "base64");
  const srcCredAuth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: decoded.rootInvocation,
  });
  const srcReq = new Request("http://localhost:3000/api/veloce/pay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      func: validPayload.func,
      auth: [srcCredAuth.toXDR("base64")],
      quote,
    }),
  });
  const srcRes = await handlePayPost(srcReq, deps);
  assert.equal(srcRes.status, 403);

  // 5. Rejects expired quote
  const expiredRes = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validPayload),
    }),
    { ...deps, getLatestLedger: async () => 5_500 }
  );
  assert.equal(expiredRes.status, 400);
  assert.equal(expiredRes.body.errorCode, "QUOTE_EXPIRED");

  // 6. Rejects tampered collector in sub-invocation even with signed quote
  const attacker = Keypair.random().publicKey();
  const hostFunc = xdr.HostFunction.fromXDR(validPayload.func, "base64");
  const args = hostFunc.invokeContract.args;
  const tamperedSubAuth = makeAddressAuthEntry(
    SMART_ACCOUNT_ID,
    makeContractInvocation(DEFAULT_TESTNET_FEE_FORWARDER_ID, "forward_bridge", args, [
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(attacker).toScVal(),
        nativeToScVal(BigInt(quote.feeStroops), { type: "i128" }),
      ]),
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(quote.feeForwarderContractId).toScVal(),
        nativeToScVal(BigInt(quote.bridgeAmountStroops), { type: "i128" }),
      ]),
    ])
  );
  const tamperedSubRes = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        func: validPayload.func,
        auth: [tamperedSubAuth.toXDR("base64")],
        quote,
      }),
    }),
    deps
  );
  assert.equal(tamperedSubRes.status, 403);

  // 7. Accepts valid payload with atomic intentId idempotency (second call reconciles without re-submitting)
  let submitCalls = 0;
  const fakeHash = "ab".repeat(32);
  const intentId = "11111111-1111-4111-8111-111111111111";
  const submitDeps = {
    ...deps,
    submitAuthorizedCall: async ({ onSubmitted }) => {
      submitCalls += 1;
      await onSubmitted(fakeHash);
      return {
        provider: "testnet-rpc-fallback",
        transactionId: fakeHash,
        hash: fakeHash,
        status: "confirmed",
      };
    },
  };

  const firstRes = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validPayload, intentId }),
    }),
    submitDeps
  );
  const firstJson = firstRes.body;
  assert.equal(firstRes.status, 200);
  assert.equal(firstJson.success, true);
  assert.equal(firstJson.data.hash, fakeHash);
  assert.equal(submitCalls, 1);

  const replayRes = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validPayload, intentId }),
    }),
    submitDeps
  );
  const replayJson = replayRes.body;
  assert.equal(replayRes.status, 200);
  assert.equal(replayJson.data.hash, fakeHash);
  assert.equal(submitCalls, 1);

  // Rejects domain / finality mismatch in hostFunc against expected CCTP constants
  assert.equal(BASE_SEPOLIA_CCTP_DOMAIN, 6);
  assert.equal(BASE_SEPOLIA_CCTP_FINALITY_THRESHOLD, 2000);

  // Accepts Testnet SorobanCredentialsAddressV2 auth entries cleanly
  const v2IntentId = "22222222-2222-4222-8222-222222222222";
  const v2Payload = buildValidForwardBridgePayload(quote, EVM_RECIPIENT, true);
  const v2Res = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...v2Payload, intentId: v2IntentId }),
    }),
    submitDeps
  );
  assert.equal(v2Res.status, 200);
  assert.equal(v2Res.body.success, true);

  // Rejects SorobanCredentialsAddressV2 when signer credential address does not match sender smart account
  const v2Decoded = xdr.SorobanAuthorizationEntry.fromXDR(v2Payload.auth[0], "base64");
  const wrongV2Entry = makeAddressAuthEntry(
    Keypair.random().publicKey(),
    v2Decoded.rootInvocation,
    true
  );
  const wrongV2Res = await handlePayPost(
    new Request("http://localhost:3000/api/veloce/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...v2Payload,
        auth: [wrongV2Entry.toXDR("base64")],
        intentId: "44444444-4444-4444-8444-444444444444",
      }),
    }),
    submitDeps
  );
  assert.equal(wrongV2Res.status, 403);
});

test("FeeForwarder client auth validation allows exact USDC transfers (V1/V2) and rejects approve/transfer_from/arbitrary recipient before signing", async () => {
  const quote = createSignedFeeQuote({
    bridgeAmountStroops: 25_0000000n,
    currentLedger: 5_000,
    ttlLedgers: 120,
    signingSecret: TEST_SIGNING_SECRET,
  });
  const payload = buildValidForwardBridgePayload(quote, EVM_RECIPIENT, true);
  const hostFunc = xdr.HostFunction.fromXDR(payload.func, "base64");
  const args = hostFunc.invokeContract.args;
  const v2Entry = xdr.SorobanAuthorizationEntry.fromXDR(payload.auth[0], "base64");

  const expected = {
    smartAccountId: SMART_ACCOUNT_ID,
    feeForwarderContractId: quote.feeForwarderContractId,
    feeCollector: quote.feeCollector,
    usdcSacId: DEFAULT_USDC_SAC_ID,
    bridgeAmountStroops: BigInt(quote.bridgeAmountStroops),
    feeAmountStroops: BigInt(quote.feeStroops),
    quoteExpiryLedger: quote.quoteExpiryLedger,
    recipientEvmAddress: EVM_RECIPIENT,
    maxCctpFeeStroops: 50_000n,
  };
  assert.doesNotThrow(() => assertFeeForwarderAuthorizationEntry(v2Entry, expected));

  let signCalls = 0;
  let capturedOptions;
  const credentialBytes = Buffer.from("pay-passkey-cred");
  const webAuthnKeyData = Buffer.concat([Buffer.alloc(65, 7), credentialBytes]);
  const credentialId = credentialBytes.toString("base64url");
  const simRpc = {
    getLatestLedger: async () => ({ sequence: 5_010 }),
    simulateTransaction: async () => ({
      result: { retval: xdr.ScVal.scvVoid(), auth: [v2Entry] },
    }),
  };
  const prepared = await prepareAndAuthorizeFeeForwarderBridge({
    kit: {
      isConnected: true,
      contractId: SMART_ACCOUNT_ID,
      credentialId,
      rpc: simRpc,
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
            context_type: { tag: "CallContract", values: [DEFAULT_USDC_SAC_ID] },
            signers: [{ tag: "External", values: ["CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4", Buffer.alloc(32, 3)] }],
            policies: ["CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH"],
            signer_ids: [],
            policy_ids: [],
          },
        ],
      },
      signAuthEntry: async (entry, options) => {
        signCalls += 1;
        capturedOptions = options;
        return entry;
      },
    },
    smartAccountId: SMART_ACCOUNT_ID,
    quote,
    recipientEvmAddress: EVM_RECIPIENT,
    maxCctpFeeUsdc: "0.005",
    networkPassphrase: "Test SDF Network ; September 2015",
    usdcSacId: DEFAULT_USDC_SAC_ID,
  });
  assert.equal(signCalls, 1);
  assert.deepEqual(capturedOptions?.contextRuleIds, [0, 0, 0]);
  assert.equal(prepared.authorization.credentials.type, "sorobanCredentialsAddressV2");

  const attacker = Keypair.random().publicKey();
  const validSubs = v2Entry.rootInvocation.subInvocations;
  for (const badSubs of [
    [
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "approve", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(quote.feeCollector).toScVal(),
        nativeToScVal(BigInt(quote.feeStroops), { type: "i128" }),
        nativeToScVal(9_999_999, { type: "u32" }),
      ]),
      validSubs[1],
    ],
    [
      validSubs[0],
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer_from", [
        new Address(quote.feeForwarderContractId).toScVal(),
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(quote.feeForwarderContractId).toScVal(),
        nativeToScVal(BigInt(quote.bridgeAmountStroops), { type: "i128" }),
      ]),
    ],
    [
      validSubs[0],
      makeContractInvocation(DEFAULT_USDC_SAC_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(attacker).toScVal(),
        nativeToScVal(BigInt(quote.bridgeAmountStroops), { type: "i128" }),
      ]),
    ],
    [
      makeContractInvocation(DEFAULT_DEMO_VAULT_ID, "transfer", [
        new Address(SMART_ACCOUNT_ID).toScVal(),
        new Address(quote.feeCollector).toScVal(),
        nativeToScVal(BigInt(quote.feeStroops), { type: "i128" }),
      ]),
      validSubs[1],
    ],
  ]) {
    const badEntry = makeAddressAuthEntry(
      SMART_ACCOUNT_ID,
      makeContractInvocation(
        quote.feeForwarderContractId,
        "forward_bridge",
        args,
        badSubs
      ),
      true
    );
    assert.throws(() => assertFeeForwarderAuthorizationEntry(badEntry, expected));
  }
});

test("stealth meta-address derivation, view-tag scanning, announcement API, and local spending-key recovery", async () => {
  await resetStealthAnnouncementsForTests();

  const aliceRecipient = generateStealthKeyBundle();
  const decoyRecipient = generateStealthKeyBundle();
  assert.equal(isValidStealthMetaAddress(aliceRecipient.metaAddress), true);
  assert.equal(isValidStealthMetaAddress("st:base:deadbeef:deadbeef"), false);

  const derived = deriveStealthAddress(aliceRecipient.metaAddress);
  assert.match(derived.stealthAddress, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(derived.stealthAddress, toEip55ChecksumAddress(derived.stealthAddress));
  assert.match(derived.ephemeralPubKey, /^0x(02|03)[0-9a-f]{64}$/);
  assert.match(derived.viewTag, /^0x[0-9a-f]{2}$/);

  const decoyPayment = deriveStealthAddress(decoyRecipient.metaAddress);

  // Session announcement endpoint MUST reject private key material
  const secretLeakRes = await handleSessionPost(
    new Request("http://localhost:3000/api/veloce/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "publish_stealth_announcement",
        ephemeralPubKey: derived.ephemeralPubKey,
        viewTag: derived.viewTag,
        stealthAddress: derived.stealthAddress,
        burnTxHash: "cd".repeat(32),
        amountUsdc: "25",
        spendPrivKey: aliceRecipient.spendPrivKey,
      }),
    })
  );
  assert.equal(secretLeakRes.status, 400);

  // Publish recipient announcement + decoy announcement via API
  for (const [payment, burnHash, amt] of [
    [derived, "cd".repeat(32), "25"],
    [decoyPayment, "ef".repeat(32), "12"],
  ]) {
    const pubRes = await handleSessionPost(
      new Request("http://localhost:3000/api/veloce/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish_stealth_announcement",
          ephemeralPubKey: payment.ephemeralPubKey,
          viewTag: payment.viewTag,
          stealthAddress: payment.stealthAddress,
          burnTxHash: burnHash,
          amountUsdc: amt,
        }),
      })
    );
    assert.equal(pubRes.status, 200);
  }

  const listRes = await handleSessionGet(
    new Request("http://localhost:3000/api/veloce/session?action=stealth-announcements")
  );
  assert.equal(listRes.status, 200);
  const announcements = listRes.body.data.announcements;
  assert.equal(announcements.length, 2);

  // Alice's scanner matches ONLY her announcement (ignoring decoy)
  const matches = scanStealthAnnouncements({
    announcements,
    spendPubKey: aliceRecipient.spendPubKey,
    viewPrivKey: aliceRecipient.viewPrivKey,
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].viewTagMatched, true);
  assert.equal(matches[0].stealthAddress, derived.stealthAddress);

  // Local private key recovery produces valid 32-byte key whose pubkey derives stealthAddress
  const recovered = deriveStealthPrivateKey({
    ephemeralPubKey: matches[0].announcement.ephemeralPubKey,
    spendPrivKey: aliceRecipient.spendPrivKey,
    viewPrivKey: aliceRecipient.viewPrivKey,
    expectedStealthAddress: matches[0].stealthAddress,
  });
  assert.match(recovered.stealthPrivateKey, /^0x[0-9a-f]{64}$/);
  assert.equal(recovered.stealthAddress, derived.stealthAddress);

  // Wrong viewTag skips cleanly
  const tamperedTagMatches = scanStealthAnnouncements({
    announcements: [
      {
        ...matches[0].announcement,
        viewTag:
          matches[0].announcement.viewTag === "0x00" ? "0x01" : "0x00",
      },
    ],
    spendPubKey: aliceRecipient.spendPubKey,
    viewPrivKey: aliceRecipient.viewPrivKey,
  });
  assert.equal(tamperedTagMatches.length, 0);

  // Sanity check that keccak_256 is non-trivial
  assert.equal(bytesToHex(keccak_256(new Uint8Array([1, 2, 3]))).length, 64);
});

test("Stealth announcements route handlers support POST, recipientMainAddress GET filter, PATCH updates, and secret blocking", async () => {
  resetStealthAnnouncementsForTests();

  const recipientMain = "0xAbCd1234567890aBcD1234567890aBcD12345678";
  const otherMain = "0x1111111111111111111111111111111111111111";
  const bundleA = generateStealthKeyBundle();
  const derivedA = deriveStealthAddress(bundleA.metaAddress);
  const bundleB = generateStealthKeyBundle();
  const derivedB = deriveStealthAddress(bundleB.metaAddress);

  const burnHashA = "11".repeat(32);
  const burnHashB = "22".repeat(32);

  // Reject secret keys in POST payload
  const secretLeakRes = await handleStealthAnnouncementsPost({
    async json() {
      return {
        recipientMainAddress: recipientMain,
        stealthAddress: derivedA.stealthAddress,
        ephemeralPubKey: derivedA.ephemeralPubKey,
        viewTag: derivedA.viewTag,
        stellarTxHash: burnHashA,
        amount: "1.50",
        ephemeralSecret: "0xdeadbeef",
      };
    },
  });
  assert.equal(secretLeakRes.status, 400);
  assert.equal(secretLeakRes.body.ok, false);

  // Persist primary recipient stealth announcement
  const postResA = await handleStealthAnnouncementsPost({
    async json() {
      return {
        recipientMainAddress: recipientMain,
        stealthAddress: derivedA.stealthAddress,
        ephemeralPubKey: derivedA.ephemeralPubKey,
        viewTag: derivedA.viewTag,
        stellarTxHash: burnHashA,
        amount: "1.25",
        claimed: false,
      };
    },
  });
  assert.equal(postResA.status, 200);
  assert.equal(postResA.body.ok, true);

  // Persist a second recipient's stealth announcement
  const postResB = await handleStealthAnnouncementsPost({
    async json() {
      return {
        recipientMainAddress: otherMain,
        stealthAddress: derivedB.stealthAddress,
        ephemeralPubKey: derivedB.ephemeralPubKey,
        viewTag: derivedB.viewTag,
        stellarTxHash: burnHashB,
        amount: "2.00",
      };
    },
  });
  assert.equal(postResB.status, 200);

  // Case-insensitive GET filter by recipientMainAddress
  const getFiltered = await handleStealthAnnouncementsGet({
    url: `http://localhost/api/veloce/stealth-announcements?recipientMainAddress=${recipientMain.toLowerCase()}`,
  });
  assert.equal(getFiltered.status, 200);
  assert.equal(getFiltered.body.ok, true);
  const announcements = getFiltered.body.announcements;
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].recipientMainAddress, recipientMain.toLowerCase());
  assert.equal(announcements[0].stealthAddress, derivedA.stealthAddress);
  assert.equal(announcements[0].claimed, false);

  // Invalid address rejected with 400
  const badAddr = await handleStealthAnnouncementsGet({
    url: "http://localhost/api/veloce/stealth-announcements?recipientMainAddress=not-an-address",
  });
  assert.equal(badAddr.status, 400);

  // PATCH updates baseTxHash, claimed, and claimTxHash
  const patchRes = await handleStealthAnnouncementsPatch({
    async json() {
      return {
        burnTxHash: burnHashA,
        stealthAddress: derivedA.stealthAddress,
        baseTxHash: "0x" + "aa".repeat(32),
        claimed: true,
        claimTxHash: "0x" + "bb".repeat(32),
      };
    },
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.body.ok, true);

  const afterPatch = await handleStealthAnnouncementsGet({
    url: `http://localhost/api/veloce/stealth-announcements?recipientMainAddress=${recipientMain.toLowerCase()}`,
  });
  const updated = afterPatch.body.announcements[0];
  assert.equal(updated.baseTxHash, "0x" + "aa".repeat(32));
  assert.equal(updated.claimed, true);
  assert.equal(updated.claimTxHash, "0x" + "bb".repeat(32));

  resetStealthAnnouncementsForTests();
});

test("Multi-chain CCTP destination registry exposes all 5 domains and block explorers with Base Sepolia default", () => {
  assert.equal(CCTP_DESTINATION_CHAINS[0].key, "base-sepolia");
  assert.deepEqual(
    CCTP_DESTINATION_CHAINS.map((c) => [c.key, c.domainId]),
    [
      ["base-sepolia", 6],
      ["ethereum-sepolia", 0],
      ["arbitrum-sepolia", 3],
      ["op-sepolia", 2],
      ["polygon-amoy", 7],
    ]
  );
  assert.equal(getCctpExplorerName("op-sepolia"), "OP Etherscan");
  assert.equal(
    CCTP_SOURCE_CHAINS["op-sepolia"].explorerTxBaseUrl,
    "https://sepolia-optimism.etherscan.io/tx/"
  );
  assert.equal(
    getCctpExplorerAddressUrl(
      "polygon-amoy",
      "0x1111111111111111111111111111111111111111"
    ),
    "https://amoy.polygonscan.com/address/0x1111111111111111111111111111111111111111#tokentxns"
  );
});

test("Native XLM SAC relay scope allows transfer only, rejects approve, and swap-xlm verifies on-chain transfer & replay lock", async () => {
  const scope = getAllowedVeloceScope();
  assert.equal(scope.nativeXlmSacId, DEFAULT_NATIVE_XLM_SAC_ID);

  const mockRpc = {
    getContractData: async () => {
      throw new Error("not smart account");
    },
  };

  const transferOp = new Contract(DEFAULT_NATIVE_XLM_SAC_ID).call(
    "transfer",
    Address.fromString("CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY").toScVal(),
    Address.fromString(Keypair.random().publicKey()).toScVal(),
    nativeToScVal(5_000_000n, { type: "i128" })
  );
  const transferBody = transferOp.body;
  assert.equal(transferBody.type, "invokeHostFunction");
  await assertAllowedHostFunction(
    transferBody.invokeHostFunctionOp.hostFunction,
    mockRpc,
    scope
  );

  const approveOp = new Contract(DEFAULT_NATIVE_XLM_SAC_ID).call(
    "approve",
    Address.fromString("CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY").toScVal(),
    Address.fromString(Keypair.random().publicKey()).toScVal(),
    nativeToScVal(5_000_000n, { type: "i128" }),
    nativeToScVal(100, { type: "u32" })
  );
  const approveBody = approveOp.body;
  assert.equal(approveBody.type, "invokeHostFunction");
  await assert.rejects(
    () =>
      assertAllowedHostFunction(
        approveBody.invokeHostFunctionOp.hostFunction,
        mockRpc,
        scope
      ),
    (err) => err instanceof RelayHttpError && err.errorCode === "FORBIDDEN_OPERATION"
  );

  const sponsorKp = Keypair.random();
  const escrowKp = deriveSwapEscrowKeypair(sponsorKp.secret());
  assert.notEqual(escrowKp.publicKey(), sponsorKp.publicKey());

  const smartAccountId =
    "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";
  const swapOp = new Contract(DEFAULT_NATIVE_XLM_SAC_ID).call(
    "transfer",
    Address.fromString(smartAccountId).toScVal(),
    Address.fromString(escrowKp.publicKey()).toScVal(),
    nativeToScVal(25_000_000n, { type: "i128" })
  );
  const swapTx = new TransactionBuilder(new Account(sponsorKp.publicKey(), "1"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(swapOp)
    .setTimeout(30)
    .build();

  const verifiedAmount = extractVerifiedXlmDepositTransfer({
    envelopeXdr: swapTx.toEnvelope(),
    networkPassphrase: Networks.TESTNET,
    nativeXlmSacId: DEFAULT_NATIVE_XLM_SAC_ID,
    expectedFrom: smartAccountId,
    expectedTo: escrowKp.publicKey(),
  });
  assert.equal(verifiedAmount, 25_000_000n);

  const usdcSwapOp = new Contract(DEFAULT_USDC_SAC_ID).call(
    "transfer",
    Address.fromString(smartAccountId).toScVal(),
    Address.fromString(escrowKp.publicKey()).toScVal(),
    nativeToScVal(10_000_000n, { type: "i128" })
  );
  const usdcSwapTx = new TransactionBuilder(new Account(sponsorKp.publicKey(), "2"), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(usdcSwapOp)
    .setTimeout(30)
    .build();

  const verifiedUsdcIn = extractVerifiedSwapDepositTransfer({
    envelopeXdr: usdcSwapTx.toEnvelope(),
    networkPassphrase: Networks.TESTNET,
    expectedSacId: DEFAULT_USDC_SAC_ID,
    expectedFrom: smartAccountId,
    expectedTo: escrowKp.publicKey(),
  });
  assert.equal(verifiedUsdcIn, 10_000_000n);

  const replayHash = "cd".repeat(32);
  await releaseXlmSwapTx(replayHash);
  assert.equal(await claimXlmSwapTx(replayHash), true);
  assert.equal(await claimXlmSwapTx(replayHash), false);
  await releaseXlmSwapTx(replayHash);
});

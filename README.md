# Veloce

**Relayer-Sponsored, User-Zero-XLM WebAuthn Passkey Smart Accounts, Policy-Bounded Session Guardrails, Stellar-Side CCTP V2 USDC Burns, and Client-Side Base Sepolia Stealth Address Derivation.**

Built for **Stellar Hacks: Full Orbit — 2026 Year in Review Hackathon**.

---

## A. Project Overview

### What Veloce Does & Target Audience
**Veloce** (`@veloce/stellar` | `<VeloceModal />` — implemented locally in `src/sdk/` and not yet published as an external npm package) is a unified Stellar wallet, policy, and cross-chain USDC orchestration platform for **Stellar dApp builders and everyday Web2/Web3 users**. It combines WebAuthn P-256 passkey smart accounts (device authenticator, PIN, or biometric-capable) (`C...`), relayer-sponsored Stellar XLM network fees for verified user-zero-XLM flows, one-click $25 Testnet USDC funding, recipient-locked session policies (`RecipientCapPolicy`), application-level USDC fee forwarding (`FeeForwarder`), and **Stellar-side Circle CCTP V2 USDC burns (`VeloceRouter` / `FeeForwarder`)** paired with **client-side SECP256k1 stealth address and key derivation using an ERC-5564-inspired scheme with 1-byte view tags, a custom st:base: meta-address format, and off-chain /api/veloce/session announcements (does not call an on-chain ERC5564Announcer contract)** (destination Base Sepolia `receiveMessage` minting is not executed by Veloce).

### The Problem It Solves
1. **Onboarding friction & XLM gas traps:** New stablecoin users hold USDC without native XLM and bounce at wallet setup or cross-chain fees.
2. **Unrestricted session keys:** Broad `approve()` allowances and uncapped session signers expose funds if compromised.
3. **Reusable EVM destination addresses:** Bridging to a static `0x...` address publicly links every payment to the recipient's main wallet.

### How the Architecture Works
1. **Passkey Smart Account (`C...`) & Policy Vault:**
   - Users create or reconnect a non-custodial Soroban smart account built on OpenZeppelin `stellar-accounts` v0.7.3 (`smart-account-kit@0.11.1`) using browser WebAuthn `secp256r1` passkeys.
   - Owner passkeys can attach a dual-rule policy to a delegated Ed25519 session signer: `RecipientCapPolicy` on `CallContract(USDC_SAC)` (`transfer(smart_account, demo_vault, amount > 0)` within cumulative `max_cap` and `expiry_ledger`) plus paired `CallContract(DemoVault)` execution, or revoke both rules on-chain anytime.
2. **Relayer-Sponsored, User-Zero-XLM Stellar-Side CCTP V2 Burn Initiation (`VeloceRouter`):**
   - Passkey owners authorize `VeloceRouter::bridge_usdc` + nested `USDC_SAC::transfer(smart_account, router, amount)`, converting 7-decimal Stellar USDC to 6-decimal Base Sepolia USDC (`amount % 10 == 0`), approving Circle `TokenMessengerMinter` for the exact current ledger, calling `deposit_for_burn` (domain `6`, finality `2000`), and asserting exact balance conservation and zero residual allowance. The relayer pays the Stellar XLM network fee; this does not make the cross-chain settlement synchronous or the transaction fee-free.
3. **Application-Level USDC Fee Abstraction (`FeeForwarder` + `/api/veloce/pay`):**
   - `GET /api/veloce/pay` returns an HMAC-SHA256-signed fee quote (`bridgeAmountStroops`, `feeStroops`, `totalUsdcStroops`, `quoteExpiryLedger`; default TTL: 120 ledgers); the API verifies the signature and expiry, not the on-chain contracts.
   - `FeeForwarder::forward_bridge` atomically transfers the application-level USDC service fee to `fee_collector`, pulls `bridge_amount`, grants same-ledger authorization to `VeloceRouter::bridge_usdc`, and enforces zero residual balance/allowance on Stellar. Circle attestation retrieval and Base Sepolia `receiveMessage` minting are separate asynchronous cross-chain steps; the relayer, not the user, pays the Stellar XLM network fee.
4. **Client-Side Base Sepolia Stealth Address Derivation (`src/lib/stealth.ts`):**
   - Recipients generate local `secp256k1` spend/view keys and share a `st:base:<spendPubHex>:<viewPubHex>` meta-address.
   - Senders derive a fresh one-time Base Sepolia EIP-55 `0x...` address and publish public announcement metadata (`ephemeralPubKey`, `viewTag`, `stealthAddress`, `burnTxHash`, `amountUsdc`) to the off-chain `/api/veloce/session` endpoint.
   - Recipients scan announcements client-side and derive the one-time EVM spending key strictly on-device (`0x...`). Fresh addresses reduce direct address linkability, but do not guarantee anonymity; Stellar sender, amount, and timing remain public on-chain, and announcement metadata is publicly retrievable off-chain.

---

## B. Architecture

```mermaid
flowchart LR
    User["Owner Passkey (WebAuthn secp256r1)"] -->|"Wallet, Policy & Bridge Auth"| App["Next.js App + Veloce UI (/wallet, /policy, /sessions, /transfers, /activity)"]
    Session["Delegated Ed25519 Session Signer"] -->|"Bounded Vault Deposits"| App
    App -->|"{ func, auth, intentId } (V2 & Direct Bridge)"| Relay["Hardened Relayer (/api/veloce/relay)"]
    App -->|"{ func, auth, quote, intentId } (USDC Service Fee)"| Pay["Hardened Pay Endpoint (/api/veloce/pay)"]
    App <-->|"Attestation, Anchor TOML & Public Stealth Announcements"| SessAPI["Session & Discovery API (/api/veloce/session)"]
    Relay -->|"OZ_RELAYER_API_KEY / RELAYER_FALLBACK_SECRET"| Account["Smart Account (C..., stellar-accounts v0.7.3)"]
    Pay -->|"Relayer pays Stellar XLM network fee"| Forwarder["FeeForwarder (contracts/fee-forwarder)"]
    Forwarder -->|"USDC Fee -> fee_collector + bridge_amount"| Router["VeloceRouter (contracts/veloce-router)"]
    Router -->|"Same-ledger approve + deposit_for_burn (Domain 6)"| CCTP["Circle TokenMessengerMinter (Stellar Domain 27)"]
    Account -->|"__check_auth -> PolicyClient::enforce"| Policy["RecipientCapPolicy (contracts/recipient-policy)"]
    Account -->|"deposit / withdraw"| Vault["DemoVault (contracts/demo-vault)"]
```

### Key Components
- **Frontend & Multi-Page Astryx WebAuthn UI (`src/app/**`):**
  - `/` (`src/app/page.tsx`): Interactive overview, hero showcase, and architecture bento.
  - `/wallet` (`src/app/wallet/page.tsx`): WebAuthn P-256 passkey smart accounts (device authenticator, PIN, or biometric-capable) for wallet custody, wallet & vault USDC balances, one-click $25 Testnet USDC funding, owner withdrawals, and storage renewal.
  - Global header: The active Passkey Wallet pill copies the full smart-account address to the clipboard.
  - `/policy` (`src/app/policy/page.tsx`): `RecipientCapPolicy` cumulative USDC cap configuration, expiry countdown, and owner kill-switch.
  - `/sessions` (`src/app/sessions/page.tsx`): Instant session deposits, key rotation, and live on-chain attack simulations.
  - `/transfers` (`src/app/transfers/page.tsx`): Stellar-side CCTP V2 burn initiation toward Base Sepolia (Direct `0x...` or Stealth `st:base:...`; destination `receiveMessage` minting is not executed by Veloce), FeeForwarder USDC fee quote toggle, **Stealth Inbox & Local Key Discovery**, Circle Iris V2 attestation lookup, and Stellar Anchor `stellar.toml` discovery.
  - `/activity` (`src/app/activity/page.tsx`) & `/how-it-works` (`src/app/how-it-works/page.tsx`): Session receipts and interactive lifecycle walkthrough.
- **Hardened Relayer & Fee Endpoints:**
  - `src/app/api/veloce/relay/route.ts` & `src/lib/relaySecurity.ts`: Rejects empty `auth`, `SorobanCredentials::SourceAccount` in `{ func, auth }`, unsigned `{ xdr }`, `FeeBumpTransaction` envelopes, sponsor `G...`/`M...` targets (`OZ_SPONSOR_PUBLIC_KEYS` / `RELAYER_FALLBACK_SECRET`), unpinned contracts, `64 KB` oversized payloads, rate-limit bursts, and daily sponsor cap overruns. Optional `intentId` deduplication (`src/lib/db.ts` + `src/lib/relayClient.ts`) uses a temp-file-backed local store serialized within one process; it is not distributed replay protection. Rate limits (`src/lib/relayAdmission.ts`) and daily sponsor caps (`src/lib/relaySecurity.ts` / `src/lib/db.ts`) are not coordinated across multiple serverless instances, and remote OpenZeppelin Channels server rules are not independently verified.
  - `src/app/api/veloce/pay/route.ts` & `src/lib/payRouteHandler.ts`: Dedicated endpoint that validates the HMAC-SHA256 quote, expiry, configured addresses, signed-call structure, and pinned smart-account WASM before submitting `FeeForwarder::forward_bridge`; HMAC verification is API-side, not on-chain.
  - `src/app/api/veloce/faucet/route.ts`: Sends 25 Testnet USDC to a valid smart-account contract address, initializes the sponsor through Friendbot when needed, and replenishes its USDC trustline with a strict-receive path payment (up to 2,000 XLM for 100 USDC). Claims are limited to one per address per minute in each server process; this in-memory rate limit is not shared across server instances.
- **Smart Contracts (`contracts/`):**
  - `contracts/demo-vault` — Hardened v2 USDC vault (`CBEPEG6K...`).
  - `contracts/recipient-policy` — OpenZeppelin `Policy` v0.7.3 guardrail (`CAAXBQ4H...`).
  - `contracts/veloce-router` — Atomic Stellar-side CCTP V2 burn router (executes USDC pull, same-ledger approval, and deposit_for_burn atomically on Stellar; Circle attestation retrieval and Base Sepolia receiveMessage minting are separate asynchronous steps) (`CA4ZJ5XQ...`).
  - `contracts/fee-forwarder` — Stellar-side atomic USDC application-fee collector and CCTP bridge forwarder. Fee collection and the burn are atomic on Stellar; Circle attestation retrieval and Base Sepolia `receiveMessage` minting are separate asynchronous cross-chain steps.

---

## C. Stellar Testnet Deployment Details

### Deployed Testnet Contracts & Infrastructure (Live)

- **Deployer / Admin:** `GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN`
- **USDC SAC (7 decimals):** [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)
- **Circle `TokenMessengerMinter` (Stellar CCTP Domain `27`):** [`CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`](https://stellar.expert/explorer/testnet/contract/CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP)

| Contract | Testnet Contract ID | Optimized WASM Size & SHA-256 Hash | Status |
|---|---|---|---|
| `DemoVault` (`demo_vault.wasm`) | [`CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`](https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4) | `5,488` bytes (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) | **Live on Testnet (Frozen v2)** |
| `RecipientCapPolicy` (`recipient_policy.wasm`) | [`CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`](https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH) | `13,397` bytes (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) | **Live on Testnet (Frozen v2)** |
| `VeloceRouter` (`veloce_router.wasm`) | [`CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3`](https://stellar.expert/explorer/testnet/contract/CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3) | `6,745` bytes (`fafe84852c17d1d0d20765794f7f82fd18c120117a5334a2340a10a37f4f0902`) | **Live on Testnet (Phase 1)** |
| `FeeForwarder` (`fee_forwarder.wasm`) | [`CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS`](https://stellar.expert/explorer/testnet/contract/CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS) | `6,985` bytes (`67c434cce3a60d3b2c3c3d04c20d8247855cc0978de3f2b25b403a6ac09268f0`) | **Live on Testnet (Phase 2)** |

### Shared Stellar & Base Sepolia Testnet Infrastructure
| Component | Address / Identifier |
|---|---|
| `stellar-accounts` v0.7.3 Account WASM Hash | `203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f` |
| OpenZeppelin Testnet WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| OpenZeppelin Testnet Ed25519 Verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| Verified Browser Passkey Smart Account | [`CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL`](https://stellar.expert/explorer/testnet/contract/CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL) |
| Verified Phase 1–2 Script Smart Account | [`CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY`](https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY) |
| Base Sepolia CCTP Domain `6` (Chain ID `84532`) | USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` · TokenMessengerV2 `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |

### Verified V2 Policy Lifecycle Transactions (Smart Account [`CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY`](https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY))
- **Smart Account Deploy:** [`1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122`](https://stellar.expert/explorer/testnet/tx/1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122) — Proves P-256 passkey smart-account creation with `$0.00` user XLM gas sponsorship.
- **Attach `RecipientCapPolicy` Rule (`#1`, 100 USDC cap):** [`bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e`](https://stellar.expert/explorer/testnet/tx/bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e) — Proves owner passkey attachment of `CallContract(USDC_SAC)` pinned to `DemoVault`, `max_cap = 1,000,000,000` stroops, and `valid_until = 6387084`.
- **Attach `DemoVault` Execution Rule (`#2`):** [`e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa`](https://stellar.expert/explorer/testnet/tx/e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa) — Proves paired `CallContract(DemoVault)` session rule with matching Ed25519 session signer and expiry.
- **Authorized Session Deposit (`2.00 USDC` → `DemoVault`):** [`863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10`](https://stellar.expert/explorer/testnet/tx/863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10) — Proves atomic `DemoVault::deposit` → nested `USDC_SAC::transfer` signed solely by the delegated Ed25519 session key (`contextRuleIds = [2, 1]`, `spent = 20,000,000` stroops).
- **Blocked Negative Attack — Unauthorized Recipient (`USDC::transfer`):** [`069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598`](https://stellar.expert/explorer/testnet/tx/069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598) — Proves on-chain `RecipientCapPolicy` rejection (`WrongRecipient`) leaving vault balance and `spent` unchanged.
- **Blocked Negative Attack — Token `approve()` Bypass:** [`2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326`](https://stellar.expert/explorer/testnet/tx/2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326) — Proves on-chain `RecipientCapPolicy` rejection (`InvalidFunction`) on `approve()`, blocking allowance leakage.
- **Owner Passkey Revocation — Rule `#1` (`USDC_SAC` + `RecipientCapPolicy`):** [`8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d`](https://stellar.expert/explorer/testnet/tx/8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d) — Proves owner passkey rule removal and policy cleanup (`get_config` returns `NotInstalled`).
- **Owner Passkey Revocation — Rule `#2` (`DemoVault`):** [`1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e`](https://stellar.expert/explorer/testnet/tx/1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e) — Proves complete session access teardown on-chain.

### Verified Testnet Bridge & FeeForwarder Transactions (Browser Passkey Smart Account [`CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL`](https://stellar.expert/explorer/testnet/contract/CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL))
- **Direct `VeloceRouter::bridge_usdc`** (`1.00 USDC`, `$0.00 User XLM` sponsored gas): tx [`6eb4de14ff63ec838b96999bd2aeb07926c756e1feba2e22713aaf6bfc785a3b`](https://stellar.expert/explorer/testnet/tx/6eb4de14ff63ec838b96999bd2aeb07926c756e1feba2e22713aaf6bfc785a3b) (Ledger `6433970`)
- **`FeeForwarder::forward_bridge`** (`1.00 USDC` bridge + `0.251 USDC` service fee, `$0.00 User XLM`): tx [`4d2d1767edf5e1cd8c8c04e9e3686739d123ab69996192200f5a326191e78dfc`](https://stellar.expert/explorer/testnet/tx/4d2d1767edf5e1cd8c8c04e9e3686739d123ab69996192200f5a326191e78dfc) (Ledger `6433999`)

> **Scope clarification for both transactions above:** `6eb4de14ff63ec838b96999bd2aeb07926c756e1feba2e22713aaf6bfc785a3b` and `4d2d1767edf5e1cd8c8c04e9e3686739d123ab69996192200f5a326191e78dfc` prove **Stellar-side CCTP burns, application-level USDC service fee collection, and relayer-sponsored Stellar XLM network fees (no XLM charged to the user)**—not Base Sepolia destination minting (`receiveMessage`).

---

## D. How to Run

### 1. Prerequisites
- **Node.js** `22.18.0+` (`@openzeppelin/relayer-plugin-channels@0.21.1` requires `>=22.18.0`; Next.js `16.5.3` requires `>=20.9.0`; verified on `v24.12.0`)
- **Optional (Soroban contract builds/deploys):** Rust toolchain with `wasm32v1-none` and `stellar-cli >=25.2.0` (`stellar 30.1.0` verified)

### 2. Local Quickstart
```bash
git clone https://github.com/yashannadate/veloce.git
cd veloce
cp .env.example .env.local
# Set RELAYER_FALLBACK_SECRET in .env.local to any Friendbot-funded Testnet S... key
npm ci && npm run dev
```
*(Or use `npm install && npm run dev`; on PowerShell: `Copy-Item .env.example .env.local`; `npm.cmd ci`; `npm.cmd run dev`.)*
Open `http://localhost:3000` (WebAuthn passkeys require `http://localhost` or HTTPS).

> **Testnet USDC funding:** Use the [Circle Faucet](https://faucet.circle.com/). If the faucet rejects a Soroban `C...` contract address, first fund a classic `G...` Testnet account via Friendbot and the Circle Faucet, then transfer Testnet USDC to your `C...` smart account.

### First-Run Judge Walkthrough
1. Start the app at `/` (`http://localhost:3000`, required for WebAuthn passkeys) and confirm `RELAYER_FALLBACK_SECRET` is funded via Friendbot.
2. Click **Create Wallet** (or open `/wallet`) to deploy a P-256 passkey smart account (`C...`).
3. Fund the `C...` smart account with Stellar Testnet USDC.
4. Open `/policy` to activate a spending cap, test an instant deposit on `/sessions`, or test a relayer-sponsored, user-zero-XLM bridge burn on `/transfers`.

> **Security & Testing Note:**
> - Keep `RELAYER_FALLBACK_SECRET`, `OZ_RELAYER_API_KEY`, and `VELOCE_QUOTE_SIGNING_SECRET` strictly **server-side** in `.env.local`—never prefix secret variables with `NEXT_PUBLIC_` or commit `.env.local` / `*.secret`.
> - **Offline verification** (`cargo test --offline`, `node --test`, `npm run lint`, `npm run typecheck`, `npm run build`) executes locally with zero network spend, whereas **live Testnet actions** (creating smart accounts, setting/revoking rules, session deposits, and `VeloceRouter` / `FeeForwarder` burns via `/wallet`, `/policy`, `/sessions`, `/transfers`) submit transactions to Stellar Testnet and use sponsor-funded Testnet XLM and/or Testnet USDC.

### 3. Environment Variable Reference
All network & live Testnet contract IDs are pre-populated in `.env.example`:

| Variable | Purpose |
|---|---|
| `DEMO_VAULT_CONTRACT_ID` / `NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID` | Deployed `DemoVault` (`CBEPEG6K...`) |
| `RECIPIENT_POLICY_CONTRACT_ID` / `NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID` | Deployed `RecipientCapPolicy` (`CAAXBQ4H...`) |
| `VELOCE_ROUTER_CONTRACT_ID` / `NEXT_PUBLIC_VELOCE_ROUTER_CONTRACT_ID` | Deployed `VeloceRouter` (`CA4ZJ5XQ...`) |
| `FEE_FORWARDER_CONTRACT_ID` / `NEXT_PUBLIC_FEE_FORWARDER_CONTRACT_ID` | Deployed `FeeForwarder` (`CC276IPX...`) pre-populated in `.env.example` |
| `VELOCE_FEE_COLLECTOR` / `NEXT_PUBLIC_VELOCE_FEE_COLLECTOR` | Collector address receiving application-level USDC service fees |
| `VELOCE_QUOTE_SIGNING_SECRET` | Optional HMAC-SHA256 signing key for `/api/veloce/pay`; falls back to `RELAYER_FALLBACK_SECRET`, then `OZ_RELAYER_API_KEY`, then a process-local random key. Configure the same stable secret across instances in multi-instance deployments. |
| `OZ_RELAYER_API_KEY` | Primary OpenZeppelin Channels Testnet API key |
| `OZ_SPONSOR_PUBLIC_KEYS` | Optional comma-separated sponsor `G...` / `M...` keys blocked in `{ xdr }` / `{ func, auth }` |
| `RELAYER_FALLBACK_SECRET` | Fallback `S...` key for Soroban Testnet RPC sponsoring (`OZ_MAX_RESOURCE_FEE_STROOPS=3000000000`) |

### 4. (Optional) Deploy Your Own `FeeForwarder` Instance to Testnet
```bash
stellar contract build --manifest-path contracts/fee-forwarder/Cargo.toml
stellar contract deploy \
  --wasm contracts/fee-forwarder/target/wasm32v1-none/release/fee_forwarder.wasm \
  --source-account deployer \
  --network testnet \
  -- \
  --admin "$(stellar keys address deployer)" \
  --usdc_token CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA \
  --fee_collector "$(stellar keys address deployer)" \
  --veloce_router CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3
```
Note: `.env.example` already pre-populates the live Testnet `FeeForwarder` ID (`CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS`). If you deploy your own instance, update `NEXT_PUBLIC_FEE_FORWARDER_CONTRACT_ID` and `FEE_FORWARDER_CONTRACT_ID` in `.env.local` to the returned `C...` ID.

---

## E. Contract & Test Verification

| Suite / Check | Command | Latest Observed Result |
|---|---|---|
| `DemoVault` Rust tests | `cargo test --offline --manifest-path contracts/demo-vault/Cargo.toml` | **10 passed; 0 failed** |
| `RecipientCapPolicy` Rust tests | `cargo test --offline --manifest-path contracts/recipient-policy/Cargo.toml` | **14 passed; 0 failed** |
| `VeloceRouter` Rust tests | `cargo test --offline --manifest-path contracts/veloce-router/Cargo.toml` | **13 passed; 0 failed** |
| `FeeForwarder` Rust tests | `cargo test --offline --manifest-path contracts/fee-forwarder/Cargo.toml` | **9 passed; 0 failed** |
| `FeeForwarder` Clippy | `cargo clippy --offline --manifest-path contracts/fee-forwarder/Cargo.toml --all-targets -- -D warnings` | **Passed (`0` warnings)** |
| Node Unit & Integration Suites | `node --test tests/veloce-router.test.mjs tests/phase2-3-pay-stealth.test.mjs` | **44 passed; 0 failed** (`40` router/relay/intent/auth/admission + `4` quote/pay/stealth tests) |
| ESLint & TypeScript | `npm run lint && npm run typecheck` | **Passed (exit `0`)** |
| Next.js Production Build | `npm run build -- --webpack` | **Passed (exit `0`)** |

**Verified commit:** `8b21f0a` on branch `main` — December 25, 2026.

---

## F. Honesty & Scope Disclosure

| Area | Status | Notes |
|---|---|---|
| `DemoVault` & `RecipientCapPolicy` (V2) | **Live Testnet-verified** | Frozen WASMs deployed (`CBEPEG6K...`, `CAAXBQ4H...`), passkey & session rules verified on Testnet |
| `VeloceRouter` (Phase 1) | **Live Testnet contract & burn transaction verified** | Deployed at `CA4ZJ5XQ...` with live Testnet `bridge_usdc` burn tx `6eb4de14...` (Ledger `6433970`, `$0.00 User XLM`); Base Sepolia Circle attestation lookup & destination `receiveMessage` minting remain separate cross-chain steps |
| `FeeForwarder` & `/api/veloce/pay` (Phase 2) | **Live Testnet contract & forwarder transaction verified** | Stellar-side atomic USDC application-fee collector and CCTP bridge forwarder, deployed at `CC276IPX...`, with live Testnet `forward_bridge` tx `4d2d1767...` (Ledger `6433999`); relayer paid the Stellar XLM network fee (the user was charged `$0.00` XLM); attestation retrieval and Base Sepolia minting remain separate asynchronous steps, and `@veloce/stellar` is not published as an external npm package |
| Client-Side Stealth Address Derivation & Inbox (Phase 3) | **Integrated in UI & exercised alongside live Stellar Testnet burns** | Client-side SECP256k1 stealth address/key derivation using an ERC-5564-inspired scheme with 1-byte view tags and a custom `st:base:` meta-address (`src/lib/stealth.ts`); announcements are publicly retrievable off-chain through `/api/veloce/session` and are not emitted by an on-chain ERC5564Announcer. Fresh addresses reduce direct address linkability but do not guarantee anonymity; Stellar sender, amount, and timing remain public on-chain. Base Sepolia `receiveMessage` destination minting remains unexecuted |
| Relay & OZ Channels Security | **Local validation hardened; remote OZ server rules unverified** | `src/lib/relaySecurity.ts` blocks empty/SourceAccount/unsigned-XDR/muxed sponsor aliases; public rate limits are in-memory per instance |
| Fiat Anchor Partners (`SEP-24` / `SEP-45`) | **Live discovery (`stellar.toml`) + sandbox preview** | Live endpoint health check verified; fiat card KYC/settlement execution remains preview-only |

**Fee quote trust boundary:** `GET /api/veloce/pay` creates an HMAC-SHA256 signature over quote fields; `POST` validates that signature, expiry, configured contract/collector, amount consistency, the exact invocation/auth-tree shape, and pinned smart-account WASM before relay submission. The API checks authorization structure, while Soroban enforces the smart-account authorization during execution. The HMAC is not passed to Soroban: `FeeForwarder` does not verify it or enforce the quote's service-fee formula; on-chain it enforces sender authorization, quote expiry, positive fee, destination/amount/finality constraints, and atomic transfers/burn. The signed `quoteId` is not consumed on-chain, so a valid unexpired quote is not single-use. Optional `intentId` deduplication uses local process/store state and is not distributed replay protection.

---

## G. Useful Links
- **GitHub Repository:** https://github.com/yashannadate/veloce
- **Deployed `FeeForwarder` (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS
- **Deployed `VeloceRouter` (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3
- **Verified Direct `VeloceRouter::bridge_usdc` Burn Tx (`1.00 USDC`, Ledger `6433970`):** https://stellar.expert/explorer/testnet/tx/6eb4de14ff63ec838b96999bd2aeb07926c756e1feba2e22713aaf6bfc785a3b
- **Verified `FeeForwarder::forward_bridge` Tx (`1.00 USDC` + `0.251 USDC` fee, Ledger `6433999`):** https://stellar.expert/explorer/testnet/tx/4d2d1767edf5e1cd8c8c04e9e3686739d123ab69996192200f5a326191e78dfc
- **Deployed `DemoVault` (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4
- **Deployed `RecipientCapPolicy` (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH
- **Testnet USDC SAC (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA

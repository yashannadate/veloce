# Veloce

[![Veloce CI](https://github.com/yashannadate/veloce/actions/workflows/ci.yml/badge.svg)](https://github.com/yashannadate/veloce/actions/workflows/ci.yml)

**Non-Custodial WebAuthn Passkey Smart Accounts on Stellar (`$0.00 User XLM`), On-Chain Spending Guardrails, Protected Vaults, Bidirectional `USDC <-> XLM` Stellar DEX Swaps, Multi-Chain Circle CCTP USDC Rails with Auto-Settled Base Sepolia Delivery, and Extension-Free Stealth Claiming.**

Built for **Stellar Hacks: Full Orbit - 2026**.

---

## A. Project Overview & Problem Solved

**Veloce** (`@veloce/stellar` | `<VeloceModal />`, implemented locally in `src/sdk/`) is a consumer-grade, non-custodial Stellar smart wallet and cross-chain USDC payments application built on Next.js 16, React 19, Soroban smart contracts, and the Astryx Design System.

### Problems Solved
1. **Seed Phrase & XLM Gas Onboarding Friction:** Everyday users often hold stablecoins without native XLM and abandon apps that require 12-word recovery phrases or browser wallet extensions. Veloce replaces seed phrases with hardware-backed WebAuthn P-256 passkeys and sponsors Stellar network gas (`$0.00 User XLM`) through a hardened relayer, while also providing live native XLM visibility, instant Testnet USDC (`$25`) & XLM (`25`) faucets, gasless USDC/XLM sends, and bidirectional `USDC <-> XLM` Stellar DEX swaps.
2. **All-or-Nothing Wallet Exposure:** Storing savings alongside everyday spending balances and granting open token `approve()` allowances exposes user funds. Veloce separates **Spendable Wallet USDC** from an isolated **Protected Vault** (`DemoVault`) and governs transfers via fail-closed on-chain **Spending Limits** (`RecipientCapPolicy`).
3. **Manual Multi-Step Cross-Chain Settlement & Address Linkability:** Bridging typically leaves users hunting for attestations, paying gas on destination chains, or exposing static `0x...` addresses across every payment. Veloce integrates multi-chain Circle CCTP domain routing (`Base Sepolia`, `Ethereum Sepolia`, `Arbitrum Sepolia`, `OP Sepolia`, `Polygon Amoy`) with automatic server-side Base Sepolia settlement (`/api/veloce/settle-base`), optional one-time stealth delivery (`Private Stealth Delivery`), and gasless EIP-3009 claiming (`/api/veloce/claim-stealth`).

---

## B. Consumer Application Routes & User Workflow

| Route | Title | Core Capabilities |
|---|---|---|
| `/` | **Overview** | Interactive product showcase, layered hero preview, multi-chain & `USDC <-> XLM` feature overview, and use-case walkthrough. |
| `/wallet` | **Wallet & Vault** | Persistent biometric passkey sign-in/sign-out (`localStorage` + WebAuthn), self-refilling `$25` Testnet USDC and `25` Testnet XLM faucets (`/api/veloce/faucet`), live **Spendable Wallet USDC** + **Vault Balance** + **Native XLM Balance**, clean bidirectional **Swap USDC & XLM** modal (`USDC -> XLM` / `XLM -> USDC` via Stellar DEX `/api/veloce/swap-xlm` with `$0.00 User XLM` gas), gasless **Send** (`USDC` or `XLM` toggle to any Stellar `G...`/`C...`/`M...` address), and bidirectional **Protected Vault** (`Deposit` & `Withdraw` strictly in USDC). |
| `/policy` | **Spending Limits** | Single-prompt daily USDC spending caps and approved-contact allowlists enforced fail-closed via `RecipientCapPolicy`, with progress tracking and instant 1-tap pause controls. |
| `/transfers` | **Send & Receive** | Multi-chain Circle CCTP **Destination Network** selector (`Base Sepolia` Domain `6` default, `Ethereum Sepolia` `0`, `Arbitrum Sepolia` `3`, `OP Sepolia` `2`, `Polygon Amoy` `7`), automatic server-side Base Sepolia settlement (`/api/veloce/settle-base`), optional USDC service-fee forwarding (`FeeForwarder`), optional **Private Stealth Delivery** (default `false`), and **Receive Privately** automatic scanning + 1-tap EIP-3009 claiming (`/api/veloce/claim-stealth`) with dynamic explorer links (`BaseScan`, `Etherscan`, `Arbiscan`, `OP Etherscan`, `PolygonScan`). |
| `/activity` | **Activity** | Timestamped consumer transaction history persisted per smart account (`localStorage` + `/api/veloce/session`), category filters (`All`, `Sent`, `Received`, `Vault`, `Limits`), sorting (`Newest`, `Oldest`, `Highest`, `Lowest`), `BaseScan` / `Explorer` receipt links, and collapsible Network Verification Tools (Circle Iris V2 attestation lookup & Stellar Anchor `stellar.toml` discovery). |
| `/how-it-works` | **How It Works** | Interactive 4-step system architecture walkthrough, complete capability directory, and live on-chain security firewall sandbox. |

---

## C. Architecture & Security Model

```mermaid
flowchart LR
    User["Owner Passkey (WebAuthn P-256)"] -->|"CEI Checks + Passkey / Session Auth"| App["Veloce App (/wallet, /policy, /transfers, /activity, /how-it-works)"]
    App -->|"{ func, auth, intentId }"| Relay["Hardened Relayer (/api/veloce/relay)"]
    App -->|"{ func, auth, quote, intentId }"| Pay["FeeForwarder Pay API (/api/veloce/pay)"]
    App <-->|"Bidirectional USDC <-> XLM SDEX"| Swap["Swap API (/api/veloce/swap-xlm)"]
    App <-->|"USDC ($25) & XLM (25) Faucet"| Faucet["Testnet Faucet (/api/veloce/faucet)"]
    App <-->|"Auto-Settle & EIP-3009 Claim"| EvmRails["Base Sepolia Rails (/api/veloce/settle-base, /api/veloce/claim-stealth)"]
    App <-->|"Public Metadata Only"| StealthAPI["Stealth & Session API (/api/veloce/stealth-announcements, /api/veloce/session)"]
    Relay -->|"OZ Channels / Fallback Sponsor"| Account["Smart Account (C..., stellar-accounts v0.7.3)"]
    Account -->|"RecipientCapPolicy::enforce"| Policy["RecipientCapPolicy (CAAXBQ4H...)"]
    Account -->|"deposit / withdraw"| Vault["DemoVault (CBEPEG6K...)"]
    Account -->|"bridge_usdc"| Router["VeloceRouter (CA4ZJ5XQ...)"]
    Pay -->|"forward_bridge"| Forwarder["FeeForwarder (CC276IPX...)"]
    Forwarder --> Router
    Router -->|"approve + deposit_for_burn"| CCTP["Circle TokenMessengerMinter (Domain 27)"]
```

### API Endpoints & Security Architecture
Every critical flow follows **Checks-Effects-Interactions (CEI)** discipline across both client actions and server routes:
- **Client CEI Guards (`src/components/VeloceProvider.tsx` & page forms):** Validate positive finite amounts (`amount > 0`, 7-decimal Stellar / 6-decimal EVM precision, `amount <= availableBalance`), verify strict address formats (`0x...`, `G...`, `C...`, `M...`), and enforce per-action mutexes (`busyActionRef`) before prompting WebAuthn or submitting RPC calls. Confirmed balance updates, activity log entries, and 4-second floating toasts trigger strictly after verified on-chain `SUCCESS`, with loading state always reset inside `finally {}`.
- **`/api/veloce/relay` (`src/lib/relaySecurity.ts` & `src/lib/relayAdmission.ts`):** Rejects empty `auth`, `SorobanCredentials::SourceAccount` in `{ func, auth }`, unsigned `{ xdr }`, `FeeBumpTransaction` envelopes, sponsor `G...`/`M...` addresses (`OZ_SPONSOR_PUBLIC_KEYS` / `RELAYER_FALLBACK_SECRET`), unpinned contracts, `> 64 KB` payloads, burst traffic, and daily sponsor cap overruns. Restricts `NATIVE_XLM_SAC` (`CDLZFC3...`) strictly to `transfer` while preserving all sponsor protections, and restricts `VeloceRouter` strictly to `bridge_usdc` with verified nested `USDC_SAC::transfer`.
- **`/api/veloce/pay` (`src/lib/payRouteHandler.ts` & `src/lib/feeForwarder.ts`):** Issues HMAC-SHA256-signed USDC service-fee quotes (`GET`) and validates signature, expiry (`120` ledgers), configured collector/router addresses, invocation tree, and pinned smart-account WASM before forwarding `FeeForwarder::forward_bridge` (`POST`).
- **`/api/veloce/faucet` (`src/app/api/veloce/faucet/route.ts`):** Disburses `25.00` Testnet USDC (`USDC_SAC::transfer`) or `25.00` Testnet XLM (`NATIVE_XLM_SAC::transfer`) to a valid `C...` smart account, automatically bootstrapping the server sponsor via Friendbot and Horizon `pathPaymentStrictReceive` when needed (1-minute per-asset per-address cooldown).
- **`/api/veloce/swap-xlm` (`src/lib/swapXlm.ts`):** Quotes live Horizon Testnet SDEX `USDC <-> XLM` rates (`GET /paths/strict-send`), prepares a dedicated non-sponsor escrow account (`POST action="prepare"`), verifies the Soroban SAC deposit (`NATIVE_XLM_SAC::transfer` or `USDC_SAC::transfer`) via RPC (`POST action="settle"`), blocks replays with `claimXlmSwapTx` in `src/lib/db.ts`, executes Horizon `Operation.pathPaymentStrictSend`, and transfers exact DEX proceeds back to the user's `C...` smart account (`$0.00 User XLM` gas). Underlying swap session provisioning (`veloce-swap-usdc` / `veloce-swap-xlm` context rules) is handled seamlessly behind the scenes without extra swap-dialog UI clutter.
- **`/api/veloce/settle-base` (`src/lib/settleBase.ts`):** Calls `MessageTransmitter::receiveMessage` (CCTP V1 `0x7865fAfC...` or V2 `0xE737e5cE...`) on Base Sepolia using `BASE_SEPOLIA_RELAYER_KEY` and returns `{ ok: true, txHash }`.
- **`/api/veloce/claim-stealth` (`src/lib/claimStealth.ts`):** Executes EIP-3009 `transferWithAuthorization` against Base Sepolia USDC (`0x036CbD53...`) from the one-time stealth address directly to the recipient's main `0x...` wallet with zero ETH gas or browser wallet extensions needed.
- **`/api/veloce/stealth-announcements` & `/api/veloce/session` (`src/lib/sessionRouteHandler.ts` & `src/lib/db.ts`):** Serve Circle Iris V2 attestation lookup (`?action=cctp`), Stellar Anchor `stellar.toml` discovery (`?action=sep-toml`), public session activity, and `GET`/`POST`/`PATCH` stealth announcement queries filtered by `recipientMainAddress`. Server validation (`assertNoSecretMaterial`) strictly blocks private or ephemeral secret keys from server persistence; client secp256k1 stealth key bundles stay strictly in browser `localStorage`.

---

## D. Live Stellar Testnet Contract IDs & Environment Variables

### Deployed Testnet Contracts & Tokens

- **Deployer / Admin:** `GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN`
- **USDC SAC (7 decimals):** [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)
- **Native XLM SAC (7 decimals):** [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)
- **Circle `TokenMessengerMinter` (Stellar CCTP Domain `27`):** [`CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`](https://stellar.expert/explorer/testnet/contract/CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP)

| Contract | Testnet Contract ID | Details | Status |
|---|---|---|---|
| `DemoVault` (`demo_vault.wasm`) | [`CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`](https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4) | `5,488` bytes (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) | **Live on Testnet (Frozen v2)** |
| `RecipientCapPolicy` (`recipient_policy.wasm`) | [`CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`](https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH) | `13,397` bytes (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) | **Live on Testnet (Frozen v2)** |
| `VeloceRouter` (`veloce_router.wasm`) | [`CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3`](https://stellar.expert/explorer/testnet/contract/CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3) | `6,745` bytes (`fafe84852c17d1d0d20765794f7f82fd18c120117a5334a2340a10a37f4f0902`) | **Live on Testnet (Phase 1)** |
| `FeeForwarder` (`fee_forwarder.wasm`) | [`CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS`](https://stellar.expert/explorer/testnet/contract/CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS) | `6,985` bytes (`67c434cce3a60d3b2c3c3d04c20d8247855cc0978de3f2b25b403a6ac09268f0`) | **Live on Testnet (Phase 2)** |

### Shared Smart Account & Circle CCTP Infrastructure
| Component | Address / Identifier |
|---|---|
| `stellar-accounts` v0.7.3 Account WASM Hash | `203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f` |
| OpenZeppelin Testnet WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| OpenZeppelin Testnet Ed25519 Verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| Base Sepolia (Domain `6`, Chain ID `84532`) | USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` · MessageTransmitterV2 `0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275` |
| Ethereum Sepolia (Domain `0`, Chain ID `11155111`) | USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` · TokenMessengerV2 `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |
| Arbitrum Sepolia (Domain `3`, Chain ID `421614`) | USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` · TokenMessengerV2 `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |
| OP Sepolia (Domain `2`, Chain ID `11155420`) | USDC `0x5fd84259d66Cd46123540766Be93DFE6D43130D7` · TokenMessengerV2 `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |
| Polygon Amoy (Domain `7`, Chain ID `80002`) | USDC `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582` · TokenMessengerV2 `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |

### Environment Variables (`.env.example` / `.env.local`)

| Variable | Purpose |
|---|---|
| `DEMO_VAULT_CONTRACT_ID` / `NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID` | Deployed `DemoVault` (`CBEPEG6K...`) |
| `RECIPIENT_POLICY_CONTRACT_ID` / `NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID` | Deployed `RecipientCapPolicy` (`CAAXBQ4H...`) |
| `VELOCE_ROUTER_CONTRACT_ID` / `NEXT_PUBLIC_VELOCE_ROUTER_CONTRACT_ID` | Deployed `VeloceRouter` (`CA4ZJ5XQ...`) |
| `FEE_FORWARDER_CONTRACT_ID` / `NEXT_PUBLIC_FEE_FORWARDER_CONTRACT_ID` | Deployed `FeeForwarder` (`CC276IPX...`) |
| `NEXT_PUBLIC_NATIVE_XLM_SAC_ID` | Native XLM SAC (`CDLZFC3S...`) used for balance reads, gasless sends, faucet, and `USDC <-> XLM` swaps |
| `NEXT_PUBLIC_USDC_SAC_ID` / `USDC_SAC_ID` | Testnet USDC SAC (`CBIELTK6...`) |
| `VELOCE_FEE_COLLECTOR` / `NEXT_PUBLIC_VELOCE_FEE_COLLECTOR` | Address receiving optional application-level USDC service fees |
| `VELOCE_QUOTE_SIGNING_SECRET` | Optional server-side HMAC-SHA256 key for `/api/veloce/pay` quotes |
| `OZ_RELAYER_API_KEY` | Primary OpenZeppelin Channels Testnet API key |
| `OZ_SPONSOR_PUBLIC_KEYS` | Optional comma-separated sponsor `G...`/`M...` keys blocked in relay payloads |
| `RELAYER_FALLBACK_SECRET` | Server-side Stellar Testnet `S...` secret used for fallback gas sponsorship, `/api/veloce/faucet`, and `/api/veloce/swap-xlm` (`OZ_MAX_RESOURCE_FEE_STROOPS=3000000000`) |
| `BASE_SEPOLIA_RELAYER_KEY` | Server-side Base Sepolia `0x...` private key (funded with Base Sepolia ETH) enabling automatic `receiveMessage` delivery (`/api/veloce/settle-base`) and gasless EIP-3009 stealth claiming (`/api/veloce/claim-stealth`) |

Never expose `RELAYER_FALLBACK_SECRET`, `OZ_RELAYER_API_KEY`, `VELOCE_QUOTE_SIGNING_SECRET`, or `BASE_SEPOLIA_RELAYER_KEY` via `NEXT_PUBLIC_*` or commit `.env.local`.

---

## E. Local Quickstart & Verification

### 1. Prerequisites
- **Node.js** `22.18.0+` (verified on `v24.12.0`)
- **Optional (Soroban contract builds):** Rust `wasm32v1-none` and `stellar-cli >=25.2.0`

### 2. Setup & Run
```bash
git clone https://github.com/yashannadate/veloce.git
cd veloce
cp .env.example .env.local
# Populate RELAYER_FALLBACK_SECRET (Testnet S... key) and BASE_SEPOLIA_RELAYER_KEY (funded Base Sepolia 0x... key) in .env.local
npm ci && npm run dev
```
Open `http://localhost:3000` (WebAuthn passkeys require `http://localhost` or HTTPS).

### 3. Latest Verification Status
All TypeScript, lint, unit/integration suites, and Next.js production builds pass with exit code `0`:

| Check | Command | Observed Result |
|---|---|---|
| TypeScript Check | `npm run typecheck` | **Passed (`0` errors)** |
| ESLint Check | `npm run lint` | **Passed (`0` errors, `0` warnings)** |
| Phase 0 Relay & Swap Security Suite | `npx tsx --test tests/phase0-relay-cctp.test.ts` | **17 passed; 0 failed** |
| Router, Pay, XLM & Stealth Suites | `node --test tests/veloce-router.test.mjs tests/phase2-3-pay-stealth.test.mjs` | **50 passed; 0 failed** |
| Next.js Production Build | `npm run build` | **Passed (exit `0`, 18 routes compiled)** |
| Rust Contract Suites (`contracts/*`) | `cargo test --offline` (`demo-vault`, `recipient-policy`, `veloce-router`, `fee-forwarder`) | **46 passed; 0 failed** (contracts unmodified) |

---

## F. Honest Scope Disclosure

- **Stellar Testnet Execution:** Smart account deployment, `RecipientCapPolicy` guardrails, `DemoVault` deposits/withdrawals, `$25 USDC` & `25 XLM` faucet disbursements, Horizon SDEX `USDC <-> XLM` swaps, gasless USDC/XLM transfers, and `VeloceRouter` / `FeeForwarder` CCTP burns execute against live Stellar Testnet contracts (`$0.00 User XLM` sponsored).
- **Multi-Chain CCTP Coverage:** The `/transfers` Destination Network selector and Circle attestation tools expose Domains `6` (Base Sepolia), `0` (Ethereum Sepolia), `3` (Arbitrum Sepolia), `2` (OP Sepolia), and `7` (Polygon Amoy) with dynamic explorer URLs. Live on-chain execution via the currently deployed `VeloceRouter` contract targets **Base Sepolia (Domain 6)**, where server-side `/api/veloce/settle-base` and `/api/veloce/claim-stealth` run automatically when `BASE_SEPOLIA_RELAYER_KEY` is configured and funded with Base Sepolia ETH.
- **Stealth Privacy Model:** One-time `0x...` stealth addresses (`Private Stealth Delivery`) reduce destination address linkability; public Stellar sender/amount transactions and `/api/veloce/stealth-announcements` routing metadata remain public, while private secp256k1 stealth keys remain strictly inside browser `localStorage` and are blocked from server storage by `assertNoSecretMaterial`.
- **Fiat Anchor Partners:** `SEP-45` / `SEP-24` checks perform live `stellar.toml` discovery (`/api/veloce/session?action=sep-toml`); fiat card KYC/settlement remains preview-only.

---

## G. Useful Links
- **GitHub Repository:** https://github.com/yashannadate/veloce
- **Deployed `DemoVault`:** https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4
- **Deployed `RecipientCapPolicy`:** https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH
- **Deployed `VeloceRouter`:** https://stellar.expert/explorer/testnet/contract/CA4ZJ5XQMK3JXCOM2UNK6HTUHADHIZBAYTYJUDN4YA24V2KYRGOH33M3
- **Deployed `FeeForwarder`:** https://stellar.expert/explorer/testnet/contract/CC276IPXWBCKI3VNJAYYOH75BJDYD3OMZ7B3DMD32SYIBF2Y7QAL6SXS
- **Verified `VeloceRouter::bridge_usdc` Tx (Ledger `6433970`):** https://stellar.expert/explorer/testnet/tx/6eb4de14ff63ec838b96999bd2aeb07926c756e1feba2e22713aaf6bfc785a3b
- **Verified `FeeForwarder::forward_bridge` Tx (Ledger `6433999`):** https://stellar.expert/explorer/testnet/tx/4d2d1767edf5e1cd8c8c04e9e3686739d123ab69996192200f5a326191e78dfc

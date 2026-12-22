# Veloce

**Passkey-controlled Stellar Smart Accounts with Recipient-Locked, Capped, Expiring Session Policies on Soroban.**

Built for **Stellar Hacks: Full Orbit — 2026 Year in Review Hackathon**.

---

## A. Project Overview

### What Veloce Does & Target Audience
**Veloce** is a unified Stellar deposit & action orchestration workspace and drop-in checkout SDK (`<VeloceModal />` | `@veloce/stellar`) built for **Stellar dApp developers and Web2/Web3 users**—combining `0 User XLM` WebAuthn passkey smart accounts (`C...`), multi-rail funding discovery (`CCTP V2` + Stellar `stellar.toml` anchors), and custom on-chain `RecipientCapPolicy` spending guardrails.

On-chain, users create a non-custodial Soroban smart account (`C...`) secured by a browser WebAuthn passkey (`secp256r1` P-256) and delegate tightly scoped, temporary execution authority to a browser Ed25519 session signer without ever exposing custody or unrestricted token approvals.

### The Problem It Solves
Traditional delegated execution and smart-wallet sessions often rely on broad token `approve()` allowances or unrestricted session keys. If a session signer or automation agent is compromised, attackers can drain funds to arbitrary recipients, call `approve`/`transfer_from` to persist access, or execute indefinitely.

### Who It Is Designed For
- **Stellar dApp builders** embedding biometric passkey wallets and policy-bounded session deposits (`<VeloceModal />` / `src/sdk/smartAccount.ts`).
- **Everyday Web2/Web3 users** onboarding with Face ID / Touch ID and gasless execution (`0 User XLM` fee sponsorship) instead of seed phrases.
- **Automated vaults, recurring deposits, and AI/session executors** requiring strict on-chain guarantees on *where* funds can go, *how much* can move cumulatively, and *when* authority expires.

### How the Architecture Works
1. **Passkey Smart Account (`C...`)**: The user creates or signs in to a WebAuthn P-256 smart account built on OpenZeppelin `stellar-accounts` (`v0.7.3`).
2. **Dual-Rule Spending Policy**: With one owner passkey approval, Veloce attaches two synchronized context rules bounded by `expiry_ledger`:
   - **`CallContract(USDC_SAC)`** enforced by **`RecipientCapPolicy`**, allowing **only** `transfer(from, to, amount)` where `from == smart_account`, `to == demo_vault`, `amount > 0`, `ledger < expiry_ledger`, and `spent + amount <= max_cap`.
   - **`CallContract(DemoVault)`** allowing the delegated Ed25519 session signer to invoke atomic `DemoVault::deposit(smart_account, amount)`.
3. **Gasless Relayer (`/api/veloce/relay`)**: Validates `{ func, auth }` and `{ xdr }` payloads against a strict host-function/WASM allowlist and elevated `3,000,000,000` stroops (`300 XLM`) `__check_auth` resource-fee cap, submitting via OpenZeppelin Channels Testnet (`OZ_RELAYER_API_KEY`) or automatic Soroban Testnet RPC fallback (`RELAYER_FALLBACK_SECRET`).
4. **Live Multi-Rail Discovery (`/api/veloce/session`)**: Performs live Circle Iris V2 burn attestation lookups (`GET ?action=cctp`) across EVM testnets and live Stellar anchor `stellar.toml` discovery (`GET ?action=sep-toml`).
5. **Instant Owner Revocation**: The owner passkey can revoke active session rules on-chain anytime via `revokeExecutorRule()`, uninstalling `RecipientCapPolicy` and clearing cumulative spend state.

### Key Differentiators
- **Recipient-locked & function-whitelisted policy (`RecipientCapPolicy`):** Explicitly rejects `approve`, `transfer_from`, `burn`, external recipients, wrong token contracts, and wildcard `Default` context rules.
- **Zero-prompt instant deposits + live security checks:** Delegated Ed25519 sessions execute deposits atomically without biometric popups, while live negative proofs confirm `RecipientCapPolicy` rejects unauthorized transfers and approval bypasses on-chain.
- **Auto-synced non-custodial UX:** Background visibility-aware polling refreshes `USDC_SAC`, `DemoVault`, `ContextRule`, and `RecipientCapPolicy::get_config` state automatically after every transaction.

---

## B. Architecture & App Walkthrough

```mermaid
flowchart LR
    UI["Next.js App & <VeloceModal /> (/, /wallet, /transfers, /policy, /sessions, /how-it-works)"] --> Provider["VeloceProvider (6s Auto-Sync + Action Lifecycle)"]
    Provider --> SDK["src/sdk/smartAccount.ts + smart-account-kit v0.11.1"]
    Provider --> Discovery["GET /api/veloce/session (CCTP V2 + Anchor stellar.toml)"]
    SDK -->|"POST { func, auth } or { xdr }"| Relay["POST /api/veloce/relay (300 XLM Fee Cap)"]
    Relay -->|"Primary (OZ_RELAYER_API_KEY)"| OZ["OpenZeppelin Channels Testnet"]
    Relay -->|"Fallback (RELAYER_FALLBACK_SECRET)"| RPC["Soroban Testnet RPC"]
    OZ --> Account["Smart Account (C..., stellar-accounts v0.7.3)"]
    RPC --> Account
    Account -->|"__check_auth -> PolicyClient::enforce"| Policy["RecipientCapPolicy (contracts/recipient-policy)"]
    Account -->|"USDC transfer(account, vault, amount)"| USDC["USDC SAC (CBIELTK...)"]
    Account -->|"deposit / withdraw"| Vault["DemoVault (contracts/demo-vault)"]
    Vault -->|"token::Client::transfer"| USDC
```

### Application Routes & Drop-In Modal
| Route / Component | Purpose & Implemented Capabilities |
|---|---|
| `/` (`src/app/page.tsx`) | Turnkey/Privy-style landing page with animated Hero product collage, live smart-account/vault iPhone preview, 4-screen interactive showcase, workspace directory, Use Cases bento grid, and matte-black footer. |
| `/wallet` (`src/app/wallet/page.tsx`) | **Passkey Wallet & Protected Vault**: Create or sign in to a WebAuthn smart account, view combined & split USDC balances, trigger passkey-signed **Direct Owner Withdrawals**, expand **Advanced Account & Storage Tools** (public smart-account inspector + vault storage renewal), and inspect **Recent Wallet Activity** receipts. |
| `/transfers` (`src/app/transfers/page.tsx`) | **Cross-Chain Bridge & Fiat On-Ramp Discovery**: Live Circle Iris V2 burn attestation lookup across Base Sepolia, Arbitrum Sepolia, Ethereum Sepolia, and Polygon Amoy (`GET /api/veloce/session?action=cctp`), plus **Stellar Anchor Discovery** (`GET /api/veloce/session?action=sep-toml`) with sandbox route output preview. |
| `/policy` (`src/app/policy/page.tsx`) | **Spending Limits & Rules**: Live cumulative allowance meter, expiration countdown, custom cap/duration setup form (`Sign & Activate Spending Policy`), and conditional **Instant Owner Kill-Switch** (`Revoke All Session Access`). |
| `/sessions` (`src/app/sessions/page.tsx`) | **Instant Deposits & Security Checks**: 1-click atomic `DemoVault::deposit` signed only by the browser's Ed25519 session key (0 passkey prompts), **Advanced Session Controls** (key rotation), and live negative simulations (**Test Unauthorized Recipient** & **Test Token Approval Bypass**). |
| `/how-it-works` (`src/app/how-it-works/page.tsx`) | Interactive 4-step transaction lifecycle walkthrough and simulated "Try the Security Firewall" sandbox for new users and judges. *(Legacy `/activity` redirects cleanly to `/wallet#activity`.)* |
| `<VeloceModal />` (`src/sdk/VeloceModal.tsx`) | Drop-in React checkout modal launched from **Get started**, embedding Wallet & Policy setup, Cross-Chain attestation lookup, Anchor discovery, and direct workspace navigation links. |

---

## C. Judge Quickstart

### 1. Prerequisites
- **Node.js** `18+` (verified with `v24.12.0` and `npm 11.6.2`)
- Modern browser with WebAuthn passkey support on `http://localhost:3000` (or HTTPS)
- **Optional (only if compiling Soroban contracts):** Rust `1.93.1+` (`wasm32v1-none`) & `stellar-cli >=25.2.0`

### 2. Local Setup & Run
```bash
git clone https://github.com/yashannadate/veloce.git
cd veloce
cp .env.example .env.local
# PowerShell: Copy-Item .env.example .env.local
```
Open `.env.local` and set `RELAYER_FALLBACK_SECRET` to any Friendbot-funded Stellar Testnet `S...` secret key (`OZ_MAX_RESOURCE_FEE_STROOPS=3000000000` is pre-configured in `.env.example` so smart-account deploys and dual-rule installations succeed out of the box):
```bash
npm install
npm run dev
```
- Open the app at `http://localhost:3000`.
- Verify relayer readiness at `GET http://localhost:3000/api/veloce/relay`.

### 3. Build & Verification Commands
```bash
npm run lint
npm run typecheck
npm run build
```

---

## D. Stellar Testnet Deployment & Verified Proofs

### Deployed Testnet Contracts (Hardened v2 — Live on Stellar Testnet)
- **Deployer & `DemoVault` Admin:** `GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN`
- **USDC SAC:** [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)

| Component | Contract ID | Optimized Size & WASM SHA-256 Hash | Verified Testnet Transactions |
|---|---|---|---|
| `DemoVault` (`demo_vault.wasm`) | [`CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`](https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4) | 5,488 bytes (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) | Deploy: [`a67930a8...`](https://stellar.expert/explorer/testnet/tx/a67930a8049f065652b487f095fdd6491a03740dec73c0bf9b3fe9395ef0cdfb) · Init: [`98ec8338...`](https://stellar.expert/explorer/testnet/tx/98ec8338a73d48591f1e1e07949cb364a3daddcaa8a243806328038f3d02beec) · TTL Bump: [`3bf5b04e...`](https://stellar.expert/explorer/testnet/tx/3bf5b04ea25138571c744d4d34cb89f7839ac801e71fb0e63917ca165626a0bd) |
| `RecipientCapPolicy` (`recipient_policy.wasm`) | [`CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`](https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH) | 13,397 bytes (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) | Upload: [`e85c07b5...`](https://stellar.expert/explorer/testnet/tx/e85c07b5cf49713ca6e41b53ff8f6be59fafaba90bccfc768bb56865e0d655c0) · Deploy: [`3e4bb9b0...`](https://stellar.expert/explorer/testnet/tx/3e4bb9b0b5b168fe19a87d1166f6faf9245899ccdad72ce01380c80f12c45350) |

### Verified Browser Passkey Smart Account (`CBHBX...53BL`)
- **Smart Account (`C...`):** [`CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL`](https://stellar.expert/explorer/testnet/contract/CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL)
- **Verified Testnet Transactions:**
  - [`1da458ef54599a25079f80fac619c22dd46d51920126bcd4ca20aed66e7443fd`](https://stellar.expert/explorer/testnet/tx/1da458ef54599a25079f80fac619c22dd46d51920126bcd4ca20aed66e7443fd)
  - [`e241eb66b9b0a3bb3b72f0cce700c10a809b25f0534718c56cc1d7d52fab1e2c`](https://stellar.expert/explorer/testnet/tx/e241eb66b9b0a3bb3b72f0cce700c10a809b25f0534718c56cc1d7d52fab1e2c)

### Verified End-to-End Testnet Lifecycle (`CDZVZSUALL...RIKVY`)
Executed end-to-end across Phase 1 ([`scripts/verify-smart-account-policy.ts`](scripts/verify-smart-account-policy.ts)) and Phase 2 ([`scripts/testnet-session-enforcement.ts`](scripts/testnet-session-enforcement.ts)) against the deployed v2 contracts:
- **Smart Account (`C...`):** [`CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY`](https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY)

| # | Lifecycle Step | Verified On-Chain Status & Effect | Testnet Transaction Link |
|---|---|---|---|
| 1 | Smart Account Deploy (`stellar-accounts` v0.7.3) | **SUCCESS** — Deployed smart account `CDZVZSUALL...` with P-256 signer | [`1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122`](https://stellar.expert/explorer/testnet/tx/1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122) |
| 2 | Install USDC `RecipientCapPolicy` Rule (`#1`, `100 USDC` cap) | **SUCCESS** — Attached `CallContract(USDC_SAC)` rule (`veloce-usdc-cap`, `valid_until: 6387084`, `max_cap = 1000000000`) | [`bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e`](https://stellar.expert/explorer/testnet/tx/bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e) |
| 3 | Install `DemoVault` Execution Rule (`#2`) | **SUCCESS** — Attached paired `CallContract(DemoVault)` rule (`veloce-vault-exec`, `valid_until: 6387084`) | [`e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa`](https://stellar.expert/explorer/testnet/tx/e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa) |
| 4 | Authorized Session Deposit (`2.0 USDC` -> `DemoVault`) | **SUCCESS** (ledger `6370609`) — Atomic `DemoVault::deposit` -> nested `USDC::transfer` via `[2, 1]`; SmartAccount USDC `200000000` -> `180000000`, `DemoVault::balance` `0` -> `20000000`, `spent = 20000000` | [`863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10`](https://stellar.expert/explorer/testnet/tx/863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10) |
| 5 | Negative Proof — Unauthorized Recipient (`USDC::transfer` -> attacker) | **FAILED on-chain** (`Error(Auth, InvalidAction)`, ledger `6370614`) — Balances & `spent` (`20000000`) unchanged | [`069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598`](https://stellar.expert/explorer/testnet/tx/069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598) |
| 6 | Negative Proof — `USDC::approve()` Bypass Attempt | **FAILED on-chain** (`Error(Auth, InvalidAction)`, ledger `6370615`) — Balances & `spent` (`20000000`) unchanged | [`2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326`](https://stellar.expert/explorer/testnet/tx/2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326) |
| 7 | Owner Passkey Revocation (Rules `#1` & `#2`) | **SUCCESS** (ledgers `6370621` & `6370623`) — Removed both session rules & uninstalled `RecipientCapPolicy` (`Error(Contract, #2)`) | [`8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d`](https://stellar.expert/explorer/testnet/tx/8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d) · [`1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e`](https://stellar.expert/explorer/testnet/tx/1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e) |

### Shared Stellar Testnet Infrastructure
| Component | Address / Hash |
|---|---|
| Testnet USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Testnet Native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| `stellar-accounts` v0.7.3 Account WASM Hash | `203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f` |
| OpenZeppelin Testnet WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| OpenZeppelin Testnet Ed25519 Verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |

---

## E. Contract Verification

| Check | Command | Result |
|---|---|---|
| `DemoVault` tests | `cargo test --manifest-path contracts/demo-vault/Cargo.toml` | **10 passed, 0 failed, 0 ignored** |
| `RecipientCapPolicy` tests | `cargo test --manifest-path contracts/recipient-policy/Cargo.toml` | **14 passed, 0 failed, 0 ignored** (includes `smart_account_integration_end_to_end_via_check_auth`) |
| `DemoVault` Clippy | `cargo clippy --manifest-path contracts/demo-vault/Cargo.toml --all-targets -- -D warnings` | **Passed (0 warnings)** |
| `RecipientCapPolicy` Clippy | `cargo clippy --manifest-path contracts/recipient-policy/Cargo.toml --all-targets -- -D warnings` | **Passed (0 warnings)** |

---

## F. Honest Scope Disclosure

| Capability | Status | Scope & What Actually Runs |
|---|---|---|
| **WebAuthn Passkey Smart Account (`createWallet` / `Sign In`)** | **Live on Stellar Testnet** | Deploys and reconnects real OpenZeppelin `stellar-accounts` v0.7.3 contracts (`C...`) via browser WebAuthn P-256 credentials with `0 User XLM`. |
| **`RecipientCapPolicy` Setup, Enforcement & Kill-Switch** | **Live on Stellar Testnet** | Real on-chain `add_context_rule`, cumulative cap, expiry, transfer-only enforcement, and owner `revokeExecutorRule()` removal. |
| **Delegated Session Instant Deposit & Security Checks** | **Live on Stellar Testnet** | Browser Ed25519 session keys sign atomic `DemoVault::deposit` calls with zero biometric prompts; negative tests (`WrongRecipient`, `approve()` bypass) trigger genuine Soroban policy rejections and submit on-chain failure proofs when an ephemeral gas source is funded. |
| **`DemoVault` Withdrawals & TTL Renewal** | **Live on Stellar Testnet** | Owner-passkey `DemoVault::withdraw` returns USDC to the smart wallet; `bump_balance_ttl` / `bump_instance_ttl` renew persistent/instance storage lifetimes. |
| **Sponsored Gas Relayer (`/api/veloce/relay`)** | **Live on Stellar Testnet** | Uses OpenZeppelin Channels (`OZ_RELAYER_API_KEY`) or Soroban Testnet RPC fallback (`RELAYER_FALLBACK_SECRET`) with `300 XLM` (`3000000000` stroops) fee cap and strict WASM/contract scope validation. |
| **Cross-Chain CCTP V2 Burn Lookup (`/transfers`)** | **Live Endpoint + Route Preview** | Queries Circle's Iris V2 attestation API live (`GET /api/veloce/session?action=cctp`) and previews Stellar destination settlement; EVM-side `burn` transaction signing and automated cross-chain mint relayer forwarding are **preview-only**. |
| **Stellar Anchor Discovery (`/transfers`)** | **Live Endpoint + Sandbox Metadata Preview** | Fetches live `stellar.toml` partner metadata (`GET /api/veloce/session?action=sep-toml`) and calculates preview USDC output (`Sandbox Anchor Metadata`); regulated KYC onboarding and live card/bank settlement are **preview-only**. |
| **Interactive Firewall Sandbox (`/how-it-works`)** | **Educational Simulation** | Mirrors Veloce's real Soroban contract rules locally in the browser so first-time visitors can test scenarios without needing funded wallets. |

---

## G. Useful Links
- **GitHub Repository:** https://github.com/yashannadate/veloce
- **Verified Testnet Smart Account (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL
- **Phase 1–2 Script Smart Account (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY
- **Deployed `DemoVault` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4
- **Deployed `RecipientCapPolicy` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH
- **Testnet USDC SAC (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
- **OpenZeppelin Stellar Contracts:** https://github.com/OpenZeppelin/stellar-contracts
- **Stellar Smart Account Kit:** https://github.com/stellar/smart-account-kit

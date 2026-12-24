# Veloce

**Passkey-controlled Stellar Smart Accounts with Recipient-Locked, Capped, Expiring Session Policies on Soroban.**

Built for **Stellar Hacks: Full Orbit — 2026 Year in Review Hackathon**.

---

## A. Project Overview

### What Veloce Does & Target Audience
**Veloce** is designed as a unified Stellar deposit & action orchestration SDK (`@veloce/stellar` | `<VeloceModal />`) for **Stellar dApp builders and Web2/Web3 users**—combining zero-XLM passkey smart accounts (`C...`), multi-rail funding (`CCTP V2` + `SEP-24`/`SEP-45`), and custom on-chain `RecipientCapPolicy` guardrails.

On-chain, users create a non-custodial Soroban smart account (`C...`) secured by a WebAuthn passkey (`secp256r1`) and delegate tightly scoped, temporary execution authority to a session signer without ever exposing custody or unlimited token approvals.

### The Problem It Solves
Traditional delegated execution and smart-wallet sessions often rely on broad token `approve()` allowances or unrestricted session keys. If a session signer or automation agent is compromised, attackers can drain funds to arbitrary recipients, call `approve`/`transfer_from` to persist access, or execute indefinitely.

### Who It Is Designed For
- **Stellar dApp builders** embedding one-click passkey accounts and policy-bounded session deposits (`@veloce/stellar` / planned `<VeloceModal />`).
- **Everyday Web2/Web3 users** onboarding with biometric passkeys and zero-XLM gasless fee sponsorship instead of seed phrases.
- **Automated vaults, recurring deposits, and AI/session executors** that need strict on-chain guarantees on *where* funds can go, *how much* can move cumulatively, and *when* authority expires.

### How the Architecture Works
1. The user creates a WebAuthn passkey smart account built on OpenZeppelin `stellar-accounts` (`v0.7.3`).
2. Using their owner passkey, the user attaches a dual-rule session policy:
   - **`CallContract(USDC_SAC)`** rule for the session signer enforced by **`RecipientCapPolicy`**, which permits **only** `transfer(from, to, amount)` where `from == smart_account`, `to == demo_vault`, `amount > 0`, `ledger < expiry_ledger`, and `spent + amount <= max_cap`.
   - **`CallContract(DemoVault)`** rule for the same session signer bounded by `expiry_ledger`.
3. Transactions are submitted gaslessly via Veloce's Next.js relayer route (`/api/veloce/relay`), using OpenZeppelin Channels Testnet as primary sponsor and a Soroban Testnet RPC fee-sponsor fallback.
4. The owner passkey can revoke the session rules on-chain at any time via `revokeExecutorRule()`, uninstalling `RecipientCapPolicy` and clearing its spend state.

### Key Differentiators
- **Recipient-locked & function-whitelisted policy (`RecipientCapPolicy`):** Explicitly rejects `approve`, `transfer_from`, `burn`, wrong recipients, wrong token contracts, and wildcard `Default` context rules.
- **Real OpenZeppelin `Policy` trait integration:** Hooks directly into `stellar-accounts` v0.7.3 `ContextRule` and `__check_auth` authorization flows.
- **Dual-path relayer:** Supports OpenZeppelin Channels Testnet (`OZ_RELAYER_API_KEY`) with elevated `__check_auth` resource fee caps and an automatic Soroban Testnet RPC fallback (`RELAYER_FALLBACK_SECRET`) for judge reproducibility.

---

## B. Architecture

```mermaid
flowchart LR
    User["Owner Passkey (WebAuthn secp256r1)"] -->|"createWallet / setupExecutorDualRules / revokeExecutorRule"| SDK["Veloce SDK (src/sdk/smartAccount.ts + smart-account-kit v0.11.1)"]
    Session["Session Signer (Ed25519 / Delegated)"] -->|"Scoped transfer & vault calls"| SDK
    SDK -->|"POST { func, auth } or { xdr }"| Relay["Next.js Relayer (/api/veloce/relay)"]
    Relay -->|"Primary (OZ_RELAYER_API_KEY)"| OZ["OpenZeppelin Channels Testnet"]
    Relay -->|"Fallback (RELAYER_FALLBACK_SECRET)"| RPC["Soroban Testnet RPC"]
    OZ --> Account["Smart Account (C..., stellar-accounts v0.7.3)"]
    RPC --> Account
    Account -->|"__check_auth -> PolicyClient::enforce"| Policy["RecipientCapPolicy (contracts/recipient-policy)"]
    Account -->|"USDC transfer(account, vault, amount)"| USDC["USDC SAC (CBIELTK...)"]
    Account -->|"deposit / withdraw"| Vault["DemoVault (contracts/demo-vault)"]
    Vault -->|"token::Client::transfer"| USDC
```

### Component Responsibilities
- **Next.js App & Relayer (`src/app/api/veloce/relay/route.ts`):** Server-side API route validating `{ func, auth }` and `{ xdr }` payloads against an elevated `20_000_000` stroops (2 XLM) `__check_auth` resource-fee cap, submitting to OpenZeppelin Channels Testnet when `OZ_RELAYER_API_KEY` is configured or falling back to Soroban Testnet RPC with Friendbot auto-funding when `RELAYER_FALLBACK_SECRET` is provided.
- **Smart Account SDK (`src/sdk/smartAccount.ts`):** Wraps `smart-account-kit@0.11.1` pinned to OpenZeppelin `stellar-accounts` v0.7.3 (`legacy-concat` auth digest scheme), exposing `createVeloceKit`, `createWallet`, `setupExecutorDualRules`, `encodeRecipientCapParams`, and `revokeExecutorRule`.
- **`RecipientCapPolicy` (`contracts/recipient-policy/src/lib.rs`):** Implements `stellar_accounts::policies::Policy` (`install`, `enforce`, `uninstall`) plus read-only `get_config`. Enforces token contract, `transfer` function name, sender, vault recipient, positive amount, expiry ledger, cumulative cap, signer membership, and `CallContract(usdc_token)` rule attachment.
- **`DemoVault` (`contracts/demo-vault/src/lib.rs`):** Admin-initialized USDC SAC vault supporting `init(admin, usdc_token)`, `deposit(user, amount)`, `withdraw(user, amount)`, read-only `balance(user)`, `admin()`, `usdc_token()`, `bump_instance_ttl()`, and `bump_balance_ttl(user)`.

---

## C. Stellar Testnet Deployment Details

### Deployed Testnet Contracts (Hardened v2 — Live on Stellar Testnet)

- **Deployer & `DemoVault` Admin:** `GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN`
- **USDC SAC:** [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)

| Component | Contract ID | Optimized Size & WASM SHA-256 Hash | Verified Testnet Transactions |
|---|---|---|---|
| `DemoVault` (`demo_vault.wasm`) | [`CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`](https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4) | 5,488 bytes (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) | Deploy: [`a67930a8...`](https://stellar.expert/explorer/testnet/tx/a67930a8049f065652b487f095fdd6491a03740dec73c0bf9b3fe9395ef0cdfb) · Init: [`98ec8338...`](https://stellar.expert/explorer/testnet/tx/98ec8338a73d48591f1e1e07949cb364a3daddcaa8a243806328038f3d02beec) · TTL Bump: [`3bf5b04e...`](https://stellar.expert/explorer/testnet/tx/3bf5b04ea25138571c744d4d34cb89f7839ac801e71fb0e63917ca165626a0bd) |
| `RecipientCapPolicy` (`recipient_policy.wasm`) | [`CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`](https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH) | 13,397 bytes (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) | Upload: [`e85c07b5...`](https://stellar.expert/explorer/testnet/tx/e85c07b5cf49713ca6e41b53ff8f6be59fafaba90bccfc768bb56865e0d655c0) · Deploy: [`3e4bb9b0...`](https://stellar.expert/explorer/testnet/tx/3e4bb9b0b5b168fe19a87d1166f6faf9245899ccdad72ce01380c80f12c45350) |

**Verified On-Chain Contract Calls:**
- `DemoVault::init(admin, usdc_token)` emitted `VaultInitialized` (`98ec8338a73d48591f1e1e07949cb364a3daddcaa8a243806328038f3d02beec`).
- `DemoVault::admin()` returned `"GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN"`.
- `DemoVault::usdc_token()` returned `"CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"`.
- `DemoVault::balance(admin)` returned `"0"`.
- `DemoVault::bump_instance_ttl()` succeeded (`3bf5b04ea25138571c744d4d34cb89f7839ac801e71fb0e63917ca165626a0bd`).
- `RecipientCapPolicy::get_config(vault, 1)` returned `Error(Contract, #2)` (`PolicyError::NotInstalled`), confirming expected fail-closed behavior before smart-account installation.

### Verified Testnet Smart-Account & Policy Enforcement Table
Executed end-to-end across Phase 1 ([`scripts/verify-smart-account-policy.ts`](scripts/verify-smart-account-policy.ts)) and Phase 2 ([`scripts/testnet-session-enforcement.ts`](scripts/testnet-session-enforcement.ts)) against the deployed v2 contracts using a software-generated P-256 WebAuthn test credential and Ed25519 session signer `GASW2RRES4DJTZZMP4NLBDHFCF5IKGHQPRKO5OXNFBZRTYHGZN6MAL7I` (secrets stored exclusively in git-ignored `scripts/testnet-session.secret`, never committed):

- **Smart Account (`C...`):** [`CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY`](https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY)

| # | Lifecycle Step | Verified On-Chain Status & Effect | Testnet Transaction Link |
|---|---|---|---|
| 1 | Smart Account Deploy (`stellar-accounts` v0.7.3) | **SUCCESS** — Deployed smart account `CDZVZSUALL...` with P-256 signer | [`1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122`](https://stellar.expert/explorer/testnet/tx/1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122) |
| 2 | Install USDC `RecipientCapPolicy` Rule (`#1`, `100 USDC` cap) | **SUCCESS** — Attached `CallContract(USDC_SAC)` rule (`veloce-usdc-cap`, `valid_until: 6387084`, `max_cap = 1000000000`) | [`bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e`](https://stellar.expert/explorer/testnet/tx/bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e) |
| 3 | Install `DemoVault` Execution Rule (`#2`) | **SUCCESS** — Attached paired `CallContract(DemoVault)` rule (`veloce-vault-exec`, `valid_until: 6387084`) | [`e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa`](https://stellar.expert/explorer/testnet/tx/e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa) |
| 4 | Authorized Session Deposit (`2.0 USDC` -> `DemoVault`) | **SUCCESS** (ledger `6370609`) — Atomic `DemoVault::deposit` -> nested `USDC::transfer` via `[2, 1]`; SmartAccount USDC `200000000` -> `180000000`, `DemoVault::balance` `0` -> `20000000`, `spent = 20000000` | [`863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10`](https://stellar.expert/explorer/testnet/tx/863b4909bff32432f136bd95c551814a288cb67801ebb5d25f911c771bb0ff10) |
| 5 | Negative Proof — Unauthorized Recipient (`USDC::transfer` -> attacker) | **FAILED on-chain** (`Error(Auth, InvalidAction)`, ledger `6370614`) — Balances & `spent` (`20000000`) unchanged | [`069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598`](https://stellar.expert/explorer/testnet/tx/069837b5cd7abb645df17a24ec16a583f1dd4a54ae2c2fab6177cdd284f19598) |
| 6 | Negative Proof — `USDC::approve()` Bypass Attempt | **FAILED on-chain** (`Error(Auth, InvalidAction)`, ledger `6370615`) — Balances & `spent` (`20000000`) unchanged | [`2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326`](https://stellar.expert/explorer/testnet/tx/2c54aa93712306b6f0f76ee6e2350e3baa1c04ca5cb5cd6f318457a571938326) |
| 7 | Owner Passkey Revocation (Rules `#1` & `#2`) | **SUCCESS** (ledgers `6370621` & `6370623`) — Removed both session rules (`#3000` on lookup) & uninstalled `RecipientCapPolicy` (`Error(Contract, #2)`) | [`8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d`](https://stellar.expert/explorer/testnet/tx/8f20808ffa2897ef1f0fa84ab0f650479442f0ba69157518b2fc5baabf16895d) · [`1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e`](https://stellar.expert/explorer/testnet/tx/1d1ac6475db1875990dacfcfbf70f2dfacc98cf2943b244eb023f15b7280345e) |

> Note: The lifecycle above proves live Soroban Testnet execution for smart-account deployment, dual-rule policy attachment, atomic session deposit, on-chain rejection of wrong-recipient `transfer` and `approve()` bypasses, and owner-authorized revocation using a software-generated P-256 test credential and Ed25519 session signer. Browser/hardware WebAuthn passkey UX (`<VeloceModal />`) and cross-chain/fiat rails remain unimplemented in this repository.

### Shared Stellar Testnet Infrastructure (Live)
| Component | Address / Hash |
|---|---|
| Testnet USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Testnet Native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| `stellar-accounts` v0.7.3 Account WASM Hash | `203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f` |
| OpenZeppelin Testnet WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| OpenZeppelin Testnet Ed25519 Verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |

### Pre-Hardening Testnet Reference Deployment (v1 — Deprecated)
> **Notice:** The addresses below were deployed **before** the final security audit fixes (e.g., `DemoVault::init` without `admin`, fixed 30-day TTLs, and pre-hardening policy checks). They are preserved strictly for historical traceability and are **not** the finalized hardened contract builds.

- **Pre-hardening `DemoVault` Contract ID:** `CCPWUWFBLMINO6QRLWGYFGWLB52RHJQGSDCORWYJH2QWOL2VIH5YTISI` ([deploy tx](https://stellar.expert/explorer/testnet/tx/392443f6fe388416c88f93fa3289df995c2b20e07745a9bc5fbb34f0f14411ed), [init tx](https://stellar.expert/explorer/testnet/tx/43a1ca82f57d6d736a1651e91da0a1f73a39719e1d8fb9fd1b29969beefd844d))
- **Pre-hardening `RecipientCapPolicy` Contract ID:** `CDPDAJ3Q6MXRYDXOFF4PDWRRR3NPMBUNZIJZZYCYVADEMOGJJRDW2UAA` ([deploy tx](https://stellar.expert/explorer/testnet/tx/e41576346fafc076a8220caa0cea4a8a13ac70ff733f4116f0eb0322e93f9e9f))

---

## D. How to Run

### 1. Prerequisites
- **Node.js** `18+` (verified locally with `v24.12.0` and `npm 11.6.2`)
- **Optional (only if compiling/deploying Soroban contracts):**
  - Rust toolchain (`1.93.1` tested) with target `wasm32v1-none`
  - `stellar-cli >=25.2.0` (verified with `stellar 30.1.0`; required by `soroban-sdk`'s `experimental_spec_shaking_v2` feature pulled in by `stellar-accounts = "0.7.3"`)

### 2. One-Command Local Run (Zero Private API Keys Required)
```bash
git clone https://github.com/yashannadate/veloce.git
cd veloce
cp .env.example .env.local
# Set RELAYER_FALLBACK_SECRET in .env.local to any Friendbot-funded Testnet S... key
npm install && npm run dev
```
*(PowerShell: `Copy-Item .env.example .env.local`)*  
Open `http://localhost:3000` (or verify the relayer endpoint at `GET http://localhost:3000/api/veloce/relay`). For reproducible CI lockfile installs, `npm ci` is also supported.

### 3. Environment Variable Reference
All network & deployed Testnet v2 contract IDs are pre-populated in `.env.example` (no private keys included):

| Variable | Required | Purpose |
|---|---|---|
| `STELLAR_NETWORK` / `NEXT_PUBLIC_STELLAR_NETWORK` | Yes | Target network (`testnet`) |
| `STELLAR_RPC_URL` / `NEXT_PUBLIC_STELLAR_RPC_URL` | Yes | Soroban Testnet RPC endpoint (`https://soroban-testnet.stellar.org`) |
| `STELLAR_HORIZON_URL` | Yes | Horizon Testnet URL (`https://horizon-testnet.stellar.org`) |
| `STELLAR_NETWORK_PASSPHRASE` | Yes | `"Test SDF Network ; September 2015"` |
| `USDC_SAC_ID` / `NEXT_PUBLIC_USDC_SAC_ID` | Yes | Testnet USDC Stellar Asset Contract ID |
| `NEXT_PUBLIC_NATIVE_XLM_SAC_ID` | Yes | Testnet Native XLM SAC ID |
| `NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH` | Yes | `stellar-accounts` v0.7.3 WASM hash (`203e2970...`) |
| `NEXT_PUBLIC_WEBAUTHN_VERIFIER_ADDRESS` | Yes | Testnet WebAuthn verifier contract ID |
| `NEXT_PUBLIC_ED25519_VERIFIER_ADDRESS` | Yes | Testnet Ed25519 verifier contract ID |
| `NEXT_PUBLIC_RELAYER_URL` | Yes | Client relayer endpoint (`/api/veloce/relay`) |
| `DEMO_VAULT_CONTRACT_ID` / `NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID` | Required for live Testnet tx | Freshly deployed `DemoVault` `C...` ID |
| `RECIPIENT_POLICY_CONTRACT_ID` / `NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID` | Required for live Testnet tx | Freshly deployed `RecipientCapPolicy` `C...` ID |
| `OZ_RELAYER_API_KEY` | One relayer credential required | Primary OpenZeppelin Channels Testnet API key |
| `OZ_CHANNELS_BASE_URL` | Optional | Defaults to `https://channels.openzeppelin.com/testnet` |
| `OZ_MAX_RESOURCE_FEE_STROOPS` | Optional | Resource-fee cap in stroops (default `20000000`) |
| `RELAYER_FALLBACK_SECRET` | Fallback when `OZ_RELAYER_API_KEY` unset | Stellar `S...` key for Soroban Testnet RPC fallback (auto-funded via Friendbot if new) |

> Never commit `.env.local`, secret keys (`S...`), or API keys.

### 4. (Optional) Deploy Fresh Hardened Contracts to Testnet
```bash
stellar contract build --manifest-path contracts/demo-vault/Cargo.toml
stellar contract build --manifest-path contracts/recipient-policy/Cargo.toml

stellar keys generate deployer --network testnet --fund

DEMO_VAULT_ID=$(stellar contract deploy \
  --wasm contracts/demo-vault/target/wasm32v1-none/release/demo_vault.wasm \
  --source-account deployer \
  --network testnet)

RECIPIENT_POLICY_ID=$(stellar contract deploy \
  --wasm contracts/recipient-policy/target/wasm32v1-none/release/recipient_policy.wasm \
  --source-account deployer \
  --network testnet)

stellar contract invoke \
  --id "$DEMO_VAULT_ID" \
  --source-account deployer \
  --network testnet \
  -- init \
  --admin "$(stellar keys address deployer)" \
  --usdc_token CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
```
Update `DEMO_VAULT_CONTRACT_ID`, `NEXT_PUBLIC_DEMO_VAULT_CONTRACT_ID`, `RECIPIENT_POLICY_CONTRACT_ID`, `NEXT_PUBLIC_RECIPIENT_POLICY_CONTRACT_ID`, and `DEMO_VAULT_INIT_TX_HASH` in `.env.local`.

### 5. Build and Start the Next.js Application
```bash
npm run typecheck
npm run build
npm run dev
```
- App root: `http://localhost:3000`
- Relayer health check: `GET http://localhost:3000/api/veloce/relay`

Note: WebAuthn passkey creation (`createWallet`) requires a browser with WebAuthn support (HTTPS or `http://localhost`).

---

## E. Contract Verification

### Security Controls
- **`DemoVault`:**
  - `init(admin, usdc_token)` requires `admin.require_auth()` and rejects reinitialization.
  - All state-changing and view entry points fail closed with `VaultError::NotInitialized` prior to initialization.
  - Checked arithmetic (`checked_add`, `checked_sub`) with explicit `current_balance < amount` guard; zero-balance persistent entries are removed on full withdrawal.
  - Maximum renewable Soroban TTL (`env.storage().max_ttl()`, threshold `max_ttl - 1`) with `bump_instance_ttl()` and `bump_balance_ttl(user)`; `balance(user)` is strictly read-only.
- **`RecipientCapPolicy`:**
  - Implements OpenZeppelin `stellar_accounts::policies::Policy` v0.7.3 (`install`, `enforce`, `uninstall`).
  - `install` accepts only `ContextRuleType::CallContract(usdc_token)`, rejects `Default` and `CreateContract`, rejects `max_cap <= 0`, rejects `expiry_ledger <= current_ledger`, and rejects `vault == usdc_token` or `vault == smart_account`.
  - `enforce` verifies `smart_account.require_auth()`, non-empty `authenticated_signers` subset of `context_rule.signers`, rule expiry, policy attachment, `contract == usdc_token`, `fn_name == "transfer"`, 3 args `(smart_account, vault, amount > 0)`, `ledger < expiry_ledger`, and `spent + amount <= max_cap`.
  - `uninstall` deletes the `(smart_account, context_rule_id)` entry so reinstalls start with `spent == 0`; `get_config()` is strictly read-only.

### Verification Results (Actual Runs)

| Check | Command | Result |
|---|---|---|
| `DemoVault` tests | `cargo test --manifest-path contracts/demo-vault/Cargo.toml` | **10 passed, 0 failed, 0 ignored** |
| `RecipientCapPolicy` tests | `cargo test --manifest-path contracts/recipient-policy/Cargo.toml` | **14 passed, 0 failed, 0 ignored** (includes `smart_account_integration_end_to_end_via_check_auth` via real `__check_auth` + SAC) |
| `DemoVault` Clippy | `cargo clippy --manifest-path contracts/demo-vault/Cargo.toml --all-targets -- -D warnings` | **Passed (0 warnings)** |
| `RecipientCapPolicy` Clippy | `cargo clippy --manifest-path contracts/recipient-policy/Cargo.toml --all-targets -- -D warnings` | **Passed (0 warnings)** |
| `DemoVault` WASM | `stellar contract build --manifest-path contracts/demo-vault/Cargo.toml` | **5,488 bytes** (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) |
| `RecipientCapPolicy` WASM | `stellar contract build --manifest-path contracts/recipient-policy/Cargo.toml` | **13,397 bytes** (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) |

### Known Limitations
- Soroban maximum TTL is renewable rather than permanent; persistent balances and contract instances expire if not bumped before their live-until ledger.
- `smart-account-kit` v0.11.1 browser WebAuthn ceremonies require `localhost` or HTTPS and an external/compatible Testnet relayer or funded fallback `S...` key.

---

## F. Honesty & Scope Disclosure

| Area | Status | Notes |
|---|---|---|
| `DemoVault` Soroban contract & 10 unit tests | **Live Testnet-verified** | Audited, Clippy-clean (`-D warnings`), deployed (`CBEPEG6K...`), initialized & invoked on Testnet |
| `RecipientCapPolicy` Soroban contract & 14 tests | **Live Testnet-verified** | Audited, Clippy-clean (`-D warnings`), includes `TestSmartAccount::__check_auth` + SAC test, deployed (`CAAXBQ4H...`) & enforced on Testnet |
| Smart Account deploy, dual rules, atomic deposit, negative proofs & revocation | **Live Testnet-verified** | Verified end-to-end across Phase 1 (`scripts/verify-smart-account-policy.ts`) & Phase 2 (`scripts/testnet-session-enforcement.ts`) on `CDZVZSUALL...` using a software P-256 test credential + Ed25519 session signer |
| OpenZeppelin Channels + Testnet RPC relayer (`/api/veloce/relay`) | **Implemented & build-verified** | Compiled in `next build` with strict host-function/WASM allowlist; live OZ Channels path requires `OZ_RELAYER_API_KEY`, fallback uses `RELAYER_FALLBACK_SECRET` |
| Passkey & dual-rule SDK (`src/sdk/smartAccount.ts`) | **Implemented & Testnet-verified** | Core SDK logic verified via headless Testnet scripts; `@veloce/stellar` package publish pending |
| Browser WebAuthn `<VeloceModal />` UI (`src/app/page.tsx`) | **Not yet implemented** | `src/app/page.tsx` currently renders a minimal Next.js shell; browser/hardware passkey ceremony UI not yet built |
| Multi-rail funding (`CCTP V2` + `SEP-24` / `SEP-45`) | **Planned / architecture scope** | Part of Veloce's target product roadmap; not yet implemented in this repository |

---

## G. Useful Links
- **GitHub Repository:** https://github.com/yashannadate/veloce
- **Verified Testnet Smart Account (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY
- **Deployed `DemoVault` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4
- **Deployed `RecipientCapPolicy` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH
- **Testnet USDC SAC (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
- **OpenZeppelin Stellar Contracts:** https://github.com/OpenZeppelin/stellar-contracts
- **Stellar Smart Account Kit:** https://github.com/stellar/smart-account-kit

# Veloce

**Passkey-controlled Stellar Smart Accounts with Recipient-Locked, Capped, Expiring Session Policies on Soroban.**

Built for **Stellar Hacks: Full Orbit — 2026 Year in Review Hackathon**.

---

## A. Project Overview

### What Veloce Does
Veloce enables users to create a non-custodial Soroban smart account (`C...`) secured by a browser WebAuthn passkey (`secp256r1`) and delegate tightly scoped, temporary execution authority to a session signer without ever exposing custody or unlimited token approvals.

### The Problem It Solves
Traditional delegated execution and smart-wallet sessions often rely on broad token `approve()` allowances or unrestricted session keys. If a session signer or automation agent is compromised, attackers can drain funds to arbitrary recipients, call `approve`/`transfer_from` to persist access, or execute indefinitely.

### Who It Is Designed For
- **Everyday Web3 users** onboarding with biometric passkeys and gasless fee sponsorship instead of seed phrases.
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

### Finalized Hardened Contracts (Live on Stellar Testnet)

- **Deployer & `DemoVault` Admin:** `GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN`

| Component | Contract ID | Optimized Size & SHA-256 WASM Hash | Verified Testnet Transactions |
|---|---|---|---|
| `DemoVault` (`demo_vault.wasm`) | [`CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`](https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4) | 5,488 bytes (`247d740ca75f4d9c40d73cb6aead6e43ac84bad6b673e49c26a03b6f61c1618e`) | Deploy: [`a67930a8...`](https://stellar.expert/explorer/testnet/tx/a67930a8049f065652b487f095fdd6491a03740dec73c0bf9b3fe9395ef0cdfb) · Init: [`98ec8338...`](https://stellar.expert/explorer/testnet/tx/98ec8338a73d48591f1e1e07949cb364a3daddcaa8a243806328038f3d02beec) · TTL Bump: [`3bf5b04e...`](https://stellar.expert/explorer/testnet/tx/3bf5b04ea25138571c744d4d34cb89f7839ac801e71fb0e63917ca165626a0bd) |
| `RecipientCapPolicy` (`recipient_policy.wasm`) | [`CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`](https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH) | 13,397 bytes (`6891eb4af77f4093b44f60d85b5d7e251a62cc3568d17b51a67a1f01e2f8b191`) | Upload: [`e85c07b5...`](https://stellar.expert/explorer/testnet/tx/e85c07b5cf49713ca6e41b53ff8f6be59fafaba90bccfc768bb56865e0d655c0) · Deploy: [`3e4bb9b0...`](https://stellar.expert/explorer/testnet/tx/3e4bb9b0b5b168fe19a87d1166f6faf9245899ccdad72ce01380c80f12c45350) |

**Verified On-Chain Calls:**
- `DemoVault::init(admin, usdc_token)` emitted `VaultInitialized` (`98ec8338a73d48591f1e1e07949cb364a3daddcaa8a243806328038f3d02beec`).
- `DemoVault::admin()` returned `"GDEIELNS56WCPXUXL2OLMRSHDCLXGQEKL4BN365S5M6KNIZ2Q7FMMUCN"`.
- `DemoVault::usdc_token()` returned `"CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"`.
- `DemoVault::balance(admin)` returned `"0"`.
- `DemoVault::bump_instance_ttl()` succeeded (`3bf5b04ea25138571c744d4d34cb89f7839ac801e71fb0e63917ca165626a0bd`).
- `RecipientCapPolicy::get_config(vault, 1)` returned `Error(Contract, #2)` (`PolicyError::NotInstalled`), confirming expected fail-closed behavior before smart-account installation.

### Live Testnet Smart-Account + Dual-Rule Policy Verification (`scripts/verify-smart-account-policy.ts`)
Executed against the deployed v2 contracts using a software-generated P-256 WebAuthn test credential and retained Ed25519 session public key `GASW2RRES4DJTZZMP4NLBDHFCF5IKGHQPRKO5OXNFBZRTYHGZN6MAL7I` (session secret stored exclusively in git-ignored `scripts/testnet-session.secret`, never committed):

- **Deployed Smart Account (`C...`):** [`CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY`](https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY) (deploy tx: [`1106ece2...`](https://stellar.expert/explorer/testnet/tx/1106ece2009b989b27677a388b053dd61ba032bd60a5508f95f728963f244122))
- **USDC `CallContract` + `RecipientCapPolicy` Rule (`#1`, `veloce-usdc-cap`):** [`bef2def6...`](https://stellar.expert/explorer/testnet/tx/bef2def6b048b40948cb5e39d3166221d32fd6e33cea7abaf135774c5da2165e) (`valid_until: 6387084`)
- **Paired `DemoVault` `CallContract` Rule (`#2`, `veloce-vault-exec`):** [`e7b23117...`](https://stellar.expert/explorer/testnet/tx/e7b231178f1e41fc407fbd0c3c6f8903c53e9ce5e81c3c3482796b6a679b9aaa) (`valid_until: 6387084`)
- **On-chain `RecipientCapPolicy::get_config(CDZVZSUALL..., 1)` read-back:** `usdc_token = CBIELTK6...`, `vault = CBEPEG6K...`, `max_cap = 1000000000` (100 USDC), `spent = 0`, `expiry_ledger = 6387084`.

> Note: This verifies smart-account deployment, dual context-rule attachment, and policy initialization on Stellar Testnet via a software P-256 test credential; browser/hardware passkey ceremonies and live session-signer USDC transfers remain pending.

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
- **Node.js** `>=22.12.0` (verified with `v24.12.0` and `npm 11.6.2`)
- **Optional (only if compiling/deploying Soroban contracts):**
  - Rust toolchain (`1.93.1` tested) with target `wasm32v1-none`
  - `stellar-cli >=25.2.0` (verified with `stellar 30.1.0`; required by `soroban-sdk`'s `experimental_spec_shaking_v2` feature pulled in by `stellar-accounts = "0.7.3"`)

### 2. Clone and Install Dependencies
```bash
git clone https://github.com/yashannadate/veloce.git
cd veloce
npm ci
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env.local`:
```bash
cp .env.example .env.local
```
*(PowerShell: `Copy-Item .env.example .env.local`)*

#### Environment Variable Reference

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

## F. Honest Project Status

| Area | Status | Notes |
|---|---|---|
| `DemoVault` Soroban contract & 10 unit tests | **Implemented & verified** | Audited, Clippy-clean, WASM built |
| `RecipientCapPolicy` Soroban contract & 14 tests | **Implemented & verified** | Includes real `TestSmartAccount::__check_auth` + SAC integration test |
| OpenZeppelin Channels + Testnet RPC relayer (`/api/veloce/relay`) | **Implemented & build-verified** | Compiled in `next build`; live OpenZeppelin Channels path requires `OZ_RELAYER_API_KEY` |
| Passkey & dual-rule SDK (`src/sdk/smartAccount.ts`) | **Implemented & verified via Testnet script** | Headless Testnet verification (`scripts/verify-smart-account-policy.ts`) deployed smart account `CDZVZSUALL...` and attached both rules + `RecipientCapPolicy`; browser passkey E2E & session USDC transfers remain pending |
| Hardened contract Testnet deployment | **Deployed & verified on Testnet** | `DemoVault` (`CBEPEG6K...`) initialized & verified; `RecipientCapPolicy` (`CAAXBQ4H...`) deployed & verified |
| Interactive Frontend UI (`src/app/page.tsx`) | **Planned / minimal shell** | Currently renders a minimal Next.js landing page; full wallet/policy UI not yet built |

---

## G. Useful Links
- **GitHub Repository:** https://github.com/yashannadate/veloce
- **Verified Testnet Smart Account (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY
- **Deployed `DemoVault` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4
- **Deployed `RecipientCapPolicy` (Stellar Expert Testnet):** https://stellar.expert/explorer/testnet/contract/CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH
- **Testnet USDC SAC (Stellar Expert):** https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
- **OpenZeppelin Stellar Contracts:** https://github.com/OpenZeppelin/stellar-contracts
- **Stellar Smart Account Kit:** https://github.com/stellar/smart-account-kit

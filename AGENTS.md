<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

<!-- ASTRYX:START -->
Astryx v0.7.32 · 180 components
CLI: run every command as `npx astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";
  reset.css makes the page follow the OS light/dark setting. Existing app whose own colors don't follow it (no light-dark() or prefers-color-scheme): add :where(html:not([data-theme])) { color-scheme: light } after the imports, plus .dark { color-scheme: dark } if it puts .dark on <html>. A <Theme> doesn't change the app's own colors.

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.
When asked to share a page as one file, run `astryx experimental export <page.tsx>`: the file opens anywhere and its controls work; `--reverse` gets the source back.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then Tailwind utilities backed by tokens. No raw hex/px.
- Palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app, never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page. Run `astryx theme add <slug>` to import; in code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any style={{…}}, raw <div>/<span>, imported .css/@apply, or hardcoded/arbitrary value (bg-[#fff], p-[13px]) with the component or a token-backed utility.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->

<!-- VELOCE:START -->
## Veloce — Stellar Hacks: Full Orbit Project Reference

### 1. Overview & Architecture
Veloce (`@veloce/stellar` | `<VeloceModal />`) pairs zero-gas WebAuthn P-256 passkey smart accounts (`stellar-accounts` v0.7.3 + `smart-account-kit@0.11.1`) with delegated Ed25519 session keys enforced on-chain by `RecipientCapPolicy` and `DemoVault`:
- **Passkey Smart Account (`C...`)**: Browser WebAuthn secp256r1 ownership with `0 User XLM` gas sponsorship via `/api/veloce/relay` (`OZ_RELAYER_API_KEY` or `RELAYER_FALLBACK_SECRET`, `OZ_MAX_RESOURCE_FEE_STROOPS=3000000000` = `300 XLM`).
- **`RecipientCapPolicy`**: Implements OpenZeppelin `Policy` v0.7.3; permits only `USDC_SAC::transfer(smart_account, demo_vault, amount > 0)` before `expiry_ledger` within `max_cap`, rejecting `approve`, `transfer_from`, `burn`, wrong recipients, and wildcard `Default` rules.
- **`DemoVault`**: Stores user USDC SAC balances with checked arithmetic, owner-authorized `withdraw`, and renewable Soroban TTL (`bump_balance_ttl`, `bump_instance_ttl`).
- **Discovery Rails (`/api/veloce/session`)**: Live Circle Iris V2 CCTP burn attestation lookup (`?action=cctp`) and live Stellar Anchor `stellar.toml` discovery (`?action=sep-toml`).

### 2. App Walkthrough (All 6 Routes + `<VeloceModal />`)
- `/` (`src/app/page.tsx`): Animated Hero collage + live iPhone quick actions, 4-screen showcase, Use Cases bento grid, and matte-black footer.
- `/wallet` (`src/app/wallet/page.tsx`): Biometric Passkey Wallet custody, split/combined balances, owner withdrawals, collapsed **Advanced Account & Storage Tools**, and **Recent Wallet Activity** receipts.
- `/transfers` (`src/app/transfers/page.tsx`): Cross-Chain USDC Bridge attestation lookup and **Stellar Anchor Discovery** endpoint & sandbox preview.
- `/policy` (`src/app/policy/page.tsx`): Cumulative spending limit meter, expiry countdown, cap/window authorization, and conditional **Instant Owner Kill-Switch**.
- `/sessions` (`src/app/sessions/page.tsx`): Prompt-free Ed25519 session deposits (`Execute Instant Deposit`), key rotation, and live guardrail rejections (**Test Unauthorized Recipient**, **Test Token Approval Bypass**).
- `/how-it-works` (`src/app/how-it-works/page.tsx`): Interactive 4-step lifecycle guide & simulated security firewall sandbox.
- `<VeloceModal />` (`src/sdk/VeloceModal.tsx`): Drop-in checkout modal with Wallet & Policy, Cross-Chain, and Stellar Anchor Discovery tabs.

### 3. Judge Quickstart & Verification
```bash
cp .env.example .env.local
# Set RELAYER_FALLBACK_SECRET to a Friendbot-funded Testnet S... key (OZ_MAX_RESOURCE_FEE_STROOPS=3000000000 is pre-set)
npm install
npm run dev

# Verification checks:
npm run lint
npm run typecheck
npm run build
```

### 4. Verified Testnet Proofs & Honest Scope
- **`DemoVault`:** `CBEPEG6KSYKJTULXDQF4DZESHLQXTEMK6B2ZJAQFJIHNX6HDN7T6Q3R4`
- **`RecipientCapPolicy`:** `CAAXBQ4HPYEM7EO75IFDHTQHPMZVP52FSYV2NGYDGJKUWGQH2HSBTBFH`
- **`USDC SAC`:** `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- **Verified Browser Smart Account:** `CBHBXFWPGA3V2OX63JN4DP2U5O25TCEMZJ4LOXKH24HTXCEEHR5C53BL`
  - Testnet transactions: `1da458ef54599a25079f80fac619c22dd46d51920126bcd4ca20aed66e7443fd`, `e241eb66b9b0a3bb3b72f0cce700c10a809b25f0534718c56cc1d7d52fab1e2c`
- **Phase 1–2 Script Smart Account:** `CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY` (`1106ece2...` deploy, `bef2def6...` & `e7b23117...` rules, `863b4909...` deposit, `069837b5...` & `2c54aa93...` blocked proofs, `8f20808f...` & `1d1ac647...` revocation)
- **Honest Scope:** Passkey wallet creation/sign-in, dual-rule policy setup/revocation, atomic `DemoVault` deposits/withdrawals, negative attack proofs, gasless relaying, live CCTP V2 attestation lookup, and live `stellar.toml` anchor discovery run against live Stellar Testnet / APIs. EVM cross-chain burn/mint forwarding and fiat KYC/card execution remain preview-only.
<!-- VELOCE:END -->

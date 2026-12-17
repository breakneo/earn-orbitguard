# OrbitGuard

**Post-Quantum Policy Smart Account for AI Agent MPP & x402 Payments on Stellar (Protocol 30 "Bell")**

> Built from scratch during **Stellar Hacks: Full Orbit** (Dec 15 – Dec 29, 2026).
>
> **[Live Testnet RPC Console](https://breakneo.github.io/earn-orbitguard/)** · **[92s Narrated Demo Video](https://youtu.be/1I2zvivaD2Y)** · **[DoraHacks Submission (#55105)](https://dorahacks.io/build/55105)**

## What It Does & Who It Is For

Autonomous AI agents increasingly pay for market data, metered LLM inference, and API compute over HTTP `402 Payment Required` (Machine Payments Protocol / x402). Giving an autonomous agent an unrestricted hot wallet creates severe operational risk: prompt injection, looping tool calls, or key exfiltration can drain funds in seconds, and long-lived recovery keys face future quantum threats.

**OrbitGuard** solves this natively on **Stellar Protocol 30 ("Bell")** across a 4-pillar architecture for AI agent developers, fintech treasury teams, and API merchants:

1. **Soroban Protocol 30 Smart Contracts (`contracts/`)**:
   - **Policy-Bounded Autonomous Spend (CAP-71)**: An AI agent holds only a fast 64-byte Ed25519 signing key bound inside `OrbitGuardAccount.__check_auth`. Every SAC / SEP-41 `transfer`, `approve`, or MPP payment is verified on-chain against a **24-hour rolling daily limit**, a **per-transaction cap** (`max_per_tx`, summed across batched operations), and a **merchant allowlist** (including Protocol 30 CAP-84 `MuxedAddress` support).
   - **Post-Quantum Emergency Control (CAP-87 ML-DSA-65)**: High-privilege governance—policy updates, instant emergency freeze, unfreeze, and compromised agent key rotation—is protected by `PqGuardian` using native Protocol 30 NIST FIPS 204 **ML-DSA-65** verification (`env.crypto().ml_dsa_65_verify`, domain context `orbitguard-pq-v1`) with network-bound, contract-bound, monotonic-nonce replay protection.
2. **Protocol 30 TypeScript SDK & HTTP 402 MPP Sandbox (`packages/sdk`, `packages/mpp-sandbox`)**:
   - `@orbitguard/sdk` handles CAP-71 `AddressV2` auth-entry signing, canonical ML-DSA-65 digest construction/signing (`@noble/post-quantum`), XDR `DiagnosticEvent` error decoding, and pure-TS contract deployment from verified Protocol 30 Wasm hashes.
   - `@orbitguard/mpp-sandbox` provides real HTTP `402 Payment Required` endpoints (`/api/market-signal`, `/api/stream-inference`, `/api/untrusted-vendor`, `/api/mpp/custom-charge`), a live custom payment probe (`/api/payment/custom`), multi-vault management (`/api/vaults`, `/api/vault/provision`, `/api/vault/attach`), and a **non-custodial governance relayer** (`/api/governance/prepare` + `/api/governance/submit`) that never receives or stores browser-held ML-DSA-65 private keys.
3. **Developer & Ops CLI (`packages/cli` — `@orbitguard/cli`)**:
   - Scriptable CLI (`orbitguard status`, `init-vault`, `pay <url>`, `freeze`, `unfreeze`, `rotate-key`) with `--json` structured envelopes, local `0600`-permissioned vault configs (`*.orbitguard.json`), local ML-DSA-65 signing, and deterministic exit codes (`0` ok, `1` argument/runtime error, `2` on-chain policy rejection).
4. **Full-Bleed Non-Custodial Strategy Console (`apps/console`) + Live GitHub Pages Preview**:
   - Edge-to-edge zero-scroll single-screen mission control (`100dvh`) with instant `<200ms` hydration (`LIVE TESTNET`), a pinned top live execution pipeline bar, **Non-Custodial Browser ML-DSA-65 Vault Manager** (in-memory FIPS 204 keygen, multi-vault switcher, external contract attach, PBKDF2-SHA256 + AES-256-GCM encrypted key backups, safe non-secret `.env.orbitguard` export), **Inline Custom Payment Probe**, one-click **Full 4-Act Guided Judge Tour**, live **On-Chain Policy Settings** (signed locally in browser memory), **Browser-Native PQ Lab**, and copyable **SDK/CLI Integrate** modal.
   - **Zero-Backend Static Preview (`TESTNET RPC (READ-ONLY)`)**: Deployed to GitHub Pages (`https://breakneo.github.io/earn-orbitguard/`), querying live Stellar Testnet Soroban RPC (`https://soroban-testnet.stellar.org`) directly from the browser so judges can inspect live balances, budgets, allowlists, and attach any `C...` `OrbitGuardAccount` contract ID with zero local backend.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Full-Bleed Non-Custodial Console V4 (apps/console · :5173)"]
        UI["Pinned Execution Bar · Live Custom Probe\n4-Act Tour · 6 Scenarios"]
        VAULT["Browser ML-DSA-65 Vault Keystore\nIn-Memory Keygen · Local Sign · AES-256-GCM Backup"]
        MOD["Native <dialog> Modals\nVaults · Policy Settings · PQ Lab · Integrate"]
    end

    subgraph CLI["Developer & Ops CLI (packages/cli)"]
        CMD["orbitguard status | init-vault | pay\nfreeze | rotate-key | unfreeze (--json)"]
    end

    subgraph Sandbox["MPP 402 Sandbox & Non-Custodial Relayer (packages/mpp-sandbox · :3042)"]
        API["MPP-Protected APIs\n/api/market-signal · /api/stream-inference\n/api/untrusted-vendor · /api/mpp/custom-charge"]
        AG["Autonomous AI Agent\n(Ed25519 Signer + mppx 402 Client)"]
        CTRL["Vault & Relayer API\n/api/vaults · /api/vault/provision · /api/vault/attach\n/api/governance/prepare & /submit · /api/payment/custom"]
    end

    subgraph Stellar["Stellar Testnet · Protocol 30 'Bell'"]
        ACCT["OrbitGuardAccount (CAP-71)\n__check_auth Policy Engine\n• 24h Rolling Daily Cap (CAP-88 safe)\n• Per-Tx Cap (max_per_tx)\n• Merchant Allowlist (CAP-84 Muxed)\n• Freeze Switch"]
        PQG["PqGuardian (CAP-87)\nNative FIPS 204 ml_dsa_65_verify\nContext: orbitguard-pq-v1\nMonotonic Nonce + Expiry"]
        SAC["Native XLM SAC Token\ntransfer(account -> merchant)"]
    end

    UI -->|"/api proxy"| CTRL
    VAULT -->|"1,952 B PubKey & Local ML-DSA-65 Sig\n(Zero Secret Custody)"| CTRL
    MOD --> CTRL
    CTRL --> AG
    AG <-->|"HTTP 402 WWW-Authenticate\nAuthorization: Payment\nPayment-Receipt"| API
    CMD <-->|"HTTP 402 MPP Pay"| API
    CMD -->|"Direct Soroban RPC\nStatus / Local ML-DSA-65 Gov"| ACCT
    API -->|"Submit CAP-71 AddressV2 Tx"| SAC
    SAC -->|"Invokes __check_auth"| ACCT
    CTRL -->|"Relay Signed ML-DSA-65 Governance"| ACCT
    ACCT <-->|"CAP-71 Delegate / authorize_governance"| PQG
```

## Strategy Console V4 Preview

### Full-Bleed Zero-Scroll Single-Screen Workspace, Non-Custodial Badge & Inline Custom Probe
![OrbitGuard V4 full-bleed zero-scroll single-screen console showing Non-Custodial Key status, Vaults modal trigger, pinned top execution pipeline bar, inline Live Custom Payment Probe, 2x2 payment grid, Browser ML-DSA-65 guardian controls, and live on-chain audit feed](docs/screenshots/console-desktop.png)

### Non-Custodial Browser ML-DSA-65 Vault Manager & AES-256-GCM Backups
![OrbitGuard Non-Custodial Vault Manager modal showing in-browser ML-DSA-65 vault creation, multi-vault switching, external contract attach, PBKDF2-SHA256 + AES-256-GCM encrypted backup export/restore, and safe non-secret .env.orbitguard export](docs/screenshots/console-vault-modal.png)

### Live On-Chain Policy Settings Modal (Local Browser ML-DSA-65 Signing)
![OrbitGuard Policy Settings native dialog modal showing Non-Custodial Browser Signing Active banner, live on-chain daily limit, max per-tx cap, Untrusted Vendor allowlist toggle, and Sign Locally (ML-DSA-65) & Update On-Chain action](docs/screenshots/console-policy-modal.png)

### Browser-Native FIPS 204 ML-DSA-65 PQ Lab Modal (Works 100% Offline)
![OrbitGuard PQ Lab modal showing client-side FIPS 204 key generation (1,952 bytes), domain-separated signing (3,309 bytes, orbitguard-pq-v1), verification latency, and 1-bit tamper rejection](docs/screenshots/console-pq-widget.png)

## Verified Stellar Testnet Contracts & Transactions (Protocol 30)

All contract IDs, optimized Wasm hashes, and confirmed transaction hashes are recorded verbatim in [`docs/deployments.testnet.json`](./docs/deployments.testnet.json). *(Note on timestamps: Stellar Horizon displays UTC timestamps `2026-12-14T16:31Z–17:03Z`, which correspond to `2026-12-15 00:31–01:03 UTC+8`, strictly within the Stellar Hacks: Full Orbit hackathon window.)*

### Base Protocol 30 Contracts (M1 Deployment)

| Contract | Testnet Contract ID | Optimized Wasm Hash | Explorer Links |
| --- | --- | --- | --- |
| `pq-guardian` (CAP-87 ML-DSA-65) | `CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G` | `a9f79052a950c0ee0520d40cd82a8da03c53c4501b9fe7c7a31707caad676d32` (9,847 B) | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) · [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) |
| `orbitguard-account` (CAP-71 Policy) | `CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC` | `a044ef3d820f61048f3627bc96e4789b2918efcd9ab196c2181b56ce6f2e8bda` (28,478 B) | [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) · [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) |

### Verified Live Testnet Transactions (M1 ML-DSA-65 Governance + M2 Live HTTP 402 MPP E2E)

| Scenario / Action | Outcome / Policy Proof | Ledger | Stellar Expert Proof |
| --- | --- | --- | --- |
| M1 ML-DSA-65 `update_policy` (nonce 0) | `GOVERNANCE_CONFIRMED` (`orbitguard-pq-v1`) | `6248457` | [`774a38f8...94bb87f4`](https://stellar.expert/explorer/testnet/tx/774a38f821d66c8bd69b19367500e0adb5f94781494bab1e415ceaed94bb87f4) |
| M1 ML-DSA-65 `emergency_freeze` (nonce 1) | `GOVERNANCE_CONFIRMED` | `6248460` | [`80242c56...423b5631`](https://stellar.expert/explorer/testnet/tx/80242c56031740c2873caa66e6ba989f6529e99093380824c35d1d84423b5631) |
| M1 ML-DSA-65 `unfreeze` (nonce 2) | `GOVERNANCE_CONFIRMED` | `6248463` | [`efc1b61f...28319f07`](https://stellar.expert/explorer/testnet/tx/efc1b61f295282c4b047e214721255ec26a00646dc4e0b8ae3f16b1528319f07) |
| M1 ML-DSA-65 `rotate_agent_key` (nonce 3) | `GOVERNANCE_CONFIRMED` | `6248466` | [`8ba45e98...763c60654`](https://stellar.expert/explorer/testnet/tx/8ba45e980d026e07e0e27129b511d828450bbc884d4169e9c6771fd763c60654) |
| M2 Scenario 1 — Allowed MPP Charge (`1.5 XLM`) | `SETTLED` via CAP-71 `AddressV2` | `6248818` | [`7f5b58d1...df82cfe0c`](https://stellar.expert/explorer/testnet/tx/7f5b58d13aee88942a507f8dcbf55acdd4cc117e704304c762b8678df82cfe0c) |
| M2 Scenario 1b — Metered Stream Chunk 1 (`0.5 XLM`) | `SETTLED` (`/api/stream-inference`) | `6248820` | [`0efe8eaa...d21c9a2`](https://stellar.expert/explorer/testnet/tx/0efe8eaa9ab35bffc8729fbcdfd2f7861956758c82db258528644d450d21c9a2) |
| M2 Scenario 1b — Metered Stream Chunk 2 (`0.5 XLM`) | `SETTLED` (`/api/stream-inference`) | `6248821` | [`eb5482b5...9368b0d`](https://stellar.expert/explorer/testnet/tx/eb5482b5942911fd0723b4bc54cb63de0edc7c251f65f3e4654bc542e9368b0d) |
| M2 Scenario 2 — Over-Cap Attack (`8 XLM > 5 XLM`) | `BLOCKED_ON_CHAIN` (`PER_TX_CAP_EXCEEDED #4`, `0 XLM` moved) | Pre-flight | Rejected inside `OrbitGuardAccount.__check_auth` |
| M2 Scenario 3 — Untrusted Vendor (`1 XLM`) | `BLOCKED_ON_CHAIN` (`MERCHANT_NOT_ALLOWLISTED #6`, `0 XLM` moved) | Pre-flight | Rejected inside `OrbitGuardAccount.__check_auth` |
| M2 Scenario 4 — ML-DSA-65 Emergency Freeze & Block | `BLOCKED_ON_CHAIN` (`ACCOUNT_FROZEN #1` follow-up) | `6248824` | [`62dfbdfb...696b1de99`](https://stellar.expert/explorer/testnet/tx/62dfbdfbe304279cf2062c6bd9ccc66356b6105658186f49bf0a005696b1de99) |
| M2 Scenario 4b — ML-DSA-65 Rotate Agent Key | `GOVERNANCE_CONFIRMED` (old key `INVALID_AGENT_SIG`) | `6248826` | [`e296a6df...4276adaf6`](https://stellar.expert/explorer/testnet/tx/e296a6dfd5e54ac598245ab274864a6a65cb830f17d252b77308c2b4276adaf6) |
| M2 Scenario 4c — ML-DSA-65 Unfreeze | `GOVERNANCE_CONFIRMED` | `6248828` | [`69be877b...03a0a085b`](https://stellar.expert/explorer/testnet/tx/69be877bf1155e719194285de9d72c6b028de8b1d2fac394724f7c903a0a085b) |
| M2 Scenario 4e — Rotated Key MPP Charge (`0.5 XLM`) | `SETTLED` with new Ed25519 agent key | `6248830` | [`d3cfc12f...9fd384a0`](https://stellar.expert/explorer/testnet/tx/d3cfc12f76fcfb92214317d7b47c1e9b70cdbea077062aaef43e72949fd384a0) |

M2 live E2E contracts: `OrbitGuardAccount` ([`CD3AORDI...AXMMDDS`](https://stellar.expert/explorer/testnet/contract/CD3AORDIIYRXO5RT3YIQMNBBN2RVKWVI5EWDMY724LTZXNQQFAXMMDDS)) & `PqGuardian` ([`CBMW3CXJ...UJTH22G`](https://stellar.expert/explorer/testnet/contract/CBMW3CXJLQVKOU22WOH4FAVTLWN7VEHYHEH4XIFVS3ZWLI3UTUJTH22G)).

## How to Run

### Prerequisites
- **Node.js `>= 22.12`** and **`pnpm`** (`corepack enable`) — everything needed for the SDK, MPP Sandbox, Interactive Console, tests, `pnpm demo`, and `pnpm demo:e2e`.
- *(Optional, for rebuilding/testing Rust contracts)* Rust toolchain `>= 1.92.0` (`wasm32v1-none`, `rustfmt`, `clippy`) + [Stellar CLI](https://github.com/stellar/stellar-cli) `>= 30.0.1`.

### 1. Install & Run Full Offline Verification
```sh
git clone https://github.com/breakneo/earn-orbitguard.git
cd earn-orbitguard
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### 2. Launch the Interactive Console + Live Testnet Sandbox (One Command)
No manual keys, trustlines, prebuild steps, or `.env` configuration required. `pnpm demo` automatically detects free ports starting from `3042` (Sandbox) and `5173` (Console, passing `--strictPort` so printed URLs are always 100% exact), starts `@orbitguard/mpp-sandbox` (auto-reusing `.env` if present, or auto-provisioning ephemeral Friendbot-funded Testnet accounts + deploying fresh `PqGuardian` and `OrbitGuardAccount` contracts from the verified M1 Protocol 30 Wasm hashes), and launches the Strategy Console:

```sh
pnpm demo
```

Open the printed Console URL (default **`http://127.0.0.1:5173`**) in your browser. Once the sandbox finishes its ~15–25s Friendbot provisioning, its warm in-memory snapshot cache answers `/api/health` in `<20ms` so the Console hydrates straight to `LIVE TESTNET` in `<200ms` with zero false offline flash—unlocking the **Inline Custom Payment Probe**, **Non-Custodial Vault Manager**, **Run Full 4-Act Tour**, live **Policy Settings**, and all 6 interactive scenarios. Press `Ctrl+C` to stop both processes cleanly.

*(Optional: copy [`.env.example`](./.env.example) to `.env` to point at persistent Testnet keys/contracts. Never commit `.env`.)*

### 3. Live Static Preview / Console Only (Browser-Direct Testnet RPC)
```sh
pnpm demo:ui
```
Or open the static GitHub Pages build (`https://breakneo.github.io/earn-orbitguard/`). Without a local sandbox backend, the Console automatically connects directly to public Stellar Testnet Soroban RPC (`https://soroban-testnet.stellar.org`) in **`TESTNET RPC (READ-ONLY)`** mode—reading live on-chain balances, budgets, and allowlists, letting judges attach any `C...` `OrbitGuardAccount` contract ID in `Vaults -> Switcher & Attach`, and keeping the browser-native ML-DSA-65 PQ Lab and CLI/SDK Integrate tabs 100% interactive (falling back to `VERIFIED SNAPSHOT` only when completely offline).

### 4. Run Headless CLI 4-Scenario + Key-Rotation Testnet E2E
```sh
pnpm demo:e2e
```
Provisions fresh ephemeral Testnet instances, executes all 4 policy/governance scenarios + metered streaming + old-key revocation checks, and prints verifiable Stellar Expert URLs.

### 5. Use the `@orbitguard/cli` Command-Line Interface (Zero-Prebuild Cold-Start)
Works immediately after `pnpm install` with zero prior `pnpm build` step. Use `pnpm -s orbitguard` (or `pnpm orbitguard`) to preserve exact exit codes (`0` = settled/ok, `1` = usage/runtime error, `2` = deterministic on-chain policy rejection) with pure JSON stdout when `--json` is passed:
```sh
# 1. Query any deployed Protocol 30 OrbitGuardAccount live on Stellar Testnet
pnpm -s orbitguard status --account CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC --json

# 2. Fetch the running sandbox's allowlisted merchant (when pnpm demo is active)
MERCHANT=$(curl -s http://127.0.0.1:3042/api/health | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.merchants.allowlisted)")

# 3. Provision a fresh non-custodial Testnet vault allowlisting that merchant (writes 0600 vault.orbitguard.json, gitignored)
pnpm -s orbitguard init-vault --daily 20 --per-tx 5 --merchant "$MERCHANT" --out vault.orbitguard.json --json

# 4. Pay an HTTP 402 MPP endpoint via OrbitGuardAccount.__check_auth (settles on the first try; over-cap exits 2)
pnpm -s orbitguard pay http://127.0.0.1:3042/api/market-signal --config vault.orbitguard.json --amount 1.5 --json

# 5. Sign ML-DSA-65 (orbitguard-pq-v1) governance locally from CLI
pnpm -s orbitguard freeze --config vault.orbitguard.json --json
pnpm -s orbitguard rotate-key --config vault.orbitguard.json --json
pnpm -s orbitguard unfreeze --config vault.orbitguard.json --json
```

### 6. Verify Soroban Smart Contracts (Rust)
```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build
```

## Honest Scope & Known Boundaries

- **Protocol 30 Testnet Beta — Unaudited Smart Contracts**: All deployed contracts, Wasm hashes, CLI flows, and console interactions target **Stellar Testnet (Protocol 30 "Bell")** and are **unaudited beta software**. Do not deploy or fund with Mainnet production assets without a full third-party security audit.
- **Non-Custodial Browser Key Scope**: When creating a non-custodial vault in the Console (`Vaults -> Create Non-Custodial`), the FIPS 204 ML-DSA-65 guardian seed is generated strictly in browser memory, only the 1,952-byte public key is sent to `/api/vault/provision`, and all governance digests (`update_policy`, `freeze`, `unfreeze`, `rotate_agent_key`) are signed locally in the browser before relaying via `/api/governance/submit`. Encrypted backups (`*.orbitguard.json`) use Web Crypto PBKDF2-SHA256 (120,000 iterations) + AES-256-GCM. The default quick-start sandbox vault uses ephemeral Friendbot-funded keys solely for zero-setup demo convenience; autonomous Ed25519 agent payment keys remain hot per design and are strictly bounded by on-chain spending caps and allowlists.
- **Protocol 30 Signature Split**: As specified by Stellar Protocol 30, outer transaction source and fee-payer accounts remain Ed25519; post-quantum NIST FIPS 204 **ML-DSA-65** (`env.crypto().ml_dsa_65_verify`, context `orbitguard-pq-v1`) protects high-privilege smart-account governance (`update_policy`, `emergency_freeze`, `unfreeze`, `rotate_agent_key`, `set_delegate_agent`, `rotate_guardian_key`) and CAP-71 delegated recovery.
- **Transparent `@stellar/mpp@0.7.1` Compatibility Adapter**: `@stellar/mpp@0.7.1`'s built-in `charge/server` and `charge/client` target `@stellar/stellar-sdk@^15.1.0` XDR APIs and reject Soroban custom contract account (`C...`) authorizers in `verify-auth.js`. OrbitGuard reuses the official `@stellar/mpp/charge` wire schema (`WWW-Authenticate: Payment` / `Authorization: Payment` / `Payment-Receipt`) and `mppx` runtime while implementing a Protocol 30 `@stellar/stellar-sdk@17.5.0` custom-account credential handler (`packages/mpp-sandbox/src/mpp-method.ts`) so every MPP 402 payment executes `OrbitGuardAccount.__check_auth` on-chain.
- **Zero Secrets in Repository**: `.env`, `.env.orbitguard`, and `*.orbitguard.json` are strictly gitignored. Ephemeral Testnet keys are generated in memory at runtime and funded via Friendbot (or read from gitignored local files).

## Repository Layout

- `contracts/pq-guardian/` — Protocol 30 CAP-87 ML-DSA-65 Guardian contract (Rust)
- `contracts/orbitguard-account/` — Protocol 30 CAP-71 Policy Smart Account contract (Rust)
- `packages/sdk/` — `@orbitguard/sdk` TypeScript SDK (ML-DSA-65, CAP-71 auth, governance prepare/submit, XDR diagnostics, deployment)
- `packages/mpp-sandbox/` — `@orbitguard/mpp-sandbox` HTTP 402 MPP server, non-custodial governance relayer, custom probe & AI Agent E2E runner
- `packages/cli/` — `@orbitguard/cli` Developer & Ops CLI (`status`, `init-vault`, `pay`, `freeze`, `unfreeze`, `rotate-key`)
- `apps/console/` — `@orbitguard/console` Full-Bleed Non-Custodial Strategy Console V4 (Vite + React + TypeScript)
- `scripts/demo.mjs` — One-command `pnpm demo` launcher
- `docs/deployments.testnet.json` — Verified Testnet contract IDs & transaction proofs
- `docs/PROOF_OF_WORK.md` — Submission Proof of Work summary
- `AGENTS.md` — Factual engineering & verification runbook

## License

MIT — see [LICENSE](./LICENSE).

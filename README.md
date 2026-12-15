# OrbitGuard

**Post-Quantum Policy Smart Account for AI Agent MPP & x402 Payments on Stellar (Protocol 30 "Bell")**

> Built from scratch during **Stellar Hacks: Full Orbit** (Dec 15 – Dec 29, 2026).

## What It Does & Who It Is For

Autonomous AI agents increasingly pay for market data, metered LLM inference, and API compute over HTTP `402 Payment Required` (Machine Payments Protocol / x402). Giving an autonomous agent an unrestricted hot wallet creates severe operational risk: prompt injection, looping tool calls, or key exfiltration can drain funds in seconds, and long-lived recovery keys face future quantum threats.

**OrbitGuard** solves this natively on **Stellar Protocol 30 ("Bell")** for AI agent developers, fintech treasury teams, and API merchants:

- **Policy-Bounded Autonomous Spend (CAP-71)**: An AI agent holds only a fast 64-byte Ed25519 signing key bound inside `OrbitGuardAccount.__check_auth`. Every SAC / SEP-41 `transfer`, `approve`, or MPP payment is verified on-chain against a **24-hour rolling daily limit**, a **per-transaction cap** (`max_per_tx`, summed across batched operations), and a **merchant allowlist** (including Protocol 30 CAP-84 `MuxedAddress` support).
- **Post-Quantum Emergency Control (CAP-87 ML-DSA-65)**: High-privilege governance—policy updates, instant emergency freeze, unfreeze, and compromised agent key rotation—is protected by `PqGuardian` using native Protocol 30 NIST FIPS 204 **ML-DSA-65** verification (`env.crypto().ml_dsa_65_verify`, domain context `orbitguard-pq-v1`) with network-bound, contract-bound, monotonic-nonce replay protection.
- **Real HTTP 402 MPP Integration & Zero-Scroll Strategy Console (V2)**: Includes a TypeScript SDK (`@orbitguard/sdk`), a live Stellar HTTP 402 MPP sandbox (`@orbitguard/mpp-sandbox` with live ML-DSA-65 `POST /api/policy/update`), and a zero-scroll single-screen interactive Web Console (`apps/console`) with a pinned top live execution pipeline bar, one-click **Full 4-Act Guided Judge Tour**, live **On-Chain Policy Settings** (`<dialog>` modal), **Browser-Native ML-DSA-65 PQ Lab**, and copyable **SDK Integrate** modal.

## Architecture

```mermaid
flowchart LR
    subgraph Client["Zero-Scroll Strategy Console V2 (apps/console · :5173)"]
        UI["Pinned Execution Bar · 4-Act Tour · 6 Scenarios"]
        MOD["Native <dialog> Modals\nPolicy Settings · PQ Lab · Integrate"]
    end

    subgraph Sandbox["MPP 402 Sandbox & Agent Runner (packages/mpp-sandbox · :3042)"]
        API["MPP-Protected APIs\n/api/market-signal\n/api/stream-inference\n/api/untrusted-vendor"]
        AG["Autonomous AI Agent\n(Ed25519 Signer + mppx 402 Client)"]
        CTRL["Control & Governance API\n/api/health · /api/account/state\n/api/policy/update · /api/demo/run-scenario"]
    end

    subgraph Stellar["Stellar Testnet · Protocol 30 'Bell'"]
        ACCT["OrbitGuardAccount (CAP-71)\n__check_auth Policy Engine\n• 24h Rolling Daily Cap (CAP-88 safe)\n• Per-Tx Cap (max_per_tx)\n• Merchant Allowlist (CAP-84 Muxed)\n• Freeze Switch"]
        PQG["PqGuardian (CAP-87)\nNative FIPS 204 ml_dsa_65_verify\nContext: orbitguard-pq-v1\nMonotonic Nonce + Expiry"]
        SAC["Native XLM SAC Token\ntransfer(account -> merchant)"]
    end

    UI -->|"/api proxy"| CTRL
    MOD -->|"ML-DSA-65 Policy Update"| CTRL
    CTRL --> AG
    AG <-->|"HTTP 402 WWW-Authenticate\nAuthorization: Payment\nPayment-Receipt"| API
    API -->|"Submit CAP-71 AddressV2 Tx"| SAC
    SAC -->|"Invokes __check_auth"| ACCT
    CTRL -->|"ML-DSA-65 Policy / Freeze / Rotate / Unfreeze"| ACCT
    ACCT <-->|"CAP-71 Delegate / authorize_governance"| PQG
```

## Strategy Console V2 Preview

### Zero-Scroll Single-Screen Workspace, Pinned Live Pipeline Bar & 4-Act Judge Tour
![OrbitGuard V2 zero-scroll single-screen console showing pinned top execution pipeline bar, Run Full 4-Act Tour button, single-row KPI strip, 2x2 payment grid, ML-DSA-65 guardian controls, and live scrollable on-chain audit feed](docs/screenshots/console-desktop.png)

### Live On-Chain Policy Settings Modal (ML-DSA-65 `update_policy`)
![OrbitGuard Policy Settings native dialog modal showing live on-chain daily limit, max per-tx cap, one-click Untrusted Vendor allowlist toggle, and ML-DSA-65 on-chain signing button](docs/screenshots/console-policy-modal.png)

### Browser-Native FIPS 204 ML-DSA-65 PQ Lab Modal (Works 100% Offline)
![OrbitGuard PQ Lab modal showing client-side FIPS 204 key generation (1,952 bytes), domain-separated signing (3,309 bytes, orbitguard-pq-v1), verification latency, and 1-bit tamper rejection](docs/screenshots/console-pq-widget.png)

## Verified Stellar Testnet Contracts & Transactions (Protocol 30)

All contract IDs, optimized Wasm hashes, and confirmed transaction hashes are recorded verbatim in [`docs/deployments.testnet.json`](./docs/deployments.testnet.json).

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
No manual keys, trustlines, or `.env` configuration required. `pnpm demo` starts `@orbitguard/mpp-sandbox` on `http://127.0.0.1:3042` (auto-reusing `.env` if present, or auto-provisioning ephemeral Friendbot-funded Testnet accounts + deploying fresh `PqGuardian` and `OrbitGuardAccount` contracts from the verified M1 Protocol 30 Wasm hashes) and launches the Strategy Console on `http://127.0.0.1:5173`:

```sh
pnpm demo
```

Open **`http://127.0.0.1:5173`** in your browser. Wait ~15–25 seconds for Friendbot & Testnet contract provisioning; the status indicator automatically flips from `SNAPSHOT` to `LIVE TESTNET` and unlocks the one-click **Run Full 4-Act Tour**, live **Policy Settings** (`POST /api/policy/update` signed with ML-DSA-65), and all 6 interactive scenarios. Press `Ctrl+C` to stop both processes cleanly.

*(Optional: copy [`.env.example`](./.env.example) to `.env` to point at persistent Testnet keys/contracts. Never commit `.env`.)*

### 3. Run Console Only (Offline / Static Snapshot Preview)
```sh
pnpm demo:ui
```
Renders the Verified Testnet Snapshot baseline with clickable Stellar Expert proof links and the fully functional client-side Browser ML-DSA-65 Inspector—even without a running backend.

### 4. Run Headless CLI 4-Scenario + Key-Rotation Testnet E2E
```sh
pnpm demo:e2e
```
Provisions fresh ephemeral Testnet instances, executes all 4 policy/governance scenarios + metered streaming + old-key revocation checks, and prints verifiable Stellar Expert URLs.

### 5. Verify Soroban Smart Contracts (Rust)
```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build
```

## Honest Scope & Known Boundaries

- **Testnet Preview**: All deployed contracts, Wasm hashes, and live interactive flows target **Stellar Testnet (Protocol 30 "Bell")** and are not audited for Mainnet production funds.
- **Protocol 30 Signature Split**: As specified by Stellar Protocol 30, outer transaction source and fee-payer accounts remain Ed25519; post-quantum NIST FIPS 204 **ML-DSA-65** (`env.crypto().ml_dsa_65_verify`, context `orbitguard-pq-v1`) protects high-privilege smart-account governance (`update_policy`, `emergency_freeze`, `unfreeze`, `rotate_agent_key`, `set_delegate_agent`, `rotate_guardian_key`) and CAP-71 delegated recovery.
- **Transparent `@stellar/mpp@0.7.1` Compatibility Adapter**: `@stellar/mpp@0.7.1`'s built-in `charge/server` and `charge/client` target `@stellar/stellar-sdk@^15.1.0` XDR APIs and reject Soroban custom contract account (`C...`) authorizers in `verify-auth.js`. OrbitGuard reuses the official `@stellar/mpp/charge` wire schema (`WWW-Authenticate: Payment` / `Authorization: Payment` / `Payment-Receipt`) and `mppx` runtime while implementing a Protocol 30 `@stellar/stellar-sdk@17.5.0` custom-account credential handler (`packages/mpp-sandbox/src/mpp-method.ts`) so every MPP 402 payment executes `OrbitGuardAccount.__check_auth` on-chain.
- **Zero Secrets in Repository**: Ephemeral Testnet keys are generated in memory at runtime and funded via Friendbot (or read from gitignored local `.env`). The Browser ML-DSA-65 Inspector generates disposable client-side keys strictly for interactive FIPS 204 verification and never stores or transmits secrets.

## Repository Layout

- `contracts/pq-guardian/` — Protocol 30 CAP-87 ML-DSA-65 Guardian contract (Rust)
- `contracts/orbitguard-account/` — Protocol 30 CAP-71 Policy Smart Account contract (Rust)
- `packages/sdk/` — `@orbitguard/sdk` TypeScript SDK (ML-DSA-65, CAP-71 auth, XDR diagnostics, deployment)
- `packages/mpp-sandbox/` — `@orbitguard/mpp-sandbox` HTTP 402 MPP server & AI Agent E2E runner
- `apps/console/` — `@orbitguard/console` Interactive Strategy Console (Vite + React + TypeScript)
- `scripts/demo.mjs` — One-command `pnpm demo` launcher
- `docs/deployments.testnet.json` — Verified Testnet contract IDs & transaction proofs
- `docs/PROOF_OF_WORK.md` — Submission Proof of Work summary
- `AGENTS.md` — Factual engineering & verification runbook

## License

MIT — see [LICENSE](./LICENSE).

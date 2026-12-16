# AGENTS.md

Operational guide for developers, reviewers, and coding agents working in `breakneo/earn-orbitguard`.

## Project Overview

OrbitGuard is a Post-Quantum Policy Smart Account for autonomous AI Agent HTTP 402 Machine Payments Protocol (MPP) and x402 payments on **Stellar Testnet (Protocol 30 "Bell")**.

- **Smart Contracts (`contracts/`)**: Rust Soroban contracts targeting `soroban-sdk 30.0.0` (`wasm32v1-none`):
  - `contracts/pq-guardian`: CAP-87 FIPS 204 ML-DSA-65 verifier (`env.crypto().ml_dsa_65_verify`, context `orbitguard-pq-v1`), CAP-71 `__check_auth` delegate, replay-protected governance authorization, and guardian key rotation.
  - `contracts/orbitguard-account`: CAP-71 delegated-auth smart account enforcing rolling 24h budget (`daily_limit`), per-transaction cap (`max_per_tx`), merchant allowlist (including CAP-84 `MuxedAddress`), and post-quantum emergency freeze / agent key rotation.
- **TypeScript SDK (`packages/sdk`)**: `@orbitguard/sdk` on `@stellar/stellar-sdk@17.5.0` and `@noble/post-quantum@0.8.0` (`ml_dsa65`). Handles CAP-71 `AddressV2` auth-entry construction, canonical ML-DSA-65 governance digest signing (`prepareGovernanceAction` / `submitSignedGovernanceAction`), XDR `DiagnosticEvent` error decoding, and pure-TS contract deployment from verified Protocol 30 Wasm hashes.
- **MPP Payment Sandbox & Non-Custodial Relayer (`packages/mpp-sandbox`)**: `@orbitguard/mpp-sandbox` HTTP server (`127.0.0.1:3042`) using `mppx` and the `@stellar/mpp/charge` wire schema extended for Soroban custom contract accounts (`C...`). Maintains a warm per-vault in-memory snapshot cache so `GET /api/health` and `GET /api/account/state` return in `<20ms` (`?refresh=1` triggers a live RPC read). Exposes MPP-protected routes (`/api/market-signal`, `/api/stream-inference`, `/api/untrusted-vendor`, `/api/mpp/custom-charge`), custom probe (`/api/payment/custom`), multi-vault management (`/api/vaults`, `/api/vaults/select`, `/api/vault/provision`, `/api/vault/attach`), non-custodial governance relayer (`/api/governance/prepare`, `/api/governance/submit`), and control endpoints (`/api/health`, `/api/account/state`, `/api/policy/update`, `/api/demo/run-scenario`).
- **Developer & Ops CLI (`packages/cli`)**: `@orbitguard/cli` (`pnpm -s orbitguard <command>` / `pnpm orbitguard <command>`, running zero-prebuild via root `tsx --conditions=orbitguard-source packages/cli/src/bin.ts`) providing `status`, `init-vault`, `pay <url>`, `freeze`, `unfreeze`, and `rotate-key` with `--json` structured stdout envelopes, local `0600` vault config files (`*.orbitguard.json`), local ML-DSA-65 governance signing, and preserved exit code `2` mapping for on-chain policy rejections.
- **Full-Bleed Non-Custodial Strategy Console (`apps/console`)**: `@orbitguard/console` Vite + React 19 + TypeScript full-bleed zero-scroll (`100dvh`) mission-control UI (`127.0.0.1:5173` + GitHub Pages static deployment via `.github/workflows/pages.yml`) with browser-direct Stellar Testnet RPC inspection (`TESTNET RPC (READ-ONLY)` via `apps/console/src/lib/directRpc.ts`), browser-held ML-DSA-65 Non-Custodial Vaults (`VaultsModal` + PBKDF2-SHA256/AES-256-GCM encrypted backups), inline Custom Payment Probe, live budget telemetry, 6 one-click Testnet scenarios, 4-Act Guided Judge Tour, live Policy Settings modal, zero-backend browser-native ML-DSA-65 PQ Lab, and an on-chain audit timeline backed by `docs/deployments.testnet.json`.
- **Launcher (`scripts/demo.mjs`)**: One-command runner with automatic `net.createServer()` free-port detection (`CONSOLE_PORT || 5173`, `MPP_SANDBOX_PORT || 3042`, `--strictPort`) starting `@orbitguard/mpp-sandbox` and `@orbitguard/console` concurrently with exact URL reporting and graceful `SIGINT`/`SIGTERM` shutdown.

## Prerequisites

- **Node.js** `>= 22.12.0` and **pnpm** `11.x` (`corepack enable`) — sufficient for SDK, Sandbox, Console, Vitest suite, `pnpm demo`, and `pnpm demo:e2e`.
- **Rust** `>= 1.92.0` with `wasm32v1-none`, `rustfmt`, `clippy`, and **Stellar CLI** `>= 30.0.1` — required only when rebuilding or testing the Soroban Rust contracts.

## Standard Commands

### Install & Offline Verification (Zero Network Required)

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### Rust Smart Contract Verification

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build
```

### Run Live Stellar Testnet Stack

- **Interactive Console + Live Testnet Sandbox (one command)**:
  ```sh
  pnpm demo
  ```
  Opens console on `http://127.0.0.1:5173` and sandbox API on `http://127.0.0.1:3042`. If `.env` is absent, ephemeral Testnet accounts are funded via Friendbot and fresh contracts are instantiated from the verified Protocol 30 Wasm hashes recorded in `docs/deployments.testnet.json`.

- **Console Only (Browser-Direct `TESTNET RPC (READ-ONLY)` with Verified Snapshot Fallback)**:
  ```sh
  pnpm demo:ui
  ```
  Connects directly from the browser to public Stellar Testnet Soroban RPC (`https://soroban-testnet.stellar.org`) in `TESTNET RPC (READ-ONLY)` mode—inspecting live on-chain balances, budgets, and allowlists, letting users attach any `C...` `OrbitGuardAccount` contract ID in `Vaults`, and keeping the browser-native ML-DSA-65 PQ Lab fully usable without a running backend (falling back to `docs/deployments.testnet.json` `VERIFIED SNAPSHOT` only when offline).

- **Headless CLI 4-Scenario + Key-Rotation Testnet E2E**:
  ```sh
  pnpm demo:e2e
  ```

- **Developer & Ops CLI (`@orbitguard/cli`)**:
  ```sh
  pnpm -s orbitguard status --account CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC --json
  pnpm -s orbitguard init-vault --daily 20 --per-tx 5 --merchant <ALLOWLISTED_MERCHANT_G_ADDRESS> --out vault.orbitguard.json --json
  pnpm -s orbitguard pay http://127.0.0.1:3042/api/market-signal --config vault.orbitguard.json --amount 1.5 --json
  pnpm -s orbitguard freeze --config vault.orbitguard.json --json
  pnpm -s orbitguard rotate-key --config vault.orbitguard.json --json
  pnpm -s orbitguard unfreeze --config vault.orbitguard.json --json
  ```

## Key Data & Evidence Files

- `docs/deployments.testnet.json`: Authoritative record of verified Stellar Testnet Contract IDs, Wasm hashes, M1 governance transactions, and M2 live `pnpm demo:e2e` transaction hashes.
- `.env.example`: Zero-secret configuration template. Never commit `.env`, `.env.orbitguard`, `*.orbitguard.json`, private keys, or seed phrases.

## Technical Guardrails & Boundaries

- **Soroban Wasm Builds**: Always use `stellar contract build` (not raw `cargo build --target wasm32v1-none`) because `soroban-sdk 30.0.0` enforces Stellar CLI `>= 30.0.0`.
- **FIPS 204 Context**: `PqGuardian` enforces exact context bytes `orbitguard-pq-v1`. Changing context bytes invalidates on-chain CAP-87 verification.
- **Testnet Beta & Unaudited Posture**: Contracts, CLI, and demo scripts target Stellar Testnet (`Test SDF Network ; September 2015`) and are **unaudited beta software** — do not use for Mainnet production funds. Outer transaction source/fee-payer accounts remain Ed25519 per Protocol 30; ML-DSA-65 protects smart-account governance actions.
- **Browser Testing**: Any automated browser check should launch with `--mute-audio` and preserve zero console/page errors across desktop (`1440x900`) and mobile (`390x844`) viewports.

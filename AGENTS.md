# AGENTS.md

Operational guide for developers, reviewers, and coding agents working in `breakneo/earn-orbitguard`.

## Project Overview

OrbitGuard is a Post-Quantum Policy Smart Account for autonomous AI Agent HTTP 402 Machine Payments Protocol (MPP) and x402 payments on **Stellar Testnet (Protocol 30 "Bell")**.

- **Smart Contracts (`contracts/`)**: Rust Soroban contracts targeting `soroban-sdk 30.0.0` (`wasm32v1-none`):
  - `contracts/pq-guardian`: CAP-87 FIPS 204 ML-DSA-65 verifier (`env.crypto().ml_dsa_65_verify`, context `orbitguard-pq-v1`), CAP-71 `__check_auth` delegate, replay-protected governance authorization, and guardian key rotation.
  - `contracts/orbitguard-account`: CAP-71 delegated-auth smart account enforcing rolling 24h budget (`daily_limit`), per-transaction cap (`max_per_tx`), merchant allowlist (including CAP-84 `MuxedAddress`), and post-quantum emergency freeze / agent key rotation.
- **TypeScript SDK (`packages/sdk`)**: `@orbitguard/sdk` on `@stellar/stellar-sdk@17.5.0` and `@noble/post-quantum@0.8.0` (`ml_dsa65`). Handles CAP-71 `AddressV2` auth-entry construction, canonical ML-DSA-65 governance digest signing, XDR `DiagnosticEvent` error decoding, and pure-TS contract deployment from verified Protocol 30 Wasm hashes.
- **MPP Payment Sandbox (`packages/mpp-sandbox`)**: `@orbitguard/mpp-sandbox` HTTP server (`127.0.0.1:3042`) using `mppx` and the `@stellar/mpp/charge` wire schema extended for Soroban custom contract accounts (`C...`). Exposes MPP-protected routes (`/api/market-signal`, `/api/stream-inference`, `/api/untrusted-vendor`) and control endpoints (`/api/health`, `/api/account/state`, `/api/demo/run-scenario`).
- **Interactive Strategy Console (`apps/console`)**: `@orbitguard/console` Vite + React 19 + TypeScript mission-control UI (`127.0.0.1:5173`) with live budget telemetry, 6 one-click Testnet scenarios, a zero-backend browser-native ML-DSA-65 inspector, and an on-chain audit timeline backed by `docs/deployments.testnet.json`.
- **Launcher (`scripts/demo.mjs`)**: One-command runner starting `@orbitguard/mpp-sandbox` (`127.0.0.1:3042`) and `@orbitguard/console` (`127.0.0.1:5173`) concurrently with graceful `SIGINT`/`SIGTERM` shutdown.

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

- **Console Only (Offline / Verified Testnet Snapshot Mode)**:
  ```sh
  pnpm demo:ui
  ```
  Renders verified Testnet data from `docs/deployments.testnet.json` and keeps the browser-native ML-DSA-65 Inspector fully usable without a running backend.

- **Headless CLI 4-Scenario + Key-Rotation Testnet E2E**:
  ```sh
  pnpm demo:e2e
  ```

## Key Data & Evidence Files

- `docs/deployments.testnet.json`: Authoritative record of verified Stellar Testnet Contract IDs, Wasm hashes, M1 governance transactions, and M2 live `pnpm demo:e2e` transaction hashes.
- `.env.example`: Zero-secret configuration template. Never commit `.env`, private keys, or seed phrases.

## Technical Guardrails & Boundaries

- **Soroban Wasm Builds**: Always use `stellar contract build` (not raw `cargo build --target wasm32v1-none`) because `soroban-sdk 30.0.0` enforces Stellar CLI `>= 30.0.0`.
- **FIPS 204 Context**: `PqGuardian` enforces exact context bytes `orbitguard-pq-v1`. Changing context bytes invalidates on-chain CAP-87 verification.
- **Testnet Scope**: Contracts and demo scripts target Stellar Testnet (`Test SDF Network ; September 2015`). Outer transaction source/fee-payer accounts remain Ed25519 per Protocol 30; ML-DSA-65 protects smart-account governance actions.
- **Browser Testing**: Any automated browser check should launch with `--mute-audio` and preserve zero console/page errors across desktop (`1440x900`) and mobile (`390x844`) viewports.

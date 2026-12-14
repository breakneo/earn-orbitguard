# OrbitGuard — PROGRESS.md

> **Hackathon**: Stellar Hacks: Full Orbit ($10,000 XLM, 2026-12-15 00:00 ~ 2026-12-30 04:00 UTC+8)
> **Linear**: `NEO-124` | **Orca Item**: `#168`
> **Target Baseline**: Protocol 30 "Bell" (`Stellar CLI 30.0.1`, `soroban-sdk 30.0.0`, `@stellar/stellar-sdk 17.4.0`, Node `>= 22.12`)
> **Judging Weights**: Working product 30% (tie-breaker) · Innovation 25% · Market fit 25% · Code quality 20%

## Architecture Scope (Plan A: OrbitGuard)

Post-Quantum Policy Smart Account for AI Agent MPP/x402 Payments on Stellar Protocol 30:
1. **Soroban Rust Smart Contracts (`contracts/`)** — built on `soroban-sdk 30.0.0`:
   - **CAP-71 Delegated Auth Smart Account (`orbitguard-account`)**: delegates `__check_auth` to an active Ed25519 Agent signer or registered CAP-71 delegate while enforcing on-chain spending policies (24h rolling budget safe under Protocol 30 CAP-88 equal whole-second timestamps, per-transaction cap across batched calls, merchant allowlist with CAP-84 `MuxedAddress` support, freeze state).
   - **CAP-87 ML-DSA-65 Post-Quantum Guardian (`pq-guardian`)**: verifies NIST FIPS 204 ML-DSA-65 signatures natively via Protocol 30 host functions (`env.crypto().ml_dsa_65_verify`, context `orbitguard-pq-v1`) both via CAP-71 `__check_auth` and via replay-protected explicit governance (`authorize_governance` with network ID + contract binding + monotonic per-account nonce + expiry).
2. **Real Agent Payment Sandbox (`packages/mpp-sandbox/` & `packages/sdk/`)**:
   - TypeScript SDK wrapping `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` (`ml_dsa65`), and `@stellar/mpp` (Charge + Session intents).
   - Live local MPP-protected API server + autonomous Agent payer CLI/runner that executes 4 verifiable end-to-end flows on Stellar Testnet:
     1) Allowlisted within-budget MPP payment succeeds & settles on-chain;
     2) Over-daily-budget or over-per-tx-cap payment is rejected on-chain by Soroban policy contract;
     3) Non-allowlisted merchant payment is rejected on-chain;
     4) Browser/CLI ML-DSA-65 post-quantum guardian signature freezes or rotates the compromised Agent key on-chain, immediately blocking subsequent agent spend.
3. **Interactive Strategy Console (`apps/console/`)**:
   - Clean, responsive Web UI built with modern Web best practices (`gemini-frontend-design` + `modern-web-guidance`), showing live daily budget meter, merchant allowlist, live 4-scenario Testnet simulator, ML-DSA-65 guardian controls, and clickable Stellar Lab / Stellar Expert Testnet transaction verification links.
   - Zero secrets in repo; `.env.example` + one-command `pnpm demo` startup; honest disclosure of any Testnet-only or preview boundaries.

## Milestones & Mandatory Verification Gates

- [x] **M1 (D1–D4: 12-15 ~ 12-18)**: Protocol 30 Soroban Rust contracts (`orbitguard-account` + `pq-guardian`) + 22 unit/integration/CAP-71/CAP-87/proptest tests (`cargo test`) + GitHub Actions CI + real Stellar Testnet deployment (`docs/deployments.testnet.json`) with verified Contract IDs (`CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G`, `CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC`) & 8 confirmed Testnet transactions including live ML-DSA-65 `update_policy`, `emergency_freeze`, `unfreeze`, and `rotate_agent_key`.
- [x] **M2 (D5–D8: 12-19 ~ 12-22)**: Root pnpm workspace + `@orbitguard/sdk` (`@stellar/stellar-sdk 17.5.0`, `@noble/post-quantum` ML-DSA-65 with Rust-verified cross-language digest vectors, CAP-71 `AddressV2` / `AddressWithDelegates` auth-entry signing, XDR `DiagnosticEvent` error decoding) + `@orbitguard/mpp-sandbox` (`mppx` + `@stellar/mpp/charge` wire schema extended for Soroban custom contract accounts `C...`, HTTP 402 endpoints `/api/market-signal`, `/api/stream-inference`, `/api/untrusted-vendor`, M3 control APIs `/api/health`, `/api/account/state`, `/api/demo/run-scenario`) + 19 deterministic Vitest tests + GitHub Actions Node 22 CI job + live Stellar Testnet `pnpm demo:e2e` run passing all 4 scenarios + metered stream + ML-DSA-65 rotate & unfreeze (`docs/deployments.testnet.json`).
- [x] **M3 (D9–D12: 12-23 ~ 12-26)**: Interactive Strategy Console (`apps/console`, Vite + React 19 + TypeScript + institutional dark aerospace telemetry CSS following `gemini-frontend-design` & `modern-web-guidance`) + one-command `pnpm demo` launcher (`scripts/demo.mjs`) + combined `pq_rotate_and_unfreeze` & `revokedAgentKeys` sandbox support + 22 offline Vitest tests (packages + console UI + browser ML-DSA-65) + live muted headless Chromium verification across desktop (`1440×900`) and mobile (`390×844`) with 0 console/page errors, live Testnet `Allowed MPP Charge` settlement, and crisp screenshots (`docs/screenshots/console-desktop.png`, `docs/screenshots/console-pq-widget.png`).
- [x] **M4 (D13–D15: 12-27 ~ 12-29)**: Clean-room verification (`pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build` + `cargo fmt/clippy/test`), polished judge-ready `README.md` (architecture Mermaid diagram, screenshots, verified Testnet contract/tx table, `How to Run`, honest scope boundaries), `AGENTS.md`, `docs/PROOF_OF_WORK.md`, updated GitHub Actions CI covering Rust + SDK + Sandbox + Console, and squash-merged PR into `main`.

## Protocol 30 / SDK 30 Notes for M2 & M3
- **CAP-71 Address-Bound Preimage**: `SorobanCredentials::AddressV2` and `SorobanCredentials::AddressWithDelegates` sign `HashIdPreimage::SorobanAuthorizationWithAddress` (which includes `address`), whereas legacy `SorobanCredentials::Address` signs `HashIdPreimage::SorobanAuthorization`. Verified live on Stellar Testnet with `@stellar/stellar-sdk 17.5.0` (`authorizeEntry` + `useUpgradedAuth=true`).
- **CAP-87 FIPS 204 Context**: `PqGuardian` enforces FIPS 204 context `b"orbitguard-pq-v1"`. In `@noble/post-quantum` (`0.8.0`), pass `{ context: new TextEncoder().encode("orbitguard-pq-v1") }` to `ml_dsa65.sign(digest, secretKey, { context })`. Cross-language digest parity verified byte-for-byte against all 6 live Testnet `preview_*_digest` views.
- **`@stellar/mpp@0.7.1` Smart-Account Boundary (Transparent Adapter)**: `@stellar/mpp@0.7.1`'s default `charge/server` & `charge/client` target `@stellar/stellar-sdk@^15.1.0` XDR method APIs and reject Soroban custom contract account (`C...`) authorizers in `verify-auth.js`. `packages/mpp-sandbox/src/mpp-method.ts` uses the official `@stellar/mpp/charge` `Method` wire schema and `mppx` `Mppx` runtime, paired with a Protocol 30 `@stellar/stellar-sdk@17.5.0` credential handler so every HTTP 402 payment settles through `OrbitGuardAccount.__check_auth` on-chain.
- **Soroban `__check_auth` Error Diagnostics**: When `OrbitGuardAccount.__check_auth` rejects, Soroban RPC wraps the top-level `sim.error` as `Error(Auth, InvalidAction)` while emitting the specific `ScError::Contract(#N)` or `ScError::Crypto(InvalidInput)` inside `sim.events` (`DiagnosticEvent[]`). `@orbitguard/sdk`'s `parseContractError` inspects `diagnosticEvents` directly to decode exact policy rejection codes (`ACCOUNT_FROZEN`, `PER_TX_CAP_EXCEEDED`, `DAILY_LIMIT_EXCEEDED`, `MERCHANT_NOT_ALLOWLISTED`, `INVALID_AGENT_SIG`).
- **M3 Console API Surface Ready**: `pnpm dev:sandbox` serves CORS-enabled JSON endpoints on `http://127.0.0.1:3042`: `GET /api/health`, `GET /api/account/state`, `POST /api/market-signal`, `POST /api/stream-inference`, `POST /api/untrusted-vendor`, and `POST /api/demo/run-scenario`.
- **CAP-88 Timestamps**: Soroban `env.ledger().timestamp()` retains whole-second resolution even though Protocol 30 ledger headers carry millisecond close times; consecutive ledgers may share the same whole-second timestamp. `OrbitGuardAccount` handles equal consecutive timestamps safely without premature window resets.
- **Build Requirement**: `soroban-sdk 30.0.0` `build.rs` enforces building Wasm via `stellar contract build` (Stellar CLI `>= 30.0.0`) rather than raw `cargo build --target wasm32v1-none`.
- **CLI Option Encoding**: Passing `Option<Address>` arguments (like `--token`) via `stellar contract deploy/invoke` requires JSON-quoted strings (`'"C..."'`).

## Mandatory Engineering & Security Rules
- Pure software feature branches: must pass all tests & green GitHub Actions CI before automatic `gh pr create --fill && gh pr merge --squash --delete-branch`.
- Never commit private keys, seed phrases, or real secrets. Testnet demo keys must be generated ephemerally via Friendbot or read from local `.env` (gitignored).
- Never use paid Aliyun DashScope APIs.
- All Playwright/browser E2E scripts must pass `--mute-audio` and silence `window.speechSynthesis.speak`.
- Strictly obey Stellar Hacks Official Rules Section 5: zero hidden judge instructions, zero fake or borrowed on-chain hashes, honest documentation of all boundaries.

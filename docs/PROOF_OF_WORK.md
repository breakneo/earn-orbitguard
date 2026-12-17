# OrbitGuard — Proof of Work Summary

## Superteam Earn / Portfolio Submission Fields

- **Project Title**: `OrbitGuard`
- **Short English Description (170 / 180 chars)**:
  `Post-quantum policy smart account on Stellar Protocol 30 bounding AI agent HTTP 402 MPP payments via CAP-71 spending caps, allowlists, and CAP-87 ML-DSA-65 freeze/rotate.`
- **Skills**: `Blockchain`, `Smart Contracts`, `Rust`, `TypeScript`, `Frontend`
- **Sub Skills**: `Soroban`, `Stellar Protocol 30`, `Post-Quantum Cryptography (ML-DSA-65)`, `HTTP 402 / MPP`, `React`, `Vite`
- **Repository Link**: `https://github.com/breakneo/earn-orbitguard`
- **Submission / Demo Links**:
  - `OrbitGuardAccount` (Testnet M1 Base): `https://stellar.expert/explorer/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC`
  - `PqGuardian` (Testnet M1 Base): `https://stellar.expert/explorer/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G`
  - Live E2E Verified `OrbitGuardAccount` (M2): `https://stellar.expert/explorer/testnet/contract/CD3AORDIIYRXO5RT3YIQMNBBN2RVKWVI5EWDMY724LTZXNQQFAXMMDDS`
  - Live E2E Verified `PqGuardian` (M2): `https://stellar.expert/explorer/testnet/contract/CBMW3CXJLQVKOU22WOH4FAVTLWN7VEHYHEH4XIFVS3ZWLI3UTUJTH22G`
  - Live Static Preview (GitHub Pages `TESTNET RPC (READ-ONLY)`): `https://breakneo.github.io/earn-orbitguard/`
  - DoraHacks Official Submission (`Approved`, `Default Track`): `https://dorahacks.io/build/55105`
  - 92s Narrated & Subtitled Live Demo Video (YouTube): `https://youtu.be/1I2zvivaD2Y`

## Delivered Evidence Checklist (4-Pillar V4 Architecture)

1. **Soroban Protocol 30 Smart Contracts (`contracts/`)**:
   - `contracts/pq-guardian` (9,847 B optimized Wasm) & `contracts/orbitguard-account` (28,478 B optimized Wasm)
   - 22 Rust unit, integration, CAP-71, CAP-87, and property tests passing (`cargo test --workspace`)
   - Deployed live on Stellar Testnet with 8 confirmed M1 deployment & ML-DSA-65 governance transactions (`docs/deployments.testnet.json`; Horizon UTC `2026-12-14T16:31Z–17:03Z` = `2026-12-15 00:31–01:03 UTC+8`, strictly within the hackathon window)
2. **Protocol 30 TypeScript SDK, HTTP 402 MPP Sandbox & Non-Custodial Relayer (`packages/sdk`, `packages/mpp-sandbox`)**:
   - Cross-language ML-DSA-65 (`@noble/post-quantum`) digest parity verified byte-for-byte against live Testnet Rust contract views
   - Real HTTP 402 `WWW-Authenticate: Payment` / `Authorization: Payment` / `Payment-Receipt` negotiation invoking `OrbitGuardAccount.__check_auth` via CAP-71 `AddressV2`
   - Non-custodial governance prepare/submit relayer (`/api/governance/prepare`, `/api/governance/submit`), multi-vault provisioning & external contract attach (`/api/vault/provision`, `/api/vault/attach`, `/api/vaults`), and inline live Custom Payment Probe (`/api/payment/custom`, `/api/mpp/custom-charge`)
   - Full live Stellar Testnet `pnpm demo:e2e` run proving allowlisted settlement, metered inference streaming, `PER_TX_CAP_EXCEEDED #4`, `MERCHANT_NOT_ALLOWLISTED #6`, `ACCOUNT_FROZEN #1`, ML-DSA-65 key rotation, and `INVALID_AGENT_SIG` revocation
3. **Developer & Ops CLI (`packages/cli` — `@orbitguard/cli`)**:
   - Scriptable CLI implementing `status`, `init-vault`, `pay <url>`, `freeze`, `unfreeze`, and `rotate-key` with `--json` structured envelopes, `0600` local config persistence (`*.orbitguard.json`), local ML-DSA-65 signing, and exit-code `2` mapping for on-chain policy rejections
   - Live Stellar Testnet query verified via `pnpm orbitguard status --account CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC --json`
4. **Full-Bleed Non-Custodial Strategy Console V4, Browser-Direct Testnet RPC Preview & One-Command Launcher (`apps/console`, `scripts/demo.mjs`)**:
   - Full-bleed edge-to-edge zero-scroll (`100dvh`) mission-control UI (`apps/console`) with `<200ms` live Testnet hydration, browser-direct Stellar Testnet Soroban RPC inspection (`TESTNET RPC (READ-ONLY)` via `apps/console/src/lib/directRpc.ts`, deployed to GitHub Pages via `.github/workflows/pages.yml`) with graceful offline `VERIFIED SNAPSHOT` fallback, Non-Custodial Browser ML-DSA-65 Vault Manager (`VaultsModal` with PBKDF2-SHA256 + AES-256-GCM encrypted backups & safe non-secret `.env.orbitguard` export), Inline Custom Payment Probe, 6 interactive scenario triggers, 4-Act Guided Judge Tour, Live On-Chain Policy Settings (signed locally in browser memory), Browser PQ Lab, and On-Chain Audit Feed
   - One-command `pnpm demo` launching both `@orbitguard/mpp-sandbox` (`127.0.0.1:3042`) and `@orbitguard/console` (`127.0.0.1:5173`) with automatic free-port detection (`--strictPort`) and clean Ctrl+C teardown
   - Verified in muted headless Chromium across `1920×1080`, `1440×900`, `1280×800`, and `390×844` with full-bleed zero-scroll geometry, 0 console errors, 0 page errors, and crisp English-locale screenshots saved at `docs/screenshots/console-desktop.png`, `docs/screenshots/console-vault-modal.png`, `docs/screenshots/console-policy-modal.png`, and `docs/screenshots/console-pq-widget.png`
5. **Judge-Ready Packaging, Honest Security Posture & Green CI**:
   - 37 deterministic Vitest tests across 11 files (SDK contract-scoped error decoding + MPP Sandbox + Non-Custodial Relayer + CLI + Console UI + Browser Keystore + Direct Testnet RPC) + 22 Rust tests passing
   - `README.md`, `AGENTS.md`, `.env.example` (zero secrets; `.env.orbitguard` and `*.orbitguard.json` gitignored), honest **Protocol 30 Testnet Beta — Unaudited Smart Contracts** disclosure, and GitHub Actions CI covering Rust (`fmt`, `clippy`, `test`, `stellar contract build`) + Node 22 (`typecheck`, `lint`, `test`, `build`, CLI smoke check)

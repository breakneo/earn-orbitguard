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
  - DoraHacks / Demo Video Link: `<INSERT_SUBMISSION_OR_VIDEO_URL>`

## Delivered Evidence Checklist

1. **Soroban Protocol 30 Smart Contracts (`contracts/`)**:
   - `contracts/pq-guardian` (9,847 B optimized Wasm) & `contracts/orbitguard-account` (28,478 B optimized Wasm)
   - 22 Rust unit, integration, CAP-71, CAP-87, and property tests passing (`cargo test --workspace`)
   - Deployed live on Stellar Testnet with 8 confirmed M1 deployment & ML-DSA-65 governance transactions (`docs/deployments.testnet.json`)
2. **Protocol 30 TypeScript SDK & HTTP 402 MPP Sandbox (`packages/sdk`, `packages/mpp-sandbox`)**:
   - Cross-language ML-DSA-65 (`@noble/post-quantum`) digest parity verified byte-for-byte against live Testnet Rust contract views
   - Real HTTP 402 `WWW-Authenticate: Payment` / `Authorization: Payment` / `Payment-Receipt` negotiation invoking `OrbitGuardAccount.__check_auth` via CAP-71 `AddressV2`
   - Full live Stellar Testnet `pnpm demo:e2e` run proving allowlisted settlement, metered inference streaming, `PER_TX_CAP_EXCEEDED #4`, `MERCHANT_NOT_ALLOWLISTED #6`, `ACCOUNT_FROZEN #1`, ML-DSA-65 key rotation, and `INVALID_AGENT_SIG` revocation
3. **Interactive Strategy Console & One-Command Launcher (`apps/console`, `scripts/demo.mjs`)**:
   - Responsive institutional mission-control UI (`apps/console`) with live Testnet hydration, graceful offline Verified Testnet Snapshot fallback, 6 interactive scenario triggers, client-side Browser ML-DSA-65 Inspector (`1,952 B` PK / `3,309 B` Sig / `orbitguard-pq-v1`), and responsive On-Chain Audit Timeline
   - One-command `pnpm demo` launching both `@orbitguard/mpp-sandbox` (`127.0.0.1:3042`) and `@orbitguard/console` (`127.0.0.1:5173`) with clean Ctrl+C teardown
   - Verified in muted headless Chromium across desktop (`1440x900`) and mobile (`390x844`) with 0 console errors, 0 page errors, and screenshots saved at `docs/screenshots/console-desktop.png` and `docs/screenshots/console-pq-widget.png`
4. **Judge-Ready Packaging & Green CI**:
   - `README.md` with Mermaid architecture diagram, screenshots, verified Testnet tables, `How to Run`, and honest scope boundaries
   - `AGENTS.md` runbook, `.env.example` (zero secrets), and GitHub Actions CI covering Rust (`fmt`, `clippy`, `test`, `stellar contract build`) + Node 22 (`typecheck`, `lint`, `test`, `build`)

# OrbitGuard — PROGRESS.md

> **Hackathon**: Stellar Hacks: Full Orbit ($10,000 XLM, 2026-12-15 00:00 ~ 2026-12-30 04:00 UTC+8)
> **Linear**: `NEO-124` | **Orca Item**: `#168`
> **Target Baseline**: Protocol 30 "Bell" (`Stellar CLI 30.0.1`, `soroban-sdk 30.0.0`, `@stellar/stellar-sdk 17.4.0`, Node `>= 22.12`)
> **Judging Weights**: Working product 30% (tie-breaker) · Innovation 25% · Market fit 25% · Code quality 20%

## Architecture Scope (Plan A: OrbitGuard)

Post-Quantum Policy Smart Account for AI Agent MPP/x402 Payments on Stellar Protocol 30:
1. **Soroban Rust Smart Contracts (`contracts/`)** — built on `soroban-sdk 30.0.0`:
   - **CAP-71 Delegated Auth Smart Account (`orbitguard-account`)**: delegates `__check_auth` to an active Ed25519 Agent signer while enforcing on-chain spending policies (daily rolling budget using Protocol 30 millisecond timestamps, per-transaction cap, merchant allowlist, freeze state).
   - **CAP-87 ML-DSA-65 Post-Quantum Guardian (`pq-guardian`)**: verifies NIST FIPS 204 ML-DSA-65 signatures natively via Protocol 30 host functions to authorize high-privilege governance operations (emergency freeze/unfreeze, compromised agent key rotation, policy cap updates).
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

- [ ] **M1 (D1–D4: 12-15 ~ 12-18)**: Protocol 30 Soroban Rust contracts (`orbitguard-account` + `pq-guardian`) + unit/property tests (`cargo test`) + GitHub Actions CI + real Stellar Testnet deployment with verified Contract IDs & Transaction Hashes.
- [ ] **M2 (D5–D8: 12-19 ~ 12-22)**: TypeScript SDK (`@noble/post-quantum` ML-DSA-65 + Stellar SDK 17.4.0) + `@stellar/mpp` Charge & Session sandbox server/agent + automated E2E verification script against Testnet.
- [ ] **M3 (D9–D12: 12-23 ~ 12-26)**: Interactive Strategy Console (`apps/console`) + Playwright muted (`--mute-audio`) & `ego lite` UI/E2E visual & functional verification + Stellar Lab live links.
- [ ] **M4 (D13–D15: 12-27 ~ 12-29)**: Clean-room `git clone` reproducibility test (judge perspective), polished `README.md` (`How to run` section) & `AGENTS.md`, Proof of Work template, handoff packaging for `bot:Trinity` DoraHacks submission before 12-29 12:00 UTC+8.

## Mandatory Engineering & Security Rules
- Pure software feature branches: must pass all tests & green GitHub Actions CI before automatic `gh pr create --fill && gh pr merge --squash --delete-branch`.
- Never commit private keys, seed phrases, or real secrets. Testnet demo keys must be generated ephemerally via Friendbot or read from local `.env` (gitignored).
- Never use paid Aliyun DashScope APIs.
- All Playwright/browser E2E scripts must pass `--mute-audio` and silence `window.speechSynthesis.speak`.
- Strictly obey Stellar Hacks Official Rules Section 5: zero hidden judge instructions, zero fake or borrowed on-chain hashes, honest documentation of all boundaries.

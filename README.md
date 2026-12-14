# OrbitGuard

**Post-Quantum Policy Smart Account for AI Agent MPP & x402 Payments on Stellar (Protocol 30 "Bell")**

> Built from scratch during **Stellar Hacks: Full Orbit** (Dec 15 – Dec 29, 2026).

## Status

- **M1 (Completed)**: Protocol 30 Soroban Rust contracts (`pq-guardian` + `orbitguard-account`), 22 unit / integration / CAP-71 / CAP-87 / property tests, GitHub Actions CI, and live Stellar Testnet deployment with verified on-chain ML-DSA-65 governance transactions.
- **M2 (Completed)**: TypeScript SDK (`packages/sdk`, `@stellar/stellar-sdk 17.5.0` + `@noble/post-quantum` ML-DSA-65) and real HTTP 402 MPP Agent Payment Sandbox (`packages/mpp-sandbox`, `mppx` + `@stellar/mpp/charge` wire protocol extended for Soroban custom accounts), 19 offline Vitest tests, Node 22 CI, and live Stellar Testnet 4-scenario + key-rotation E2E verification.
- **M3–M4 (Next)**: Interactive Strategy Console (`apps/console`) and clean-room judge packaging.

## Architecture

OrbitGuard splits day-to-day autonomous agent payments from high-privilege post-quantum governance across four layers:

1. **`contracts/pq-guardian` (`PqGuardian`) — Protocol 30 CAP-87 ML-DSA-65 Guardian**
   - Uses native Protocol 30 FIPS 204 ML-DSA-65 verification (`env.crypto().ml_dsa_65_verify`) with explicit domain-separation context `orbitguard-pq-v1`.
   - Implements `CustomAccountInterface` (`__check_auth`) so it can serve as a native **CAP-71 delegated signer** for `OrbitGuardAccount`.
   - Provides replay-protected explicit governance authorization (`authorize_governance`) binding Stellar network ID, guardian contract address, target smart account address, monotonic per-account nonce, expiry timestamp, and canonical action hash.
   - Supports post-quantum self-rotation (`rotate_guardian_key`).

2. **`contracts/orbitguard-account` (`OrbitGuardAccount`) — CAP-71 Policy Smart Account**
   - Implements Soroban `CustomAccountInterface` (`__check_auth`) supporting:
     - **Ed25519 AI Agent Signer (`AccountSignature::Agent`)**: fast, compact 64-byte authorization strictly bounded by on-chain spending rules.
     - **CAP-71 Delegated Auth (`AccountSignature::Delegated`)**: forwards authorization via `env.custom_account().get_delegated_signers()` + `delegate_auth()` to either `PqGuardian` (full ML-DSA-65 governance & emergency recovery override) or an optional policy-constrained delegate signer contract.
   - Enforces on-chain spending controls across SAC / SEP-41 `transfer` & `approve` (including Protocol 30 **CAP-84 `MuxedAddress`** recipients) and MPP/x402 `pay`/`settle` calls:
     - **Per-transaction cap** (`max_per_tx`, enforced across batched calls within one transaction)
     - **Rolling 24h window budget cap** (`daily_limit`, 86,400s window, overflow-safe `checked_add`, safe under Protocol 30 **CAP-88** equal whole-second consecutive ledger timestamps)
     - **Merchant allowlist** (`allowlist`, O(1) persistent lookup + UI-enumerable list)
     - **Emergency freeze switch** (`frozen`, immediately blocks all agent spend)

3. **`packages/sdk` (`@orbitguard/sdk`) — Protocol 30 TypeScript SDK**
   - `@noble/post-quantum` (`ml_dsa65`) keygen, signing, and verification enforcing FIPS 204 context `orbitguard-pq-v1`, plus canonical governance action digest builders verified byte-for-byte against all 6 live Testnet Rust `preview_*_digest` vectors.
   - `OrbitGuardClient` on `@stellar/stellar-sdk@17.5.0`: live state queries (`getConfig`, `getPolicy`, `getSpendState`, `getAllowlist`, `isAllowlisted`, `getGuardianNonce`, `getSnapshot`), CAP-71 `AddressV2` / `AddressWithDelegates` auth-entry construction & signing, ML-DSA-65 governance execution (`updatePolicy`, `emergencyFreeze`, `unfreeze`, `rotateAgentKey`, `setDelegateAgent`), and XDR `DiagnosticEvent` policy error decoding (`PER_TX_CAP_EXCEEDED`, `DAILY_LIMIT_EXCEEDED`, `MERCHANT_NOT_ALLOWLISTED`, `ACCOUNT_FROZEN`, `INVALID_AGENT_SIG`, etc.).
   - Pure-TypeScript Testnet contract provisioning from verified M1 Protocol 30 Wasm hashes via `Operation.createCustomContract`.

4. **`packages/mpp-sandbox` (`@orbitguard/mpp-sandbox`) — Real Stellar MPP 402 Sandbox & Agent Runner**
   - Implements real HTTP `402 Payment Required` (`WWW-Authenticate: Payment` / `Authorization: Payment` / `Payment-Receipt`) negotiation using `mppx` and the official `@stellar/mpp/charge` wire schema, extended for Protocol 30 `@stellar/stellar-sdk@17.5.0` and Soroban custom contract account (`C...`) payers.
   - Exposes MPP-protected endpoints (`POST /api/market-signal`, `POST /api/stream-inference`, `POST /api/untrusted-vendor`) and M3-ready control APIs (`GET /api/health`, `GET /api/account/state`, `POST /api/demo/run-scenario`).

## Verified Stellar Testnet Deployment & Live E2E Evidence (Protocol 30)

Full deployment metadata, Horizon URLs, and M2 live E2E proof are recorded in [`docs/deployments.testnet.json`](./docs/deployments.testnet.json).

### M1 Base Contracts (Testnet)

| Contract | Testnet Contract ID | Optimized Wasm Hash | Explorer |
| --- | --- | --- | --- |
| `pq-guardian` | `CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G` | `a9f79052a950c0ee0520d40cd82a8da03c53c4501b9fe7c7a31707caad676d32` (9,847 B) | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) · [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) |
| `orbitguard-account` | `CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC` | `a044ef3d820f61048f3627bc96e4789b2918efcd9ab196c2181b56ce6f2e8bda` (28,478 B) | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) · [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) |

### M2 Live Testnet `pnpm demo:e2e` Verification Run

Deployed ephemeral demo instances from the verified M1 Wasm hashes (`PqGuardian`: [`CBMW3CXJ...UJTH22G`](https://stellar.expert/explorer/testnet/contract/CBMW3CXJLQVKOU22WOH4FAVTLWN7VEHYHEH4XIFVS3ZWLI3UTUJTH22G), `OrbitGuardAccount`: [`CD3AORDI...AXMMDDS`](https://stellar.expert/explorer/testnet/contract/CD3AORDIIYRXO5RT3YIQMNBBN2RVKWVI5EWDMY724LTZXNQQFAXMMDDS)), funded with 50 Testnet XLM SAC (`20` XLM daily cap, `5` XLM per-tx cap), and executed end-to-end over real HTTP 402 MPP:

- **Scenario 1 — Allowlisted MPP 402 Charge (`1.5 XLM`)**: `SETTLED` via CAP-71 `AddressV2` → [`7f5b58d1...df82cfe0c`](https://stellar.expert/explorer/testnet/tx/7f5b58d13aee88942a507f8dcbf55acdd4cc117e704304c762b8678df82cfe0c)
- **Scenario 1b — Metered Stream Inference (`2 × 0.5 XLM` chunks)**: `SETTLED` → [`0efe8eaa...d21c9a2`](https://stellar.expert/explorer/testnet/tx/0efe8eaa9ab35bffc8729fbcdfd2f7861956758c82db258528644d450d21c9a2) & [`eb5482b5...9368b0d`](https://stellar.expert/explorer/testnet/tx/eb5482b5942911fd0723b4bc54cb63de0edc7c251f65f3e4654bc542e9368b0d)
- **Scenario 2 — Over-Cap Payment (`8 XLM > 5 XLM`)**: `BLOCKED_ON_CHAIN` (`PER_TX_CAP_EXCEEDED`, Contract `#4`, zero funds moved)
- **Scenario 3 — Non-Allowlisted Vendor (`1 XLM`)**: `BLOCKED_ON_CHAIN` (`MERCHANT_NOT_ALLOWLISTED`, Contract `#6`, zero funds moved)
- **Scenario 4 — ML-DSA-65 Post-Quantum Freeze & Block**: `emergency_freeze` confirmed (ledger `6248824`) → [`62dfbdfb...696b1de99`](https://stellar.expert/explorer/testnet/tx/62dfbdfbe304279cf2062c6bd9ccc66356b6105658186f49bf0a005696b1de99); immediate follow-up `1 XLM` payment blocked (`ACCOUNT_FROZEN`, Contract `#1`)
- **Scenario 4b — ML-DSA-65 Rotate Key + Unfreeze + Recovery**: `rotate_agent_key` ([`e296a6df...4276adaf6`](https://stellar.expert/explorer/testnet/tx/e296a6dfd5e54ac598245ab274864a6a65cb830f17d252b77308c2b4276adaf6)) + `unfreeze` ([`69be877b...03a0a085b`](https://stellar.expert/explorer/testnet/tx/69be877bf1155e719194285de9d72c6b028de8b1d2fac394724f7c903a0a085b)); old key blocked (`INVALID_AGENT_SIG`), new rotated key settled `0.5 XLM` ([`d3cfc12f...9fd384a0`](https://stellar.expert/explorer/testnet/tx/d3cfc12f76fcfb92214317d7b47c1e9b70cdbea077062aaef43e72949fd384a0))

## How to Run

### Prerequisites
- **Node.js `>= 22.12`** and **`pnpm`** (`corepack enable`) — sufficient for SDK, tests, MPP Sandbox, and live Testnet `pnpm demo:e2e`!
- *(Optional, for rebuilding Rust smart contracts)* Rust toolchain `>= 1.92.0` (`wasm32v1-none`, `rustfmt`, `clippy`) + [Stellar CLI](https://github.com/stellar/stellar-cli) `>= 30.0.1`.

### 1. Install & Run Offline Unit/Integration Tests
```sh
pnpm install
pnpm typecheck
pnpm lint
pnpm test
```

### 2. Run One-Command Live Stellar Testnet 4-Scenario Demo (`pnpm demo:e2e`)
No manual keys, trustlines, or `.env` setup required — `pnpm demo:e2e` automatically provisions ephemeral Friendbot-funded Testnet accounts, instantiates fresh `PqGuardian` & `OrbitGuardAccount` contracts from the verified Protocol 30 Wasm hashes, funds the account with Testnet XLM SAC, boots the MPP server, and executes all 4 live Testnet scenarios:
```sh
pnpm demo:e2e
```
*(Optional: copy `.env.example` to `.env` if you want to connect to your own Testnet keys/contracts. Never commit `.env`.)*

### 3. Run the Persistent MPP Sandbox Server (Ready for M3 Console)
```sh
pnpm dev:sandbox
```
Exposes CORS-enabled endpoints on `http://127.0.0.1:3042`:
- `GET /api/health` — live contract IDs, merchant addresses, prices, and on-chain state
- `GET /api/account/state` — live policy, spend meter, remaining daily budget, allowlist, frozen status, active agent key, and recent activity feed
- `POST /api/market-signal` — allowlisted MPP 402 Charge endpoint
- `POST /api/stream-inference` — allowlisted metered chunk endpoint
- `POST /api/untrusted-vendor` — non-allowlisted MPP 402 Charge endpoint
- `POST /api/demo/run-scenario` — orchestrates `allowed_payment`, `stream_inference`, `over_budget`, `untrusted_merchant`, `pq_freeze_and_block`, `pq_unfreeze`, and `pq_rotate_agent`

### 4. Verify Soroban Smart Contracts (Rust)
```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build
```

## Scope & Honesty Note
- All smart contract authorization and ML-DSA-65 verification runs natively on Stellar Testnet (Protocol 30 "Bell"). As required by Protocol 30, outer transaction source accounts and fee payers remain Ed25519; post-quantum ML-DSA-65 protects smart-account governance authorization.
- **Transparent `@stellar/mpp@0.7.1` Compatibility Note**: `@stellar/mpp@0.7.1`'s default `charge/server` and `charge/client` target `@stellar/stellar-sdk@^15.1.0` XDR methods and reject Soroban custom contract account (`C...`) authorizers in `verify-auth.js`. OrbitGuard reuses the official `@stellar/mpp/charge` wire schema and `mppx` runtime while providing a Protocol 30 `@stellar/stellar-sdk@17.5.0` custom-account credential handler (`packages/mpp-sandbox/src/mpp-method.ts`) so every MPP 402 charge invokes `OrbitGuardAccount.__check_auth` on-chain.
- Ephemeral Testnet keys are generated at runtime and funded via Friendbot; no private keys or secrets are stored in this repository.
- The Interactive Strategy Console (`M3`, `apps/console`) will be built in the next milestone.

## License
MIT — see [LICENSE](./LICENSE).

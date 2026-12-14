# OrbitGuard

**Post-Quantum Policy Smart Account for AI Agent MPP & x402 Payments on Stellar (Protocol 30 "Bell")**

> Built from scratch during **Stellar Hacks: Full Orbit** (Dec 15 – Dec 29, 2026).

## Status

- **M1 (Completed)**: Protocol 30 Soroban Rust contracts (`pq-guardian` + `orbitguard-account`), comprehensive unit / integration / CAP-71 / CAP-87 / property tests, GitHub Actions CI, and live Stellar Testnet deployment with verified on-chain ML-DSA-65 governance transactions.
- **M2 (Next)**: TypeScript SDK (`@stellar/stellar-sdk 17.4.0` + `@noble/post-quantum` + `@stellar/mpp`) and live local MPP payment sandbox.
- **M3–M4 (Planned)**: Interactive Strategy Console (`apps/console`) and clean-room judge packaging.

## Architecture (M1 Smart Contracts)

OrbitGuard splits day-to-day autonomous agent payments from high-privilege governance across two Protocol 30 (`soroban-sdk 30.0.0`) Soroban smart contracts:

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
   - Exposes ML-DSA-65 authorized governance (`emergency_freeze`, `unfreeze`, `rotate_agent_key`, `update_policy`, `set_delegate_agent`), read-only state views (`get_config`, `get_policy`, `get_spend_state`, `is_allowlisted`, `get_allowlist`, `get_nonce`), digest preview helpers, and structured Soroban events (`ORBITGRD`).

## Verified Stellar Testnet Deployment (Protocol 30)

Full deployment metadata and Horizon links are recorded in [`docs/deployments.testnet.json`](./docs/deployments.testnet.json).

| Contract | Testnet Contract ID | Optimized Wasm Hash | Explorer |
| --- | --- | --- | --- |
| `pq-guardian` | `CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G` | `a9f79052a950c0ee0520d40cd82a8da03c53c4501b9fe7c7a31707caad676d32` (9,847 B) | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) · [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G) |
| `orbitguard-account` | `CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC` | `a044ef3d820f61048f3627bc96e4789b2918efcd9ab196c2181b56ce6f2e8bda` (28,478 B) | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) · [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC) |

### Verifiable On-Chain Transactions (Testnet)

- **Deploy `pq-guardian`** (ledger `6248444`): [`879d601a...5cf3e7ff7`](https://stellar.expert/explorer/testnet/tx/879d601a09a844bbdd8d91a5e8d24ff4d1385a5ef8d3c5e71ed528a5cf3e7ff7)
- **Deploy `orbitguard-account`** (ledger `6248452`): [`ba265835...140646c6c`](https://stellar.expert/explorer/testnet/tx/ba265835073588ef22668c962e052a4382860ceccc63bd453d53994140646c6c)
- **ML-DSA-65 `update_policy`** (nonce `0`, ledger `6248457`, adds merchant & updates caps): [`774a38f8...d94bb87f4`](https://stellar.expert/explorer/testnet/tx/774a38f821d66c8bd69b19367500e0adb5f94781494bab1e415ceaed94bb87f4)
- **ML-DSA-65 `emergency_freeze`** (nonce `1`, ledger `6248460`, fee `14,438` stroops): [`80242c56...4423b5631`](https://stellar.expert/explorer/testnet/tx/80242c56031740c2873caa66e6ba989f6529e99093380824c35d1d84423b5631)
- **ML-DSA-65 `unfreeze`** (nonce `2`, ledger `6248463`, fee `14,419` stroops): [`efc1b61f...528319f07`](https://stellar.expert/explorer/testnet/tx/efc1b61f295282c4b047e214721255ec26a00646dc4e0b8ae3f16b1528319f07)
- **ML-DSA-65 `rotate_agent_key`** (nonce `3`, ledger `6248466`, fee `14,784` stroops): [`8ba45e98...763c60654`](https://stellar.expert/explorer/testnet/tx/8ba45e980d026e07e0e27129b511d828450bbc884d4169e9c6771fd763c60654)

## Build & Test Locally

### Prerequisites
- Rust toolchain `>= 1.92.0` with `wasm32v1-none`, `rustfmt`, and `clippy`:
  ```sh
  rustup target add wasm32v1-none
  rustup component add rustfmt clippy
  ```
- [Stellar CLI](https://github.com/stellar/stellar-cli) `>= 30.0.1` (`soroban-sdk 30.0.0` requires `stellar contract build` for Wasm compilation):
  ```sh
  brew install stellar-cli
  ```

### Verify
```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
stellar contract build
```

## Scope & Honesty Note
- All smart contract authorization and ML-DSA-65 verification runs natively on Stellar Testnet (Protocol 30 "Bell"). As required by Protocol 30, transaction source accounts and fee payers remain Ed25519; post-quantum ML-DSA-65 protects smart-account governance authorization.
- Ephemeral Testnet keys were generated outside the repository and funded via Friendbot; no private keys or secrets are stored in this repository.
- The TypeScript MPP payment sandbox (`M2`) and Web Strategy Console (`M3`) are not yet implemented and will follow in subsequent milestones.

## License
MIT — see [LICENSE](./LICENSE).

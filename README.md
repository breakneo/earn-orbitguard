# OrbitGuard

**Post-Quantum Policy Smart Account for AI Agent MPP & x402 Payments on Stellar (Protocol 30 "Bell")**

> Built from scratch during **Stellar Hacks: Full Orbit** (Dec 15 – Dec 29, 2026).

## Status
Work in progress — M1 (Protocol 30 Soroban smart contracts & Testnet deployment) starting now.

## Planned Architecture
- **CAP-71 Delegated Auth Smart Account** (Soroban Rust SDK `30.0.0`): enforces daily rolling spend budgets, per-transaction caps, merchant allowlists, and emergency freeze directly on-chain.
- **CAP-87 ML-DSA-65 Post-Quantum Guardian** (Protocol 30 "Bell"): verifies NIST FIPS 204 ML-DSA-65 signatures on-chain to freeze or rotate compromised AI Agent keys.
- **MPP / x402 Agent Payment Sandbox & Strategy Console**: one-command local demo wired to Stellar Testnet with verifiable Contract IDs and transaction hashes.

## License
MIT — see [LICENSE](./LICENSE).

export type StellarNetworkName = "testnet" | "public";

export const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_HORIZON_URL = "https://horizon-testnet.stellar.org";
export const TESTNET_FRIENDBOT_URL = "https://friendbot.stellar.org";
export const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
export const PUBLIC_NETWORK_PASSPHRASE =
  "Public Global Stellar Network ; September 2015";

/** Native XLM Stellar Asset Contract (SAC) on Stellar Testnet. */
export const NATIVE_XLM_SAC_TESTNET =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/** Verified M1 Testnet deployment IDs & optimized Protocol 30 Wasm hashes. */
export const TESTNET_DEPLOYMENTS = {
  protocolVersion: 30,
  protocolName: "Bell",
  pqGuardianContractId:
    "CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G",
  pqGuardianWasmHash:
    "a9f79052a950c0ee0520d40cd82a8da03c53c4501b9fe7c7a31707caad676d32",
  orbitGuardAccountContractId:
    "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
  orbitGuardAccountWasmHash:
    "a044ef3d820f61048f3627bc96e4789b2918efcd9ab196c2181b56ce6f2e8bda",
  nativeXlmSac: NATIVE_XLM_SAC_TESTNET,
} as const;

/** FIPS 204 ML-DSA-65 encoded byte lengths verified by Protocol 30 CAP-87 host functions. */
export const ML_DSA_65_PUBLIC_KEY_LEN = 1952;
export const ML_DSA_65_SIGNATURE_LEN = 3309;
export const ML_DSA_65_SEED_LEN = 32;
export const ED25519_PUBLIC_KEY_LEN = 32;
export const ED25519_SIGNATURE_LEN = 64;

/** Exact FIPS 204 domain-separation context string enforced by `PqGuardian`. */
export const GUARDIAN_CONTEXT = "orbitguard-pq-v1";
export const GUARDIAN_CONTEXT_BYTES = new TextEncoder().encode(
  GUARDIAN_CONTEXT,
);

/** Domain-separation prefix for explicit governance digest preimages (`contracts/pq-guardian`). */
export const GOV_DOMAIN_TAG = "ORBITGUARD_GOV_V1";

/** Canonical governance action tags (`contracts/orbitguard-account` & `contracts/pq-guardian`). */
export const ACTION_TAGS = {
  freeze: "ORBITGUARD_ACTION_FREEZE_V1",
  unfreeze: "ORBITGUARD_ACTION_UNFREEZE_V1",
  rotateAgent: "ORBITGUARD_ACTION_ROTATE_AGENT_V1",
  updatePolicy: "ORBITGUARD_ACTION_UPDATE_POLICY_V1",
  setDelegate: "ORBITGUARD_ACTION_SET_DELEGATE_V1",
  rotateGuardian: "ORBITGUARD_ROTATE_GUARDIAN_V1",
} as const;

/** Rolling daily spending window in seconds (24 hours). */
export const DAILY_WINDOW_SECONDS = 86_400n;

/** 1 XLM = 10,000,000 stroops (7 decimal places). */
export const STROOPS_PER_XLM = 10_000_000n;

/** All-zeros Stellar account placeholder used for sponsored MPP transactions and read-only simulation. */
export const SIMULATION_PLACEHOLDER_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

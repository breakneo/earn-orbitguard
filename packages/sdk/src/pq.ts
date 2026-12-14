import { createHash, randomBytes } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, hash } from "@stellar/stellar-sdk";
import {
  ACTION_TAGS,
  ED25519_PUBLIC_KEY_LEN,
  GOV_DOMAIN_TAG,
  GUARDIAN_CONTEXT_BYTES,
  ML_DSA_65_PUBLIC_KEY_LEN,
  ML_DSA_65_SEED_LEN,
  ML_DSA_65_SIGNATURE_LEN,
} from "./constants.js";
import { bytesToHex } from "./links.js";

const TEXT_ENCODER = new TextEncoder();

export interface GuardianKeypair {
  seed: Uint8Array;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  publicKeySha256Hex: string;
}

export interface SignGuardianDigestOptions {
  /** Override FIPS 204 context bytes (defaults to `orbitguard-pq-v1`). */
  context?: Uint8Array;
  /** When true, disables hedged extra entropy for deterministic signatures matching Rust tests. */
  deterministic?: boolean;
}

function sha256(...chunks: Uint8Array[]): Uint8Array {
  const hasher = createHash("sha256");
  for (const chunk of chunks) {
    hasher.update(chunk);
  }
  return Uint8Array.from(hasher.digest());
}

/** Encodes signed 128-bit integer as big-endian two's complement (matching Rust `i128::to_be_bytes`). */
export function encodeI128Be(value: bigint): Uint8Array {
  const minI128 = -(1n << 127n);
  const maxI128 = (1n << 127n) - 1n;
  if (value < minI128 || value > maxI128) {
    throw new RangeError(`Value ${value} out of signed i128 range`);
  }
  const unsigned = value < 0n ? (1n << 128n) + value : value;
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, unsigned >> 64n, false);
  view.setBigUint64(8, unsigned & 0xffff_ffff_ffff_ffffn, false);
  return out;
}

/** Encodes unsigned 64-bit integer as big-endian (matching Rust `u64::to_be_bytes`). */
export function encodeU64Be(value: bigint | number): Uint8Array {
  const big = typeof value === "bigint" ? value : BigInt(value);
  if (big < 0n || big > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`Value ${big} out of unsigned u64 range`);
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, big, false);
  return out;
}

/** Encodes unsigned 32-bit integer as big-endian (matching Rust `u32::to_be_bytes`). */
export function encodeU32Be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError(`Value ${value} out of unsigned u32 range`);
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/**
 * Serializes a Stellar `Address` (`G...` or `C...`) to the exact XDR bytes emitted
 * by `soroban_sdk::Address::to_xdr(&self, env)` (`ScVal::Address(sc_address)`).
 */
export function encodeSorobanAddressXdr(address: string): Uint8Array {
  return Uint8Array.from(new Address(address).toScVal().toXdr());
}

/** Generates a FIPS 204 ML-DSA-65 guardian keypair (deterministic if `seed` is provided). */
export function generateGuardianKeypair(seed?: Uint8Array): GuardianKeypair {
  const effectiveSeed = seed
    ? Uint8Array.from(seed)
    : Uint8Array.from(randomBytes(ML_DSA_65_SEED_LEN));
  if (effectiveSeed.length !== ML_DSA_65_SEED_LEN) {
    throw new RangeError(
      `ML-DSA-65 seed must be ${ML_DSA_65_SEED_LEN} bytes, got ${effectiveSeed.length}`,
    );
  }
  const { publicKey, secretKey } = ml_dsa65.keygen(effectiveSeed);
  if (publicKey.length !== ML_DSA_65_PUBLIC_KEY_LEN) {
    throw new Error(
      `Unexpected ML-DSA-65 public key length: ${publicKey.length}`,
    );
  }
  const publicKeySha256Hex = bytesToHex(sha256(publicKey));
  return {
    seed: effectiveSeed,
    publicKey: Uint8Array.from(publicKey),
    secretKey: Uint8Array.from(secretKey),
    publicKeySha256Hex,
  };
}

/**
 * Signs a 32-byte digest with FIPS 204 ML-DSA-65 using the required `orbitguard-pq-v1`
 * domain-separation context verified natively on-chain by Protocol 30 CAP-87.
 */
export function signGuardianDigest(
  digest: Uint8Array,
  secretKey: Uint8Array,
  options: SignGuardianDigestOptions = {},
): Uint8Array {
  const context = options.context ?? GUARDIAN_CONTEXT_BYTES;
  const sig = ml_dsa65.sign(digest, secretKey, {
    context,
    ...(options.deterministic ? { extraEntropy: false } : {}),
  });
  if (sig.length !== ML_DSA_65_SIGNATURE_LEN) {
    throw new Error(`Unexpected ML-DSA-65 signature length: ${sig.length}`);
  }
  return Uint8Array.from(sig);
}

/** Verifies an ML-DSA-65 signature locally with the `orbitguard-pq-v1` FIPS 204 context. */
export function verifyGuardianDigest(
  signature: Uint8Array,
  digest: Uint8Array,
  publicKey: Uint8Array,
  context: Uint8Array = GUARDIAN_CONTEXT_BYTES,
): boolean {
  return ml_dsa65.verify(signature, digest, publicKey, { context });
}

// -----------------------------------------------------------------------------
// Canonical Action Hashers (byte-for-byte identical to Rust contracts)
// -----------------------------------------------------------------------------

/** Matches `hash_freeze_action(env, freeze)` in `contracts/orbitguard-account/src/lib.rs`. */
export function hashFreezeAction(freeze: boolean): Uint8Array {
  const tag = TEXT_ENCODER.encode(
    freeze ? ACTION_TAGS.freeze : ACTION_TAGS.unfreeze,
  );
  return sha256(tag, new Uint8Array([freeze ? 1 : 0]));
}

/** Matches `hash_rotate_agent_action(env, new_agent_public_key)` in `contracts/orbitguard-account/src/lib.rs`. */
export function hashRotateAgentAction(
  newAgentPublicKey: Uint8Array,
): Uint8Array {
  if (newAgentPublicKey.length !== ED25519_PUBLIC_KEY_LEN) {
    throw new RangeError(
      `Ed25519 public key must be ${ED25519_PUBLIC_KEY_LEN} bytes, got ${newAgentPublicKey.length}`,
    );
  }
  return sha256(
    TEXT_ENCODER.encode(ACTION_TAGS.rotateAgent),
    newAgentPublicKey,
  );
}

export interface UpdatePolicyActionParams {
  dailyLimit: bigint;
  maxPerTx: bigint;
  addMerchants: readonly string[];
  removeMerchants: readonly string[];
}

/** Matches `hash_update_policy_action(...)` in `contracts/orbitguard-account/src/lib.rs`. */
export function hashUpdatePolicyAction(
  params: UpdatePolicyActionParams,
): Uint8Array {
  const chunks: Uint8Array[] = [
    TEXT_ENCODER.encode(ACTION_TAGS.updatePolicy),
    encodeI128Be(params.dailyLimit),
    encodeI128Be(params.maxPerTx),
    encodeU32Be(params.addMerchants.length),
    ...params.addMerchants.map(encodeSorobanAddressXdr),
    encodeU32Be(params.removeMerchants.length),
    ...params.removeMerchants.map(encodeSorobanAddressXdr),
  ];
  return sha256(...chunks);
}

/** Matches `hash_set_delegate_action(env, delegate_agent)` in `contracts/orbitguard-account/src/lib.rs`. */
export function hashSetDelegateAction(
  delegateAgent: string | null,
): Uint8Array {
  const tag = TEXT_ENCODER.encode(ACTION_TAGS.setDelegate);
  if (delegateAgent === null) {
    return sha256(tag, new Uint8Array([0]));
  }
  return sha256(
    tag,
    new Uint8Array([1]),
    encodeSorobanAddressXdr(delegateAgent),
  );
}

/** Matches `hash_rotate_guardian_action(env, new_public_key)` in `contracts/pq-guardian/src/lib.rs`. */
export function hashRotateGuardianAction(
  newPublicKey: Uint8Array,
): Uint8Array {
  if (newPublicKey.length !== ML_DSA_65_PUBLIC_KEY_LEN) {
    throw new RangeError(
      `ML-DSA-65 public key must be ${ML_DSA_65_PUBLIC_KEY_LEN} bytes, got ${newPublicKey.length}`,
    );
  }
  return sha256(TEXT_ENCODER.encode(ACTION_TAGS.rotateGuardian), newPublicKey);
}

export interface ComputeGovernanceDigestParams {
  networkPassphrase: string;
  guardianContractId: string;
  accountAddress: string;
  actionHash: Uint8Array;
  nonce: bigint | number;
  expiresAt: bigint | number;
}

/**
 * Computes the exact 32-byte SHA-256 governance digest matching
 * `PqGuardian::build_governance_digest` in `contracts/pq-guardian/src/lib.rs`.
 */
export function computeGovernanceDigest(
  params: ComputeGovernanceDigestParams,
): Uint8Array {
  if (params.actionHash.length !== 32) {
    throw new RangeError(
      `actionHash must be 32 bytes, got ${params.actionHash.length}`,
    );
  }
  const networkId = Uint8Array.from(hash(Buffer.from(params.networkPassphrase)));
  return sha256(
    TEXT_ENCODER.encode(GOV_DOMAIN_TAG),
    networkId,
    encodeSorobanAddressXdr(params.guardianContractId),
    encodeSorobanAddressXdr(params.accountAddress),
    encodeU64Be(params.nonce),
    encodeU64Be(params.expiresAt),
    params.actionHash,
  );
}

export interface GovernanceTarget {
  networkPassphrase: string;
  guardianContractId: string;
  accountAddress: string;
  nonce: bigint | number;
  expiresAt: bigint | number;
}

export function buildFreezeDigest(
  target: GovernanceTarget,
  freeze: boolean,
): Uint8Array {
  return computeGovernanceDigest({
    ...target,
    actionHash: hashFreezeAction(freeze),
  });
}

export function buildRotateAgentDigest(
  target: GovernanceTarget,
  newAgentPublicKey: Uint8Array,
): Uint8Array {
  return computeGovernanceDigest({
    ...target,
    actionHash: hashRotateAgentAction(newAgentPublicKey),
  });
}

export function buildUpdatePolicyDigest(
  target: GovernanceTarget,
  policy: UpdatePolicyActionParams,
): Uint8Array {
  return computeGovernanceDigest({
    ...target,
    actionHash: hashUpdatePolicyAction(policy),
  });
}

export function buildSetDelegateDigest(
  target: GovernanceTarget,
  delegateAgent: string | null,
): Uint8Array {
  return computeGovernanceDigest({
    ...target,
    actionHash: hashSetDelegateAction(delegateAgent),
  });
}

import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const ORBITGUARD_PQ_CONTEXT = "orbitguard-pq-v1";
export const ML_DSA_65_PUBLIC_KEY_LEN = 1952;
export const ML_DSA_65_SIGNATURE_LEN = 3309;
export const ML_DSA_65_SEED_LEN = 32;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const CONTEXT_BYTES = TEXT_ENCODER.encode(ORBITGUARD_PQ_CONTEXT);
const PBKDF2_ITERATIONS = 120_000;

export interface BrowserGuardianKeyMaterial {
  /** 32-byte seed hex — kept strictly in browser memory unless user explicitly encrypts & exports backup. */
  seedHex: string;
  /** 1,952-byte FIPS 204 ML-DSA-65 public key hex — safe to send to /api/vault/provision. */
  publicKeyHex: string;
  /** 4,032-byte FIPS 204 ML-DSA-65 secret key — NEVER transmitted over HTTP. */
  secretKey: Uint8Array;
  publicKeyBytes: Uint8Array;
  publicKeySha256Hex: string;
  createdAt: string;
}

export interface VaultBackupPlaintext {
  version: 1;
  label: string;
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKeyHex: string;
  guardianPublicKeySha256Hex: string;
  guardianSeedHex: string;
  createdAt: string;
}

export interface EncryptedVaultBackupEnvelope {
  format: "orbitguard-vault-backup-v1";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  saltHex: string;
  ivHex: string;
  ciphertextHex: string;
  metadata: {
    label: string;
    accountContractId: string;
    guardianContractId: string;
    guardianPublicKeySha256Hex: string;
    exportedAt: string;
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const normalized = hex.trim().startsWith("0x")
    ? hex.trim().slice(2)
    : hex.trim();
  if (normalized.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(normalized)) {
    throw new RangeError("Invalid hexadecimal string.");
  }
  const out = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function getRandomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  throw new Error("Web Crypto CSPRNG (crypto.getRandomValues) is unavailable.");
}

/**
 * Generates (or deterministically derives from a 32-byte seed) a FIPS 204 ML-DSA-65
 * guardian keypair strictly inside browser memory.
 */
export function generateBrowserGuardianKeypair(
  seedOverride?: Uint8Array,
): BrowserGuardianKeyMaterial {
  const seed = seedOverride
    ? Uint8Array.from(seedOverride)
    : getRandomBytes(ML_DSA_65_SEED_LEN);
  if (seed.length !== ML_DSA_65_SEED_LEN) {
    throw new RangeError(
      `ML-DSA-65 seed must be ${ML_DSA_65_SEED_LEN} bytes, got ${seed.length}.`,
    );
  }

  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  const publicKeyBytes = Uint8Array.from(publicKey);
  const secretKeyBytes = Uint8Array.from(secretKey);

  if (publicKeyBytes.length !== ML_DSA_65_PUBLIC_KEY_LEN) {
    throw new Error(
      `Unexpected ML-DSA-65 public key length: ${publicKeyBytes.length}`,
    );
  }

  return {
    seedHex: bytesToHex(seed),
    publicKeyBytes,
    publicKeyHex: bytesToHex(publicKeyBytes),
    secretKey: secretKeyBytes,
    publicKeySha256Hex: bytesToHex(sha256(publicKeyBytes)),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Signs a 32-byte CAP-87 governance digest locally in browser memory using NIST FIPS 204
 * ML-DSA-65 with exact domain context `orbitguard-pq-v1`.
 */
export function signGovernanceDigestInBrowser(
  digestHex: string,
  secretKey: Uint8Array,
): {
  signatureBytes: Uint8Array;
  signatureHex: string;
  signatureLength: number;
  signingMs: number;
} {
  const digestBytes = hexToBytes(digestHex);
  if (digestBytes.length !== 32) {
    throw new RangeError(
      `Governance digest must be 32 bytes, got ${digestBytes.length}.`,
    );
  }

  const t0 = performance.now();
  const rawSig = ml_dsa65.sign(digestBytes, secretKey, {
    context: CONTEXT_BYTES,
  });
  const t1 = performance.now();

  const signatureBytes = Uint8Array.from(rawSig);
  if (signatureBytes.length !== ML_DSA_65_SIGNATURE_LEN) {
    throw new Error(
      `Unexpected ML-DSA-65 signature length: ${signatureBytes.length}`,
    );
  }

  return {
    signatureBytes,
    signatureHex: bytesToHex(signatureBytes),
    signatureLength: signatureBytes.length,
    signingMs: Number((t1 - t0).toFixed(2)),
  };
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "Web Crypto SubtleCrypto is unavailable in this browser context (requires HTTPS or localhost).",
    );
  }
  return subtle;
}

async function deriveAesKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  const baseKey = await subtle.importKey(
    "raw",
    TEXT_ENCODER.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as unknown as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * Encrypts a browser-held ML-DSA-65 vault key backup with Web Crypto PBKDF2-SHA-256 + AES-256-GCM.
 */
export async function encryptVaultBackup(
  payload: VaultBackupPlaintext,
  passphrase: string,
): Promise<EncryptedVaultBackupEnvelope> {
  if (passphrase.trim().length < 6) {
    throw new Error("Passphrase must be at least 6 characters.");
  }
  const subtle = getSubtleCrypto();
  const salt = getRandomBytes(16);
  const iv = getRandomBytes(12);
  const aesKey = await deriveAesKeyFromPassphrase(
    passphrase,
    salt,
    PBKDF2_ITERATIONS,
    ["encrypt"],
  );
  const plaintextBytes = TEXT_ENCODER.encode(JSON.stringify(payload));
  const encryptedBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: iv as unknown as BufferSource },
    aesKey,
    plaintextBytes,
  );

  return {
    format: "orbitguard-vault-backup-v1",
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    ciphertextHex: bytesToHex(new Uint8Array(encryptedBuf)),
    metadata: {
      label: payload.label,
      accountContractId: payload.accountContractId,
      guardianContractId: payload.guardianContractId,
      guardianPublicKeySha256Hex: payload.guardianPublicKeySha256Hex,
      exportedAt: new Date().toISOString(),
    },
  };
}

/**
 * Decrypts an `orbitguard-vault-backup-v1` envelope in browser memory and verifies that
 * the recovered ML-DSA-65 seed regenerates the exact expected public key.
 */
export async function decryptVaultBackup(
  rawEnvelope: unknown,
  passphrase: string,
): Promise<{
  backup: VaultBackupPlaintext;
  keyMaterial: BrowserGuardianKeyMaterial;
}> {
  if (
    typeof rawEnvelope !== "object" ||
    rawEnvelope === null ||
    (rawEnvelope as Partial<EncryptedVaultBackupEnvelope>).format !==
      "orbitguard-vault-backup-v1"
  ) {
    throw new Error(
      'Invalid backup file format. Expected "orbitguard-vault-backup-v1".',
    );
  }
  const envelope = rawEnvelope as EncryptedVaultBackupEnvelope;
  const subtle = getSubtleCrypto();
  const salt = hexToBytes(envelope.saltHex);
  const iv = hexToBytes(envelope.ivHex);
  const ciphertext = hexToBytes(envelope.ciphertextHex);
  const iterations =
    typeof envelope.iterations === "number" && envelope.iterations >= 10_000
      ? envelope.iterations
      : PBKDF2_ITERATIONS;

  const aesKey = await deriveAesKeyFromPassphrase(
    passphrase,
    salt,
    iterations,
    ["decrypt"],
  );

  let decryptedBuf: ArrayBuffer;
  try {
    decryptedBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource },
      aesKey,
      ciphertext as unknown as BufferSource,
    );
  } catch {
    throw new Error(
      "Failed to decrypt backup. Check your passphrase or ensure the backup JSON was not corrupted.",
    );
  }

  const backup = JSON.parse(
    TEXT_DECODER.decode(decryptedBuf),
  ) as VaultBackupPlaintext;
  if (
    !backup.guardianSeedHex ||
    !backup.accountContractId ||
    !backup.guardianContractId
  ) {
    throw new Error("Decrypted backup is missing required vault fields.");
  }

  const keyMaterial = generateBrowserGuardianKeypair(
    hexToBytes(backup.guardianSeedHex),
  );
  if (
    backup.guardianPublicKeyHex &&
    keyMaterial.publicKeyHex !== backup.guardianPublicKeyHex
  ) {
    throw new Error(
      "Recovered ML-DSA-65 public key does not match backup metadata.",
    );
  }

  return { backup, keyMaterial };
}

/**
 * Produces a zero-secret `.env` configuration snippet safe to save locally for CLI / SDK use.
 */
export function buildSafeEnvSnippet(params: {
  accountContractId: string;
  guardianContractId: string;
  tokenContractId: string | null;
  allowlistedMerchant: string;
  untrustedMerchant: string;
  guardianPublicKeySha256?: string | null;
}): string {
  return [
    "# OrbitGuard Safe Environment Template (Zero Private Keys Included)",
    "# Fill secret keys locally or use encrypted browser backup — NEVER commit secrets.",
    "STELLAR_RPC_URL=https://soroban-testnet.stellar.org",
    'STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"',
    `ORBITGUARD_ACCOUNT_CONTRACT_ID=${params.accountContractId}`,
    `ORBITGUARD_PQ_GUARDIAN_CONTRACT_ID=${params.guardianContractId}`,
    `ORBITGUARD_TOKEN_CONTRACT_ID=${params.tokenContractId ?? "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}`,
    `ORBITGUARD_ALLOWLISTED_MERCHANT=${params.allowlistedMerchant}`,
    `ORBITGUARD_UNTRUSTED_MERCHANT=${params.untrustedMerchant}`,
    ...(params.guardianPublicKeySha256
      ? [`# Guardian ML-DSA-65 Public Key SHA-256: ${params.guardianPublicKeySha256}`]
      : []),
    "# ORBITGUARD_FEE_PAYER_SECRET=<your-ed25519-fee-payer-secret>",
    "# ORBITGUARD_AGENT_SECRET=<your-ed25519-agent-secret>",
    "# ORBITGUARD_GUARDIAN_ML_DSA_SEED_HEX=<64-char-hex-seed-from-encrypted-backup>",
    "",
  ].join("\n");
}

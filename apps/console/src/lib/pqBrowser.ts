import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const FIPS204_CONTEXT_STRING = "orbitguard-pq-v1";
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const ML_DSA_65_SEED_BYTES = 32;

const TEXT_ENCODER = new TextEncoder();
const CONTEXT_BYTES = TEXT_ENCODER.encode(FIPS204_CONTEXT_STRING);

export type BrowserPqAction =
  | "emergency_freeze"
  | "rotate_agent_key"
  | "unfreeze";

export interface BrowserPqArtifact {
  action: BrowserPqAction;
  actionTag: string;
  accountContractId: string;
  guardianContractId: string;
  nonce: number;
  expiresAtUnix: number;
  contextString: string;
  contextByteLength: number;
  digestBytes: Uint8Array;
  digestHex: string;
  publicKeyBytes: Uint8Array;
  publicKeyHex: string;
  publicKeyLength: number;
  publicKeySha256Hex: string;
  signatureBytes: Uint8Array;
  signatureHex: string;
  signatureLength: number;
  verified: boolean;
  tamperedVerified: boolean | null;
  timingsMs: {
    keygen: number;
    sign: number;
    verify: number;
    total: number;
  };
  generatedAtIso: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const arr of arrays) {
    total += arr.length;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    merged.set(arr, offset);
    offset += arr.length;
  }
  return merged;
}

function encodeU64Be(value: number): Uint8Array {
  const safe = Math.max(0, Math.floor(value));
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(safe), false);
  return out;
}

function randomBytes32(): Uint8Array {
  const out = new Uint8Array(32);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

function getActionTag(action: BrowserPqAction): string {
  switch (action) {
    case "emergency_freeze":
      return "ORBITGUARD_ACTION_FREEZE_V1";
    case "rotate_agent_key":
      return "ORBITGUARD_ACTION_ROTATE_AGENT_V1";
    case "unfreeze":
      return "ORBITGUARD_ACTION_UNFREEZE_V1";
  }
}

function buildPolicyDigest(params: {
  action: BrowserPqAction;
  accountContractId: string;
  guardianContractId: string;
  nonce: number;
  expiresAtUnix: number;
}): { actionTag: string; digestBytes: Uint8Array } {
  const actionTag = getActionTag(params.action);
  const actionPayload =
    params.action === "emergency_freeze"
      ? new Uint8Array([1])
      : params.action === "unfreeze"
        ? new Uint8Array([0])
        : randomBytes32();

  const actionHash = sha256(
    concatBytes(TEXT_ENCODER.encode(actionTag), actionPayload),
  );
  const networkId = sha256(
    TEXT_ENCODER.encode("Test SDF Network ; September 2015"),
  );
  const digestBytes = sha256(
    concatBytes(
      TEXT_ENCODER.encode("ORBITGUARD_GOV_V1"),
      networkId,
      TEXT_ENCODER.encode(params.guardianContractId),
      TEXT_ENCODER.encode(params.accountContractId),
      encodeU64Be(params.nonce),
      encodeU64Be(params.expiresAtUnix),
      actionHash,
    ),
  );
  return { actionTag, digestBytes };
}

/**
 * Generates a fresh NIST FIPS 204 ML-DSA-65 keypair in the browser, signs a domain-separated
 * OrbitGuard governance policy digest using context `orbitguard-pq-v1`, and verifies the
 * signature locally with millisecond timing telemetry.
 */
export function runBrowserMlDsa65Inspection(params: {
  action: BrowserPqAction;
  accountContractId: string;
  guardianContractId: string;
  nonce: number;
  seed?: Uint8Array;
}): BrowserPqArtifact {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAtUnix = nowSec + 300;
  const seed = params.seed ? Uint8Array.from(params.seed) : randomBytes32();

  const { actionTag, digestBytes } = buildPolicyDigest({
    action: params.action,
    accountContractId: params.accountContractId,
    guardianContractId: params.guardianContractId,
    nonce: params.nonce,
    expiresAtUnix,
  });

  const t0 = performance.now();
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  const t1 = performance.now();
  const signature = ml_dsa65.sign(digestBytes, secretKey, {
    context: CONTEXT_BYTES,
  });
  const t2 = performance.now();
  const verified = ml_dsa65.verify(signature, digestBytes, publicKey, {
    context: CONTEXT_BYTES,
  });
  const t3 = performance.now();

  const pubKeyCopy = Uint8Array.from(publicKey);
  const sigCopy = Uint8Array.from(signature);
  const pubSha256 = bytesToHex(sha256(pubKeyCopy));

  return {
    action: params.action,
    actionTag,
    accountContractId: params.accountContractId,
    guardianContractId: params.guardianContractId,
    nonce: params.nonce,
    expiresAtUnix,
    contextString: FIPS204_CONTEXT_STRING,
    contextByteLength: CONTEXT_BYTES.length,
    digestBytes,
    digestHex: bytesToHex(digestBytes),
    publicKeyBytes: pubKeyCopy,
    publicKeyHex: bytesToHex(pubKeyCopy),
    publicKeyLength: pubKeyCopy.length,
    publicKeySha256Hex: pubSha256,
    signatureBytes: sigCopy,
    signatureHex: bytesToHex(sigCopy),
    signatureLength: sigCopy.length,
    verified,
    tamperedVerified: null,
    timingsMs: {
      keygen: Number((t1 - t0).toFixed(2)),
      sign: Number((t2 - t1).toFixed(2)),
      verify: Number((t3 - t2).toFixed(2)),
      total: Number((t3 - t0).toFixed(2)),
    },
    generatedAtIso: new Date().toISOString(),
  };
}

/**
 * Flips a single bit in the signed policy digest and verifies that ML-DSA-65 rejects it.
 */
export function verifyTamperedDigest(artifact: BrowserPqArtifact): boolean {
  const tampered = Uint8Array.from(artifact.digestBytes);
  tampered[0] = (tampered[0] ?? 0) ^ 0x01;
  return ml_dsa65.verify(
    artifact.signatureBytes,
    tampered,
    artifact.publicKeyBytes,
    { context: CONTEXT_BYTES },
  );
}

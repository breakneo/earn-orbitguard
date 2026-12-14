import { describe, expect, it } from "vitest";
import {
  FIPS204_CONTEXT_STRING,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  runBrowserMlDsa65Inspection,
  verifyTamperedDigest,
} from "../src/lib/pqBrowser";

describe("Browser-native FIPS 204 ML-DSA-65 inspector engine", () => {
  it("generates 1,952-byte pubkey, 3,309-byte signature with context orbitguard-pq-v1, and rejects tampered digests", () => {
    const seed = new Uint8Array(32).fill(7);
    const artifact = runBrowserMlDsa65Inspection({
      action: "emergency_freeze",
      accountContractId:
        "CD3AORDIIYRXO5RT3YIQMNBBN2RVKWVI5EWDMY724LTZXNQQFAXMMDDS",
      guardianContractId:
        "CBMW3CXJLQVKOU22WOH4FAVTLWN7VEHYHEH4XIFVS3ZWLI3UTUJTH22G",
      nonce: 3,
      seed,
    });

    expect(artifact.contextString).toBe(FIPS204_CONTEXT_STRING);
    expect(artifact.contextByteLength).toBe(16);
    expect(artifact.publicKeyLength).toBe(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(artifact.signatureLength).toBe(ML_DSA_65_SIGNATURE_BYTES);
    expect(artifact.digestHex).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.publicKeySha256Hex).toMatch(/^[0-9a-f]{64}$/);
    expect(artifact.verified).toBe(true);
    expect(artifact.timingsMs.total).toBeGreaterThanOrEqual(0);

    // Flipping a single bit in the signed digest must fail ML-DSA-65 verification
    expect(verifyTamperedDigest(artifact)).toBe(false);
  });
});

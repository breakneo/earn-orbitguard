import { describe, expect, it } from "vitest";
import {
  GUARDIAN_CONTEXT_BYTES,
  ML_DSA_65_PUBLIC_KEY_LEN,
  ML_DSA_65_SIGNATURE_LEN,
  TESTNET_DEPLOYMENTS,
  TESTNET_NETWORK_PASSPHRASE,
  buildFreezeDigest,
  buildRotateAgentDigest,
  buildSetDelegateDigest,
  buildUpdatePolicyDigest,
  bytesToHex,
  generateGuardianKeypair,
  hexToBytes,
  signGuardianDigest,
  verifyGuardianDigest,
} from "../src/index.js";

/**
 * Authoritative cross-language golden vectors computed on Stellar Testnet Protocol 30
 * by calling `OrbitGuardAccount` (`CAS4FAFD...`) -> `PqGuardian` (`CDHK2DUE...`)
 * `preview_*_digest` entry points directly.
 */
const LIVE_TESTNET_TARGET = {
  networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
  accountAddress: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
  nonce: 4n,
  expiresAt: 1_800_000_000n,
};

describe("ML-DSA-65 Post-Quantum Helpers & Rust Cross-Language Digest Parity", () => {
  it("matches live Protocol 30 Testnet preview_freeze_digest(true)", () => {
    const digest = buildFreezeDigest(LIVE_TESTNET_TARGET, true);
    expect(bytesToHex(digest)).toBe(
      "69d41a8e6948f3e0bc15a28328e334ae57357a0b7c7c48a8d86b0aa1af8311dd",
    );
  });

  it("matches live Protocol 30 Testnet preview_freeze_digest(false)", () => {
    const digest = buildFreezeDigest(LIVE_TESTNET_TARGET, false);
    expect(bytesToHex(digest)).toBe(
      "b4b4cca66ad1eb752e9ca36107e4b43854f806618367e60b59c97d940663495d",
    );
  });

  it("matches live Protocol 30 Testnet preview_rotate_agent_digest", () => {
    const rotatedKey = hexToBytes(
      "8dd6febff8951aea3f69462bbcf4b10ce0b4206fd48938c405bcea339812cbba",
    );
    const digest = buildRotateAgentDigest(LIVE_TESTNET_TARGET, rotatedKey);
    expect(bytesToHex(digest)).toBe(
      "eff49589d7b82c637a464f0313562f733417153c7cf4badd7c7f5a9b3b09dc85",
    );
  });

  it("matches live Protocol 30 Testnet preview_update_policy_digest", () => {
    const digest = buildUpdatePolicyDigest(LIVE_TESTNET_TARGET, {
      dailyLimit: 1_000_000_000n,
      maxPerTx: 250_000_000n,
      addMerchants: [
        "GCQHI2ZCGF6DRER2QVFDJN5OM6U5MJUKPYPXYZZKPOQD5UDV7N7S7IZA",
      ],
      removeMerchants: [
        "GD57NMOSYLV3YVNNWK47H7LGUIWMK5N5QQUWMWT3JW7UIHSLVIZEZB6B",
      ],
    });
    expect(bytesToHex(digest)).toBe(
      "b2e774f649ec681c8786a6866b4ec4c8d51f56fe893b44fceda38a84ed1ecda6",
    );
  });

  it("matches live Protocol 30 Testnet preview_set_delegate_digest(Some & None)", () => {
    const someDigest = buildSetDelegateDigest(
      LIVE_TESTNET_TARGET,
      TESTNET_DEPLOYMENTS.pqGuardianContractId,
    );
    expect(bytesToHex(someDigest)).toBe(
      "a52fc9b4766c90337f3ea71290d2d57243255306b19c5e3c52531c90c424ae12",
    );

    const noneDigest = buildSetDelegateDigest(LIVE_TESTNET_TARGET, null);
    expect(bytesToHex(noneDigest)).toBe(
      "a61411001065d992bbe3f028cd568f1673119f1509ce71104bd7490561ff3e6e",
    );
  });

  it("generates valid FIPS 204 ML-DSA-65 keys and enforces orbitguard-pq-v1 context", () => {
    const seed = new Uint8Array(32).fill(7);
    const kp = generateGuardianKeypair(seed);
    expect(kp.publicKey.length).toBe(ML_DSA_65_PUBLIC_KEY_LEN);
    expect(kp.publicKeySha256Hex).toMatch(/^[0-9a-f]{64}$/);

    const digest = buildFreezeDigest(LIVE_TESTNET_TARGET, true);
    const sig = signGuardianDigest(digest, kp.secretKey, {
      deterministic: true,
    });
    expect(sig.length).toBe(ML_DSA_65_SIGNATURE_LEN);

    // Must verify under exact `orbitguard-pq-v1` context
    expect(verifyGuardianDigest(sig, digest, kp.publicKey)).toBe(true);
    expect(
      verifyGuardianDigest(sig, digest, kp.publicKey, GUARDIAN_CONTEXT_BYTES),
    ).toBe(true);

    // Must fail under empty or mismatched context
    expect(verifyGuardianDigest(sig, digest, kp.publicKey, new Uint8Array())).toBe(
      false,
    );
    expect(
      verifyGuardianDigest(
        sig,
        digest,
        kp.publicKey,
        new TextEncoder().encode("wrong-ctx"),
      ),
    ).toBe(false);

    // Must fail when signature byte is tampered
    const tampered = Uint8Array.from(sig);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(verifyGuardianDigest(tampered, digest, kp.publicKey)).toBe(false);
  });
});

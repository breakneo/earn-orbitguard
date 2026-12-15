import { describe, expect, it } from "vitest";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  ML_DSA_65_PUBLIC_KEY_LEN,
  ML_DSA_65_SIGNATURE_LEN,
  ORBITGUARD_PQ_CONTEXT,
  buildSafeEnvSnippet,
  decryptVaultBackup,
  encryptVaultBackup,
  generateBrowserGuardianKeypair,
  hexToBytes,
  signGovernanceDigestInBrowser,
} from "../src/lib/vaultKeystore";

describe("Browser Non-Custodial ML-DSA-65 Vault Keystore", () => {
  it("generates a 1,952-byte ML-DSA-65 keypair and produces verifiable 3,309-byte orbitguard-pq-v1 signatures", () => {
    const seed = new Uint8Array(32).fill(42);
    const kp = generateBrowserGuardianKeypair(seed);

    expect(kp.publicKeyBytes.length).toBe(ML_DSA_65_PUBLIC_KEY_LEN);
    expect(kp.publicKeyHex.length).toBe(ML_DSA_65_PUBLIC_KEY_LEN * 2);
    expect(kp.publicKeySha256Hex).toMatch(/^[0-9a-f]{64}$/);

    const digestHex = "ab".repeat(32);
    const signed = signGovernanceDigestInBrowser(digestHex, kp.secretKey);
    expect(signed.signatureLength).toBe(ML_DSA_65_SIGNATURE_LEN);
    expect(signed.signatureHex.length).toBe(ML_DSA_65_SIGNATURE_LEN * 2);

    const valid = ml_dsa65.verify(
      signed.signatureBytes,
      hexToBytes(digestHex),
      kp.publicKeyBytes,
      { context: new TextEncoder().encode(ORBITGUARD_PQ_CONTEXT) },
    );
    expect(valid).toBe(true);
  });

  it("encrypts and decrypts vault key backups with Web Crypto PBKDF2-SHA256 + AES-256-GCM and rejects wrong passphrases", async () => {
    const kp = generateBrowserGuardianKeypair(new Uint8Array(32).fill(7));

    const envelope = await encryptVaultBackup(
      {
        version: 1,
        label: "Treasury Vault",
        accountContractId:
          "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
        guardianContractId:
          "CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G",
        guardianPublicKeyHex: kp.publicKeyHex,
        guardianPublicKeySha256Hex: kp.publicKeySha256Hex,
        guardianSeedHex: kp.seedHex,
        createdAt: kp.createdAt,
      },
      "correct-horse-battery",
    );

    expect(envelope.format).toBe("orbitguard-vault-backup-v1");
    expect(envelope.cipher).toBe("AES-256-GCM");
    expect(JSON.stringify(envelope)).not.toContain(kp.seedHex);

    const restored = await decryptVaultBackup(
      envelope,
      "correct-horse-battery",
    );
    expect(restored.backup.label).toBe("Treasury Vault");
    expect(restored.keyMaterial.publicKeyHex).toBe(kp.publicKeyHex);
    expect(restored.keyMaterial.publicKeySha256Hex).toBe(kp.publicKeySha256Hex);

    await expect(
      decryptVaultBackup(envelope, "wrong-passphrase"),
    ).rejects.toThrow(/Failed to decrypt backup/i);
  });

  it("produces a zero-secret .env export snippet", () => {
    const snippet = buildSafeEnvSnippet({
      accountContractId:
        "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
      guardianContractId:
        "CDHK2DUEM3ZFZCPMRGG3DIZUOPYH6PIBY2NT7U4OFU4F372QILVK4K7G",
      tokenContractId:
        "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      allowlistedMerchant:
        "GCQHI2ZCGF6DRER2QVFDJN5OM6U5MJUKPYPXYZZKPOQD5UDV7N7S7IZA",
      untrustedMerchant:
        "GD57NMOSYLV3YVNNWK47H7LGUIWMK5N5QQUWMWT3JW7UIHSLVIZEZB6B",
      guardianPublicKeySha256: "12".repeat(32),
    });

    expect(snippet).toContain(
      "ORBITGUARD_ACCOUNT_CONTRACT_ID=CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
    );
    expect(snippet).toContain("Zero Private Keys Included");
  });
});

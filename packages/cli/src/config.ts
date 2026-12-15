import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export interface LocalVaultConfigFile {
  version: 1;
  network: "testnet" | "public";
  rpcUrl: string;
  networkPassphrase: string;
  tokenContractId: string;
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKeySha256: string;
  /** 32-byte hex ML-DSA-65 seed (regenerates exact 1,952-byte PK & 4,032-byte SK locally). */
  guardianSeedHex: string;
  agentPublicKeyHex: string;
  agentSecret: string;
  feePayerPublicKey: string;
  feePayerSecret: string;
  allowlistedMerchants: string[];
  revokedAgentPublicKeys?: string[];
  createdAt: string;
  updatedAt?: string;
}

/**
 * Writes a local OrbitGuard non-custodial vault config JSON file with strict `0600`
 * owner-only file permissions so ML-DSA-65 and Ed25519 keys stay protected on disk.
 */
export function writeVaultConfigFile(
  filePath: string,
  config: LocalVaultConfigFile,
): string {
  const absPath = resolve(filePath);
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(absPath, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(absPath, 0o600);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod
  }
  return absPath;
}

export function readVaultConfigFile(filePath: string): LocalVaultConfigFile {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new Error(`OrbitGuard vault config file not found: ${absPath}`);
  }
  const raw = readFileSync(absPath, "utf8");
  const parsed = JSON.parse(raw) as Partial<LocalVaultConfigFile>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.accountContractId !== "string"
  ) {
    throw new Error(
      `Invalid OrbitGuard vault config file at ${absPath}: missing accountContractId.`,
    );
  }
  return parsed as LocalVaultConfigFile;
}

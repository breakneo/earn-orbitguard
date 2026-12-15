import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  OrbitGuardPolicyError,
  TESTNET_DEPLOYMENTS,
  TESTNET_NETWORK_PASSPHRASE,
  bytesToHex,
  formatContractLinks,
  formatTxLinks,
  generateGuardianKeypair,
  parseContractError,
  type OrbitGuardAccountSnapshot,
  type OrbitGuardClient,
} from "@orbitguard/sdk";
import {
  CliArgumentError,
  parseCliArgs,
  readVaultConfigFile,
  runOrbitGuardCli,
  writeVaultConfigFile,
} from "../src/index.js";

function makeMockClient(): OrbitGuardClient {
  const accountId = TESTNET_DEPLOYMENTS.orbitGuardAccountContractId;
  const guardianId = TESTNET_DEPLOYMENTS.pqGuardianContractId;
  const allowlisted = Keypair.random().publicKey();
  let frozen = false;
  let nonce = 4n;

  const snapshot = (): OrbitGuardAccountSnapshot => ({
    accountContractId: accountId,
    accountLinks: formatContractLinks(accountId, "testnet"),
    guardianContractId: guardianId,
    guardianLinks: formatContractLinks(guardianId, "testnet"),
    config: {
      guardian: guardianId,
      agentPublicKeyHex: "aa".repeat(32),
      delegateAgent: null,
      token: NATIVE_XLM_SAC_TESTNET,
      frozen,
    },
    policy: {
      dailyLimit: 1_000_000_000n,
      maxPerTx: 250_000_000n,
      windowSeconds: 86_400n,
      merchantCount: 1,
    },
    spendState: {
      windowStart: 1_700_000_000n,
      windowSpent: 15_000_000n,
      remainingDaily: 985_000_000n,
      totalSpent: 15_000_000n,
      txCount: 1n,
      lastSpendTs: 1_700_000_100n,
      windowResetsAt: 1_700_086_400n,
    },
    allowlist: [allowlisted],
    guardianNonce: nonce,
    tokenBalanceStroops: 485_000_000n,
    ledgerSequence: 6_250_100,
    ledgerTimestamp: 1_700_000_200,
  });

  return {
    accountContractId: accountId,
    network: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    async getSnapshot() {
      return snapshot();
    },
    async emergencyFreeze() {
      frozen = true;
      const cur = nonce;
      nonce += 1n;
      const txHash = "a".repeat(64);
      return {
        txHash,
        ledger: 6_250_101,
        createdAt: 1_700_000_205,
        links: formatTxLinks(txHash, "testnet"),
        nonce: cur,
        expiresAt: 1_700_000_505n,
        digestHex: "11".repeat(32),
      };
    },
    async unfreeze() {
      frozen = false;
      const cur = nonce;
      nonce += 1n;
      const txHash = "b".repeat(64);
      return {
        txHash,
        ledger: 6_250_102,
        createdAt: 1_700_000_210,
        links: formatTxLinks(txHash, "testnet"),
        nonce: cur,
        expiresAt: 1_700_000_510n,
        digestHex: "22".repeat(32),
      };
    },
    async rotateAgentKey() {
      const cur = nonce;
      nonce += 1n;
      const txHash = "c".repeat(64);
      return {
        txHash,
        ledger: 6_250_103,
        createdAt: 1_700_000_215,
        links: formatTxLinks(txHash, "testnet"),
        nonce: cur,
        expiresAt: 1_700_000_515n,
        digestHex: "33".repeat(32),
      };
    },
  } as unknown as OrbitGuardClient;
}

describe("@orbitguard/cli — Argument Parsing, Formatting & --json Envelopes", () => {
  it("parses commands, repeatable flags, =syntax, and rejects malformed args", () => {
    const p1 = parseCliArgs([
      "status",
      "--account",
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      "--rpc=https://soroban-testnet.stellar.org",
      "--json",
    ]);
    expect(p1.command).toBe("status");
    expect(p1.flags.account).toBe(
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
    );
    expect(p1.flags.rpc).toBe("https://soroban-testnet.stellar.org");
    expect(p1.json).toBe(true);

    const p2 = parseCliArgs([
      "init-vault",
      "--daily",
      "25",
      "--per-tx",
      "6",
      "--merchant",
      "GAAA",
      "--merchant",
      "GBBB,GCCC",
    ]);
    expect(p2.command).toBe("init-vault");
    expect(p2.flags.merchant).toEqual(["GAAA", "GBBB", "GCCC"]);

    const p3 = parseCliArgs([
      "pay",
      "http://127.0.0.1:3042/api/market-signal",
      "--amount",
      "1.5",
      "--json",
    ]);
    expect(p3.command).toBe("pay");
    expect(p3.positionals).toEqual(["http://127.0.0.1:3042/api/market-signal"]);

    expect(() => parseCliArgs(["unknown-cmd"])).toThrow(CliArgumentError);
    expect(() => parseCliArgs(["status", "--account"])).toThrow(
      CliArgumentError,
    );
  });

  it("formats status output in both human and structured --json envelope modes", async () => {
    const client = makeMockClient();

    const jsonRes = await runOrbitGuardCli(
      [
        "status",
        "--account",
        TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
        "--json",
      ],
      { createClient: () => client },
    );
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRes.output) as {
      ok: boolean;
      command: string;
      data: {
        network: string;
        account: {
          accountContractId: string;
          frozen: boolean;
          policy: { dailyLimitXlm: string; maxPerTxXlm: string };
          tokenBalanceXlm: string;
        };
      };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("status");
    expect(parsed.data.network).toBe("testnet");
    expect(parsed.data.account.accountContractId).toBe(
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
    );
    expect(parsed.data.account.policy.dailyLimitXlm).toBe("100");
    expect(parsed.data.account.policy.maxPerTxXlm).toBe("25");
    expect(parsed.data.account.tokenBalanceXlm).toBe("48.5");

    const humanRes = await runOrbitGuardCli(
      ["status", "--account", TESTNET_DEPLOYMENTS.orbitGuardAccountContractId],
      { createClient: () => client },
    );
    expect(humanRes.exitCode).toBe(0);
    expect(humanRes.output).toContain("OrbitGuard Account Status");
    expect(humanRes.output).toContain("100 XLM");
    expect(humanRes.output).toContain("25 XLM");
  });

  it("writes 0600 local vault config and executes freeze / rotate-key / unfreeze with local ML-DSA-65 signing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orbitguard-cli-test-"));
    try {
      const cfgPath = join(dir, "vault.orbitguard.json");
      const guardian = generateGuardianKeypair(new Uint8Array(32).fill(13));
      const agentKp = Keypair.random();
      const feePayerKp = Keypair.random();

      writeVaultConfigFile(cfgPath, {
        version: 1,
        network: "testnet",
        rpcUrl: "https://soroban-testnet.stellar.org",
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        tokenContractId: NATIVE_XLM_SAC_TESTNET,
        accountContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
        guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
        guardianPublicKeySha256: guardian.publicKeySha256Hex,
        guardianSeedHex: bytesToHex(guardian.seed),
        agentPublicKeyHex: bytesToHex(Uint8Array.from(agentKp.rawPublicKey())),
        agentSecret: agentKp.secret(),
        feePayerPublicKey: feePayerKp.publicKey(),
        feePayerSecret: feePayerKp.secret(),
        allowlistedMerchants: [],
        createdAt: new Date().toISOString(),
      });

      const mode = statSync(cfgPath).mode & 0o777;
      expect(mode).toBe(0o600);

      const client = makeMockClient();

      const freezeRes = await runOrbitGuardCli(
        ["freeze", "--config", cfgPath, "--json"],
        { createClient: () => client },
      );
      expect(freezeRes.exitCode).toBe(0);
      const freezeJson = JSON.parse(freezeRes.output) as {
        ok: boolean;
        data: { txHash: string; nonce: string };
      };
      expect(freezeJson.ok).toBe(true);
      expect(freezeJson.data.txHash).toBe("a".repeat(64));
      expect(freezeJson.data.nonce).toBe("4");

      const rotateRes = await runOrbitGuardCli(
        ["rotate-key", "--config", cfgPath, "--json"],
        { createClient: () => client },
      );
      expect(rotateRes.exitCode).toBe(0);
      const rotateJson = JSON.parse(rotateRes.output) as {
        ok: boolean;
        data: { txHash: string; newAgentPublicKeyHex: string };
      };
      expect(rotateJson.ok).toBe(true);
      expect(rotateJson.data.newAgentPublicKeyHex).toMatch(/^[0-9a-f]{64}$/);

      // Config file was updated with rotated key and revoked old key!
      const updatedCfg = readVaultConfigFile(cfgPath);
      expect(updatedCfg.agentPublicKeyHex).toBe(
        rotateJson.data.newAgentPublicKeyHex,
      );
      expect(updatedCfg.revokedAgentPublicKeys).toContain(
        bytesToHex(Uint8Array.from(agentKp.rawPublicKey())),
      );

      const unfreezeRes = await runOrbitGuardCli(
        ["unfreeze", "--config", cfgPath, "--json"],
        { createClient: () => client },
      );
      expect(unfreezeRes.exitCode).toBe(0);
      expect(JSON.parse(unfreezeRes.output).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps OrbitGuardPolicyError to exit code 2 with structured JSON error envelope", async () => {
    const failingClient = {
      async getSnapshot() {
        throw new OrbitGuardPolicyError(
          parseContractError("HostError: Error(Contract, #1)"),
        );
      },
    } as unknown as OrbitGuardClient;

    const res = await runOrbitGuardCli(
      [
        "status",
        "--account",
        TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
        "--json",
      ],
      { createClient: () => failingClient },
    );
    expect(res.exitCode).toBe(2);
    const parsed = JSON.parse(res.output) as {
      ok: boolean;
      error: { code: string; contractErrorNumber: number };
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe("ACCOUNT_FROZEN");
    expect(parsed.error.contractErrorNumber).toBe(1);
  });
});

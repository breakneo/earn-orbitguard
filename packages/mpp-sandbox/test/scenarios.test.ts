import { afterEach, describe, expect, it } from "vitest";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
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
  type BuildAgentTransferOptions,
  type OrbitGuardAccountSnapshot,
  type OrbitGuardClient,
} from "@orbitguard/sdk";
import {
  startSandboxServer,
  type RunningSandboxServer,
  type ScenarioExecutionResult,
} from "../src/index.js";

/**
 * Deterministic in-memory model of `OrbitGuardAccount` + `PqGuardian` enforcing the exact
 * contract policy rules so all 4 scenarios + governance endpoints run offline in CI.
 */
function createStatefulMockOrbitGuard(params: {
  accountContractId: string;
  guardianContractId: string;
  allowlistedMerchant: string;
  initialAgentKp: Keypair;
}) {
  let frozen = false;
  let activeAgentPubHex = bytesToHex(
    Uint8Array.from(params.initialAgentKp.rawPublicKey()),
  );
  let dailyLimit = 200_000_000n; // 20 XLM
  let maxPerTx = 50_000_000n; // 5 XLM
  const allowlistSet = new Set<string>([params.allowlistedMerchant]);
  let windowSpent = 0n;
  let txCount = 0n;
  let balance = 500_000_000n;
  let guardianNonce = 0n;
  let seq = 100;

  const enforcePolicy = (
    agentKeypair: Keypair,
    recipient: string,
    amountStroops: bigint,
  ) => {
    const signerHex = bytesToHex(Uint8Array.from(agentKeypair.rawPublicKey()));
    if (signerHex !== activeAgentPubHex) {
      throw new OrbitGuardPolicyError(
        parseContractError("HostError: Error(Crypto, InvalidInput)"),
      );
    }
    if (frozen) {
      throw new OrbitGuardPolicyError(
        parseContractError("HostError: Error(Contract, #1)"),
      );
    }
    if (!allowlistSet.has(recipient)) {
      throw new OrbitGuardPolicyError(
        parseContractError("HostError: Error(Contract, #6)"),
      );
    }
    if (amountStroops > maxPerTx) {
      throw new OrbitGuardPolicyError(
        parseContractError("HostError: Error(Contract, #4)"),
      );
    }
    if (windowSpent + amountStroops > dailyLimit) {
      throw new OrbitGuardPolicyError(
        parseContractError("HostError: Error(Contract, #5)"),
      );
    }
  };

  const client = {
    accountContractId: params.accountContractId,
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    network: "testnet" as const,

    async getSnapshot(): Promise<OrbitGuardAccountSnapshot> {
      return {
        accountContractId: params.accountContractId,
        accountLinks: formatContractLinks(params.accountContractId, "testnet"),
        guardianContractId: params.guardianContractId,
        guardianLinks: formatContractLinks(params.guardianContractId, "testnet"),
        config: {
          guardian: params.guardianContractId,
          agentPublicKeyHex: activeAgentPubHex,
          delegateAgent: null,
          token: NATIVE_XLM_SAC_TESTNET,
          frozen,
        },
        policy: {
          dailyLimit,
          maxPerTx,
          windowSeconds: 86_400n,
          merchantCount: allowlistSet.size,
        },
        spendState: {
          windowStart: 1_700_000_000n,
          windowSpent,
          remainingDaily: dailyLimit > windowSpent ? dailyLimit - windowSpent : 0n,
          totalSpent: windowSpent,
          txCount,
          lastSpendTs: 1_700_000_100n,
          windowResetsAt: 1_700_086_400n,
        },
        allowlist: [...allowlistSet],
        guardianNonce,
        tokenBalanceStroops: balance,
        ledgerSequence: 6_300_000 + seq,
        ledgerTimestamp: 1_700_000_100,
      };
    },

    async buildSignedAgentTransferTx(opts: BuildAgentTransferOptions) {
      enforcePolicy(opts.agentKeypair, opts.recipient, opts.amountStroops);
      seq += 1;
      const source = new Account(opts.feePayerAddress, String(seq));
      const op = Operation.invokeContractFunction({
        contract: opts.tokenContractId,
        function: "transfer",
        args: [
          new Address(params.accountContractId).toScVal(),
          new Address(opts.recipient).toScVal(),
          nativeToScVal(opts.amountStroops, { type: "i128" }),
        ],
      });
      const transaction = new TransactionBuilder(source, {
        fee: BASE_FEE,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      })
        .addOperation(op)
        .setTimeout(180)
        .build();
      return {
        transaction,
        authEntry: undefined as never,
        validUntilLedgerSeq: 6_300_100,
        simulationEventsCount: 1,
      };
    },

    async emergencyFreeze() {
      const nonce = guardianNonce;
      guardianNonce += 1n;
      frozen = true;
      seq += 1;
      const txHash = `${seq}`.padStart(64, "f");
      return {
        txHash,
        ledger: 6_300_000 + seq,
        createdAt: 1_700_000_200,
        links: formatTxLinks(txHash, "testnet"),
        nonce,
        expiresAt: 1_700_000_500n,
        digestHex: "11".repeat(32),
      };
    },

    async unfreeze() {
      const nonce = guardianNonce;
      guardianNonce += 1n;
      frozen = false;
      seq += 1;
      const txHash = `${seq}`.padStart(64, "e");
      return {
        txHash,
        ledger: 6_300_000 + seq,
        createdAt: 1_700_000_210,
        links: formatTxLinks(txHash, "testnet"),
        nonce,
        expiresAt: 1_700_000_510n,
        digestHex: "22".repeat(32),
      };
    },

    async rotateAgentKey(opts: { newAgentPublicKey: Uint8Array }) {
      const nonce = guardianNonce;
      guardianNonce += 1n;
      activeAgentPubHex = bytesToHex(opts.newAgentPublicKey);
      seq += 1;
      const txHash = `${seq}`.padStart(64, "d");
      return {
        txHash,
        ledger: 6_300_000 + seq,
        createdAt: 1_700_000_220,
        links: formatTxLinks(txHash, "testnet"),
        nonce,
        expiresAt: 1_700_000_520n,
        digestHex: "33".repeat(32),
      };
    },

    async updatePolicy(opts: {
      dailyLimit: bigint;
      maxPerTx: bigint;
      addMerchants?: readonly string[];
      removeMerchants?: readonly string[];
    }) {
      if (opts.dailyLimit < 0n || opts.maxPerTx < 0n || opts.maxPerTx > opts.dailyLimit) {
        throw new OrbitGuardPolicyError(
          parseContractError("HostError: Error(Contract, #2)"),
        );
      }
      const nonce = guardianNonce;
      guardianNonce += 1n;
      dailyLimit = opts.dailyLimit;
      maxPerTx = opts.maxPerTx;
      for (const m of opts.addMerchants ?? []) {
        allowlistSet.add(m);
      }
      for (const m of opts.removeMerchants ?? []) {
        allowlistSet.delete(m);
      }
      seq += 1;
      const txHash = `${seq}`.padStart(64, "a");
      return {
        txHash,
        ledger: 6_300_000 + seq,
        createdAt: 1_700_000_230,
        links: formatTxLinks(txHash, "testnet"),
        nonce,
        expiresAt: 1_700_000_530n,
        digestHex: "44".repeat(32),
      };
    },
  } as unknown as OrbitGuardClient;

  const settlementAdapter = {
    async settlePullTransaction(p: {
      expectedFrom: string;
      expectedRecipient: string;
      expectedCurrency: string;
      expectedAmount: bigint;
    }) {
      windowSpent += p.expectedAmount;
      balance -= p.expectedAmount;
      txCount += 1n;
      seq += 1;
      return {
        txHash: `${seq}`.padStart(64, "c"),
        ledger: 6_300_000 + seq,
        createdAt: 1_700_000_150 + seq,
        from: p.expectedFrom,
        recipient: p.expectedRecipient,
        currency: p.expectedCurrency,
        amountStroops: p.expectedAmount,
        sponsored: false,
      };
    },
  };

  return { client, settlementAdapter };
}

describe("OrbitGuard Sandbox 4-Scenario Orchestration API (/api/demo/run-scenario)", () => {
  let running: RunningSandboxServer | undefined;

  afterEach(async () => {
    if (running) {
      await running.close();
      running = undefined;
    }
  });

  it("executes all 4 core scenarios + stream_inference + rotate + unfreeze cleanly via HTTP API", async () => {
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();
    const agentKp = Keypair.random();
    const feePayerKp = Keypair.random();
    const guardianKp = generateGuardianKeypair(new Uint8Array(32).fill(9));

    const mock = createStatefulMockOrbitGuard({
      accountContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
      allowlistedMerchant,
      initialAgentKp: agentKp,
    });

    running = await startSandboxServer({
      host: "127.0.0.1",
      port: 0,
      mppSecretKey: "scenario-test-secret-0123456789abcdef",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: mock.client,
      settlementAdapter: mock.settlementAdapter,
      demoSigners: {
        agentKeypair: agentKp,
        feePayerKeypair: feePayerKp,
        guardianSecretKey: guardianKp.secretKey,
      },
    });

    const run = async (
      payload: Record<string, unknown>,
    ): Promise<ScenarioExecutionResult> => {
      const res = await fetch(`${running!.url}/api/demo/run-scenario`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        ok: boolean;
        result: ScenarioExecutionResult;
      };
      return json.result;
    };

    // Health check
    const health = await fetch(`${running.url}/api/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      demoScenariosReady: boolean;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.demoScenariosReady).toBe(true);

    // Scenario 1: Allowlisted payment settles
    const s1 = await run({ scenario: "allowed_payment", amountXlm: "1.5" });
    expect(s1.passed).toBe(true);
    expect(s1.status).toBe("SETTLED");
    expect(s1.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(s1.afterState?.spendState.windowSpentXlm).toBe("1.5");

    // Scenario 1b: Metered inference stream settles 2 chunks
    const s1b = await run({
      scenario: "stream_inference",
      amountXlm: "0.5",
      chunks: 2,
    });
    expect(s1b.passed).toBe(true);
    expect(s1b.status).toBe("SETTLED");
    expect(s1b.afterState?.spendState.windowSpentXlm).toBe("2.5");

    // Scenario 2: Over per-tx cap rejected on-chain
    const s2 = await run({ scenario: "over_budget", amountXlm: "8" });
    expect(s2.passed).toBe(true);
    expect(s2.status).toBe("BLOCKED_ON_CHAIN");
    expect(s2.policyError?.code).toBe("PER_TX_CAP_EXCEEDED");
    expect(s2.afterState?.spendState.windowSpentXlm).toBe("2.5");

    // Scenario 3: Non-allowlisted merchant rejected on-chain
    const s3 = await run({ scenario: "untrusted_merchant", amountXlm: "1" });
    expect(s3.passed).toBe(true);
    expect(s3.status).toBe("BLOCKED_ON_CHAIN");
    expect(s3.policyError?.code).toBe("MERCHANT_NOT_ALLOWLISTED");

    // Scenario 4: ML-DSA-65 Freeze & Immediate Block
    const s4 = await run({ scenario: "pq_freeze_and_block" });
    expect(s4.passed).toBe(true);
    expect(s4.status).toBe("BLOCKED_ON_CHAIN");
    expect(s4.policyError?.code).toBe("ACCOUNT_FROZEN");
    expect(s4.afterState?.frozen).toBe(true);

    // Clicking allowed_payment while frozen surfaces ACCOUNT_FROZEN #1
    const sBlockedWhileFrozen = await run({
      scenario: "allowed_payment",
      amountXlm: "1.5",
    });
    expect(sBlockedWhileFrozen.passed).toBe(false);
    expect(sBlockedWhileFrozen.policyError?.code).toBe("ACCOUNT_FROZEN");
    expect(sBlockedWhileFrozen.policyError?.contractErrorNumber).toBe(1);

    // Combined Rotate + Unfreeze restores active service and tracks revoked key
    const sRotAndUnf = await run({ scenario: "pq_rotate_and_unfreeze" });
    expect(sRotAndUnf.passed).toBe(true);
    expect(sRotAndUnf.status).toBe("GOVERNANCE_CONFIRMED");
    expect(sRotAndUnf.afterState?.frozen).toBe(false);
    expect(sRotAndUnf.secondaryTxHashes?.length).toBe(1);
    expect(sRotAndUnf.policyError?.code).toBe("INVALID_AGENT_SIG");

    // Standalone Rotate + Unfreeze still work
    const sRot = await run({ scenario: "pq_rotate_agent" });
    expect(sRot.passed).toBe(true);
    expect(sRot.status).toBe("GOVERNANCE_CONFIRMED");

    const sUnf = await run({ scenario: "pq_unfreeze" });
    expect(sUnf.passed).toBe(true);
    expect(sUnf.afterState?.frozen).toBe(false);

    // State endpoint reflects activity log + sessions + revoked keys
    const stateRes = await fetch(`${running.url}/api/account/state`);
    expect(stateRes.status).toBe(200);
    const stateJson = (await stateRes.json()) as {
      ok: boolean;
      revokedAgentKeys: string[];
      recentActivity: unknown[];
      streamSessions: unknown[];
    };
    expect(stateJson.ok).toBe(true);
    expect(stateJson.revokedAgentKeys.length).toBeGreaterThanOrEqual(2);
    expect(stateJson.recentActivity.length).toBeGreaterThanOrEqual(7);
    expect(stateJson.streamSessions.length).toBe(1);
  });

  it("validates and executes ML-DSA-65 on-chain policy updates via POST /api/policy/update", async () => {
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();
    const agentKp = Keypair.random();
    const feePayerKp = Keypair.random();
    const guardianKp = generateGuardianKeypair(new Uint8Array(32).fill(11));

    const mock = createStatefulMockOrbitGuard({
      accountContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
      allowlistedMerchant,
      initialAgentKp: agentKp,
    });

    running = await startSandboxServer({
      host: "127.0.0.1",
      port: 0,
      mppSecretKey: "policy-test-secret-0123456789abcdef",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: mock.client,
      settlementAdapter: mock.settlementAdapter,
      demoSigners: {
        agentKeypair: agentKp,
        feePayerKeypair: feePayerKp,
        guardianSecretKey: guardianKp.secretKey,
      },
    });

    // 1) Invalid inputs return 400 cleanly
    const badJsonRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    expect(badJsonRes.status).toBe(400);

    const emptyRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);

    const badAmountRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dailyLimitXlm: "-5" }),
    });
    expect(badAmountRes.status).toBe(400);

    const capGtDailyRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dailyLimitXlm: "10", maxPerTxXlm: "15" }),
    });
    expect(capGtDailyRes.status).toBe(400);

    const badAddrRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowlist: ["NOT_A_STELLAR_ADDRESS"] }),
    });
    expect(badAddrRes.status).toBe(400);

    // 2) Valid ML-DSA-65 policy update raising limits & allowlisting untrustedMerchant
    const updateRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dailyLimitXlm: "35",
        maxPerTxXlm: "9",
        allowlist: [allowlistedMerchant, untrustedMerchant],
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateJson = (await updateRes.json()) as {
      ok: boolean;
      result: {
        category: string;
        status: string;
        txHash: string;
        links: { stellarExpert: string };
        addedMerchants: string[];
        removedMerchants: string[];
      };
      accountState: {
        policy: { dailyLimitXlm: string; maxPerTxXlm: string; merchantCount: number };
        allowlist: string[];
        guardianNonce: string;
      };
      merchants: { allowlisted: string; untrusted: string };
    };
    expect(updateJson.ok).toBe(true);
    expect(updateJson.result.category).toBe("governance");
    expect(updateJson.result.status).toBe("settled");
    expect(updateJson.result.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(updateJson.result.links.stellarExpert).toContain("stellar.expert");
    expect(updateJson.result.addedMerchants).toEqual([untrustedMerchant]);
    expect(updateJson.result.removedMerchants).toEqual([]);
    expect(updateJson.accountState.policy.dailyLimitXlm).toBe("35");
    expect(updateJson.accountState.policy.maxPerTxXlm).toBe("9");
    expect(updateJson.accountState.allowlist).toContain(untrustedMerchant);
    expect(updateJson.accountState.guardianNonce).toBe("1");
    expect(updateJson.merchants.untrusted).toBe(untrustedMerchant);

    // 3) Now untrusted_merchant flips from BLOCKED to SETTLED!
    const settledVendorRes = await fetch(`${running.url}/api/demo/run-scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "untrusted_merchant", amountXlm: "1" }),
    });
    expect(settledVendorRes.status).toBe(200);
    const settledVendorJson = (await settledVendorRes.json()) as {
      ok: boolean;
      result: ScenarioExecutionResult;
    };
    expect(settledVendorJson.ok).toBe(true);
    expect(settledVendorJson.result.status).toBe("SETTLED");
    expect(settledVendorJson.result.txHash).toMatch(/^[0-9a-f]{64}$/);

    // 4) Removing untrustedMerchant via POST /api/policy/update restores BLOCKED #6
    const revokeRes = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ allowlist: [allowlistedMerchant] }),
    });
    expect(revokeRes.status).toBe(200);

    const blockedAgainRes = await fetch(`${running.url}/api/demo/run-scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "untrusted_merchant", amountXlm: "1" }),
    });
    const blockedAgainJson = (await blockedAgainRes.json()) as {
      ok: boolean;
      result: ScenarioExecutionResult;
    };
    expect(blockedAgainJson.ok).toBe(true);
    expect(blockedAgainJson.result.status).toBe("BLOCKED_ON_CHAIN");
    expect(blockedAgainJson.result.policyError?.code).toBe("MERCHANT_NOT_ALLOWLISTED");

    // 5) Activity log recorded governance policy updates with category & status
    const stateRes = await fetch(`${running.url}/api/account/state`);
    const stateJson = (await stateRes.json()) as {
      recentActivity: Array<{
        category?: string;
        status?: string;
        scenario?: string;
        txHash?: string;
      }>;
    };
    const policyGovEntries = stateJson.recentActivity.filter(
      (entry) => entry.scenario === "pq_update_policy",
    );
    expect(policyGovEntries.length).toBe(2);
    expect(policyGovEntries[0]?.category).toBe("governance");
    expect(policyGovEntries[0]?.status).toBe("settled");
    expect(policyGovEntries[0]?.txHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("serves GET /api/health and GET /api/account/state from warm in-memory cache without blocking RPC and refreshes on ?refresh=1", async () => {
    const agentKp = Keypair.random();
    const feePayerKp = Keypair.random();
    const guardianKp = generateGuardianKeypair();
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();

    const mock = createStatefulMockOrbitGuard({
      accountContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
      allowlistedMerchant,
      initialAgentKp: agentKp,
    });

    let snapshotCalls = 0;
    const originalGetSnapshot = mock.client.getSnapshot.bind(mock.client);
    mock.client.getSnapshot = async (...args) => {
      snapshotCalls += 1;
      return originalGetSnapshot(...args);
    };

    running = await startSandboxServer({
      port: 0,
      mppSecretKey: "test-warm-cache-secret",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: mock.client,
      settlementAdapter: mock.settlementAdapter,
      demoSigners: {
        agentKeypair: agentKp,
        feePayerKeypair: feePayerKp,
        guardianSecretKey: guardianKp.secretKey,
      },
    });

    // Warmed exactly once on startup before listening
    expect(snapshotCalls).toBe(1);

    // Repeated /api/health and /api/account/state hit warm cache (0 extra RPC calls)
    const healthRes = await fetch(`${running.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const stateRes = await fetch(`${running.url}/api/account/state`);
    expect(stateRes.status).toBe(200);
    const healthRes2 = await fetch(`${running.url}/api/health`);
    expect(healthRes2.status).toBe(200);
    expect(snapshotCalls).toBe(1);

    // Explicit ?refresh=1 triggers a fresh on-chain RPC read
    const forcedRes = await fetch(`${running.url}/api/account/state?refresh=1`);
    expect(forcedRes.status).toBe(200);
    expect(snapshotCalls).toBe(2);
  });
});

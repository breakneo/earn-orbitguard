import { createHash } from "node:crypto";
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
  GUARDIAN_CONTEXT,
  NATIVE_XLM_SAC_TESTNET,
  OrbitGuardPolicyError,
  TESTNET_DEPLOYMENTS,
  TESTNET_NETWORK_PASSPHRASE,
  buildFreezeDigest,
  buildRotateAgentDigest,
  buildUpdatePolicyDigest,
  bytesToHex,
  formatContractLinks,
  formatTxLinks,
  generateGuardianKeypair,
  hexToBytes,
  parseContractError,
  signGuardianDigest,
  verifyGuardianDigest,
  type BuildAgentTransferOptions,
  type GovernanceActionKind,
  type OrbitGuardAccountSnapshot,
  type OrbitGuardClient,
  type PrepareGovernanceActionOptions,
  type SubmitSignedGovernanceActionOptions,
} from "@orbitguard/sdk";
import {
  startSandboxServer,
  type RunningSandboxServer,
} from "../src/index.js";

/**
 * Stateful in-memory Soroban mock that ACTUALLY verifies real ML-DSA-65 FIPS 204
 * signatures (`orbitguard-pq-v1`) on pre-signed governance submissions!
 */
function createCryptographicMockOrbitGuard(params: {
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKey: Uint8Array;
  allowlist: string[];
  initialAgentKp: Keypair;
  dailyLimit?: bigint;
  maxPerTx?: bigint;
}) {
  let frozen = false;
  let activeAgentPubHex = bytesToHex(
    Uint8Array.from(params.initialAgentKp.rawPublicKey()),
  );
  let dailyLimit = params.dailyLimit ?? 200_000_000n;
  let maxPerTx = params.maxPerTx ?? 50_000_000n;
  const allowlistSet = new Set<string>(params.allowlist);
  let windowSpent = 0n;
  let txCount = 0n;
  let balance = 500_000_000n;
  let guardianNonce = 0n;
  let seq = 200;

  const computeDigest = (opts: {
    action: GovernanceActionKind;
    nonce: bigint;
    expiresAt: bigint;
    newAgentPublicKey?: Uint8Array;
    dailyLimit?: bigint;
    maxPerTx?: bigint;
    addMerchants?: readonly string[];
    removeMerchants?: readonly string[];
  }): Uint8Array => {
    const target = {
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      guardianContractId: params.guardianContractId,
      accountAddress: params.accountContractId,
      nonce: opts.nonce,
      expiresAt: opts.expiresAt,
    };
    switch (opts.action) {
      case "freeze":
        return buildFreezeDigest(target, true);
      case "unfreeze":
        return buildFreezeDigest(target, false);
      case "rotate_agent_key":
        return buildRotateAgentDigest(target, opts.newAgentPublicKey!);
      case "update_policy":
        return buildUpdatePolicyDigest(target, {
          dailyLimit: opts.dailyLimit!,
          maxPerTx: opts.maxPerTx!,
          addMerchants: opts.addMerchants ?? [],
          removeMerchants: opts.removeMerchants ?? [],
        });
    }
  };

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
        ledgerSequence: 6_400_000 + seq,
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
        validUntilLedgerSeq: 6_400_100,
        simulationEventsCount: 1,
      };
    },

    async prepareGovernanceAction(opts: PrepareGovernanceActionOptions) {
      const nonce = guardianNonce;
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 300);
      const actionDigest = computeDigest({
        action: opts.action,
        nonce,
        expiresAt,
        newAgentPublicKey: opts.newAgentPublicKey,
        dailyLimit: opts.dailyLimit,
        maxPerTx: opts.maxPerTx,
        addMerchants: opts.addMerchants,
        removeMerchants: opts.removeMerchants,
      });
      return {
        action: opts.action,
        accountContractId: params.accountContractId,
        guardianContractId: params.guardianContractId,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        fips204Context: GUARDIAN_CONTEXT,
        nonce,
        expiresAt,
        actionDigest,
        actionDigestHex: bytesToHex(actionDigest),
      };
    },

    async submitSignedGovernanceAction(
      opts: SubmitSignedGovernanceActionOptions,
    ) {
      if (opts.nonce !== guardianNonce) {
        throw new OrbitGuardPolicyError(
          parseContractError("HostError: Error(Contract, #1)", {
            scope: "guardian",
          }),
        );
      }
      const digest = computeDigest({
        action: opts.action,
        nonce: opts.nonce,
        expiresAt: opts.expiresAt,
        newAgentPublicKey: opts.newAgentPublicKey,
        dailyLimit: opts.dailyLimit,
        maxPerTx: opts.maxPerTx,
        addMerchants: opts.addMerchants,
        removeMerchants: opts.removeMerchants,
      });

      // Real NIST FIPS 204 ML-DSA-65 verification!
      const valid = verifyGuardianDigest(
        opts.signature,
        digest,
        params.guardianPublicKey,
      );
      if (!valid) {
        throw new OrbitGuardPolicyError(
          parseContractError("HostError: Error(Crypto, InvalidInput)", {
            scope: "guardian",
          }),
        );
      }

      guardianNonce += 1n;
      seq += 1;
      switch (opts.action) {
        case "freeze":
          frozen = true;
          break;
        case "unfreeze":
          frozen = false;
          break;
        case "rotate_agent_key":
          activeAgentPubHex = bytesToHex(opts.newAgentPublicKey!);
          break;
        case "update_policy":
          dailyLimit = opts.dailyLimit!;
          maxPerTx = opts.maxPerTx!;
          for (const m of opts.addMerchants ?? []) allowlistSet.add(m);
          for (const m of opts.removeMerchants ?? []) allowlistSet.delete(m);
          break;
      }

      const txHash = `${seq}`.padStart(64, "b");
      return {
        txHash,
        ledger: 6_400_000 + seq,
        createdAt: Math.floor(Date.now() / 1000),
        links: formatTxLinks(txHash, "testnet"),
        nonce: opts.nonce,
        expiresAt: opts.expiresAt,
        digestHex: bytesToHex(digest),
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
        txHash: `${seq}`.padStart(64, "9"),
        ledger: 6_400_000 + seq,
        createdAt: Math.floor(Date.now() / 1000),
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

describe("OrbitGuard V3 — Non-Custodial Vault Relayer & Custom Payment Probe", () => {
  let running: RunningSandboxServer | undefined;

  afterEach(async () => {
    if (running) {
      await running.close();
      running = undefined;
    }
  });

  it("supports custom payment probes (settle & policy blocks) + true non-custodial browser ML-DSA-65 signing + vault switching & attach", async () => {
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();
    const randomExternalMerchant = Keypair.random().publicKey();
    const defaultAgentKp = Keypair.random();
    const feePayerKp = Keypair.random();
    const defaultGuardian = generateGuardianKeypair(new Uint8Array(32).fill(5));

    const defaultMock = createCryptographicMockOrbitGuard({
      accountContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
      guardianPublicKey: defaultGuardian.publicKey,
      allowlist: [allowlistedMerchant],
      initialAgentKp: defaultAgentKp,
    });

    // External Testnet contract IDs for non-custodial vault & attach tests
    const ncAccountId =
      "CD3AORDIIYRXO5RT3YIQMNBBN2RVKWVI5EWDMY724LTZXNQQFAXMMDDS";
    const ncGuardianId =
      "CBMW3CXJLQVKOU22WOH4FAVTLWN7VEHYHEH4XIFVS3ZWLI3UTUJTH22G";
    const attachedAccountId =
      "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

    // Browser-local ML-DSA-65 keypair (NEVER sent to backend!)
    const browserGuardian = generateGuardianKeypair(new Uint8Array(32).fill(77));
    const wrongGuardian = generateGuardianKeypair(new Uint8Array(32).fill(88));

    let ncMock: ReturnType<typeof createCryptographicMockOrbitGuard> | null =
      null;

    running = await startSandboxServer({
      host: "127.0.0.1",
      port: 0,
      mppSecretKey: "v3-champion-test-secret-0123456789abcdef",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: defaultMock.client,
      settlementAdapter: {
        async settlePullTransaction(p) {
          if (ncMock && p.expectedFrom === ncAccountId) {
            return ncMock.settlementAdapter.settlePullTransaction(p);
          }
          return defaultMock.settlementAdapter.settlePullTransaction(p);
        },
      },
      vaultProvisioner: async (input) => {
        const agentKeypair = Keypair.random();
        ncMock = createCryptographicMockOrbitGuard({
          accountContractId: ncAccountId,
          guardianContractId: ncGuardianId,
          guardianPublicKey: input.guardianPublicKey,
          allowlist: input.allowlist,
          initialAgentKp: agentKeypair,
          dailyLimit: input.dailyLimitStroops,
          maxPerTx: input.maxPerTxStroops,
        });
        return {
          accountContractId: ncAccountId,
          guardianContractId: ncGuardianId,
          guardianPublicKeySha256: createHash("sha256")
            .update(input.guardianPublicKey)
            .digest("hex"),
          agentKeypair,
          feePayerKeypair: feePayerKp,
          orbitGuardClient: ncMock.client,
          provisioningTransactions: [
            {
              action: "deploy_non_custodial_pq_guardian_from_m1_wasm",
              txHash: "1".repeat(64),
              ledger: 6_400_001,
              stellarExpertUrl: `https://stellar.expert/explorer/testnet/tx/${"1".repeat(64)}`,
            },
            {
              action: "deploy_non_custodial_orbitguard_account_from_m1_wasm",
              txHash: "2".repeat(64),
              ledger: 6_400_002,
              stellarExpertUrl: `https://stellar.expert/explorer/testnet/tx/${"2".repeat(64)}`,
            },
          ],
        };
      },
      attachClientFactory: ({ accountContractId }) =>
        createCryptographicMockOrbitGuard({
          accountContractId,
          guardianContractId: ncGuardianId,
          guardianPublicKey: browserGuardian.publicKey,
          allowlist: [allowlistedMerchant],
          initialAgentKp: Keypair.random(),
        }).client,
      demoSigners: {
        agentKeypair: defaultAgentKp,
        feePayerKeypair: feePayerKp,
        guardianSecretKey: defaultGuardian.secretKey,
      },
    });

    // -----------------------------------------------------------------------
    // 1) Custom Payment Probe (Pillar 3)
    // -----------------------------------------------------------------------
    const badCustom = await fetch(`${running.url}/api/payment/custom`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountXlm: "-1", merchantAddress: "INVALID" }),
    });
    expect(badCustom.status).toBe(400);

    // 1a) Allowed custom payment settles on-chain
    const customAllowRes = await fetch(`${running.url}/api/payment/custom`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        amountXlm: "2.25",
        merchantAddress: allowlistedMerchant,
        memo: "judge-probe",
      }),
    });
    expect(customAllowRes.status).toBe(200);
    const customAllowJson = (await customAllowRes.json()) as {
      ok: boolean;
      result: { status: string; txHash?: string; amountXlm: string };
      accountState: { spendState: { windowSpentXlm: string } };
    };
    expect(customAllowJson.ok).toBe(true);
    expect(customAllowJson.result.status).toBe("SETTLED");
    expect(customAllowJson.result.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(customAllowJson.accountState.spendState.windowSpentXlm).toBe("2.25");

    // 1b) Over-cap custom payment blocked with PER_TX_CAP_EXCEEDED #4
    const customOverRes = await fetch(`${running.url}/api/payment/custom`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        amountXlm: "7.5",
        merchantAddress: allowlistedMerchant,
      }),
    });
    expect(customOverRes.status).toBe(200);
    const customOverJson = (await customOverRes.json()) as {
      result: {
        status: string;
        policyError?: { code: string; contractErrorNumber: number };
      };
    };
    expect(customOverJson.result.status).toBe("BLOCKED_ON_CHAIN");
    expect(customOverJson.result.policyError?.code).toBe("PER_TX_CAP_EXCEEDED");
    expect(customOverJson.result.policyError?.contractErrorNumber).toBe(4);

    // 1c) Arbitrary non-allowlisted address blocked with MERCHANT_NOT_ALLOWLISTED #6
    const customUntrustedRes = await fetch(`${running.url}/api/payment/custom`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        amountXlm: "1",
        merchantAddress: randomExternalMerchant,
      }),
    });
    expect(customUntrustedRes.status).toBe(200);
    const customUntrustedJson = (await customUntrustedRes.json()) as {
      result: {
        status: string;
        policyError?: { code: string; contractErrorNumber: number };
      };
    };
    expect(customUntrustedJson.result.status).toBe("BLOCKED_ON_CHAIN");
    expect(customUntrustedJson.result.policyError?.code).toBe(
      "MERCHANT_NOT_ALLOWLISTED",
    );

    // -----------------------------------------------------------------------
    // 2) True Non-Custodial Vault Provisioning & Browser-Signed Governance
    // -----------------------------------------------------------------------

    // Reject if client leaks secret key
    const leakRes = await fetch(`${running.url}/api/vault/provision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guardianPublicKeyHex: bytesToHex(browserGuardian.publicKey),
        guardianSecretKeyHex: "00".repeat(32),
      }),
    });
    expect(leakRes.status).toBe(400);

    // Provision using ONLY 1,952-byte public key
    const provRes = await fetch(`${running.url}/api/vault/provision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        label: "Browser PQ Vault",
        guardianPublicKeyHex: bytesToHex(browserGuardian.publicKey),
        dailyLimitXlm: "30",
        maxPerTxXlm: "6",
      }),
    });
    expect(provRes.status).toBe(200);
    const provJson = (await provRes.json()) as {
      ok: boolean;
      vault: {
        id: string;
        custodyMode: string;
        hasServerGuardianKey: boolean;
        accountContractId: string;
      };
      accountState: { policy: { dailyLimitXlm: string; maxPerTxXlm: string } };
      provisioningTransactions: unknown[];
    };
    expect(provJson.ok).toBe(true);
    expect(provJson.vault.custodyMode).toBe("non-custodial");
    expect(provJson.vault.hasServerGuardianKey).toBe(false);
    expect(provJson.vault.accountContractId).toBe(ncAccountId);
    expect(provJson.accountState.policy.dailyLimitXlm).toBe("30");
    expect(provJson.provisioningTransactions.length).toBe(2);

    // Verify server-side /api/policy/update refuses because server does NOT hold guardian key!
    const serverSignAttempt = await fetch(`${running.url}/api/policy/update`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dailyLimitXlm: "50" }),
    });
    expect(serverSignAttempt.status).toBe(503);

    // Step 2a: Prepare freeze digest on server, sign locally with ML-DSA-65, submit signature
    const prepFreezeRes = await fetch(`${running.url}/api/governance/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "freeze" }),
    });
    expect(prepFreezeRes.status).toBe(200);
    const prepFreezeJson = (await prepFreezeRes.json()) as {
      prepared: {
        nonce: string;
        expiresAt: string;
        actionDigestHex: string;
        fips204Context: string;
      };
    };
    expect(prepFreezeJson.prepared.fips204Context).toBe("orbitguard-pq-v1");

    // Wrong guardian key is rejected on-chain with 403 INVALID_GUARDIAN_SIG
    const wrongSig = signGuardianDigest(
      hexToBytes(prepFreezeJson.prepared.actionDigestHex),
      wrongGuardian.secretKey,
    );
    const badSubmitRes = await fetch(`${running.url}/api/governance/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "freeze",
        nonce: prepFreezeJson.prepared.nonce,
        expiresAt: prepFreezeJson.prepared.expiresAt,
        signatureHex: bytesToHex(wrongSig),
      }),
    });
    expect(badSubmitRes.status).toBe(403);

    // Real browser ML-DSA-65 signature succeeds and blocks follow-up spend!
    const validFreezeSig = signGuardianDigest(
      hexToBytes(prepFreezeJson.prepared.actionDigestHex),
      browserGuardian.secretKey,
    );
    const submitFreezeRes = await fetch(`${running.url}/api/governance/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "freeze",
        nonce: prepFreezeJson.prepared.nonce,
        expiresAt: prepFreezeJson.prepared.expiresAt,
        signatureHex: bytesToHex(validFreezeSig),
      }),
    });
    expect(submitFreezeRes.status).toBe(200);
    const submitFreezeJson = (await submitFreezeRes.json()) as {
      ok: boolean;
      custody: string;
      result: {
        txHash: string;
        policyError?: { code: string };
      };
      accountState: { frozen: boolean; guardianNonce: string };
    };
    expect(submitFreezeJson.ok).toBe(true);
    expect(submitFreezeJson.custody).toBe("NON-CUSTODIAL");
    expect(submitFreezeJson.accountState.frozen).toBe(true);
    expect(submitFreezeJson.accountState.guardianNonce).toBe("1");
    expect(submitFreezeJson.result.policyError?.code).toBe("ACCOUNT_FROZEN");

    // Step 2b: Prepare & submit non-custodial rotate_agent_key + unfreeze + update_policy
    const prepRotRes = await fetch(`${running.url}/api/governance/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "rotate_agent_key" }),
    });
    const prepRotJson = (await prepRotRes.json()) as {
      prepared: {
        nonce: string;
        expiresAt: string;
        actionDigestHex: string;
        params: { newAgentPublicKeyHex: string };
      };
    };
    const rotSig = signGuardianDigest(
      hexToBytes(prepRotJson.prepared.actionDigestHex),
      browserGuardian.secretKey,
    );
    const submitRotRes = await fetch(`${running.url}/api/governance/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "rotate_agent_key",
        nonce: prepRotJson.prepared.nonce,
        expiresAt: prepRotJson.prepared.expiresAt,
        signatureHex: bytesToHex(rotSig),
        params: prepRotJson.prepared.params,
      }),
    });
    expect(submitRotRes.status).toBe(200);

    const prepUnfRes = await fetch(`${running.url}/api/governance/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "unfreeze" }),
    });
    const prepUnfJson = (await prepUnfRes.json()) as {
      prepared: { nonce: string; expiresAt: string; actionDigestHex: string };
    };
    const unfSig = signGuardianDigest(
      hexToBytes(prepUnfJson.prepared.actionDigestHex),
      browserGuardian.secretKey,
    );
    const submitUnfRes = await fetch(`${running.url}/api/governance/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "unfreeze",
        nonce: prepUnfJson.prepared.nonce,
        expiresAt: prepUnfJson.prepared.expiresAt,
        signatureHex: bytesToHex(unfSig),
      }),
    });
    expect(submitUnfRes.status).toBe(200);
    const submitUnfJson = (await submitUnfRes.json()) as {
      accountState: { frozen: boolean };
    };
    expect(submitUnfJson.accountState.frozen).toBe(false);

    // Step 2c: Update policy via non-custodial prepare/submit
    const prepPolRes = await fetch(`${running.url}/api/governance/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "update_policy",
        params: {
          dailyLimitXlm: "45",
          maxPerTxXlm: "9",
          allowlist: [allowlistedMerchant, untrustedMerchant],
        },
      }),
    });
    expect(prepPolRes.status).toBe(200);
    const prepPolJson = (await prepPolRes.json()) as {
      prepared: {
        nonce: string;
        expiresAt: string;
        actionDigestHex: string;
        params: Record<string, unknown>;
      };
    };
    const polSig = signGuardianDigest(
      hexToBytes(prepPolJson.prepared.actionDigestHex),
      browserGuardian.secretKey,
    );
    const submitPolRes = await fetch(`${running.url}/api/governance/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "update_policy",
        nonce: prepPolJson.prepared.nonce,
        expiresAt: prepPolJson.prepared.expiresAt,
        signatureHex: bytesToHex(polSig),
        params: prepPolJson.prepared.params,
      }),
    });
    expect(submitPolRes.status).toBe(200);
    const submitPolJson = (await submitPolRes.json()) as {
      accountState: { policy: { dailyLimitXlm: string; maxPerTxXlm: string }; allowlist: string[] };
    };
    expect(submitPolJson.accountState.policy.dailyLimitXlm).toBe("45");
    expect(submitPolJson.accountState.policy.maxPerTxXlm).toBe("9");
    expect(submitPolJson.accountState.allowlist).toContain(untrustedMerchant);

    // -----------------------------------------------------------------------
    // 3) Attach External Contract & Vault Switcher
    // -----------------------------------------------------------------------
    const attachRes = await fetch(`${running.url}/api/vault/attach`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accountContractId: attachedAccountId,
        label: "External M1 Account",
      }),
    });
    expect(attachRes.status).toBe(200);
    const attachJson = (await attachRes.json()) as {
      vault: { id: string; custodyMode: string; canRunAgentPayments: boolean };
    };
    expect(attachJson.vault.custodyMode).toBe("external-watch");
    expect(attachJson.vault.canRunAgentPayments).toBe(false);

    const listRes = await fetch(`${running.url}/api/vaults`);
    const listJson = (await listRes.json()) as {
      activeVaultId: string;
      vaults: Array<{ id: string }>;
    };
    expect(listJson.vaults.length).toBe(3);
    expect(listJson.activeVaultId).toBe(attachJson.vault.id);

    // Switch back to Default Sandbox cleanly
    const selectRes = await fetch(`${running.url}/api/vaults/select`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vaultId: "vault_default" }),
    });
    expect(selectRes.status).toBe(200);
    const selectJson = (await selectRes.json()) as {
      activeVaultId: string;
      accountState: { accountContractId: string };
    };
    expect(selectJson.activeVaultId).toBe("vault_default");
    expect(selectJson.accountState.accountContractId).toBe(
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
    );
  });
});

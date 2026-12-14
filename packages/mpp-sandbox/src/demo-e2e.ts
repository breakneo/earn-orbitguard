import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  bytesToHex,
  formatContractLinks,
  formatTxLinks,
  stroopsToXlm,
} from "@orbitguard/sdk";
import { provisionTestnetSandbox } from "./provision.js";
import { startSandboxServer } from "./server.js";
import type { ScenarioExecutionResult } from "./agent.js";

function parseOutputJsonArg(): string | undefined {
  const idx = process.argv.indexOf("--output-json");
  if (idx !== -1 && process.argv[idx + 1]) {
    return resolve(process.cwd(), process.argv[idx + 1]!);
  }
  return undefined;
}

async function main(): Promise<void> {
  const outputJsonPath = parseOutputJsonArg();
  const startedAt = new Date().toISOString();

  console.log("========================================================================");
  console.log("  OrbitGuard M2 — Live Stellar Testnet Protocol 30 E2E Verification");
  console.log("========================================================================\n");

  // Always provision a clean ephemeral Testnet instance for deterministic E2E proof
  // unless the user explicitly runs with ORBITGUARD_USE_EXISTING_ENV=1.
  const forceEphemeral = process.env.ORBITGUARD_USE_EXISTING_ENV !== "1";
  const sandboxEnv = await provisionTestnetSandbox({
    dailyLimitXlm: "20",
    maxPerTxXlm: "5",
    fundAccountXlm: "50",
    forceEphemeral,
  });

  const mppSecretKey = randomBytes(32).toString("hex");
  const running = await startSandboxServer({
    host: "127.0.0.1",
    port: 0, // Ephemeral port for zero collision
    mppSecretKey,
    network: "stellar:testnet",
    rpcUrl: sandboxEnv.rpcUrl,
    networkPassphrase: sandboxEnv.networkPassphrase,
    tokenContractId: sandboxEnv.tokenContractId,
    allowlistedMerchant: sandboxEnv.allowlistedMerchant,
    untrustedMerchant: sandboxEnv.untrustedMerchant,
    orbitGuardClient: sandboxEnv.orbitGuardClient,
    demoSigners: {
      agentKeypair: sandboxEnv.agentKeypair,
      feePayerKeypair: sandboxEnv.feePayerKeypair,
      guardianSecretKey: sandboxEnv.guardianKeypair?.secretKey,
    },
  });

  try {
    const runner = running.agentRunner!;
    const callScenarioEndpoint = async (
      payload: Record<string, unknown>,
    ): Promise<ScenarioExecutionResult> => {
      const res = await fetch(`${running.url}/api/demo/run-scenario`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok: boolean;
        result: ScenarioExecutionResult;
      };
      return json.result;
    };

    const results: ScenarioExecutionResult[] = [];

    // Verify GET /api/health first
    const healthRes = await fetch(`${running.url}/api/health`);
    if (!healthRes.ok) {
      throw new Error(`GET /api/health failed with HTTP ${healthRes.status}`);
    }

    // -------------------------------------------------------------------------
    // Scenario 1: Allowlisted within-budget MPP Charge payment (1.5 XLM <= 5 XLM cap)
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 1] Allowlisted Within-Budget MPP 402 Charge (1.5 XLM)...");
    const s1 = await callScenarioEndpoint({
      scenario: "allowed_payment",
      amountXlm: "1.5",
    });
    results.push(s1);
    console.log(`  Status: ${s1.status} (passed=${s1.passed})`);
    console.log(`  Summary: ${s1.summary}`);
    if (s1.txHash && s1.links) {
      console.log(`  Tx Hash: ${s1.txHash}`);
      console.log(`  Explorer: ${s1.links.stellarExpert}`);
    }

    // -------------------------------------------------------------------------
    // Scenario 1b: Metered Stream Inference (2 x 0.5 XLM chunks under policy cap)
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 1b] Metered Stream Inference MPP 402 Chunks (2 x 0.5 XLM)...");
    const s1b = await callScenarioEndpoint({
      scenario: "stream_inference",
      amountXlm: "0.5",
      chunks: 2,
    });
    results.push(s1b);
    console.log(`  Status: ${s1b.status} (passed=${s1b.passed})`);
    console.log(`  Summary: ${s1b.summary}`);
    if (s1b.txHash) {
      console.log(`  Chunk 1 Tx: ${s1b.txHash}`);
    }
    for (const extra of s1b.secondaryTxHashes ?? []) {
      console.log(`  ${extra.action} Tx: ${extra.txHash}`);
    }

    // -------------------------------------------------------------------------
    // Scenario 2: Over-Per-Tx-Cap Rejection (8 XLM > 5 XLM max_per_tx)
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 2] Over-Cap Payment Rejection (8 XLM > 5 XLM cap)...");
    const s2 = await callScenarioEndpoint({
      scenario: "over_budget",
      amountXlm: "8",
    });
    results.push(s2);
    console.log(`  Status: ${s2.status} (passed=${s2.passed})`);
    console.log(`  Summary: ${s2.summary}`);
    if (s2.policyError) {
      console.log(
        `  Contract Error: ${s2.policyError.code} (#${s2.policyError.contractErrorNumber})`,
      );
    }

    // -------------------------------------------------------------------------
    // Scenario 3: Non-Allowlisted Merchant Rejection (1 XLM -> untrusted vendor)
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 3] Non-Allowlisted Merchant Rejection (1 XLM -> untrusted vendor)...");
    const s3 = await callScenarioEndpoint({
      scenario: "untrusted_merchant",
      amountXlm: "1",
    });
    results.push(s3);
    console.log(`  Status: ${s3.status} (passed=${s3.passed})`);
    console.log(`  Summary: ${s3.summary}`);
    if (s3.policyError) {
      console.log(
        `  Contract Error: ${s3.policyError.code} (#${s3.policyError.contractErrorNumber})`,
      );
    }

    // -------------------------------------------------------------------------
    // Scenario 4: ML-DSA-65 Post-Quantum Emergency Freeze & Immediate Agent Block
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 4] ML-DSA-65 Emergency Freeze (context orbitguard-pq-v1) & Block...");
    const s4 = await callScenarioEndpoint({
      scenario: "pq_freeze_and_block",
    });
    results.push(s4);
    console.log(`  Status: ${s4.status} (passed=${s4.passed})`);
    console.log(`  Summary: ${s4.summary}`);
    if (s4.txHash && s4.links) {
      console.log(`  Freeze Tx: ${s4.txHash}`);
      console.log(`  Explorer:  ${s4.links.stellarExpert}`);
    }
    if (s4.policyError) {
      console.log(
        `  Follow-up Agent Rejection: ${s4.policyError.code} (#${s4.policyError.contractErrorNumber})`,
      );
    }

    // -------------------------------------------------------------------------
    // Bonus Verification: ML-DSA-65 Rotate Agent Key + Unfreeze + Old Key Blocked + New Key Pays!
    // -------------------------------------------------------------------------
    console.log("\n[Scenario 4b] ML-DSA-65 Rotate Compromised Agent Key + Unfreeze...");
    const compromisedKey = runner.getAgentKeypair();
    const sRotate = await callScenarioEndpoint({ scenario: "pq_rotate_agent" });
    results.push(sRotate);
    console.log(`  Rotate Status: ${sRotate.status} (tx: ${sRotate.txHash})`);

    const sUnfreeze = await callScenarioEndpoint({ scenario: "pq_unfreeze" });
    results.push(sUnfreeze);
    console.log(`  Unfreeze Status: ${sUnfreeze.status} (tx: ${sUnfreeze.txHash})`);

    // Prove old compromised key fails even after unfreeze!
    const oldKeyBlocked = await runner.payEndpoint({
      path: "/api/market-signal",
      body: { assetPair: "XLM/USDC", amountXlm: "0.5" },
      agentKeypairOverride: compromisedKey,
    });
    const oldKeyRejectedCorrectly =
      !oldKeyBlocked.settled &&
      oldKeyBlocked.policyError?.code === "INVALID_AGENT_SIG";
    console.log(
      `  Old Key Blocked After Rotation: ${oldKeyRejectedCorrectly} (${oldKeyBlocked.policyError?.code ?? "UNEXPECTED"})`,
    );

    // Prove new rotated key pays cleanly via MPP!
    const sPostRotatePay = await callScenarioEndpoint({
      scenario: "allowed_payment",
      amountXlm: "0.5",
    });
    results.push(sPostRotatePay);
    console.log(
      `  New Rotated Key MPP Payment (0.5 XLM): ${sPostRotatePay.status} (tx: ${sPostRotatePay.txHash})`,
    );

    // Verify GET /api/account/state final numbers
    const stateRes = await fetch(`${running.url}/api/account/state`);
    const finalStateJson = (await stateRes.json()) as {
      ok: boolean;
      account: {
        spendState: { windowSpentStroops: string; txCount: string };
        frozen: boolean;
        guardianNonce: string;
      };
      recentActivity: unknown[];
    };

    const merchantBalance = await sandboxEnv.orbitGuardClient.getTokenBalance(
      sandboxEnv.tokenContractId,
      sandboxEnv.allowlistedMerchant,
    );
    const untrustedBalance = await sandboxEnv.orbitGuardClient.getTokenBalance(
      sandboxEnv.tokenContractId,
      sandboxEnv.untrustedMerchant,
    );

    const allPassed =
      results.every((r) => r.passed) &&
      oldKeyRejectedCorrectly &&
      finalStateJson.ok &&
      finalStateJson.account.spendState.windowSpentStroops === "30000000" &&
      finalStateJson.account.spendState.txCount === "4" &&
      finalStateJson.account.frozen === false &&
      finalStateJson.account.guardianNonce === "3";

    const report = {
      executedAt: startedAt,
      completedAt: new Date().toISOString(),
      network: "testnet",
      protocolVersion: 30,
      allPassed,
      contracts: {
        pqGuardian: {
          contractId: sandboxEnv.pqGuardianContractId,
          guardianPublicKeySha256: sandboxEnv.guardianKeypair?.publicKeySha256Hex,
          links: formatContractLinks(sandboxEnv.pqGuardianContractId, "testnet"),
        },
        orbitGuardAccount: {
          contractId: sandboxEnv.orbitGuardAccountContractId,
          initialAgentPubKeyHex: bytesToHex(
            Uint8Array.from(compromisedKey.rawPublicKey()),
          ),
          rotatedAgentPubKeyHex: bytesToHex(
            Uint8Array.from(runner.getAgentKeypair().rawPublicKey()),
          ),
          links: formatContractLinks(
            sandboxEnv.orbitGuardAccountContractId,
            "testnet",
          ),
        },
        token: sandboxEnv.tokenContractId,
      },
      publicAccounts: {
        ephemeralFeePayer: sandboxEnv.feePayerKeypair.publicKey(),
        allowlistedMerchant: sandboxEnv.allowlistedMerchant,
        untrustedMerchant: sandboxEnv.untrustedMerchant,
      },
      provisioningTransactions: sandboxEnv.provisioningTransactions,
      scenarios: results.map((r) => ({
        scenario: r.scenario,
        passed: r.passed,
        status: r.status,
        summary: r.summary,
        txHash: r.txHash,
        ledger: r.ledger,
        links: r.txHash ? formatTxLinks(r.txHash, "testnet") : undefined,
        secondaryTxHashes: r.secondaryTxHashes,
        policyError: r.policyError
          ? {
              code: r.policyError.code,
              contractErrorNumber: r.policyError.contractErrorNumber,
              reason: r.policyError.reason,
            }
          : undefined,
        durationMs: r.durationMs,
      })),
      oldAgentKeyRejectionAfterRotation: {
        passed: oldKeyRejectedCorrectly,
        code: oldKeyBlocked.policyError?.code,
        reason: oldKeyBlocked.policyError?.reason,
      },
      finalVerification: {
        windowSpentStroops: finalStateJson.account.spendState.windowSpentStroops,
        windowSpentXlm: stroopsToXlm(
          finalStateJson.account.spendState.windowSpentStroops,
        ),
        txCount: finalStateJson.account.spendState.txCount,
        frozen: finalStateJson.account.frozen,
        guardianNonce: finalStateJson.account.guardianNonce,
        allowlistedMerchantBalanceXlm: stroopsToXlm(merchantBalance),
        untrustedMerchantBalanceXlm: stroopsToXlm(untrustedBalance),
      },
    };

    if (outputJsonPath) {
      writeFileSync(outputJsonPath, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`\nWrote live verification report to ${outputJsonPath}`);
    }

    console.log("\n========================================================================");
    console.log(`  RESULT: ${allPassed ? "ALL LIVE TESTNET SCENARIOS PASSED" : "VERIFICATION FAILED"}`);
    console.log(`  OrbitGuardAccount: ${sandboxEnv.orbitGuardAccountContractId}`);
    console.log(`  PqGuardian:        ${sandboxEnv.pqGuardianContractId}`);
    console.log(`  Window Spent:      ${report.finalVerification.windowSpentXlm} XLM (${report.finalVerification.txCount} settled txs)`);
    console.log(`  Guardian Nonce:    ${report.finalVerification.guardianNonce} (freeze + rotate + unfreeze)`);
    console.log("========================================================================");

    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await running.close();
  }
}

main().catch((err) => {
  console.error("\nLive Testnet E2E verification failed:", err);
  process.exit(1);
});

import deployments from "../../../../docs/deployments.testnet.json";
import {
  formatErrorTag,
  stellarExpertTxUrl,
  stellarLabTxUrl,
} from "../lib/format";
import type {
  ActivityEntry,
  AuditTimelineItem,
  SerializedAccountSnapshot,
} from "../types";

export interface VerifiedBaselineData {
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  revokedAgentKeys: string[];
  guardianPublicKeySha256: string;
  baseContracts: {
    pqGuardian: {
      contractId: string;
      stellarExpertUrl: string;
      stellarLabUrl: string;
      fips204Context: string;
      guardianPublicKeySha256: string;
    };
    orbitGuardAccount: {
      contractId: string;
      stellarExpertUrl: string;
      stellarLabUrl: string;
    };
  };
  verifiedTimeline: AuditTimelineItem[];
  executedAt: string;
}

function humanizeScenarioKey(raw: string): string {
  const labels: Record<string, string> = {
    "1_allowed_mpp_charge_1_5_xlm": "Allowed MPP Charge (1.5 XLM)",
    "1b_metered_stream_inference_chunk_1_0_5_xlm":
      "Metered Stream Inference Chunk 1 (0.5 XLM)",
    "1b_metered_stream_inference_chunk_2_0_5_xlm":
      "Metered Stream Inference Chunk 2 (0.5 XLM)",
    "2_over_per_tx_cap_8_xlm": "Over-Cap Attack (8 XLM > 5 XLM cap)",
    "3_untrusted_merchant_1_xlm": "Untrusted Merchant Attack (1 XLM)",
    "4_ml_dsa_65_emergency_freeze_and_block":
      "PQ Emergency Freeze & Immediate Block",
    "4b_ml_dsa_65_rotate_agent_key": "PQ Rotate AI Agent Key (ML-DSA-65)",
    "4c_ml_dsa_65_unfreeze": "PQ Unfreeze Smart Account (ML-DSA-65)",
    "4d_old_agent_key_revoked_check": "Revoked Agent Key Replay Check",
    "4e_rotated_agent_key_mpp_charge_0_5_xlm":
      "Rotated Agent Key MPP Charge (0.5 XLM)",
    ml_dsa_65_update_policy_nonce_0: "M1 Base Contract: ML-DSA-65 Policy Update",
    ml_dsa_65_emergency_freeze_nonce_1:
      "M1 Base Contract: ML-DSA-65 Emergency Freeze",
    ml_dsa_65_unfreeze_nonce_2: "M1 Base Contract: ML-DSA-65 Unfreeze",
    ml_dsa_65_rotate_agent_key_nonce_3:
      "M1 Base Contract: ML-DSA-65 Rotate Agent Key",
  };
  return (
    labels[raw] ??
    raw
      .replaceAll("_", " ")
      .replace(/\b\w/g, (char) => char.toUpperCase())
  );
}

function buildScenarioSummary(entry: {
  scenario: string;
  status: string;
  policyErrorCode?: string;
  contractErrorNumber?: number;
  followUpPolicyErrorCode?: string;
  followUpContractErrorNumber?: number;
}): string {
  switch (entry.scenario) {
    case "1_allowed_mpp_charge_1_5_xlm":
      return "Settled 1.5 XLM via HTTP 402 MPP Charge through OrbitGuardAccount.__check_auth (CAP-71 AddressV2).";
    case "1b_metered_stream_inference_chunk_1_0_5_xlm":
      return "Settled metered stream inference chunk 1 (0.5 XLM) to allowlisted API merchant.";
    case "1b_metered_stream_inference_chunk_2_0_5_xlm":
      return "Settled metered stream inference chunk 2 (0.5 XLM) under shared inference session.";
    case "2_over_per_tx_cap_8_xlm":
      return "Rejected 8 XLM charge on-chain before settlement; exceeds 5 XLM max_per_tx cap with 0 XLM moved.";
    case "3_untrusted_merchant_1_xlm":
      return "Rejected 1 XLM charge to non-allowlisted vendor on-chain; 0 XLM moved.";
    case "4_ml_dsa_65_emergency_freeze_and_block":
      return "ML-DSA-65 Guardian froze account on Testnet and blocked immediate 1 XLM follow-up payment.";
    case "4b_ml_dsa_65_rotate_agent_key":
      return "ML-DSA-65 Guardian rotated compromised Ed25519 agent signer to fresh key.";
    case "4c_ml_dsa_65_unfreeze":
      return "ML-DSA-65 Guardian unfroze smart account after key rotation, restoring operations.";
    case "4d_old_agent_key_revoked_check":
      return "Old compromised Ed25519 key rejected on-chain after rotation; 0 XLM moved.";
    case "4e_rotated_agent_key_mpp_charge_0_5_xlm":
      return "New rotated Ed25519 agent key settled 0.5 XLM MPP Charge cleanly on Testnet.";
    default:
      return `${entry.status} (${entry.policyErrorCode ?? "verified on Testnet"})`;
  }
}

export function loadVerifiedBaseline(): VerifiedBaselineData {
  const m2 = deployments.m2LiveE2eVerification;
  const demoAccount = m2.demoContracts.orbitGuardAccount;
  const demoGuardian = m2.demoContracts.pqGuardian;
  const finalCheck = m2.finalOnChainVerification;

  const dailyLimitStroops = BigInt(demoAccount.dailyLimitStroops);
  const windowSpentStroops = BigInt(finalCheck.windowSpentStroops);
  const remainingStroops = dailyLimitStroops - windowSpentStroops;
  const initialFundingStroops = 500_000_000n;
  const remainingBalanceStroops = initialFundingStroops - windowSpentStroops;

  const account: SerializedAccountSnapshot = {
    accountContractId: demoAccount.contractId,
    accountLinks: {
      stellarExpert: demoAccount.stellarExpertUrl,
      stellarLab: demoAccount.stellarLabUrl,
    },
    guardianContractId: demoGuardian.contractId,
    guardianLinks: {
      stellarExpert: demoGuardian.stellarExpertUrl,
      stellarLab: demoGuardian.stellarLabUrl,
    },
    frozen: finalCheck.frozen,
    activeAgentPublicKeyHex: demoAccount.rotatedAgentPubKeyHex,
    delegateAgent: null,
    tokenContractId: deployments.publicAccounts.nativeXlmSac,
    guardianNonce: finalCheck.guardianNonce,
    policy: {
      dailyLimitStroops: demoAccount.dailyLimitStroops,
      dailyLimitXlm: "20",
      maxPerTxStroops: demoAccount.maxPerTxStroops,
      maxPerTxXlm: "5",
      windowSeconds: String(deployments.contracts.orbitGuardAccount.dailyWindowSeconds),
      merchantCount: 1,
    },
    spendState: {
      windowStart: "1797267686",
      windowSpentStroops: finalCheck.windowSpentStroops,
      windowSpentXlm: finalCheck.windowSpentXlm,
      remainingDailyStroops: remainingStroops.toString(),
      remainingDailyXlm: (Number(remainingStroops) / 10_000_000).toString(),
      totalSpentStroops: finalCheck.windowSpentStroops,
      totalSpentXlm: finalCheck.windowSpentXlm,
      txCount: finalCheck.txCount,
      lastSpendTs: "1797267807",
      windowResetsAt: "1797354086",
    },
    allowlist: [m2.publicAccounts.allowlistedMerchant],
    tokenBalanceStroops: remainingBalanceStroops.toString(),
    tokenBalanceXlm: (Number(remainingBalanceStroops) / 10_000_000).toString(),
    ledgerSequence: 6248828,
    ledgerTimestamp: 1797267807,
  };

  const scenarioItems: AuditTimelineItem[] = m2.verifiedScenarios
    .map((entry, idx): AuditTimelineItem => {
      const status =
        entry.status === "SETTLED"
          ? "SETTLED"
          : entry.status === "GOVERNANCE_CONFIRMED"
            ? "PQ_GOVERNANCE"
            : "BLOCKED_ON_CHAIN";

      const detailTag =
        formatErrorTag(
          "policyErrorCode" in entry ? entry.policyErrorCode : undefined,
          "contractErrorNumber" in entry ? entry.contractErrorNumber : undefined,
        ) ??
        formatErrorTag(
          "followUpPolicyErrorCode" in entry
            ? entry.followUpPolicyErrorCode
            : undefined,
          "followUpContractErrorNumber" in entry
            ? entry.followUpContractErrorNumber
            : undefined,
        );

      const txHash = "hash" in entry ? entry.hash : undefined;
      const ledger = "ledger" in entry ? entry.ledger : undefined;

      return {
        id: `verified_m2_${idx}_${entry.scenario}`,
        title: humanizeScenarioKey(entry.scenario),
        source: "verified",
        status,
        summary: buildScenarioSummary(entry),
        detailTag,
        timestamp: m2.completedAt,
        ledger,
        txHash,
        stellarExpertUrl:
          "stellarExpertUrl" in entry
            ? entry.stellarExpertUrl
            : txHash
              ? stellarExpertTxUrl(txHash)
              : undefined,
        stellarLabUrl: txHash ? stellarLabTxUrl(txHash) : undefined,
      };
    })
    .reverse();

  const m1GovItems: AuditTimelineItem[] = deployments.verifiedTransactions
    .filter((tx) => tx.action.startsWith("ml_dsa_65_"))
    .map((tx, idx): AuditTimelineItem => ({
      id: `verified_m1_${idx}_${tx.action}`,
      title: humanizeScenarioKey(tx.action),
      source: "verified",
      status: "PQ_GOVERNANCE",
      summary:
        "description" in tx && typeof tx.description === "string"
          ? tx.description
          : `Confirmed on Stellar Testnet ledger ${tx.ledger}.`,
      detailTag: "CAP-87 ML-DSA-65",
      timestamp: tx.createdAt,
      ledger: tx.ledger,
      txHash: tx.hash,
      stellarExpertUrl: tx.stellarExpertUrl,
      stellarLabUrl: stellarLabTxUrl(tx.hash),
    }))
    .reverse();

  return {
    account,
    merchants: {
      allowlisted: m2.publicAccounts.allowlistedMerchant,
      untrusted: m2.publicAccounts.untrustedMerchant,
    },
    revokedAgentKeys: [demoAccount.initialAgentPubKeyHex],
    guardianPublicKeySha256: demoGuardian.guardianPublicKeySha256,
    baseContracts: {
      pqGuardian: {
        contractId: deployments.contracts.pqGuardian.contractId,
        stellarExpertUrl: deployments.contracts.pqGuardian.stellarExpertUrl,
        stellarLabUrl: deployments.contracts.pqGuardian.stellarLabUrl,
        fips204Context: deployments.contracts.pqGuardian.fips204Context,
        guardianPublicKeySha256:
          deployments.contracts.pqGuardian.guardianPublicKeySha256,
      },
      orbitGuardAccount: {
        contractId: deployments.contracts.orbitGuardAccount.contractId,
        stellarExpertUrl:
          deployments.contracts.orbitGuardAccount.stellarExpertUrl,
        stellarLabUrl: deployments.contracts.orbitGuardAccount.stellarLabUrl,
      },
    },
    verifiedTimeline: [...scenarioItems, ...m1GovItems],
    executedAt: m2.completedAt,
  };
}

export function activityToTimelineItems(
  entries: readonly ActivityEntry[],
): AuditTimelineItem[] {
  return entries.map((entry): AuditTimelineItem => {
    const status =
      entry.kind === "POLICY_REJECTION"
        ? "BLOCKED_ON_CHAIN"
        : entry.kind === "PQ_GOVERNANCE_CONFIRMED"
          ? "PQ_GOVERNANCE"
          : "SETTLED";

    const titleMap: Record<string, string> = {
      allowed_payment: "Allowed Charge",
      stream_inference: "Stream Inference",
      over_budget: "Over-Cap Probe",
      untrusted_merchant: "Untrusted Vendor",
      custom_payment_probe: "Custom Payment Probe",
      non_custodial_vault_provision: "Non-Custodial Vault Deployed",
      pq_freeze_and_block: "ML-DSA-65 Emergency Freeze",
      pq_unfreeze: "ML-DSA-65 Unfreeze",
      pq_rotate_agent: "ML-DSA-65 Rotate Agent Key",
      pq_rotate_and_unfreeze: "ML-DSA-65 Rotate & Unfreeze",
      pq_update_policy: "ML-DSA-65 Policy Update",
    };

    const title =
      (entry.scenario ? titleMap[entry.scenario] : undefined) ??
      (entry.kind === "MPP_STREAM_CHUNK_SETTLED"
        ? "Metered Stream Inference Chunk"
        : entry.kind === "MPP_PAYMENT_SETTLED"
          ? "MPP 402 Charge Settled"
          : entry.kind === "PQ_GOVERNANCE_CONFIRMED"
            ? "ML-DSA-65 Governance Action"
            : "On-Chain Policy Rejection");

    const detailTag = entry.policyError
      ? formatErrorTag(
          entry.policyError.code,
          entry.policyError.contractErrorNumber,
        )
      : entry.amountXlm
        ? `${entry.amountXlm} XLM`
        : entry.kind === "PQ_GOVERNANCE_CONFIRMED"
          ? "CAP-87 ML-DSA-65"
          : undefined;

    return {
      id: entry.id,
      title,
      source: "live",
      status,
      custody: entry.custody,
      summary: entry.summary,
      detailTag,
      amountXlm: entry.amountXlm,
      timestamp: entry.timestamp,
      ledger: entry.ledger,
      txHash: entry.txHash,
      stellarExpertUrl:
        entry.links?.stellarExpert ??
        (entry.txHash ? stellarExpertTxUrl(entry.txHash) : undefined),
      stellarLabUrl:
        entry.links?.stellarLab ??
        (entry.txHash ? stellarLabTxUrl(entry.txHash) : undefined),
    };
  });
}

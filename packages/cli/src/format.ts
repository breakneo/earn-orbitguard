import type { SerializedAccountSnapshot } from "@orbitguard/mpp-sandbox";

export interface CliJsonEnvelope<T = Record<string, unknown>> {
  ok: boolean;
  command: string;
  data?: T;
  error?: {
    code: string;
    message: string;
    contractErrorNumber?: number | null;
  };
}

export function formatJsonEnvelope<T>(envelope: CliJsonEnvelope<T>): string {
  return JSON.stringify(envelope, null, 2);
}

export function formatStatusHuman(params: {
  rpcUrl: string;
  account: SerializedAccountSnapshot;
}): string {
  const { rpcUrl, account } = params;
  const statusLabel = account.frozen ? "PQ-FROZEN (BLOCKED)" : "ACTIVE";
  const allowlistLines =
    account.allowlist.length > 0
      ? account.allowlist.map((m) => `    - ${m}`)
      : ["    (none)"];

  return [
    "OrbitGuard Account Status (Stellar Protocol 30)",
    "===============================================",
    `  Status:             ${statusLabel}`,
    `  Account Contract:   ${account.accountContractId}`,
    `  Guardian Contract:  ${account.guardianContractId}`,
    `  RPC Endpoint:       ${rpcUrl}`,
    `  Ledger Sequence:    #${account.ledgerSequence}`,
    `  Vault Balance:      ${account.tokenBalanceXlm !== null ? `${account.tokenBalanceXlm} XLM` : "N/A"}`,
    `  24h Spend / Limit:  ${account.spendState.windowSpentXlm} / ${account.policy.dailyLimitXlm} XLM (Remaining: ${account.spendState.remainingDailyXlm} XLM)`,
    `  Per-Tx Cap:         ${account.policy.maxPerTxXlm} XLM`,
    `  Settled Tx Count:   ${account.spendState.txCount}`,
    `  Guardian Nonce:     #${account.guardianNonce}`,
    `  Active Agent Key:   ${account.activeAgentPublicKeyHex}`,
    `  Allowlist (${account.allowlist.length}):`,
    ...allowlistLines,
    `  Stellar Expert:     ${account.accountLinks.stellarExpert}`,
    `  Stellar Lab:        ${account.accountLinks.stellarLab}`,
  ].join("\n");
}

export function formatGovernanceHuman(params: {
  action: "freeze" | "unfreeze" | "rotate-key";
  txHash: string;
  ledger: number;
  nonce: string;
  digestHex: string;
  stellarExpertUrl: string;
  newAgentPublicKeyHex?: string;
}): string {
  const lines = [
    `OrbitGuard ML-DSA-65 Governance Confirmed (${params.action})`,
    "==========================================================",
    `  FIPS 204 Context:   orbitguard-pq-v1`,
    `  Guardian Nonce:     #${params.nonce}`,
    `  Ledger:             #${params.ledger}`,
    `  Tx Hash:            ${params.txHash}`,
    `  Action Digest:      ${params.digestHex}`,
    `  Stellar Expert:     ${params.stellarExpertUrl}`,
  ];
  if (params.newAgentPublicKeyHex) {
    lines.push(`  New Agent Key:      ${params.newAgentPublicKeyHex}`);
  }
  return lines.join("\n");
}

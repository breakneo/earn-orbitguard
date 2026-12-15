export type DemoScenarioName =
  | "allowed_payment"
  | "stream_inference"
  | "over_budget"
  | "untrusted_merchant"
  | "pq_freeze_and_block"
  | "pq_unfreeze"
  | "pq_rotate_agent"
  | "pq_rotate_and_unfreeze";

export interface ExplorerLinks {
  stellarExpert: string;
  stellarLab: string;
  horizon?: string;
}

export interface DecodedOrbitGuardError {
  code: string;
  contractErrorNumber: number | null;
  reason: string;
  isPolicyRejection: boolean;
  rawError: string;
}

export interface SerializedAccountSnapshot {
  accountContractId: string;
  accountLinks: ExplorerLinks;
  guardianContractId: string;
  guardianLinks: ExplorerLinks;
  frozen: boolean;
  activeAgentPublicKeyHex: string;
  delegateAgent: string | null;
  tokenContractId: string | null;
  guardianNonce: string;
  policy: {
    dailyLimitStroops: string;
    dailyLimitXlm: string;
    maxPerTxStroops: string;
    maxPerTxXlm: string;
    windowSeconds: string;
    merchantCount: number;
  };
  spendState: {
    windowStart: string;
    windowSpentStroops: string;
    windowSpentXlm: string;
    remainingDailyStroops: string;
    remainingDailyXlm: string;
    totalSpentStroops: string;
    totalSpentXlm: string;
    txCount: string;
    lastSpendTs: string;
    windowResetsAt: string;
  };
  allowlist: string[];
  tokenBalanceStroops: string | null;
  tokenBalanceXlm: string | null;
  ledgerSequence: number;
  ledgerTimestamp: number;
}

export type ActivityKind =
  | "MPP_PAYMENT_SETTLED"
  | "MPP_STREAM_CHUNK_SETTLED"
  | "POLICY_REJECTION"
  | "PQ_GOVERNANCE_CONFIRMED";

export interface ActivityEntry {
  id: string;
  timestamp: string;
  kind: ActivityKind;
  category?: "payment" | "policy" | "governance";
  status?: "settled" | "rejected";
  endpoint?: string;
  scenario?: string;
  summary: string;
  amountStroops?: string;
  amountXlm?: string;
  recipient?: string;
  txHash?: string;
  ledger?: number;
  links?: ExplorerLinks;
  policyError?: DecodedOrbitGuardError;
}

export interface StreamSessionRecord {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  chunksSettled: number;
  cumulativeStroops: string;
  cumulativeXlm: string;
  txHashes: string[];
}

export interface ProvisioningTransaction {
  action: string;
  txHash: string;
  ledger: number;
  stellarExpertUrl: string;
  horizonUrl?: string;
}

export interface SandboxHealthResponse {
  ok: boolean;
  service: string;
  mode?: "ephemeral-provisioned" | "env-configured";
  network: string;
  protocolVersion: number;
  protocolName: string;
  contracts: {
    pqGuardian: string;
    pqGuardianLinks: ExplorerLinks;
    pqGuardianPublicKeySha256?: string | null;
    orbitGuardAccount: string;
    orbitGuardAccountLinks: ExplorerLinks;
    token: string;
  };
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  pricesXlm: {
    marketSignal: string;
    streamInferenceChunk: string;
    untrustedVendor: string;
  };
  sponsoredFeePayer: string | null;
  demoScenariosReady: boolean;
  provisioningTransactions?: ProvisioningTransaction[];
  accountState: SerializedAccountSnapshot;
}

export interface SandboxAccountStateResponse {
  ok: boolean;
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  revokedAgentKeys?: string[];
  recentActivity: ActivityEntry[];
  streamSessions: StreamSessionRecord[];
}

export interface ScenarioExecutionResult {
  scenario: DemoScenarioName;
  passed: boolean;
  status: "SETTLED" | "BLOCKED_ON_CHAIN" | "GOVERNANCE_CONFIRMED" | "FAILED";
  summary: string;
  httpStatus?: number;
  txHash?: string;
  ledger?: number;
  links?: ExplorerLinks;
  secondaryTxHashes?: Array<{
    action: string;
    txHash: string;
    ledger?: number;
    links: ExplorerLinks;
  }>;
  policyError?: DecodedOrbitGuardError;
  details?: Record<string, unknown>;
  beforeState?: SerializedAccountSnapshot;
  afterState?: SerializedAccountSnapshot;
  durationMs: number;
}

export interface RunScenarioResponse {
  ok: boolean;
  result: ScenarioExecutionResult;
}

export interface PolicyUpdateRequest {
  dailyLimitXlm?: string;
  maxPerTxXlm?: string;
  allowlist?: string[];
}

export interface PolicyUpdateExecutionResult {
  category: "governance";
  status: "settled" | "rejected";
  passed: boolean;
  summary: string;
  txHash?: string;
  ledger?: number;
  links?: ExplorerLinks;
  nonce?: string;
  digestHex?: string;
  dailyLimitXlm: string;
  maxPerTxXlm: string;
  allowlist: string[];
  addedMerchants: string[];
  removedMerchants: string[];
  policyError?: DecodedOrbitGuardError;
  beforeState?: SerializedAccountSnapshot;
  afterState?: SerializedAccountSnapshot;
  durationMs: number;
}

export interface PolicyUpdateResponse {
  ok: boolean;
  error?: string;
  detail?: string;
  result: PolicyUpdateExecutionResult;
  accountState: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
}

export type AuditStatus = "SETTLED" | "BLOCKED_ON_CHAIN" | "PQ_GOVERNANCE";

export interface AuditTimelineItem {
  id: string;
  title: string;
  source: "live" | "verified";
  status: AuditStatus;
  summary: string;
  detailTag?: string;
  amountXlm?: string;
  timestamp: string;
  ledger?: number;
  txHash?: string;
  stellarExpertUrl?: string;
  stellarLabUrl?: string;
}

export type ConnectionMode = "connecting" | "live" | "static";

export type ConsoleModalKind = "policy" | "pq" | "integrate" | null;

export interface ExecutionVerdict {
  mode: "payment" | "governance";
  tone: "ok" | "warn" | "pq" | "danger";
  badge: string;
  headline: string;
  errorTag?: string;
  durationMs?: number;
  txHash?: string;
  stellarExpertUrl?: string;
  secondaryTx?: {
    label: string;
    txHash: string;
    stellarExpertUrl: string;
  };
}

export interface TourProgressState {
  active: boolean;
  stepIndex: number;
  totalSteps: number;
  stepLabel: string;
  cancelling: boolean;
}

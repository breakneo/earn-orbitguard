import {
  formatTxLinks,
  stroopsToXlm,
  type DecodedOrbitGuardError,
  type ExplorerLinks,
  type StellarNetworkName,
} from "@orbitguard/sdk";

export type ActivityKind =
  | "MPP_PAYMENT_SETTLED"
  | "MPP_STREAM_CHUNK_SETTLED"
  | "POLICY_REJECTION"
  | "PQ_GOVERNANCE_CONFIRMED";

export type ActivityCategory = "payment" | "policy" | "governance";
export type ActivityStatus = "settled" | "rejected";

export type ActivityCustody = "SANDBOX" | "NON-CUSTODIAL";

export interface ActivityEntry {
  id: string;
  timestamp: string;
  kind: ActivityKind;
  category?: ActivityCategory;
  status?: ActivityStatus;
  custody?: ActivityCustody;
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

/**
 * Tracks live sandbox payment receipts, on-chain policy rejections, PQ governance actions,
 * and metered `/api/stream-inference` session totals for `GET /api/account/state`.
 */
export class SandboxStateTracker {
  private readonly activities: ActivityEntry[] = [];
  private readonly sessions = new Map<string, StreamSessionRecord>();
  private readonly revokedAgentKeys: string[] = [];
  private counter = 0;

  constructor(
    private readonly network: StellarNetworkName = "testnet",
    private readonly maxEntries = 50,
  ) {}

  record(input: Omit<ActivityEntry, "id" | "timestamp" | "links"> & {
    txHash?: string;
  }): ActivityEntry {
    const entry: ActivityEntry = {
      id: `act_${++this.counter}_${Date.now()}`,
      timestamp: new Date().toISOString(),
      ...input,
      ...(input.txHash
        ? { links: formatTxLinks(input.txHash, this.network) }
        : {}),
    };
    this.activities.unshift(entry);
    if (this.activities.length > this.maxEntries) {
      this.activities.length = this.maxEntries;
    }
    return entry;
  }

  recordStreamChunk(params: {
    sessionId: string;
    amountStroops: bigint;
    txHash: string;
  }): StreamSessionRecord {
    const now = new Date().toISOString();
    const existing = this.sessions.get(params.sessionId);
    const nextStroops =
      (existing ? BigInt(existing.cumulativeStroops) : 0n) +
      params.amountStroops;
    const record: StreamSessionRecord = {
      sessionId: params.sessionId,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      chunksSettled: (existing?.chunksSettled ?? 0) + 1,
      cumulativeStroops: nextStroops.toString(),
      cumulativeXlm: stroopsToXlm(nextStroops),
      txHashes: [...(existing?.txHashes ?? []), params.txHash],
    };
    this.sessions.set(params.sessionId, record);
    return record;
  }

  recordRevokedAgentKey(publicKeyHex: string): void {
    const normalized = publicKeyHex.trim().toLowerCase();
    if (!normalized) return;
    if (!this.revokedAgentKeys.includes(normalized)) {
      this.revokedAgentKeys.unshift(normalized);
    }
  }

  getRevokedAgentKeys(): string[] {
    return [...this.revokedAgentKeys];
  }

  getRecentActivity(): ActivityEntry[] {
    return [...this.activities];
  }

  getSessions(): StreamSessionRecord[] {
    return [...this.sessions.values()];
  }
}

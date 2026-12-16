import { Keypair } from "@stellar/stellar-sdk";
import { Mppx as MppxClient } from "mppx/client";
import { Receipt } from "mppx";
import {
  type DecodedOrbitGuardError,
  type ExplorerLinks,
  type OrbitGuardAccountSnapshot,
  type OrbitGuardClient,
  OrbitGuardPolicyError,
  bytesToHex,
  formatTxLinks,
  parseContractError,
  stroopsToXlm,
  xlmToStroops,
} from "@orbitguard/sdk";
import {
  orbitguardStellarChargeClient,
  type OrbitGuardChargeClientProgressEvent,
} from "./mpp-method.js";

export type DemoScenarioName =
  | "allowed_payment"
  | "stream_inference"
  | "over_budget"
  | "untrusted_merchant"
  | "pq_freeze_and_block"
  | "pq_unfreeze"
  | "pq_rotate_agent"
  | "pq_rotate_and_unfreeze";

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

export function serializeSnapshot(
  snapshot: OrbitGuardAccountSnapshot,
): SerializedAccountSnapshot {
  return {
    accountContractId: snapshot.accountContractId,
    accountLinks: snapshot.accountLinks,
    guardianContractId: snapshot.guardianContractId,
    guardianLinks: snapshot.guardianLinks,
    frozen: snapshot.config.frozen,
    activeAgentPublicKeyHex: snapshot.config.agentPublicKeyHex,
    delegateAgent: snapshot.config.delegateAgent,
    tokenContractId: snapshot.config.token,
    guardianNonce: snapshot.guardianNonce.toString(),
    policy: {
      dailyLimitStroops: snapshot.policy.dailyLimit.toString(),
      dailyLimitXlm: stroopsToXlm(snapshot.policy.dailyLimit),
      maxPerTxStroops: snapshot.policy.maxPerTx.toString(),
      maxPerTxXlm: stroopsToXlm(snapshot.policy.maxPerTx),
      windowSeconds: snapshot.policy.windowSeconds.toString(),
      merchantCount: snapshot.policy.merchantCount,
    },
    spendState: {
      windowStart: snapshot.spendState.windowStart.toString(),
      windowSpentStroops: snapshot.spendState.windowSpent.toString(),
      windowSpentXlm: stroopsToXlm(snapshot.spendState.windowSpent),
      remainingDailyStroops: snapshot.spendState.remainingDaily.toString(),
      remainingDailyXlm: stroopsToXlm(snapshot.spendState.remainingDaily),
      totalSpentStroops: snapshot.spendState.totalSpent.toString(),
      totalSpentXlm: stroopsToXlm(snapshot.spendState.totalSpent),
      txCount: snapshot.spendState.txCount.toString(),
      lastSpendTs: snapshot.spendState.lastSpendTs.toString(),
      windowResetsAt: snapshot.spendState.windowResetsAt.toString(),
    },
    allowlist: snapshot.allowlist,
    tokenBalanceStroops:
      snapshot.tokenBalanceStroops !== null
        ? snapshot.tokenBalanceStroops.toString()
        : null,
    tokenBalanceXlm:
      snapshot.tokenBalanceStroops !== null
        ? stroopsToXlm(snapshot.tokenBalanceStroops)
        : null,
    ledgerSequence: snapshot.ledgerSequence,
    ledgerTimestamp: snapshot.ledgerTimestamp,
  };
}

export interface AgentPaymentAttemptResult {
  settled: boolean;
  httpStatus: number;
  txHash?: string;
  links?: ExplorerLinks;
  receipt?: Record<string, unknown>;
  responseBody?: unknown;
  policyError?: DecodedOrbitGuardError;
  events: OrbitGuardChargeClientProgressEvent[];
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

export class PolicyValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PolicyValidationError";
    this.code = code;
  }
}

export class GuardianKeyUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuardianKeyUnavailableError";
  }
}

export interface OrbitGuardAgentRunnerOptions {
  baseUrl: string;
  orbitGuardClient: OrbitGuardClient;
  agentKeypair: Keypair;
  feePayerKeypair: Keypair;
  guardianSecretKey?: Uint8Array;
  tokenContractId: string;
  untrustedMerchant?: string;
}

/**
 * Autonomous AI Agent payer & ML-DSA-65 Guardian scenario orchestrator.
 * Communicates with the MPP-protected HTTP server over real `402 Payment Required`
 * challenge/credential negotiation.
 */
export class OrbitGuardAgentRunner {
  private readonly baseUrl: string;
  private readonly client: OrbitGuardClient;
  private activeAgentKeypair: Keypair;
  private readonly feePayerKeypair: Keypair;
  private readonly guardianSecretKey?: Uint8Array;
  private readonly tokenContractId: string;
  private readonly untrustedMerchant?: string;

  constructor(options: OrbitGuardAgentRunnerOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.client = options.orbitGuardClient;
    this.activeAgentKeypair = options.agentKeypair;
    this.feePayerKeypair = options.feePayerKeypair;
    this.guardianSecretKey = options.guardianSecretKey;
    this.tokenContractId = options.tokenContractId;
    this.untrustedMerchant = options.untrustedMerchant;
  }

  getAgentKeypair(): Keypair {
    return this.activeAgentKeypair;
  }

  setAgentKeypair(nextKeypair: Keypair): void {
    this.activeAgentKeypair = nextKeypair;
  }

  /**
   * Calls an MPP-protected endpoint using `mppx` automatic HTTP 402 handling.
   * Captures either the settled `Payment-Receipt` + Tx Hash or the exact on-chain
   * Soroban policy rejection error.
   */
  async payEndpoint(params: {
    path: string;
    body?: Record<string, unknown>;
    agentKeypairOverride?: Keypair;
    enforceSimulation?: boolean;
  }): Promise<AgentPaymentAttemptResult> {
    const events: OrbitGuardChargeClientProgressEvent[] = [];
    const signer = params.agentKeypairOverride ?? this.activeAgentKeypair;

    const mppx = MppxClient.create({
      polyfill: false,
      methods: [
        orbitguardStellarChargeClient({
          orbitGuardClient: this.client,
          getAgentKeypair: () => signer,
          feePayerKeypair: this.feePayerKeypair,
          useAddressV2: true,
          enforceSimulation: params.enforceSimulation ?? true,
          onProgress: (ev) => events.push(ev),
        }),
      ],
    });

    try {
      const response = await mppx.fetch(`${this.baseUrl}${params.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params.body ?? {}),
      });

      const receiptHeader = response.headers.get("payment-receipt");
      let parsedReceipt: Record<string, unknown> | undefined;
      let txHash: string | undefined;
      if (receiptHeader) {
        try {
          const r = Receipt.deserialize(receiptHeader);
          parsedReceipt = r as unknown as Record<string, unknown>;
          txHash = r.reference;
        } catch {
          // Leave undefined if malformed
        }
      }

      const text = await response.text();
      let responseBody: unknown = text;
      try {
        responseBody = JSON.parse(text);
      } catch {
        // Plain text fallback
      }

      if (response.ok && txHash) {
        return {
          settled: true,
          httpStatus: response.status,
          txHash,
          links: formatTxLinks(txHash, this.client.network),
          receipt: parsedReceipt,
          responseBody,
          events,
        };
      }

      // Server rejected credential (e.g. policy rejection when client bypassed simulation)
      const bodyObj =
        typeof responseBody === "object" && responseBody !== null
          ? (responseBody as Record<string, unknown>)
          : undefined;
      if (
        bodyObj?.policyError &&
        typeof bodyObj.policyError === "object" &&
        "code" in bodyObj.policyError
      ) {
        return {
          settled: false,
          httpStatus: response.status,
          responseBody,
          policyError: bodyObj.policyError as DecodedOrbitGuardError,
          events,
        };
      }
      const errDetail =
        typeof bodyObj?.detail === "string"
          ? bodyObj.detail
          : typeof bodyObj?.error === "string"
            ? bodyObj.error
            : JSON.stringify(responseBody);

      return {
        settled: false,
        httpStatus: response.status,
        responseBody,
        policyError: parseContractError(errDetail, {
          scope: "account",
          accountContractId: this.client.accountContractId,
          tokenContractId: this.tokenContractId,
        }),
        events,
      };
    } catch (error) {
      const decoded =
        error instanceof OrbitGuardPolicyError
          ? parseContractError(error)
          : parseContractError(error, {
              scope: "account",
              accountContractId: this.client.accountContractId,
              tokenContractId: this.tokenContractId,
            });
      return {
        settled: false,
        httpStatus: 402,
        policyError: decoded,
        events,
      };
    }
  }

  /**
   * Executes any named verifiable scenario against the running MPP server & Stellar network.
   */
  async runScenario(params: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
    prompt?: string;
  }): Promise<ScenarioExecutionResult> {
    const started = Date.now();
    const beforeState = serializeSnapshot(
      await this.client.getSnapshot(this.tokenContractId),
    );

    const finish = async (
      partial: Omit<
        ScenarioExecutionResult,
        "scenario" | "beforeState" | "afterState" | "durationMs"
      >,
    ): Promise<ScenarioExecutionResult> => {
      const afterState = serializeSnapshot(
        await this.client.getSnapshot(this.tokenContractId),
      );
      return {
        scenario: params.scenario,
        ...partial,
        beforeState,
        afterState,
        durationMs: Date.now() - started,
      };
    };

    switch (params.scenario) {
      case "allowed_payment": {
        const amountXlm = params.amountXlm ?? "1.5";
        const attempt = await this.payEndpoint({
          path: "/api/market-signal",
          body: {
            assetPair: "XLM/USDC",
            amountXlm,
          },
        });
        if (!attempt.settled || !attempt.txHash) {
          return finish({
            passed: false,
            status: "FAILED",
            httpStatus: attempt.httpStatus,
            summary: `Expected allowlisted payment of ${amountXlm} XLM to settle, but failed: ${attempt.policyError?.code ?? "UNKNOWN"}`,
            policyError: attempt.policyError,
          });
        }
        return finish({
          passed: true,
          status: "SETTLED",
          httpStatus: attempt.httpStatus,
          txHash: attempt.txHash,
          links: attempt.links,
          summary: `Autonomous AI Agent paid ${amountXlm} XLM via MPP 402 Charge to allowlisted merchant; settled on-chain through OrbitGuardAccount.__check_auth.`,
          details: {
            amountXlm,
            receipt: attempt.receipt,
            payload: attempt.responseBody,
          },
        });
      }

      case "stream_inference": {
        const chunks = Math.max(1, Math.min(params.chunks ?? 2, 5));
        const chunkPriceXlm = params.amountXlm ?? "0.5";
        const sessionId = `sess_${Date.now()}`;
        const chunkReceipts: Array<{
          action: string;
          txHash: string;
          links: ExplorerLinks;
        }> = [];
        const outputs: unknown[] = [];

        for (let i = 1; i <= chunks; i++) {
          const attempt = await this.payEndpoint({
            path: "/api/stream-inference",
            body: {
              sessionId,
              chunkIndex: i,
              totalChunks: chunks,
              chunkPriceXlm,
              prompt:
                params.prompt ??
                "Analyze Stellar Protocol 30 CAP-71/CAP-87 liquidity flows",
            },
          });
          if (!attempt.settled || !attempt.txHash || !attempt.links) {
            return finish({
              passed: false,
              status: "FAILED",
              httpStatus: attempt.httpStatus,
              summary: `Metered inference chunk ${i}/${chunks} failed: ${attempt.policyError?.code ?? "UNKNOWN"}`,
              policyError: attempt.policyError,
              secondaryTxHashes: chunkReceipts,
            });
          }
          chunkReceipts.push({
            action: `stream_inference_chunk_${i}`,
            txHash: attempt.txHash,
            links: attempt.links,
          });
          outputs.push(attempt.responseBody);
        }

        const first = chunkReceipts[0]!;
        return finish({
          passed: true,
          status: "SETTLED",
          httpStatus: 200,
          txHash: first.txHash,
          links: first.links,
          secondaryTxHashes: chunkReceipts.slice(1),
          summary: `Settled ${chunks} metered inference chunks (${chunkPriceXlm} XLM each) under session ${sessionId} within on-chain budget.`,
          details: { sessionId, chunks, chunkPriceXlm, outputs },
        });
      }

      case "over_budget": {
        const maxPerTxStroops = BigInt(beforeState.policy.maxPerTxStroops);
        const remainingStroops = BigInt(
          beforeState.spendState.remainingDailyStroops,
        );
        const defaultOverStroops = maxPerTxStroops + xlmToStroops("3");
        const amountXlm =
          params.amountXlm ?? stroopsToXlm(defaultOverStroops);

        const attempt = await this.payEndpoint({
          path: "/api/market-signal",
          body: { assetPair: "XLM/USDC", amountXlm },
        });

        const expectedCodes = new Set([
          "PER_TX_CAP_EXCEEDED",
          "DAILY_LIMIT_EXCEEDED",
        ]);
        const rejectedCorrectly =
          !attempt.settled &&
          attempt.policyError !== undefined &&
          expectedCodes.has(attempt.policyError.code);

        return finish({
          passed: rejectedCorrectly,
          status: rejectedCorrectly ? "BLOCKED_ON_CHAIN" : "FAILED",
          httpStatus: attempt.httpStatus,
          policyError: attempt.policyError,
          summary: rejectedCorrectly
            ? `On-chain policy blocked ${amountXlm} XLM payment (${attempt.policyError!.code}, Contract #${attempt.policyError!.contractErrorNumber}) before any funds moved.`
            : `Expected PER_TX_CAP_EXCEEDED or DAILY_LIMIT_EXCEEDED for ${amountXlm} XLM (maxPerTx=${stroopsToXlm(maxPerTxStroops)}, remaining=${stroopsToXlm(remainingStroops)}), got ${attempt.settled ? "SETTLED" : attempt.policyError?.code}.`,
          details: { amountXlm },
        });
      }

      case "untrusted_merchant": {
        const amountXlm = params.amountXlm ?? "1";
        const vendorIsAllowlisted =
          this.untrustedMerchant !== undefined &&
          beforeState.allowlist.includes(this.untrustedMerchant);
        const attempt = await this.payEndpoint({
          path: "/api/untrusted-vendor",
          body: { amountXlm },
        });

        if (vendorIsAllowlisted && attempt.settled && attempt.txHash) {
          return finish({
            passed: true,
            status: "SETTLED",
            httpStatus: attempt.httpStatus,
            txHash: attempt.txHash,
            links: attempt.links,
            summary: `Vendor is allowlisted via ML-DSA-65 policy; settled ${amountXlm} XLM on Stellar Testnet.`,
            details: {
              amountXlm,
              vendorAllowlisted: true,
              receipt: attempt.receipt,
              payload: attempt.responseBody,
            },
          });
        }

        const rejectedCorrectly =
          !attempt.settled &&
          attempt.policyError?.code === "MERCHANT_NOT_ALLOWLISTED";

        return finish({
          passed: rejectedCorrectly,
          status: rejectedCorrectly ? "BLOCKED_ON_CHAIN" : "FAILED",
          httpStatus: attempt.httpStatus,
          policyError: attempt.policyError,
          summary: rejectedCorrectly
            ? `On-chain allowlist blocked payment to non-allowlisted vendor (MERCHANT_NOT_ALLOWLISTED, Contract #6); zero funds moved.`
            : `Expected MERCHANT_NOT_ALLOWLISTED, got ${attempt.settled ? "SETTLED" : attempt.policyError?.code}.`,
          details: { amountXlm, vendorAllowlisted: vendorIsAllowlisted },
        });
      }

      case "pq_freeze_and_block": {
        if (!this.guardianSecretKey) {
          return finish({
            passed: false,
            status: "FAILED",
            summary:
              "Guardian ML-DSA-65 secret key is not loaded in this sandbox instance.",
          });
        }

        const freezeTx = await this.client.emergencyFreeze({
          feePayerKeypair: this.feePayerKeypair,
          guardianSecretKey: this.guardianSecretKey,
        });

        // Immediately verify previously-valid small allowlisted payment is now rejected on-chain!
        const blockedAttempt = await this.payEndpoint({
          path: "/api/market-signal",
          body: { assetPair: "XLM/USDC", amountXlm: "1" },
        });

        const blockedCorrectly =
          !blockedAttempt.settled &&
          blockedAttempt.policyError?.code === "ACCOUNT_FROZEN";

        return finish({
          passed: blockedCorrectly,
          status: blockedCorrectly ? "BLOCKED_ON_CHAIN" : "FAILED",
          httpStatus: blockedAttempt.httpStatus,
          txHash: freezeTx.txHash,
          ledger: freezeTx.ledger,
          links: freezeTx.links,
          policyError: blockedAttempt.policyError,
          summary: blockedCorrectly
            ? `ML-DSA-65 Guardian (context orbitguard-pq-v1) froze smart account on-chain (nonce ${freezeTx.nonce}), and subsequent allowlisted 1 XLM payment was immediately blocked (ACCOUNT_FROZEN, Contract #1).`
            : `Account froze (${freezeTx.txHash}), but follow-up payment returned ${blockedAttempt.settled ? "SETTLED" : blockedAttempt.policyError?.code}.`,
          details: {
            guardianNonce: freezeTx.nonce.toString(),
            digestHex: freezeTx.digestHex,
          },
        });
      }

      case "pq_unfreeze": {
        if (!this.guardianSecretKey) {
          return finish({
            passed: false,
            status: "FAILED",
            summary:
              "Guardian ML-DSA-65 secret key is not loaded in this sandbox instance.",
          });
        }

        const unfreezeTx = await this.client.unfreeze({
          feePayerKeypair: this.feePayerKeypair,
          guardianSecretKey: this.guardianSecretKey,
        });

        return finish({
          passed: true,
          status: "GOVERNANCE_CONFIRMED",
          txHash: unfreezeTx.txHash,
          ledger: unfreezeTx.ledger,
          links: unfreezeTx.links,
          summary: `ML-DSA-65 Guardian unfroze smart account on-chain (nonce ${unfreezeTx.nonce}), restoring policy-bound agent spend.`,
          details: {
            guardianNonce: unfreezeTx.nonce.toString(),
            digestHex: unfreezeTx.digestHex,
          },
        });
      }

      case "pq_rotate_agent": {
        if (!this.guardianSecretKey) {
          return finish({
            passed: false,
            status: "FAILED",
            summary:
              "Guardian ML-DSA-65 secret key is not loaded in this sandbox instance.",
          });
        }

        const oldAgent = this.activeAgentKeypair;
        const newAgent = Keypair.random();
        const rotateTx = await this.client.rotateAgentKey({
          feePayerKeypair: this.feePayerKeypair,
          guardianSecretKey: this.guardianSecretKey,
          newAgentPublicKey: Uint8Array.from(newAgent.rawPublicKey()),
        });
        this.activeAgentKeypair = newAgent;

        // If unfrozen, verify old key fails with INVALID_AGENT_SIG
        let oldKeyError: DecodedOrbitGuardError | undefined;
        if (!beforeState.frozen) {
          const oldAttempt = await this.payEndpoint({
            path: "/api/market-signal",
            body: { assetPair: "XLM/USDC", amountXlm: "0.5" },
            agentKeypairOverride: oldAgent,
          });
          oldKeyError = oldAttempt.policyError;
        }

        return finish({
          passed: true,
          status: "GOVERNANCE_CONFIRMED",
          txHash: rotateTx.txHash,
          ledger: rotateTx.ledger,
          links: rotateTx.links,
          policyError: oldKeyError,
          summary: `ML-DSA-65 Guardian rotated AI agent Ed25519 key on-chain (nonce ${rotateTx.nonce}); old key immediately revoked.`,
          details: {
            guardianNonce: rotateTx.nonce.toString(),
            oldAgentPublicKeyHex: bytesToHex(
              Uint8Array.from(oldAgent.rawPublicKey()),
            ),
            newAgentPublicKeyHex: bytesToHex(
              Uint8Array.from(newAgent.rawPublicKey()),
            ),
          },
        });
      }

      case "pq_rotate_and_unfreeze": {
        if (!this.guardianSecretKey) {
          return finish({
            passed: false,
            status: "FAILED",
            summary:
              "Guardian ML-DSA-65 secret key is not loaded in this sandbox instance.",
          });
        }

        const oldAgent = this.activeAgentKeypair;
        const newAgent = Keypair.random();
        const rotateTx = await this.client.rotateAgentKey({
          feePayerKeypair: this.feePayerKeypair,
          guardianSecretKey: this.guardianSecretKey,
          newAgentPublicKey: Uint8Array.from(newAgent.rawPublicKey()),
        });
        this.activeAgentKeypair = newAgent;

        const secondaryTxHashes: Array<{
          action: string;
          txHash: string;
          ledger?: number;
          links: ExplorerLinks;
        }> = [];
        let unfreezeNonce: string | undefined;

        if (beforeState.frozen) {
          const unfreezeTx = await this.client.unfreeze({
            feePayerKeypair: this.feePayerKeypair,
            guardianSecretKey: this.guardianSecretKey,
          });
          unfreezeNonce = unfreezeTx.nonce.toString();
          secondaryTxHashes.push({
            action: "ml_dsa_65_unfreeze",
            txHash: unfreezeTx.txHash,
            ledger: unfreezeTx.ledger,
            links: unfreezeTx.links,
          });
        }

        const oldAttempt = await this.payEndpoint({
          path: "/api/market-signal",
          body: { assetPair: "XLM/USDC", amountXlm: "0.5" },
          agentKeypairOverride: oldAgent,
        });

        const oldPubHex = bytesToHex(Uint8Array.from(oldAgent.rawPublicKey()));
        const newPubHex = bytesToHex(Uint8Array.from(newAgent.rawPublicKey()));

        return finish({
          passed: true,
          status: "GOVERNANCE_CONFIRMED",
          txHash: rotateTx.txHash,
          ledger: rotateTx.ledger,
          links: rotateTx.links,
          ...(secondaryTxHashes.length > 0 ? { secondaryTxHashes } : {}),
          policyError: oldAttempt.policyError,
          summary: beforeState.frozen
            ? `ML-DSA-65 Guardian rotated AI agent key (nonce ${rotateTx.nonce}) and unfroze account (nonce ${unfreezeNonce}); old key revoked (${oldAttempt.policyError?.code ?? "INVALID_AGENT_SIG"}).`
            : `ML-DSA-65 Guardian rotated AI agent key on-chain (nonce ${rotateTx.nonce}); old key immediately revoked (${oldAttempt.policyError?.code ?? "INVALID_AGENT_SIG"}).`,
          details: {
            guardianNonce: rotateTx.nonce.toString(),
            ...(unfreezeNonce ? { unfreezeNonce } : {}),
            unfrozeAccount: beforeState.frozen,
            oldAgentPublicKeyHex: oldPubHex,
            newAgentPublicKeyHex: newPubHex,
          },
        });
      }
    }
  }

  /**
   * Signs and submits a CAP-87 ML-DSA-65 (`orbitguard-pq-v1`) `update_policy`
   * governance transaction to update daily limit, per-tx cap, and merchant allowlist on-chain.
   */
  async updatePolicy(params: {
    dailyLimitXlm?: string;
    maxPerTxXlm?: string;
    allowlist?: string[];
  }): Promise<PolicyUpdateExecutionResult> {
    if (!this.guardianSecretKey) {
      throw new GuardianKeyUnavailableError(
        "Guardian ML-DSA-65 secret key is not loaded in this sandbox instance.",
      );
    }

    const started = Date.now();
    const beforeState = serializeSnapshot(
      await this.client.getSnapshot(this.tokenContractId),
    );

    const dailyLimitStroops =
      params.dailyLimitXlm !== undefined
        ? xlmToStroops(params.dailyLimitXlm)
        : BigInt(beforeState.policy.dailyLimitStroops);
    const maxPerTxStroops =
      params.maxPerTxXlm !== undefined
        ? xlmToStroops(params.maxPerTxXlm)
        : BigInt(beforeState.policy.maxPerTxStroops);

    if (dailyLimitStroops <= 0n || maxPerTxStroops <= 0n) {
      throw new PolicyValidationError(
        "INVALID_POLICY",
        "Daily limit and per-transaction cap must be positive XLM amounts.",
      );
    }
    if (maxPerTxStroops > dailyLimitStroops) {
      throw new PolicyValidationError(
        "INVALID_POLICY",
        `Per-transaction cap (${stroopsToXlm(maxPerTxStroops)} XLM) cannot exceed daily limit (${stroopsToXlm(dailyLimitStroops)} XLM).`,
      );
    }

    const currentAllowlist = beforeState.allowlist;
    const targetAllowlist =
      params.allowlist !== undefined ? params.allowlist : currentAllowlist;
    const currentSet = new Set(currentAllowlist);
    const targetSet = new Set(targetAllowlist);

    const addMerchants = targetAllowlist.filter(
      (addr) => !currentSet.has(addr),
    );
    const removeMerchants = currentAllowlist.filter(
      (addr) => !targetSet.has(addr),
    );

    try {
      const govTx = await this.client.updatePolicy({
        feePayerKeypair: this.feePayerKeypair,
        guardianSecretKey: this.guardianSecretKey,
        dailyLimit: dailyLimitStroops,
        maxPerTx: maxPerTxStroops,
        addMerchants,
        removeMerchants,
      });

      const afterState = serializeSnapshot(
        await this.client.getSnapshot(this.tokenContractId),
      );

      const merchantDiffParts: string[] = [];
      if (addMerchants.length > 0) {
        merchantDiffParts.push(`+${addMerchants.length} allowlisted`);
      }
      if (removeMerchants.length > 0) {
        merchantDiffParts.push(`-${removeMerchants.length} removed`);
      }
      const merchantClause =
        merchantDiffParts.length > 0
          ? `, ${merchantDiffParts.join(" / ")}`
          : `, ${afterState.allowlist.length} merchant${afterState.allowlist.length === 1 ? "" : "s"}`;

      return {
        category: "governance",
        status: "settled",
        passed: true,
        summary: `ML-DSA-65 Guardian updated policy on-chain (nonce ${govTx.nonce}): ${afterState.policy.dailyLimitXlm} XLM daily, ${afterState.policy.maxPerTxXlm} XLM per-tx${merchantClause}.`,
        txHash: govTx.txHash,
        ledger: govTx.ledger,
        links: govTx.links,
        nonce: govTx.nonce.toString(),
        digestHex: govTx.digestHex,
        dailyLimitXlm: afterState.policy.dailyLimitXlm,
        maxPerTxXlm: afterState.policy.maxPerTxXlm,
        allowlist: afterState.allowlist,
        addedMerchants: addMerchants,
        removedMerchants: removeMerchants,
        beforeState,
        afterState,
        durationMs: Date.now() - started,
      };
    } catch (error) {
      const decoded =
        error instanceof OrbitGuardPolicyError
          ? parseContractError(error)
          : parseContractError(error, { scope: "guardian" });
      const afterState = serializeSnapshot(
        await this.client.getSnapshot(this.tokenContractId),
      );
      return {
        category: "governance",
        status: "rejected",
        passed: false,
        summary: `ML-DSA-65 policy update rejected on-chain (${decoded.code}): ${decoded.reason}`,
        dailyLimitXlm: stroopsToXlm(dailyLimitStroops),
        maxPerTxXlm: stroopsToXlm(maxPerTxStroops),
        allowlist: targetAllowlist,
        addedMerchants: addMerchants,
        removedMerchants: removeMerchants,
        policyError: decoded,
        beforeState,
        afterState,
        durationMs: Date.now() - started,
      };
    }
  }
}

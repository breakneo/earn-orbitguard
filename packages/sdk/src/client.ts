import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  type Keypair,
  Operation,
  type Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  GUARDIAN_CONTEXT,
  ML_DSA_65_SIGNATURE_LEN,
  SIMULATION_PLACEHOLDER_ACCOUNT,
  TESTNET_NETWORK_PASSPHRASE,
  TESTNET_RPC_URL,
  type StellarNetworkName,
} from "./constants.js";
import { signAgentAuthEntry } from "./auth.js";
import { pollTransaction, type SubmittedTxResult } from "./deploy.js";
import { OrbitGuardPolicyError, parseContractError } from "./errors.js";
import { bytesToHex, formatContractLinks, type ExplorerLinks } from "./links.js";
import {
  buildFreezeDigest,
  buildRotateAgentDigest,
  buildSetDelegateDigest,
  buildUpdatePolicyDigest,
  signGuardianDigest,
} from "./pq.js";

export interface AccountConfig {
  guardian: string;
  agentPublicKeyHex: string;
  delegateAgent: string | null;
  token: string | null;
  frozen: boolean;
}

export interface SpendingPolicy {
  dailyLimit: bigint;
  maxPerTx: bigint;
  windowSeconds: bigint;
  merchantCount: number;
}

export interface SpendStateView {
  windowStart: bigint;
  windowSpent: bigint;
  remainingDaily: bigint;
  totalSpent: bigint;
  txCount: bigint;
  lastSpendTs: bigint;
  windowResetsAt: bigint;
}

export interface OrbitGuardAccountSnapshot {
  accountContractId: string;
  accountLinks: ExplorerLinks;
  guardianContractId: string;
  guardianLinks: ExplorerLinks;
  config: AccountConfig;
  policy: SpendingPolicy;
  spendState: SpendStateView;
  allowlist: string[];
  guardianNonce: bigint;
  tokenBalanceStroops: bigint | null;
  ledgerSequence: number;
  ledgerTimestamp: number;
}

export interface OrbitGuardClientConfig {
  accountContractId: string;
  guardianContractId?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  network?: StellarNetworkName;
  rpcServer?: rpc.Server;
}

export interface BuildAgentTransferOptions {
  /** Source / fee-payer G-address (or `SIMULATION_PLACEHOLDER_ACCOUNT` for server-sponsored MPP). */
  feePayerAddress: string;
  /** Ed25519 keypair matching `AccountConfig.agent_public_key`. */
  agentKeypair: Keypair;
  /** SEP-41 / SAC token contract ID (e.g. Native XLM SAC on Testnet). */
  tokenContractId: string;
  /** Recipient G-address or C-address. */
  recipient: string;
  /** Transfer amount in stroops (i128 > 0). */
  amountStroops: bigint;
  /** Number of ledgers the signed Soroban auth entry remains valid (default: 60). */
  signatureValidLedgers?: number;
  /** Use Protocol 30 CAP-71 `AddressV2` credentials (default: true). */
  useAddressV2?: boolean;
  /** Transaction timeout in seconds if `maxTime` is not provided (default: 180). */
  timeoutSeconds?: number;
  /** Explicit Unix timestamp upper bound for transaction validity. */
  maxTime?: number;
  /**
   * When true (default), runs an enforcing simulation after signing so Soroban executes
   * `OrbitGuardAccount.__check_auth` and attaches the final resource footprint (or surfaces
   * exact on-chain policy rejection errors). Set to false when building a sponsored pull tx
   * where the server will enforce-simulate and assemble resources.
   */
  enforceSimulation?: boolean;
}

export interface BuiltAgentTransferTx {
  transaction: Transaction;
  authEntry: xdr.SorobanAuthorizationEntry;
  validUntilLedgerSeq: number;
  simulationEventsCount: number;
}

export interface ExecuteAgentTransferOptions
  extends Omit<BuildAgentTransferOptions, "feePayerAddress" | "enforceSimulation"> {
  feePayerKeypair: Keypair;
}

export interface GovernanceExecutionOptions {
  feePayerKeypair: Keypair;
  guardianSecretKey: Uint8Array;
  /** Seconds from latest ledger timestamp until ML-DSA-65 governance signature expires (default: 300). */
  expiresInSeconds?: number;
  /** Deterministic ML-DSA-65 signing (disables hedged entropy). */
  deterministic?: boolean;
}

export interface GovernanceTxResult extends SubmittedTxResult {
  nonce: bigint;
  expiresAt: bigint;
  digestHex: string;
}

export type GovernanceActionKind =
  | "freeze"
  | "unfreeze"
  | "rotate_agent_key"
  | "update_policy";

export interface PrepareGovernanceActionOptions {
  action: GovernanceActionKind;
  expiresInSeconds?: number;
  newAgentPublicKey?: Uint8Array;
  dailyLimit?: bigint;
  maxPerTx?: bigint;
  addMerchants?: readonly string[];
  removeMerchants?: readonly string[];
}

export interface PreparedGovernanceAction {
  action: GovernanceActionKind;
  accountContractId: string;
  guardianContractId: string;
  networkPassphrase: string;
  fips204Context: string;
  nonce: bigint;
  expiresAt: bigint;
  actionDigest: Uint8Array;
  actionDigestHex: string;
}

export interface SubmitSignedGovernanceActionOptions {
  feePayerKeypair: Keypair;
  action: GovernanceActionKind;
  nonce: bigint;
  expiresAt: bigint;
  signature: Uint8Array;
  newAgentPublicKey?: Uint8Array;
  dailyLimit?: bigint;
  maxPerTx?: bigint;
  addMerchants?: readonly string[];
  removeMerchants?: readonly string[];
}

function asBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" || typeof value === "string") {
    return BigInt(value);
  }
  throw new TypeError(`Expected bigint-compatible value for "${field}"`);
}

function asAddressString(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  if (value instanceof Address) return value.toString();
  throw new TypeError(`Expected address string for "${field}"`);
}

function asBytes(value: unknown, field: string): Uint8Array {
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  throw new TypeError(`Expected Uint8Array for "${field}"`);
}

function parseLedgerCloseTimeSeconds(closeTime: string | number): number {
  const n = typeof closeTime === "number" ? closeTime : Number(closeTime);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : Math.floor(Date.now() / 1000);
}

/**
 * High-level Protocol 30 TypeScript SDK client for `OrbitGuardAccount` & `PqGuardian`.
 */
export class OrbitGuardClient {
  readonly accountContractId: string;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly network: StellarNetworkName;
  readonly rpcServer: rpc.Server;
  private cachedGuardianId: string | undefined;

  constructor(config: OrbitGuardClientConfig) {
    this.accountContractId = config.accountContractId;
    this.cachedGuardianId = config.guardianContractId;
    this.rpcUrl = config.rpcUrl ?? TESTNET_RPC_URL;
    this.networkPassphrase =
      config.networkPassphrase ?? TESTNET_NETWORK_PASSPHRASE;
    this.network = config.network ?? "testnet";
    this.rpcServer = config.rpcServer ?? new rpc.Server(this.rpcUrl);
  }

  private accountContract(): Contract {
    return new Contract(this.accountContractId);
  }

  private async simulateReadOnly(
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
    errorScope: "account" | "guardian" = "account",
  ): Promise<xdr.ScVal> {
    const dummySource = new Account(SIMULATION_PLACEHOLDER_ACCOUNT, "0");
    const tx = new TransactionBuilder(dummySource, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new OrbitGuardPolicyError(
        parseContractError(sim.error, {
          scope: errorScope,
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
          ...(contractId !== this.accountContractId &&
          contractId !== this.cachedGuardianId
            ? { tokenContractId: contractId }
            : {}),
          diagnosticEvents: sim.events,
        }),
      );
    }
    if (!sim.result) {
      throw new Error(
        `Read-only call ${contractId}.${method} returned no result`,
      );
    }
    return sim.result.retval;
  }

  // ---------------------------------------------------------------------------
  // On-Chain State Readers
  // ---------------------------------------------------------------------------

  async getConfig(): Promise<AccountConfig> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "get_config",
    );
    const raw = scValToNative(retval) as Record<string, unknown>;
    const guardian = asAddressString(raw.guardian, "guardian");
    this.cachedGuardianId = guardian;
    const delegateVal = raw.delegate_agent;
    const tokenVal = raw.token;

    return {
      guardian,
      agentPublicKeyHex: bytesToHex(
        asBytes(raw.agent_public_key, "agent_public_key"),
      ),
      delegateAgent:
        delegateVal === null || delegateVal === undefined
          ? null
          : asAddressString(delegateVal, "delegate_agent"),
      token:
        tokenVal === null || tokenVal === undefined
          ? null
          : asAddressString(tokenVal, "token"),
      frozen: Boolean(raw.frozen),
    };
  }

  async getGuardianContractId(): Promise<string> {
    if (this.cachedGuardianId) {
      return this.cachedGuardianId;
    }
    const cfg = await this.getConfig();
    return cfg.guardian;
  }

  async getPolicy(): Promise<SpendingPolicy> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "get_policy",
    );
    const raw = scValToNative(retval) as Record<string, unknown>;
    return {
      dailyLimit: asBigInt(raw.daily_limit, "daily_limit"),
      maxPerTx: asBigInt(raw.max_per_tx, "max_per_tx"),
      windowSeconds: asBigInt(raw.window_seconds, "window_seconds"),
      merchantCount: Number(raw.merchant_count),
    };
  }

  async getSpendState(): Promise<SpendStateView> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "get_spend_state",
    );
    const raw = scValToNative(retval) as Record<string, unknown>;
    return {
      windowStart: asBigInt(raw.window_start, "window_start"),
      windowSpent: asBigInt(raw.window_spent, "window_spent"),
      remainingDaily: asBigInt(raw.remaining_daily, "remaining_daily"),
      totalSpent: asBigInt(raw.total_spent, "total_spent"),
      txCount: asBigInt(raw.tx_count, "tx_count"),
      lastSpendTs: asBigInt(raw.last_spend_ts, "last_spend_ts"),
      windowResetsAt: asBigInt(raw.window_resets_at, "window_resets_at"),
    };
  }

  async getAllowlist(): Promise<string[]> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "get_allowlist",
    );
    const raw = scValToNative(retval) as unknown[];
    return raw.map((item, idx) => asAddressString(item, `allowlist[${idx}]`));
  }

  async isAllowlisted(merchant: string): Promise<boolean> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "is_allowlisted",
      [new Address(merchant).toScVal()],
    );
    return Boolean(scValToNative(retval));
  }

  async getGuardianNonce(): Promise<bigint> {
    const retval = await this.simulateReadOnly(
      this.accountContractId,
      "get_nonce",
    );
    return asBigInt(scValToNative(retval), "nonce");
  }

  async getTokenBalance(
    tokenContractId: string,
    ownerAddress: string = this.accountContractId,
  ): Promise<bigint> {
    const retval = await this.simulateReadOnly(tokenContractId, "balance", [
      new Address(ownerAddress).toScVal(),
    ]);
    return asBigInt(scValToNative(retval), "balance");
  }

  async getSnapshot(
    tokenContractId?: string,
  ): Promise<OrbitGuardAccountSnapshot> {
    const [config, policy, spendState, allowlist, guardianNonce, latestLedger] =
      await Promise.all([
        this.getConfig(),
        this.getPolicy(),
        this.getSpendState(),
        this.getAllowlist(),
        this.getGuardianNonce(),
        this.rpcServer.getLatestLedger(),
      ]);

    const effectiveToken = tokenContractId ?? config.token;
    const tokenBalanceStroops = effectiveToken
      ? await this.getTokenBalance(effectiveToken, this.accountContractId)
      : null;

    return {
      accountContractId: this.accountContractId,
      accountLinks: formatContractLinks(this.accountContractId, this.network),
      guardianContractId: config.guardian,
      guardianLinks: formatContractLinks(config.guardian, this.network),
      config,
      policy,
      spendState,
      allowlist,
      guardianNonce,
      tokenBalanceStroops,
      ledgerSequence: latestLedger.sequence,
      ledgerTimestamp: parseLedgerCloseTimeSeconds(latestLedger.closeTime),
    };
  }

  // ---------------------------------------------------------------------------
  // AI Agent Policy-Enforced SAC Transfer Building & Execution
  // ---------------------------------------------------------------------------

  /**
   * Builds and signs an Ed25519 agent-authorized SAC `transfer(account, recipient, amount)`
   * transaction that invokes `OrbitGuardAccount.__check_auth` on-chain.
   *
   * Two-step Protocol 30 flow:
   * 1) Recording simulation captures the exact Soroban auth entry (`nonce`, invocation tree).
   * 2) Signs the auth entry with `AccountSignature::Agent(ed25519_sig)` (upgrading to CAP-71
   *    `AddressV2` by default so `address` is bound in `SorobanAuthorizationWithAddress`),
   *    attaches it to the operation, and runs enforcing simulation to verify on-chain policy
   *    rules and capture the exact footprint & resource fee.
   */
  async buildSignedAgentTransferTx(
    options: BuildAgentTransferOptions,
  ): Promise<BuiltAgentTransferTx> {
    const {
      feePayerAddress,
      agentKeypair,
      tokenContractId,
      recipient,
      amountStroops,
      signatureValidLedgers = 60,
      useAddressV2 = true,
      timeoutSeconds = 180,
      maxTime,
      enforceSimulation = true,
    } = options;

    const isPlaceholder = feePayerAddress === SIMULATION_PLACEHOLDER_ACCOUNT;
    const sourceAccount = isPlaceholder
      ? new Account(SIMULATION_PLACEHOLDER_ACCOUNT, "0")
      : await this.rpcServer.getAccount(feePayerAddress);
    const originalSeq = sourceAccount.sequenceNumber();

    const transferArgs: xdr.ScVal[] = [
      new Address(this.accountContractId).toScVal(),
      new Address(recipient).toScVal(),
      nativeToScVal(amountStroops, { type: "i128" }),
    ];

    const buildTransferTx = (
      account: Account,
      authEntries?: xdr.SorobanAuthorizationEntry[],
    ): Transaction => {
      const op = Operation.invokeContractFunction({
        contract: tokenContractId,
        function: "transfer",
        args: transferArgs,
        ...(authEntries ? { auth: authEntries } : {}),
      });
      const builder = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      }).addOperation(op);

      if (maxTime !== undefined) {
        builder.setTimebounds(0, maxTime);
      } else {
        builder.setTimeout(timeoutSeconds);
      }
      return builder.build();
    };

    // Step 1: Record required auth entries from Soroban RPC
    const recordTx = buildTransferTx(
      new Account(feePayerAddress, originalSeq),
    );
    const recordSim = await this.rpcServer.simulateTransaction(
      recordTx,
      undefined,
      "record",
      useAddressV2,
    );
    if (rpc.Api.isSimulationError(recordSim)) {
      throw new OrbitGuardPolicyError(
        parseContractError(recordSim.error, {
          scope: "account",
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
          tokenContractId,
          diagnosticEvents: recordSim.events,
        }),
      );
    }
    const recordedAuth = recordSim.result?.auth ?? [];
    if (recordedAuth.length === 0) {
      throw new Error(
        `Simulation for SAC transfer from ${this.accountContractId} produced no Soroban authorization entries`,
      );
    }

    const validUntilLedgerSeq = recordSim.latestLedger + signatureValidLedgers;

    // Step 2: Sign our custom-account auth entry with Ed25519 `AccountSignature::Agent`
    let signedAccountEntry: xdr.SorobanAuthorizationEntry | undefined;
    const signedAuthEntries: xdr.SorobanAuthorizationEntry[] = [];

    for (const entry of recordedAuth) {
      if (
        entry.credentials.type === "sorobanCredentialsAddress" ||
        entry.credentials.type === "sorobanCredentialsAddressV2"
      ) {
        const addrCred =
          entry.credentials.type === "sorobanCredentialsAddress"
            ? entry.credentials.address
            : entry.credentials.addressV2;
        const entryAddr = Address.fromScAddress(addrCred.address).toString();
        if (entryAddr === this.accountContractId) {
          const signed = await signAgentAuthEntry({
            entry,
            agentKeypair,
            validUntilLedgerSeq,
            networkPassphrase: this.networkPassphrase,
            useAddressV2,
          });
          signedAccountEntry = signed;
          signedAuthEntries.push(signed);
          continue;
        }
      }
      signedAuthEntries.push(entry);
    }

    if (!signedAccountEntry) {
      throw new Error(
        `Recorded auth entries did not contain an entry for OrbitGuardAccount ${this.accountContractId}`,
      );
    }

    const txWithSignedAuth = buildTransferTx(
      new Account(feePayerAddress, originalSeq),
      signedAuthEntries,
    );

    if (!enforceSimulation) {
      return {
        transaction: txWithSignedAuth,
        authEntry: signedAccountEntry,
        validUntilLedgerSeq,
        simulationEventsCount: 0,
      };
    }

    // Step 3: Enforce-mode simulation executes OrbitGuardAccount.__check_auth on-chain!
    const enforceSim = await this.rpcServer.simulateTransaction(
      txWithSignedAuth,
      undefined,
      "enforce",
    );
    if (rpc.Api.isSimulationError(enforceSim)) {
      throw new OrbitGuardPolicyError(
        parseContractError(enforceSim.error, {
          scope: "account",
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
          tokenContractId,
          diagnosticEvents: enforceSim.events,
        }),
      );
    }

    const assembled = rpc
      .assembleTransaction(txWithSignedAuth, enforceSim)
      .build();

    return {
      transaction: assembled,
      authEntry: signedAccountEntry,
      validUntilLedgerSeq,
      simulationEventsCount: enforceSim.events?.length ?? 0,
    };
  }

  /**
   * Builds, signs (Ed25519 Agent auth entry + fee-payer envelope), broadcasts, and confirms
   * a policy-enforced SAC transfer on Stellar.
   */
  async executeAgentTransfer(
    options: ExecuteAgentTransferOptions,
  ): Promise<SubmittedTxResult> {
    const built = await this.buildSignedAgentTransferTx({
      ...options,
      feePayerAddress: options.feePayerKeypair.publicKey(),
      enforceSimulation: true,
    });
    built.transaction.sign(options.feePayerKeypair);

    const sent = await this.rpcServer.sendTransaction(built.transaction);
    if (sent.status !== "PENDING") {
      const rawErr = sent.errorResult
        ? JSON.stringify(sent.errorResult.toJson())
        : `sendTransaction returned status "${sent.status}"`;
      throw new OrbitGuardPolicyError(
        parseContractError(rawErr, {
          scope: "account",
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
          tokenContractId: options.tokenContractId,
        }),
      );
    }

    return pollTransaction(this.rpcServer, sent.hash, {
      network: this.network,
      errorScope: "account",
      accountContractId: this.accountContractId,
      guardianContractId: this.cachedGuardianId,
      tokenContractId: options.tokenContractId,
    });
  }

  // ---------------------------------------------------------------------------
  // Post-Quantum ML-DSA-65 Governance Methods (CAP-87)
  // ---------------------------------------------------------------------------

  private async prepareGovernanceTarget(expiresInSeconds: number = 300): Promise<{
    guardianContractId: string;
    nonce: bigint;
    expiresAt: bigint;
  }> {
    const [guardianContractId, nonce, latestLedger] = await Promise.all([
      this.getGuardianContractId(),
      this.getGuardianNonce(),
      this.rpcServer.getLatestLedger(),
    ]);
    const nowSec = parseLedgerCloseTimeSeconds(latestLedger.closeTime);
    const expiresAt = BigInt(nowSec + expiresInSeconds);
    return { guardianContractId, nonce, expiresAt };
  }

  private async submitGovernanceCall(params: {
    feePayerKeypair: Keypair;
    method: string;
    args: xdr.ScVal[];
    nonce: bigint;
    expiresAt: bigint;
    digest: Uint8Array;
  }): Promise<GovernanceTxResult> {
    const { feePayerKeypair, method, args, nonce, expiresAt, digest } = params;

    const sourceAccount = await this.rpcServer.getAccount(
      feePayerKeypair.publicKey(),
    );
    const tx = new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.accountContract().call(method, ...args))
      .setTimeout(180)
      .build();

    const sim = await this.rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new OrbitGuardPolicyError(
        parseContractError(sim.error, {
          scope: "guardian",
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
          diagnosticEvents: sim.events,
        }),
      );
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    assembled.sign(feePayerKeypair);

    const sent = await this.rpcServer.sendTransaction(assembled);
    if (sent.status !== "PENDING") {
      const rawErr = sent.errorResult
        ? JSON.stringify(sent.errorResult.toJson())
        : `sendTransaction returned status "${sent.status}"`;
      throw new OrbitGuardPolicyError(
        parseContractError(rawErr, {
          scope: "guardian",
          accountContractId: this.accountContractId,
          guardianContractId: this.cachedGuardianId,
        }),
      );
    }

    const confirmed = await pollTransaction(this.rpcServer, sent.hash, {
      network: this.network,
      errorScope: "guardian",
      accountContractId: this.accountContractId,
      guardianContractId: this.cachedGuardianId,
    });

    return {
      ...confirmed,
      nonce,
      expiresAt,
      digestHex: bytesToHex(digest),
    };
  }

  private buildGovernanceActionDigest(params: {
    action: GovernanceActionKind;
    guardianContractId: string;
    nonce: bigint;
    expiresAt: bigint;
    newAgentPublicKey?: Uint8Array;
    dailyLimit?: bigint;
    maxPerTx?: bigint;
    addMerchants?: readonly string[];
    removeMerchants?: readonly string[];
  }): Uint8Array {
    const target = {
      networkPassphrase: this.networkPassphrase,
      guardianContractId: params.guardianContractId,
      accountAddress: this.accountContractId,
      nonce: params.nonce,
      expiresAt: params.expiresAt,
    };

    switch (params.action) {
      case "freeze":
        return buildFreezeDigest(target, true);
      case "unfreeze":
        return buildFreezeDigest(target, false);
      case "rotate_agent_key": {
        if (!params.newAgentPublicKey) {
          throw new RangeError(
            'Governance action "rotate_agent_key" requires newAgentPublicKey (32 bytes).',
          );
        }
        return buildRotateAgentDigest(target, params.newAgentPublicKey);
      }
      case "update_policy": {
        if (params.dailyLimit === undefined || params.maxPerTx === undefined) {
          throw new RangeError(
            'Governance action "update_policy" requires dailyLimit and maxPerTx.',
          );
        }
        return buildUpdatePolicyDigest(target, {
          dailyLimit: params.dailyLimit,
          maxPerTx: params.maxPerTx,
          addMerchants: params.addMerchants ?? [],
          removeMerchants: params.removeMerchants ?? [],
        });
      }
    }
  }

  /**
   * Computes the exact live on-chain `nonce`, `expiresAt`, and CAP-87 canonical digest
   * for client-side (non-custodial browser/CLI) ML-DSA-65 signing. Never touches any private key.
   */
  async prepareGovernanceAction(
    options: PrepareGovernanceActionOptions,
  ): Promise<PreparedGovernanceAction> {
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);
    const actionDigest = this.buildGovernanceActionDigest({
      action: options.action,
      guardianContractId,
      nonce,
      expiresAt,
      newAgentPublicKey: options.newAgentPublicKey,
      dailyLimit: options.dailyLimit,
      maxPerTx: options.maxPerTx,
      addMerchants: options.addMerchants,
      removeMerchants: options.removeMerchants,
    });

    return {
      action: options.action,
      accountContractId: this.accountContractId,
      guardianContractId,
      networkPassphrase: this.networkPassphrase,
      fips204Context: GUARDIAN_CONTEXT,
      nonce,
      expiresAt,
      actionDigest,
      actionDigestHex: bytesToHex(actionDigest),
    };
  }

  /**
   * Submits a pre-signed (non-custodial) ML-DSA-65 governance transaction to Stellar RPC
   * acting solely as a fee-paying relayer. Never accesses or requires the guardian private key.
   */
  async submitSignedGovernanceAction(
    options: SubmitSignedGovernanceActionOptions,
  ): Promise<GovernanceTxResult> {
    if (options.signature.length !== ML_DSA_65_SIGNATURE_LEN) {
      throw new RangeError(
        `ML-DSA-65 signature must be ${ML_DSA_65_SIGNATURE_LEN} bytes, got ${options.signature.length}`,
      );
    }

    const guardianContractId = await this.getGuardianContractId();
    const digest = this.buildGovernanceActionDigest({
      action: options.action,
      guardianContractId,
      nonce: options.nonce,
      expiresAt: options.expiresAt,
      newAgentPublicKey: options.newAgentPublicKey,
      dailyLimit: options.dailyLimit,
      maxPerTx: options.maxPerTx,
      addMerchants: options.addMerchants,
      removeMerchants: options.removeMerchants,
    });

    const sigBytes = Uint8Array.from(options.signature);

    switch (options.action) {
      case "freeze":
        return this.submitGovernanceCall({
          feePayerKeypair: options.feePayerKeypair,
          method: "emergency_freeze",
          args: [
            nativeToScVal(options.nonce, { type: "u64" }),
            nativeToScVal(options.expiresAt, { type: "u64" }),
            xdr.ScVal.scvBytes(sigBytes),
          ],
          nonce: options.nonce,
          expiresAt: options.expiresAt,
          digest,
        });

      case "unfreeze":
        return this.submitGovernanceCall({
          feePayerKeypair: options.feePayerKeypair,
          method: "unfreeze",
          args: [
            nativeToScVal(options.nonce, { type: "u64" }),
            nativeToScVal(options.expiresAt, { type: "u64" }),
            xdr.ScVal.scvBytes(sigBytes),
          ],
          nonce: options.nonce,
          expiresAt: options.expiresAt,
          digest,
        });

      case "rotate_agent_key": {
        if (!options.newAgentPublicKey) {
          throw new RangeError(
            'Governance action "rotate_agent_key" requires newAgentPublicKey (32 bytes).',
          );
        }
        return this.submitGovernanceCall({
          feePayerKeypair: options.feePayerKeypair,
          method: "rotate_agent_key",
          args: [
            xdr.ScVal.scvBytes(Uint8Array.from(options.newAgentPublicKey)),
            nativeToScVal(options.nonce, { type: "u64" }),
            nativeToScVal(options.expiresAt, { type: "u64" }),
            xdr.ScVal.scvBytes(sigBytes),
          ],
          nonce: options.nonce,
          expiresAt: options.expiresAt,
          digest,
        });
      }

      case "update_policy": {
        if (options.dailyLimit === undefined || options.maxPerTx === undefined) {
          throw new RangeError(
            'Governance action "update_policy" requires dailyLimit and maxPerTx.',
          );
        }
        const addMerchants = options.addMerchants ?? [];
        const removeMerchants = options.removeMerchants ?? [];
        return this.submitGovernanceCall({
          feePayerKeypair: options.feePayerKeypair,
          method: "update_policy",
          args: [
            nativeToScVal(options.dailyLimit, { type: "i128" }),
            nativeToScVal(options.maxPerTx, { type: "i128" }),
            xdr.ScVal.scvVec(addMerchants.map((m) => new Address(m).toScVal())),
            xdr.ScVal.scvVec(
              removeMerchants.map((m) => new Address(m).toScVal()),
            ),
            nativeToScVal(options.nonce, { type: "u64" }),
            nativeToScVal(options.expiresAt, { type: "u64" }),
            xdr.ScVal.scvBytes(sigBytes),
          ],
          nonce: options.nonce,
          expiresAt: options.expiresAt,
          digest,
        });
      }
    }
  }

  /** Signs and submits an ML-DSA-65 `emergency_freeze` transaction blocking all agent spend. */
  async emergencyFreeze(
    options: GovernanceExecutionOptions,
  ): Promise<GovernanceTxResult> {
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);
    const digest = buildFreezeDigest(
      {
        networkPassphrase: this.networkPassphrase,
        guardianContractId,
        accountAddress: this.accountContractId,
        nonce,
        expiresAt,
      },
      true,
    );
    const signature = signGuardianDigest(digest, options.guardianSecretKey, {
      deterministic: options.deterministic,
    });

    return this.submitGovernanceCall({
      feePayerKeypair: options.feePayerKeypair,
      method: "emergency_freeze",
      args: [
        nativeToScVal(nonce, { type: "u64" }),
        nativeToScVal(expiresAt, { type: "u64" }),
        xdr.ScVal.scvBytes(signature),
      ],
      nonce,
      expiresAt,
      digest,
    });
  }

  /** Signs and submits an ML-DSA-65 `unfreeze` transaction restoring policy-bound agent spend. */
  async unfreeze(
    options: GovernanceExecutionOptions,
  ): Promise<GovernanceTxResult> {
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);
    const digest = buildFreezeDigest(
      {
        networkPassphrase: this.networkPassphrase,
        guardianContractId,
        accountAddress: this.accountContractId,
        nonce,
        expiresAt,
      },
      false,
    );
    const signature = signGuardianDigest(digest, options.guardianSecretKey, {
      deterministic: options.deterministic,
    });

    return this.submitGovernanceCall({
      feePayerKeypair: options.feePayerKeypair,
      method: "unfreeze",
      args: [
        nativeToScVal(nonce, { type: "u64" }),
        nativeToScVal(expiresAt, { type: "u64" }),
        xdr.ScVal.scvBytes(signature),
      ],
      nonce,
      expiresAt,
      digest,
    });
  }

  /** Signs and submits an ML-DSA-65 `rotate_agent_key` transaction revoking the old Ed25519 key. */
  async rotateAgentKey(
    options: GovernanceExecutionOptions & { newAgentPublicKey: Uint8Array },
  ): Promise<GovernanceTxResult> {
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);
    const digest = buildRotateAgentDigest(
      {
        networkPassphrase: this.networkPassphrase,
        guardianContractId,
        accountAddress: this.accountContractId,
        nonce,
        expiresAt,
      },
      options.newAgentPublicKey,
    );
    const signature = signGuardianDigest(digest, options.guardianSecretKey, {
      deterministic: options.deterministic,
    });

    return this.submitGovernanceCall({
      feePayerKeypair: options.feePayerKeypair,
      method: "rotate_agent_key",
      args: [
        xdr.ScVal.scvBytes(Uint8Array.from(options.newAgentPublicKey)),
        nativeToScVal(nonce, { type: "u64" }),
        nativeToScVal(expiresAt, { type: "u64" }),
        xdr.ScVal.scvBytes(signature),
      ],
      nonce,
      expiresAt,
      digest,
    });
  }

  /** Signs and submits an ML-DSA-65 `update_policy` transaction updating caps & allowlist. */
  async updatePolicy(
    options: GovernanceExecutionOptions & {
      dailyLimit: bigint;
      maxPerTx: bigint;
      addMerchants?: readonly string[];
      removeMerchants?: readonly string[];
    },
  ): Promise<GovernanceTxResult> {
    const addMerchants = options.addMerchants ?? [];
    const removeMerchants = options.removeMerchants ?? [];
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);

    const digest = buildUpdatePolicyDigest(
      {
        networkPassphrase: this.networkPassphrase,
        guardianContractId,
        accountAddress: this.accountContractId,
        nonce,
        expiresAt,
      },
      {
        dailyLimit: options.dailyLimit,
        maxPerTx: options.maxPerTx,
        addMerchants,
        removeMerchants,
      },
    );
    const signature = signGuardianDigest(digest, options.guardianSecretKey, {
      deterministic: options.deterministic,
    });

    return this.submitGovernanceCall({
      feePayerKeypair: options.feePayerKeypair,
      method: "update_policy",
      args: [
        nativeToScVal(options.dailyLimit, { type: "i128" }),
        nativeToScVal(options.maxPerTx, { type: "i128" }),
        xdr.ScVal.scvVec(addMerchants.map((m) => new Address(m).toScVal())),
        xdr.ScVal.scvVec(removeMerchants.map((m) => new Address(m).toScVal())),
        nativeToScVal(nonce, { type: "u64" }),
        nativeToScVal(expiresAt, { type: "u64" }),
        xdr.ScVal.scvBytes(signature),
      ],
      nonce,
      expiresAt,
      digest,
    });
  }

  /** Signs and submits an ML-DSA-65 `set_delegate_agent` transaction. */
  async setDelegateAgent(
    options: GovernanceExecutionOptions & { delegateAgent: string | null },
  ): Promise<GovernanceTxResult> {
    const { guardianContractId, nonce, expiresAt } =
      await this.prepareGovernanceTarget(options.expiresInSeconds);
    const digest = buildSetDelegateDigest(
      {
        networkPassphrase: this.networkPassphrase,
        guardianContractId,
        accountAddress: this.accountContractId,
        nonce,
        expiresAt,
      },
      options.delegateAgent,
    );
    const signature = signGuardianDigest(digest, options.guardianSecretKey, {
      deterministic: options.deterministic,
    });

    return this.submitGovernanceCall({
      feePayerKeypair: options.feePayerKeypair,
      method: "set_delegate_agent",
      args: [
        options.delegateAgent
          ? new Address(options.delegateAgent).toScVal()
          : xdr.ScVal.scvVoid(),
        nativeToScVal(nonce, { type: "u64" }),
        nativeToScVal(expiresAt, { type: "u64" }),
        xdr.ScVal.scvBytes(signature),
      ],
      nonce,
      expiresAt,
      digest,
    });
  }
}

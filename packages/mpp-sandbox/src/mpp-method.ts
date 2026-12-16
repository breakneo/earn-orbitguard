import {
  Account,
  Address,
  BASE_FEE,
  FeeBumpTransaction,
  type Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { fromBaseUnits, toBaseUnits } from "@stellar/mpp";
import { charge as stellarChargeMethod } from "@stellar/mpp/charge";
import { Credential, Method, Receipt, type Store } from "mppx";
import {
  type OrbitGuardClient,
  OrbitGuardPolicyError,
  SIMULATION_PLACEHOLDER_ACCOUNT,
  TESTNET_NETWORK_PASSPHRASE,
  TESTNET_RPC_URL,
  parseContractError,
  pollTransaction,
  type StellarNetworkName,
} from "@orbitguard/sdk";

const LOG_PREFIX = "[orbitguard:mpp]";
const STORE_PREFIX = "orbitguard:stellar:charge";
const STELLAR_DECIMALS = 7;

export type StellarCaip2Network = "stellar:testnet" | "stellar:pubnet";

export interface ParsedSacTransfer {
  contractId: string;
  from: string;
  to: string;
  amount: bigint;
  authEntries: readonly xdr.SorobanAuthorizationEntry[];
  operation: xdr.Operation;
}

export interface MppSettlementResult {
  txHash: string;
  ledger: number;
  createdAt: number;
  from: string;
  recipient: string;
  currency: string;
  amountStroops: bigint;
  sponsored: boolean;
}

export interface MppSettlementAdapter {
  settlePullTransaction(params: {
    tx: Transaction;
    rawEnvelope: xdr.TransactionEnvelope;
    parsedTransfer: ParsedSacTransfer;
    expectedCurrency: string;
    expectedRecipient: string;
    expectedAmount: bigint;
    expectedFrom: string;
    feePayer?: Keypair;
    networkPassphrase: string;
    network: StellarNetworkName;
    rpcServer: rpc.Server;
  }): Promise<MppSettlementResult>;
}

/**
 * Extracts a Stellar G-address or Soroban C-address from an MPP CAIP-10 `did:pkh` source string.
 * Unlike `@stellar/mpp@0.7.1`'s default helper (which only accepts classic G-addresses),
 * this supports both `C...` Soroban custom accounts (e.g. `OrbitGuardAccount`) and `G...` accounts.
 */
export function addressFromDidPkh(source: string | undefined): string {
  if (!source) {
    throw new Error(`${LOG_PREFIX} Missing credential source DID.`);
  }
  const match = source.match(/^did:pkh:stellar:(testnet|pubnet):([CG][A-Z2-7]{55})$/);
  const address = match?.[2];
  if (
    !address ||
    (!StrKey.isValidContract(address) && !StrKey.isValidEd25519PublicKey(address))
  ) {
    throw new Error(
      `${LOG_PREFIX} Invalid Stellar DID source "${source}": expected did:pkh:stellar:<network>:<C...|G...>.`,
    );
  }
  return address;
}

/**
 * Parses and validates that a Stellar SDK v17 `Transaction` contains exactly one
 * Soroban `invokeContract` operation calling SEP-41/SAC `transfer(from, to, amount)`.
 */
export function parseSacTransferTransaction(tx: Transaction): ParsedSacTransfer {
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx") {
    throw new Error(
      `${LOG_PREFIX} Expected TransactionV1 envelope, got "${envelope.type}".`,
    );
  }
  const ops = envelope.v1.tx.operations;
  if (ops.length !== 1) {
    throw new Error(
      `${LOG_PREFIX} Transaction must contain exactly 1 operation, got ${ops.length}.`,
    );
  }
  const op = ops[0]!;
  if (op.body.type !== "invokeHostFunction") {
    throw new Error(
      `${LOG_PREFIX} Expected invokeHostFunction operation, got "${op.body.type}".`,
    );
  }
  const invokeOp = op.body.invokeHostFunctionOp;
  if (invokeOp.hostFunction.type !== "hostFunctionTypeInvokeContract") {
    throw new Error(
      `${LOG_PREFIX} Expected invokeContract host function, got "${invokeOp.hostFunction.type}".`,
    );
  }
  const invokeArgs = invokeOp.hostFunction.invokeContract;
  const contractId = Address.fromScAddress(invokeArgs.contractAddress).toString();
  const fnName = invokeArgs.functionName.toString();
  if (fnName !== "transfer") {
    throw new Error(
      `${LOG_PREFIX} Expected SAC function "transfer", got "${fnName}".`,
    );
  }
  if (invokeArgs.args.length !== 3) {
    throw new Error(
      `${LOG_PREFIX} Expected 3 arguments to transfer(from, to, amount), got ${invokeArgs.args.length}.`,
    );
  }

  const from = Address.fromScVal(invokeArgs.args[0]!).toString();
  const to = Address.fromScVal(invokeArgs.args[1]!).toString();
  const rawAmount = scValToNative(invokeArgs.args[2]!);
  const amount =
    typeof rawAmount === "bigint" ? rawAmount : BigInt(String(rawAmount));

  return {
    contractId,
    from,
    to,
    amount,
    authEntries: invokeOp.auth,
    operation: op,
  };
}

/**
 * Verifies that Soroban enforce-mode simulation emitted a matching SAC `transfer` event
 * for `(currency, from, recipient, amount)`.
 */
export function verifyTransferEventInSimulation(
  events: readonly xdr.DiagnosticEvent[] | undefined,
  expected: {
    currency: string;
    from: string;
    recipient: string;
    amount: bigint;
  },
): boolean {
  if (!events || events.length === 0) {
    return false;
  }

  for (const diag of events) {
    if (!diag.inSuccessfulContractCall) continue;
    const contractEvent = diag.event;
    if (contractEvent.type.name !== "contract") continue;
    if (!contractEvent.contractId) continue;

    const eventContractId = StrKey.encodeContract(
      Buffer.from(contractEvent.contractId.value),
    );
    if (eventContractId !== expected.currency) continue;
    if (contractEvent.body.type !== "v0") continue;

    const v0 = contractEvent.body.v0;
    const topics = v0.topics.map((topic) => scValToNative(topic));
    if (topics.length < 3 || topics[0] !== "transfer") continue;

    const eventFrom = String(topics[1]);
    const eventTo = String(topics[2]);
    if (eventFrom !== expected.from || eventTo !== expected.recipient) continue;

    const dataNative = scValToNative(v0.data);
    let eventAmount: bigint | null = null;
    if (typeof dataNative === "bigint" || typeof dataNative === "number") {
      eventAmount = BigInt(dataNative);
    } else if (
      typeof dataNative === "object" &&
      dataNative !== null &&
      "amount" in dataNative
    ) {
      eventAmount = BigInt(String((dataNative as { amount: unknown }).amount));
    }

    if (eventAmount === expected.amount) {
      return true;
    }
  }

  return false;
}

/**
 * Default live Stellar Protocol 30 settlement adapter supporting BOTH:
 * - Unsponsored pull transactions signed by the client's fee payer + `OrbitGuardAccount` auth entry
 * - Server-sponsored pull transactions (all-zeros placeholder source) rebuilt with the server's `feePayer`
 */
export const liveStellarSettlementAdapter: MppSettlementAdapter = {
  async settlePullTransaction(params): Promise<MppSettlementResult> {
    const {
      tx,
      parsedTransfer,
      expectedCurrency,
      expectedRecipient,
      expectedAmount,
      expectedFrom,
      feePayer,
      networkPassphrase,
      network,
      rpcServer,
    } = params;

    let txToBroadcast: Transaction = tx;
    let sponsored = false;

    if (tx.source === SIMULATION_PLACEHOLDER_ACCOUNT) {
      if (!feePayer) {
        throw new Error(
          `${LOG_PREFIX} Sponsored transaction received but server has no feePayer configured.`,
        );
      }
      sponsored = true;
      const serverAccount = await rpcServer.getAccount(feePayer.publicKey());
      const originalSeq = serverAccount.sequenceNumber();
      const simBuilder = new TransactionBuilder(
        new Account(feePayer.publicKey(), originalSeq),
        {
          fee: BASE_FEE,
          networkPassphrase,
          ...(tx.timeBounds ? { timebounds: tx.timeBounds } : {}),
        },
      ).addOperation(parsedTransfer.operation);
      if (!tx.timeBounds) {
        simBuilder.setTimeout(120);
      }
      const rebuiltForSim = simBuilder.build();

      // Enforce-mode simulation genuinely executes OrbitGuardAccount.__check_auth on Soroban!
      const sim = await rpcServer.simulateTransaction(
        rebuiltForSim,
        undefined,
        "enforce",
      );
      if (rpc.Api.isSimulationError(sim)) {
        throw new OrbitGuardPolicyError(
          parseContractError(sim.error, {
            scope: "account",
            accountContractId: expectedFrom,
            tokenContractId: expectedCurrency,
            diagnosticEvents: sim.events,
          }),
        );
      }
      if (
        !verifyTransferEventInSimulation(sim.events, {
          currency: expectedCurrency,
          from: expectedFrom,
          recipient: expectedRecipient,
          amount: expectedAmount,
        })
      ) {
        throw new Error(
          `${LOG_PREFIX} Simulation did not emit expected SAC transfer event.`,
        );
      }

      const assembled = rpc.assembleTransaction(rebuiltForSim, sim).build();
      assembled.sign(feePayer);
      txToBroadcast = assembled;
    } else {
      // Unsponsored path: verify enforce-mode simulation before broadcasting
      const sim = await rpcServer.simulateTransaction(tx, undefined, "enforce");
      if (rpc.Api.isSimulationError(sim)) {
        throw new OrbitGuardPolicyError(
          parseContractError(sim.error, {
            scope: "account",
            accountContractId: expectedFrom,
            tokenContractId: expectedCurrency,
            diagnosticEvents: sim.events,
          }),
        );
      }
      if (
        !verifyTransferEventInSimulation(sim.events, {
          currency: expectedCurrency,
          from: expectedFrom,
          recipient: expectedRecipient,
          amount: expectedAmount,
        })
      ) {
        throw new Error(
          `${LOG_PREFIX} Simulation did not emit expected SAC transfer event.`,
        );
      }
    }

    const sent = await rpcServer.sendTransaction(txToBroadcast);
    if (sent.status !== "PENDING") {
      const rawErr = sent.errorResult
        ? JSON.stringify(sent.errorResult.toJson())
        : `sendTransaction returned "${sent.status}"`;
      throw new OrbitGuardPolicyError(
        parseContractError(rawErr, {
          scope: "account",
          accountContractId: expectedFrom,
          tokenContractId: expectedCurrency,
        }),
      );
    }

    const confirmed = await pollTransaction(rpcServer, sent.hash, {
      network,
      errorScope: "account",
      accountContractId: expectedFrom,
      tokenContractId: expectedCurrency,
    });

    return {
      txHash: confirmed.txHash,
      ledger: confirmed.ledger,
      createdAt: confirmed.createdAt,
      from: expectedFrom,
      recipient: expectedRecipient,
      currency: expectedCurrency,
      amountStroops: expectedAmount,
      sponsored,
    };
  },
};

export interface OrbitGuardChargeServerOptions {
  currency: string;
  recipient: string;
  store: Store.AtomicStore;
  network?: StellarCaip2Network;
  rpcUrl?: string;
  networkPassphrase?: string;
  feePayer?: Keypair;
  decimals?: number;
  settlementAdapter?: MppSettlementAdapter;
  onSettled?: (settlement: MppSettlementResult, challengeId: string) => void;
  onPolicyRejected?: (error: OrbitGuardPolicyError, challengeId: string) => void;
}

/**
 * Protocol 30 / Soroban Custom-Account MPP `stellar:charge` server method.
 *
 * Uses the official `@stellar/mpp/charge` wire schema (`Method.from` with `method="stellar"`,
 * `intent="charge"`) and `mppx` `Method.toServer`, upgraded to `@stellar/stellar-sdk@17.5.0`
 * and extending payer verification to Soroban custom accounts (`C...` such as `OrbitGuardAccount`).
 */
export function orbitguardStellarChargeServer(
  options: OrbitGuardChargeServerOptions,
) {
  const {
    currency,
    recipient,
    store,
    network = "stellar:testnet",
    rpcUrl = TESTNET_RPC_URL,
    networkPassphrase = TESTNET_NETWORK_PASSPHRASE,
    feePayer,
    decimals = STELLAR_DECIMALS,
    settlementAdapter = liveStellarSettlementAdapter,
    onSettled,
    onPolicyRejected,
  } = options;

  const stellarNet: StellarNetworkName =
    network === "stellar:pubnet" ? "public" : "testnet";
  const rpcServer = new rpc.Server(rpcUrl);

  return Method.toServer(stellarChargeMethod, {
    defaults: { currency, recipient },
    request({ request }) {
      return {
        ...request,
        amount: toBaseUnits(request.amount, decimals),
        methodDetails: {
          network,
          ...(feePayer ? { feePayer: true } : {}),
          credentialTypes: ["transaction"],
        },
      };
    },
    async verify({ credential }) {
      const { challenge, payload, source } = credential;
      const challengeKey = `${STORE_PREFIX}:challenge:${challenge.id}`;
      const claimed = await store.update(challengeKey, (current) =>
        current
          ? { op: "noop", result: "replay" as const }
          : {
              op: "set",
              value: { state: "pending", claimedAt: new Date().toISOString() },
              result: "claimed" as const,
            },
      );
      if (claimed === "replay") {
        throw new Error(`${LOG_PREFIX} Challenge already redeemed (replay).`);
      }

      let hashKey: string | undefined;
      let hashClaimed = false;
      let settled = false;

      try {
        if (payload.type !== "transaction") {
          throw new Error(
            `${LOG_PREFIX} Only pull-mode "transaction" credentials are accepted for OrbitGuard smart-account enforcement (got "${payload.type}").`,
          );
        }

        const expectedCurrency = challenge.request.currency;
        const expectedRecipient = challenge.request.recipient;
        const expectedAmount = BigInt(challenge.request.amount);
        const expectedFrom = addressFromDidPkh(source);

        const rawEnvelope = xdr.TransactionEnvelope.fromXdr(
          payload.transaction,
          "base64",
        );
        const tx =
          rawEnvelope.type === "envelopeTypeTxFeeBump"
            ? new FeeBumpTransaction(rawEnvelope, networkPassphrase)
                .innerTransaction
            : new Transaction(rawEnvelope, networkPassphrase);

        const parsedTransfer = parseSacTransferTransaction(tx);
        if (parsedTransfer.contractId !== expectedCurrency) {
          throw new Error(
            `${LOG_PREFIX} Transfer token mismatch: expected ${expectedCurrency}, got ${parsedTransfer.contractId}.`,
          );
        }
        if (parsedTransfer.from !== expectedFrom) {
          throw new Error(
            `${LOG_PREFIX} Transfer sender mismatch: credential source ${expectedFrom} !== transfer from ${parsedTransfer.from}.`,
          );
        }
        if (parsedTransfer.to !== expectedRecipient) {
          throw new Error(
            `${LOG_PREFIX} Transfer recipient mismatch: expected ${expectedRecipient}, got ${parsedTransfer.to}.`,
          );
        }
        if (parsedTransfer.amount !== expectedAmount) {
          throw new Error(
            `${LOG_PREFIX} Transfer amount mismatch: expected ${expectedAmount}, got ${parsedTransfer.amount}.`,
          );
        }

        const innerHash = Buffer.from(tx.hash()).toString("hex");
        hashKey = `${STORE_PREFIX}:hash:${innerHash}`;
        const hashClaim = await store.update(hashKey, (current) =>
          current
            ? { op: "noop", result: "replay" as const }
            : {
                op: "set",
                value: { state: "pending", claimedAt: new Date().toISOString() },
                result: "claimed" as const,
              },
        );
        if (hashClaim === "replay") {
          throw new Error(
            `${LOG_PREFIX} Transaction ${innerHash} already redeemed.`,
          );
        }
        hashClaimed = true;

        const settlement = await settlementAdapter.settlePullTransaction({
          tx,
          rawEnvelope,
          parsedTransfer,
          expectedCurrency,
          expectedRecipient,
          expectedAmount,
          expectedFrom,
          feePayer,
          networkPassphrase,
          network: stellarNet,
          rpcServer,
        });

        settled = true;
        await store.put(challengeKey, {
          state: "settled",
          txHash: settlement.txHash,
          settledAt: new Date().toISOString(),
        });
        await store.put(hashKey, {
          state: "used",
          txHash: settlement.txHash,
          usedAt: new Date().toISOString(),
        });
        onSettled?.(settlement, challenge.id);

        return Receipt.from({
          method: "stellar",
          reference: settlement.txHash,
          status: "success",
          timestamp: new Date().toISOString(),
          ...(challenge.request.externalId
            ? { externalId: challenge.request.externalId }
            : {}),
        });
      } catch (err) {
        if (!settled) {
          await store.delete(challengeKey);
          if (hashClaimed && hashKey) {
            await store.delete(hashKey);
          }
        }
        if (err instanceof OrbitGuardPolicyError) {
          onPolicyRejected?.(err, challenge.id);
        }
        throw err;
      }
    },
  });
}

export interface OrbitGuardChargeClientProgressEvent {
  type: "challenge" | "signing" | "signed";
  recipient?: string;
  amountXlm?: string;
  amountStroops?: bigint;
  currency?: string;
  sponsored?: boolean;
}

export interface OrbitGuardChargeClientOptions {
  orbitGuardClient: OrbitGuardClient;
  /** Ed25519 AI agent keypair (or dynamic getter so key rotation updates seamlessly). */
  getAgentKeypair: () => Keypair;
  /** Optional fee-payer keypair for unsponsored pull mode. */
  feePayerKeypair?: Keypair;
  /** Use CAP-71 AddressV2 credentials (default: true). */
  useAddressV2?: boolean;
  /**
   * Enforce on-chain simulation client-side before sending the credential (default: true).
   * Setting `false` lets a test/demo submit an invalid auth entry to prove the server/network
   * also enforces `OrbitGuardAccount.__check_auth` on-chain.
   */
  enforceSimulation?: boolean;
  decimals?: number;
  onProgress?: (event: OrbitGuardChargeClientProgressEvent) => void;
  /** Optional custom builder for deterministic offline Vitest tests. */
  buildTransactionOverride?: (params: {
    currency: string;
    recipient: string;
    amountStroops: bigint;
    sponsored: boolean;
    maxTime?: number;
  }) => Promise<string>;
}

/**
 * Protocol 30 / Soroban Custom-Account MPP `stellar:charge` client method.
 *
 * Automatically handles HTTP `402 Payment Required` challenges by signing a real
 * `OrbitGuardAccount` CAP-71 `AddressV2` SAC transfer auth entry and retrying with
 * `Authorization: Payment ...`.
 */
export function orbitguardStellarChargeClient(
  options: OrbitGuardChargeClientOptions,
) {
  const {
    orbitGuardClient,
    getAgentKeypair,
    feePayerKeypair,
    useAddressV2 = true,
    enforceSimulation = true,
    decimals = STELLAR_DECIMALS,
    onProgress,
    buildTransactionOverride,
  } = options;

  return Method.toClient(stellarChargeMethod, {
    async createCredential({ challenge }) {
      const { amount, currency, recipient, methodDetails } = challenge.request;
      const network = methodDetails?.network ?? "stellar:testnet";
      const amountStroops = BigInt(amount);
      const isSponsored = methodDetails?.feePayer === true;

      onProgress?.({
        type: "challenge",
        recipient,
        amountXlm: fromBaseUnits(amount, decimals),
        amountStroops,
        currency,
        sponsored: isSponsored,
      });

      const expiresTs = challenge.expires
        ? Math.floor(new Date(challenge.expires).getTime() / 1000)
        : undefined;

      onProgress?.({ type: "signing", recipient, amountStroops, currency });

      let txXdrBase64: string;
      if (buildTransactionOverride) {
        txXdrBase64 = await buildTransactionOverride({
          currency,
          recipient,
          amountStroops,
          sponsored: isSponsored,
          maxTime: expiresTs,
        });
      } else if (isSponsored) {
        const built = await orbitGuardClient.buildSignedAgentTransferTx({
          feePayerAddress: SIMULATION_PLACEHOLDER_ACCOUNT,
          agentKeypair: getAgentKeypair(),
          tokenContractId: currency,
          recipient,
          amountStroops,
          useAddressV2,
          maxTime: expiresTs,
          enforceSimulation,
        });
        txXdrBase64 = built.transaction.toXDR();
      } else {
        if (!feePayerKeypair) {
          throw new Error(
            `${LOG_PREFIX} Unsponsored MPP charge requires feePayerKeypair on client.`,
          );
        }
        const built = await orbitGuardClient.buildSignedAgentTransferTx({
          feePayerAddress: feePayerKeypair.publicKey(),
          agentKeypair: getAgentKeypair(),
          tokenContractId: currency,
          recipient,
          amountStroops,
          useAddressV2,
          maxTime: expiresTs,
          enforceSimulation,
        });
        built.transaction.sign(feePayerKeypair);
        txXdrBase64 = built.transaction.toXDR();
      }

      onProgress?.({ type: "signed", recipient, amountStroops, currency });

      const source = `did:pkh:${network}:${orbitGuardClient.accountContractId}`;
      return Credential.serialize({
        challenge,
        payload: {
          type: "transaction",
          transaction: txXdrBase64,
        },
        source,
      });
    },
  });
}

export { stellarChargeMethod, toBaseUnits, fromBaseUnits };

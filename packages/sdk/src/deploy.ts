import { randomBytes } from "node:crypto";
import {
  Address,
  BASE_FEE,
  Contract,
  type Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ML_DSA_65_PUBLIC_KEY_LEN,
  TESTNET_DEPLOYMENTS,
  TESTNET_FRIENDBOT_URL,
  type StellarNetworkName,
} from "./constants.js";
import { OrbitGuardPolicyError, parseContractError } from "./errors.js";
import { type ExplorerLinks, formatContractLinks, formatTxLinks, hexToBytes } from "./links.js";

export interface SubmittedTxResult {
  txHash: string;
  ledger: number;
  createdAt: number;
  returnValue?: xdr.ScVal;
  links: ExplorerLinks;
}

export interface DeployedContractResult extends SubmittedTxResult {
  contractId: string;
  contractLinks: ExplorerLinks;
}

export interface PollTransactionOptions {
  maxAttempts?: number;
  delayMs?: number;
  network?: StellarNetworkName;
  errorScope?: "account" | "guardian";
  accountContractId?: string;
  guardianContractId?: string;
  tokenContractId?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls Soroban RPC `getTransaction` until confirmed `SUCCESS` or `FAILED`. */
export async function pollTransaction(
  rpcServer: rpc.Server,
  txHash: string,
  options: PollTransactionOptions = {},
): Promise<SubmittedTxResult> {
  const {
    maxAttempts = 40,
    delayMs = 1500,
    network = "testnet",
    errorScope = "account",
    accountContractId,
    guardianContractId,
    tokenContractId,
  } = options;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await rpcServer.getTransaction(txHash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        txHash,
        ledger: res.ledger,
        createdAt: res.createdAt,
        returnValue: res.returnValue,
        links: formatTxLinks(txHash, network),
      };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      const diag =
        res.diagnosticEventsXdr
          ?.map((event) => JSON.stringify(event.toJson()))
          .join(" ") ?? `Transaction ${txHash} failed on-chain`;
      throw new OrbitGuardPolicyError(
        parseContractError(diag, {
          scope: errorScope,
          accountContractId,
          guardianContractId,
          tokenContractId,
          diagnosticEvents: res.diagnosticEventsXdr,
        }),
      );
    }
    await sleep(delayMs);
  }

  throw new Error(
    `Timed out waiting for Stellar transaction ${txHash} confirmation after ${maxAttempts} attempts`,
  );
}

/**
 * Funds a Stellar Testnet G-address via Friendbot (idempotent if already funded,
 * with automatic retry for transient TLS/rate-limit resets).
 */
export async function fundTestnetAccountViaFriendbot(
  publicKey: string,
  friendbotUrl: string = TESTNET_FRIENDBOT_URL,
  maxAttempts = 5,
): Promise<{ publicKey: string; alreadyFunded: boolean }> {
  const url = `${friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return { publicKey, alreadyFunded: false };
      }
      const body = await response.text();
      if (response.status === 400 && /createAccountAlreadyExist/i.test(body)) {
        return { publicKey, alreadyFunded: true };
      }
      lastError = new Error(
        `Friendbot failed for ${publicKey} (HTTP ${response.status}): ${body}`,
      );
    } catch (err) {
      lastError = err;
    }

    if (attempt < maxAttempts) {
      await sleep(attempt * 1500);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Friendbot failed for ${publicKey}: ${String(lastError)}`);
}

async function prepareSignAndSubmitOp(params: {
  rpcServer: rpc.Server;
  networkPassphrase: string;
  network?: StellarNetworkName;
  signerKeypair: Keypair;
  operation: xdr.Operation;
  errorScope?: "account" | "guardian";
}): Promise<SubmittedTxResult> {
  const {
    rpcServer,
    networkPassphrase,
    network = "testnet",
    signerKeypair,
    operation,
    errorScope = "account",
  } = params;

  const sourceAccount = await rpcServer.getAccount(signerKeypair.publicKey());
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new OrbitGuardPolicyError(
      parseContractError(sim.error, {
        scope: errorScope,
        diagnosticEvents: sim.events,
      }),
    );
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signerKeypair);

  const sent = await rpcServer.sendTransaction(prepared);
  if (sent.status !== "PENDING") {
    const rawErr =
      sent.errorResult
        ? JSON.stringify(sent.errorResult.toJson())
        : `sendTransaction returned status "${sent.status}"`;
    throw new OrbitGuardPolicyError(
      parseContractError(rawErr, { scope: errorScope }),
    );
  }

  return pollTransaction(rpcServer, sent.hash, { network, errorScope });
}

export interface DeployPqGuardianParams {
  rpcServer: rpc.Server;
  networkPassphrase: string;
  network?: StellarNetworkName;
  deployerKeypair: Keypair;
  guardianPublicKey: Uint8Array;
  wasmHashHex?: string;
  salt?: Uint8Array;
}

/**
 * Deploys a fresh `PqGuardian` instance directly from the already-uploaded
 * Protocol 30 Wasm hash on Stellar Testnet via `Operation.createCustomContract`.
 */
export async function deployPqGuardianInstance(
  params: DeployPqGuardianParams,
): Promise<DeployedContractResult> {
  const {
    rpcServer,
    networkPassphrase,
    network = "testnet",
    deployerKeypair,
    guardianPublicKey,
    wasmHashHex = TESTNET_DEPLOYMENTS.pqGuardianWasmHash,
    salt = Uint8Array.from(randomBytes(32)),
  } = params;

  if (guardianPublicKey.length !== ML_DSA_65_PUBLIC_KEY_LEN) {
    throw new RangeError(
      `ML-DSA-65 public key must be ${ML_DSA_65_PUBLIC_KEY_LEN} bytes`,
    );
  }

  const operation = Operation.createCustomContract({
    address: new Address(deployerKeypair.publicKey()),
    wasmHash: Buffer.from(hexToBytes(wasmHashHex)),
    salt: Buffer.from(salt),
    constructorArgs: [xdr.ScVal.scvBytes(Uint8Array.from(guardianPublicKey))],
  });

  const result = await prepareSignAndSubmitOp({
    rpcServer,
    networkPassphrase,
    network,
    signerKeypair: deployerKeypair,
    operation,
    errorScope: "guardian",
  });

  if (!result.returnValue) {
    throw new Error(
      `PqGuardian deploy transaction ${result.txHash} returned no contract address`,
    );
  }
  const contractId = Address.fromScVal(result.returnValue).toString();
  return {
    ...result,
    contractId,
    contractLinks: formatContractLinks(contractId, network),
  };
}

export interface DeployOrbitGuardAccountParams {
  rpcServer: rpc.Server;
  networkPassphrase: string;
  network?: StellarNetworkName;
  deployerKeypair: Keypair;
  guardianContractId: string;
  agentPublicKey: Uint8Array;
  tokenContractId: string | null;
  dailyLimit: bigint;
  maxPerTx: bigint;
  initialMerchants: readonly string[];
  wasmHashHex?: string;
  salt?: Uint8Array;
}

/**
 * Deploys a fresh `OrbitGuardAccount` instance directly from the already-uploaded
 * Protocol 30 Wasm hash on Stellar Testnet via `Operation.createCustomContract`.
 */
export async function deployOrbitGuardAccountInstance(
  params: DeployOrbitGuardAccountParams,
): Promise<DeployedContractResult> {
  const {
    rpcServer,
    networkPassphrase,
    network = "testnet",
    deployerKeypair,
    guardianContractId,
    agentPublicKey,
    tokenContractId,
    dailyLimit,
    maxPerTx,
    initialMerchants,
    wasmHashHex = TESTNET_DEPLOYMENTS.orbitGuardAccountWasmHash,
    salt = Uint8Array.from(randomBytes(32)),
  } = params;

  if (agentPublicKey.length !== 32) {
    throw new RangeError("Ed25519 agent public key must be 32 bytes");
  }

  const tokenArg = tokenContractId
    ? new Address(tokenContractId).toScVal()
    : xdr.ScVal.scvVoid();
  const merchantsArg = xdr.ScVal.scvVec(
    initialMerchants.map((m) => new Address(m).toScVal()),
  );

  const operation = Operation.createCustomContract({
    address: new Address(deployerKeypair.publicKey()),
    wasmHash: Buffer.from(hexToBytes(wasmHashHex)),
    salt: Buffer.from(salt),
    constructorArgs: [
      new Address(guardianContractId).toScVal(),
      xdr.ScVal.scvBytes(Uint8Array.from(agentPublicKey)),
      tokenArg,
      nativeToScVal(dailyLimit, { type: "i128" }),
      nativeToScVal(maxPerTx, { type: "i128" }),
      merchantsArg,
    ],
  });

  const result = await prepareSignAndSubmitOp({
    rpcServer,
    networkPassphrase,
    network,
    signerKeypair: deployerKeypair,
    operation,
    errorScope: "account",
  });

  if (!result.returnValue) {
    throw new Error(
      `OrbitGuardAccount deploy transaction ${result.txHash} returned no contract address`,
    );
  }
  const contractId = Address.fromScVal(result.returnValue).toString();
  return {
    ...result,
    contractId,
    contractLinks: formatContractLinks(contractId, network),
  };
}

export interface FundAccountWithSacTokenParams {
  rpcServer: rpc.Server;
  networkPassphrase: string;
  network?: StellarNetworkName;
  senderKeypair: Keypair;
  tokenContractId: string;
  recipient: string;
  amountStroops: bigint;
}

/**
 * Transfers SAC tokens (such as native Testnet XLM SAC) from a classic G-account
 * into an `OrbitGuardAccount` contract address so the agent can execute real payments.
 */
export async function fundAccountWithSacToken(
  params: FundAccountWithSacTokenParams,
): Promise<SubmittedTxResult> {
  const {
    rpcServer,
    networkPassphrase,
    network = "testnet",
    senderKeypair,
    tokenContractId,
    recipient,
    amountStroops,
  } = params;

  const token = new Contract(tokenContractId);
  const operation = token.call(
    "transfer",
    new Address(senderKeypair.publicKey()).toScVal(),
    new Address(recipient).toScVal(),
    nativeToScVal(amountStroops, { type: "i128" }),
  );

  return prepareSignAndSubmitOp({
    rpcServer,
    networkPassphrase,
    network,
    signerKeypair: senderKeypair,
    operation,
  });
}

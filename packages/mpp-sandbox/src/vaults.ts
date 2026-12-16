import { createHash } from "node:crypto";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  ML_DSA_65_PUBLIC_KEY_LEN,
  OrbitGuardClient,
  TESTNET_DEPLOYMENTS,
  TESTNET_FRIENDBOT_URL,
  deployOrbitGuardAccountInstance,
  deployPqGuardianInstance,
  fundAccountWithSacToken,
  fundTestnetAccountViaFriendbot,
  type StellarNetworkName,
} from "@orbitguard/sdk";
import type { SandboxStateTracker } from "./activity.js";
import type {
  OrbitGuardAgentRunner,
  SerializedAccountSnapshot,
} from "./agent.js";

export type VaultCustodyMode =
  | "sandbox-demo"
  | "non-custodial"
  | "external-watch";

export interface ProvisioningTransactionRecord {
  action: string;
  txHash: string;
  ledger: number;
  stellarExpertUrl: string;
  horizonUrl?: string;
}

export interface VaultSummary {
  id: string;
  label: string;
  custodyMode: VaultCustodyMode;
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKeySha256: string | null;
  allowlistedMerchant: string;
  untrustedMerchant: string;
  canRunAgentPayments: boolean;
  canRelayerSubmitGovernance: boolean;
  hasServerGuardianKey: boolean;
  createdAt: string;
  provisioningTransactions: ProvisioningTransactionRecord[];
}

export interface ManagedVaultRecord {
  id: string;
  label: string;
  custodyMode: VaultCustodyMode;
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKeySha256: string | null;
  allowlistedMerchant: string;
  untrustedMerchant: string;
  hasServerGuardianKey: boolean;
  createdAt: string;
  client: OrbitGuardClient;
  tracker: SandboxStateTracker;
  agentRunner?: OrbitGuardAgentRunner;
  feePayerKeypair?: Keypair;
  provisioningTransactions: ProvisioningTransactionRecord[];
  /** Temporary candidate Ed25519 hot keys created during `/api/governance/prepare` for `rotate_agent_key`. */
  pendingRotatedAgentKeys: Map<string, Keypair>;
  /** Warm in-memory snapshot cache so `/api/health` and `/api/account/state` return in <20ms. */
  cachedSnapshot?: SerializedAccountSnapshot;
  /** Epoch ms timestamp when `cachedSnapshot` was last updated. */
  cachedAt?: number;
  /** Deduplicated in-flight snapshot refresh promise. */
  refreshInFlight?: Promise<SerializedAccountSnapshot>;
}

export function toVaultSummary(vault: ManagedVaultRecord): VaultSummary {
  return {
    id: vault.id,
    label: vault.label,
    custodyMode: vault.custodyMode,
    accountContractId: vault.accountContractId,
    guardianContractId: vault.guardianContractId,
    guardianPublicKeySha256: vault.guardianPublicKeySha256,
    allowlistedMerchant: vault.allowlistedMerchant,
    untrustedMerchant: vault.untrustedMerchant,
    canRunAgentPayments: Boolean(vault.agentRunner),
    canRelayerSubmitGovernance: Boolean(vault.feePayerKeypair),
    hasServerGuardianKey: vault.hasServerGuardianKey,
    createdAt: vault.createdAt,
    provisioningTransactions: vault.provisioningTransactions,
  };
}

export interface NonCustodialProvisionInput {
  guardianPublicKey: Uint8Array;
  dailyLimitStroops: bigint;
  maxPerTxStroops: bigint;
  allowlist: string[];
  fundAccountStroops: bigint;
  rpcUrl: string;
  networkPassphrase: string;
  network: StellarNetworkName;
  tokenContractId: string;
  fallbackFeePayer?: Keypair;
  friendbotUrl?: string;
}

export interface NonCustodialProvisionOutput {
  accountContractId: string;
  guardianContractId: string;
  guardianPublicKeySha256: string;
  agentKeypair: Keypair;
  feePayerKeypair: Keypair;
  orbitGuardClient: OrbitGuardClient;
  provisioningTransactions: ProvisioningTransactionRecord[];
}

export type NonCustodialVaultProvisioner = (
  input: NonCustodialProvisionInput,
) => Promise<NonCustodialProvisionOutput>;

/**
 * Deploys a fresh non-custodial `PqGuardian` + `OrbitGuardAccount` pair on Stellar Testnet
 * using ONLY the client-supplied 1,952-byte ML-DSA-65 public key.
 * The server never generates, receives, or sees the guardian private key.
 */
export async function defaultNonCustodialVaultProvisioner(
  input: NonCustodialProvisionInput,
): Promise<NonCustodialProvisionOutput> {
  if (input.guardianPublicKey.length !== ML_DSA_65_PUBLIC_KEY_LEN) {
    throw new RangeError(
      `ML-DSA-65 public key must be ${ML_DSA_65_PUBLIC_KEY_LEN} bytes, got ${input.guardianPublicKey.length}`,
    );
  }

  const rpcServer = new rpc.Server(input.rpcUrl);
  const friendbotUrl =
    input.friendbotUrl ??
    process.env.STELLAR_FRIENDBOT_URL ??
    TESTNET_FRIENDBOT_URL;

  const agentKeypair = Keypair.random();
  let feePayerKeypair = Keypair.random();

  try {
    await fundTestnetAccountViaFriendbot(
      feePayerKeypair.publicKey(),
      friendbotUrl,
      2,
    );
  } catch (err) {
    if (input.fallbackFeePayer) {
      feePayerKeypair = input.fallbackFeePayer;
    } else {
      throw err;
    }
  }

  const deployedGuardian = await deployPqGuardianInstance({
    rpcServer,
    networkPassphrase: input.networkPassphrase,
    network: input.network,
    deployerKeypair: feePayerKeypair,
    guardianPublicKey: input.guardianPublicKey,
    wasmHashHex: TESTNET_DEPLOYMENTS.pqGuardianWasmHash,
  });

  const deployedAccount = await deployOrbitGuardAccountInstance({
    rpcServer,
    networkPassphrase: input.networkPassphrase,
    network: input.network,
    deployerKeypair: feePayerKeypair,
    guardianContractId: deployedGuardian.contractId,
    agentPublicKey: Uint8Array.from(agentKeypair.rawPublicKey()),
    tokenContractId: input.tokenContractId,
    dailyLimit: input.dailyLimitStroops,
    maxPerTx: input.maxPerTxStroops,
    initialMerchants: input.allowlist,
    wasmHashHex: TESTNET_DEPLOYMENTS.orbitGuardAccountWasmHash,
  });

  const fundingTx = await fundAccountWithSacToken({
    rpcServer,
    networkPassphrase: input.networkPassphrase,
    network: input.network,
    senderKeypair: feePayerKeypair,
    tokenContractId: input.tokenContractId,
    recipient: deployedAccount.contractId,
    amountStroops: input.fundAccountStroops,
  });

  const guardianPublicKeySha256 = createHash("sha256")
    .update(input.guardianPublicKey)
    .digest("hex");

  const orbitGuardClient = new OrbitGuardClient({
    accountContractId: deployedAccount.contractId,
    guardianContractId: deployedGuardian.contractId,
    rpcUrl: input.rpcUrl,
    networkPassphrase: input.networkPassphrase,
    network: input.network,
    rpcServer,
  });

  return {
    accountContractId: deployedAccount.contractId,
    guardianContractId: deployedGuardian.contractId,
    guardianPublicKeySha256,
    agentKeypair,
    feePayerKeypair,
    orbitGuardClient,
    provisioningTransactions: [
      {
        action: "deploy_non_custodial_pq_guardian_from_m1_wasm",
        txHash: deployedGuardian.txHash,
        ledger: deployedGuardian.ledger,
        stellarExpertUrl: deployedGuardian.links.stellarExpert,
        horizonUrl: deployedGuardian.links.horizon,
      },
      {
        action: "deploy_non_custodial_orbitguard_account_from_m1_wasm",
        txHash: deployedAccount.txHash,
        ledger: deployedAccount.ledger,
        stellarExpertUrl: deployedAccount.links.stellarExpert,
        horizonUrl: deployedAccount.links.horizon,
      },
      {
        action: "fund_non_custodial_orbitguard_account_xlm_sac",
        txHash: fundingTx.txHash,
        ledger: fundingTx.ledger,
        stellarExpertUrl: fundingTx.links.stellarExpert,
        horizonUrl: fundingTx.links.horizon,
      },
    ],
  };
}

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  NATIVE_XLM_SAC_TESTNET,
  OrbitGuardClient,
  TESTNET_DEPLOYMENTS,
  TESTNET_FRIENDBOT_URL,
  TESTNET_NETWORK_PASSPHRASE,
  TESTNET_RPC_URL,
  deployOrbitGuardAccountInstance,
  deployPqGuardianInstance,
  fundAccountWithSacToken,
  fundTestnetAccountViaFriendbot,
  generateGuardianKeypair,
  hexToBytes,
  xlmToStroops,
  type DeployedContractResult,
  type GuardianKeypair,
  type SubmittedTxResult,
} from "@orbitguard/sdk";

/**
 * Lightweight `.env` loader (zero external runtime dependency; never mutates already-set process.env).
 */
export function loadLocalEnvFile(cwd: string = process.cwd()): void {
  const candidates = [resolve(cwd, ".env"), resolve(cwd, "../../.env")];
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const content = readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
    break;
  }
}

export interface ProvisionedTestnetSandbox {
  mode: "ephemeral-provisioned" | "env-configured";
  rpcUrl: string;
  networkPassphrase: string;
  tokenContractId: string;
  pqGuardianContractId: string;
  orbitGuardAccountContractId: string;
  allowlistedMerchant: string;
  untrustedMerchant: string;
  feePayerKeypair: Keypair;
  agentKeypair: Keypair;
  guardianKeypair?: GuardianKeypair;
  orbitGuardClient: OrbitGuardClient;
  provisioningTransactions: Array<{
    action: string;
    txHash: string;
    ledger: number;
    stellarExpertUrl: string;
    horizonUrl?: string;
  }>;
  deployedContracts?: {
    pqGuardian: DeployedContractResult;
    orbitGuardAccount: DeployedContractResult;
    fundingTx: SubmittedTxResult;
  };
}

export interface ProvisionSandboxOptions {
  dailyLimitXlm?: string;
  maxPerTxXlm?: string;
  fundAccountXlm?: string;
  /** Force fresh ephemeral Testnet deployment even if env vars exist. */
  forceEphemeral?: boolean;
  log?: (msg: string) => void;
}

/**
 * Resolves a live Stellar Testnet OrbitGuard sandbox environment.
 *
 * - If `.env` supplies `ORBITGUARD_FEE_PAYER_SECRET`, `ORBITGUARD_AGENT_SECRET`,
 *   `ORBITGUARD_ACCOUNT_CONTRACT_ID`, and merchants (and `forceEphemeral` is false),
 *   connects to that existing Testnet setup.
 * - Otherwise, automatically provisions ephemeral Friendbot-funded Testnet accounts,
 *   deploys fresh `PqGuardian` & `OrbitGuardAccount` instances directly from the
 *   verified M1 Protocol 30 Wasm hashes, and funds the smart account with native Testnet XLM SAC.
 */
export async function provisionTestnetSandbox(
  options: ProvisionSandboxOptions = {},
): Promise<ProvisionedTestnetSandbox> {
  loadLocalEnvFile();
  const log = options.log ?? ((m: string) => console.log(m));

  const rpcUrl = process.env.STELLAR_RPC_URL || TESTNET_RPC_URL;
  const networkPassphrase =
    process.env.STELLAR_NETWORK_PASSPHRASE || TESTNET_NETWORK_PASSPHRASE;
  const friendbotUrl =
    process.env.STELLAR_FRIENDBOT_URL || TESTNET_FRIENDBOT_URL;
  const tokenContractId =
    process.env.ORBITGUARD_TOKEN_CONTRACT_ID || NATIVE_XLM_SAC_TESTNET;

  const envFeeSecret = process.env.ORBITGUARD_FEE_PAYER_SECRET?.trim();
  const envAgentSecret = process.env.ORBITGUARD_AGENT_SECRET?.trim();
  const envGuardianSeedHex =
    process.env.ORBITGUARD_GUARDIAN_ML_DSA_SEED_HEX?.trim();
  const envAccountId = process.env.ORBITGUARD_ACCOUNT_CONTRACT_ID?.trim();
  const envGuardianId = process.env.ORBITGUARD_PQ_GUARDIAN_CONTRACT_ID?.trim();
  const envAllowlisted = process.env.ORBITGUARD_ALLOWLISTED_MERCHANT?.trim();
  const envUntrusted = process.env.ORBITGUARD_UNTRUSTED_MERCHANT?.trim();

  if (
    !options.forceEphemeral &&
    envFeeSecret &&
    envAgentSecret &&
    envAccountId &&
    envAllowlisted &&
    envUntrusted
  ) {
    const feePayerKeypair = Keypair.fromSecret(envFeeSecret);
    const agentKeypair = Keypair.fromSecret(envAgentSecret);
    const guardianKeypair = envGuardianSeedHex
      ? generateGuardianKeypair(hexToBytes(envGuardianSeedHex))
      : undefined;

    const orbitGuardClient = new OrbitGuardClient({
      accountContractId: envAccountId,
      guardianContractId: envGuardianId || undefined,
      rpcUrl,
      networkPassphrase,
      network: "testnet",
    });
    const resolvedGuardianId = await orbitGuardClient.getGuardianContractId();

    return {
      mode: "env-configured",
      rpcUrl,
      networkPassphrase,
      tokenContractId,
      pqGuardianContractId: resolvedGuardianId,
      orbitGuardAccountContractId: envAccountId,
      allowlistedMerchant: envAllowlisted,
      untrustedMerchant: envUntrusted,
      feePayerKeypair,
      agentKeypair,
      guardianKeypair,
      orbitGuardClient,
      provisioningTransactions: [],
    };
  }

  // Fresh ephemeral Testnet provisioning via Friendbot + M1 Protocol 30 Wasm hashes!
  const dailyLimitStroops = xlmToStroops(options.dailyLimitXlm ?? "20");
  const maxPerTxStroops = xlmToStroops(options.maxPerTxXlm ?? "5");
  const fundStroops = xlmToStroops(options.fundAccountXlm ?? "50");

  const rpcServer = new rpc.Server(rpcUrl);
  const feePayerKeypair = Keypair.random();
  const agentKeypair = Keypair.random();
  const allowlistedMerchantKp = Keypair.random();
  const untrustedMerchantKp = Keypair.random();
  const guardianKeypair = generateGuardianKeypair();

  log(
    `[provision] Funding ephemeral Testnet accounts via Friendbot (${feePayerKeypair.publicKey().slice(0, 8)}...)...`,
  );
  await fundTestnetAccountViaFriendbot(feePayerKeypair.publicKey(), friendbotUrl);
  await fundTestnetAccountViaFriendbot(
    allowlistedMerchantKp.publicKey(),
    friendbotUrl,
  );
  await fundTestnetAccountViaFriendbot(
    untrustedMerchantKp.publicKey(),
    friendbotUrl,
  );

  log(
    `[provision] Deploying fresh PqGuardian from verified Protocol 30 Wasm hash (${TESTNET_DEPLOYMENTS.pqGuardianWasmHash.slice(0, 12)}...)...`,
  );
  const deployedGuardian = await deployPqGuardianInstance({
    rpcServer,
    networkPassphrase,
    network: "testnet",
    deployerKeypair: feePayerKeypair,
    guardianPublicKey: guardianKeypair.publicKey,
    wasmHashHex: TESTNET_DEPLOYMENTS.pqGuardianWasmHash,
  });
  log(
    `[provision] PqGuardian deployed: ${deployedGuardian.contractId} (tx: ${deployedGuardian.txHash})`,
  );

  log(
    `[provision] Deploying fresh OrbitGuardAccount from verified Protocol 30 Wasm hash (${TESTNET_DEPLOYMENTS.orbitGuardAccountWasmHash.slice(0, 12)}...)...`,
  );
  const deployedAccount = await deployOrbitGuardAccountInstance({
    rpcServer,
    networkPassphrase,
    network: "testnet",
    deployerKeypair: feePayerKeypair,
    guardianContractId: deployedGuardian.contractId,
    agentPublicKey: Uint8Array.from(agentKeypair.rawPublicKey()),
    tokenContractId,
    dailyLimit: dailyLimitStroops,
    maxPerTx: maxPerTxStroops,
    initialMerchants: [allowlistedMerchantKp.publicKey()],
    wasmHashHex: TESTNET_DEPLOYMENTS.orbitGuardAccountWasmHash,
  });
  log(
    `[provision] OrbitGuardAccount deployed: ${deployedAccount.contractId} (tx: ${deployedAccount.txHash})`,
  );

  log(
    `[provision] Funding OrbitGuardAccount with ${options.fundAccountXlm ?? "50"} Testnet XLM via native SAC...`,
  );
  const fundingTx = await fundAccountWithSacToken({
    rpcServer,
    networkPassphrase,
    network: "testnet",
    senderKeypair: feePayerKeypair,
    tokenContractId,
    recipient: deployedAccount.contractId,
    amountStroops: fundStroops,
  });
  log(
    `[provision] Funded smart account (tx: ${fundingTx.txHash}, ledger: ${fundingTx.ledger})`,
  );

  const orbitGuardClient = new OrbitGuardClient({
    accountContractId: deployedAccount.contractId,
    guardianContractId: deployedGuardian.contractId,
    rpcUrl,
    networkPassphrase,
    network: "testnet",
    rpcServer,
  });

  return {
    mode: "ephemeral-provisioned",
    rpcUrl,
    networkPassphrase,
    tokenContractId,
    pqGuardianContractId: deployedGuardian.contractId,
    orbitGuardAccountContractId: deployedAccount.contractId,
    allowlistedMerchant: allowlistedMerchantKp.publicKey(),
    untrustedMerchant: untrustedMerchantKp.publicKey(),
    feePayerKeypair,
    agentKeypair,
    guardianKeypair,
    orbitGuardClient,
    provisioningTransactions: [
      {
        action: "deploy_demo_pq_guardian_from_m1_wasm",
        txHash: deployedGuardian.txHash,
        ledger: deployedGuardian.ledger,
        stellarExpertUrl: deployedGuardian.links.stellarExpert,
        horizonUrl: deployedGuardian.links.horizon,
      },
      {
        action: "deploy_demo_orbitguard_account_from_m1_wasm",
        txHash: deployedAccount.txHash,
        ledger: deployedAccount.ledger,
        stellarExpertUrl: deployedAccount.links.stellarExpert,
        horizonUrl: deployedAccount.links.horizon,
      },
      {
        action: "fund_demo_orbitguard_account_xlm_sac",
        txHash: fundingTx.txHash,
        ledger: fundingTx.ledger,
        stellarExpertUrl: fundingTx.links.stellarExpert,
        horizonUrl: fundingTx.links.horizon,
      },
    ],
    deployedContracts: {
      pqGuardian: deployedGuardian,
      orbitGuardAccount: deployedAccount,
      fundingTx,
    },
  };
}

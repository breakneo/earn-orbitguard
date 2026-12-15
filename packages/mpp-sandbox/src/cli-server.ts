import { randomBytes } from "node:crypto";
import { formatContractLinks } from "@orbitguard/sdk";
import { loadLocalEnvFile, provisionTestnetSandbox } from "./provision.js";
import { startSandboxServer } from "./server.js";

async function main(): Promise<void> {
  loadLocalEnvFile();

  const host = process.env.MPP_SANDBOX_HOST || "127.0.0.1";
  const port = Number.parseInt(process.env.MPP_SANDBOX_PORT || "3042", 10);
  const mppSecretKey =
    process.env.MPP_SECRET_KEY || randomBytes(32).toString("hex");

  console.log("=== OrbitGuard MPP Sandbox Server (Stellar Testnet Protocol 30) ===");
  const env = await provisionTestnetSandbox();

  const running = await startSandboxServer({
    host,
    port,
    mppSecretKey,
    network: "stellar:testnet",
    rpcUrl: env.rpcUrl,
    networkPassphrase: env.networkPassphrase,
    tokenContractId: env.tokenContractId,
    allowlistedMerchant: env.allowlistedMerchant,
    untrustedMerchant: env.untrustedMerchant,
    orbitGuardClient: env.orbitGuardClient,
    mode: env.mode,
    guardianPublicKeySha256: env.guardianKeypair?.publicKeySha256Hex,
    provisioningTransactions: env.provisioningTransactions,
    demoSigners: {
      agentKeypair: env.agentKeypair,
      feePayerKeypair: env.feePayerKeypair,
      guardianSecretKey: env.guardianKeypair?.secretKey,
    },
  });

  const accountLinks = formatContractLinks(
    env.orbitGuardAccountContractId,
    "testnet",
  );
  const guardianLinks = formatContractLinks(env.pqGuardianContractId, "testnet");

  console.log(`\nSandbox listening on ${running.url}`);
  console.log(`  Mode:                 ${env.mode}`);
  console.log(`  OrbitGuardAccount:    ${env.orbitGuardAccountContractId}`);
  console.log(`    Stellar Lab:        ${accountLinks.stellarLab}`);
  console.log(`  PqGuardian:           ${env.pqGuardianContractId}`);
  console.log(`    Stellar Lab:        ${guardianLinks.stellarLab}`);
  console.log(`  Allowlisted Merchant: ${env.allowlistedMerchant}`);
  console.log(`  Untrusted Merchant:   ${env.untrustedMerchant}`);
  console.log(`\nEndpoints:`);
  console.log(`  GET  ${running.url}/api/health`);
  console.log(`  GET  ${running.url}/api/account/state`);
  console.log(`  GET  ${running.url}/api/vaults`);
  console.log(`  POST ${running.url}/api/vaults/select`);
  console.log(`  POST ${running.url}/api/vault/provision`);
  console.log(`  POST ${running.url}/api/vault/attach`);
  console.log(`  POST ${running.url}/api/governance/prepare`);
  console.log(`  POST ${running.url}/api/governance/submit`);
  console.log(`  POST ${running.url}/api/payment/custom`);
  console.log(`  POST ${running.url}/api/market-signal`);
  console.log(`  POST ${running.url}/api/stream-inference`);
  console.log(`  POST ${running.url}/api/untrusted-vendor`);
  console.log(`  POST ${running.url}/api/policy/update`);
  console.log(`  POST ${running.url}/api/demo/run-scenario`);

  const shutdown = async () => {
    console.log("\nShutting down OrbitGuard MPP Sandbox Server...");
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("Failed to start OrbitGuard MPP Sandbox Server:", err);
  process.exit(1);
});

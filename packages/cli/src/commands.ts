import { Keypair, StrKey, rpc } from "@stellar/stellar-sdk";
import { Mppx as MppxClient } from "mppx/client";
import { Receipt } from "mppx";
import {
  NATIVE_XLM_SAC_TESTNET,
  OrbitGuardClient,
  OrbitGuardPolicyError,
  TESTNET_DEPLOYMENTS,
  TESTNET_FRIENDBOT_URL,
  TESTNET_NETWORK_PASSPHRASE,
  TESTNET_RPC_URL,
  bytesToHex,
  deployOrbitGuardAccountInstance,
  deployPqGuardianInstance,
  formatContractLinks,
  formatTxLinks,
  fundAccountWithSacToken,
  fundTestnetAccountViaFriendbot,
  generateGuardianKeypair,
  hexToBytes,
  parseContractError,
  xlmToStroops,
} from "@orbitguard/sdk";
import {
  orbitguardStellarChargeClient,
  serializeSnapshot,
} from "@orbitguard/mpp-sandbox";
import {
  CliArgumentError,
  getCliHelpText,
  getStringArrayFlag,
  getStringFlag,
  parseCliArgs,
} from "./args.js";
import {
  readVaultConfigFile,
  writeVaultConfigFile,
  type LocalVaultConfigFile,
} from "./config.js";
import {
  formatGovernanceHuman,
  formatJsonEnvelope,
  formatStatusHuman,
} from "./format.js";

export const CLI_VERSION = "0.1.0";

export interface CliRuntimeDeps {
  createClient?: (config: {
    accountContractId: string;
    guardianContractId?: string;
    rpcUrl: string;
    networkPassphrase: string;
  }) => OrbitGuardClient;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
}

export interface CliRunResult {
  exitCode: number;
  output: string;
}

function validateStellarContract(addr: string, label: string): string {
  const trimmed = addr.trim();
  if (!StrKey.isValidContract(trimmed)) {
    throw new CliArgumentError(
      "INVALID_CONTRACT_ID",
      `Invalid ${label}: "${trimmed}". Expected a 56-character Stellar C... contract ID.`,
    );
  }
  return trimmed;
}

function validateStellarAddress(addr: string, label: string): string {
  const trimmed = addr.trim();
  if (
    !StrKey.isValidEd25519PublicKey(trimmed) &&
    !StrKey.isValidContract(trimmed)
  ) {
    throw new CliArgumentError(
      "INVALID_ADDRESS",
      `Invalid ${label}: "${trimmed}". Expected a valid Stellar G... or C... address.`,
    );
  }
  return trimmed;
}

function resolveGovernanceContext(params: {
  configPath?: string;
  accountFlag?: string;
  rpcFlag?: string;
  env: NodeJS.ProcessEnv;
}): {
  config?: LocalVaultConfigFile;
  configPath?: string;
  accountContractId: string;
  guardianContractId?: string;
  rpcUrl: string;
  networkPassphrase: string;
  guardianSecretKey: Uint8Array;
  feePayerKeypair: Keypair;
} {
  const config = params.configPath
    ? readVaultConfigFile(params.configPath)
    : undefined;

  const accountContractId = validateStellarContract(
    params.accountFlag ??
      config?.accountContractId ??
      params.env.ORBITGUARD_ACCOUNT_CONTRACT_ID ??
      "",
    "account contract ID",
  );
  const rpcUrl =
    params.rpcFlag ??
    config?.rpcUrl ??
    params.env.STELLAR_RPC_URL ??
    TESTNET_RPC_URL;
  const networkPassphrase =
    config?.networkPassphrase ??
    params.env.STELLAR_NETWORK_PASSPHRASE ??
    TESTNET_NETWORK_PASSPHRASE;

  const guardianSeedHex =
    config?.guardianSeedHex ??
    params.env.ORBITGUARD_GUARDIAN_ML_DSA_SEED_HEX?.trim();
  if (!guardianSeedHex) {
    throw new CliArgumentError(
      "MISSING_GUARDIAN_KEY",
      "Missing ML-DSA-65 guardian seed. Provide --config <file> or set ORBITGUARD_GUARDIAN_ML_DSA_SEED_HEX.",
    );
  }

  const feePayerSecret =
    config?.feePayerSecret ?? params.env.ORBITGUARD_FEE_PAYER_SECRET?.trim();
  if (!feePayerSecret) {
    throw new CliArgumentError(
      "MISSING_FEE_PAYER",
      "Missing Stellar fee-payer secret. Provide --config <file> or set ORBITGUARD_FEE_PAYER_SECRET.",
    );
  }

  const guardianKp = generateGuardianKeypair(hexToBytes(guardianSeedHex));
  const feePayerKeypair = Keypair.fromSecret(feePayerSecret);

  return {
    config,
    configPath: params.configPath,
    accountContractId,
    guardianContractId: config?.guardianContractId,
    rpcUrl,
    networkPassphrase,
    guardianSecretKey: guardianKp.secretKey,
    feePayerKeypair,
  };
}

/**
 * Main programmatic entry point for `@orbitguard/cli` (returns exit code & output string
 * so unit tests can assert exact stdout/JSON envelopes cleanly without spawning processes).
 */
export async function runOrbitGuardCli(
  argv: readonly string[],
  deps: CliRuntimeDeps = {},
): Promise<CliRunResult> {
  const env = deps.env ?? process.env;
  const makeClient =
    deps.createClient ??
    ((cfg) =>
      new OrbitGuardClient({
        accountContractId: cfg.accountContractId,
        guardianContractId: cfg.guardianContractId,
        rpcUrl: cfg.rpcUrl,
        networkPassphrase: cfg.networkPassphrase,
        network: "testnet",
      }));

  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const code =
      err instanceof CliArgumentError ? err.code : "ARGUMENT_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    const jsonRequested = argv.includes("--json");
    const output = jsonRequested
      ? formatJsonEnvelope({
          ok: false,
          command: argv[0] ?? "unknown",
          error: { code, message },
        })
      : `Error [${code}]: ${message}`;
    return { exitCode: 1, output };
  }

  const { command, positionals, flags, json } = parsed;

  if (command === "help") {
    return { exitCode: 0, output: getCliHelpText() };
  }
  if (command === "version") {
    return {
      exitCode: 0,
      output: json
        ? formatJsonEnvelope({
            ok: true,
            command: "version",
            data: { name: "@orbitguard/cli", version: CLI_VERSION },
          })
        : `@orbitguard/cli v${CLI_VERSION}`,
    };
  }

  try {
    // -------------------------------------------------------------------------
    // 1) orbitguard status
    // -------------------------------------------------------------------------
    if (command === "status") {
      const configPath = getStringFlag(flags, "config");
      const config = configPath ? readVaultConfigFile(configPath) : undefined;
      const rawAccount =
        getStringFlag(flags, "account") ??
        config?.accountContractId ??
        env.ORBITGUARD_ACCOUNT_CONTRACT_ID;
      if (!rawAccount) {
        throw new CliArgumentError(
          "MISSING_ACCOUNT",
          "Provide --account <C...> or --config <file>.",
        );
      }
      const accountContractId = validateStellarContract(
        rawAccount,
        "account contract ID",
      );
      const rpcUrl =
        getStringFlag(flags, "rpc") ??
        config?.rpcUrl ??
        env.STELLAR_RPC_URL ??
        TESTNET_RPC_URL;
      const networkPassphrase =
        config?.networkPassphrase ??
        env.STELLAR_NETWORK_PASSPHRASE ??
        TESTNET_NETWORK_PASSPHRASE;
      const tokenContractId =
        getStringFlag(flags, "token") ??
        config?.tokenContractId ??
        NATIVE_XLM_SAC_TESTNET;

      const client = makeClient({
        accountContractId,
        guardianContractId: config?.guardianContractId,
        rpcUrl,
        networkPassphrase,
      });

      const snapshot = serializeSnapshot(
        await client.getSnapshot(tokenContractId),
      );
      const output = json
        ? formatJsonEnvelope({
            ok: true,
            command: "status",
            data: {
              network: "testnet",
              rpcUrl,
              account: snapshot,
            },
          })
        : formatStatusHuman({ rpcUrl, account: snapshot });

      return { exitCode: 0, output };
    }

    // -------------------------------------------------------------------------
    // 2) orbitguard init-vault
    // -------------------------------------------------------------------------
    if (command === "init-vault") {
      const dailyXlm = getStringFlag(flags, "daily") ?? "20";
      const perTxXlm = getStringFlag(flags, "per-tx") ?? "5";
      const fundXlm = getStringFlag(flags, "fund") ?? "50";
      const outPath = getStringFlag(flags, "out") ?? "vault.orbitguard.json";
      const rpcUrl =
        getStringFlag(flags, "rpc") ?? env.STELLAR_RPC_URL ?? TESTNET_RPC_URL;
      const friendbotUrl =
        env.STELLAR_FRIENDBOT_URL ?? TESTNET_FRIENDBOT_URL;
      const networkPassphrase =
        env.STELLAR_NETWORK_PASSPHRASE ?? TESTNET_NETWORK_PASSPHRASE;
      const tokenContractId =
        getStringFlag(flags, "token") ?? NATIVE_XLM_SAC_TESTNET;

      const dailyLimitStroops = xlmToStroops(dailyXlm);
      const maxPerTxStroops = xlmToStroops(perTxXlm);
      const fundStroops = xlmToStroops(fundXlm);
      if (dailyLimitStroops <= 0n || maxPerTxStroops <= 0n) {
        throw new CliArgumentError(
          "INVALID_POLICY",
          "--daily and --per-tx must be positive XLM amounts.",
        );
      }
      if (maxPerTxStroops > dailyLimitStroops) {
        throw new CliArgumentError(
          "INVALID_POLICY",
          `--per-tx (${perTxXlm} XLM) cannot exceed --daily (${dailyXlm} XLM).`,
        );
      }

      const merchantFlags = getStringArrayFlag(flags, "merchant").map((m) =>
        validateStellarAddress(m, "merchant address"),
      );

      const rpcServer = new rpc.Server(rpcUrl);
      const feePayerKeypair = Keypair.random();
      const agentKeypair = Keypair.random();
      const guardianKeypair = generateGuardianKeypair();

      await fundTestnetAccountViaFriendbot(
        feePayerKeypair.publicKey(),
        friendbotUrl,
      );

      const allowlist = [...merchantFlags];
      if (allowlist.length === 0) {
        const defaultMerchant = Keypair.random();
        await fundTestnetAccountViaFriendbot(
          defaultMerchant.publicKey(),
          friendbotUrl,
        );
        allowlist.push(defaultMerchant.publicKey());
      }

      const deployedGuardian = await deployPqGuardianInstance({
        rpcServer,
        networkPassphrase,
        network: "testnet",
        deployerKeypair: feePayerKeypair,
        guardianPublicKey: guardianKeypair.publicKey,
        wasmHashHex: TESTNET_DEPLOYMENTS.pqGuardianWasmHash,
      });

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
        initialMerchants: allowlist,
        wasmHashHex: TESTNET_DEPLOYMENTS.orbitGuardAccountWasmHash,
      });

      const fundingTx = await fundAccountWithSacToken({
        rpcServer,
        networkPassphrase,
        network: "testnet",
        senderKeypair: feePayerKeypair,
        tokenContractId,
        recipient: deployedAccount.contractId,
        amountStroops: fundStroops,
      });

      const configData: LocalVaultConfigFile = {
        version: 1,
        network: "testnet",
        rpcUrl,
        networkPassphrase,
        tokenContractId,
        accountContractId: deployedAccount.contractId,
        guardianContractId: deployedGuardian.contractId,
        guardianPublicKeySha256: guardianKeypair.publicKeySha256Hex,
        guardianSeedHex: bytesToHex(guardianKeypair.seed),
        agentPublicKeyHex: bytesToHex(
          Uint8Array.from(agentKeypair.rawPublicKey()),
        ),
        agentSecret: agentKeypair.secret(),
        feePayerPublicKey: feePayerKeypair.publicKey(),
        feePayerSecret: feePayerKeypair.secret(),
        allowlistedMerchants: allowlist,
        createdAt: new Date().toISOString(),
      };

      const writtenPath = writeVaultConfigFile(outPath, configData);
      const data = {
        configFile: writtenPath,
        network: "testnet",
        accountContractId: deployedAccount.contractId,
        accountLinks: formatContractLinks(deployedAccount.contractId, "testnet"),
        guardianContractId: deployedGuardian.contractId,
        guardianLinks: formatContractLinks(
          deployedGuardian.contractId,
          "testnet",
        ),
        guardianPublicKeySha256: guardianKeypair.publicKeySha256Hex,
        agentPublicKeyHex: configData.agentPublicKeyHex,
        allowlistedMerchants: allowlist,
        policy: { dailyLimitXlm: dailyXlm, maxPerTxXlm: perTxXlm },
        fundedXlm: fundXlm,
        transactions: {
          deployGuardian: deployedGuardian.txHash,
          deployAccount: deployedAccount.txHash,
          fundAccount: fundingTx.txHash,
        },
      };

      const output = json
        ? formatJsonEnvelope({ ok: true, command: "init-vault", data })
        : [
            "OrbitGuard Non-Custodial Testnet Vault Initialized",
            "==================================================",
            `  Config File (0600): ${writtenPath}`,
            `  OrbitGuardAccount:  ${deployedAccount.contractId}`,
            `  PqGuardian:         ${deployedGuardian.contractId}`,
            `  Guardian PK SHA256: ${guardianKeypair.publicKeySha256Hex}`,
            `  Policy:             ${dailyXlm} XLM daily / ${perTxXlm} XLM per-tx`,
            `  Funded Balance:     ${fundXlm} XLM`,
            `  Deploy Account Tx:  ${deployedAccount.links.stellarExpert}`,
          ].join("\n");

      return { exitCode: 0, output };
    }

    // -------------------------------------------------------------------------
    // 3) orbitguard pay <url>
    // -------------------------------------------------------------------------
    if (command === "pay") {
      const targetUrl = positionals[0];
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        throw new CliArgumentError(
          "MISSING_URL",
          'Provide a valid HTTP(S) endpoint URL: "orbitguard pay http://127.0.0.1:3042/api/market-signal --config vault.orbitguard.json".',
        );
      }

      const configPath = getStringFlag(flags, "config");
      const config = configPath ? readVaultConfigFile(configPath) : undefined;
      const accountContractId = validateStellarContract(
        getStringFlag(flags, "account") ??
          config?.accountContractId ??
          env.ORBITGUARD_ACCOUNT_CONTRACT_ID ??
          "",
        "account contract ID",
      );
      const agentSecret =
        config?.agentSecret ?? env.ORBITGUARD_AGENT_SECRET?.trim();
      const feePayerSecret =
        config?.feePayerSecret ?? env.ORBITGUARD_FEE_PAYER_SECRET?.trim();
      if (!agentSecret) {
        throw new CliArgumentError(
          "MISSING_AGENT_KEY",
          "Missing AI agent secret key. Provide --config <file> or set ORBITGUARD_AGENT_SECRET.",
        );
      }
      if (!feePayerSecret) {
        throw new CliArgumentError(
          "MISSING_FEE_PAYER",
          "Missing fee-payer secret key. Provide --config <file> or set ORBITGUARD_FEE_PAYER_SECRET.",
        );
      }

      const rpcUrl =
        getStringFlag(flags, "rpc") ??
        config?.rpcUrl ??
        env.STELLAR_RPC_URL ??
        TESTNET_RPC_URL;
      const networkPassphrase =
        config?.networkPassphrase ??
        env.STELLAR_NETWORK_PASSPHRASE ??
        TESTNET_NETWORK_PASSPHRASE;

      const client = makeClient({
        accountContractId,
        guardianContractId: config?.guardianContractId,
        rpcUrl,
        networkPassphrase,
      });

      const agentKeypair = Keypair.fromSecret(agentSecret);
      const feePayerKeypair = Keypair.fromSecret(feePayerSecret);

      const rawBodyFlag = getStringFlag(flags, "body");
      const reqBody: Record<string, unknown> = rawBodyFlag
        ? (JSON.parse(rawBodyFlag) as Record<string, unknown>)
        : {};
      const amountFlag = getStringFlag(flags, "amount");
      if (amountFlag) {
        reqBody.amountXlm = amountFlag;
      }

      const mppx = MppxClient.create({
        polyfill: false,
        methods: [
          orbitguardStellarChargeClient({
            orbitGuardClient: client,
            getAgentKeypair: () => agentKeypair,
            feePayerKeypair,
            useAddressV2: true,
            enforceSimulation: true,
          }),
        ],
      });

      const response = await mppx.fetch(targetUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reqBody),
      });

      const receiptHeader = response.headers.get("payment-receipt");
      let txHash: string | undefined;
      let receipt: unknown;
      if (receiptHeader) {
        try {
          const parsedReceipt = Receipt.deserialize(receiptHeader);
          receipt = parsedReceipt;
          txHash = parsedReceipt.reference;
        } catch {
          // Ignore malformed receipt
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
        const links = formatTxLinks(txHash, "testnet");
        const data = {
          status: "SETTLED",
          url: targetUrl,
          httpStatus: response.status,
          accountContractId,
          txHash,
          links,
          receipt,
          responseBody,
        };
        const output = json
          ? formatJsonEnvelope({ ok: true, command: "pay", data })
          : [
              "OrbitGuard HTTP 402 MPP Payment Settled",
              "=======================================",
              `  Endpoint:       ${targetUrl}`,
              `  HTTP Status:    ${response.status}`,
              `  Tx Hash:        ${txHash}`,
              `  Stellar Expert: ${links.stellarExpert}`,
            ].join("\n");
        return { exitCode: 0, output };
      }

      const decoded = parseContractError(
        typeof responseBody === "string"
          ? responseBody
          : JSON.stringify(responseBody),
        { scope: "account" },
      );
      const output = json
        ? formatJsonEnvelope({
            ok: false,
            command: "pay",
            error: {
              code: decoded.code,
              message: decoded.reason,
              contractErrorNumber: decoded.contractErrorNumber,
            },
            data: { status: "BLOCKED_ON_CHAIN", httpStatus: response.status },
          })
        : `Payment Blocked On-Chain [${decoded.code}${decoded.contractErrorNumber !== null ? ` #${decoded.contractErrorNumber}` : ""}]: ${decoded.reason}`;
      return { exitCode: 2, output };
    }

    // -------------------------------------------------------------------------
    // 4) orbitguard freeze / unfreeze / rotate-key (Local ML-DSA-65 Signing)
    // -------------------------------------------------------------------------
    if (
      command === "freeze" ||
      command === "unfreeze" ||
      command === "rotate-key"
    ) {
      const ctx = resolveGovernanceContext({
        configPath: getStringFlag(flags, "config"),
        accountFlag: getStringFlag(flags, "account"),
        rpcFlag: getStringFlag(flags, "rpc"),
        env,
      });

      const client = makeClient({
        accountContractId: ctx.accountContractId,
        guardianContractId: ctx.guardianContractId,
        rpcUrl: ctx.rpcUrl,
        networkPassphrase: ctx.networkPassphrase,
      });

      let govTx;
      let newAgentPublicKeyHex: string | undefined;

      if (command === "freeze") {
        govTx = await client.emergencyFreeze({
          feePayerKeypair: ctx.feePayerKeypair,
          guardianSecretKey: ctx.guardianSecretKey,
        });
      } else if (command === "unfreeze") {
        govTx = await client.unfreeze({
          feePayerKeypair: ctx.feePayerKeypair,
          guardianSecretKey: ctx.guardianSecretKey,
        });
      } else {
        const explicitPubHex = getStringFlag(flags, "new-agent-pubkey");
        let newAgentKp: Keypair | undefined;
        let newAgentPubBytes: Uint8Array;

        if (explicitPubHex) {
          newAgentPubBytes = hexToBytes(explicitPubHex);
          if (newAgentPubBytes.length !== 32) {
            throw new CliArgumentError(
              "INVALID_AGENT_PUBLIC_KEY",
              `--new-agent-pubkey must be 32 bytes (64 hex chars), got ${newAgentPubBytes.length} bytes.`,
            );
          }
        } else {
          newAgentKp = Keypair.random();
          newAgentPubBytes = Uint8Array.from(newAgentKp.rawPublicKey());
        }

        newAgentPublicKeyHex = bytesToHex(newAgentPubBytes);
        govTx = await client.rotateAgentKey({
          feePayerKeypair: ctx.feePayerKeypair,
          guardianSecretKey: ctx.guardianSecretKey,
          newAgentPublicKey: newAgentPubBytes,
        });

        // Update local config file with newly rotated Ed25519 key if generated locally
        if (ctx.config && ctx.configPath && newAgentKp) {
          const prevKey = ctx.config.agentPublicKeyHex;
          const revoked = new Set(ctx.config.revokedAgentPublicKeys ?? []);
          if (prevKey) revoked.add(prevKey);
          writeVaultConfigFile(ctx.configPath, {
            ...ctx.config,
            agentPublicKeyHex: newAgentPublicKeyHex,
            agentSecret: newAgentKp.secret(),
            revokedAgentPublicKeys: [...revoked],
            updatedAt: new Date().toISOString(),
          });
        }
      }

      const data = {
        action: command,
        accountContractId: ctx.accountContractId,
        txHash: govTx.txHash,
        ledger: govTx.ledger,
        nonce: govTx.nonce.toString(),
        expiresAt: govTx.expiresAt.toString(),
        digestHex: govTx.digestHex,
        links: govTx.links,
        ...(newAgentPublicKeyHex ? { newAgentPublicKeyHex } : {}),
      };

      const output = json
        ? formatJsonEnvelope({ ok: true, command, data })
        : formatGovernanceHuman({
            action: command,
            txHash: govTx.txHash,
            ledger: govTx.ledger,
            nonce: govTx.nonce.toString(),
            digestHex: govTx.digestHex,
            stellarExpertUrl: govTx.links.stellarExpert,
            newAgentPublicKeyHex,
          });

      return { exitCode: 0, output };
    }

    throw new CliArgumentError(
      "UNKNOWN_COMMAND",
      `Unsupported command "${command}".`,
    );
  } catch (err) {
    if (err instanceof OrbitGuardPolicyError) {
      const output = json
        ? formatJsonEnvelope({
            ok: false,
            command,
            error: {
              code: err.code,
              message: err.reason,
              contractErrorNumber: err.contractErrorNumber,
            },
          })
        : `Policy Rejection [${err.code}${err.contractErrorNumber !== null ? ` #${err.contractErrorNumber}` : ""}]: ${err.reason}`;
      return { exitCode: 2, output };
    }

    const code =
      err instanceof CliArgumentError ? err.code : "CLI_EXECUTION_ERROR";
    const message = err instanceof Error ? err.message : String(err);
    const output = json
      ? formatJsonEnvelope({
          ok: false,
          command,
          error: { code, message },
        })
      : `Error [${code}]: ${message}`;
    return { exitCode: 1, output };
  }
}

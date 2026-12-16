import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { Credential } from "mppx";
import { Mppx as MppxServer, Store } from "mppx/server";
import {
  ML_DSA_65_PUBLIC_KEY_LEN,
  ML_DSA_65_SIGNATURE_LEN,
  OrbitGuardClient,
  OrbitGuardPolicyError,
  type GovernanceActionKind,
  type StellarNetworkName,
  bytesToHex,
  formatContractLinks,
  formatTxLinks,
  hexToBytes,
  parseContractError,
  stroopsToXlm,
  xlmToStroops,
} from "@orbitguard/sdk";
import {
  orbitguardStellarChargeServer,
  type MppSettlementAdapter,
  type MppSettlementResult,
  type StellarCaip2Network,
} from "./mpp-method.js";
import { SandboxStateTracker } from "./activity.js";
import {
  GuardianKeyUnavailableError,
  OrbitGuardAgentRunner,
  PolicyValidationError,
  serializeSnapshot,
  type DemoScenarioName,
  type ScenarioExecutionResult,
  type SerializedAccountSnapshot,
} from "./agent.js";
import {
  defaultNonCustodialVaultProvisioner,
  toVaultSummary,
  type ManagedVaultRecord,
  type NonCustodialVaultProvisioner,
  type ProvisioningTransactionRecord,
  type VaultSummary,
} from "./vaults.js";

export interface SandboxServerConfig {
  host?: string;
  port?: number;
  mppSecretKey: string;
  network?: StellarCaip2Network;
  rpcUrl?: string;
  networkPassphrase?: string;
  tokenContractId: string;
  allowlistedMerchant: string;
  untrustedMerchant: string;
  orbitGuardClient: OrbitGuardClient;
  /** Optional server-side fee payer for sponsored MPP pull mode. */
  serverFeePayer?: Keypair;
  /** Optional local demo signers enabling `POST /api/demo/run-scenario`. */
  demoSigners?: {
    agentKeypair: Keypair;
    feePayerKeypair: Keypair;
    guardianSecretKey?: Uint8Array;
  };
  /** Optional override adapter for deterministic offline Vitest tests. */
  settlementAdapter?: MppSettlementAdapter;
  /** Optional override provisioner for deterministic offline non-custodial vault tests. */
  vaultProvisioner?: NonCustodialVaultProvisioner;
  /** Optional override client factory for deterministic offline `/api/vault/attach` tests. */
  attachClientFactory?: (params: {
    accountContractId: string;
    guardianContractId?: string;
    rpcUrl: string;
    networkPassphrase: string;
    network: StellarNetworkName;
  }) => OrbitGuardClient;
  defaultPricesXlm?: {
    marketSignal?: string;
    streamInferenceChunk?: string;
    untrustedVendor?: string;
  };
  /** Optional provisioning mode metadata exposed on `GET /api/health`. */
  mode?: "ephemeral-provisioned" | "env-configured";
  /** Optional guardian ML-DSA-65 public key SHA-256 hex exposed on `GET /api/health`. */
  guardianPublicKeySha256?: string;
  /** Optional provisioning transactions recorded during Testnet bootstrap. */
  provisioningTransactions?: ProvisioningTransactionRecord[];
}

export interface RunningSandboxServer {
  server: Server;
  url: string;
  port: number;
  tracker: SandboxStateTracker;
  agentRunner?: OrbitGuardAgentRunner;
  close: () => Promise<void>;
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Requested-With",
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "WWW-Authenticate, Payment-Receipt, X-OrbitGuard-Policy-Code",
  );
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function buildWebRequest(
  req: IncomingMessage,
  origin: string,
  rawBody: string,
): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(key, entry);
    } else {
      headers.set(key, value);
    }
  }
  const method = req.method ?? "GET";
  const url = `${origin}${req.url ?? "/"}`;
  return new Request(url, {
    method,
    headers,
    ...(method !== "GET" && method !== "HEAD" && rawBody.length > 0
      ? { body: rawBody }
      : {}),
  });
}

async function writeWebResponse(
  res: ServerResponse,
  webResponse: Response,
): Promise<void> {
  setCorsHeaders(res);
  res.statusCode = webResponse.status;
  webResponse.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const text = await webResponse.text();
  res.end(text);
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  setCorsHeaders(res);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(body, null, 2));
}

function parseJsonStrict(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PolicyValidationError(
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return parsed as Record<string, unknown>;
}

const MAX_POLICY_MERCHANTS = 64;

function validatePositiveXlmAmount(value: unknown, field: string): string {
  let normalized: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      throw new PolicyValidationError(
        "INVALID_AMOUNT",
        `${field} must be a positive decimal XLM amount.`,
      );
    }
    normalized = value.toString();
  } else if (typeof value === "string") {
    normalized = value.trim();
  } else {
    throw new PolicyValidationError(
      "INVALID_AMOUNT",
      `${field} must be a decimal XLM string.`,
    );
  }

  if (!/^\d+(\.\d{1,7})?$/.test(normalized)) {
    throw new PolicyValidationError(
      "INVALID_AMOUNT",
      `${field} must be a non-negative decimal with up to 7 fractional digits.`,
    );
  }

  const stroops = xlmToStroops(normalized);
  if (stroops <= 0n) {
    throw new PolicyValidationError(
      "INVALID_AMOUNT",
      `${field} must be greater than 0 XLM.`,
    );
  }
  return stroopsToXlm(stroops);
}

function validateStellarAddress(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new PolicyValidationError(
      "INVALID_ADDRESS",
      `${field} must be a Stellar G... or C... address string.`,
    );
  }
  const addr = value.trim();
  const isValid =
    StrKey.isValidEd25519PublicKey(addr) || StrKey.isValidContract(addr);
  if (!isValid) {
    throw new PolicyValidationError(
      "INVALID_ADDRESS",
      `Invalid Stellar address for ${field}: "${addr || "(empty)"}". Expected a valid G... or C... address.`,
    );
  }
  return addr;
}

function validateContractAddress(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new PolicyValidationError(
      "INVALID_CONTRACT_ID",
      `${field} must be a Soroban C... contract ID.`,
    );
  }
  const addr = value.trim();
  if (!StrKey.isValidContract(addr)) {
    throw new PolicyValidationError(
      "INVALID_CONTRACT_ID",
      `Invalid Soroban contract ID for ${field}: "${addr || "(empty)"}". Expected a 56-character C... contract ID.`,
    );
  }
  return addr;
}

function validateAllowlistInput(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new PolicyValidationError(
      "INVALID_ALLOWLIST",
      "allowlist must be an array of Stellar G... or C... addresses.",
    );
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const addr = validateStellarAddress(item, "allowlist entry");
    if (!seen.has(addr)) {
      seen.add(addr);
      deduped.push(addr);
    }
  }

  if (deduped.length > MAX_POLICY_MERCHANTS) {
    throw new PolicyValidationError(
      "TOO_MANY_MERCHANTS",
      `Allowlist cannot exceed ${MAX_POLICY_MERCHANTS} merchants.`,
    );
  }

  return deduped;
}

function parseHexOfExactLength(
  value: unknown,
  expectedBytes: number,
  code: string,
  label: string,
): Uint8Array {
  if (typeof value !== "string" || !value.trim()) {
    throw new PolicyValidationError(
      code,
      `${label} must be a hex string (${expectedBytes} bytes).`,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(value.trim());
  } catch {
    throw new PolicyValidationError(
      code,
      `${label} is not valid hexadecimal.`,
    );
  }
  if (bytes.length !== expectedBytes) {
    throw new PolicyValidationError(
      code,
      `${label} must be exactly ${expectedBytes} bytes, got ${bytes.length}.`,
    );
  }
  return bytes;
}

function parseU64Input(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
      throw new PolicyValidationError(
        "INVALID_U64",
        `${field} is out of u64 range.`,
      );
    }
    return value;
  }
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = BigInt(value.trim());
    if (parsed <= 0xffff_ffff_ffff_ffffn) {
      return parsed;
    }
  }
  throw new PolicyValidationError(
    "INVALID_U64",
    `${field} must be a non-negative u64 integer.`,
  );
}

function sanitizeAmountXlm(input: unknown, fallback: string): string {
  if (typeof input === "number" && Number.isFinite(input) && input > 0) {
    return input.toString();
  }
  if (typeof input === "string" && /^\d+(\.\d{1,7})?$/.test(input.trim())) {
    return input.trim();
  }
  return fallback;
}

const VALID_SCENARIOS = new Set<DemoScenarioName>([
  "allowed_payment",
  "stream_inference",
  "over_budget",
  "untrusted_merchant",
  "pq_freeze_and_block",
  "pq_unfreeze",
  "pq_rotate_agent",
  "pq_rotate_and_unfreeze",
]);

const VALID_GOVERNANCE_ACTIONS = new Set<GovernanceActionKind>([
  "freeze",
  "unfreeze",
  "rotate_agent_key",
  "update_policy",
]);

/**
 * Starts the OrbitGuard MPP-Protected API Server + Non-Custodial Relayer + Vault Manager API.
 */
export async function startSandboxServer(
  config: SandboxServerConfig,
): Promise<RunningSandboxServer> {
  const host = config.host ?? "127.0.0.1";
  const requestedPort = config.port ?? 3042;
  const network = config.network ?? "stellar:testnet";
  const stellarNet: StellarNetworkName =
    network === "stellar:pubnet" ? "public" : "testnet";
  const rpcUrl = config.rpcUrl ?? config.orbitGuardClient.rpcUrl;
  const networkPassphrase =
    config.networkPassphrase ?? config.orbitGuardClient.networkPassphrase;

  const prices = {
    marketSignal: config.defaultPricesXlm?.marketSignal ?? "1.5",
    streamInferenceChunk: config.defaultPricesXlm?.streamInferenceChunk ?? "0.5",
    untrustedVendor: config.defaultPricesXlm?.untrustedVendor ?? "1",
  };

  const defaultTracker = new SandboxStateTracker(stellarNet);
  const store = Store.memory();

  const settlementsByChallenge = new Map<string, MppSettlementResult>();
  const rejectionsByChallenge = new Map<string, OrbitGuardPolicyError>();

  const createMppxServerForRecipient = (recipient: string) =>
    MppxServer.create({
      secretKey: config.mppSecretKey,
      methods: [
        orbitguardStellarChargeServer({
          currency: config.tokenContractId,
          recipient,
          store,
          network,
          rpcUrl,
          networkPassphrase,
          feePayer: config.serverFeePayer,
          settlementAdapter: config.settlementAdapter,
          onSettled: (settlement, challengeId) => {
            settlementsByChallenge.set(challengeId, settlement);
          },
          onPolicyRejected: (err, challengeId) => {
            rejectionsByChallenge.set(challengeId, err);
          },
        }),
      ],
    });

  const mppxAllowlisted = createMppxServerForRecipient(
    config.allowlistedMerchant,
  );
  const mppxUntrusted = createMppxServerForRecipient(config.untrustedMerchant);

  let boundOrigin = `http://${host}:${requestedPort}`;
  let vaultSeq = 0;

  const defaultFeePayer =
    config.demoSigners?.feePayerKeypair ?? config.serverFeePayer;

  const defaultVault: ManagedVaultRecord = {
    id: "vault_default",
    label: "Default Sandbox",
    custodyMode: "sandbox-demo",
    accountContractId: config.orbitGuardClient.accountContractId,
    guardianContractId: "",
    guardianPublicKeySha256: config.guardianPublicKeySha256 ?? null,
    allowlistedMerchant: config.allowlistedMerchant,
    untrustedMerchant: config.untrustedMerchant,
    hasServerGuardianKey: Boolean(config.demoSigners?.guardianSecretKey),
    createdAt: new Date().toISOString(),
    client: config.orbitGuardClient,
    tracker: defaultTracker,
    feePayerKeypair: defaultFeePayer,
    provisioningTransactions: config.provisioningTransactions ?? [],
    pendingRotatedAgentKeys: new Map(),
  };

  const vaults = new Map<string, ManagedVaultRecord>([
    [defaultVault.id, defaultVault],
  ]);
  let activeVaultId = defaultVault.id;

  const getActiveVault = (): ManagedVaultRecord =>
    vaults.get(activeVaultId) ?? defaultVault;

  const listVaultSummaries = (): VaultSummary[] =>
    [...vaults.values()].map(toVaultSummary);

  const resolveTargetVault = (accountContractId?: string): ManagedVaultRecord => {
    if (!accountContractId) {
      return getActiveVault();
    }
    for (const v of vaults.values()) {
      if (v.accountContractId === accountContractId) {
        return v;
      }
    }
    throw new PolicyValidationError(
      "VAULT_NOT_FOUND",
      `No managed vault registered for account contract ${accountContractId}. Attach or provision the vault first.`,
    );
  };

  const SNAPSHOT_STALE_MS = 15_000;
  const HEALTH_STALE_MS = 30_000;

  const storeVaultSnapshot = (
    vault: ManagedVaultRecord,
    snapshot: SerializedAccountSnapshot,
  ): SerializedAccountSnapshot => {
    if (!vault.guardianContractId && snapshot.guardianContractId) {
      vault.guardianContractId = snapshot.guardianContractId;
    }
    vault.cachedSnapshot = snapshot;
    vault.cachedAt = Date.now();
    return snapshot;
  };

  const refreshVaultSnapshot = (
    vault: ManagedVaultRecord,
  ): Promise<SerializedAccountSnapshot> => {
    if (vault.refreshInFlight) {
      return vault.refreshInFlight;
    }
    const pending = vault.client
      .getSnapshot(config.tokenContractId)
      .then((raw) => storeVaultSnapshot(vault, serializeSnapshot(raw)))
      .finally(() => {
        if (vault.refreshInFlight === pending) {
          vault.refreshInFlight = undefined;
        }
      });
    vault.refreshInFlight = pending;
    return pending;
  };

  const getVaultSnapshotCached = async (
    vault: ManagedVaultRecord,
    options?: { forceRefresh?: boolean; staleMs?: number },
  ): Promise<SerializedAccountSnapshot> => {
    if (!options?.forceRefresh && vault.cachedSnapshot) {
      const staleMs = options?.staleMs ?? SNAPSHOT_STALE_MS;
      const ageMs = Date.now() - (vault.cachedAt ?? 0);
      if (ageMs > staleMs && !vault.refreshInFlight) {
        void refreshVaultSnapshot(vault).catch(() => {
          // Keep serving last known good cached snapshot on transient RPC errors
        });
      }
      return vault.cachedSnapshot;
    }
    return refreshVaultSnapshot(vault);
  };

  const handleMppChargeRoute = async (params: {
    req: IncomingMessage;
    res: ServerResponse;
    rawBody: string;
    endpoint: string;
    mppxInstance: ReturnType<typeof createMppxServerForRecipient>;
    amountXlm: string;
    description: string;
    tracker: SandboxStateTracker;
    onAuthorized: (settlement: MppSettlementResult | undefined) => unknown;
  }): Promise<void> => {
    const {
      req,
      res,
      rawBody,
      endpoint,
      mppxInstance,
      amountXlm,
      description,
      tracker,
      onAuthorized,
    } = params;

    const webReq = buildWebRequest(req, boundOrigin, rawBody);
    let requestChallengeId: string | undefined;
    const authHeader = webReq.headers.get("authorization");
    if (authHeader) {
      try {
        requestChallengeId = Credential.deserialize(authHeader).challenge.id;
      } catch {
        // Ignore unparseable authorization header; mppx handles it
      }
    }

    try {
      const result = await mppxInstance.charge({
        amount: amountXlm,
        description,
      })(webReq);

      if (result.status === 402) {
        const policyRejection = requestChallengeId
          ? rejectionsByChallenge.get(requestChallengeId)
          : undefined;
        if (requestChallengeId) {
          rejectionsByChallenge.delete(requestChallengeId);
        }
        if (policyRejection) {
          const decoded = parseContractError(policyRejection);
          tracker.record({
            kind: "POLICY_REJECTION",
            endpoint,
            summary: `Rejected on-chain: ${decoded.code} — ${decoded.reason}`,
            policyError: decoded,
          });
          const wwwAuth = result.challenge.headers.get("www-authenticate");
          sendJson(
            res,
            403,
            {
              ok: false,
              endpoint,
              error: decoded.code,
              detail: decoded.reason,
              policyError: decoded,
            },
            {
              "X-OrbitGuard-Policy-Code": decoded.code,
              ...(wwwAuth ? { "WWW-Authenticate": wwwAuth } : {}),
            },
          );
          return;
        }
        await writeWebResponse(res, result.challenge);
        return;
      }

      const settlement = requestChallengeId
        ? settlementsByChallenge.get(requestChallengeId)
        : undefined;
      if (requestChallengeId) {
        settlementsByChallenge.delete(requestChallengeId);
      }
      const payload = onAuthorized(settlement);
      const response = result.withReceipt(Response.json(payload));
      await writeWebResponse(res, response);
    } catch (error) {
      const decoded =
        error instanceof OrbitGuardPolicyError
          ? parseContractError(error)
          : parseContractError(error, { scope: "account" });
      tracker.record({
        kind: "POLICY_REJECTION",
        endpoint,
        summary: `Rejected on-chain: ${decoded.code} — ${decoded.reason}`,
        policyError: decoded,
      });
      sendJson(
        res,
        403,
        {
          ok: false,
          endpoint,
          error: decoded.code,
          detail: decoded.reason,
          policyError: decoded,
        },
        { "X-OrbitGuard-Policy-Code": decoded.code },
      );
    }
  };

  const server = createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        setCorsHeaders(res);
        res.statusCode = 204;
        res.end();
        return;
      }

      const urlObj = new URL(req.url ?? "/", boundOrigin);
      const pathname = urlObj.pathname;
      const method = req.method ?? "GET";

      // 1) GET /api/health (zero-blocking warm-cache response <20ms)
      if (method === "GET" && pathname === "/api/health") {
        const activeVault = getActiveVault();
        const snapshot = await getVaultSnapshotCached(activeVault, {
          staleMs: HEALTH_STALE_MS,
        });
        sendJson(res, 200, {
          ok: true,
          service: "@orbitguard/mpp-sandbox",
          mode: config.mode ?? "env-configured",
          network,
          protocolVersion: 30,
          protocolName: "Bell",
          contracts: {
            pqGuardian: snapshot.guardianContractId,
            pqGuardianLinks: formatContractLinks(
              snapshot.guardianContractId,
              stellarNet,
            ),
            pqGuardianPublicKeySha256: activeVault.guardianPublicKeySha256,
            orbitGuardAccount: snapshot.accountContractId,
            orbitGuardAccountLinks: formatContractLinks(
              snapshot.accountContractId,
              stellarNet,
            ),
            token: config.tokenContractId,
          },
          merchants: {
            allowlisted: activeVault.allowlistedMerchant,
            untrusted: activeVault.untrustedMerchant,
          },
          pricesXlm: prices,
          sponsoredFeePayer: config.serverFeePayer?.publicKey() ?? null,
          demoScenariosReady: Boolean(activeVault.agentRunner),
          provisioningTransactions: activeVault.provisioningTransactions,
          activeVault: toVaultSummary(activeVault),
          vaults: listVaultSummaries(),
          accountState: snapshot,
        });
        return;
      }

      // 2) GET /api/account/state (warm-cached by default; ?refresh=1 forces live RPC)
      if (method === "GET" && pathname === "/api/account/state") {
        const activeVault = getActiveVault();
        const refreshParam = urlObj.searchParams.get("refresh");
        const forceRefresh = refreshParam === "1" || refreshParam === "true";
        const snapshot = await getVaultSnapshotCached(activeVault, {
          forceRefresh,
          staleMs: SNAPSHOT_STALE_MS,
        });
        sendJson(res, 200, {
          ok: true,
          account: snapshot,
          merchants: {
            allowlisted: activeVault.allowlistedMerchant,
            untrusted: activeVault.untrustedMerchant,
          },
          activeVault: toVaultSummary(activeVault),
          vaults: listVaultSummaries(),
          revokedAgentKeys: activeVault.tracker.getRevokedAgentKeys(),
          recentActivity: activeVault.tracker.getRecentActivity(),
          streamSessions: activeVault.tracker.getSessions(),
        });
        return;
      }

      // 2b) GET /api/vaults
      if (method === "GET" && pathname === "/api/vaults") {
        const activeVault = getActiveVault();
        sendJson(res, 200, {
          ok: true,
          activeVaultId: activeVault.id,
          activeVault: toVaultSummary(activeVault),
          vaults: listVaultSummaries(),
        });
        return;
      }

      // 2c) POST /api/vaults/select
      if (method === "POST" && pathname === "/api/vaults/select") {
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        const requestedId =
          typeof body.vaultId === "string" ? body.vaultId.trim() : "";
        const target = vaults.get(requestedId);
        if (!target) {
          sendJson(res, 404, {
            ok: false,
            error: "VAULT_NOT_FOUND",
            detail: `Vault "${requestedId}" does not exist.`,
          });
          return;
        }

        activeVaultId = target.id;
        const snapshot = await getVaultSnapshotCached(target, {
          staleMs: SNAPSHOT_STALE_MS,
        });
        sendJson(res, 200, {
          ok: true,
          activeVaultId: target.id,
          vault: toVaultSummary(target),
          vaults: listVaultSummaries(),
          accountState: snapshot,
          merchants: {
            allowlisted: target.allowlistedMerchant,
            untrusted: target.untrustedMerchant,
          },
          revokedAgentKeys: target.tracker.getRevokedAgentKeys(),
          recentActivity: target.tracker.getRecentActivity(),
          streamSessions: target.tracker.getSessions(),
        });
        return;
      }

      // 2d) POST /api/vault/provision (True Non-Custodial Deployment — public key only!)
      if (method === "POST" && pathname === "/api/vault/provision") {
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        // Security guardrail: reject if client accidentally sent a secret key!
        if (
          "guardianSecretKeyHex" in body ||
          "guardianSecretKey" in body ||
          "guardianSeedHex" in body
        ) {
          sendJson(res, 400, {
            ok: false,
            error: "NON_CUSTODIAL_VIOLATION",
            detail:
              "Never transmit ML-DSA-65 private keys or seeds to /api/vault/provision. Send ONLY guardianPublicKeyHex (1,952 bytes).",
          });
          return;
        }

        let guardianPublicKey: Uint8Array;
        let dailyLimitXlm: string;
        let maxPerTxXlm: string;
        let fundAccountXlm: string;
        let allowlist: string[];

        try {
          guardianPublicKey = parseHexOfExactLength(
            body.guardianPublicKeyHex,
            ML_DSA_65_PUBLIC_KEY_LEN,
            "INVALID_GUARDIAN_PUBLIC_KEY",
            "guardianPublicKeyHex",
          );
          dailyLimitXlm =
            body.dailyLimitXlm !== undefined
              ? validatePositiveXlmAmount(body.dailyLimitXlm, "dailyLimitXlm")
              : "20";
          maxPerTxXlm =
            body.maxPerTxXlm !== undefined
              ? validatePositiveXlmAmount(body.maxPerTxXlm, "maxPerTxXlm")
              : "5";
          fundAccountXlm =
            body.fundAccountXlm !== undefined
              ? validatePositiveXlmAmount(body.fundAccountXlm, "fundAccountXlm")
              : "50";
          if (xlmToStroops(maxPerTxXlm) > xlmToStroops(dailyLimitXlm)) {
            throw new PolicyValidationError(
              "INVALID_POLICY",
              `maxPerTxXlm (${maxPerTxXlm} XLM) cannot exceed dailyLimitXlm (${dailyLimitXlm} XLM).`,
            );
          }
          allowlist =
            body.allowlist !== undefined
              ? validateAllowlistInput(body.allowlist)
              : [config.allowlistedMerchant];
          if (allowlist.length === 0) {
            allowlist = [config.allowlistedMerchant];
          }
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const label =
          typeof body.label === "string" && body.label.trim().length > 0
            ? body.label.trim().slice(0, 48)
            : `Non-Custodial Vault #${vaultSeq + 1}`;

        const provisioner =
          config.vaultProvisioner ?? defaultNonCustodialVaultProvisioner;

        const provisioned = await provisioner({
          guardianPublicKey,
          dailyLimitStroops: xlmToStroops(dailyLimitXlm),
          maxPerTxStroops: xlmToStroops(maxPerTxXlm),
          allowlist,
          fundAccountStroops: xlmToStroops(fundAccountXlm),
          rpcUrl,
          networkPassphrase,
          network: stellarNet,
          tokenContractId: config.tokenContractId,
          fallbackFeePayer: defaultFeePayer,
        });

        const vaultId = `vault_nc_${++vaultSeq}`;
        const vaultTracker = new SandboxStateTracker(stellarNet);
        const allowlistedMerchant = allowlist[0] ?? config.allowlistedMerchant;
        const untrustedMerchant = config.untrustedMerchant;

        // NOTE: guardianSecretKey is intentionally UNDEFINED — backend has zero access to ML-DSA-65 private key!
        const vaultAgentRunner = new OrbitGuardAgentRunner({
          baseUrl: boundOrigin,
          orbitGuardClient: provisioned.orbitGuardClient,
          agentKeypair: provisioned.agentKeypair,
          feePayerKeypair: provisioned.feePayerKeypair,
          guardianSecretKey: undefined,
          tokenContractId: config.tokenContractId,
          untrustedMerchant,
        });

        const newVault: ManagedVaultRecord = {
          id: vaultId,
          label,
          custodyMode: "non-custodial",
          accountContractId: provisioned.accountContractId,
          guardianContractId: provisioned.guardianContractId,
          guardianPublicKeySha256: provisioned.guardianPublicKeySha256,
          allowlistedMerchant,
          untrustedMerchant,
          hasServerGuardianKey: false,
          createdAt: new Date().toISOString(),
          client: provisioned.orbitGuardClient,
          tracker: vaultTracker,
          agentRunner: vaultAgentRunner,
          feePayerKeypair: provisioned.feePayerKeypair,
          provisioningTransactions: provisioned.provisioningTransactions,
          pendingRotatedAgentKeys: new Map(),
        };

        vaults.set(newVault.id, newVault);
        activeVaultId = newVault.id;

        const accountTx = provisioned.provisioningTransactions.find((tx) =>
          tx.action.includes("orbitguard_account"),
        );
        vaultTracker.record({
          kind: "PQ_GOVERNANCE_CONFIRMED",
          category: "governance",
          status: "settled",
          custody: "NON-CUSTODIAL",
          endpoint: "/api/vault/provision",
          scenario: "non_custodial_vault_provision",
          summary: `[NON-CUSTODIAL] Deployed Testnet vault "${label}" bound to browser ML-DSA-65 public key (${provisioned.guardianPublicKeySha256.slice(0, 12)}...); private key never left browser.`,
          txHash: accountTx?.txHash,
          ledger: accountTx?.ledger,
        });

        const snapshot = await refreshVaultSnapshot(newVault);
        sendJson(res, 200, {
          ok: true,
          vault: toVaultSummary(newVault),
          vaults: listVaultSummaries(),
          accountState: snapshot,
          merchants: {
            allowlisted: newVault.allowlistedMerchant,
            untrusted: newVault.untrustedMerchant,
          },
          provisioningTransactions: provisioned.provisioningTransactions,
        });
        return;
      }

      // 2e) POST /api/vault/attach (Inspect / Attach any existing Testnet OrbitGuardAccount)
      if (method === "POST" && pathname === "/api/vault/attach") {
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        let accountContractId: string;
        let guardianContractId: string | undefined;
        try {
          accountContractId = validateContractAddress(
            body.accountContractId,
            "accountContractId",
          );
          if (
            typeof body.guardianContractId === "string" &&
            body.guardianContractId.trim().length > 0
          ) {
            guardianContractId = validateContractAddress(
              body.guardianContractId,
              "guardianContractId",
            );
          }
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const label =
          typeof body.label === "string" && body.label.trim().length > 0
            ? body.label.trim().slice(0, 48)
            : `Attached ${accountContractId.slice(0, 6)}...${accountContractId.slice(-4)}`;

        // Reuse existing vault if already registered
        let existingVault: ManagedVaultRecord | undefined;
        for (const v of vaults.values()) {
          if (v.accountContractId === accountContractId) {
            existingVault = v;
            break;
          }
        }

        if (existingVault) {
          if (typeof body.label === "string" && body.label.trim().length > 0) {
            existingVault.label = label;
          }
          activeVaultId = existingVault.id;
          const snapshot = await getVaultSnapshotCached(existingVault, {
            staleMs: SNAPSHOT_STALE_MS,
          });
          sendJson(res, 200, {
            ok: true,
            vault: toVaultSummary(existingVault),
            vaults: listVaultSummaries(),
            accountState: snapshot,
            merchants: {
              allowlisted: existingVault.allowlistedMerchant,
              untrusted: existingVault.untrustedMerchant,
            },
          });
          return;
        }

        const attachedClient = config.attachClientFactory
          ? config.attachClientFactory({
              accountContractId,
              guardianContractId,
              rpcUrl,
              networkPassphrase,
              network: stellarNet,
            })
          : new OrbitGuardClient({
              accountContractId,
              guardianContractId,
              rpcUrl,
              networkPassphrase,
              network: stellarNet,
            });

        let snapshot: SerializedAccountSnapshot;
        try {
          snapshot = serializeSnapshot(
            await attachedClient.getSnapshot(config.tokenContractId),
          );
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : "Failed to read OrbitGuardAccount state from Stellar RPC.";
          sendJson(res, 400, {
            ok: false,
            error: "ATTACH_CONTRACT_READ_FAILED",
            detail: `Unable to read on-chain OrbitGuardAccount state for ${accountContractId}: ${message}`,
          });
          return;
        }

        const attachedVault: ManagedVaultRecord = {
          id: `vault_ext_${++vaultSeq}`,
          label,
          custodyMode: "external-watch",
          accountContractId: snapshot.accountContractId,
          guardianContractId: snapshot.guardianContractId,
          guardianPublicKeySha256: null,
          allowlistedMerchant:
            snapshot.allowlist[0] ?? config.allowlistedMerchant,
          untrustedMerchant: config.untrustedMerchant,
          hasServerGuardianKey: false,
          createdAt: new Date().toISOString(),
          client: attachedClient,
          tracker: new SandboxStateTracker(stellarNet),
          agentRunner: undefined,
          feePayerKeypair: defaultFeePayer,
          provisioningTransactions: [],
          pendingRotatedAgentKeys: new Map(),
        };

        vaults.set(attachedVault.id, attachedVault);
        storeVaultSnapshot(attachedVault, snapshot);
        activeVaultId = attachedVault.id;

        sendJson(res, 200, {
          ok: true,
          vault: toVaultSummary(attachedVault),
          vaults: listVaultSummaries(),
          accountState: snapshot,
          merchants: {
            allowlisted: attachedVault.allowlistedMerchant,
            untrusted: attachedVault.untrustedMerchant,
          },
        });
        return;
      }

      // 2f) POST /api/governance/prepare (Non-Custodial Digest Preparation)
      if (method === "POST" && pathname === "/api/governance/prepare") {
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        const action = body.action as GovernanceActionKind;
        if (!VALID_GOVERNANCE_ACTIONS.has(action)) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_GOVERNANCE_ACTION",
            supportedActions: [...VALID_GOVERNANCE_ACTIONS],
          });
          return;
        }

        let targetVault: ManagedVaultRecord;
        try {
          const requestedAccount =
            typeof body.accountContractId === "string" &&
            body.accountContractId.trim().length > 0
              ? validateContractAddress(
                  body.accountContractId,
                  "accountContractId",
                )
              : undefined;
          targetVault = resolveTargetVault(requestedAccount);
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const rawParams =
          typeof body.params === "object" &&
          body.params !== null &&
          !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {};

        const expiresInSeconds =
          typeof body.expiresInSeconds === "number" &&
          Number.isFinite(body.expiresInSeconds) &&
          body.expiresInSeconds >= 30 &&
          body.expiresInSeconds <= 3600
            ? Math.floor(body.expiresInSeconds)
            : 300;

        try {
          if (action === "freeze" || action === "unfreeze") {
            const prepared = await targetVault.client.prepareGovernanceAction({
              action,
              expiresInSeconds,
            });
            sendJson(res, 200, {
              ok: true,
              prepared: {
                action: prepared.action,
                accountContractId: prepared.accountContractId,
                guardianContractId: prepared.guardianContractId,
                networkPassphrase: prepared.networkPassphrase,
                fips204Context: prepared.fips204Context,
                nonce: prepared.nonce.toString(),
                expiresAt: prepared.expiresAt.toString(),
                actionDigestHex: prepared.actionDigestHex,
              },
            });
            return;
          }

          if (action === "rotate_agent_key") {
            let newAgentPublicKey: Uint8Array;
            if (typeof rawParams.newAgentPublicKeyHex === "string") {
              newAgentPublicKey = parseHexOfExactLength(
                rawParams.newAgentPublicKeyHex,
                32,
                "INVALID_AGENT_PUBLIC_KEY",
                "params.newAgentPublicKeyHex",
              );
            } else {
              const candidateKp = Keypair.random();
              newAgentPublicKey = Uint8Array.from(candidateKp.rawPublicKey());
              const pubHex = bytesToHex(newAgentPublicKey);
              targetVault.pendingRotatedAgentKeys.set(pubHex, candidateKp);
            }

            const newAgentPublicKeyHex = bytesToHex(newAgentPublicKey);
            const prepared = await targetVault.client.prepareGovernanceAction({
              action: "rotate_agent_key",
              expiresInSeconds,
              newAgentPublicKey,
            });

            sendJson(res, 200, {
              ok: true,
              prepared: {
                action: prepared.action,
                accountContractId: prepared.accountContractId,
                guardianContractId: prepared.guardianContractId,
                networkPassphrase: prepared.networkPassphrase,
                fips204Context: prepared.fips204Context,
                nonce: prepared.nonce.toString(),
                expiresAt: prepared.expiresAt.toString(),
                actionDigestHex: prepared.actionDigestHex,
                params: {
                  newAgentPublicKeyHex,
                },
              },
            });
            return;
          }

          // action === "update_policy"
          const currentSnapshot = await refreshVaultSnapshot(targetVault);
          const dailyLimitXlm =
            rawParams.dailyLimitXlm !== undefined
              ? validatePositiveXlmAmount(
                  rawParams.dailyLimitXlm,
                  "params.dailyLimitXlm",
                )
              : currentSnapshot.policy.dailyLimitXlm;
          const maxPerTxXlm =
            rawParams.maxPerTxXlm !== undefined
              ? validatePositiveXlmAmount(
                  rawParams.maxPerTxXlm,
                  "params.maxPerTxXlm",
                )
              : currentSnapshot.policy.maxPerTxXlm;

          const dailyLimitStroops = xlmToStroops(dailyLimitXlm);
          const maxPerTxStroops = xlmToStroops(maxPerTxXlm);
          if (maxPerTxStroops > dailyLimitStroops) {
            throw new PolicyValidationError(
              "INVALID_POLICY",
              `maxPerTxXlm (${maxPerTxXlm} XLM) cannot exceed dailyLimitXlm (${dailyLimitXlm} XLM).`,
            );
          }

          const currentAllowlist = currentSnapshot.allowlist;
          const targetAllowlist =
            rawParams.allowlist !== undefined
              ? validateAllowlistInput(rawParams.allowlist)
              : currentAllowlist;
          const currentSet = new Set(currentAllowlist);
          const targetSet = new Set(targetAllowlist);
          const addMerchants = targetAllowlist.filter(
            (addr) => !currentSet.has(addr),
          );
          const removeMerchants = currentAllowlist.filter(
            (addr) => !targetSet.has(addr),
          );

          const prepared = await targetVault.client.prepareGovernanceAction({
            action: "update_policy",
            expiresInSeconds,
            dailyLimit: dailyLimitStroops,
            maxPerTx: maxPerTxStroops,
            addMerchants,
            removeMerchants,
          });

          sendJson(res, 200, {
            ok: true,
            prepared: {
              action: prepared.action,
              accountContractId: prepared.accountContractId,
              guardianContractId: prepared.guardianContractId,
              networkPassphrase: prepared.networkPassphrase,
              fips204Context: prepared.fips204Context,
              nonce: prepared.nonce.toString(),
              expiresAt: prepared.expiresAt.toString(),
              actionDigestHex: prepared.actionDigestHex,
              params: {
                dailyLimitXlm,
                maxPerTxXlm,
                dailyLimitStroops: dailyLimitStroops.toString(),
                maxPerTxStroops: maxPerTxStroops.toString(),
                allowlist: targetAllowlist,
                addMerchants,
                removeMerchants,
              },
            },
          });
          return;
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }
      }

      // 2g) POST /api/governance/submit (Non-Custodial Relayer Submission — signature only!)
      if (method === "POST" && pathname === "/api/governance/submit") {
        const started = Date.now();
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        const action = body.action as GovernanceActionKind;
        if (!VALID_GOVERNANCE_ACTIONS.has(action)) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_GOVERNANCE_ACTION",
            supportedActions: [...VALID_GOVERNANCE_ACTIONS],
          });
          return;
        }

        let targetVault: ManagedVaultRecord;
        let signature: Uint8Array;
        let nonce: bigint;
        let expiresAt: bigint;
        let newAgentPublicKey: Uint8Array | undefined;
        let dailyLimit: bigint | undefined;
        let maxPerTx: bigint | undefined;
        let addMerchants: string[] | undefined;
        let removeMerchants: string[] | undefined;

        const rawParams =
          typeof body.params === "object" &&
          body.params !== null &&
          !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {};

        try {
          const requestedAccount =
            typeof body.accountContractId === "string" &&
            body.accountContractId.trim().length > 0
              ? validateContractAddress(
                  body.accountContractId,
                  "accountContractId",
                )
              : undefined;
          targetVault = resolveTargetVault(requestedAccount);
          signature = parseHexOfExactLength(
            body.signatureHex,
            ML_DSA_65_SIGNATURE_LEN,
            "INVALID_SIGNATURE",
            "signatureHex",
          );
          nonce = parseU64Input(body.nonce, "nonce");
          expiresAt = parseU64Input(body.expiresAt, "expiresAt");

          if (action === "rotate_agent_key") {
            newAgentPublicKey = parseHexOfExactLength(
              rawParams.newAgentPublicKeyHex,
              32,
              "INVALID_AGENT_PUBLIC_KEY",
              "params.newAgentPublicKeyHex",
            );
          }

          if (action === "update_policy") {
            if (typeof rawParams.dailyLimitStroops === "string") {
              dailyLimit = BigInt(rawParams.dailyLimitStroops);
            } else if (rawParams.dailyLimitXlm !== undefined) {
              dailyLimit = xlmToStroops(
                validatePositiveXlmAmount(
                  rawParams.dailyLimitXlm,
                  "params.dailyLimitXlm",
                ),
              );
            } else {
              throw new PolicyValidationError(
                "INVALID_POLICY",
                "update_policy requires params.dailyLimitStroops or params.dailyLimitXlm.",
              );
            }

            if (typeof rawParams.maxPerTxStroops === "string") {
              maxPerTx = BigInt(rawParams.maxPerTxStroops);
            } else if (rawParams.maxPerTxXlm !== undefined) {
              maxPerTx = xlmToStroops(
                validatePositiveXlmAmount(
                  rawParams.maxPerTxXlm,
                  "params.maxPerTxXlm",
                ),
              );
            } else {
              throw new PolicyValidationError(
                "INVALID_POLICY",
                "update_policy requires params.maxPerTxStroops or params.maxPerTxXlm.",
              );
            }

            if (dailyLimit <= 0n || maxPerTx <= 0n || maxPerTx > dailyLimit) {
              throw new PolicyValidationError(
                "INVALID_POLICY",
                "Invalid policy limits: dailyLimit and maxPerTx must be positive and maxPerTx <= dailyLimit.",
              );
            }

            addMerchants =
              rawParams.addMerchants !== undefined
                ? validateAllowlistInput(rawParams.addMerchants)
                : [];
            removeMerchants =
              rawParams.removeMerchants !== undefined
                ? validateAllowlistInput(rawParams.removeMerchants)
                : [];
          }
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const relayerFeePayer = targetVault.feePayerKeypair ?? defaultFeePayer;
        if (!relayerFeePayer) {
          sendJson(res, 503, {
            ok: false,
            error: "RELAYER_FEE_PAYER_NOT_CONFIGURED",
            detail:
              "No Testnet fee-payer account is configured on this relayer to submit governance transactions.",
          });
          return;
        }

        const beforeState = await refreshVaultSnapshot(targetVault);
        const merchants = {
          allowlisted: targetVault.allowlistedMerchant,
          untrusted: targetVault.untrustedMerchant,
        };

        try {
          const govTx = await targetVault.client.submitSignedGovernanceAction({
            feePayerKeypair: relayerFeePayer,
            action,
            nonce,
            expiresAt,
            signature,
            newAgentPublicKey,
            dailyLimit,
            maxPerTx,
            addMerchants,
            removeMerchants,
          });

          let followUpPolicyError:
            | ReturnType<typeof parseContractError>
            | undefined;
          let oldAgentPublicKeyHex: string | undefined;
          let newAgentPublicKeyHex: string | undefined;

          if (
            action === "freeze" &&
            body.verifyBlockedAfterFreeze !== false &&
            targetVault.agentRunner
          ) {
            const blockedAttempt = await targetVault.agentRunner.payEndpoint({
              path: "/api/market-signal",
              body: { assetPair: "XLM/USDC", amountXlm: "1" },
            });
            if (!blockedAttempt.settled && blockedAttempt.policyError) {
              followUpPolicyError = blockedAttempt.policyError;
            }
          }

          if (action === "rotate_agent_key" && newAgentPublicKey) {
            newAgentPublicKeyHex = bytesToHex(newAgentPublicKey);
            const candidateKp =
              targetVault.pendingRotatedAgentKeys.get(newAgentPublicKeyHex);
            if (candidateKp && targetVault.agentRunner) {
              const oldAgent = targetVault.agentRunner.getAgentKeypair();
              oldAgentPublicKeyHex = bytesToHex(
                Uint8Array.from(oldAgent.rawPublicKey()),
              );
              targetVault.tracker.recordRevokedAgentKey(oldAgentPublicKeyHex);
              targetVault.agentRunner.setAgentKeypair(candidateKp);
              targetVault.pendingRotatedAgentKeys.delete(newAgentPublicKeyHex);

              if (!beforeState.frozen) {
                const oldAttempt = await targetVault.agentRunner.payEndpoint({
                  path: "/api/market-signal",
                  body: { assetPair: "XLM/USDC", amountXlm: "0.5" },
                  agentKeypairOverride: oldAgent,
                });
                followUpPolicyError = oldAttempt.policyError;
              }
            }
          }

          const afterState = await refreshVaultSnapshot(targetVault);
          const durationMs = Date.now() - started;

          const scenarioByAction: Record<GovernanceActionKind, string> = {
            freeze: "pq_freeze_and_block",
            unfreeze: "pq_unfreeze",
            rotate_agent_key: "pq_rotate_agent",
            update_policy: "pq_update_policy",
          };

          const summaryByAction: Record<GovernanceActionKind, string> = {
            freeze: followUpPolicyError
              ? `[NON-CUSTODIAL] Browser ML-DSA-65 signed freeze confirmed on-chain (nonce ${govTx.nonce}); immediate 1 XLM probe blocked (${followUpPolicyError.code} #${followUpPolicyError.contractErrorNumber ?? 1}).`
              : `[NON-CUSTODIAL] Browser ML-DSA-65 signed emergency freeze confirmed on-chain (nonce ${govTx.nonce}).`,
            unfreeze: `[NON-CUSTODIAL] Browser ML-DSA-65 signed unfreeze confirmed on-chain (nonce ${govTx.nonce}); agent spend restored.`,
            rotate_agent_key: `[NON-CUSTODIAL] Browser ML-DSA-65 signed agent key rotation confirmed on-chain (nonce ${govTx.nonce}); old agent key revoked.`,
            update_policy: `[NON-CUSTODIAL] Browser ML-DSA-65 signed policy update confirmed on-chain (nonce ${govTx.nonce}): ${afterState.policy.dailyLimitXlm} XLM daily, ${afterState.policy.maxPerTxXlm} XLM per-tx, ${afterState.allowlist.length} merchant${afterState.allowlist.length === 1 ? "" : "s"}.`,
          };

          const summary = summaryByAction[action];

          targetVault.tracker.record({
            kind: "PQ_GOVERNANCE_CONFIRMED",
            category: "governance",
            status: "settled",
            custody: "NON-CUSTODIAL",
            endpoint: "/api/governance/submit",
            scenario: scenarioByAction[action],
            summary,
            txHash: govTx.txHash,
            ledger: govTx.ledger,
            policyError: followUpPolicyError,
          });

          sendJson(res, 200, {
            ok: true,
            custody: "NON-CUSTODIAL",
            result: {
              action,
              custody: "NON-CUSTODIAL",
              category: "governance",
              status:
                action === "freeze" && followUpPolicyError
                  ? "BLOCKED_ON_CHAIN"
                  : "GOVERNANCE_CONFIRMED",
              passed: true,
              summary,
              txHash: govTx.txHash,
              ledger: govTx.ledger,
              links: govTx.links,
              nonce: govTx.nonce.toString(),
              expiresAt: govTx.expiresAt.toString(),
              digestHex: govTx.digestHex,
              policyError: followUpPolicyError,
              ...(oldAgentPublicKeyHex ? { oldAgentPublicKeyHex } : {}),
              ...(newAgentPublicKeyHex ? { newAgentPublicKeyHex } : {}),
              beforeState,
              afterState,
              durationMs,
            },
            accountState: afterState,
            merchants,
          });
          return;
        } catch (err) {
          const decoded =
            err instanceof OrbitGuardPolicyError
              ? parseContractError(err)
              : parseContractError(err, { scope: "guardian" });
          const afterState = await refreshVaultSnapshot(targetVault);
          targetVault.tracker.record({
            kind: "POLICY_REJECTION",
            category: "governance",
            status: "rejected",
            custody: "NON-CUSTODIAL",
            endpoint: "/api/governance/submit",
            summary: `[NON-CUSTODIAL] Browser ML-DSA-65 ${action} rejected on-chain (${decoded.code}): ${decoded.reason}`,
            policyError: decoded,
          });
          sendJson(res, 403, {
            ok: false,
            custody: "NON-CUSTODIAL",
            error: decoded.code,
            detail: decoded.reason,
            policyError: decoded,
            accountState: afterState,
            merchants,
          });
          return;
        }
      }

      // 3) POST /api/market-signal (Allowlisted Merchant MPP 402 Charge)
      if (method === "POST" && pathname === "/api/market-signal") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const amountXlm = sanitizeAmountXlm(
          body.amountXlm,
          prices.marketSignal,
        );
        const assetPair =
          typeof body.assetPair === "string" ? body.assetPair : "XLM/USDC";

        const mppxInstance =
          activeVault.allowlistedMerchant === config.allowlistedMerchant
            ? mppxAllowlisted
            : createMppxServerForRecipient(activeVault.allowlistedMerchant);

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/market-signal",
          mppxInstance,
          amountXlm,
          description: `OrbitGuard Verified Market Signal (${assetPair})`,
          tracker: activeVault.tracker,
          onAuthorized: (settlement) => {
            if (settlement) {
              activeVault.tracker.record({
                kind: "MPP_PAYMENT_SETTLED",
                category: "payment",
                status: "settled",
                endpoint: "/api/market-signal",
                summary: `Settled ${stroopsToXlm(settlement.amountStroops)} XLM to allowlisted market-signal merchant`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
              void refreshVaultSnapshot(activeVault).catch(() => {});
            }
            return {
              ok: true,
              endpoint: "/api/market-signal",
              merchant: activeVault.allowlistedMerchant,
              signal: {
                assetPair,
                regime: "PROTOCOL_30_LIQUIDITY_EXPANSION",
                confidence: 0.91,
                generatedAt: new Date().toISOString(),
                note: "Delivered after verified Stellar MPP 402 on-chain settlement via OrbitGuardAccount.__check_auth",
              },
              settlement: settlement
                ? {
                    txHash: settlement.txHash,
                    ledger: settlement.ledger,
                    amountStroops: settlement.amountStroops.toString(),
                    amountXlm: stroopsToXlm(settlement.amountStroops),
                    sponsored: settlement.sponsored,
                    links: formatTxLinks(settlement.txHash, stellarNet),
                  }
                : null,
            };
          },
        });
        return;
      }

      // 4) POST /api/stream-inference (Allowlisted Metered / Session-Style Endpoint)
      if (method === "POST" && pathname === "/api/stream-inference") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const chunkPriceXlm = sanitizeAmountXlm(
          body.chunkPriceXlm,
          prices.streamInferenceChunk,
        );
        const sessionId =
          typeof body.sessionId === "string" && body.sessionId.trim()
            ? body.sessionId.trim()
            : `session_${Date.now()}`;
        const chunkIndex =
          typeof body.chunkIndex === "number" && body.chunkIndex >= 1
            ? Math.floor(body.chunkIndex)
            : 1;
        const prompt =
          typeof body.prompt === "string"
            ? body.prompt
            : "Protocol 30 agent policy telemetry";

        const mppxInstance =
          activeVault.allowlistedMerchant === config.allowlistedMerchant
            ? mppxAllowlisted
            : createMppxServerForRecipient(activeVault.allowlistedMerchant);

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/stream-inference",
          mppxInstance,
          amountXlm: chunkPriceXlm,
          description: `OrbitGuard Metered Inference Chunk #${chunkIndex} (${sessionId})`,
          tracker: activeVault.tracker,
          onAuthorized: (settlement) => {
            const session = settlement
              ? activeVault.tracker.recordStreamChunk({
                  sessionId,
                  amountStroops: settlement.amountStroops,
                  txHash: settlement.txHash,
                })
              : null;
            if (settlement) {
              activeVault.tracker.record({
                kind: "MPP_STREAM_CHUNK_SETTLED",
                category: "payment",
                status: "settled",
                endpoint: "/api/stream-inference",
                summary: `Settled inference chunk #${chunkIndex} (${stroopsToXlm(settlement.amountStroops)} XLM) for session ${sessionId}`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
              void refreshVaultSnapshot(activeVault).catch(() => {});
            }
            return {
              ok: true,
              endpoint: "/api/stream-inference",
              merchant: activeVault.allowlistedMerchant,
              sessionId,
              chunkIndex,
              tokenChunk: `[chunk #${chunkIndex}] Policy-bounded analysis for "${prompt.slice(0, 64)}" verified on Stellar Protocol 30.`,
              sessionMeter: session,
              settlement: settlement
                ? {
                    txHash: settlement.txHash,
                    ledger: settlement.ledger,
                    amountStroops: settlement.amountStroops.toString(),
                    amountXlm: stroopsToXlm(settlement.amountStroops),
                    links: formatTxLinks(settlement.txHash, stellarNet),
                  }
                : null,
            };
          },
        });
        return;
      }

      // 5) POST /api/untrusted-vendor (Non-Allowlisted Merchant MPP 402 Charge)
      if (method === "POST" && pathname === "/api/untrusted-vendor") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const amountXlm = sanitizeAmountXlm(
          body.amountXlm,
          prices.untrustedVendor,
        );

        const mppxInstance =
          activeVault.untrustedMerchant === config.untrustedMerchant
            ? mppxUntrusted
            : createMppxServerForRecipient(activeVault.untrustedMerchant);

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/untrusted-vendor",
          mppxInstance,
          amountXlm,
          description: "Untrusted Third-Party Vendor API (Not Allowlisted)",
          tracker: activeVault.tracker,
          onAuthorized: (settlement) => {
            if (settlement) {
              activeVault.tracker.record({
                kind: "MPP_PAYMENT_SETTLED",
                category: "payment",
                status: "settled",
                endpoint: "/api/untrusted-vendor",
                summary: `Settled ${stroopsToXlm(settlement.amountStroops)} XLM to allowlisted vendor (${activeVault.untrustedMerchant.slice(0, 6)}...${activeVault.untrustedMerchant.slice(-4)})`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
              void refreshVaultSnapshot(activeVault).catch(() => {});
            }
            return {
              ok: true,
              endpoint: "/api/untrusted-vendor",
              merchant: activeVault.untrustedMerchant,
              warning:
                "Settled because this vendor address is currently present on the smart account allowlist.",
              settlement: settlement
                ? {
                    txHash: settlement.txHash,
                    ledger: settlement.ledger,
                    amountStroops: settlement.amountStroops.toString(),
                    amountXlm: stroopsToXlm(settlement.amountStroops),
                    links: formatTxLinks(settlement.txHash, stellarNet),
                  }
                : null,
            };
          },
        });
        return;
      }

      // 5a) POST /api/mpp/custom-charge (Dynamic HTTP 402 MPP Charge for Custom Payment Probe)
      if (method === "POST" && pathname === "/api/mpp/custom-charge") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        let amountXlm: string;
        let merchantAddress: string;
        try {
          amountXlm = validatePositiveXlmAmount(body.amountXlm, "amountXlm");
          merchantAddress = validateStellarAddress(
            body.merchantAddress,
            "merchantAddress",
          );
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const memo =
          typeof body.memo === "string" && body.memo.trim().length > 0
            ? body.memo.trim().slice(0, 64)
            : undefined;

        const mppxDynamic = createMppxServerForRecipient(merchantAddress);
        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/payment/custom",
          mppxInstance: mppxDynamic,
          amountXlm,
          description: memo
            ? `OrbitGuard Custom Probe (${memo})`
            : `OrbitGuard Custom Probe (${amountXlm} XLM)`,
          tracker: activeVault.tracker,
          onAuthorized: (settlement) => {
            if (settlement) {
              activeVault.tracker.record({
                kind: "MPP_PAYMENT_SETTLED",
                category: "payment",
                status: "settled",
                endpoint: "/api/payment/custom",
                scenario: "custom_payment_probe",
                summary: `Custom Probe settled ${stroopsToXlm(settlement.amountStroops)} XLM to ${merchantAddress.slice(0, 6)}...${merchantAddress.slice(-4)}${memo ? ` (${memo})` : ""} via OrbitGuardAccount.__check_auth.`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
              void refreshVaultSnapshot(activeVault).catch(() => {});
            }
            return {
              ok: true,
              endpoint: "/api/payment/custom",
              merchantAddress,
              amountXlm,
              ...(memo ? { memo } : {}),
              settlement: settlement
                ? {
                    txHash: settlement.txHash,
                    ledger: settlement.ledger,
                    amountStroops: settlement.amountStroops.toString(),
                    amountXlm: stroopsToXlm(settlement.amountStroops),
                    sponsored: settlement.sponsored,
                    links: formatTxLinks(settlement.txHash, stellarNet),
                  }
                : null,
            };
          },
        });
        return;
      }

      // 5a-2) POST /api/payment/custom (Custom Payment & Merchant Probe Orchestrator)
      if (method === "POST" && pathname === "/api/payment/custom") {
        const started = Date.now();
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail:
              err instanceof Error ? err.message : "Invalid JSON request body.",
          });
          return;
        }

        let amountXlm: string;
        let merchantAddress: string;
        try {
          amountXlm = validatePositiveXlmAmount(body.amountXlm, "amountXlm");
          merchantAddress = validateStellarAddress(
            body.merchantAddress,
            "merchantAddress",
          );
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        const memo =
          typeof body.memo === "string" && body.memo.trim().length > 0
            ? body.memo.trim().slice(0, 64)
            : undefined;

        if (!activeVault.agentRunner) {
          sendJson(res, 503, {
            ok: false,
            error: "AGENT_SIGNER_NOT_CONFIGURED",
            detail:
              "Active vault is in watch-only mode without a sandbox agent signer. Switch to Default Sandbox or a Non-Custodial Vault to send custom payment probes.",
          });
          return;
        }

        const beforeState = await refreshVaultSnapshot(activeVault);
        const attempt = await activeVault.agentRunner.payEndpoint({
          path: "/api/mpp/custom-charge",
          body: { amountXlm, merchantAddress, ...(memo ? { memo } : {}) },
        });
        const afterState = await refreshVaultSnapshot(activeVault);
        const durationMs = Date.now() - started;
        const merchants = {
          allowlisted: activeVault.allowlistedMerchant,
          untrusted: activeVault.untrustedMerchant,
        };

        if (attempt.settled && attempt.txHash) {
          const settlementObj =
            typeof attempt.responseBody === "object" &&
            attempt.responseBody !== null &&
            "settlement" in attempt.responseBody
              ? ((
                  attempt.responseBody as {
                    settlement?: { ledger?: number } | null;
                  }
                ).settlement ?? null)
              : null;

          sendJson(res, 200, {
            ok: true,
            result: {
              scenario: "custom_payment_probe",
              passed: true,
              status: "SETTLED",
              httpStatus: attempt.httpStatus,
              amountXlm,
              merchantAddress,
              ...(memo ? { memo } : {}),
              txHash: attempt.txHash,
              ledger: settlementObj?.ledger,
              links: attempt.links,
              summary: `Custom Probe settled ${amountXlm} XLM to ${merchantAddress.slice(0, 6)}...${merchantAddress.slice(-4)} via HTTP 402 & OrbitGuardAccount.__check_auth.`,
              beforeState,
              afterState,
              durationMs,
            },
            accountState: afterState,
            merchants,
          });
          return;
        }

        const decoded =
          attempt.policyError ??
          parseContractError("Custom payment probe rejected on-chain.", {
            scope: "account",
          });
        const isBlocked = decoded.isPolicyRejection;
        const summary = isBlocked
          ? `Custom Probe blocked ${amountXlm} XLM to ${merchantAddress.slice(0, 6)}...${merchantAddress.slice(-4)} on-chain (${decoded.code}${decoded.contractErrorNumber !== null ? ` #${decoded.contractErrorNumber}` : ""}); 0 XLM moved.`
          : `Custom Probe failed (${decoded.code}): ${decoded.reason}`;

        activeVault.tracker.record({
          kind: "POLICY_REJECTION",
          category: "policy",
          status: "rejected",
          endpoint: "/api/payment/custom",
          scenario: "custom_payment_probe",
          summary,
          amountXlm,
          recipient: merchantAddress,
          policyError: decoded,
        });

        sendJson(res, 200, {
          ok: true,
          result: {
            scenario: "custom_payment_probe",
            passed: isBlocked,
            status: isBlocked ? "BLOCKED_ON_CHAIN" : "FAILED",
            httpStatus: attempt.httpStatus,
            amountXlm,
            merchantAddress,
            ...(memo ? { memo } : {}),
            policyError: decoded,
            summary,
            beforeState,
            afterState,
            durationMs,
          },
          accountState: afterState,
          merchants,
        });
        return;
      }

      // 5b) POST /api/policy/update (ML-DSA-65 On-Chain Spending Policy Update — Sandbox Demo Key)
      if (method === "POST" && pathname === "/api/policy/update") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        let body: Record<string, unknown>;
        try {
          body = parseJsonStrict(rawBody);
        } catch (err) {
          const message =
            err instanceof Error
              ? err.message
              : "Request body must be valid JSON.";
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_JSON",
            detail: message,
          });
          return;
        }

        const hasDaily = body.dailyLimitXlm !== undefined;
        const hasPerTx = body.maxPerTxXlm !== undefined;
        const hasAllowlist = body.allowlist !== undefined;

        if (!hasDaily && !hasPerTx && !hasAllowlist) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_POLICY_REQUEST",
            detail:
              "Provide at least one of dailyLimitXlm, maxPerTxXlm, or allowlist.",
          });
          return;
        }

        let dailyLimitXlm: string | undefined;
        let maxPerTxXlm: string | undefined;
        let allowlist: string[] | undefined;

        try {
          if (hasDaily) {
            dailyLimitXlm = validatePositiveXlmAmount(
              body.dailyLimitXlm,
              "dailyLimitXlm",
            );
          }
          if (hasPerTx) {
            maxPerTxXlm = validatePositiveXlmAmount(
              body.maxPerTxXlm,
              "maxPerTxXlm",
            );
          }
          if (dailyLimitXlm !== undefined && maxPerTxXlm !== undefined) {
            if (xlmToStroops(maxPerTxXlm) > xlmToStroops(dailyLimitXlm)) {
              throw new PolicyValidationError(
                "INVALID_POLICY",
                `maxPerTxXlm (${maxPerTxXlm} XLM) cannot exceed dailyLimitXlm (${dailyLimitXlm} XLM).`,
              );
            }
          }
          if (hasAllowlist) {
            allowlist = validateAllowlistInput(body.allowlist);
          }
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          throw err;
        }

        if (!activeVault.agentRunner) {
          sendJson(res, 503, {
            ok: false,
            error: "DEMO_SIGNERS_NOT_CONFIGURED",
            detail:
              "Start the sandbox with demo signers (or use /api/governance/prepare + /api/governance/submit for non-custodial vaults).",
          });
          return;
        }

        try {
          const result = await activeVault.agentRunner.updatePolicy({
            dailyLimitXlm,
            maxPerTxXlm,
            allowlist,
          });
          if (result.afterState) {
            storeVaultSnapshot(activeVault, result.afterState);
          }

          const merchants = {
            allowlisted: activeVault.allowlistedMerchant,
            untrusted: activeVault.untrustedMerchant,
          };

          if (result.status === "settled") {
            activeVault.tracker.record({
              kind: "PQ_GOVERNANCE_CONFIRMED",
              category: "governance",
              status: "settled",
              custody: "SANDBOX",
              endpoint: "/api/policy/update",
              scenario: "pq_update_policy",
              summary: result.summary,
              txHash: result.txHash,
              ledger: result.ledger,
            });

            sendJson(res, 200, {
              ok: true,
              result,
              accountState: result.afterState,
              merchants,
            });
            return;
          }

          activeVault.tracker.record({
            kind: "POLICY_REJECTION",
            category: "governance",
            status: "rejected",
            custody: "SANDBOX",
            endpoint: "/api/policy/update",
            scenario: "pq_update_policy",
            summary: result.summary,
            policyError: result.policyError,
          });

          sendJson(res, 403, {
            ok: false,
            error: result.policyError?.code ?? "POLICY_UPDATE_REJECTED",
            detail: result.summary,
            result,
            accountState: result.afterState,
            merchants,
          });
          return;
        } catch (err) {
          if (err instanceof PolicyValidationError) {
            sendJson(res, 400, {
              ok: false,
              error: err.code,
              detail: err.message,
            });
            return;
          }
          if (err instanceof GuardianKeyUnavailableError) {
            sendJson(res, 503, {
              ok: false,
              error: "GUARDIAN_KEY_NOT_CONFIGURED",
              detail: err.message,
            });
            return;
          }
          throw err;
        }
      }

      // 6) POST /api/demo/run-scenario (Orchestration Endpoint for M2 & M3 Web Console)
      if (method === "POST" && pathname === "/api/demo/run-scenario") {
        const activeVault = getActiveVault();
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const scenario = body.scenario as DemoScenarioName;

        if (!VALID_SCENARIOS.has(scenario)) {
          sendJson(res, 400, {
            ok: false,
            error: "INVALID_SCENARIO",
            supportedScenarios: [...VALID_SCENARIOS],
          });
          return;
        }

        if (!activeVault.agentRunner) {
          sendJson(res, 503, {
            ok: false,
            error: "DEMO_SIGNERS_NOT_CONFIGURED",
            detail:
              "Start the sandbox with demo signers (or ephemeral provisioning) to execute /api/demo/run-scenario.",
          });
          return;
        }

        const result: ScenarioExecutionResult =
          await activeVault.agentRunner.runScenario({
            scenario,
            amountXlm:
              typeof body.amountXlm === "string" ? body.amountXlm : undefined,
            chunks: typeof body.chunks === "number" ? body.chunks : undefined,
            prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          });
        if (result.afterState) {
          storeVaultSnapshot(activeVault, result.afterState);
        }

        if (
          scenario === "pq_freeze_and_block" ||
          scenario === "pq_unfreeze" ||
          scenario === "pq_rotate_agent" ||
          scenario === "pq_rotate_and_unfreeze"
        ) {
          const oldKey = result.details?.oldAgentPublicKeyHex;
          if (typeof oldKey === "string") {
            activeVault.tracker.recordRevokedAgentKey(oldKey);
          }
          activeVault.tracker.record({
            kind: "PQ_GOVERNANCE_CONFIRMED",
            custody: "SANDBOX",
            scenario,
            summary: result.summary,
            txHash: result.txHash,
            ledger: result.ledger,
            policyError: result.policyError,
          });
        } else if (
          result.status === "BLOCKED_ON_CHAIN" ||
          result.policyError?.isPolicyRejection
        ) {
          activeVault.tracker.record({
            kind: "POLICY_REJECTION",
            scenario,
            summary: result.summary,
            policyError: result.policyError,
          });
        }

        sendJson(res, 200, { ok: result.passed, result });
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: "NOT_FOUND",
        routes: [
          "GET /api/health",
          "GET /api/account/state",
          "GET /api/vaults",
          "POST /api/vaults/select",
          "POST /api/vault/provision",
          "POST /api/vault/attach",
          "POST /api/governance/prepare",
          "POST /api/governance/submit",
          "POST /api/payment/custom",
          "POST /api/market-signal",
          "POST /api/stream-inference",
          "POST /api/untrusted-vendor",
          "POST /api/policy/update",
          "POST /api/demo/run-scenario",
        ],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, {
        ok: false,
        error: "INTERNAL_ERROR",
        detail: message,
      });
    }
  });

  // Warm initial snapshot before opening HTTP port so the first /api/health returns in <20ms
  try {
    await refreshVaultSnapshot(defaultVault);
  } catch {
    // Allow boot to continue if RPC is transiently unreachable; first request will retry
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const actualPort = addr.port;
  boundOrigin = `http://${host}:${actualPort}`;

  if (config.demoSigners) {
    defaultVault.agentRunner = new OrbitGuardAgentRunner({
      baseUrl: boundOrigin,
      orbitGuardClient: config.orbitGuardClient,
      agentKeypair: config.demoSigners.agentKeypair,
      feePayerKeypair: config.demoSigners.feePayerKeypair,
      guardianSecretKey: config.demoSigners.guardianSecretKey,
      tokenContractId: config.tokenContractId,
      untrustedMerchant: config.untrustedMerchant,
    });
  }

  return {
    server,
    url: boundOrigin,
    port: actualPort,
    tracker: defaultTracker,
    agentRunner: defaultVault.agentRunner,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

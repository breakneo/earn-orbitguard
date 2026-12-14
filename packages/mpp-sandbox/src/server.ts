import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Keypair } from "@stellar/stellar-sdk";
import { Credential } from "mppx";
import { Mppx as MppxServer, Store } from "mppx/server";
import {
  type OrbitGuardClient,
  OrbitGuardPolicyError,
  type StellarNetworkName,
  formatContractLinks,
  formatTxLinks,
  parseContractError,
  stroopsToXlm,
} from "@orbitguard/sdk";
import {
  orbitguardStellarChargeServer,
  type MppSettlementAdapter,
  type MppSettlementResult,
  type StellarCaip2Network,
} from "./mpp-method.js";
import { SandboxStateTracker } from "./activity.js";
import {
  OrbitGuardAgentRunner,
  serializeSnapshot,
  type DemoScenarioName,
  type ScenarioExecutionResult,
} from "./agent.js";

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
  provisioningTransactions?: Array<{
    action: string;
    txHash: string;
    ledger: number;
    stellarExpertUrl: string;
    horizonUrl?: string;
  }>;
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

/**
 * Starts the OrbitGuard MPP-Protected API Server + Control/Orchestration API.
 */
export async function startSandboxServer(
  config: SandboxServerConfig,
): Promise<RunningSandboxServer> {
  const host = config.host ?? "127.0.0.1";
  const requestedPort = config.port ?? 3042;
  const network = config.network ?? "stellar:testnet";
  const stellarNet: StellarNetworkName =
    network === "stellar:pubnet" ? "public" : "testnet";

  const prices = {
    marketSignal: config.defaultPricesXlm?.marketSignal ?? "1.5",
    streamInferenceChunk: config.defaultPricesXlm?.streamInferenceChunk ?? "0.5",
    untrustedVendor: config.defaultPricesXlm?.untrustedVendor ?? "1",
  };

  const tracker = new SandboxStateTracker(stellarNet);
  const store = Store.memory();

  const settlementsByChallenge = new Map<string, MppSettlementResult>();
  const rejectionsByChallenge = new Map<string, OrbitGuardPolicyError>();

  const mppxAllowlisted = MppxServer.create({
    secretKey: config.mppSecretKey,
    methods: [
      orbitguardStellarChargeServer({
        currency: config.tokenContractId,
        recipient: config.allowlistedMerchant,
        store,
        network,
        rpcUrl: config.rpcUrl ?? config.orbitGuardClient.rpcUrl,
        networkPassphrase:
          config.networkPassphrase ?? config.orbitGuardClient.networkPassphrase,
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

  const mppxUntrusted = MppxServer.create({
    secretKey: config.mppSecretKey,
    methods: [
      orbitguardStellarChargeServer({
        currency: config.tokenContractId,
        recipient: config.untrustedMerchant,
        store,
        network,
        rpcUrl: config.rpcUrl ?? config.orbitGuardClient.rpcUrl,
        networkPassphrase:
          config.networkPassphrase ?? config.orbitGuardClient.networkPassphrase,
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

  let boundOrigin = `http://${host}:${requestedPort}`;
  let agentRunner: OrbitGuardAgentRunner | undefined;

  const handleMppChargeRoute = async (params: {
    req: IncomingMessage;
    res: ServerResponse;
    rawBody: string;
    endpoint: string;
    mppxInstance: typeof mppxAllowlisted;
    amountXlm: string;
    description: string;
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

      // 1) GET /api/health
      if (method === "GET" && pathname === "/api/health") {
        const snapshot = serializeSnapshot(
          await config.orbitGuardClient.getSnapshot(config.tokenContractId),
        );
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
            pqGuardianPublicKeySha256: config.guardianPublicKeySha256 ?? null,
            orbitGuardAccount: snapshot.accountContractId,
            orbitGuardAccountLinks: formatContractLinks(
              snapshot.accountContractId,
              stellarNet,
            ),
            token: config.tokenContractId,
          },
          merchants: {
            allowlisted: config.allowlistedMerchant,
            untrusted: config.untrustedMerchant,
          },
          pricesXlm: prices,
          sponsoredFeePayer: config.serverFeePayer?.publicKey() ?? null,
          demoScenariosReady: Boolean(agentRunner),
          provisioningTransactions: config.provisioningTransactions ?? [],
          accountState: snapshot,
        });
        return;
      }

      // 2) GET /api/account/state
      if (method === "GET" && pathname === "/api/account/state") {
        const snapshot = serializeSnapshot(
          await config.orbitGuardClient.getSnapshot(config.tokenContractId),
        );
        sendJson(res, 200, {
          ok: true,
          account: snapshot,
          merchants: {
            allowlisted: config.allowlistedMerchant,
            untrusted: config.untrustedMerchant,
          },
          revokedAgentKeys: tracker.getRevokedAgentKeys(),
          recentActivity: tracker.getRecentActivity(),
          streamSessions: tracker.getSessions(),
        });
        return;
      }

      // 3) POST /api/market-signal (Allowlisted Merchant MPP 402 Charge)
      if (method === "POST" && pathname === "/api/market-signal") {
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const amountXlm = sanitizeAmountXlm(
          body.amountXlm,
          prices.marketSignal,
        );
        const assetPair =
          typeof body.assetPair === "string" ? body.assetPair : "XLM/USDC";

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/market-signal",
          mppxInstance: mppxAllowlisted,
          amountXlm,
          description: `OrbitGuard Verified Market Signal (${assetPair})`,
          onAuthorized: (settlement) => {
            if (settlement) {
              tracker.record({
                kind: "MPP_PAYMENT_SETTLED",
                endpoint: "/api/market-signal",
                summary: `Settled ${stroopsToXlm(settlement.amountStroops)} XLM to allowlisted market-signal merchant`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
            }
            return {
              ok: true,
              endpoint: "/api/market-signal",
              merchant: config.allowlistedMerchant,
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

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/stream-inference",
          mppxInstance: mppxAllowlisted,
          amountXlm: chunkPriceXlm,
          description: `OrbitGuard Metered Inference Chunk #${chunkIndex} (${sessionId})`,
          onAuthorized: (settlement) => {
            const session = settlement
              ? tracker.recordStreamChunk({
                  sessionId,
                  amountStroops: settlement.amountStroops,
                  txHash: settlement.txHash,
                })
              : null;
            if (settlement) {
              tracker.record({
                kind: "MPP_STREAM_CHUNK_SETTLED",
                endpoint: "/api/stream-inference",
                summary: `Settled inference chunk #${chunkIndex} (${stroopsToXlm(settlement.amountStroops)} XLM) for session ${sessionId}`,
                amountStroops: settlement.amountStroops.toString(),
                amountXlm: stroopsToXlm(settlement.amountStroops),
                recipient: settlement.recipient,
                txHash: settlement.txHash,
                ledger: settlement.ledger,
              });
            }
            return {
              ok: true,
              endpoint: "/api/stream-inference",
              merchant: config.allowlistedMerchant,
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
        const rawBody = await readRawBody(req);
        const body = parseJsonSafe(rawBody);
        const amountXlm = sanitizeAmountXlm(
          body.amountXlm,
          prices.untrustedVendor,
        );

        await handleMppChargeRoute({
          req,
          res,
          rawBody,
          endpoint: "/api/untrusted-vendor",
          mppxInstance: mppxUntrusted,
          amountXlm,
          description: "Untrusted Third-Party Vendor API (Not Allowlisted)",
          onAuthorized: (settlement) => ({
            ok: true,
            endpoint: "/api/untrusted-vendor",
            merchant: config.untrustedMerchant,
            warning:
              "This response should only appear if untrustedMerchant was explicitly added to allowlist.",
            settlement: settlement
              ? {
                  txHash: settlement.txHash,
                  ledger: settlement.ledger,
                  amountStroops: settlement.amountStroops.toString(),
                  links: formatTxLinks(settlement.txHash, stellarNet),
                }
              : null,
          }),
        });
        return;
      }

      // 6) POST /api/demo/run-scenario (Orchestration Endpoint for M2 & M3 Web Console)
      if (method === "POST" && pathname === "/api/demo/run-scenario") {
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

        if (!agentRunner) {
          sendJson(res, 503, {
            ok: false,
            error: "DEMO_SIGNERS_NOT_CONFIGURED",
            detail:
              "Start the sandbox with demo signers (or ephemeral provisioning) to execute /api/demo/run-scenario.",
          });
          return;
        }

        const result: ScenarioExecutionResult = await agentRunner.runScenario({
          scenario,
          amountXlm:
            typeof body.amountXlm === "string" ? body.amountXlm : undefined,
          chunks: typeof body.chunks === "number" ? body.chunks : undefined,
          prompt: typeof body.prompt === "string" ? body.prompt : undefined,
        });

        if (
          scenario === "pq_freeze_and_block" ||
          scenario === "pq_unfreeze" ||
          scenario === "pq_rotate_agent" ||
          scenario === "pq_rotate_and_unfreeze"
        ) {
          const oldKey = result.details?.oldAgentPublicKeyHex;
          if (typeof oldKey === "string") {
            tracker.recordRevokedAgentKey(oldKey);
          }
          tracker.record({
            kind: "PQ_GOVERNANCE_CONFIRMED",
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
          tracker.record({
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
          "POST /api/market-signal",
          "POST /api/stream-inference",
          "POST /api/untrusted-vendor",
          "POST /api/demo/run-scenario",
        ],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { ok: false, error: "INTERNAL_ERROR", detail: message });
    }
  });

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
    agentRunner = new OrbitGuardAgentRunner({
      baseUrl: boundOrigin,
      orbitGuardClient: config.orbitGuardClient,
      agentKeypair: config.demoSigners.agentKeypair,
      feePayerKeypair: config.demoSigners.feePayerKeypair,
      guardianSecretKey: config.demoSigners.guardianSecretKey,
      tokenContractId: config.tokenContractId,
    });
  }

  return {
    server,
    url: boundOrigin,
    port: actualPort,
    tracker,
    agentRunner,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

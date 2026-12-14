import { afterEach, describe, expect, it } from "vitest";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import { Mppx as MppxClient } from "mppx/client";
import { Receipt } from "mppx";
import {
  NATIVE_XLM_SAC_TESTNET,
  OrbitGuardPolicyError,
  TESTNET_DEPLOYMENTS,
  TESTNET_NETWORK_PASSPHRASE,
  parseContractError,
  type OrbitGuardAccountSnapshot,
  type OrbitGuardClient,
} from "@orbitguard/sdk";
import {
  addressFromDidPkh,
  orbitguardStellarChargeClient,
  parseSacTransferTransaction,
  startSandboxServer,
  type RunningSandboxServer,
} from "../src/index.js";

function makeFakeSnapshot(
  accountContractId: string,
  guardianContractId: string,
  allowlistedMerchant: string,
): OrbitGuardAccountSnapshot {
  return {
    accountContractId,
    accountLinks: {
      stellarExpert: `https://stellar.expert/explorer/testnet/contract/${accountContractId}`,
      stellarLab: `https://lab.stellar.org/r/testnet/contract/${accountContractId}`,
    },
    guardianContractId,
    guardianLinks: {
      stellarExpert: `https://stellar.expert/explorer/testnet/contract/${guardianContractId}`,
      stellarLab: `https://lab.stellar.org/r/testnet/contract/${guardianContractId}`,
    },
    config: {
      guardian: guardianContractId,
      agentPublicKeyHex: "aa".repeat(32),
      delegateAgent: null,
      token: NATIVE_XLM_SAC_TESTNET,
      frozen: false,
    },
    policy: {
      dailyLimit: 200_000_000n,
      maxPerTx: 50_000_000n,
      windowSeconds: 86_400n,
      merchantCount: 1,
    },
    spendState: {
      windowStart: 1_700_000_000n,
      windowSpent: 0n,
      remainingDaily: 200_000_000n,
      totalSpent: 0n,
      txCount: 0n,
      lastSpendTs: 0n,
      windowResetsAt: 1_700_086_400n,
    },
    allowlist: [allowlistedMerchant],
    guardianNonce: 0n,
    tokenBalanceStroops: 500_000_000n,
    ledgerSequence: 6_300_000,
    ledgerTimestamp: 1_700_000_000,
  };
}

function buildMockSacTransferXdr(params: {
  sourceKp: Keypair;
  fromContractId: string;
  toAddress: string;
  currency: string;
  amountStroops: bigint;
  sequence?: string;
}): string {
  const sourceAccount = new Account(
    params.sourceKp.publicKey(),
    params.sequence ?? "100",
  );
  const op = Operation.invokeContractFunction({
    contract: params.currency,
    function: "transfer",
    args: [
      new Address(params.fromContractId).toScVal(),
      new Address(params.toAddress).toScVal(),
      nativeToScVal(params.amountStroops, { type: "i128" }),
    ],
  });
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(180)
    .build();
  tx.sign(params.sourceKp);
  return tx.toXDR();
}

describe("MPP 402 Challenge / Credential Flow & Stellar XDR Verification", () => {
  let running: RunningSandboxServer | undefined;

  afterEach(async () => {
    if (running) {
      await running.close();
      running = undefined;
    }
  });

  it("validates CAIP-10 Stellar DIDs for both Soroban C-accounts and classic G-accounts", () => {
    const cAddr = TESTNET_DEPLOYMENTS.orbitGuardAccountContractId;
    const gAddr = Keypair.random().publicKey();
    expect(addressFromDidPkh(`did:pkh:stellar:testnet:${cAddr}`)).toBe(cAddr);
    expect(addressFromDidPkh(`did:pkh:stellar:testnet:${gAddr}`)).toBe(gAddr);
    expect(() => addressFromDidPkh("did:pkh:eip155:1:0x123")).toThrow();
    expect(() => addressFromDidPkh(undefined)).toThrow();
  });

  it("parses SAC transfer transactions accurately", () => {
    const sourceKp = Keypair.random();
    const merchant = Keypair.random().publicKey();
    const xdrB64 = buildMockSacTransferXdr({
      sourceKp,
      fromContractId: TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      toAddress: merchant,
      currency: NATIVE_XLM_SAC_TESTNET,
      amountStroops: 15_000_000n,
    });
    const tx = TransactionBuilder.fromXDR(xdrB64, TESTNET_NETWORK_PASSPHRASE);
    const parsed = parseSacTransferTransaction(tx as never);
    expect(parsed.contractId).toBe(NATIVE_XLM_SAC_TESTNET);
    expect(parsed.from).toBe(TESTNET_DEPLOYMENTS.orbitGuardAccountContractId);
    expect(parsed.to).toBe(merchant);
    expect(parsed.amount).toBe(15_000_000n);
  });

  it("negotiates full HTTP 402 -> Authorization: Payment -> 200 Payment-Receipt & blocks replays", async () => {
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();
    const feePayerKp = Keypair.random();
    const agentKp = Keypair.random();
    const accountId = TESTNET_DEPLOYMENTS.orbitGuardAccountContractId;
    const guardianId = TESTNET_DEPLOYMENTS.pqGuardianContractId;

    const mockClient = {
      accountContractId: accountId,
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      network: "testnet" as const,
      getSnapshot: async () =>
        makeFakeSnapshot(accountId, guardianId, allowlistedMerchant),
    } as unknown as OrbitGuardClient;

    let txSeq = 0;
    running = await startSandboxServer({
      host: "127.0.0.1",
      port: 0,
      mppSecretKey: "offline-test-secret-key-0123456789abcdef",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: mockClient,
      settlementAdapter: {
        async settlePullTransaction(params) {
          txSeq += 1;
          const fakeHash = `${txSeq}`.padStart(64, "a");
          return {
            txHash: fakeHash,
            ledger: 6_300_000 + txSeq,
            createdAt: 1_700_000_000 + txSeq * 5,
            from: params.expectedFrom,
            recipient: params.expectedRecipient,
            currency: params.expectedCurrency,
            amountStroops: params.expectedAmount,
            sponsored: false,
          };
        },
      },
    });

    // 1) Unpaid request returns 402 with standard MPP WWW-Authenticate header
    const unpaid = await fetch(`${running.url}/api/market-signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountXlm: "1.5" }),
    });
    expect(unpaid.status).toBe(402);
    const wwwAuth = unpaid.headers.get("www-authenticate");
    expect(wwwAuth).toBeTruthy();
    expect(wwwAuth).toContain("Payment");
    expect(wwwAuth).toContain('method="stellar"');
    expect(wwwAuth).toContain('intent="charge"');

    // 2) MPP client handles 402 automatically and receives 200 + Payment-Receipt
    let capturedAuthHeader: string | null = null;
    const mppx = MppxClient.create({
      polyfill: false,
      methods: [
        orbitguardStellarChargeClient({
          orbitGuardClient: mockClient,
          getAgentKeypair: () => agentKp,
          feePayerKeypair: feePayerKp,
          buildTransactionOverride: async ({
            currency,
            recipient,
            amountStroops,
          }) =>
            buildMockSacTransferXdr({
              sourceKp: feePayerKp,
              fromContractId: accountId,
              toAddress: recipient,
              currency,
              amountStroops,
              sequence: String(200 + txSeq),
            }),
        }),
      ],
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (headers.has("authorization")) {
          capturedAuthHeader = headers.get("authorization");
        }
        return fetch(input, init);
      },
    });

    const paid = await mppx.fetch(`${running.url}/api/market-signal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assetPair: "XLM/USDC", amountXlm: "1.5" }),
    });
    expect(paid.status).toBe(200);
    const receiptHeader = paid.headers.get("payment-receipt");
    expect(receiptHeader).toBeTruthy();
    const receipt = Receipt.deserialize(receiptHeader!);
    expect(receipt.method).toBe("stellar");
    expect(receipt.status).toBe("success");
    expect(receipt.reference).toBe("1".padStart(64, "a"));

    const body = (await paid.json()) as {
      ok: boolean;
      settlement: { txHash: string; amountXlm: string };
    };
    expect(body.ok).toBe(true);
    expect(body.settlement.txHash).toBe("1".padStart(64, "a"));
    expect(body.settlement.amountXlm).toBe("1.5");

    // 3) Replaying the exact same Authorization header must be rejected!
    expect(capturedAuthHeader).toBeTruthy();
    const replay = await fetch(`${running.url}/api/market-signal`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: capturedAuthHeader!,
      },
      body: JSON.stringify({ assetPair: "XLM/USDC", amountXlm: "1.5" }),
    });
    expect(replay.status).toBeGreaterThanOrEqual(400);

    // 4) Metered /api/stream-inference tracks cumulative session chunks!
    const chunk1 = await mppx.fetch(`${running.url}/api/stream-inference`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_unit_1",
        chunkIndex: 1,
        chunkPriceXlm: "0.5",
      }),
    });
    expect(chunk1.status).toBe(200);
    const chunk2 = await mppx.fetch(`${running.url}/api/stream-inference`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_unit_1",
        chunkIndex: 2,
        chunkPriceXlm: "0.5",
      }),
    });
    expect(chunk2.status).toBe(200);
    const chunk2Body = (await chunk2.json()) as {
      sessionMeter: { chunksSettled: number; cumulativeXlm: string };
    };
    expect(chunk2Body.sessionMeter.chunksSettled).toBe(2);
    expect(chunk2Body.sessionMeter.cumulativeXlm).toBe("1");
  });

  it("surfaces on-chain policy rejection errors cleanly on server rejection", async () => {
    const allowlistedMerchant = Keypair.random().publicKey();
    const untrustedMerchant = Keypair.random().publicKey();
    const feePayerKp = Keypair.random();
    const agentKp = Keypair.random();
    const accountId = TESTNET_DEPLOYMENTS.orbitGuardAccountContractId;
    const guardianId = TESTNET_DEPLOYMENTS.pqGuardianContractId;

    const mockClient = {
      accountContractId: accountId,
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      network: "testnet" as const,
      getSnapshot: async () =>
        makeFakeSnapshot(accountId, guardianId, allowlistedMerchant),
    } as unknown as OrbitGuardClient;

    running = await startSandboxServer({
      host: "127.0.0.1",
      port: 0,
      mppSecretKey: "offline-test-secret-key-0123456789abcdef",
      tokenContractId: NATIVE_XLM_SAC_TESTNET,
      allowlistedMerchant,
      untrustedMerchant,
      orbitGuardClient: mockClient,
      settlementAdapter: {
        async settlePullTransaction(params) {
          if (params.expectedRecipient !== allowlistedMerchant) {
            throw new OrbitGuardPolicyError(
              parseContractError("HostError: Error(Contract, #6)"),
            );
          }
          throw new Error("Should not reach");
        },
      },
    });

    const mppx = MppxClient.create({
      polyfill: false,
      methods: [
        orbitguardStellarChargeClient({
          orbitGuardClient: mockClient,
          getAgentKeypair: () => agentKp,
          feePayerKeypair: feePayerKp,
          buildTransactionOverride: async ({
            currency,
            recipient,
            amountStroops,
          }) =>
            buildMockSacTransferXdr({
              sourceKp: feePayerKp,
              fromContractId: accountId,
              toAddress: recipient,
              currency,
              amountStroops,
            }),
        }),
      ],
    });

    const rejected = await mppx.fetch(`${running.url}/api/untrusted-vendor`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountXlm: "1" }),
    });
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("x-orbitguard-policy-code")).toBe(
      "MERCHANT_NOT_ALLOWLISTED",
    );
    const errBody = (await rejected.json()) as {
      ok: boolean;
      error: string;
      policyError: { code: string; contractErrorNumber: number };
    };
    expect(errBody.ok).toBe(false);
    expect(errBody.policyError.code).toBe("MERCHANT_NOT_ALLOWLISTED");
    expect(errBody.policyError.contractErrorNumber).toBe(6);
  });
});

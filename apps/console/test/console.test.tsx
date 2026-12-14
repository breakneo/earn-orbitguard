import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { loadVerifiedBaseline } from "../src/data/verifiedSnapshot";
import type {
  RunScenarioResponse,
  SandboxAccountStateResponse,
  SandboxHealthResponse,
} from "../src/types";

describe("OrbitGuard Interactive Strategy Console", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders Verified Testnet Snapshot gracefully when sandbox is offline and runs Browser ML-DSA-65 Inspector", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("ECONNREFUSED"),
    );

    render(<App />);

    expect(screen.getByRole("heading", { level: 1, name: "OrbitGuard" })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId("sandbox-mode-pill")).toHaveTextContent(
        "STATIC SNAPSHOT",
      );
    });

    expect(
      screen.getByText(/Sandbox Offline: Showing Verified Testnet Snapshot/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("account-status-pill")).toHaveTextContent("ACTIVE");

    // Verify Stellar Expert links are present from docs/deployments.testnet.json
    const expertLinks = screen.getAllByRole("link", {
      name: /Stellar Expert/i,
    });
    expect(expertLinks.length).toBeGreaterThan(3);

    // Scenario buttons are accessible with aria-disabled="true" when offline
    const allowedBtn = screen.getByTestId("scenario-btn-allowed_payment");
    expect(allowedBtn).toHaveAttribute("aria-disabled", "true");

    // Browser-native ML-DSA-65 Inspector works offline with zero backend
    const pqButton = screen.getByTestId("pq-generate-sign-btn");
    await user.click(pqButton);

    expect(screen.getByTestId("pq-verify-status")).toHaveTextContent(
      "Valid FIPS 204 Signature",
    );
    expect(screen.getByTestId("pq-pubkey-size")).toHaveTextContent(
      "1,952 bytes",
    );
    expect(screen.getByTestId("pq-sig-size")).toHaveTextContent("3,309 bytes");

    // Tamper check proves 1-bit flip invalidates ML-DSA-65 signature
    const tamperButton = screen.getByTestId("pq-tamper-check-btn");
    await user.click(tamperButton);
    expect(screen.getByTestId("pq-tamper-result")).toHaveTextContent(
      /Tamper check passed/i,
    );
  });

  it("hydrates live sandbox state and executes interactive Testnet scenarios", async () => {
    const user = userEvent.setup();
    const baseline = loadVerifiedBaseline();
    let frozen = false;
    let windowSpentXlm = "0";
    let remainingDailyXlm = "20";
    let txCount = "0";
    let guardianNonce = "0";
    let revokedAgentKeys: string[] = [];

    const makeState = (): SandboxAccountStateResponse => ({
      ok: true,
      account: {
        ...baseline.account,
        frozen,
        guardianNonce,
        spendState: {
          ...baseline.account.spendState,
          windowSpentXlm,
          remainingDailyXlm,
          txCount,
        },
      },
      merchants: baseline.merchants,
      revokedAgentKeys,
      recentActivity: [],
      streamSessions: [],
    });

    const makeHealth = (): SandboxHealthResponse => ({
      ok: true,
      service: "@orbitguard/mpp-sandbox",
      mode: "ephemeral-provisioned",
      network: "stellar:testnet",
      protocolVersion: 30,
      protocolName: "Bell",
      contracts: {
        pqGuardian: baseline.account.guardianContractId,
        pqGuardianLinks: baseline.account.guardianLinks,
        orbitGuardAccount: baseline.account.accountContractId,
        orbitGuardAccountLinks: baseline.account.accountLinks,
        token: baseline.account.tokenContractId ?? "",
      },
      merchants: baseline.merchants,
      pricesXlm: {
        marketSignal: "1.5",
        streamInferenceChunk: "0.5",
        untrustedVendor: "1",
      },
      sponsoredFeePayer: null,
      demoScenariosReady: true,
      accountState: makeState().account,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify(makeHealth()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/account/state")) {
        return new Response(JSON.stringify(makeState()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/demo/run-scenario")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          scenario: string;
        };
        if (body.scenario === "allowed_payment") {
          windowSpentXlm = "1.5";
          remainingDailyXlm = "18.5";
          txCount = "1";
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "allowed_payment",
              passed: true,
              status: "SETTLED",
              summary: "Settled 1.5 XLM via MPP 402 Charge on Testnet.",
              txHash: "a".repeat(64),
              ledger: 6250001,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${"a".repeat(64)}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${"a".repeat(64)}`,
              },
              afterState: makeState().account,
              durationMs: 2420,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "pq_freeze_and_block") {
          frozen = true;
          guardianNonce = "1";
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "pq_freeze_and_block",
              passed: true,
              status: "BLOCKED_ON_CHAIN",
              summary:
                "ML-DSA-65 Guardian froze account on-chain and blocked follow-up payment.",
              txHash: "b".repeat(64),
              ledger: 6250002,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${"b".repeat(64)}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${"b".repeat(64)}`,
              },
              policyError: {
                code: "ACCOUNT_FROZEN",
                contractErrorNumber: 1,
                reason: "Account frozen by ML-DSA-65 Guardian",
                isPolicyRejection: true,
                rawError: "Error(Contract, #1)",
              },
              afterState: makeState().account,
              durationMs: 3180,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "pq_rotate_and_unfreeze") {
          frozen = false;
          guardianNonce = "3";
          revokedAgentKeys = ["11".repeat(32)];
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "pq_rotate_and_unfreeze",
              passed: true,
              status: "GOVERNANCE_CONFIRMED",
              summary: "Rotated AI agent key and unfroze account.",
              txHash: "c".repeat(64),
              ledger: 6250003,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${"c".repeat(64)}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${"c".repeat(64)}`,
              },
              afterState: makeState().account,
              durationMs: 4100,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }
      }
      return new Response("Not found", { status: 404 });
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId("sandbox-mode-pill")).toHaveTextContent(
        "LIVE TESTNET",
      );
    });

    // Run Allowed MPP Charge
    const chargeBtn = screen.getByTestId("scenario-btn-allowed_payment");
    expect(chargeBtn).not.toHaveAttribute("aria-disabled");
    await user.click(chargeBtn);

    await waitFor(() => {
      expect(
        within(screen.getByTestId("execution-inspector")).getByText(
          /Settled 1\.5 XLM via MPP 402 Charge/i,
        ),
      ).toBeInTheDocument();
    });

    // Run PQ Emergency Freeze
    await user.click(screen.getByTestId("scenario-btn-pq_freeze_and_block"));

    await waitFor(() => {
      expect(screen.getByTestId("account-status-pill")).toHaveTextContent(
        "PQ-FROZEN",
      );
    });
    expect(
      within(screen.getByTestId("execution-inspector")).getByText(
        "ACCOUNT_FROZEN #1",
      ),
    ).toBeInTheDocument();

    // Run PQ Rotate & Unfreeze
    await user.click(screen.getByTestId("scenario-btn-pq_rotate_and_unfreeze"));

    await waitFor(() => {
      expect(screen.getByTestId("account-status-pill")).toHaveTextContent(
        "ACTIVE",
      );
    });
    expect(screen.getAllByText("INVALID_AGENT_SIG").length).toBeGreaterThanOrEqual(2);
  });
});

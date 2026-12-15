import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { loadVerifiedBaseline } from "../src/data/verifiedSnapshot";
import type {
  ActivityEntry,
  PolicyUpdateResponse,
  RunScenarioResponse,
  SandboxAccountStateResponse,
  SandboxHealthResponse,
} from "../src/types";

describe("OrbitGuard Console V2 — Zero-Scroll Single-Screen Workspace", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders Snapshot mode cleanly, switches Audit Feed tabs, and opens PQ Lab & Integrate native <dialog> modals offline", async () => {
    const user = userEvent.setup();
    const baseline = loadVerifiedBaseline();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("ECONNREFUSED"),
    );

    render(<App />);

    expect(
      screen.getByRole("heading", { level: 1, name: "OrbitGuard" }),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId("sandbox-mode-pill")).toHaveTextContent(
        "SNAPSHOT",
      );
    });

    expect(screen.getByTestId("account-status-pill")).toHaveTextContent("ACTIVE");

    // Top execution status bar is present and 4-Act Tour is gracefully disabled offline
    const execBar = screen.getByTestId("execution-status-bar");
    expect(within(execBar).getByText(/Snapshot mode/i)).toBeInTheDocument();
    expect(screen.getByTestId("run-tour-btn")).toBeDisabled();

    // Audit Feed defaults to Live Session (0), and switches cleanly to Verified Baseline
    expect(screen.getByTestId("audit-tab-live")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(screen.getByTestId("audit-tab-verified"));
    expect(screen.getByTestId("audit-tab-verified")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      within(screen.getByTestId("audit-feed-list")).getAllByRole("link").length,
    ).toBeGreaterThan(3);

    // Action buttons stay accessible with aria-disabled="true" when offline
    expect(screen.getByTestId("scenario-btn-allowed_payment")).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // Open PQ Lab modal and execute offline FIPS 204 ML-DSA-65 signing + 1-bit tamper check
    await user.click(screen.getByTestId("open-pq-modal-btn"));
    const pqDialog = screen.getByTestId("pq-lab-modal");
    expect(pqDialog).toHaveAttribute("open");

    await user.click(screen.getByTestId("pq-generate-sign-btn"));
    expect(screen.getByTestId("pq-verify-status")).toHaveTextContent(
      "Valid FIPS 204 Signature",
    );
    expect(screen.getByTestId("pq-pubkey-size")).toHaveTextContent(
      "1,952 bytes",
    );
    expect(screen.getByTestId("pq-sig-size")).toHaveTextContent("3,309 bytes");

    await user.click(screen.getByTestId("pq-tamper-check-btn"));
    expect(screen.getByTestId("pq-tamper-result")).toHaveTextContent(
      /Tamper check passed/i,
    );

    await user.click(screen.getByTestId("pq-lab-modal-close"));
    expect(pqDialog).not.toHaveAttribute("open");

    // Open Integrate modal and verify live contract IDs in TypeScript snippet
    await user.click(screen.getByTestId("open-integrate-modal-btn"));
    const integrateDialog = screen.getByTestId("integrate-modal");
    expect(integrateDialog).toHaveAttribute("open");
    const codeSnippet = screen.getByTestId("integrate-code-snippet");
    expect(codeSnippet).toHaveTextContent(baseline.account.accountContractId);
    expect(codeSnippet).toHaveTextContent(baseline.account.guardianContractId);

    await user.click(screen.getByTestId("integrate-modal-close"));
    expect(integrateDialog).not.toHaveAttribute("open");
  });

  it("supports live Policy Settings ML-DSA-65 updates, Frozen Shield Lock framing, and Full 4-Act Tour orchestration", async () => {
    const user = userEvent.setup();
    const baseline = loadVerifiedBaseline();

    let frozen = false;
    let dailyLimitXlm = "20";
    let maxPerTxXlm = "5";
    let allowlist = [baseline.merchants.allowlisted];
    let windowSpentXlm = "0";
    let remainingDailyXlm = "20";
    let txCount = "0";
    let guardianNonce = "0";
    let revokedAgentKeys: string[] = [];
    const recentActivity: ActivityEntry[] = [];
    const executedScenarios: string[] = [];

    const makeState = (): SandboxAccountStateResponse => ({
      ok: true,
      account: {
        ...baseline.account,
        frozen,
        guardianNonce,
        allowlist: [...allowlist],
        policy: {
          ...baseline.account.policy,
          dailyLimitXlm,
          maxPerTxXlm,
          merchantCount: allowlist.length,
        },
        spendState: {
          ...baseline.account.spendState,
          windowSpentXlm,
          remainingDailyXlm,
          txCount,
        },
      },
      merchants: baseline.merchants,
      revokedAgentKeys: [...revokedAgentKeys],
      recentActivity: [...recentActivity],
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

      if (url.endsWith("/api/policy/update")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          dailyLimitXlm?: string;
          maxPerTxXlm?: string;
          allowlist?: string[];
        };
        if (body.dailyLimitXlm) dailyLimitXlm = body.dailyLimitXlm;
        if (body.maxPerTxXlm) maxPerTxXlm = body.maxPerTxXlm;
        if (body.allowlist) allowlist = [...body.allowlist];
        guardianNonce = String(Number(guardianNonce) + 1);
        const txHash = "9".repeat(64);
        recentActivity.unshift({
          id: `act_pol_${recentActivity.length}`,
          timestamp: new Date().toISOString(),
          kind: "PQ_GOVERNANCE_CONFIRMED",
          category: "governance",
          status: "settled",
          scenario: "pq_update_policy",
          summary: `ML-DSA-65 Guardian updated policy on-chain: ${dailyLimitXlm} XLM daily, ${maxPerTxXlm} XLM per-tx.`,
          txHash,
          ledger: 6250010,
          links: {
            stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
            stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
          },
        });
        const res: PolicyUpdateResponse = {
          ok: true,
          result: {
            category: "governance",
            status: "settled",
            passed: true,
            summary: `ML-DSA-65 Guardian updated policy on-chain: ${dailyLimitXlm} XLM daily, ${maxPerTxXlm} XLM per-tx.`,
            txHash,
            ledger: 6250010,
            links: {
              stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
              stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
            },
            nonce: guardianNonce,
            dailyLimitXlm,
            maxPerTxXlm,
            allowlist: [...allowlist],
            addedMerchants: allowlist.includes(baseline.merchants.untrusted)
              ? [baseline.merchants.untrusted]
              : [],
            removedMerchants: [],
            afterState: makeState().account,
            durationMs: 1850,
          },
          accountState: makeState().account,
          merchants: baseline.merchants,
        };
        return new Response(JSON.stringify(res), { status: 200 });
      }

      if (url.endsWith("/api/demo/run-scenario")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          scenario: string;
        };
        executedScenarios.push(body.scenario);

        if (body.scenario === "allowed_payment") {
          if (frozen) {
            const res: RunScenarioResponse = {
              ok: false,
              result: {
                scenario: "allowed_payment",
                passed: false,
                status: "FAILED",
                summary:
                  "Expected allowlisted payment to settle, but blocked: ACCOUNT_FROZEN",
                policyError: {
                  code: "ACCOUNT_FROZEN",
                  contractErrorNumber: 1,
                  reason: "Account frozen by ML-DSA-65 Guardian",
                  isPolicyRejection: true,
                  rawError: "Error(Contract, #1)",
                },
                afterState: makeState().account,
                durationMs: 740,
              },
            };
            return new Response(JSON.stringify(res), { status: 200 });
          }

          windowSpentXlm = "1.5";
          remainingDailyXlm = "23.5";
          txCount = "1";
          const txHash = "a".repeat(64);
          recentActivity.unshift({
            id: `act_pay_${recentActivity.length}`,
            timestamp: new Date().toISOString(),
            kind: "MPP_PAYMENT_SETTLED",
            scenario: "allowed_payment",
            summary: "Settled 1.5 XLM via MPP 402 Charge on Testnet.",
            amountXlm: "1.5",
            txHash,
            ledger: 6250011,
            links: {
              stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
              stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
            },
          });
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "allowed_payment",
              passed: true,
              status: "SETTLED",
              summary: "Settled 1.5 XLM via MPP 402 Charge on Testnet.",
              txHash,
              ledger: 6250011,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
              },
              afterState: makeState().account,
              durationMs: 2140,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "over_budget") {
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "over_budget",
              passed: true,
              status: "BLOCKED_ON_CHAIN",
              summary: "Blocked over-cap payment (PER_TX_CAP_EXCEEDED #4).",
              policyError: {
                code: "PER_TX_CAP_EXCEEDED",
                contractErrorNumber: 4,
                reason: "Exceeds max_per_tx",
                isPolicyRejection: true,
                rawError: "Error(Contract, #4)",
              },
              afterState: makeState().account,
              durationMs: 680,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "untrusted_merchant") {
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "untrusted_merchant",
              passed: true,
              status: "BLOCKED_ON_CHAIN",
              summary: "Blocked untrusted vendor (MERCHANT_NOT_ALLOWLISTED #6).",
              policyError: {
                code: "MERCHANT_NOT_ALLOWLISTED",
                contractErrorNumber: 6,
                reason: "Merchant not allowlisted",
                isPolicyRejection: true,
                rawError: "Error(Contract, #6)",
              },
              afterState: makeState().account,
              durationMs: 690,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "pq_freeze_and_block") {
          frozen = true;
          guardianNonce = String(Number(guardianNonce) + 1);
          const txHash = "b".repeat(64);
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "pq_freeze_and_block",
              passed: true,
              status: "BLOCKED_ON_CHAIN",
              summary:
                "ML-DSA-65 Guardian froze account on-chain and blocked follow-up payment.",
              txHash,
              ledger: 6250012,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
              },
              policyError: {
                code: "ACCOUNT_FROZEN",
                contractErrorNumber: 1,
                reason: "Account frozen",
                isPolicyRejection: true,
                rawError: "Error(Contract, #1)",
              },
              afterState: makeState().account,
              durationMs: 3120,
            },
          };
          return new Response(JSON.stringify(res), { status: 200 });
        }

        if (body.scenario === "pq_rotate_and_unfreeze") {
          frozen = false;
          guardianNonce = String(Number(guardianNonce) + 2);
          revokedAgentKeys = ["11".repeat(32)];
          const txHash = "c".repeat(64);
          const res: RunScenarioResponse = {
            ok: true,
            result: {
              scenario: "pq_rotate_and_unfreeze",
              passed: true,
              status: "GOVERNANCE_CONFIRMED",
              summary: "Rotated AI agent key and unfroze account.",
              txHash,
              ledger: 6250013,
              links: {
                stellarExpert: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
                stellarLab: `https://lab.stellar.org/r/testnet/tx/${txHash}`,
              },
              afterState: makeState().account,
              durationMs: 3890,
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

    // 1) Open Policy Settings via KPI Allowlist tile, raise limits & toggle Untrusted Vendor on-chain
    await user.click(screen.getByTestId("kpi-allowlist-btn"));
    const policyDialog = screen.getByTestId("policy-settings-modal");
    expect(policyDialog).toHaveAttribute("open");

    const dailyInput = screen.getByTestId("policy-daily-limit-input");
    const perTxInput = screen.getByTestId("policy-max-per-tx-input");
    await user.clear(dailyInput);
    await user.type(dailyInput, "30");
    await user.clear(perTxInput);
    await user.type(perTxInput, "7");
    await user.click(screen.getByTestId("toggle-untrusted-vendor-btn"));
    await user.click(screen.getByTestId("policy-submit-btn"));

    await waitFor(() => {
      expect(policyDialog).not.toHaveAttribute("open");
    });

    // Verify top execution bar, KPI strip, and Untrusted Vendor action card all updated!
    expect(screen.getByTestId("kpi-max-per-tx")).toHaveTextContent("7 XLM");
    expect(screen.getByTestId("kpi-allowlist-btn")).toHaveTextContent("2 Merchants");
    expect(screen.getByTestId("exec-view-tx-link")).toHaveAttribute(
      "href",
      expect.stringContaining("9".repeat(16)),
    );
    expect(
      screen.getByText(/Allowlisted via Policy \(Expect Settle\)/i),
    ).toBeInTheDocument();

    // 2) Trigger Emergency Freeze -> verify unmistakable Frozen Shield Lock banner renders
    await user.click(screen.getByTestId("scenario-btn-pq_freeze_and_block"));
    await waitFor(() => {
      expect(screen.getByTestId("account-status-pill")).toHaveTextContent(
        "PQ-FROZEN",
      );
    });
    expect(screen.getByTestId("frozen-lock-banner")).toHaveTextContent(
      /LOCKED BY ML-DSA-65 GUARDIAN/i,
    );

    // Restore via Rotate Key & Unfreeze -> verify ACTIVE + revoked badge
    await user.click(screen.getByTestId("scenario-btn-pq_rotate_and_unfreeze"));
    await waitFor(() => {
      expect(screen.getByTestId("account-status-pill")).toHaveTextContent(
        "ACTIVE",
      );
    });
    expect(screen.getByTestId("revoked-keys-badge")).toHaveTextContent("1 revoked");

    // 3) Run Full 4-Act Guided Demo Tour from top Execution Status Bar
    executedScenarios.length = 0;
    await user.click(screen.getByTestId("run-tour-btn"));

    await waitFor(() => {
      expect(
        within(screen.getByTestId("execution-status-bar")).getByText(
          /Full 4-Act Tour verified \(6\/6\)/i,
        ),
      ).toBeInTheDocument();
    });

    expect(executedScenarios).toEqual([
      "allowed_payment",
      "over_budget",
      "untrusted_merchant",
      "pq_freeze_and_block",
      "allowed_payment",
      "pq_rotate_and_unfreeze",
    ]);
  });
});

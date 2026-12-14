import { formatErrorTag, formatXlm, truncateMiddle } from "../lib/format";
import type {
  ConnectionMode,
  DemoScenarioName,
  ScenarioExecutionResult,
  SerializedAccountSnapshot,
} from "../types";
import {
  CheckCircleIcon,
  ExternalLinkIcon,
  KeyIcon,
  LockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "./Icons";

interface ScenarioDefinition {
  id: DemoScenarioName;
  title: string;
  target: string;
  description: string;
  expectedOutcome: string;
  tone: "ok" | "warn" | "danger" | "pq";
  actionLabel: string;
  payload: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
  };
}

interface ScenarioRunnerProps {
  account: SerializedAccountSnapshot;
  connectionMode: ConnectionMode;
  demoScenariosReady: boolean;
  runningScenario: DemoScenarioName | null;
  lastResult: ScenarioExecutionResult | null;
  lastError: string | null;
  onRunScenario: (payload: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
  }) => void;
  onOfflineClick: () => void;
}

export function ScenarioRunner({
  account,
  connectionMode,
  demoScenariosReady,
  runningScenario,
  lastResult,
  lastError,
  onRunScenario,
  onOfflineClick,
}: ScenarioRunnerProps) {
  const isLiveReady = connectionMode === "live" && demoScenariosReady;
  const maxPerTxNum = Number.parseFloat(account.policy.maxPerTxXlm) || 5;
  const overCapXlm = formatXlm(maxPerTxNum + 3);

  const scenarios: ScenarioDefinition[] = [
    {
      id: "allowed_payment",
      title: "Allowed MPP Charge (1.5 XLM)",
      target: "POST /api/market-signal",
      description: account.frozen
        ? "Account is currently PQ-frozen. Triggering this charge now proves live ACCOUNT_FROZEN #1 blocking on Testnet."
        : "Negotiates HTTP 402 Payment Required and settles 1.5 XLM through OrbitGuardAccount.__check_auth via CAP-71 AddressV2.",
      expectedOutcome: account.frozen
        ? "Blocked on-chain: ACCOUNT_FROZEN #1"
        : "Settles 1.5 XLM on Stellar Testnet",
      tone: account.frozen ? "danger" : "ok",
      actionLabel: account.frozen
        ? "Test Frozen Block (1.5 XLM)"
        : "Execute 1.5 XLM Charge",
      payload: { scenario: "allowed_payment", amountXlm: "1.5" },
    },
    {
      id: "stream_inference",
      title: "Metered Stream Inference (2 × 0.5 XLM)",
      target: "POST /api/stream-inference",
      description:
        "Pays two sequential metered inference chunks under a shared session while tracking cumulative rolling 24h budget on-chain.",
      expectedOutcome: "Settles 2 chunks (1.0 XLM total)",
      tone: "ok",
      actionLabel: "Run 2-Chunk Stream",
      payload: { scenario: "stream_inference", amountXlm: "0.5", chunks: 2 },
    },
    {
      id: "over_budget",
      title: "Over-Cap Attack (Exceeds max_per_tx)",
      target: `POST /api/market-signal (${overCapXlm} XLM)`,
      description: `Attempts an autonomous ${overCapXlm} XLM charge above the ${formatXlm(account.policy.maxPerTxXlm)} XLM per-transaction cap enforced inside Soroban.`,
      expectedOutcome: "Rejected: PER_TX_CAP_EXCEEDED #4 · 0 XLM moved",
      tone: "warn",
      actionLabel: `Probe ${overCapXlm} XLM Over-Cap`,
      payload: { scenario: "over_budget", amountXlm: String(maxPerTxNum + 3) },
    },
    {
      id: "untrusted_merchant",
      title: "Untrusted Merchant Attack",
      target: "POST /api/untrusted-vendor",
      description:
        "Attempts a 1.0 XLM MPP charge payable to an address absent from the smart account allowlist.",
      expectedOutcome: "Rejected: MERCHANT_NOT_ALLOWLISTED #6 · 0 XLM moved",
      tone: "warn",
      actionLabel: "Probe Untrusted Vendor",
      payload: { scenario: "untrusted_merchant", amountXlm: "1" },
    },
    {
      id: "pq_freeze_and_block",
      title: "PQ Emergency Freeze (ML-DSA-65)",
      target: "PqGuardian · context orbitguard-pq-v1",
      description:
        "Signs a FIPS 204 ML-DSA-65 governance digest, freezes the account on Testnet, and blocks immediate follow-up agent spend.",
      expectedOutcome: "Freezes account · blocks with ACCOUNT_FROZEN #1",
      tone: "danger",
      actionLabel: account.frozen
        ? "Re-verify PQ Freeze"
        : "Trigger ML-DSA-65 Freeze",
      payload: { scenario: "pq_freeze_and_block" },
    },
    {
      id: "pq_rotate_and_unfreeze",
      title: "PQ Rotate Agent Key & Unfreeze (ML-DSA-65)",
      target: "PqGuardian · rotate + unfreeze",
      description:
        "Rotates the compromised Ed25519 agent key via ML-DSA-65, unfreezes the account if frozen, and proves the old key is revoked.",
      expectedOutcome: "New agent active · old key INVALID_AGENT_SIG",
      tone: "pq",
      actionLabel: "Rotate Key & Restore Service",
      payload: { scenario: "pq_rotate_and_unfreeze" },
    },
  ];

  const handleCardAction = (item: ScenarioDefinition) => {
    if (!isLiveReady) {
      onOfflineClick();
      return;
    }
    if (runningScenario !== null) {
      return;
    }
    onRunScenario(item.payload);
  };

  const renderScenarioIcon = (tone: ScenarioDefinition["tone"]) => {
    switch (tone) {
      case "ok":
        return <ShieldCheckIcon />;
      case "warn":
        return <ShieldAlertIcon />;
      case "danger":
        return <LockIcon />;
      case "pq":
        return <KeyIcon />;
    }
  };

  const resultOutcomeTone = lastResult
    ? lastResult.status === "SETTLED"
      ? "ok"
      : lastResult.status === "GOVERNANCE_CONFIRMED"
        ? "pq"
        : lastResult.status === "BLOCKED_ON_CHAIN" ||
            lastResult.policyError?.isPolicyRejection
          ? "warn"
          : "danger"
    : null;

  const resultErrorTag = lastResult?.policyError
    ? formatErrorTag(
        lastResult.policyError.code,
        lastResult.policyError.contractErrorNumber,
      )
    : undefined;

  return (
    <section className="console-section" aria-labelledby="scenarios-heading">
      <div className="section-header">
        <div>
          <h2 id="scenarios-heading">Interactive Testnet Scenario Runner</h2>
          <p className="section-subtitle">
            Execute live HTTP 402 MPP charges, policy violation probes, and CAP-87 ML-DSA-65 governance overrides on Stellar Testnet.
          </p>
        </div>
        <div className="pipeline-caption" aria-hidden="true">
          <span>HTTP 402 Challenge</span>
          <span className="pipeline-arrow">→</span>
          <span>Soroban __check_auth</span>
          <span className="pipeline-arrow">→</span>
          <span>Testnet Settlement</span>
        </div>
      </div>

      <div className="scenario-grid">
        {scenarios.map((item) => {
          const isThisRunning = runningScenario === item.id;
          const isAnyRunning = runningScenario !== null;

          return (
            <article
              key={item.id}
              className={`scenario-card scenario-card--${item.tone}`}
            >
              <div className="scenario-card-head">
                <span className={`scenario-icon scenario-icon--${item.tone}`}>
                  {renderScenarioIcon(item.tone)}
                </span>
                <div>
                  <h3>{item.title}</h3>
                  <code className="scenario-target">{item.target}</code>
                </div>
              </div>

              <p className="scenario-desc">{item.description}</p>

              <p className="scenario-expectation">{item.expectedOutcome}</p>

              <div className="scenario-action-row">
                <button
                  type="button"
                  className={`btn-scenario btn-scenario--${item.tone}`}
                  aria-disabled={!isLiveReady || isAnyRunning ? "true" : undefined}
                  aria-busy={isThisRunning ? "true" : undefined}
                  onClick={() => handleCardAction(item)}
                  data-testid={`scenario-btn-${item.id}`}
                >
                  {isThisRunning ? (
                    <>
                      <span className="inline-spinner" aria-hidden="true" />
                      <span>Executing on Testnet...</span>
                    </>
                  ) : (
                    <span>{item.actionLabel}</span>
                  )}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Live Execution Feedback Panel */}
      <div
        className={`execution-inspector ${
          runningScenario
            ? "execution-inspector--running"
            : resultOutcomeTone
              ? `execution-inspector--${resultOutcomeTone}`
              : ""
        }`}
        aria-live="polite"
        data-testid="execution-inspector"
      >
        {runningScenario ? (
          <div className="execution-running">
            <div className="execution-running-top">
              <span className="inline-spinner" aria-hidden="true" />
              <strong>
                Running {runningScenario.replaceAll("_", " ")} against Stellar Testnet Protocol 30
              </strong>
            </div>
            <p className="execution-meta">
              Negotiating HTTP 402 MPP challenge, simulating Soroban __check_auth policy rules, and awaiting Testnet ledger confirmation.
            </p>
          </div>
        ) : lastError ? (
          <div className="execution-outcome">
            <div className="execution-head">
              <span className="inline-state inline-state--danger">
                <XCircleIcon />
                Request Error
              </span>
            </div>
            <p className="execution-summary">{lastError}</p>
          </div>
        ) : lastResult ? (
          <div className="execution-outcome">
            <div className="execution-head">
              <span
                className={`inline-state inline-state--${resultOutcomeTone ?? "ok"}`}
              >
                {resultOutcomeTone === "ok" || resultOutcomeTone === "pq" ? (
                  <CheckCircleIcon />
                ) : (
                  <ShieldAlertIcon />
                )}
                {lastResult.status === "SETTLED"
                  ? "Settled on Testnet"
                  : lastResult.status === "GOVERNANCE_CONFIRMED"
                    ? "PQ Governance Confirmed"
                    : lastResult.status === "BLOCKED_ON_CHAIN" ||
                        lastResult.policyError?.isPolicyRejection
                      ? "Blocked On-Chain"
                      : "Failed"}
              </span>

              {resultErrorTag ? (
                <code className="error-code-tag">{resultErrorTag}</code>
              ) : null}

              <span className="meta-hint tabular-nums">
                {lastResult.durationMs.toLocaleString("en-US")} ms
              </span>

              {lastResult.ledger ? (
                <span className="meta-hint tabular-nums">
                  Ledger #{lastResult.ledger.toLocaleString("en-US")}
                </span>
              ) : null}
            </div>

            <p className="execution-summary">{lastResult.summary}</p>

            {(lastResult.txHash ||
              (lastResult.secondaryTxHashes &&
                lastResult.secondaryTxHashes.length > 0)) ? (
              <div className="execution-links-row">
                {lastResult.txHash && lastResult.links ? (
                  <a
                    href={lastResult.links.stellarExpert}
                    target="_blank"
                    rel="noreferrer"
                    className="tx-link"
                    aria-label={`View transaction ${lastResult.txHash} on Stellar Expert`}
                  >
                    <span>
                      Tx <code className="mono-code">{truncateMiddle(lastResult.txHash, 8, 8)}</code> on Stellar Expert
                    </span>
                    <ExternalLinkIcon />
                  </a>
                ) : null}

                {lastResult.secondaryTxHashes?.map((sec) => (
                  <a
                    key={sec.txHash}
                    href={sec.links.stellarExpert}
                    target="_blank"
                    rel="noreferrer"
                    className="tx-link"
                    aria-label={`View ${sec.action} transaction ${sec.txHash} on Stellar Expert`}
                  >
                    <span>
                      {sec.action.replaceAll("_", " ")}{" "}
                      <code className="mono-code">{truncateMiddle(sec.txHash, 6, 6)}</code>
                    </span>
                    <ExternalLinkIcon />
                  </a>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="execution-idle">
            <p className="execution-summary">
              {isLiveReady
                ? "Sandbox connected. Select any scenario above to execute a real Stellar Testnet transaction or policy violation probe."
                : "Sandbox offline. Start the local stack with pnpm demo to unlock live Testnet scenario buttons, or test post-quantum signing directly below."}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

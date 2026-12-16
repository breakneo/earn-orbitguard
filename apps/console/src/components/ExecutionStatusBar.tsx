import { truncateMiddle } from "../lib/format";
import type {
  ConnectionMode,
  ExecutionVerdict,
  TourProgressState,
} from "../types";
import {
  CheckCircleIcon,
  ExternalLinkIcon,
  KeyIcon,
  PlayIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  StopIcon,
  XCircleIcon,
} from "./Icons";

export interface ExecutionStatusNotice {
  badge: string;
  text: string;
}

interface ExecutionStatusBarProps {
  connectionMode: ConnectionMode;
  demoScenariosReady: boolean;
  busyLabel: string | null;
  busyMode: "payment" | "governance";
  verdict: ExecutionVerdict | null;
  lastError: string | null;
  statusNotice?: ExecutionStatusNotice | null;
  tour: TourProgressState;
  onStartTour: () => void;
  onCancelTour: () => void;
}

export function ExecutionStatusBar({
  connectionMode,
  demoScenariosReady,
  busyLabel,
  busyMode,
  verdict,
  lastError,
  statusNotice = null,
  tour,
  onStartTour,
  onCancelTour,
}: ExecutionStatusBarProps) {
  const isConnecting = connectionMode === "connecting";
  const isRpcReadOnly = connectionMode === "rpc-readonly";
  const isLiveReady = connectionMode === "live" && demoScenariosReady;
  const isRunning = busyLabel !== null;

  const activeMode = isRunning
    ? busyMode
    : verdict?.mode ?? "payment";

  const step1Label =
    activeMode === "governance" ? "1. ML-DSA-65 Digest" : "1. HTTP 402";
  const step2Label =
    activeMode === "governance"
      ? "2. CAP-87 Verify"
      : "2. Soroban __check_auth";
  const step3Label = isRunning
    ? activeMode === "governance"
      ? "3. Confirming"
      : "3. Settled / Blocked"
    : lastError
      ? "3. Request Failed"
      : statusNotice
        ? `3. ${statusNotice.badge}`
        : verdict
          ? verdict.tone === "ok"
            ? "3. Settled"
            : verdict.tone === "pq"
              ? "3. Confirmed"
              : verdict.tone === "warn"
                ? "3. Blocked"
                : "3. Rejected"
          : "3. Settled / Blocked";

  const step1State = isRunning || verdict || lastError ? "done" : "idle";
  const step2State = isRunning
    ? "active"
    : verdict || lastError
      ? "done"
      : "idle";
  const step3State = isRunning
    ? "idle"
    : lastError
      ? "danger"
      : statusNotice
        ? "info"
        : verdict
          ? verdict.tone
          : "idle";

  const barToneClass = isRunning
    ? "exec-bar--running"
    : lastError
      ? "exec-bar--danger"
      : statusNotice
        ? "exec-bar--info"
        : verdict
          ? `exec-bar--${verdict.tone}`
          : "exec-bar--idle";

  return (
    <section
      className={`exec-bar ${barToneClass}`}
      aria-label="Live execution status"
      aria-live="polite"
      data-testid="execution-status-bar"
    >
      <div className="exec-bar-inner">
        <div className="exec-main">
          <div className="exec-top-line">
            <ol className="pipeline-steps" aria-label="On-chain execution pipeline">
              <li className={`pipe-step pipe-step--${step1State}`}>{step1Label}</li>
              <li className="pipe-sep" aria-hidden="true">→</li>
              <li className={`pipe-step pipe-step--${step2State}`}>{step2Label}</li>
              <li className="pipe-sep" aria-hidden="true">→</li>
              <li className={`pipe-step pipe-step--${step3State}`}>{step3Label}</li>
            </ol>

            {tour.active ? (
              <span
                className="tour-step-pill tabular-nums"
                data-testid="tour-progress-pill"
              >
                Step {tour.stepIndex}/{tour.totalSteps}
              </span>
            ) : null}

            {!isRunning && verdict?.custodyTag ? (
              <span
                className="exec-custody-pill"
                data-testid="exec-custody-badge"
              >
                <KeyIcon width={12} height={12} />
                <span>{verdict.custodyTag}</span>
              </span>
            ) : null}

            {!isRunning && verdict?.durationMs !== undefined ? (
              <span className="exec-latency tabular-nums">
                {verdict.durationMs.toLocaleString("en-US")} ms
              </span>
            ) : null}
          </div>

          <div className="exec-verdict-line">
            {isRunning ? (
              <>
                <span className="inline-spinner" aria-hidden="true" />
                <strong className="exec-verdict-text">
                  {tour.active
                    ? `Tour Step ${tour.stepIndex}/${tour.totalSteps}: ${tour.stepLabel}`
                    : busyLabel}
                </strong>
              </>
            ) : lastError ? (
              <>
                <span className="exec-badge exec-badge--danger">
                  <XCircleIcon />
                  <span>Error</span>
                </span>
                <span className="exec-verdict-text">{lastError}</span>
              </>
            ) : statusNotice ? (
              <>
                <span
                  className="exec-badge exec-badge--info"
                  data-testid="exec-readonly-badge"
                >
                  <ShieldCheckIcon />
                  <span>{statusNotice.badge}</span>
                </span>
                <span className="exec-verdict-text">{statusNotice.text}</span>
              </>
            ) : verdict ? (
              <>
                <span className={`exec-badge exec-badge--${verdict.tone}`}>
                  {verdict.tone === "ok" || verdict.tone === "pq" ? (
                    <CheckCircleIcon />
                  ) : (
                    <ShieldAlertIcon />
                  )}
                  <span>{verdict.badge}</span>
                </span>
                {verdict.errorTag ? (
                  <code className="exec-error-code">{verdict.errorTag}</code>
                ) : null}
                <span className="exec-verdict-text">{verdict.headline}</span>
              </>
            ) : (
              <span className="exec-verdict-text exec-verdict-text--muted">
                {isLiveReady
                  ? "Stellar Testnet Protocol 30 live. Run a custom payment probe, switch to a Non-Custodial Vault, or start the 4-Act Tour."
                  : isConnecting
                    ? "Connecting to local Stellar Testnet sandbox..."
                    : isRpcReadOnly
                      ? "Live Stellar Testnet RPC (read-only static preview). Inspect any C... vault in Vaults, test ML-DSA-65 in PQ Lab, or run pnpm demo locally."
                      : "Snapshot mode (sandbox offline). Run pnpm demo for live Testnet execution, or open PQ Lab offline."}
              </span>
            )}
          </div>
        </div>

        <div className="exec-controls">
          {!isRunning && verdict?.txHash && verdict.stellarExpertUrl ? (
            <a
              href={verdict.stellarExpertUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-tx-pill"
              title={verdict.txHash}
              aria-label={`View transaction ${truncateMiddle(verdict.txHash, 6, 6)} on Stellar Expert`}
              data-testid="exec-view-tx-link"
            >
              <span>View Tx</span>
              <ExternalLinkIcon />
            </a>
          ) : null}

          {!isRunning && verdict?.secondaryTx ? (
            <a
              href={verdict.secondaryTx.stellarExpertUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-tx-pill btn-tx-pill--subtle"
              title={verdict.secondaryTx.txHash}
              aria-label={`View ${verdict.secondaryTx.label} transaction on Stellar Expert`}
            >
              <span>{verdict.secondaryTx.label}</span>
              <ExternalLinkIcon />
            </a>
          ) : null}

          {tour.active ? (
            <button
              type="button"
              className="btn-tour-stop"
              onClick={onCancelTour}
              disabled={tour.cancelling}
              data-testid="cancel-tour-btn"
            >
              <StopIcon />
              <span>{tour.cancelling ? "Stopping..." : "Cancel Tour"}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-tour-start"
              onClick={onStartTour}
              disabled={isConnecting || !isLiveReady || isRunning}
              title={
                isConnecting
                  ? "Connecting to local Stellar Testnet sandbox..."
                  : isLiveReady
                    ? "Run all 6 judge scenarios sequentially on Stellar Testnet"
                    : "Start the local Testnet sandbox with pnpm demo to enable the live 4-Act Tour"
              }
              data-testid="run-tour-btn"
            >
              {isConnecting ? (
                <>
                  <span className="inline-spinner" aria-hidden="true" />
                  <span>Connecting...</span>
                </>
              ) : (
                <>
                  <PlayIcon />
                  <span>Run Full 4-Act Tour</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

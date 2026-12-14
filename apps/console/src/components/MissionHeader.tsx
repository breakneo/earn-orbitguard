import { truncateMiddle } from "../lib/format";
import type { ConnectionMode, SerializedAccountSnapshot } from "../types";
import {
  ExternalLinkIcon,
  LockIcon,
  OrbitEmblem,
  RefreshIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SignalIcon,
} from "./Icons";

interface MissionHeaderProps {
  account: SerializedAccountSnapshot;
  connectionMode: ConnectionMode;
  sandboxModeLabel: string | null;
  isRefreshing: boolean;
  onRefresh: () => void;
}

const PROTOCOL_SPECS = [
  'Stellar Protocol 30 "Bell"',
  "CAP-71 Delegated Auth",
  "CAP-87 ML-DSA-65",
  "HTTP 402 MPP",
] as const;

export function MissionHeader({
  account,
  connectionMode,
  sandboxModeLabel,
  isRefreshing,
  onRefresh,
}: MissionHeaderProps) {
  const isFrozen = account.frozen;
  const isLive = connectionMode === "live";

  return (
    <header className="mission-header">
      <div className="container mission-header-inner">
        <div className="mission-top-row">
          <div className="brand-block">
            <div className="brand-mark">
              <OrbitEmblem />
            </div>
            <div className="brand-copy">
              <div className="brand-title-line">
                <h1 id="console-top" tabIndex={-1}>
                  OrbitGuard
                </h1>
              </div>
              <p className="brand-subtitle">
                Post-Quantum Policy Smart Account for AI Agent MPP &amp; x402 Payments
              </p>
            </div>
          </div>

          <div className="mission-status-group" aria-label="Account and sandbox status">
            <span
              className={`status-pill ${isFrozen ? "status-pill--danger" : "status-pill--ok"}`}
              data-testid="account-status-pill"
            >
              {isFrozen ? <LockIcon /> : <ShieldCheckIcon />}
              <span>{isFrozen ? "PQ-FROZEN" : "ACTIVE"}</span>
            </span>

            <span
              className={`status-pill ${
                isLive ? "status-pill--live" : "status-pill--warn"
              }`}
              data-testid="sandbox-mode-pill"
            >
              {isLive ? <SignalIcon /> : <ShieldAlertIcon />}
              <span>
                {isLive
                  ? "LIVE TESTNET"
                  : connectionMode === "connecting"
                    ? "CONNECTING"
                    : "STATIC SNAPSHOT"}
              </span>
            </span>

            <button
              type="button"
              className="btn-ghost btn-compact"
              onClick={onRefresh}
              disabled={isRefreshing}
              aria-label="Refresh on-chain account state"
            >
              <RefreshIcon className={isRefreshing ? "icon-spin" : undefined} />
              <span>{isRefreshing ? "Syncing" : "Sync"}</span>
            </button>
          </div>
        </div>

        <div className="mission-meta-rail">
          <ul className="protocol-spec-list" aria-label="Active Stellar Protocol 30 specifications">
            {PROTOCOL_SPECS.map((spec) => (
              <li key={spec} className="protocol-spec-item">
                {spec}
              </li>
            ))}
          </ul>

          <nav className="contract-links-nav" aria-label="Verified Stellar Testnet contracts">
            <a
              href={account.accountLinks.stellarExpert}
              target="_blank"
              rel="noreferrer"
              className="contract-link"
              aria-label={`Inspect OrbitGuardAccount contract ${account.accountContractId} on Stellar Expert`}
            >
              <span className="contract-link-label">OrbitGuardAccount</span>
              <code className="mono-code">
                {truncateMiddle(account.accountContractId, 6, 5)}
              </code>
              <ExternalLinkIcon />
            </a>

            <a
              href={account.guardianLinks.stellarExpert}
              target="_blank"
              rel="noreferrer"
              className="contract-link"
              aria-label={`Inspect PqGuardian contract ${account.guardianContractId} on Stellar Expert`}
            >
              <span className="contract-link-label">PqGuardian</span>
              <code className="mono-code">
                {truncateMiddle(account.guardianContractId, 6, 5)}
              </code>
              <ExternalLinkIcon />
            </a>

            {sandboxModeLabel ? (
              <span className="meta-hint">{sandboxModeLabel}</span>
            ) : null}
          </nav>
        </div>
      </div>
    </header>
  );
}

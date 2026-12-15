import { truncateMiddle } from "../lib/format";
import type {
  ConnectionMode,
  ConsoleModalKind,
  SerializedAccountSnapshot,
} from "../types";
import {
  CodeIcon,
  ExternalLinkIcon,
  KeyIcon,
  LockIcon,
  OrbitEmblem,
  RefreshIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SignalIcon,
  SlidersIcon,
} from "./Icons";

interface MissionHeaderProps {
  account: SerializedAccountSnapshot;
  connectionMode: ConnectionMode;
  isRefreshing: boolean;
  onRefresh: () => void;
  onOpenModal: (modal: Exclude<ConsoleModalKind, null>) => void;
}

export function MissionHeader({
  account,
  connectionMode,
  isRefreshing,
  onRefresh,
  onOpenModal,
}: MissionHeaderProps) {
  const isFrozen = account.frozen;
  const isLive = connectionMode === "live";

  return (
    <header className="mission-header" data-testid="mission-header">
      <div className="mission-bar-inner">
        <div className="mission-left">
          <div className="brand-inline">
            <span className="brand-mark">
              <OrbitEmblem width={22} height={22} />
            </span>
            <h1 id="console-top" tabIndex={-1} className="brand-wordmark">
              OrbitGuard
            </h1>
          </div>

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
                  : "SNAPSHOT"}
            </span>
          </span>

          <nav className="header-contract-links" aria-label="Verified Stellar Testnet contracts">
            <a
              href={account.accountLinks.stellarExpert}
              target="_blank"
              rel="noreferrer"
              className="header-contract-link"
              title={`OrbitGuardAccount: ${account.accountContractId}`}
              aria-label={`Inspect OrbitGuardAccount ${truncateMiddle(account.accountContractId, 5, 4)} on Stellar Expert`}
            >
              <span>Account</span>
              <ExternalLinkIcon />
            </a>

            <a
              href={account.guardianLinks.stellarExpert}
              target="_blank"
              rel="noreferrer"
              className="header-contract-link"
              title={`PqGuardian: ${account.guardianContractId}`}
              aria-label={`Inspect PqGuardian ${truncateMiddle(account.guardianContractId, 5, 4)} on Stellar Expert`}
            >
              <span>Guardian</span>
              <ExternalLinkIcon />
            </a>
          </nav>
        </div>

        <div className="mission-actions" role="toolbar" aria-label="Workspace tools">
          <button
            type="button"
            className="btn-header"
            onClick={() => onOpenModal("policy")}
            data-testid="open-policy-modal-btn"
          >
            <SlidersIcon />
            <span>Policy Settings</span>
          </button>

          <button
            type="button"
            className="btn-header"
            onClick={() => onOpenModal("pq")}
            data-testid="open-pq-modal-btn"
          >
            <KeyIcon />
            <span>PQ Lab</span>
          </button>

          <button
            type="button"
            className="btn-header"
            onClick={() => onOpenModal("integrate")}
            data-testid="open-integrate-modal-btn"
          >
            <CodeIcon />
            <span>Integrate</span>
          </button>

          <button
            type="button"
            className="btn-icon-only"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Sync live Stellar Testnet state"
            aria-label="Sync on-chain account state"
            data-testid="sync-state-btn"
          >
            <RefreshIcon className={isRefreshing ? "icon-spin" : undefined} />
          </button>
        </div>
      </div>
    </header>
  );
}

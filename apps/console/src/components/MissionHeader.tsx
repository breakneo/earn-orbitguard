import { truncateMiddle } from "../lib/format";
import type {
  ConnectionMode,
  ConsoleModalKind,
  SerializedAccountSnapshot,
  VaultSummary,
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
  VaultIcon,
} from "./Icons";

interface MissionHeaderProps {
  account: SerializedAccountSnapshot;
  connectionMode: ConnectionMode;
  activeVault: VaultSummary | null;
  hasBrowserGuardianKey: boolean;
  vaultCount: number;
  isRefreshing: boolean;
  onRefresh: () => void;
  onOpenModal: (modal: Exclude<ConsoleModalKind, null>) => void;
}

export function MissionHeader({
  account,
  connectionMode,
  activeVault,
  hasBrowserGuardianKey,
  vaultCount,
  isRefreshing,
  onRefresh,
  onOpenModal,
}: MissionHeaderProps) {
  const isFrozen = account.frozen;
  const isLive = connectionMode === "live";
  const isRpcReadOnly = connectionMode === "rpc-readonly";

  const custodyMode = hasBrowserGuardianKey
    ? "non-custodial"
    : activeVault?.custodyMode === "external-watch" || isRpcReadOnly
      ? "watch-only"
      : "sandbox-demo";

  const custodyBadgeLabel =
    custodyMode === "non-custodial"
      ? "NON-CUSTODIAL KEY"
      : custodyMode === "watch-only"
        ? "WATCH ONLY"
        : "SANDBOX DEMO";

  const custodyBadgeClass =
    custodyMode === "non-custodial"
      ? "status-pill--custody-nc"
      : custodyMode === "watch-only"
        ? "status-pill--live"
        : "status-pill--warn";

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
              isLive
                ? "status-pill--live"
                : isRpcReadOnly
                  ? "status-pill--rpc"
                  : "status-pill--warn"
            }`}
            data-testid="sandbox-mode-pill"
          >
            {isLive || isRpcReadOnly ? <SignalIcon /> : <ShieldAlertIcon />}
            <span>
              {isLive
                ? "LIVE TESTNET"
                : isRpcReadOnly
                  ? "TESTNET RPC (READ-ONLY)"
                  : connectionMode === "connecting"
                    ? "CONNECTING"
                    : "VERIFIED SNAPSHOT"}
            </span>
          </span>

          <button
            type="button"
            className={`status-pill status-pill--button ${custodyBadgeClass}`}
            onClick={() => onOpenModal("vaults")}
            title={
              custodyMode === "non-custodial"
                ? "ML-DSA-65 private key stays strictly in browser memory (never sent to backend)"
                : custodyMode === "watch-only"
                  ? "External Testnet OrbitGuardAccount attached for live on-chain inspection"
                  : "Using ephemeral sandbox demo keypair. Click to provision a true Non-Custodial Vault."
            }
            data-testid="custody-mode-pill"
          >
            <KeyIcon width={13} height={13} />
            <span>{custodyBadgeLabel}</span>
          </button>

          <nav
            className="header-contract-links"
            aria-label="Verified Stellar Testnet contracts"
          >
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
            className={`btn-header ${
              hasBrowserGuardianKey ? "btn-header--nc" : ""
            }`}
            onClick={() => onOpenModal("vaults")}
            data-testid="open-vaults-modal-btn"
          >
            <VaultIcon />
            <span>Vaults{vaultCount > 1 ? ` (${vaultCount})` : ""}</span>
          </button>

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

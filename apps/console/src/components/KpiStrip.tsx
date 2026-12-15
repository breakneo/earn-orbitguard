import { useState } from "react";
import {
  copyToClipboard,
  formatXlm,
  parseXlmNumber,
  truncateMiddle,
} from "../lib/format";
import type { SerializedAccountSnapshot } from "../types";
import { CopyIcon, SlidersIcon } from "./Icons";

interface KpiStripProps {
  account: SerializedAccountSnapshot;
  revokedAgentKeys: string[];
  onOpenPolicySettings: () => void;
  onAnnounce: (message: string) => void;
}

export function KpiStrip({
  account,
  revokedAgentKeys,
  onOpenPolicySettings,
  onAnnounce,
}: KpiStripProps) {
  const [copied, setCopied] = useState(false);

  const spentNum = parseXlmNumber(account.spendState.windowSpentXlm);
  const limitNum = Math.max(parseXlmNumber(account.policy.dailyLimitXlm), 0.0001);
  const utilizationPct = Math.min(100, Math.round((spentNum / limitNum) * 100));
  const meterTone = account.frozen
    ? "meter-danger"
    : utilizationPct >= 85
      ? "meter-warn"
      : "meter-ok";

  const allowlistCount = account.allowlist.length;
  const allowlistLabel = `${allowlistCount} Merchant${allowlistCount === 1 ? "" : "s"}`;

  const handleCopyAgentKey = async () => {
    const ok = await copyToClipboard(account.activeAgentPublicKeyHex);
    if (ok) {
      setCopied(true);
      onAnnounce("Active AI agent public key copied to clipboard.");
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <section className="kpi-strip" aria-label="On-chain policy telemetry" data-testid="kpi-strip">
      {/* Tile 1: Vault Balance */}
      <div className="kpi-tile">
        <span className="kpi-label">Vault Balance</span>
        <strong className="kpi-value tabular-nums" data-testid="kpi-balance">
          {account.tokenBalanceXlm !== null
            ? `${formatXlm(account.tokenBalanceXlm)} XLM`
            : "—"}
        </strong>
        <span className="kpi-sub tabular-nums">
          Ledger #{account.ledgerSequence.toLocaleString("en-US")}
        </span>
      </div>

      {/* Tile 2: 24h Budget + Inline Progress Bar */}
      <div className="kpi-tile kpi-tile--budget">
        <div className="kpi-label-row">
          <span className="kpi-label">24h Budget</span>
          <span className="kpi-pct tabular-nums">{utilizationPct}%</span>
        </div>
        <strong className="kpi-value tabular-nums" data-testid="kpi-budget">
          {formatXlm(account.spendState.windowSpentXlm)} /{" "}
          {formatXlm(account.policy.dailyLimitXlm)} XLM
        </strong>
        <progress
          aria-label={`24-hour budget used: ${formatXlm(account.spendState.windowSpentXlm)} of ${formatXlm(account.policy.dailyLimitXlm)} XLM`}
          className={`budget-progress ${meterTone}`}
          value={Math.min(spentNum, limitNum)}
          max={limitNum}
        />
      </div>

      {/* Tile 3: Per-Tx Cap */}
      <div className="kpi-tile">
        <span className="kpi-label">Per-Tx Cap</span>
        <strong className="kpi-value tabular-nums" data-testid="kpi-max-per-tx">
          {formatXlm(account.policy.maxPerTxXlm)} XLM
        </strong>
        <span className="kpi-sub tabular-nums">
          {account.spendState.txCount} tx settled
        </span>
      </div>

      {/* Tile 4: Allowlist (Clickable -> Policy Settings) */}
      <button
        type="button"
        className="kpi-tile kpi-tile--interactive"
        onClick={onOpenPolicySettings}
        title="Open Policy Settings to manage limits and allowlist on-chain"
        data-testid="kpi-allowlist-btn"
      >
        <span className="kpi-label-row">
          <span className="kpi-label">Allowlist</span>
          <SlidersIcon width={13} height={13} className="kpi-edit-icon" />
        </span>
        <strong className="kpi-value tabular-nums">{allowlistLabel}</strong>
        <span className="kpi-sub kpi-sub--accent">Edit policy</span>
      </button>

      {/* Tile 5: Active Agent Key */}
      <div className="kpi-tile">
        <div className="kpi-label-row">
          <span className="kpi-label">Active Agent Key</span>
          {revokedAgentKeys.length > 0 ? (
            <span
              className="revoked-pill tabular-nums"
              title={`Revoked key(s): ${revokedAgentKeys[0]}`}
              data-testid="revoked-keys-badge"
            >
              {revokedAgentKeys.length} revoked
            </span>
          ) : null}
        </div>
        <div className="kpi-key-row">
          <code
            className="kpi-key-code mono-code"
            title={account.activeAgentPublicKeyHex}
            data-testid="kpi-agent-key"
          >
            {truncateMiddle(account.activeAgentPublicKeyHex, 4, 4)}
          </code>
          <button
            type="button"
            className="btn-copy-mini"
            onClick={() => void handleCopyAgentKey()}
            aria-label="Copy active AI agent Ed25519 public key"
            title="Copy full Ed25519 public key"
          >
            <CopyIcon width={13} height={13} />
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
        <span className="kpi-sub tabular-nums">
          Guardian Nonce #{account.guardianNonce}
        </span>
      </div>
    </section>
  );
}

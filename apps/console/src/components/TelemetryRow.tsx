import { useState } from "react";
import {
  copyToClipboard,
  formatXlm,
  parseXlmNumber,
  stellarExpertAccountUrl,
  truncateMiddle,
} from "../lib/format";
import type { SerializedAccountSnapshot } from "../types";
import {
  CheckCircleIcon,
  CopyIcon,
  ExternalLinkIcon,
  KeyIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "./Icons";

interface TelemetryRowProps {
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  revokedAgentKeys: string[];
  guardianPublicKeySha256: string;
  onAnnounce: (message: string) => void;
}

export function TelemetryRow({
  account,
  merchants,
  revokedAgentKeys,
  guardianPublicKeySha256,
  onAnnounce,
}: TelemetryRowProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const spentNum = parseXlmNumber(account.spendState.windowSpentXlm);
  const limitNum = Math.max(parseXlmNumber(account.policy.dailyLimitXlm), 0.0001);
  const utilizationPct = Math.min(100, Math.round((spentNum / limitNum) * 100));

  const meterTone = account.frozen
    ? "meter-danger"
    : utilizationPct >= 85
      ? "meter-warn"
      : "meter-ok";

  const allowlistedList =
    account.allowlist.length > 0 ? account.allowlist : [merchants.allowlisted];

  const handleCopy = async (id: string, value: string, label: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedId(id);
      onAnnounce(`${label} copied to clipboard.`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    }
  };

  return (
    <section className="console-section" aria-labelledby="telemetry-heading">
      <div className="section-header">
        <div>
          <h2 id="telemetry-heading">Policy &amp; Budget Telemetry</h2>
          <p className="section-subtitle">
            Live Soroban contract state enforced inside OrbitGuardAccount.__check_auth on every payment.
          </p>
        </div>
        <div className="section-meta-inline tabular-nums">
          <span>
            Ledger <strong>#{account.ledgerSequence.toLocaleString("en-US")}</strong>
          </span>
          {account.tokenBalanceXlm !== null ? (
            <span>
              Vault Balance <strong>{formatXlm(account.tokenBalanceXlm)} XLM</strong>
            </span>
          ) : null}
        </div>
      </div>

      <div className="telemetry-grid">
        {/* Panel 1: 24h Rolling Budget Meter */}
        <article className="panel panel-budget">
          <div className="panel-head">
            <h3>24h Rolling Budget Meter</h3>
            <span className="metric-emphasis tabular-nums">
              {utilizationPct}% used
            </span>
          </div>

          <div className="budget-readout tabular-nums">
            <div className="budget-primary-value">
              <span className="budget-spent">{formatXlm(account.spendState.windowSpentXlm)}</span>
              <span className="budget-divider">/</span>
              <span className="budget-limit">
                {formatXlm(account.policy.dailyLimitXlm)} XLM
              </span>
            </div>
            <p className="budget-remaining">
              <strong>{formatXlm(account.spendState.remainingDailyXlm)} XLM</strong> remaining in current 24h window
            </p>
          </div>

          <div className="progress-block">
            <label htmlFor="daily-budget-progress" className="visually-hidden">
              24-hour rolling budget utilization: {formatXlm(account.spendState.windowSpentXlm)} of{" "}
              {formatXlm(account.policy.dailyLimitXlm)} XLM spent
            </label>
            <progress
              id="daily-budget-progress"
              className={`budget-progress ${meterTone}`}
              value={Math.min(spentNum, limitNum)}
              max={limitNum}
            />
          </div>

          <dl className="kv-strip tabular-nums">
            <div className="kv-cell">
              <dt>Per-Tx Cap (max_per_tx)</dt>
              <dd>{formatXlm(account.policy.maxPerTxXlm)} XLM</dd>
            </div>
            <div className="kv-cell">
              <dt>Settled Payments</dt>
              <dd>{account.spendState.txCount} tx</dd>
            </div>
            <div className="kv-cell">
              <dt>Rolling Window</dt>
              <dd>{Math.round(Number(account.policy.windowSeconds) / 3600)}h</dd>
            </div>
          </dl>
        </article>

        {/* Panel 2: Signer & Governance State */}
        <article className="panel panel-signers">
          <div className="panel-head">
            <h3>Signer &amp; PQ Governance</h3>
            <span className="mono-inline tabular-nums">
              Nonce #{account.guardianNonce}
            </span>
          </div>

          <div className="signer-stack">
            <div className="signer-row">
              <div className="signer-label-line">
                <span className="signer-title">
                  <KeyIcon />
                  Active AI Agent Key (Ed25519)
                </span>
                <span className="inline-state inline-state--ok">
                  <CheckCircleIcon />
                  Active
                </span>
              </div>
              <div className="code-copy-row">
                <code className="mono-code" title={account.activeAgentPublicKeyHex}>
                  {truncateMiddle(account.activeAgentPublicKeyHex, 12, 10)}
                </code>
                <button
                  type="button"
                  className="btn-icon-text"
                  onClick={() =>
                    void handleCopy(
                      "active-agent",
                      account.activeAgentPublicKeyHex,
                      "Active AI agent public key",
                    )
                  }
                  aria-label="Copy active AI agent Ed25519 public key"
                >
                  <CopyIcon />
                  <span>{copiedId === "active-agent" ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </div>

            {revokedAgentKeys.length > 0 ? (
              <div className="signer-row signer-row--divider">
                <div className="signer-label-line">
                  <span className="signer-title">
                    <ShieldAlertIcon />
                    Revoked Agent Key{revokedAgentKeys.length > 1 ? `s (${revokedAgentKeys.length})` : ""}
                  </span>
                  <span className="inline-state inline-state--danger">
                    <XCircleIcon />
                    Revoked
                  </span>
                </div>
                <div className="code-copy-row">
                  <code
                    className="mono-code mono-code--strike"
                    title={revokedAgentKeys[0]}
                  >
                    {truncateMiddle(revokedAgentKeys[0] ?? "", 12, 10)}
                  </code>
                  <span className="meta-hint">INVALID_AGENT_SIG</span>
                </div>
              </div>
            ) : null}

            <div className="signer-row signer-row--divider">
              <div className="signer-label-line">
                <span className="signer-title">
                  <ShieldCheckIcon />
                  PqGuardian Root (ML-DSA-65)
                </span>
                <span className="meta-hint">CAP-87</span>
              </div>
              <p className="signer-meta-line">
                Context <code className="mono-code">orbitguard-pq-v1</code> · Key SHA-256{" "}
                <code className="mono-code">
                  {truncateMiddle(guardianPublicKeySha256, 8, 6)}
                </code>
              </p>
            </div>
          </div>
        </article>

        {/* Panel 3: Merchant Allowlist vs Untrusted Vendor */}
        <article className="panel panel-merchants">
          <div className="panel-head">
            <h3>Merchant Access Policy</h3>
            <span className="meta-hint tabular-nums">
              {allowlistedList.length} allowlisted
            </span>
          </div>

          <div className="merchant-stack">
            <div className="merchant-group">
              <div className="signer-label-line">
                <span className="signer-title">Allowlisted Merchants</span>
                <span className="inline-state inline-state--ok">
                  <CheckCircleIcon />
                  Permitted
                </span>
              </div>
              <ul className="merchant-list">
                {allowlistedList.map((address) => (
                  <li key={address} className="merchant-item">
                    <a
                      href={stellarExpertAccountUrl(address)}
                      target="_blank"
                      rel="noreferrer"
                      className="merchant-link"
                      aria-label={`View allowlisted merchant ${address} on Stellar Expert`}
                    >
                      <code className="mono-code">
                        {truncateMiddle(address, 8, 8)}
                      </code>
                      <ExternalLinkIcon />
                    </a>
                    <span className="meta-hint">Market Signal &amp; Stream API</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="merchant-group merchant-group--divider">
              <div className="signer-label-line">
                <span className="signer-title">Untrusted Vendor Probe</span>
                <span className="inline-state inline-state--danger">
                  <XCircleIcon />
                  Blocked #6
                </span>
              </div>
              <div className="merchant-item">
                <a
                  href={stellarExpertAccountUrl(merchants.untrusted)}
                  target="_blank"
                  rel="noreferrer"
                  className="merchant-link"
                  aria-label={`View untrusted vendor ${merchants.untrusted} on Stellar Expert`}
                >
                  <code className="mono-code">
                    {truncateMiddle(merchants.untrusted, 8, 8)}
                  </code>
                  <ExternalLinkIcon />
                </a>
                <span className="meta-hint">MERCHANT_NOT_ALLOWLISTED</span>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}

import { useState } from "react";
import { formatUtcTime, truncateMiddle } from "../lib/format";
import type { AuditStatus, AuditTimelineItem } from "../types";
import {
  CheckCircleIcon,
  ExternalLinkIcon,
  KeyIcon,
  ShieldAlertIcon,
} from "./Icons";

interface AuditTimelineProps {
  liveItems: AuditTimelineItem[];
  verifiedItems: AuditTimelineItem[];
}

type FilterMode = "all" | "live" | "verified";

function StatusCell({ status }: { status: AuditStatus }) {
  if (status === "SETTLED") {
    return (
      <span className="table-status table-status--ok">
        <CheckCircleIcon />
        <span>Settled</span>
      </span>
    );
  }
  if (status === "PQ_GOVERNANCE") {
    return (
      <span className="table-status table-status--pq">
        <KeyIcon />
        <span>PQ governance</span>
      </span>
    );
  }
  return (
    <span className="table-status table-status--warn">
      <ShieldAlertIcon />
      <span>Blocked on-chain</span>
    </span>
  );
}

export function AuditTimeline({
  liveItems,
  verifiedItems,
}: AuditTimelineProps) {
  const [filter, setFilter] = useState<FilterMode>("all");

  const combined = [...liveItems, ...verifiedItems];
  const visibleItems =
    filter === "live"
      ? liveItems
      : filter === "verified"
        ? verifiedItems
        : combined;

  return (
    <section className="console-section" aria-labelledby="audit-heading">
      <div className="section-header">
        <div>
          <h2 id="audit-heading">On-Chain Audit Timeline</h2>
          <p className="section-subtitle">
            Chronological settlement receipts, Soroban policy rejections, and CAP-87 ML-DSA-65 governance proof across live sessions and verified Stellar Testnet evidence.
          </p>
        </div>

        <div
          className="segmented-group segmented-group--compact"
          role="radiogroup"
          aria-label="Filter audit timeline source"
        >
          {(
            [
              { value: "all", label: `All (${combined.length})` },
              { value: "live", label: `Live Session (${liveItems.length})` },
              {
                value: "verified",
                label: `Verified Testnet (${verifiedItems.length})`,
              },
            ] as const
          ).map((tab) => (
            <label
              key={tab.value}
              className={`segmented-option ${
                filter === tab.value ? "segmented-option--active" : ""
              }`}
            >
              <input
                type="radio"
                name="audit-filter"
                value={tab.value}
                checked={filter === tab.value}
                onChange={() => setFilter(tab.value)}
              />
              <span className="tabular-nums">{tab.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div
        className="table-wrapper"
        tabIndex={0}
        role="region"
        aria-labelledby="audit-table-caption"
      >
        <table className="audit-table">
          <caption id="audit-table-caption" className="visually-hidden">
            OrbitGuard on-chain audit timeline of MPP settlements, policy rejections, and ML-DSA-65 governance transactions
          </caption>
          <thead>
            <tr>
              <th scope="col">Event</th>
              <th scope="col">Status</th>
              <th scope="col">Policy &amp; Error Detail</th>
              <th scope="col">Source &amp; Ledger</th>
              <th scope="col">Verification</th>
            </tr>
          </thead>
          <tbody>
            {visibleItems.length === 0 ? (
              <tr className="audit-empty-row">
                <td colSpan={5}>
                  No live session events recorded yet. Run any scenario above to capture real-time Stellar Testnet receipts here.
                </td>
              </tr>
            ) : (
              visibleItems.map((item) => (
                <tr key={item.id}>
                  <th scope="row" className="audit-event-cell">
                    <span className="audit-title">{item.title}</span>
                    <span className="audit-summary">{item.summary}</span>
                  </th>
                  <td className="audit-status-cell">
                    <StatusCell status={item.status} />
                  </td>
                  <td className="audit-detail-cell">
                    {item.detailTag ? (
                      <code
                        className={`detail-tag ${
                          item.status === "BLOCKED_ON_CHAIN"
                            ? "detail-tag--warn"
                            : item.status === "PQ_GOVERNANCE"
                              ? "detail-tag--pq"
                              : "detail-tag--ok"
                        }`}
                      >
                        {item.detailTag}
                      </code>
                    ) : (
                      <span className="meta-hint">Verified on-chain</span>
                    )}
                  </td>
                  <td className="audit-source-cell tabular-nums">
                    <span className="source-label">
                      {item.source === "live" ? "Live Session" : "Testnet Proof"}
                    </span>
                    <span className="meta-hint">
                      {item.ledger
                        ? `Ledger #${item.ledger.toLocaleString("en-US")}`
                        : formatUtcTime(item.timestamp)}
                    </span>
                  </td>
                  <td className="audit-link-cell">
                    {item.stellarExpertUrl && item.txHash ? (
                      <a
                        href={item.stellarExpertUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="tx-link"
                        aria-label={`View ${item.title} transaction ${item.txHash} on Stellar Expert`}
                      >
                        <span>View on Stellar Expert</span>
                        <ExternalLinkIcon />
                        <span className="tx-hash-preview mono-code">
                          {truncateMiddle(item.txHash, 6, 5)}
                        </span>
                      </a>
                    ) : (
                      <span className="meta-hint">
                        0 XLM moved (pre-flight rejection)
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

import { useId, useState, type KeyboardEvent } from "react";
import { formatShortUtcTime, truncateMiddle } from "../lib/format";
import type { AuditStatus, AuditTimelineItem } from "../types";
import { ExternalLinkIcon } from "./Icons";

interface AuditFeedProps {
  liveItems: AuditTimelineItem[];
  verifiedItems: AuditTimelineItem[];
}

type FeedTab = "live" | "verified";

function renderStatusBadge(status: AuditStatus) {
  if (status === "SETTLED") {
    return <span className="feed-badge feed-badge--ok">SETTLED</span>;
  }
  if (status === "PQ_GOVERNANCE") {
    return <span className="feed-badge feed-badge--pq">PQ GOV</span>;
  }
  return <span className="feed-badge feed-badge--warn">BLOCKED</span>;
}

export function AuditFeed({ liveItems, verifiedItems }: AuditFeedProps) {
  const [activeTab, setActiveTab] = useState<FeedTab>("live");
  const liveTabId = useId();
  const verifiedTabId = useId();

  const items = activeTab === "live" ? liveItems : verifiedItems;

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveTab((prev) => (prev === "live" ? "verified" : "live"));
    }
  };

  return (
    <section
      className="audit-panel"
      aria-labelledby="audit-feed-heading"
      data-testid="audit-feed-panel"
    >
      <header className="audit-panel-header">
        <h2 id="audit-feed-heading">On-Chain Audit Feed</h2>

        <div
          className="feed-tablist"
          role="tablist"
          aria-label="Audit feed source"
          onKeyDown={handleTabKeyDown}
        >
          <button
            id={liveTabId}
            type="button"
            role="tab"
            className="feed-tab"
            aria-selected={activeTab === "live"}
            tabIndex={activeTab === "live" ? 0 : -1}
            onClick={() => setActiveTab("live")}
            data-testid="audit-tab-live"
          >
            <span className="tabular-nums">Live Session ({liveItems.length})</span>
          </button>

          <button
            id={verifiedTabId}
            type="button"
            role="tab"
            className="feed-tab"
            aria-selected={activeTab === "verified"}
            tabIndex={activeTab === "verified" ? 0 : -1}
            onClick={() => setActiveTab("verified")}
            data-testid="audit-tab-verified"
          >
            <span className="tabular-nums">
              Verified Baseline ({verifiedItems.length})
            </span>
          </button>
        </div>
      </header>

      <div
        role="tabpanel"
        aria-labelledby={activeTab === "live" ? liveTabId : verifiedTabId}
        className="audit-feed-scroll"
        tabIndex={0}
        data-testid="audit-feed-list"
      >
        {items.length === 0 ? (
          <div className="audit-empty">
            <p className="audit-empty-title">No live session events yet</p>
            <p className="audit-empty-copy">
              Send a custom probe, trigger any scenario card, or click{" "}
              <strong>Run Full 4-Act Tour</strong> to stream live Stellar Testnet
              receipts here.
            </p>
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => setActiveTab("verified")}
              data-testid="switch-to-verified-btn"
            >
              View Verified Baseline ({verifiedItems.length})
            </button>
          </div>
        ) : (
          <ol className="audit-card-list">
            {items.map((item, idx) => (
              <li
                key={item.id}
                className={`audit-card ${
                  activeTab === "live" && idx === 0 ? "audit-card--newest" : ""
                }`}
              >
                <div className="audit-card-row1">
                  <span className="audit-card-title" title={item.summary}>
                    {item.title}
                  </span>
                  <div className="audit-badges-inline">
                    {item.custody === "NON-CUSTODIAL" ? (
                      <span
                        className="feed-badge feed-badge--nc"
                        data-testid="audit-noncustodial-badge"
                      >
                        NON-CUSTODIAL
                      </span>
                    ) : null}
                    {renderStatusBadge(item.status)}
                  </div>
                </div>

                <div className="audit-card-row2">
                  <div className="audit-card-meta">
                    {item.detailTag ? (
                      <code
                        className={`audit-tag audit-tag--${
                          item.status === "BLOCKED_ON_CHAIN"
                            ? "warn"
                            : item.status === "PQ_GOVERNANCE"
                              ? "pq"
                              : "ok"
                        }`}
                      >
                        {item.detailTag}
                      </code>
                    ) : null}

                    <span className="audit-time tabular-nums">
                      {item.ledger
                        ? `#${item.ledger.toLocaleString("en-US")}`
                        : formatShortUtcTime(item.timestamp)}
                    </span>
                  </div>

                  {item.stellarExpertUrl && item.txHash ? (
                    <a
                      href={item.stellarExpertUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="audit-tx-link"
                      title={item.txHash}
                      aria-label={`View ${item.title} transaction ${truncateMiddle(item.txHash, 6, 5)} on Stellar Expert`}
                    >
                      <span>Tx</span>
                      <ExternalLinkIcon />
                    </a>
                  ) : (
                    <span className="audit-zero-note">0 XLM moved</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

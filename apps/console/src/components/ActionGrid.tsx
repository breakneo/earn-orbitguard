import { formatXlm } from "../lib/format";
import type {
  ConnectionMode,
  DemoScenarioName,
  SerializedAccountSnapshot,
} from "../types";
import {
  BoltIcon,
  KeyIcon,
  LockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "./Icons";

interface ActionCardDef {
  id: DemoScenarioName;
  group: "payment" | "governance";
  title: string;
  subtitle: string;
  badge: string;
  tone: "ok" | "warn" | "danger" | "pq";
  buttonLabel: string;
  payload: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
  };
}

interface ActionGridProps {
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  connectionMode: ConnectionMode;
  demoScenariosReady: boolean;
  canRunGovernance: boolean;
  isNonCustodialKey: boolean;
  runningScenario: DemoScenarioName | null;
  isBusy: boolean;
  onRunScenario: (payload: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
  }) => void;
  onOfflineClick: () => void;
}

export function ActionGrid({
  account,
  merchants,
  connectionMode,
  demoScenariosReady,
  canRunGovernance,
  isNonCustodialKey,
  runningScenario,
  isBusy,
  onRunScenario,
  onOfflineClick,
}: ActionGridProps) {
  const isConnecting = connectionMode === "connecting";
  const isPaymentReady = connectionMode === "live" && demoScenariosReady;
  const isGovernanceReady = connectionMode === "live" && canRunGovernance;
  const isFrozen = account.frozen;
  const maxPerTxNum = Number.parseFloat(account.policy.maxPerTxXlm) || 5;
  const overCapXlm = formatXlm(maxPerTxNum + 3);
  const untrustedIsAllowlisted = account.allowlist.includes(merchants.untrusted);

  const paymentActions: ActionCardDef[] = [
    {
      id: "allowed_payment",
      group: "payment",
      title: "Allowed Charge",
      subtitle: isFrozen
        ? "Frozen account probe (ACCOUNT_FROZEN #1)"
        : "Allowlisted Signal API",
      badge: "1.5 XLM",
      tone: isFrozen ? "danger" : "ok",
      buttonLabel: isFrozen ? "Test Frozen Block" : "Pay 1.5 XLM",
      payload: { scenario: "allowed_payment", amountXlm: "1.5" },
    },
    {
      id: "stream_inference",
      group: "payment",
      title: "Stream Inference",
      subtitle: "Metered Session",
      badge: "2 × 0.5 XLM",
      tone: isFrozen ? "danger" : "ok",
      buttonLabel: "Run 2-Chunk Stream",
      payload: { scenario: "stream_inference", amountXlm: "0.5", chunks: 2 },
    },
    {
      id: "over_budget",
      group: "payment",
      title: "Over-Cap Probe",
      subtitle: `Expect Cap Rejection (> ${formatXlm(account.policy.maxPerTxXlm)} XLM)`,
      badge: `${overCapXlm} XLM`,
      tone: "warn",
      buttonLabel: `Probe ${overCapXlm} XLM`,
      payload: { scenario: "over_budget", amountXlm: String(maxPerTxNum + 3) },
    },
    {
      id: "untrusted_merchant",
      group: "payment",
      title: "Untrusted Vendor",
      subtitle: untrustedIsAllowlisted
        ? "Allowlisted via Policy (Expect Settle)"
        : "Expect Allowlist Block",
      badge: "1 XLM",
      tone: untrustedIsAllowlisted ? "ok" : "warn",
      buttonLabel: untrustedIsAllowlisted ? "Pay Vendor (1 XLM)" : "Probe Vendor",
      payload: { scenario: "untrusted_merchant", amountXlm: "1" },
    },
  ];

  const guardianActions: ActionCardDef[] = [
    {
      id: "pq_freeze_and_block",
      group: "governance",
      title: "Emergency Freeze",
      subtitle: isNonCustodialKey
        ? "Browser ML-DSA-65 Instant Lock"
        : "ML-DSA-65 Instant Lock",
      badge: isNonCustodialKey ? "Browser PQ" : "FIPS 204",
      tone: "danger",
      buttonLabel: isFrozen ? "Re-Verify Freeze" : "Freeze Account",
      payload: { scenario: "pq_freeze_and_block" },
    },
    {
      id: "pq_rotate_and_unfreeze",
      group: "governance",
      title: "Rotate Key & Unfreeze",
      subtitle: isNonCustodialKey
        ? "Browser ML-DSA-65 Recovery"
        : "Revoke Old Agent + Restore",
      badge: isNonCustodialKey ? "Non-Custodial" : "Recovery",
      tone: "pq",
      buttonLabel: "Rotate & Restore",
      payload: { scenario: "pq_rotate_and_unfreeze" },
    },
  ];

  const handleAction = (item: ActionCardDef) => {
    if (isConnecting) {
      return;
    }
    const ready = item.group === "governance" ? isGovernanceReady : isPaymentReady;
    if (!ready) {
      onOfflineClick();
      return;
    }
    if (isBusy) return;
    onRunScenario(item.payload);
  };

  const renderIcon = (id: DemoScenarioName, tone: ActionCardDef["tone"]) => {
    if (id === "stream_inference") return <BoltIcon />;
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

  const renderCard = (item: ActionCardDef) => {
    const isThisRunning = runningScenario === item.id;
    const ready = item.group === "governance" ? isGovernanceReady : isPaymentReady;
    return (
      <article
        key={item.id}
        className={`action-card action-card--${item.tone}`}
      >
        <div className="action-card-body">
          <div className="action-card-top">
            <div className="action-card-identity">
              <span className={`action-icon action-icon--${item.tone}`}>
                {renderIcon(item.id, item.tone)}
              </span>
              <h3 className="action-title">{item.title}</h3>
            </div>
            <span className={`action-pill action-pill--${item.tone} tabular-nums`}>
              {item.badge}
            </span>
          </div>

          <p className="action-subtitle">{item.subtitle}</p>
        </div>

        <button
          type="button"
          className={`btn-action btn-action--${item.tone}`}
          disabled={isConnecting}
          aria-disabled={isConnecting || !ready || isBusy ? "true" : undefined}
          aria-busy={isThisRunning ? "true" : undefined}
          onClick={() => handleAction(item)}
          data-testid={`scenario-btn-${item.id}`}
        >
          {isConnecting ? (
            <>
              <span className="inline-spinner" aria-hidden="true" />
              <span>Connecting...</span>
            </>
          ) : isThisRunning ? (
            <>
              <span className="inline-spinner" aria-hidden="true" />
              <span>Running on Testnet...</span>
            </>
          ) : (
            <span>{item.buttonLabel}</span>
          )}
        </button>
      </article>
    );
  };

  return (
    <div className="action-groups">
      {/* Group A: AI Agent Payments & Policy Probes */}
      <section
        className={`action-group ${isFrozen ? "action-group--frozen" : ""}`}
        aria-labelledby="group-payments-heading"
        data-testid="payment-action-group"
      >
        <div className="action-group-head">
          <h2 id="group-payments-heading">AI Agent Payments &amp; Policy Probes</h2>
          <span className="group-meta mono-code">CAP-71 __check_auth</span>
        </div>

        {isFrozen ? (
          <div
            className="frozen-lock-banner"
            role="status"
            data-testid="frozen-lock-banner"
          >
            <LockIcon />
            <span>
              <strong>LOCKED BY ML-DSA-65 GUARDIAN:</strong> Payments will be
              rejected on-chain (ACCOUNT_FROZEN #1)
            </span>
          </div>
        ) : null}

        <div className="action-grid action-grid--2x2">
          {paymentActions.map(renderCard)}
        </div>
      </section>

      {/* Group B: ML-DSA-65 Post-Quantum Guardian */}
      <section
        className="action-group action-group--pq"
        aria-labelledby="group-guardian-heading"
        data-testid="guardian-action-group"
      >
        <div className="action-group-head">
          <h2 id="group-guardian-heading">ML-DSA-65 Post-Quantum Guardian</h2>
          <span className="group-meta mono-code">
            {isNonCustodialKey
              ? "Browser ML-DSA-65 · Non-Custodial · orbitguard-pq-v1"
              : "CAP-87 · orbitguard-pq-v1"}
          </span>
        </div>

        <div className="action-grid action-grid--2x1">
          {guardianActions.map(renderCard)}
        </div>
      </section>
    </div>
  );
}

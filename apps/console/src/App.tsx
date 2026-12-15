import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionGrid } from "./components/ActionGrid";
import { AuditFeed } from "./components/AuditFeed";
import { ExecutionStatusBar } from "./components/ExecutionStatusBar";
import { IntegrateModal } from "./components/IntegrateModal";
import { KpiStrip } from "./components/KpiStrip";
import { MissionHeader } from "./components/MissionHeader";
import { PolicySettingsModal } from "./components/PolicySettingsModal";
import { PqLabModal } from "./components/PqLabModal";
import {
  activityToTimelineItems,
  loadVerifiedBaseline,
} from "./data/verifiedSnapshot";
import {
  executeSandboxScenario,
  fetchSandboxAccountState,
  fetchSandboxHealth,
  updateSandboxPolicy,
} from "./lib/api";
import { formatErrorTag } from "./lib/format";
import type {
  AuditTimelineItem,
  ConnectionMode,
  ConsoleModalKind,
  DemoScenarioName,
  ExecutionVerdict,
  PolicyUpdateRequest,
  ScenarioExecutionResult,
  SerializedAccountSnapshot,
  TourProgressState,
} from "./types";

const MAX_AUTO_RETRIES = 10;
const RETRY_INTERVAL_MS = 4_000;

interface TourStepDef {
  label: string;
  mode: "payment" | "governance";
  payload: {
    scenario: DemoScenarioName;
    amountXlm?: string;
    chunks?: number;
  };
}

const FOUR_ACT_TOUR_STEPS: TourStepDef[] = [
  {
    label: "Allowlisted Charge (1.5 XLM)",
    mode: "payment",
    payload: { scenario: "allowed_payment", amountXlm: "1.5" },
  },
  {
    label: "Over-Cap Block (Exceeds max_per_tx)",
    mode: "payment",
    payload: { scenario: "over_budget" },
  },
  {
    label: "Untrusted Merchant Block",
    mode: "payment",
    payload: { scenario: "untrusted_merchant", amountXlm: "1" },
  },
  {
    label: "ML-DSA-65 Emergency Freeze",
    mode: "governance",
    payload: { scenario: "pq_freeze_and_block" },
  },
  {
    label: "Blocked Charge while Frozen",
    mode: "payment",
    payload: { scenario: "allowed_payment", amountXlm: "1.5" },
  },
  {
    label: "ML-DSA-65 Rotate Key & Unfreeze",
    mode: "governance",
    payload: { scenario: "pq_rotate_and_unfreeze" },
  },
];

const INITIAL_TOUR_STATE: TourProgressState = {
  active: false,
  stepIndex: 0,
  totalSteps: FOUR_ACT_TOUR_STEPS.length,
  stepLabel: "",
  cancelling: false,
};

function isGovernanceScenario(scenario: DemoScenarioName): boolean {
  return (
    scenario === "pq_freeze_and_block" ||
    scenario === "pq_unfreeze" ||
    scenario === "pq_rotate_agent" ||
    scenario === "pq_rotate_and_unfreeze"
  );
}

function scenarioToVerdict(result: ScenarioExecutionResult): ExecutionVerdict {
  const mode: "payment" | "governance" = isGovernanceScenario(result.scenario)
    ? "governance"
    : "payment";
  const errorTag = result.policyError
    ? formatErrorTag(
        result.policyError.code,
        result.policyError.contractErrorNumber,
      )
    : undefined;

  let tone: ExecutionVerdict["tone"] = "danger";
  let badge = "Failed";

  if (result.status === "SETTLED") {
    tone = "ok";
    badge = "Settled";
  } else if (result.status === "GOVERNANCE_CONFIRMED") {
    tone = "pq";
    badge = "PQ Confirmed";
  } else if (
    result.status === "BLOCKED_ON_CHAIN" ||
    result.policyError?.isPolicyRejection
  ) {
    tone = "warn";
    badge = "Blocked On-Chain";
  }

  const firstSecondary = result.secondaryTxHashes?.[0];
  return {
    mode,
    tone,
    badge,
    headline: result.summary,
    errorTag,
    durationMs: result.durationMs,
    txHash: result.txHash,
    stellarExpertUrl: result.links?.stellarExpert,
    secondaryTx: firstSecondary
      ? {
          label: firstSecondary.action.includes("unfreeze")
            ? "Unfreeze Tx"
            : "Chunk 2 Tx",
          txHash: firstSecondary.txHash,
          stellarExpertUrl: firstSecondary.links.stellarExpert,
        }
      : undefined,
  };
}

export function App() {
  const baseline = useMemo(() => loadVerifiedBaseline(), []);

  const [connectionMode, setConnectionMode] =
    useState<ConnectionMode>("connecting");
  const [account, setAccount] = useState<SerializedAccountSnapshot>(
    baseline.account,
  );
  const [merchants, setMerchants] = useState(baseline.merchants);
  const [revokedAgentKeys, setRevokedAgentKeys] = useState<string[]>(
    baseline.revokedAgentKeys,
  );
  const [demoScenariosReady, setDemoScenariosReady] = useState(false);
  const [liveTimeline, setLiveTimeline] = useState<AuditTimelineItem[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [runningScenario, setRunningScenario] =
    useState<DemoScenarioName | null>(null);
  const [isUpdatingPolicy, setIsUpdatingPolicy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<"payment" | "governance">("payment");
  const [verdict, setVerdict] = useState<ExecutionVerdict | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [tour, setTour] = useState<TourProgressState>(INITIAL_TOUR_STATE);
  const [openModal, setOpenModal] = useState<ConsoleModalKind>(null);
  const [announcement, setAnnouncement] = useState("");

  const retryCountRef = useRef(0);
  const mountedRef = useRef(true);
  const tourCancelRequestedRef = useRef(false);

  const announce = useCallback((message: string) => {
    setAnnouncement("");
    window.setTimeout(() => {
      if (mountedRef.current) {
        setAnnouncement(message);
      }
    }, 20);
  }, []);

  const refreshAccountStateOnly = useCallback(async () => {
    try {
      const state = await fetchSandboxAccountState();
      if (!mountedRef.current) return;
      setAccount(state.account);
      setMerchants(state.merchants);
      setRevokedAgentKeys(state.revokedAgentKeys ?? []);
      setLiveTimeline(activityToTimelineItems(state.recentActivity));
    } catch {
      // Keep already-applied snapshot
    }
  }, []);

  const syncWithSandbox = useCallback(
    async (options?: { manual?: boolean }): Promise<boolean> => {
      if (options?.manual) {
        setIsRefreshing(true);
      }
      try {
        const health = await fetchSandboxHealth();
        if (!mountedRef.current) return false;
        if (!health.ok) {
          throw new Error("Sandbox health check returned ok=false");
        }

        const state = await fetchSandboxAccountState();
        if (!mountedRef.current) return false;

        setAccount(state.account);
        setMerchants(state.merchants);
        setRevokedAgentKeys(state.revokedAgentKeys ?? []);
        setLiveTimeline(activityToTimelineItems(state.recentActivity));
        setDemoScenariosReady(Boolean(health.demoScenariosReady));
        setConnectionMode("live");
        setLastError(null);
        retryCountRef.current = 0;

        if (options?.manual) {
          announce("Synchronized live account telemetry from Stellar Testnet.");
        }
        return true;
      } catch {
        if (!mountedRef.current) return false;
        setConnectionMode("static");
        setDemoScenariosReady(false);
        if (options?.manual) {
          announce(
            "Local sandbox unreachable. Showing verified Stellar Testnet snapshot.",
          );
        }
        return false;
      } finally {
        if (mountedRef.current && options?.manual) {
          setIsRefreshing(false);
        }
      }
    },
    [announce],
  );

  useEffect(() => {
    mountedRef.current = true;
    let timerId: number | undefined;

    const attemptConnect = async () => {
      const ok = await syncWithSandbox();
      if (!mountedRef.current || ok) return;
      if (retryCountRef.current < MAX_AUTO_RETRIES) {
        retryCountRef.current += 1;
        timerId = window.setTimeout(() => {
          void attemptConnect();
        }, RETRY_INTERVAL_MS);
      }
    };

    void attemptConnect();

    return () => {
      mountedRef.current = false;
      tourCancelRequestedRef.current = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [syncWithSandbox]);

  const handleRunScenario = useCallback(
    async (payload: {
      scenario: DemoScenarioName;
      amountXlm?: string;
      chunks?: number;
    }): Promise<ScenarioExecutionResult | null> => {
      const gov = isGovernanceScenario(payload.scenario);
      setRunningScenario(payload.scenario);
      setBusyMode(gov ? "governance" : "payment");
      setBusyLabel(
        `Executing ${payload.scenario.replaceAll("_", " ")} on Stellar Testnet...`,
      );
      setLastError(null);
      announce(
        `Executing ${payload.scenario.replaceAll("_", " ")} on Stellar Testnet.`,
      );

      try {
        const response = await executeSandboxScenario(payload);
        if (!mountedRef.current) return null;

        const { result } = response;
        setVerdict(scenarioToVerdict(result));
        if (result.afterState) {
          setAccount(result.afterState);
        }
        await refreshAccountStateOnly();
        announce(result.summary);
        return result;
      } catch (err) {
        if (!mountedRef.current) return null;
        const message =
          err instanceof Error
            ? err.message
            : "Scenario execution failed unexpectedly.";
        setLastError(message);
        announce(`Scenario failed: ${message}`);
        return null;
      } finally {
        if (mountedRef.current) {
          setRunningScenario(null);
          setBusyLabel(null);
        }
      }
    },
    [announce, refreshAccountStateOnly],
  );

  const handlePolicyUpdate = useCallback(
    async (payload: PolicyUpdateRequest): Promise<boolean> => {
      setIsUpdatingPolicy(true);
      setBusyMode("governance");
      setBusyLabel(
        "Signing CAP-87 ML-DSA-65 policy update and submitting to Stellar Testnet...",
      );
      setLastError(null);
      announce("Signing ML-DSA-65 policy update on Stellar Testnet.");

      try {
        const response = await updateSandboxPolicy(payload);
        if (!mountedRef.current) return false;

        const { result } = response;
        if (response.accountState) {
          setAccount(response.accountState);
        }
        if (response.merchants) {
          setMerchants(response.merchants);
        }

        setVerdict({
          mode: "governance",
          tone: result.status === "settled" ? "pq" : "warn",
          badge: result.status === "settled" ? "Policy Updated" : "Rejected",
          headline: result.summary,
          errorTag: result.policyError
            ? formatErrorTag(
                result.policyError.code,
                result.policyError.contractErrorNumber,
              )
            : undefined,
          durationMs: result.durationMs,
          txHash: result.txHash,
          stellarExpertUrl: result.links?.stellarExpert,
        });

        await refreshAccountStateOnly();
        announce(result.summary);
        return response.ok && result.status === "settled";
      } catch (err) {
        if (!mountedRef.current) return false;
        const message =
          err instanceof Error
            ? err.message
            : "On-chain policy update failed.";
        setLastError(message);
        announce(`Policy update failed: ${message}`);
        return false;
      } finally {
        if (mountedRef.current) {
          setIsUpdatingPolicy(false);
          setBusyLabel(null);
        }
      }
    },
    [announce, refreshAccountStateOnly],
  );

  const handleStartTour = useCallback(async () => {
    if (connectionMode !== "live" || !demoScenariosReady) return;
    if (busyLabel !== null || tour.active) return;

    tourCancelRequestedRef.current = false;
    const tourStarted = Date.now();
    let lastCompletedResult: ScenarioExecutionResult | null = null;
    let completedSteps = 0;

    setLastError(null);

    for (let i = 0; i < FOUR_ACT_TOUR_STEPS.length; i++) {
      if (!mountedRef.current || tourCancelRequestedRef.current) {
        break;
      }
      const step = FOUR_ACT_TOUR_STEPS[i]!;
      const stepNum = i + 1;

      setTour({
        active: true,
        stepIndex: stepNum,
        totalSteps: FOUR_ACT_TOUR_STEPS.length,
        stepLabel: step.label,
        cancelling: false,
      });
      setRunningScenario(step.payload.scenario);
      setBusyMode(step.mode);
      setBusyLabel(`Step ${stepNum}/${FOUR_ACT_TOUR_STEPS.length}: ${step.label}`);
      announce(`Tour Step ${stepNum} of ${FOUR_ACT_TOUR_STEPS.length}: ${step.label}`);

      try {
        const response = await executeSandboxScenario(step.payload);
        if (!mountedRef.current) return;

        const { result } = response;
        lastCompletedResult = result;
        completedSteps = stepNum;
        setVerdict(scenarioToVerdict(result));
        if (result.afterState) {
          setAccount(result.afterState);
        }
        await refreshAccountStateOnly();
      } catch (err) {
        if (!mountedRef.current) return;
        const message =
          err instanceof Error ? err.message : "Tour step failed unexpectedly.";
        setLastError(`Tour stopped at Step ${stepNum}: ${message}`);
        setTour(INITIAL_TOUR_STATE);
        setRunningScenario(null);
        setBusyLabel(null);
        announce(`Tour halted at Step ${stepNum}: ${message}`);
        return;
      }
    }

    if (!mountedRef.current) return;
    const wasCancelled = tourCancelRequestedRef.current;
    setTour(INITIAL_TOUR_STATE);
    setRunningScenario(null);
    setBusyLabel(null);

    if (wasCancelled) {
      setVerdict({
        mode: lastCompletedResult && isGovernanceScenario(lastCompletedResult.scenario)
          ? "governance"
          : "payment",
        tone: "warn",
        badge: "Tour Stopped",
        headline: `Guided tour stopped after Step ${completedSteps}/${FOUR_ACT_TOUR_STEPS.length}.`,
        durationMs: Date.now() - tourStarted,
        txHash: lastCompletedResult?.txHash,
        stellarExpertUrl: lastCompletedResult?.links?.stellarExpert,
      });
      announce(`4-Act Tour stopped after Step ${completedSteps}.`);
    } else if (completedSteps === FOUR_ACT_TOUR_STEPS.length) {
      setVerdict({
        mode: "governance",
        tone: "ok",
        badge: "Tour Complete",
        headline:
          "Full 4-Act Tour verified (6/6): charge, over-cap block, untrusted block, PQ freeze, frozen block, and key rotation.",
        durationMs: Date.now() - tourStarted,
        txHash: lastCompletedResult?.txHash,
        stellarExpertUrl: lastCompletedResult?.links?.stellarExpert,
        secondaryTx: lastCompletedResult?.secondaryTxHashes?.[0]
          ? {
              label: "Unfreeze Tx",
              txHash: lastCompletedResult.secondaryTxHashes[0].txHash,
              stellarExpertUrl:
                lastCompletedResult.secondaryTxHashes[0].links.stellarExpert,
            }
          : undefined,
      });
      announce("Full 4-Act Tour completed: all 6 Stellar Testnet steps verified.");
    }
  }, [
    announce,
    busyLabel,
    connectionMode,
    demoScenariosReady,
    refreshAccountStateOnly,
    tour.active,
  ]);

  const handleCancelTour = useCallback(() => {
    tourCancelRequestedRef.current = true;
    setTour((prev) => (prev.active ? { ...prev, cancelling: true } : prev));
    announce("Cancelling 4-Act Tour after current on-chain step finishes.");
  }, [announce]);

  const handleOfflineClick = useCallback(() => {
    const msg =
      "Local sandbox is offline. Start the stack with pnpm demo to execute live Stellar Testnet transactions.";
    setLastError(msg);
    announce(msg);
  }, [announce]);

  const isAnyBusy = busyLabel !== null || isUpdatingPolicy || tour.active;

  return (
    <div className="app-shell">
      <a href="#console-top" className="skip-link visually-hidden">
        Skip to OrbitGuard workspace
      </a>

      <div
        className="visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>

      {/* Band 1: Compact Top Mission Bar (~52px) */}
      <MissionHeader
        account={account}
        connectionMode={connectionMode}
        isRefreshing={isRefreshing}
        onRefresh={() => void syncWithSandbox({ manual: true })}
        onOpenModal={(modal) => setOpenModal(modal)}
      />

      {/* Band 2: Pinned Top Live Execution Status Bar (~66px, always visible) */}
      <ExecutionStatusBar
        connectionMode={connectionMode}
        demoScenariosReady={demoScenariosReady}
        busyLabel={busyLabel}
        busyMode={busyMode}
        verdict={verdict}
        lastError={lastError}
        tour={tour}
        onStartTour={() => void handleStartTour()}
        onCancelTour={handleCancelTour}
      />

      {/* Band 3: Adaptive Two-Column Zero-Scroll Workspace */}
      <main className="workspace-grid">
        <div className="workspace-left">
          <KpiStrip
            account={account}
            revokedAgentKeys={revokedAgentKeys}
            onOpenPolicySettings={() => setOpenModal("policy")}
            onAnnounce={announce}
          />

          <ActionGrid
            account={account}
            merchants={merchants}
            connectionMode={connectionMode}
            demoScenariosReady={demoScenariosReady}
            runningScenario={runningScenario}
            isBusy={isAnyBusy}
            onRunScenario={(payload) => void handleRunScenario(payload)}
            onOfflineClick={handleOfflineClick}
          />
        </div>

        <div className="workspace-right">
          <AuditFeed
            liveItems={liveTimeline}
            verifiedItems={baseline.verifiedTimeline}
          />
        </div>
      </main>

      {/* 3 Native <dialog> Modals (Zero Main-Screen Clutter) */}
      <PolicySettingsModal
        open={openModal === "policy"}
        onClose={() => setOpenModal(null)}
        account={account}
        merchants={merchants}
        connectionMode={connectionMode}
        demoScenariosReady={demoScenariosReady}
        isSubmitting={isUpdatingPolicy}
        onSubmitPolicy={handlePolicyUpdate}
      />

      <PqLabModal
        open={openModal === "pq"}
        onClose={() => setOpenModal(null)}
        accountContractId={account.accountContractId}
        guardianContractId={account.guardianContractId}
        currentNonce={account.guardianNonce}
        onAnnounce={announce}
      />

      <IntegrateModal
        open={openModal === "integrate"}
        onClose={() => setOpenModal(null)}
        account={account}
        onAnnounce={announce}
      />
    </div>
  );
}

export default App;

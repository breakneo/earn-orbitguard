import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AuditTimeline } from "./components/AuditTimeline";
import { ExternalLinkIcon, RefreshIcon, ShieldAlertIcon } from "./components/Icons";
import { MissionHeader } from "./components/MissionHeader";
import { PqInspector } from "./components/PqInspector";
import { ScenarioRunner } from "./components/ScenarioRunner";
import { TelemetryRow } from "./components/TelemetryRow";
import {
  activityToTimelineItems,
  loadVerifiedBaseline,
} from "./data/verifiedSnapshot";
import {
  executeSandboxScenario,
  fetchSandboxAccountState,
  fetchSandboxHealth,
} from "./lib/api";
import type {
  AuditTimelineItem,
  ConnectionMode,
  DemoScenarioName,
  ScenarioExecutionResult,
  SerializedAccountSnapshot,
} from "./types";

const MAX_AUTO_RETRIES = 10;
const RETRY_INTERVAL_MS = 4_000;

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
  const [guardianPublicKeySha256, setGuardianPublicKeySha256] = useState<string>(
    baseline.guardianPublicKeySha256,
  );
  const [demoScenariosReady, setDemoScenariosReady] = useState(false);
  const [sandboxModeLabel, setSandboxModeLabel] = useState<string | null>(null);
  const [liveTimeline, setLiveTimeline] = useState<AuditTimelineItem[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [runningScenario, setRunningScenario] =
    useState<DemoScenarioName | null>(null);
  const [lastResult, setLastResult] = useState<ScenarioExecutionResult | null>(
    null,
  );
  const [lastError, setLastError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const retryCountRef = useRef(0);
  const mountedRef = useRef(true);

  const announce = useCallback((message: string) => {
    setAnnouncement("");
    window.setTimeout(() => {
      if (mountedRef.current) {
        setAnnouncement(message);
      }
    }, 20);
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
        if (health.contracts.pqGuardianPublicKeySha256) {
          setGuardianPublicKeySha256(health.contracts.pqGuardianPublicKeySha256);
        }
        setLiveTimeline(activityToTimelineItems(state.recentActivity));
        setDemoScenariosReady(Boolean(health.demoScenariosReady));
        setSandboxModeLabel(
          health.mode === "ephemeral-provisioned"
            ? "Ephemeral Testnet Sandbox"
            : "Configured Testnet Sandbox",
        );
        setConnectionMode("live");
        setLastError(null);
        retryCountRef.current = 0;

        if (options?.manual) {
          announce("Synchronized live account telemetry from Stellar Testnet.");
        }
        return true;
      } catch {
        if (!mountedRef.current) return false;
        setConnectionMode((prev) => (prev === "live" ? "static" : "static"));
        setDemoScenariosReady(false);
        setSandboxModeLabel(null);
        if (options?.manual) {
          announce(
            "Local sandbox unreachable. Displaying verified Stellar Testnet snapshot.",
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
    }) => {
      setRunningScenario(payload.scenario);
      setLastError(null);
      announce(
        `Executing ${payload.scenario.replaceAll("_", " ")} on Stellar Testnet.`,
      );

      try {
        const response = await executeSandboxScenario(payload);
        if (!mountedRef.current) return;

        const { result } = response;
        setLastResult(result);
        if (result.afterState) {
          setAccount(result.afterState);
        }

        // Refresh full state + activity feed + revoked keys from sandbox
        try {
          const state = await fetchSandboxAccountState();
          if (mountedRef.current) {
            setAccount(state.account);
            setMerchants(state.merchants);
            setRevokedAgentKeys(state.revokedAgentKeys ?? []);
            setLiveTimeline(activityToTimelineItems(state.recentActivity));
          }
        } catch {
          // Retain already-applied afterState snapshot
        }

        announce(result.summary);
      } catch (err) {
        if (!mountedRef.current) return;
        const message =
          err instanceof Error
            ? err.message
            : "Scenario execution failed unexpectedly.";
        setLastError(message);
        announce(`Scenario failed: ${message}`);
      } finally {
        if (mountedRef.current) {
          setRunningScenario(null);
        }
      }
    },
    [announce],
  );

  const handleOfflineClick = useCallback(() => {
    const msg =
      "Local sandbox is offline. Start the stack with pnpm demo to run live Stellar Testnet scenarios.";
    setLastError(msg);
    announce(msg);
  }, [announce]);

  return (
    <div className="app-shell">
      <a href="#console-top" className="skip-link visually-hidden">
        Skip to console workspace
      </a>

      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <MissionHeader
        account={account}
        connectionMode={connectionMode}
        sandboxModeLabel={sandboxModeLabel}
        isRefreshing={isRefreshing}
        onRefresh={() => void syncWithSandbox({ manual: true })}
      />

      <main className="container console-main">
        {connectionMode === "static" ? (
          <div className="snapshot-banner" role="region" aria-label="Sandbox connection notice">
            <div className="snapshot-banner-copy">
              <div className="snapshot-banner-title">
                <ShieldAlertIcon />
                <strong>Sandbox Offline: Showing Verified Testnet Snapshot</strong>
              </div>
              <p>
                Displaying verified Stellar Testnet Protocol 30 deployment and E2E evidence from{" "}
                <code className="mono-code">docs/deployments.testnet.json</code>. Run{" "}
                <code className="mono-code">pnpm demo</code> locally to unlock live interactive scenario buttons. The Browser-Native ML-DSA-65 Inspector works offline below.
              </p>
            </div>
            <button
              type="button"
              className="btn-ghost btn-compact"
              onClick={() => void syncWithSandbox({ manual: true })}
              disabled={isRefreshing}
            >
              <RefreshIcon className={isRefreshing ? "icon-spin" : undefined} />
              <span>Retry Connection</span>
            </button>
          </div>
        ) : null}

        <TelemetryRow
          account={account}
          merchants={merchants}
          revokedAgentKeys={revokedAgentKeys}
          guardianPublicKeySha256={guardianPublicKeySha256}
          onAnnounce={announce}
        />

        <ScenarioRunner
          account={account}
          connectionMode={connectionMode}
          demoScenariosReady={demoScenariosReady}
          runningScenario={runningScenario}
          lastResult={lastResult}
          lastError={lastError}
          onRunScenario={(payload) => void handleRunScenario(payload)}
          onOfflineClick={handleOfflineClick}
        />

        <PqInspector
          accountContractId={account.accountContractId}
          guardianContractId={account.guardianContractId}
          currentNonce={account.guardianNonce}
          onAnnounce={announce}
        />

        <AuditTimeline
          liveItems={liveTimeline}
          verifiedItems={baseline.verifiedTimeline}
        />
      </main>

      <footer className="console-footer">
        <div className="container console-footer-inner">
          <p className="footer-note">
            OrbitGuard · Stellar Hacks: Full Orbit · Stellar Testnet (Protocol 30 &quot;Bell&quot;) · Zero private keys stored in browser.
          </p>
          <nav className="footer-links" aria-label="Base contract references">
            <a
              href={baseline.baseContracts.orbitGuardAccount.stellarLabUrl}
              target="_blank"
              rel="noreferrer"
              className="footer-link"
            >
              <span>Base OrbitGuardAccount (Stellar Lab)</span>
              <ExternalLinkIcon />
            </a>
            <a
              href={baseline.baseContracts.pqGuardian.stellarLabUrl}
              target="_blank"
              rel="noreferrer"
              className="footer-link"
            >
              <span>Base PqGuardian (Stellar Lab)</span>
              <ExternalLinkIcon />
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
export default App;

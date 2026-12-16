import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionGrid } from "./components/ActionGrid";
import { AuditFeed } from "./components/AuditFeed";
import { CustomPaymentProbe } from "./components/CustomPaymentProbe";
import {
  ExecutionStatusBar,
  type ExecutionStatusNotice,
} from "./components/ExecutionStatusBar";
import { IntegrateModal } from "./components/IntegrateModal";
import { KpiStrip } from "./components/KpiStrip";
import { MissionHeader } from "./components/MissionHeader";
import { PolicySettingsModal } from "./components/PolicySettingsModal";
import { PqLabModal } from "./components/PqLabModal";
import { VaultsModal } from "./components/VaultsModal";
import {
  activityToTimelineItems,
  loadVerifiedBaseline,
} from "./data/verifiedSnapshot";
import {
  attachExternalVault,
  executeCustomPaymentProbe,
  executeSandboxScenario,
  fetchSandboxAccountState,
  fetchSandboxHealth,
  fetchVaults,
  prepareGovernanceAction,
  provisionNonCustodialVault,
  selectVault,
  submitSignedGovernanceAction,
  updateSandboxPolicy,
} from "./lib/api";
import { fetchDirectTestnetSnapshot } from "./lib/directRpc";
import { formatErrorTag, truncateMiddle } from "./lib/format";
import {
  generateBrowserGuardianKeypair,
  signGovernanceDigestInBrowser,
  type BrowserGuardianKeyMaterial,
} from "./lib/vaultKeystore";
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
  VaultSummary,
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

  // Pillar 2: Multi-vault registry + browser-local ML-DSA-65 private keys (NEVER sent over HTTP!)
  const [vaults, setVaults] = useState<VaultSummary[]>([]);
  const [activeVault, setActiveVault] = useState<VaultSummary | null>(null);
  const [browserVaultKeys, setBrowserVaultKeys] = useState<
    Record<string, BrowserGuardianKeyMaterial>
  >({});

  const [runningScenario, setRunningScenario] =
    useState<DemoScenarioName | null>(null);
  const [isRunningCustomProbe, setIsRunningCustomProbe] = useState(false);
  const [isUpdatingPolicy, setIsUpdatingPolicy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<"payment" | "governance">("payment");
  const [verdict, setVerdict] = useState<ExecutionVerdict | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] =
    useState<ExecutionStatusNotice | null>(null);
  const [tour, setTour] = useState<TourProgressState>(INITIAL_TOUR_STATE);
  const [openModal, setOpenModal] = useState<ConsoleModalKind>(null);
  const [announcement, setAnnouncement] = useState("");

  const retryCountRef = useRef(0);
  const mountedRef = useRef(true);
  const tourCancelRequestedRef = useRef(false);
  const inspectedContractRef = useRef(baseline.account.accountContractId);

  const buildDefaultRpcWatchVaults = useCallback((): VaultSummary[] => {
    const now = baseline.executedAt;
    return [
      {
        id: "rpc_m2_demo",
        label: "M2 Verified Testnet Vault",
        custodyMode: "external-watch",
        accountContractId: baseline.account.accountContractId,
        guardianContractId: baseline.account.guardianContractId,
        guardianPublicKeySha256: baseline.guardianPublicKeySha256,
        allowlistedMerchant: baseline.merchants.allowlisted,
        untrustedMerchant: baseline.merchants.untrusted,
        canRunAgentPayments: false,
        canRelayerSubmitGovernance: false,
        hasServerGuardianKey: false,
        createdAt: now,
      },
      {
        id: "rpc_m1_base",
        label: "M1 Base Verified Contract",
        custodyMode: "external-watch",
        accountContractId: baseline.baseContracts.orbitGuardAccount.contractId,
        guardianContractId: baseline.baseContracts.pqGuardian.contractId,
        guardianPublicKeySha256:
          baseline.baseContracts.pqGuardian.guardianPublicKeySha256,
        allowlistedMerchant: baseline.merchants.allowlisted,
        untrustedMerchant: baseline.merchants.untrusted,
        canRunAgentPayments: false,
        canRelayerSubmitGovernance: false,
        hasServerGuardianKey: false,
        createdAt: now,
      },
    ];
  }, [baseline]);

  const isStaticPagesHost = useCallback((): boolean => {
    if (typeof window === "undefined") return false;
    const configuredApi = import.meta.env.VITE_API_BASE;
    if (typeof configuredApi === "string" && configuredApi.trim().length > 0) {
      return false;
    }
    return window.location.hostname.endsWith(".github.io");
  }, []);

  const activeBrowserKey = browserVaultKeys[account.accountContractId] ?? null;
  const hasBrowserGuardianKey = activeBrowserKey !== null;

  const canRunGovernance =
    connectionMode === "live" &&
    (hasBrowserGuardianKey ||
      Boolean(activeVault?.hasServerGuardianKey ?? demoScenariosReady));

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
      if (state.activeVault) setActiveVault(state.activeVault);
      if (state.vaults) setVaults(state.vaults);
      if (state.activeVault) {
        setDemoScenariosReady(Boolean(state.activeVault.canRunAgentPayments));
      }
    } catch {
      // Keep already-applied snapshot
    }
  }, []);

  const syncWithSandbox = useCallback(
    async (options?: { manual?: boolean }): Promise<boolean> => {
      if (options?.manual) {
        setIsRefreshing(true);
      }
      const skipLocalSandbox = isStaticPagesHost();
      try {
        if (!skipLocalSandbox) {
          const [health, state, vaultsList] = await Promise.all([
            fetchSandboxHealth(4_500),
            fetchSandboxAccountState({
              refresh: options?.manual,
              timeoutMs: 4_500,
            }),
            fetchVaults(4_500).catch(() => null),
          ]);
          if (!mountedRef.current) return false;
          if (!health.ok) {
            throw new Error("Sandbox health check returned ok=false");
          }

          setAccount(state.account);
          inspectedContractRef.current = state.account.accountContractId;
          setMerchants(state.merchants);
          setRevokedAgentKeys(state.revokedAgentKeys ?? []);
          setLiveTimeline(activityToTimelineItems(state.recentActivity));
          setDemoScenariosReady(Boolean(health.demoScenariosReady));
          const resolvedActiveVault =
            state.activeVault ??
            vaultsList?.activeVault ??
            health.activeVault ??
            null;
          const resolvedVaults =
            vaultsList?.vaults ?? state.vaults ?? health.vaults ?? [];
          if (resolvedActiveVault) {
            setActiveVault(resolvedActiveVault);
          }
          if (resolvedVaults.length > 0) {
            setVaults(resolvedVaults);
          }
          setConnectionMode("live");
          setLastError(null);
          setStatusNotice(null);
          retryCountRef.current = 0;

          if (options?.manual) {
            announce(
              "Synchronized live account telemetry from Stellar Testnet.",
            );
          }
          return true;
        }
      } catch {
        // Fall through to browser-direct public Stellar Testnet RPC inspection
      }

      try {
        const targetContractId = inspectedContractRef.current;
        const rpcSnapshot = await fetchDirectTestnetSnapshot(targetContractId, {
          timeoutMs: 8_000,
        });
        if (!mountedRef.current) return false;

        setAccount(rpcSnapshot);
        setMerchants({
          allowlisted:
            rpcSnapshot.allowlist[0] ?? baseline.merchants.allowlisted,
          untrusted: baseline.merchants.untrusted,
        });
        setDemoScenariosReady(false);
        setVaults((prev) => {
          const baseList =
            prev.length > 0 ? prev : buildDefaultRpcWatchVaults();
          const existing = baseList.find(
            (v) => v.accountContractId === rpcSnapshot.accountContractId,
          );
          if (existing) {
            setActiveVault(existing);
            return baseList;
          }
          const customWatch: VaultSummary = {
            id: `rpc_${rpcSnapshot.accountContractId.slice(0, 8).toLowerCase()}`,
            label: `Testnet ${truncateMiddle(rpcSnapshot.accountContractId, 5, 4)}`,
            custodyMode: "external-watch",
            accountContractId: rpcSnapshot.accountContractId,
            guardianContractId: rpcSnapshot.guardianContractId,
            guardianPublicKeySha256: null,
            allowlistedMerchant:
              rpcSnapshot.allowlist[0] ?? baseline.merchants.allowlisted,
            untrustedMerchant: baseline.merchants.untrusted,
            canRunAgentPayments: false,
            canRelayerSubmitGovernance: false,
            hasServerGuardianKey: false,
            createdAt: new Date().toISOString(),
          };
          setActiveVault(customWatch);
          return [...baseList, customWatch];
        });
        setConnectionMode("rpc-readonly");
        setLastError(null);

        if (options?.manual) {
          announce(
            "Synchronized live read-only telemetry directly from Stellar Testnet RPC.",
          );
        }
        return skipLocalSandbox;
      } catch {
        if (!mountedRef.current) return false;
        setConnectionMode("static");
        setDemoScenariosReady(false);
        if (options?.manual) {
          announce(
            "Local sandbox and public Testnet RPC unreachable. Showing verified Stellar Testnet snapshot.",
          );
        }
        return false;
      } finally {
        if (mountedRef.current && options?.manual) {
          setIsRefreshing(false);
        }
      }
    },
    [
      announce,
      baseline.merchants.allowlisted,
      baseline.merchants.untrusted,
      buildDefaultRpcWatchVaults,
      isStaticPagesHost,
    ],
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

  /**
   * Executes a single non-custodial governance step strictly in browser memory:
   * 1) POST /api/governance/prepare -> fetches exact on-chain nonce, expiresAt, actionDigestHex
   * 2) ml_dsa65.sign(digest, browserKey.secretKey, { context: "orbitguard-pq-v1" }) LOCALLY
   * 3) POST /api/governance/submit -> sends ONLY the 3,309-byte signature to relayer!
   */
  const runBrowserSignedGovernanceStep = useCallback(
    async (params: {
      action: "freeze" | "unfreeze" | "rotate_agent_key" | "update_policy";
      actionParams?: Record<string, unknown>;
      browserKey: BrowserGuardianKeyMaterial;
      accountContractId: string;
    }) => {
      const preparedRes = await prepareGovernanceAction({
        action: params.action,
        params: params.actionParams,
        accountContractId: params.accountContractId,
      });
      const { prepared } = preparedRes;

      const signed = signGovernanceDigestInBrowser(
        prepared.actionDigestHex,
        params.browserKey.secretKey,
      );

      return submitSignedGovernanceAction({
        action: params.action,
        nonce: prepared.nonce,
        expiresAt: prepared.expiresAt,
        signatureHex: signed.signatureHex,
        params: prepared.params,
        accountContractId: prepared.accountContractId,
        guardianContractId: prepared.guardianContractId,
      });
    },
    [],
  );

  /**
   * Executes governance scenarios (`pq_freeze_and_block`, `pq_rotate_and_unfreeze`, etc.)
   * using browser-local ML-DSA-65 signing whenever the active vault is browser-owned.
   */
  const executeBrowserGovernanceScenario = useCallback(
    async (
      scenario: DemoScenarioName,
      browserKey: BrowserGuardianKeyMaterial,
      currentAccount: SerializedAccountSnapshot,
    ): Promise<ExecutionVerdict> => {
      const started = Date.now();

      if (scenario === "pq_freeze_and_block") {
        const res = await runBrowserSignedGovernanceStep({
          action: "freeze",
          browserKey,
          accountContractId: currentAccount.accountContractId,
        });
        if (!res.ok || !res.result) {
          throw new Error(res.detail ?? "Browser-signed freeze rejected.");
        }
        setAccount(res.accountState);
        setMerchants(res.merchants);
        await refreshAccountStateOnly();
        return {
          mode: "governance",
          tone: res.result.policyError ? "warn" : "pq",
          badge: res.result.policyError ? "Blocked On-Chain" : "PQ Confirmed",
          custodyTag: "Browser ML-DSA-65 Signed (Non-Custodial)",
          headline: res.result.summary,
          errorTag: res.result.policyError
            ? formatErrorTag(
                res.result.policyError.code,
                res.result.policyError.contractErrorNumber,
              )
            : undefined,
          durationMs: Date.now() - started,
          txHash: res.result.txHash,
          stellarExpertUrl: res.result.links.stellarExpert,
        };
      }

      if (scenario === "pq_unfreeze") {
        const res = await runBrowserSignedGovernanceStep({
          action: "unfreeze",
          browserKey,
          accountContractId: currentAccount.accountContractId,
        });
        if (!res.ok || !res.result) {
          throw new Error(res.detail ?? "Browser-signed unfreeze rejected.");
        }
        setAccount(res.accountState);
        setMerchants(res.merchants);
        await refreshAccountStateOnly();
        return {
          mode: "governance",
          tone: "pq",
          badge: "PQ Confirmed",
          custodyTag: "Browser ML-DSA-65 Signed (Non-Custodial)",
          headline: res.result.summary,
          durationMs: Date.now() - started,
          txHash: res.result.txHash,
          stellarExpertUrl: res.result.links.stellarExpert,
        };
      }

      // pq_rotate_agent or pq_rotate_and_unfreeze
      const rotRes = await runBrowserSignedGovernanceStep({
        action: "rotate_agent_key",
        browserKey,
        accountContractId: currentAccount.accountContractId,
      });
      if (!rotRes.ok || !rotRes.result) {
        throw new Error(
          rotRes.detail ?? "Browser-signed key rotation rejected.",
        );
      }

      let latestState = rotRes.accountState;
      let secondaryTx: ExecutionVerdict["secondaryTx"];

      if (scenario === "pq_rotate_and_unfreeze" && latestState.frozen) {
        const unfRes = await runBrowserSignedGovernanceStep({
          action: "unfreeze",
          browserKey,
          accountContractId: currentAccount.accountContractId,
        });
        if (!unfRes.ok || !unfRes.result) {
          throw new Error(unfRes.detail ?? "Browser-signed unfreeze rejected.");
        }
        latestState = unfRes.accountState;
        secondaryTx = {
          label: "Unfreeze Tx",
          txHash: unfRes.result.txHash,
          stellarExpertUrl: unfRes.result.links.stellarExpert,
        };
      }

      setAccount(latestState);
      setMerchants(rotRes.merchants);
      await refreshAccountStateOnly();

      return {
        mode: "governance",
        tone: "pq",
        badge: "PQ Confirmed",
        custodyTag: "Browser ML-DSA-65 Signed (Non-Custodial)",
        headline: secondaryTx
          ? `Browser ML-DSA-65 rotated agent key (nonce ${rotRes.result.nonce}) & unfroze vault; old key revoked.`
          : rotRes.result.summary,
        durationMs: Date.now() - started,
        txHash: rotRes.result.txHash,
        stellarExpertUrl: rotRes.result.links.stellarExpert,
        secondaryTx,
      };
    },
    [refreshAccountStateOnly, runBrowserSignedGovernanceStep],
  );

  const handleRunScenario = useCallback(
    async (payload: {
      scenario: DemoScenarioName;
      amountXlm?: string;
      chunks?: number;
    }): Promise<ExecutionVerdict | null> => {
      const gov = isGovernanceScenario(payload.scenario);
      const useBrowserKey = gov && activeBrowserKey !== null;

      setRunningScenario(payload.scenario);
      setBusyMode(gov ? "governance" : "payment");
      setBusyLabel(
        useBrowserKey
          ? `Signing ${payload.scenario.replaceAll("_", " ")} locally in browser (ML-DSA-65) & relaying...`
          : `Executing ${payload.scenario.replaceAll("_", " ")} on Stellar Testnet...`,
      );
      setLastError(null);
      setStatusNotice(null);
      announce(
        useBrowserKey
          ? `Signing ${payload.scenario.replaceAll("_", " ")} in browser with ML-DSA-65.`
          : `Executing ${payload.scenario.replaceAll("_", " ")} on Stellar Testnet.`,
      );

      try {
        if (useBrowserKey && activeBrowserKey) {
          const nextVerdict = await executeBrowserGovernanceScenario(
            payload.scenario,
            activeBrowserKey,
            account,
          );
          if (!mountedRef.current) return null;
          setVerdict(nextVerdict);
          announce(nextVerdict.headline);
          return nextVerdict;
        }

        const response = await executeSandboxScenario(payload);
        if (!mountedRef.current) return null;

        const { result } = response;
        const nextVerdict = scenarioToVerdict(result);
        setVerdict(nextVerdict);
        if (result.afterState) {
          setAccount(result.afterState);
        }
        await refreshAccountStateOnly();
        announce(result.summary);
        return nextVerdict;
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
    [
      account,
      activeBrowserKey,
      announce,
      executeBrowserGovernanceScenario,
      refreshAccountStateOnly,
    ],
  );

  const handleCustomPaymentProbe = useCallback(
    async (payload: { amountXlm: string; merchantAddress: string }) => {
      setIsRunningCustomProbe(true);
      setBusyMode("payment");
      setBusyLabel(
        `Probing ${payload.amountXlm} XLM → ${truncateMiddle(payload.merchantAddress, 6, 4)} via HTTP 402 & __check_auth...`,
      );
      setLastError(null);
      setStatusNotice(null);
      announce(
        `Sending custom payment probe of ${payload.amountXlm} XLM on Stellar Testnet.`,
      );

      try {
        const res = await executeCustomPaymentProbe(payload);
        if (!mountedRef.current) return;

        const { result } = res;
        if (res.accountState) setAccount(res.accountState);
        if (res.merchants) setMerchants(res.merchants);

        const errorTag = result.policyError
          ? formatErrorTag(
              result.policyError.code,
              result.policyError.contractErrorNumber,
            )
          : undefined;

        setVerdict({
          mode: "payment",
          tone:
            result.status === "SETTLED"
              ? "ok"
              : result.status === "BLOCKED_ON_CHAIN"
                ? "warn"
                : "danger",
          badge:
            result.status === "SETTLED"
              ? "Custom Settled"
              : result.status === "BLOCKED_ON_CHAIN"
                ? "Blocked On-Chain"
                : "Failed",
          headline: result.summary,
          errorTag,
          durationMs: result.durationMs,
          txHash: result.txHash,
          stellarExpertUrl: result.links?.stellarExpert,
        });

        await refreshAccountStateOnly();
        announce(result.summary);
      } catch (err) {
        if (!mountedRef.current) return;
        const message =
          err instanceof Error ? err.message : "Custom payment probe failed.";
        setLastError(message);
        announce(`Custom payment probe failed: ${message}`);
      } finally {
        if (mountedRef.current) {
          setIsRunningCustomProbe(false);
          setBusyLabel(null);
        }
      }
    },
    [announce, refreshAccountStateOnly],
  );

  const handlePolicyUpdate = useCallback(
    async (payload: PolicyUpdateRequest): Promise<boolean> => {
      const useBrowserKey = activeBrowserKey !== null;
      setIsUpdatingPolicy(true);
      setBusyMode("governance");
      setBusyLabel(
        useBrowserKey
          ? "Signing policy update locally in browser (ML-DSA-65) & relaying..."
          : "Signing CAP-87 ML-DSA-65 policy update and submitting to Stellar Testnet...",
      );
      setLastError(null);
      setStatusNotice(null);
      announce("Signing ML-DSA-65 policy update on Stellar Testnet.");

      try {
        if (useBrowserKey && activeBrowserKey) {
          const res = await runBrowserSignedGovernanceStep({
            action: "update_policy",
            actionParams: {
              ...(payload.dailyLimitXlm !== undefined
                ? { dailyLimitXlm: payload.dailyLimitXlm }
                : {}),
              ...(payload.maxPerTxXlm !== undefined
                ? { maxPerTxXlm: payload.maxPerTxXlm }
                : {}),
              ...(payload.allowlist !== undefined
                ? { allowlist: payload.allowlist }
                : {}),
            },
            browserKey: activeBrowserKey,
            accountContractId: account.accountContractId,
          });
          if (!mountedRef.current) return false;
          if (!res.ok || !res.result) {
            throw new Error(
              res.detail ?? "Browser-signed policy update rejected on-chain.",
            );
          }
          setAccount(res.accountState);
          setMerchants(res.merchants);
          setVerdict({
            mode: "governance",
            tone: "pq",
            badge: "Policy Updated",
            custodyTag: "Browser ML-DSA-65 Signed (Non-Custodial)",
            headline: res.result.summary,
            durationMs: res.result.durationMs,
            txHash: res.result.txHash,
            stellarExpertUrl: res.result.links.stellarExpert,
          });
          await refreshAccountStateOnly();
          announce(res.result.summary);
          return true;
        }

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
    [
      account.accountContractId,
      activeBrowserKey,
      announce,
      refreshAccountStateOnly,
      runBrowserSignedGovernanceStep,
    ],
  );

  // Pillar 2: Create Non-Custodial Vault (keygen strictly in browser, send ONLY public key!)
  const handleCreateNonCustodialVault = useCallback(
    async (params: {
      label: string;
      dailyLimitXlm: string;
      maxPerTxXlm: string;
    }): Promise<boolean> => {
      const started = Date.now();
      setBusyMode("governance");
      setBusyLabel(
        "Generating ML-DSA-65 keypair in browser & deploying non-custodial vault on Testnet...",
      );
      setLastError(null);
      setStatusNotice(null);

      try {
        // Keypair generated strictly inside browser memory — secret key NEVER transmitted!
        const keyMaterial = generateBrowserGuardianKeypair();

        const res = await provisionNonCustodialVault({
          label: params.label,
          guardianPublicKeyHex: keyMaterial.publicKeyHex,
          dailyLimitXlm: params.dailyLimitXlm,
          maxPerTxXlm: params.maxPerTxXlm,
        });
        if (!mountedRef.current) return false;

        // Store secret key strictly in browser state keyed by deployed accountContractId
        setBrowserVaultKeys((prev) => ({
          ...prev,
          [res.accountState.accountContractId]: keyMaterial,
        }));
        setActiveVault(res.vault);
        setVaults(res.vaults);
        setAccount(res.accountState);
        inspectedContractRef.current = res.accountState.accountContractId;
        setMerchants(res.merchants);
        setDemoScenariosReady(Boolean(res.vault.canRunAgentPayments));

        const accountDeployTx = res.provisioningTransactions.find((t) =>
          t.action.includes("orbitguard_account"),
        );

        setVerdict({
          mode: "governance",
          tone: "pq",
          badge: "Vault Deployed",
          custodyTag: "Browser ML-DSA-65 Key (Non-Custodial)",
          headline: `Non-custodial vault "${res.vault.label}" deployed on Testnet (${truncateMiddle(res.accountState.accountContractId, 6, 5)}); ML-DSA-65 private key never left browser.`,
          durationMs: Date.now() - started,
          txHash: accountDeployTx?.txHash,
          stellarExpertUrl: accountDeployTx?.stellarExpertUrl,
        });

        await refreshAccountStateOnly();
        announce(
          `Non-custodial vault ${res.vault.label} deployed on Stellar Testnet.`,
        );
        return true;
      } catch (err) {
        if (!mountedRef.current) return false;
        const message =
          err instanceof Error
            ? err.message
            : "Non-custodial vault provisioning failed.";
        setLastError(message);
        announce(`Vault provisioning failed: ${message}`);
        return false;
      } finally {
        if (mountedRef.current) {
          setBusyLabel(null);
        }
      }
    },
    [announce, refreshAccountStateOnly],
  );

  const handleSelectVault = useCallback(
    async (vaultId: string) => {
      setBusyMode("governance");
      setBusyLabel("Switching active OrbitGuard vault...");
      setLastError(null);
      try {
        if (connectionMode === "rpc-readonly") {
          const target = vaults.find((v) => v.id === vaultId);
          if (!target) {
            throw new Error(`Vault "${vaultId}" not found.`);
          }
          const rpcSnapshot = await fetchDirectTestnetSnapshot(
            target.accountContractId,
          );
          if (!mountedRef.current) return;
          inspectedContractRef.current = rpcSnapshot.accountContractId;
          setActiveVault(target);
          setAccount(rpcSnapshot);
          setMerchants({
            allowlisted:
              rpcSnapshot.allowlist[0] ?? baseline.merchants.allowlisted,
            untrusted: baseline.merchants.untrusted,
          });
          setDemoScenariosReady(false);
          announce(
            `Loaded live Testnet RPC state for ${target.label}.`,
          );
          return;
        }

        const res = await selectVault(vaultId);
        if (!mountedRef.current) return;
        inspectedContractRef.current = res.accountState.accountContractId;
        setActiveVault(res.vault);
        setVaults(res.vaults);
        setAccount(res.accountState);
        setMerchants(res.merchants);
        setRevokedAgentKeys(res.revokedAgentKeys ?? []);
        setLiveTimeline(activityToTimelineItems(res.recentActivity));
        setDemoScenariosReady(Boolean(res.vault.canRunAgentPayments));
        announce(`Switched active vault to ${res.vault.label}.`);
      } catch (err) {
        if (!mountedRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to switch vault.";
        setLastError(message);
      } finally {
        if (mountedRef.current) {
          setBusyLabel(null);
        }
      }
    },
    [
      announce,
      baseline.merchants.allowlisted,
      baseline.merchants.untrusted,
      connectionMode,
      vaults,
    ],
  );

  const handleAttachExternalVault = useCallback(
    async (params: {
      accountContractId: string;
      label?: string;
    }): Promise<boolean> => {
      setBusyMode("governance");
      setBusyLabel(
        `Reading live on-chain state for ${truncateMiddle(params.accountContractId, 6, 5)}...`,
      );
      setLastError(null);
      try {
        if (connectionMode === "rpc-readonly") {
          const rpcSnapshot = await fetchDirectTestnetSnapshot(
            params.accountContractId,
          );
          if (!mountedRef.current) return false;
          inspectedContractRef.current = rpcSnapshot.accountContractId;
          const label =
            params.label?.trim() ||
            `Attached ${truncateMiddle(rpcSnapshot.accountContractId, 6, 4)}`;
          const newWatchVault: VaultSummary = {
            id: `rpc_ext_${rpcSnapshot.accountContractId.slice(0, 8).toLowerCase()}`,
            label,
            custodyMode: "external-watch",
            accountContractId: rpcSnapshot.accountContractId,
            guardianContractId: rpcSnapshot.guardianContractId,
            guardianPublicKeySha256: null,
            allowlistedMerchant:
              rpcSnapshot.allowlist[0] ?? baseline.merchants.allowlisted,
            untrustedMerchant: baseline.merchants.untrusted,
            canRunAgentPayments: false,
            canRelayerSubmitGovernance: false,
            hasServerGuardianKey: false,
            createdAt: new Date().toISOString(),
          };
          setVaults((prev) => {
            const exists = prev.find(
              (v) => v.accountContractId === newWatchVault.accountContractId,
            );
            if (exists) {
              const updated = { ...exists, label };
              setActiveVault(updated);
              return prev.map((v) =>
                v.accountContractId === updated.accountContractId ? updated : v,
              );
            }
            setActiveVault(newWatchVault);
            return [...prev, newWatchVault];
          });
          setAccount(rpcSnapshot);
          setMerchants({
            allowlisted:
              rpcSnapshot.allowlist[0] ?? baseline.merchants.allowlisted,
            untrusted: baseline.merchants.untrusted,
          });
          setDemoScenariosReady(false);
          announce(`Attached live Testnet RPC vault ${label}.`);
          return true;
        }

        const res = await attachExternalVault(params);
        if (!mountedRef.current) return false;
        inspectedContractRef.current = res.accountState.accountContractId;
        setActiveVault(res.vault);
        setVaults(res.vaults);
        setAccount(res.accountState);
        setMerchants(res.merchants);
        setDemoScenariosReady(Boolean(res.vault.canRunAgentPayments));
        await refreshAccountStateOnly();
        announce(`Attached Testnet vault ${res.vault.label}.`);
        return true;
      } catch (err) {
        if (!mountedRef.current) return false;
        const message =
          err instanceof Error ? err.message : "Failed to attach Testnet vault.";
        setLastError(message);
        return false;
      } finally {
        if (mountedRef.current) {
          setBusyLabel(null);
        }
      }
    },
    [
      announce,
      baseline.merchants.allowlisted,
      baseline.merchants.untrusted,
      connectionMode,
      refreshAccountStateOnly,
    ],
  );

  const handleImportDecryptedKey = useCallback(
    async (params: {
      accountContractId: string;
      guardianContractId: string;
      label: string;
      keyMaterial: BrowserGuardianKeyMaterial;
    }): Promise<boolean> => {
      setBrowserVaultKeys((prev) => ({
        ...prev,
        [params.accountContractId]: params.keyMaterial,
      }));
      if (connectionMode === "live") {
        await handleAttachExternalVault({
          accountContractId: params.accountContractId,
          label: params.label,
        });
      }
      announce(
        `Restored browser ML-DSA-65 key for ${truncateMiddle(params.accountContractId, 6, 5)}.`,
      );
      return true;
    },
    [announce, connectionMode, handleAttachExternalVault],
  );

  const handleStartTour = useCallback(async () => {
    if (connectionMode !== "live" || !demoScenariosReady) return;
    if (busyLabel !== null || tour.active) return;

    tourCancelRequestedRef.current = false;
    const tourStarted = Date.now();
    let lastCompletedVerdict: ExecutionVerdict | null = null;
    let completedSteps = 0;
    let latestAccountSnapshot = account;

    setLastError(null);
    setStatusNotice(null);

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
      setBusyLabel(
        `Step ${stepNum}/${FOUR_ACT_TOUR_STEPS.length}: ${step.label}`,
      );
      announce(
        `Tour Step ${stepNum} of ${FOUR_ACT_TOUR_STEPS.length}: ${step.label}`,
      );

      try {
        if (step.mode === "governance" && activeBrowserKey) {
          const stepVerdict = await executeBrowserGovernanceScenario(
            step.payload.scenario,
            activeBrowserKey,
            latestAccountSnapshot,
          );
          if (!mountedRef.current) return;
          lastCompletedVerdict = stepVerdict;
          completedSteps = stepNum;
          setVerdict(stepVerdict);
          const fresh = await fetchSandboxAccountState();
          latestAccountSnapshot = fresh.account;
          setAccount(fresh.account);
        } else {
          const response = await executeSandboxScenario(step.payload);
          if (!mountedRef.current) return;

          const { result } = response;
          const stepVerdict = scenarioToVerdict(result);
          lastCompletedVerdict = stepVerdict;
          completedSteps = stepNum;
          setVerdict(stepVerdict);
          if (result.afterState) {
            latestAccountSnapshot = result.afterState;
            setAccount(result.afterState);
          }
          await refreshAccountStateOnly();
        }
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
        mode: lastCompletedVerdict?.mode ?? "payment",
        tone: "warn",
        badge: "Tour Stopped",
        headline: `Guided tour stopped after Step ${completedSteps}/${FOUR_ACT_TOUR_STEPS.length}.`,
        durationMs: Date.now() - tourStarted,
        txHash: lastCompletedVerdict?.txHash,
        stellarExpertUrl: lastCompletedVerdict?.stellarExpertUrl,
      });
      announce(`4-Act Tour stopped after Step ${completedSteps}.`);
    } else if (completedSteps === FOUR_ACT_TOUR_STEPS.length) {
      setVerdict({
        mode: "governance",
        tone: "ok",
        badge: "Tour Complete",
        custodyTag: activeBrowserKey
          ? "Browser ML-DSA-65 Signed (Non-Custodial)"
          : undefined,
        headline:
          "Full 4-Act Tour verified (6/6): charge, over-cap block, untrusted block, PQ freeze, frozen block, and key rotation.",
        durationMs: Date.now() - tourStarted,
        txHash: lastCompletedVerdict?.txHash,
        stellarExpertUrl: lastCompletedVerdict?.stellarExpertUrl,
        secondaryTx: lastCompletedVerdict?.secondaryTx,
      });
      announce(
        "Full 4-Act Tour completed: all 6 Stellar Testnet steps verified.",
      );
    }
  }, [
    account,
    activeBrowserKey,
    announce,
    busyLabel,
    connectionMode,
    demoScenariosReady,
    executeBrowserGovernanceScenario,
    refreshAccountStateOnly,
    tour.active,
  ]);

  const handleCancelTour = useCallback(() => {
    tourCancelRequestedRef.current = true;
    setTour((prev) => (prev.active ? { ...prev, cancelling: true } : prev));
    announce("Cancelling 4-Act Tour after current on-chain step finishes.");
  }, [announce]);

  const handleOfflineClick = useCallback(() => {
    if (connectionMode === "connecting") return;
    const notice: ExecutionStatusNotice =
      connectionMode === "live"
        ? {
            badge: "Watch-Only Vault",
            text: "This vault has no active signer. Open Vaults to switch vaults or import an encrypted browser ML-DSA-65 key.",
          }
        : connectionMode === "rpc-readonly"
          ? {
              badge: "Read-Only Preview",
              text: "Live Testnet RPC preview (read-only). Run pnpm demo locally for write transactions, or inspect any C... vault in Vaults and test ML-DSA-65 in PQ Lab.",
            }
          : {
              badge: "Snapshot Preview",
              text: "Local sandbox is offline. Run pnpm demo locally for live Testnet transactions, or open PQ Lab offline.",
            };
    setLastError(null);
    setStatusNotice(notice);
    announce(notice.text);
  }, [announce, connectionMode]);

  const isAnyBusy =
    busyLabel !== null ||
    isUpdatingPolicy ||
    isRunningCustomProbe ||
    tour.active;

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

      {/* Band 1: Full-Bleed Compact Top Mission Bar (~50px) */}
      <MissionHeader
        account={account}
        connectionMode={connectionMode}
        activeVault={activeVault}
        hasBrowserGuardianKey={hasBrowserGuardianKey}
        vaultCount={vaults.length}
        isRefreshing={isRefreshing}
        onRefresh={() => void syncWithSandbox({ manual: true })}
        onOpenModal={(modal) => setOpenModal(modal)}
      />

      {/* Band 2: Pinned Full-Bleed Live Execution Status Bar (~62px) */}
      <ExecutionStatusBar
        connectionMode={connectionMode}
        demoScenariosReady={demoScenariosReady}
        busyLabel={busyLabel}
        busyMode={busyMode}
        verdict={verdict}
        lastError={lastError}
        statusNotice={statusNotice}
        tour={tour}
        onStartTour={() => void handleStartTour()}
        onCancelTour={handleCancelTour}
      />

      {/* Band 3: Full-Bleed Edge-to-Edge Zero-Scroll Two-Column Workspace */}
      <main className="workspace-grid" data-testid="workspace-grid">
        <div className="workspace-left" data-testid="workspace-left">
          <KpiStrip
            account={account}
            revokedAgentKeys={revokedAgentKeys}
            onOpenPolicySettings={() => setOpenModal("policy")}
            onAnnounce={announce}
          />

          {/* Pillar 3: Inline Custom Payment & Merchant Probe */}
          <CustomPaymentProbe
            merchants={merchants}
            connectionMode={connectionMode}
            canRunPayments={demoScenariosReady}
            isBusy={isAnyBusy}
            isRunningCustom={isRunningCustomProbe}
            onSendCustomProbe={(payload) => void handleCustomPaymentProbe(payload)}
            onOfflineClick={handleOfflineClick}
          />

          <ActionGrid
            account={account}
            merchants={merchants}
            connectionMode={connectionMode}
            demoScenariosReady={demoScenariosReady}
            canRunGovernance={canRunGovernance}
            isNonCustodialKey={hasBrowserGuardianKey}
            runningScenario={runningScenario}
            isBusy={isAnyBusy}
            onRunScenario={(payload) => void handleRunScenario(payload)}
            onOfflineClick={handleOfflineClick}
          />

          {/* Compact Custody & Beta Security Telemetry Bar */}
          <footer className="workspace-telemetry-footer">
            <div className="telemetry-footer-left mono-code">
              <span
                className="telemetry-vault-tag"
                title={activeVault?.label ?? "Default Sandbox"}
              >
                {activeVault?.label ?? "Default Sandbox"}
              </span>
              <span className="telemetry-sep" aria-hidden="true">·</span>
              <span className="telemetry-contract-id" title={account.accountContractId}>
                Acct {truncateMiddle(account.accountContractId, 4, 4)}
              </span>
              <span className="telemetry-sep" aria-hidden="true">·</span>
              <span className="telemetry-contract-id" title={account.guardianContractId}>
                PQ {truncateMiddle(account.guardianContractId, 4, 4)}
              </span>
            </div>
            <span className="telemetry-beta-note">
              <span className="telemetry-beta-prefix">Protocol 30 </span>
              Testnet Beta · Unaudited
            </span>
          </footer>
        </div>

        <div className="workspace-right" data-testid="workspace-right">
          <AuditFeed
            liveItems={liveTimeline}
            verifiedItems={baseline.verifiedTimeline}
          />
        </div>
      </main>

      {/* 4 Native <dialog> Modals */}
      <VaultsModal
        open={openModal === "vaults"}
        onClose={() => setOpenModal(null)}
        connectionMode={connectionMode}
        account={account}
        merchants={merchants}
        vaults={vaults}
        activeVault={activeVault}
        browserVaultKeys={browserVaultKeys}
        isBusy={isAnyBusy}
        onCreateNonCustodialVault={handleCreateNonCustodialVault}
        onSelectVault={handleSelectVault}
        onAttachExternalVault={handleAttachExternalVault}
        onImportDecryptedKey={handleImportDecryptedKey}
        onAnnounce={announce}
      />

      <PolicySettingsModal
        open={openModal === "policy"}
        onClose={() => setOpenModal(null)}
        account={account}
        merchants={merchants}
        connectionMode={connectionMode}
        canSubmitGovernance={canRunGovernance}
        isNonCustodialBrowserKey={hasBrowserGuardianKey}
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
        allowlistedMerchant={merchants.allowlisted}
        onAnnounce={announce}
      />
    </div>
  );
}

export default App;

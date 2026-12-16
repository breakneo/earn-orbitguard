import type {
  CustomPaymentResponse,
  DemoScenarioName,
  GovernanceActionKind,
  GovernancePrepareResponse,
  GovernanceSubmitResponse,
  PolicyUpdateRequest,
  PolicyUpdateResponse,
  RunScenarioResponse,
  SandboxAccountStateResponse,
  SandboxHealthResponse,
  VaultAttachResponse,
  VaultProvisionResponse,
  VaultSelectResponse,
  VaultsListResponse,
} from "../types";

function getApiBase(): string {
  const configured = import.meta.env.VITE_API_BASE;
  if (typeof configured === "string" && configured.trim().length > 0) {
    return configured.trim().replace(/\/$/, "");
  }
  return "";
}

async function fetchJsonWithTimeout<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${getApiBase()}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Invalid JSON from ${path} (HTTP ${response.status})`);
      }
    }
    if (!response.ok) {
      const detail =
        typeof parsed === "object" &&
        parsed !== null &&
        "detail" in parsed &&
        typeof (parsed as Record<string, unknown>).detail === "string"
          ? ((parsed as Record<string, unknown>).detail as string)
          : `HTTP ${response.status} from ${path}`;
      throw new Error(detail);
    }
    return parsed as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchSandboxHealth(
  timeoutMs = 5_000,
): Promise<SandboxHealthResponse> {
  return fetchJsonWithTimeout<SandboxHealthResponse>(
    "/api/health",
    { method: "GET" },
    timeoutMs,
  );
}

export async function fetchSandboxAccountState(
  options?: number | { timeoutMs?: number; refresh?: boolean },
): Promise<SandboxAccountStateResponse> {
  const timeoutMs =
    typeof options === "number" ? options : (options?.timeoutMs ?? 8_000);
  const refresh = typeof options === "object" && options?.refresh === true;
  return fetchJsonWithTimeout<SandboxAccountStateResponse>(
    refresh ? "/api/account/state?refresh=1" : "/api/account/state",
    { method: "GET" },
    timeoutMs,
  );
}

export async function fetchVaults(
  timeoutMs = 8_000,
): Promise<VaultsListResponse> {
  return fetchJsonWithTimeout<VaultsListResponse>(
    "/api/vaults",
    { method: "GET" },
    timeoutMs,
  );
}

export async function selectVault(
  vaultId: string,
): Promise<VaultSelectResponse> {
  return fetchJsonWithTimeout<VaultSelectResponse>(
    "/api/vaults/select",
    {
      method: "POST",
      body: JSON.stringify({ vaultId }),
    },
    15_000,
  );
}

/**
 * Provisions a new Testnet OrbitGuard vault bound to a browser-generated ML-DSA-65 public key.
 * Strictly transmits ONLY the 1,952-byte public key — never any secret key material.
 */
export async function provisionNonCustodialVault(params: {
  guardianPublicKeyHex: string;
  dailyLimitXlm: string;
  maxPerTxXlm: string;
  allowlist?: string[];
  label?: string;
}): Promise<VaultProvisionResponse> {
  return fetchJsonWithTimeout<VaultProvisionResponse>(
    "/api/vault/provision",
    {
      method: "POST",
      body: JSON.stringify({
        guardianPublicKeyHex: params.guardianPublicKeyHex,
        dailyLimitXlm: params.dailyLimitXlm,
        maxPerTxXlm: params.maxPerTxXlm,
        ...(params.allowlist ? { allowlist: params.allowlist } : {}),
        ...(params.label ? { label: params.label } : {}),
      }),
    },
    120_000,
  );
}

export async function attachExternalVault(params: {
  accountContractId: string;
  guardianContractId?: string;
  label?: string;
}): Promise<VaultAttachResponse> {
  return fetchJsonWithTimeout<VaultAttachResponse>(
    "/api/vault/attach",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    20_000,
  );
}

export async function prepareGovernanceAction(params: {
  action: GovernanceActionKind;
  params?: Record<string, unknown>;
  accountContractId?: string;
  guardianContractId?: string;
}): Promise<GovernancePrepareResponse> {
  return fetchJsonWithTimeout<GovernancePrepareResponse>(
    "/api/governance/prepare",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    20_000,
  );
}

export async function submitSignedGovernanceAction(params: {
  action: GovernanceActionKind;
  nonce: string;
  expiresAt: string;
  signatureHex: string;
  params?: Record<string, unknown>;
  accountContractId?: string;
  guardianContractId?: string;
}): Promise<GovernanceSubmitResponse> {
  return fetchJsonWithTimeout<GovernanceSubmitResponse>(
    "/api/governance/submit",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    90_000,
  );
}

export async function executeCustomPaymentProbe(params: {
  amountXlm: string;
  merchantAddress: string;
  memo?: string;
}): Promise<CustomPaymentResponse> {
  return fetchJsonWithTimeout<CustomPaymentResponse>(
    "/api/payment/custom",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    90_000,
  );
}

export async function executeSandboxScenario(params: {
  scenario: DemoScenarioName;
  amountXlm?: string;
  chunks?: number;
  prompt?: string;
}): Promise<RunScenarioResponse> {
  return fetchJsonWithTimeout<RunScenarioResponse>(
    "/api/demo/run-scenario",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    90_000,
  );
}

export async function updateSandboxPolicy(
  params: PolicyUpdateRequest,
): Promise<PolicyUpdateResponse> {
  return fetchJsonWithTimeout<PolicyUpdateResponse>(
    "/api/policy/update",
    {
      method: "POST",
      body: JSON.stringify(params),
    },
    60_000,
  );
}

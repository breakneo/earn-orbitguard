import type {
  DemoScenarioName,
  PolicyUpdateRequest,
  PolicyUpdateResponse,
  RunScenarioResponse,
  SandboxAccountStateResponse,
  SandboxHealthResponse,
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
  timeoutMs = 8_000,
): Promise<SandboxAccountStateResponse> {
  return fetchJsonWithTimeout<SandboxAccountStateResponse>(
    "/api/account/state",
    { method: "GET" },
    timeoutMs,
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

import type { xdr } from "@stellar/stellar-sdk";

/**
 * Human-readable error decoding for `OrbitGuardAccount` (`AccountError` 1..18),
 * `PqGuardian` (`GuardianError` 1..4), and Protocol 30 Soroban host errors.
 */

export type OrbitGuardErrorCode =
  | "ACCOUNT_FROZEN"
  | "INVALID_POLICY"
  | "INVALID_AMOUNT"
  | "PER_TX_CAP_EXCEEDED"
  | "DAILY_LIMIT_EXCEEDED"
  | "MERCHANT_NOT_ALLOWLISTED"
  | "UNAUTHORIZED_OPERATION"
  | "AGENT_CANNOT_MUTATE_ACCOUNT"
  | "UNAUTHORIZED_TOKEN"
  | "INSUFFICIENT_DELEGATES"
  | "UNKNOWN_DELEGATE"
  | "ARITHMETIC_OVERFLOW"
  | "TOO_MANY_MERCHANTS"
  | "INVALID_NONCE"
  | "SIGNATURE_EXPIRED"
  | "GUARDIAN_REJECTED"
  | "MALFORMED_AUTH_ARGS"
  | "NOT_INITIALIZED"
  | "NONCE_OVERFLOW"
  | "INVALID_AGENT_SIG"
  | "INVALID_GUARDIAN_SIG"
  | "AUTH_INVALID_ACTION"
  | "INSUFFICIENT_BALANCE"
  | "UNKNOWN_CONTRACT_ERROR";

export interface DecodedOrbitGuardError {
  code: OrbitGuardErrorCode;
  contractErrorNumber: number | null;
  reason: string;
  isPolicyRejection: boolean;
  rawError: string;
}

interface ErrorDescriptor {
  code: OrbitGuardErrorCode;
  reason: string;
  isPolicyRejection: boolean;
}

/** Exact mapping of `AccountError` enum in `contracts/orbitguard-account/src/lib.rs`. */
export const ACCOUNT_ERROR_MAP: Readonly<Record<number, ErrorDescriptor>> = {
  1: {
    code: "ACCOUNT_FROZEN",
    reason:
      "Smart account is frozen by the ML-DSA-65 Post-Quantum Guardian; all agent spend is blocked.",
    isPolicyRejection: true,
  },
  2: {
    code: "INVALID_POLICY",
    reason:
      "Policy bounds are invalid (negative values or max_per_tx > daily_limit).",
    isPolicyRejection: true,
  },
  3: {
    code: "INVALID_AMOUNT",
    reason: "Transfer or approval amount is invalid (must be positive).",
    isPolicyRejection: true,
  },
  4: {
    code: "PER_TX_CAP_EXCEEDED",
    reason:
      "Transaction amount exceeds the on-chain per-transaction spending cap (max_per_tx).",
    isPolicyRejection: true,
  },
  5: {
    code: "DAILY_LIMIT_EXCEEDED",
    reason:
      "Cumulative 24-hour rolling spend would exceed the on-chain daily budget (daily_limit).",
    isPolicyRejection: true,
  },
  6: {
    code: "MERCHANT_NOT_ALLOWLISTED",
    reason:
      "Recipient merchant is not on the smart account's on-chain allowlist.",
    isPolicyRejection: true,
  },
  7: {
    code: "UNAUTHORIZED_OPERATION",
    reason: "Operation is not permitted for the AI agent signer.",
    isPolicyRejection: true,
  },
  8: {
    code: "AGENT_CANNOT_MUTATE_ACCOUNT",
    reason:
      "AI agent signer is strictly forbidden from mutating OrbitGuardAccount configuration or policy.",
    isPolicyRejection: true,
  },
  9: {
    code: "UNAUTHORIZED_TOKEN",
    reason: "Token contract does not match the configured policy asset.",
    isPolicyRejection: true,
  },
  10: {
    code: "INSUFFICIENT_DELEGATES",
    reason: "CAP-71 delegated auth entry provided no delegated signers.",
    isPolicyRejection: true,
  },
  11: {
    code: "UNKNOWN_DELEGATE",
    reason: "CAP-71 delegated auth entry attached an unregistered signer.",
    isPolicyRejection: true,
  },
  12: {
    code: "ARITHMETIC_OVERFLOW",
    reason: "Checked arithmetic overflowed while updating policy spend state.",
    isPolicyRejection: true,
  },
  13: {
    code: "TOO_MANY_MERCHANTS",
    reason: "Merchant allowlist exceeded the maximum capacity (64).",
    isPolicyRejection: true,
  },
  14: {
    code: "INVALID_NONCE",
    reason:
      "Guardian governance nonce did not match the expected monotonic nonce.",
    isPolicyRejection: true,
  },
  15: {
    code: "SIGNATURE_EXPIRED",
    reason:
      "Guardian governance signature expired (ledger timestamp > expires_at).",
    isPolicyRejection: true,
  },
  16: {
    code: "GUARDIAN_REJECTED",
    reason: "Paired PqGuardian contract rejected the governance authorization.",
    isPolicyRejection: true,
  },
  17: {
    code: "MALFORMED_AUTH_ARGS",
    reason: "Invocation arguments did not match expected payment ABI.",
    isPolicyRejection: true,
  },
  18: {
    code: "NOT_INITIALIZED",
    reason: "OrbitGuardAccount storage has not been initialized.",
    isPolicyRejection: false,
  },
};

/** Exact mapping of `GuardianError` enum in `contracts/pq-guardian/src/lib.rs`. */
export const GUARDIAN_ERROR_MAP: Readonly<Record<number, ErrorDescriptor>> = {
  1: {
    code: "INVALID_NONCE",
    reason:
      "Provided governance nonce does not match the expected monotonic nonce.",
    isPolicyRejection: true,
  },
  2: {
    code: "SIGNATURE_EXPIRED",
    reason: "Guardian ML-DSA-65 signature has expired.",
    isPolicyRejection: true,
  },
  3: {
    code: "NONCE_OVERFLOW",
    reason: "Monotonic governance nonce overflowed u64::MAX.",
    isPolicyRejection: false,
  },
  4: {
    code: "NOT_INITIALIZED",
    reason: "PqGuardian storage has not been initialized.",
    isPolicyRejection: false,
  },
};

export class OrbitGuardPolicyError extends Error {
  readonly code: OrbitGuardErrorCode;
  readonly contractErrorNumber: number | null;
  readonly reason: string;
  readonly isPolicyRejection: boolean;
  readonly rawError: string;

  constructor(decoded: DecodedOrbitGuardError) {
    super(`[${decoded.code}] ${decoded.reason}`);
    this.name = "OrbitGuardPolicyError";
    this.code = decoded.code;
    this.contractErrorNumber = decoded.contractErrorNumber;
    this.reason = decoded.reason;
    this.isPolicyRejection = decoded.isPolicyRejection;
    this.rawError = decoded.rawError;
  }
}

export interface ParseContractErrorOptions {
  scope?: "account" | "guardian";
  /**
   * Optional Soroban RPC `DiagnosticEvent[]` from a failed simulation or transaction.
   * When `__check_auth` rejects, Soroban wraps the top-level error as `Error(Auth, InvalidAction)`
   * while emitting the exact inner `ScError::Contract(#N)` or `ScError::Crypto(InvalidInput)`
   * inside `diagnosticEvents`.
   */
  diagnosticEvents?: readonly xdr.DiagnosticEvent[];
}

function collectScErrorsFromVal(val: xdr.ScVal, out: xdr.ScError[]): void {
  if (val.type === "scvError") {
    out.push(val.error);
  } else if (val.type === "scvVec" && val.vec) {
    for (const item of val.vec) {
      collectScErrorsFromVal(item, out);
    }
  }
}

function extractScErrorsFromDiagnostics(
  diagnosticEvents: readonly xdr.DiagnosticEvent[] | undefined,
): xdr.ScError[] {
  if (!diagnosticEvents || diagnosticEvents.length === 0) return [];
  const errors: xdr.ScError[] = [];
  for (const diag of diagnosticEvents) {
    const body = diag.event.body;
    if (body.type !== "v0") continue;
    for (const topic of body.v0.topics) {
      collectScErrorsFromVal(topic, errors);
    }
    collectScErrorsFromVal(body.v0.data, errors);
  }
  return errors;
}

/**
 * Extracts and decodes Soroban contract/host errors from RPC simulation strings,
 * XDR diagnostic events, or thrown `Error` instances into structured policy diagnostics.
 */
export function parseContractError(
  error: unknown,
  options: ParseContractErrorOptions = {},
): DecodedOrbitGuardError {
  if (error instanceof OrbitGuardPolicyError) {
    return {
      code: error.code,
      contractErrorNumber: error.contractErrorNumber,
      reason: error.reason,
      isPolicyRejection: error.isPolicyRejection,
      rawError: error.rawError,
    };
  }

  const raw =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : String(error);

  const scope = options.scope ?? "account";
  const table = scope === "guardian" ? GUARDIAN_ERROR_MAP : ACCOUNT_ERROR_MAP;

  // 1) Inspect structured XDR DiagnosticEvents first!
  // Inside custom-account `__check_auth`, Soroban emits the specific inner
  // `sceContract(#N)` or `sceCrypto` event before wrapping the outer error as `sceAuth`.
  const diagErrors = extractScErrorsFromDiagnostics(options.diagnosticEvents);
  const contractDiag = diagErrors.find((e) => e.type === "sceContract");
  if (contractDiag && contractDiag.type === "sceContract") {
    const num = contractDiag.contractCode;
    const descriptor = table[num];
    if (descriptor) {
      return {
        code: descriptor.code,
        contractErrorNumber: num,
        reason: descriptor.reason,
        isPolicyRejection: descriptor.isPolicyRejection,
        rawError: `${raw} [DiagnosticEvent: Error(Contract, #${num})]`,
      };
    }
    return {
      code: "UNKNOWN_CONTRACT_ERROR",
      contractErrorNumber: num,
      reason: `Contract exited with unrecognized error code #${num}.`,
      isPolicyRejection: false,
      rawError: `${raw} [DiagnosticEvent: Error(Contract, #${num})]`,
    };
  }

  const cryptoDiag = diagErrors.find((e) => e.type === "sceCrypto");
  if (cryptoDiag && cryptoDiag.type === "sceCrypto") {
    const isGuardian =
      scope === "guardian" || /ml_dsa_65_verify|pq_guardian/i.test(raw);
    return {
      code: isGuardian ? "INVALID_GUARDIAN_SIG" : "INVALID_AGENT_SIG",
      contractErrorNumber: null,
      reason: isGuardian
        ? "ML-DSA-65 post-quantum guardian signature failed Protocol 30 CAP-87 verification."
        : "Ed25519 AI agent signature failed verification (wrong or rotated agent key).",
      isPolicyRejection: true,
      rawError: `${raw} [DiagnosticEvent: Error(Crypto, ${cryptoDiag.code.name})]`,
    };
  }

  // 2) Fallback: parse raw string patterns
  // Match `Error(Contract, #6)` or `HostError: Error(Contract, #4)`
  const contractMatch = raw.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (contractMatch?.[1]) {
    const num = Number.parseInt(contractMatch[1], 10);
    const descriptor = table[num];
    if (descriptor) {
      return {
        code: descriptor.code,
        contractErrorNumber: num,
        reason: descriptor.reason,
        isPolicyRejection: descriptor.isPolicyRejection,
        rawError: raw,
      };
    }
    return {
      code: "UNKNOWN_CONTRACT_ERROR",
      contractErrorNumber: num,
      reason: `Contract exited with unrecognized error code #${num}.`,
      isPolicyRejection: false,
      rawError: raw,
    };
  }

  // Match Soroban host crypto verification failure (ed25519_verify or ml_dsa_65_verify)
  if (/Error\(Crypto,\s*InvalidInput\)/i.test(raw)) {
    const isGuardian =
      scope === "guardian" || /ml_dsa_65_verify|pq_guardian/i.test(raw);
    return {
      code: isGuardian ? "INVALID_GUARDIAN_SIG" : "INVALID_AGENT_SIG",
      contractErrorNumber: null,
      reason: isGuardian
        ? "ML-DSA-65 post-quantum guardian signature failed Protocol 30 CAP-87 verification."
        : "Ed25519 AI agent signature failed verification (wrong or rotated agent key).",
      isPolicyRejection: true,
      rawError: raw,
    };
  }

  // Match Soroban auth failure
  if (/Error\(Auth,\s*InvalidAction\)/i.test(raw)) {
    return {
      code: "AUTH_INVALID_ACTION",
      contractErrorNumber: null,
      reason: "Soroban authorization rejected the invocation.",
      isPolicyRejection: true,
      rawError: raw,
    };
  }

  // Match SAC insufficient balance message
  if (
    /balance is not sufficient|resulting balance is not within the allowed range/i.test(
      raw,
    )
  ) {
    return {
      code: "INSUFFICIENT_BALANCE",
      contractErrorNumber: null,
      reason:
        "Smart account token balance is insufficient for the requested payment.",
      isPolicyRejection: false,
      rawError: raw,
    };
  }

  return {
    code: "UNKNOWN_CONTRACT_ERROR",
    contractErrorNumber: null,
    reason: raw || "Unknown Soroban simulation or execution error.",
    isPolicyRejection: false,
    rawError: raw,
  };
}

export type CliCommandName =
  | "status"
  | "init-vault"
  | "pay"
  | "freeze"
  | "unfreeze"
  | "rotate-key"
  | "help"
  | "version";

export interface ParsedCliArgs {
  command: CliCommandName;
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
  json: boolean;
}

export class CliArgumentError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CliArgumentError";
    this.code = code;
  }
}

const VALID_COMMANDS = new Set<string>([
  "status",
  "init-vault",
  "pay",
  "freeze",
  "unfreeze",
  "rotate-key",
  "help",
  "version",
]);

const BOOLEAN_FLAGS = new Set<string>(["json", "help", "h", "version", "v"]);
const REPEATABLE_FLAGS = new Set<string>(["merchant"]);

export function getCliHelpText(): string {
  return [
    "OrbitGuard CLI — Post-Quantum Policy Smart Account for Stellar Protocol 30",
    "",
    "Usage:",
    "  orbitguard <command> [options]",
    "",
    "Commands:",
    "  status       Fetch live on-chain policy, balance, 24h spend, allowlist & freeze status",
    "  init-vault   Generate local ML-DSA-65 + Ed25519 keys, deploy non-custodial Testnet vault",
    "  pay <url>    Execute an HTTP 402 MPP payment via OrbitGuardAccount.__check_auth",
    "  freeze       Sign locally with ML-DSA-65 (orbitguard-pq-v1) & emergency-freeze vault",
    "  unfreeze     Sign locally with ML-DSA-65 (orbitguard-pq-v1) & unfreeze vault",
    "  rotate-key   Sign locally with ML-DSA-65 (orbitguard-pq-v1) & rotate Ed25519 agent key",
    "",
    "Examples:",
    "  orbitguard status --account CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC --json",
    "  orbitguard init-vault --daily 20 --per-tx 5 --out vault.orbitguard.json",
    "  orbitguard pay http://127.0.0.1:3042/api/market-signal --config vault.orbitguard.json --amount 1.5 --json",
    "  orbitguard freeze --config vault.orbitguard.json --json",
    "  orbitguard rotate-key --config vault.orbitguard.json --json",
    "  orbitguard unfreeze --config vault.orbitguard.json --json",
    "",
    "Global Options:",
    "  --rpc <url>     Soroban RPC URL (default: https://soroban-testnet.stellar.org)",
    "  --json          Output machine-readable JSON envelope",
    "  --help, -h      Show this help message",
    "  --version, -v   Show CLI version",
  ].join("\n");
}

/**
 * Deterministic zero-dependency CLI argument parser supporting `--key value`, `--key=value`,
 * boolean flags (`--json`, `--help`), repeatable `--merchant`, and positional args.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const args = [...argv];
  if (args.length === 0) {
    return { command: "help", positionals: [], flags: {}, json: false };
  }

  const first = args[0]!;
  if (first === "--help" || first === "-h") {
    return { command: "help", positionals: [], flags: { help: true }, json: false };
  }
  if (first === "--version" || first === "-v") {
    return {
      command: "version",
      positionals: [],
      flags: { version: true },
      json: args.includes("--json"),
    };
  }

  if (!VALID_COMMANDS.has(first)) {
    throw new CliArgumentError(
      "UNKNOWN_COMMAND",
      `Unknown command "${first}". Run "orbitguard --help" for available commands.`,
    );
  }

  const command = first as CliCommandName;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};

  for (let i = 1; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }

    if (token === "-h" || token === "--help") {
      return { command: "help", positionals: [], flags: { help: true }, json: false };
    }

    if (token === "-v" || token === "--version") {
      return {
        command: "version",
        positionals: [],
        flags: { version: true },
        json: false,
      };
    }

    if (token.startsWith("--")) {
      const stripped = token.slice(2);
      const eqIdx = stripped.indexOf("=");
      let key: string;
      let val: string | boolean;

      if (eqIdx !== -1) {
        key = stripped.slice(0, eqIdx);
        val = stripped.slice(eqIdx + 1);
      } else {
        key = stripped;
        if (BOOLEAN_FLAGS.has(key)) {
          val = true;
        } else {
          const next = args[i + 1];
          if (next === undefined || next.startsWith("--")) {
            throw new CliArgumentError(
              "MISSING_FLAG_VALUE",
              `Flag "--${key}" requires a value.`,
            );
          }
          val = next;
          i += 1;
        }
      }

      if (REPEATABLE_FLAGS.has(key) && typeof val === "string") {
        const prev = flags[key];
        const parts = val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (Array.isArray(prev)) {
          flags[key] = [...prev, ...parts];
        } else {
          flags[key] = parts;
        }
      } else {
        flags[key] = val;
      }
      continue;
    }

    positionals.push(token);
  }

  return {
    command,
    positionals,
    flags,
    json: flags.json === true || flags.json === "true",
  };
}

export function getStringFlag(
  flags: ParsedCliArgs["flags"],
  name: string,
): string | undefined {
  const val = flags[name];
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  return undefined;
}

export function getStringArrayFlag(
  flags: ParsedCliArgs["flags"],
  name: string,
): string[] {
  const val = flags[name];
  if (Array.isArray(val)) return val;
  if (typeof val === "string" && val.trim().length > 0) {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

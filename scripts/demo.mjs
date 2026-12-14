import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const SANDBOX_HOST = process.env.MPP_SANDBOX_HOST || "127.0.0.1";
const SANDBOX_PORT = process.env.MPP_SANDBOX_PORT || "3042";
const CONSOLE_PORT = process.env.CONSOLE_PORT || "5173";
const SANDBOX_URL = `http://${SANDBOX_HOST}:${SANDBOX_PORT}`;
const CONSOLE_URL = `http://127.0.0.1:${CONSOLE_PORT}`;

const hasLocalEnv = existsSync(resolve(repoRoot, ".env"));
const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

console.log("");
console.log("================================================================");
console.log("  OrbitGuard | Stellar Protocol 30 Interactive Demo Launcher");
console.log("================================================================");
console.log(`  Console UI:      ${CONSOLE_URL}`);
console.log(`  MPP Sandbox API: ${SANDBOX_URL}`);
console.log(
  `  Config Mode:     ${
    hasLocalEnv
      ? "Using local .env configuration"
      : "No .env detected -> auto-provisioning ephemeral Testnet accounts via Friendbot"
  }`,
);
console.log("  Press Ctrl+C at any time to stop both services cleanly.");
console.log("================================================================");
console.log("");

const children = [];
let shuttingDown = false;

function prefixStream(stream, prefix, target) {
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) {
        target.write(`${prefix} ${line}\n`);
      }
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      target.write(`${prefix} ${buffer}\n`);
    }
  });
}

function spawnService(label, args, extraEnv = {}) {
  const child = spawn(pnpmCmd, args, {
    cwd: repoRoot,
    env: {
      ...process.env,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  prefixStream(child.stdout, `[${label}]`, process.stdout);
  prefixStream(child.stderr, `[${label}]`, process.stderr);

  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.error(
      `\n[demo] Service "${label}" exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"}). Stopping remaining processes...`,
    );
    shutdown(code && code !== 0 ? code : 1);
  });

  children.push(child);
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[demo] Shutting down OrbitGuard services...");

  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-closed child
      }
    }
  }

  const forceTimer = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore
        }
      }
    }
    process.exit(exitCode);
  }, 3000);
  forceTimer.unref();

  let remaining = children.filter((c) => c.exitCode === null).length;
  if (remaining === 0) {
    clearTimeout(forceTimer);
    process.exit(exitCode);
    return;
  }

  for (const child of children) {
    if (child.exitCode !== null) continue;
    child.once("exit", () => {
      remaining -= 1;
      if (remaining <= 0) {
        clearTimeout(forceTimer);
        process.exit(exitCode);
      }
    });
  }
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

spawnService("sandbox", ["--filter", "@orbitguard/mpp-sandbox", "dev"], {
  MPP_SANDBOX_HOST: SANDBOX_HOST,
  MPP_SANDBOX_PORT: SANDBOX_PORT,
});

spawnService(
  "console",
  [
    "--filter",
    "@orbitguard/console",
    "exec",
    "vite",
    "--host",
    "127.0.0.1",
    "--port",
    CONSOLE_PORT,
  ],
  {
    VITE_SANDBOX_PROXY_TARGET: SANDBOX_URL,
  },
);

async function waitForHealth() {
  const startedAt = Date.now();
  const maxWaitMs = 120_000;

  while (!shuttingDown && Date.now() - startedAt < maxWaitMs) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${SANDBOX_URL}/api/health`, {
        signal: controller.signal,
      });
      clearTimeout(t);
      if (res.ok) {
        const data = await res.json();
        console.log("");
        console.log("[demo] LIVE TESTNET SANDBOX READY!");
        console.log(`  Open Console:       ${CONSOLE_URL}`);
        console.log(`  OrbitGuardAccount:  ${data?.contracts?.orbitGuardAccount ?? "unknown"}`);
        console.log(`  PqGuardian:         ${data?.contracts?.pqGuardian ?? "unknown"}`);
        console.log("");
        return;
      }
    } catch {
      // Still provisioning contracts on Testnet
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000));
  }
}

void waitForHealth();

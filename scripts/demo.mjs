import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const SANDBOX_HOST = process.env.MPP_SANDBOX_HOST || "127.0.0.1";
const REQUESTED_SANDBOX_PORT = parsePort(process.env.MPP_SANDBOX_PORT, 3042);
const REQUESTED_CONSOLE_PORT = parsePort(process.env.CONSOLE_PORT, 5173);
const STRICT_PORTS =
  process.env.STRICT_PORTS === "1" || process.env.LOCK_PORTS === "1";

const hasLocalEnv = existsSync(resolve(repoRoot, ".env"));
const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

function parsePort(raw, fallback) {
  if (!raw) return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535
    ? parsed
    : fallback;
}

function canBindPort(host, port) {
  return new Promise((resolvePromise) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", (err) => {
      if (
        host === "::1" &&
        (err?.code === "EAFNOSUPPORT" || err?.code === "EADDRNOTAVAIL")
      ) {
        resolvePromise(true);
        return;
      }
      resolvePromise(false);
    });
    probe.listen(port, host, () => {
      probe.close(() => resolvePromise(true));
    });
  });
}

async function isPortFree(host, port) {
  const ipv4Free = await canBindPort(host, port);
  if (!ipv4Free) return false;
  if (host === "127.0.0.1") {
    return canBindPort("::1", port);
  }
  return true;
}

async function findFreePort({
  host,
  startPort,
  locked = false,
  exclude = new Set(),
  maxAttempts = 100,
  label,
}) {
  if (locked) {
    if (exclude.has(startPort) || !(await isPortFree(host, startPort))) {
      throw new Error(
        `Locked ${label} port ${startPort} on ${host} is already in use.`,
      );
    }
    return startPort;
  }

  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    if (exclude.has(candidate)) continue;
    if (await isPortFree(host, candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find a free ${label} port on ${host} starting at ${startPort} (checked ${maxAttempts} ports).`,
  );
}

const resolvedSandboxPort = await findFreePort({
  host: SANDBOX_HOST,
  startPort: REQUESTED_SANDBOX_PORT,
  locked: STRICT_PORTS,
  label: "MPP Sandbox",
});

const resolvedConsolePort = await findFreePort({
  host: "127.0.0.1",
  startPort: REQUESTED_CONSOLE_PORT,
  locked: STRICT_PORTS,
  exclude: new Set([resolvedSandboxPort]),
  label: "Console UI",
});

const SANDBOX_PORT = String(resolvedSandboxPort);
const CONSOLE_PORT = String(resolvedConsolePort);
const SANDBOX_URL = `http://${SANDBOX_HOST}:${SANDBOX_PORT}`;
const CONSOLE_URL = `http://127.0.0.1:${CONSOLE_PORT}`;

console.log("");
console.log("================================================================");
console.log("  OrbitGuard | Stellar Protocol 30 Interactive Demo Launcher");
console.log("================================================================");
if (resolvedSandboxPort !== REQUESTED_SANDBOX_PORT) {
  console.log(
    `  Port Notice:     MPP Sandbox port ${REQUESTED_SANDBOX_PORT} busy -> auto-selected ${resolvedSandboxPort}`,
  );
}
if (resolvedConsolePort !== REQUESTED_CONSOLE_PORT) {
  console.log(
    `  Port Notice:     Console port ${REQUESTED_CONSOLE_PORT} busy -> auto-selected ${resolvedConsolePort}`,
  );
}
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
    "--strictPort",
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
        console.log(`  MPP Sandbox API:    ${SANDBOX_URL}`);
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

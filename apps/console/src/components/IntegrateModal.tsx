import { useId, useState } from "react";
import { copyToClipboard, truncateMiddle } from "../lib/format";
import type { SerializedAccountSnapshot } from "../types";
import {
  CheckCircleIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  ShieldAlertIcon,
  TerminalIcon,
} from "./Icons";
import { ModalDialog } from "./ModalDialog";

interface IntegrateModalProps {
  open: boolean;
  onClose: () => void;
  account: SerializedAccountSnapshot;
  allowlistedMerchant: string;
  onAnnounce: (message: string) => void;
}

type IntegrateTab = "cli" | "sdk";

export function IntegrateModal({
  open,
  onClose,
  account,
  allowlistedMerchant,
  onAnnounce,
}: IntegrateModalProps) {
  const cliTabId = useId();
  const sdkTabId = useId();
  const [activeTab, setActiveTab] = useState<IntegrateTab>("cli");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const cliSnippet = `# 1. Inspect live on-chain policy, balance & freeze state (zero sandbox needed)
#    Account:  ${account.accountContractId}
#    Guardian: ${account.guardianContractId}
pnpm -s orbitguard status \\
  --account ${account.accountContractId} \\
  --json

# 2. Initialize a local non-custodial ML-DSA-65 + Ed25519 Testnet vault (0600 file)
#    Allowlists the active sandbox merchant so Step 3 settles on the first try
pnpm -s orbitguard init-vault \\
  --daily 20 --per-tx 5 \\
  --merchant ${allowlistedMerchant} \\
  --out vault.orbitguard.json --json

# 3. Execute an HTTP 402 MPP agent payment bounded by OrbitGuardAccount.__check_auth
#    Exit code 0 = settled, exit code 2 = deterministic on-chain policy rejection
pnpm -s orbitguard pay http://127.0.0.1:3042/api/market-signal \\
  --config vault.orbitguard.json \\
  --amount 1.5 \\
  --json

# 4. Local CAP-87 ML-DSA-65 (orbitguard-pq-v1) emergency freeze, rotate & recovery
pnpm -s orbitguard freeze     --config vault.orbitguard.json --json
pnpm -s orbitguard rotate-key --config vault.orbitguard.json --json
pnpm -s orbitguard unfreeze   --config vault.orbitguard.json --json`;

  const sdkSnippet = `import { Keypair } from "@stellar/stellar-sdk";
import { Mppx } from "mppx/client";
import { OrbitGuardClient, xlmToStroops } from "@orbitguard/sdk";
import { orbitguardStellarChargeClient } from "@orbitguard/mpp-sandbox";

// 1. Connect to your live Protocol 30 OrbitGuard Smart Account
const client = new OrbitGuardClient({
  accountContractId: "${account.accountContractId}",
  guardianContractId: "${account.guardianContractId}",
  rpcUrl: "https://soroban-testnet.stellar.org",
});

// 2. Wrap fetch with automatic HTTP 402 MPP settlement via __check_auth (CAP-71 AddressV2)
const mppx = Mppx.create({
  polyfill: false,
  methods: [
    orbitguardStellarChargeClient({
      orbitGuardClient: client,
      getAgentKeypair: () => Keypair.fromSecret(process.env.AGENT_SECRET!),
      feePayerKeypair: Keypair.fromSecret(process.env.FEE_PAYER_SECRET!),
      useAddressV2: true,
    }),
  ],
});

const res = await mppx.fetch("http://127.0.0.1:3042/api/market-signal", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ assetPair: "XLM/USDC", amountXlm: "1.5" }),
});
console.log("Payment-Receipt:", res.headers.get("payment-receipt"));

// 3. Enforce non-custodial governance via CAP-87 ML-DSA-65 (context: orbitguard-pq-v1)
const prepared = await client.prepareGovernanceAction({
  action: "update_policy",
  dailyLimit: xlmToStroops("25"),
  maxPerTx: xlmToStroops("5"),
});
// Sign prepared.actionDigest locally on hardware/browser, then relay only the 3,309-byte signature:
await client.submitSignedGovernanceAction({
  feePayerKeypair: Keypair.fromSecret(process.env.FEE_PAYER_SECRET!),
  action: "update_policy",
  nonce: prepared.nonce,
  expiresAt: prepared.expiresAt,
  signature: mlDsa65SignatureBytes, // 3,309-byte FIPS 204 signature
  dailyLimit: xlmToStroops("25"),
  maxPerTx: xlmToStroops("5"),
});`;

  const currentSnippet = activeTab === "cli" ? cliSnippet : sdkSnippet;
  const currentFilename =
    activeTab === "cli"
      ? "orbitguard CLI · Direct Stellar Protocol 30 RPC"
      : "orbitguard-agent.ts · @orbitguard/sdk + mppx";

  const handleCopy = async (id: string, value: string, label: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedKey(id);
      onAnnounce(`${label} copied to clipboard.`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === id ? null : prev));
      }, 1800);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Integrate OrbitGuard (CLI & TypeScript SDK)"
      subtitle="Run directly from your terminal with @orbitguard/cli or embed @orbitguard/sdk for CAP-71 HTTP 402 MPP payments and non-custodial CAP-87 ML-DSA-65 governance."
      size="lg"
      testId="integrate-modal"
    >
      <div className="integrate-stack">
        <div className="integrate-contracts-grid">
          <div className="integrate-contract-card">
            <span className="kpi-label">OrbitGuardAccount (CAP-71)</span>
            <div className="integrate-id-row">
              <code className="mono-code" title={account.accountContractId}>
                {truncateMiddle(account.accountContractId, 11, 9)}
              </code>
              <div className="integrate-mini-actions">
                <button
                  type="button"
                  className="btn-icon-text"
                  onClick={() =>
                    void handleCopy(
                      "account-id",
                      account.accountContractId,
                      "OrbitGuardAccount contract ID",
                    )
                  }
                >
                  <CopyIcon />
                  <span>{copiedKey === "account-id" ? "Copied" : "Copy"}</span>
                </button>
                <a
                  href={account.accountLinks.stellarExpert}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-icon-text"
                >
                  <span>Explorer</span>
                  <ExternalLinkIcon />
                </a>
              </div>
            </div>
          </div>

          <div className="integrate-contract-card">
            <span className="kpi-label">PqGuardian (CAP-87 ML-DSA-65)</span>
            <div className="integrate-id-row">
              <code className="mono-code" title={account.guardianContractId}>
                {truncateMiddle(account.guardianContractId, 11, 9)}
              </code>
              <div className="integrate-mini-actions">
                <button
                  type="button"
                  className="btn-icon-text"
                  onClick={() =>
                    void handleCopy(
                      "guardian-id",
                      account.guardianContractId,
                      "PqGuardian contract ID",
                    )
                  }
                >
                  <CopyIcon />
                  <span>{copiedKey === "guardian-id" ? "Copied" : "Copy"}</span>
                </button>
                <a
                  href={account.guardianLinks.stellarExpert}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-icon-text"
                >
                  <span>Explorer</span>
                  <ExternalLinkIcon />
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* Accessible CLI / SDK Tabs */}
        <div className="modal-tablist" role="tablist" aria-label="Integration method">
          <button
            id={cliTabId}
            type="button"
            role="tab"
            className="modal-tab"
            aria-selected={activeTab === "cli"}
            onClick={() => setActiveTab("cli")}
            data-testid="integrate-tab-cli"
          >
            <TerminalIcon />
            <span>CLI Quickstart</span>
          </button>
          <button
            id={sdkTabId}
            type="button"
            role="tab"
            className="modal-tab"
            aria-selected={activeTab === "sdk"}
            onClick={() => setActiveTab("sdk")}
            data-testid="integrate-tab-sdk"
          >
            <CodeIcon />
            <span>TypeScript SDK</span>
          </button>
        </div>

        <div
          role="tabpanel"
          aria-labelledby={activeTab === "cli" ? cliTabId : sdkTabId}
          className="code-block-shell"
        >
          <div className="code-block-bar">
            <span className="mono-code">{currentFilename}</span>
            <button
              type="button"
              className="btn-primary btn-compact"
              onClick={() =>
                void handleCopy(
                  `snippet-${activeTab}`,
                  currentSnippet,
                  activeTab === "cli"
                    ? "CLI Quickstart commands"
                    : "TypeScript SDK snippet",
                )
              }
              data-testid="copy-integrate-snippet-btn"
            >
              {copiedKey === `snippet-${activeTab}` ? (
                <CheckCircleIcon />
              ) : (
                <CopyIcon />
              )}
              <span>
                {copiedKey === `snippet-${activeTab}`
                  ? "Copied Snippet"
                  : "Copy Snippet"}
              </span>
            </button>
          </div>
          <pre className="code-pre" data-testid="integrate-code-snippet">
            <code>{currentSnippet}</code>
          </pre>
        </div>

        <div className="modal-notice modal-notice--warn" role="note">
          <ShieldAlertIcon />
          <span>
            <strong>Testnet Beta Security Notice:</strong> Production-architected
            non-custodial stack targeting Stellar Testnet Protocol 30. Smart contracts
            have not undergone a third-party security audit — do not use with
            high-value Mainnet funds.
          </span>
        </div>
      </div>
    </ModalDialog>
  );
}

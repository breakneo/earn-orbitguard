import { useState } from "react";
import { copyToClipboard, truncateMiddle } from "../lib/format";
import type { SerializedAccountSnapshot } from "../types";
import { CheckCircleIcon, CopyIcon, ExternalLinkIcon } from "./Icons";
import { ModalDialog } from "./ModalDialog";

interface IntegrateModalProps {
  open: boolean;
  onClose: () => void;
  account: SerializedAccountSnapshot;
  onAnnounce: (message: string) => void;
}

export function IntegrateModal({
  open,
  onClose,
  account,
  onAnnounce,
}: IntegrateModalProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const snippet = `import { Keypair } from "@stellar/stellar-sdk";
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

// 3. Enforce post-quantum governance via CAP-87 ML-DSA-65 (context: orbitguard-pq-v1)
await client.updatePolicy({
  feePayerKeypair: Keypair.fromSecret(process.env.FEE_PAYER_SECRET!),
  guardianSecretKey: guardianSecretKeyBytes, // 4,032-byte FIPS 204 secret key
  dailyLimit: xlmToStroops("25"),
  maxPerTx: xlmToStroops("5"),
});`;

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
      title="Integrate OrbitGuard SDK"
      subtitle="Drop-in TypeScript SDK for CAP-71 policy-bound AI agent HTTP 402 MPP payments and CAP-87 ML-DSA-65 governance."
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

        <div className="code-block-shell">
          <div className="code-block-bar">
            <span className="mono-code">orbitguard-agent.ts · Stellar Testnet Protocol 30</span>
            <button
              type="button"
              className="btn-primary btn-compact"
              onClick={() =>
                void handleCopy("snippet", snippet, "TypeScript integration snippet")
              }
              data-testid="copy-integrate-snippet-btn"
            >
              {copiedKey === "snippet" ? <CheckCircleIcon /> : <CopyIcon />}
              <span>{copiedKey === "snippet" ? "Copied Snippet" : "Copy Snippet"}</span>
            </button>
          </div>
          <pre className="code-pre" data-testid="integrate-code-snippet">
            <code>{snippet}</code>
          </pre>
        </div>
      </div>
    </ModalDialog>
  );
}

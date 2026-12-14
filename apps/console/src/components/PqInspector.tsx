import { useEffect, useId, useState } from "react";
import { copyToClipboard, truncateMiddle } from "../lib/format";
import {
  FIPS204_CONTEXT_STRING,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  runBrowserMlDsa65Inspection,
  verifyTamperedDigest,
  type BrowserPqAction,
  type BrowserPqArtifact,
} from "../lib/pqBrowser";
import {
  CheckCircleIcon,
  CopyIcon,
  KeyIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "./Icons";

interface PqInspectorProps {
  accountContractId: string;
  guardianContractId: string;
  currentNonce: string;
  onAnnounce: (message: string) => void;
}

const ACTION_OPTIONS: Array<{
  value: BrowserPqAction;
  label: string;
  tag: string;
}> = [
  {
    value: "emergency_freeze",
    label: "Emergency Freeze",
    tag: "ORBITGUARD_ACTION_FREEZE_V1",
  },
  {
    value: "rotate_agent_key",
    label: "Rotate Agent Key",
    tag: "ORBITGUARD_ACTION_ROTATE_AGENT_V1",
  },
  {
    value: "unfreeze",
    label: "Unfreeze Account",
    tag: "ORBITGUARD_ACTION_UNFREEZE_V1",
  },
];

export function PqInspector({
  accountContractId,
  guardianContractId,
  currentNonce,
  onAnnounce,
}: PqInspectorProps) {
  const nonceInputId = useId();
  const contextInputId = useId();
  const [selectedAction, setSelectedAction] =
    useState<BrowserPqAction>("emergency_freeze");
  const [nonceDraft, setNonceDraft] = useState<string>(currentNonce);
  const [nonceDirty, setNonceDirty] = useState(false);
  const [artifact, setArtifact] = useState<BrowserPqArtifact | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    if (!nonceDirty) {
      setNonceDraft(currentNonce);
    }
  }, [currentNonce, nonceDirty]);

  const parsedNonce = Math.max(
    0,
    Number.parseInt(nonceDraft || currentNonce || "0", 10) || 0,
  );

  const handleGenerateAndSign = () => {
    const result = runBrowserMlDsa65Inspection({
      action: selectedAction,
      accountContractId,
      guardianContractId,
      nonce: parsedNonce,
    });
    setArtifact(result);
    onAnnounce(
      `Generated FIPS 204 ML-DSA-65 keypair and signed ${selectedAction.replaceAll("_", " ")} digest in ${result.timingsMs.total} ms. Verification ${result.verified ? "passed" : "failed"}.`,
    );
  };

  const handleTamperCheck = () => {
    if (!artifact) return;
    const tamperedResult = verifyTamperedDigest(artifact);
    setArtifact({
      ...artifact,
      tamperedVerified: tamperedResult,
    });
    onAnnounce(
      tamperedResult
        ? "Tampered digest unexpectedly verified."
        : "Tampered digest check passed: ML-DSA-65 rejected the modified digest.",
    );
  };

  const handleCopy = async (field: string, value: string, label: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedField(field);
      onAnnounce(`${label} copied to clipboard.`);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1800);
    }
  };

  return (
    <section className="console-section" aria-labelledby="pq-inspector-heading">
      <div className="section-header">
        <div>
          <h2 id="pq-inspector-heading">Browser-Native ML-DSA-65 Inspector</h2>
          <p className="section-subtitle">
            Client-side NIST FIPS 204 key generation, domain-separated signing, and verification using @noble/post-quantum. Works fully offline with zero backend required.
          </p>
        </div>
        <span className="meta-hint tabular-nums">
          FIPS 204 · {ML_DSA_65_PUBLIC_KEY_BYTES.toLocaleString("en-US")} B PK ·{" "}
          {ML_DSA_65_SIGNATURE_BYTES.toLocaleString("en-US")} B Sig
        </span>
      </div>

      <div className="pq-layout">
        {/* Left: Controls */}
        <div className="panel pq-controls-panel">
          <h3>Governance Policy Digest Parameters</h3>

          <fieldset className="segmented-fieldset">
            <legend>Governance action</legend>
            <div className="segmented-group" role="radiogroup" aria-label="Governance action">
              {ACTION_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`segmented-option ${
                    selectedAction === opt.value
                      ? "segmented-option--active"
                      : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="pq-action"
                    value={opt.value}
                    checked={selectedAction === opt.value}
                    onChange={() => setSelectedAction(opt.value)}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="pq-field-grid">
            <div className="form-field">
              <label htmlFor={nonceInputId}>Guardian Nonce</label>
              <input
                id={nonceInputId}
                type="number"
                min={0}
                step={1}
                value={nonceDraft}
                onChange={(e) => {
                  setNonceDirty(true);
                  setNonceDraft(e.target.value);
                }}
                className="text-input tabular-nums"
              />
            </div>

            <div className="form-field">
              <label htmlFor={contextInputId}>FIPS 204 Context (CAP-87)</label>
              <input
                id={contextInputId}
                type="text"
                readOnly
                value={FIPS204_CONTEXT_STRING}
                className="text-input mono-code"
              />
            </div>
          </div>

          <div className="pq-target-meta">
            <span>Target Smart Account</span>
            <code className="mono-code">
              {truncateMiddle(accountContractId, 10, 8)}
            </code>
          </div>

          <div className="pq-cta-row">
            <button
              type="button"
              className="btn-primary"
              onClick={handleGenerateAndSign}
              data-testid="pq-generate-sign-btn"
            >
              <KeyIcon />
              <span>Generate FIPS 204 Keypair &amp; Sign Policy Digest</span>
            </button>

            {artifact ? (
              <button
                type="button"
                className="btn-ghost"
                onClick={handleTamperCheck}
                data-testid="pq-tamper-check-btn"
              >
                <ShieldAlertIcon />
                <span>Test 1-Bit Digest Tamper</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Right: Cryptographic Output */}
        <div className="panel pq-output-panel" data-testid="pq-inspector-output">
          <div className="panel-head">
            <h3>Cryptographic Verification Telemetry</h3>
            {artifact ? (
              <span
                className={`inline-state ${
                  artifact.verified
                    ? "inline-state--ok"
                    : "inline-state--danger"
                }`}
                data-testid="pq-verify-status"
              >
                {artifact.verified ? <ShieldCheckIcon /> : <XCircleIcon />}
                {artifact.verified ? "Valid FIPS 204 Signature" : "Invalid Signature"}
              </span>
            ) : (
              <span className="meta-hint">Ready in browser</span>
            )}
          </div>

          {artifact ? (
            <div className="pq-results">
              <dl className="pq-metrics-grid tabular-nums">
                <div className="pq-metric-cell">
                  <dt>Public Key Size</dt>
                  <dd data-testid="pq-pubkey-size">
                    {artifact.publicKeyLength.toLocaleString("en-US")} bytes
                  </dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>Signature Size</dt>
                  <dd data-testid="pq-sig-size">
                    {artifact.signatureLength.toLocaleString("en-US")} bytes
                  </dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>FIPS 204 Context</dt>
                  <dd className="mono-code">{artifact.contextString}</dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>Verify Timing</dt>
                  <dd data-testid="pq-verify-time">
                    {artifact.timingsMs.verify.toFixed(2)} ms
                  </dd>
                </div>
              </dl>

              <p className="pq-timing-breakdown tabular-nums">
                Browser latency: Keygen{" "}
                <strong>{artifact.timingsMs.keygen.toFixed(2)} ms</strong> · Sign{" "}
                <strong>{artifact.timingsMs.sign.toFixed(2)} ms</strong> · Verify{" "}
                <strong>{artifact.timingsMs.verify.toFixed(2)} ms</strong> · Total{" "}
                <strong>{artifact.timingsMs.total.toFixed(2)} ms</strong>
              </p>

              {artifact.tamperedVerified !== null ? (
                <div
                  className={`tamper-banner ${
                    artifact.tamperedVerified === false
                      ? "tamper-banner--ok"
                      : "tamper-banner--danger"
                  }`}
                  data-testid="pq-tamper-result"
                >
                  {artifact.tamperedVerified === false ? (
                    <>
                      <CheckCircleIcon />
                      <span>
                        Tamper check passed: flipping 1 bit in the policy digest caused{" "}
                        <code className="mono-code">ml_dsa65.verify()</code> to return{" "}
                        <strong>false</strong>.
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircleIcon />
                      <span>Unexpected verification result on tampered digest.</span>
                    </>
                  )}
                </div>
              ) : null}

              <div className="artifact-well">
                <div className="artifact-row">
                  <div className="artifact-label-row">
                    <span>
                      Policy Digest (SHA-256 · 32 B ·{" "}
                      <code className="mono-code">{artifact.actionTag}</code>)
                    </span>
                    <button
                      type="button"
                      className="btn-icon-text"
                      onClick={() =>
                        void handleCopy("digest", artifact.digestHex, "Policy digest hex")
                      }
                      aria-label="Copy policy digest hex"
                    >
                      <CopyIcon />
                      <span>{copiedField === "digest" ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <code className="artifact-hex">{artifact.digestHex}</code>
                </div>

                <div className="artifact-row">
                  <div className="artifact-label-row">
                    <span>
                      ML-DSA-65 Public Key ({artifact.publicKeyLength.toLocaleString("en-US")} B · SHA-256{" "}
                      <code className="mono-code">
                        {truncateMiddle(artifact.publicKeySha256Hex, 6, 6)}
                      </code>
                      )
                    </span>
                    <button
                      type="button"
                      className="btn-icon-text"
                      onClick={() =>
                        void handleCopy(
                          "pubkey",
                          artifact.publicKeyHex,
                          "Full 1,952-byte ML-DSA-65 public key",
                        )
                      }
                      aria-label="Copy full 1,952-byte ML-DSA-65 public key hex"
                    >
                      <CopyIcon />
                      <span>{copiedField === "pubkey" ? "Copied" : "Copy full"}</span>
                    </button>
                  </div>
                  <code className="artifact-hex">
                    {artifact.publicKeyHex.slice(0, 120)}...{artifact.publicKeyHex.slice(-24)}
                  </code>
                </div>

                <div className="artifact-row">
                  <div className="artifact-label-row">
                    <span>
                      ML-DSA-65 Signature ({artifact.signatureLength.toLocaleString("en-US")} B)
                    </span>
                    <button
                      type="button"
                      className="btn-icon-text"
                      onClick={() =>
                        void handleCopy(
                          "sig",
                          artifact.signatureHex,
                          "Full 3,309-byte ML-DSA-65 signature",
                        )
                      }
                      aria-label="Copy full 3,309-byte ML-DSA-65 signature hex"
                    >
                      <CopyIcon />
                      <span>{copiedField === "sig" ? "Copied" : "Copy full"}</span>
                    </button>
                  </div>
                  <code className="artifact-hex">
                    {artifact.signatureHex.slice(0, 120)}...{artifact.signatureHex.slice(-24)}
                  </code>
                </div>
              </div>
            </div>
          ) : (
            <div className="pq-empty-state">
              <p>
                Click <strong>Generate FIPS 204 Keypair &amp; Sign Policy Digest</strong> to execute real ML-DSA-65 key generation, domain-separated signing (<code className="mono-code">orbitguard-pq-v1</code>), and local signature verification directly inside this browser tab.
              </p>
              <dl className="pq-metrics-grid tabular-nums">
                <div className="pq-metric-cell">
                  <dt>Algorithm</dt>
                  <dd>ML-DSA-65 (NIST FIPS 204)</dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>Public Key</dt>
                  <dd>1,952 bytes</dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>Signature</dt>
                  <dd>3,309 bytes</dd>
                </div>
                <div className="pq-metric-cell">
                  <dt>Soroban Host Fn</dt>
                  <dd className="mono-code">ml_dsa_65_verify</dd>
                </div>
              </dl>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

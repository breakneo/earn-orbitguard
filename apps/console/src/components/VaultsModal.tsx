import { useId, useState, type ChangeEvent, type FormEvent } from "react";
import { copyToClipboard, truncateMiddle } from "../lib/format";
import {
  buildSafeEnvSnippet,
  decryptVaultBackup,
  encryptVaultBackup,
  type BrowserGuardianKeyMaterial,
} from "../lib/vaultKeystore";
import type {
  ConnectionMode,
  SerializedAccountSnapshot,
  VaultSummary,
} from "../types";
import {
  CheckCircleIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  KeyIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  UploadIcon,
  VaultIcon,
  XCircleIcon,
} from "./Icons";
import { ModalDialog } from "./ModalDialog";

type VaultModalTab = "create" | "manage" | "backup";

interface VaultsModalProps {
  open: boolean;
  onClose: () => void;
  connectionMode: ConnectionMode;
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  vaults: VaultSummary[];
  activeVault: VaultSummary | null;
  browserVaultKeys: Record<string, BrowserGuardianKeyMaterial>;
  isBusy: boolean;
  onCreateNonCustodialVault: (params: {
    label: string;
    dailyLimitXlm: string;
    maxPerTxXlm: string;
  }) => Promise<boolean>;
  onSelectVault: (vaultId: string) => Promise<void>;
  onAttachExternalVault: (params: {
    accountContractId: string;
    label?: string;
  }) => Promise<boolean>;
  onImportDecryptedKey: (params: {
    accountContractId: string;
    guardianContractId: string;
    label: string;
    keyMaterial: BrowserGuardianKeyMaterial;
  }) => Promise<boolean>;
  onAnnounce: (msg: string) => void;
}

const STELLAR_CONTRACT_PATTERN = /^C[A-Z2-7]{55}$/;
const POSITIVE_XLM_PATTERN = /^\d+(\.\d{1,7})?$/;

export function VaultsModal({
  open,
  onClose,
  connectionMode,
  account,
  merchants,
  vaults,
  activeVault,
  browserVaultKeys,
  isBusy,
  onCreateNonCustodialVault,
  onSelectVault,
  onAttachExternalVault,
  onImportDecryptedKey,
  onAnnounce,
}: VaultsModalProps) {
  const createTabId = useId();
  const manageTabId = useId();
  const backupTabId = useId();
  const labelId = useId();
  const dailyId = useId();
  const perTxId = useId();
  const attachAddrId = useId();
  const attachLabelId = useId();
  const exportPassId = useId();
  const importPassId = useId();
  const importJsonId = useId();

  const [tab, setTab] = useState<VaultModalTab>("create");

  // Create Non-Custodial form
  const [vaultLabel, setVaultLabel] = useState("My Non-Custodial Vault");
  const [dailyLimitXlm, setDailyLimitXlm] = useState("20");
  const [maxPerTxXlm, setMaxPerTxXlm] = useState("5");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  // Attach External form
  const [attachContractId, setAttachContractId] = useState("");
  const [attachLabel, setAttachLabel] = useState("");
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isAttaching, setIsAttaching] = useState(false);
  const [switchingVaultId, setSwitchingVaultId] = useState<string | null>(null);

  // Backup / Import form
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportedJson, setExportedJson] = useState<string | null>(null);
  const [importJsonText, setImportJsonText] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<{
    tone: "ok" | "danger";
    text: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const isLive = connectionMode === "live";
  const isRpcReadOnly = connectionMode === "rpc-readonly";
  const canInspectRpc = isLive || isRpcReadOnly;
  const isConnecting = connectionMode === "connecting";
  const activeBrowserKey = browserVaultKeys[account.accountContractId] ?? null;

  const handleCreateSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isLive || isCreating || isBusy) return;

    const d = dailyLimitXlm.trim();
    const p = maxPerTxXlm.trim();
    if (!POSITIVE_XLM_PATTERN.test(d) || Number.parseFloat(d) <= 0) {
      setCreateError("Daily limit must be a positive XLM decimal.");
      return;
    }
    if (!POSITIVE_XLM_PATTERN.test(p) || Number.parseFloat(p) <= 0) {
      setCreateError("Max Per-Tx cap must be a positive XLM decimal.");
      return;
    }
    if (Number.parseFloat(p) > Number.parseFloat(d)) {
      setCreateError("Max Per-Tx cap cannot exceed Daily Limit.");
      return;
    }

    setCreateError(null);
    setCreateSuccess(null);
    setIsCreating(true);
    try {
      const ok = await onCreateNonCustodialVault({
        label: vaultLabel.trim() || "My Non-Custodial Vault",
        dailyLimitXlm: d,
        maxPerTxXlm: p,
      });
      if (ok) {
        setCreateSuccess(
          "Non-Custodial Vault deployed on Stellar Testnet! Your ML-DSA-65 secret key stays strictly in browser memory.",
        );
      } else {
        setCreateError(
          "Vault provisioning failed. Inspect the top status bar for details.",
        );
      }
    } finally {
      setIsCreating(false);
    }
  };

  const handleAttachSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canInspectRpc || isAttaching || isBusy) return;
    const addr = attachContractId.trim().toUpperCase();
    if (!STELLAR_CONTRACT_PATTERN.test(addr)) {
      setAttachError(
        "Invalid contract ID. Expected a 56-character Stellar Soroban C... contract address.",
      );
      return;
    }
    setAttachError(null);
    setIsAttaching(true);
    try {
      const ok = await onAttachExternalVault({
        accountContractId: addr,
        label: attachLabel.trim() || undefined,
      });
      if (ok) {
        setAttachContractId("");
        setAttachLabel("");
      } else {
        setAttachError(
          "Could not read OrbitGuardAccount state from Stellar Testnet RPC for that contract ID.",
        );
      }
    } finally {
      setIsAttaching(false);
    }
  };

  const handleSwitch = async (vaultId: string) => {
    if (!canInspectRpc || switchingVaultId || isBusy) return;
    setSwitchingVaultId(vaultId);
    try {
      await onSelectVault(vaultId);
    } finally {
      setSwitchingVaultId(null);
    }
  };

  const handleExportEncrypted = async () => {
    if (!activeBrowserKey) {
      setBackupMessage({
        tone: "danger",
        text: "Active vault does not have a browser-held ML-DSA-65 key. Create or select a Non-Custodial Vault first.",
      });
      return;
    }
    try {
      const envelope = await encryptVaultBackup(
        {
          version: 1,
          label: activeVault?.label ?? "Non-Custodial Vault",
          accountContractId: account.accountContractId,
          guardianContractId: account.guardianContractId,
          guardianPublicKeyHex: activeBrowserKey.publicKeyHex,
          guardianPublicKeySha256Hex: activeBrowserKey.publicKeySha256Hex,
          guardianSeedHex: activeBrowserKey.seedHex,
          createdAt: activeBrowserKey.createdAt,
        },
        exportPassphrase,
      );
      const serialized = JSON.stringify(envelope, null, 2);
      setExportedJson(serialized);
      setBackupMessage({
        tone: "ok",
        text: "Encrypted AES-256-GCM + PBKDF2 backup generated locally in browser.",
      });

      // Trigger download cleanly
      try {
        const blob = new Blob([serialized], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `orbitguard-vault-${account.accountContractId.slice(0, 8).toLowerCase()}.orbitguard.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch {
        // Fallback: user can copy JSON directly from preview box
      }
      onAnnounce("Encrypted non-custodial vault backup generated.");
    } catch (err) {
      setBackupMessage({
        tone: "danger",
        text:
          err instanceof Error ? err.message : "Failed to encrypt key backup.",
      });
    }
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setBackupMessage(null);
      }
    };
    reader.readAsText(file);
  };

  const handleImportEncrypted = async () => {
    try {
      const parsed: unknown = JSON.parse(importJsonText);
      const { backup, keyMaterial } = await decryptVaultBackup(
        parsed,
        importPassphrase,
      );
      const ok = await onImportDecryptedKey({
        accountContractId: backup.accountContractId,
        guardianContractId: backup.guardianContractId,
        label: backup.label || "Imported Non-Custodial Vault",
        keyMaterial,
      });
      if (ok) {
        setImportPassphrase("");
        setImportJsonText("");
        setBackupMessage({
          tone: "ok",
          text: `Restored ML-DSA-65 key (${keyMaterial.publicKeySha256Hex.slice(0, 12)}...) into browser memory and activated Non-Custodial mode!`,
        });
      }
    } catch (err) {
      setBackupMessage({
        tone: "danger",
        text:
          err instanceof Error ? err.message : "Failed to import vault backup.",
      });
    }
  };

  const safeEnvSnippet = buildSafeEnvSnippet({
    accountContractId: account.accountContractId,
    guardianContractId: account.guardianContractId,
    tokenContractId: account.tokenContractId,
    allowlistedMerchant: merchants.allowlisted,
    untrustedMerchant: merchants.untrusted,
    guardianPublicKeySha256:
      activeBrowserKey?.publicKeySha256Hex ??
      activeVault?.guardianPublicKeySha256 ??
      null,
  });

  const handleCopy = async (id: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      onAnnounce(`${label} copied to clipboard.`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Non-Custodial Vault Manager"
      subtitle="Generate ML-DSA-65 keys directly in browser memory (zero backend custody), switch Testnet vaults, attach external contracts, or manage AES-256-GCM backups."
      size="lg"
      testId="vaults-modal"
    >
      <div className="vaults-modal-stack">
        {/* Modal Tablist */}
        <div className="modal-tablist" role="tablist" aria-label="Vault manager sections">
          <button
            id={createTabId}
            type="button"
            role="tab"
            className="modal-tab"
            aria-selected={tab === "create"}
            onClick={() => setTab("create")}
            data-testid="vaults-tab-create"
          >
            <KeyIcon width={14} height={14} />
            <span>Create Non-Custodial</span>
          </button>
          <button
            id={manageTabId}
            type="button"
            role="tab"
            className="modal-tab"
            aria-selected={tab === "manage"}
            onClick={() => setTab("manage")}
            data-testid="vaults-tab-manage"
          >
            <VaultIcon width={14} height={14} />
            <span>Vault Switcher &amp; Attach ({vaults.length})</span>
          </button>
          <button
            id={backupTabId}
            type="button"
            role="tab"
            className="modal-tab"
            aria-selected={tab === "backup"}
            onClick={() => setTab("backup")}
            data-testid="vaults-tab-backup"
          >
            <DownloadIcon width={14} height={14} />
            <span>Encrypted Backup &amp; .env</span>
          </button>
        </div>

        {/* Active Vault Custody Banner */}
        <div
          className={`custody-summary-banner ${
            activeBrowserKey
              ? "custody-summary-banner--nc"
              : "custody-summary-banner--sandbox"
          }`}
        >
          <div className="custody-summary-copy">
            <strong>
              Active Vault: {activeVault?.label ?? "Default Sandbox"}
            </strong>
            <span className="mono-code">
              {truncateMiddle(account.accountContractId, 9, 8)} ·{" "}
              {activeBrowserKey
                ? `Browser ML-DSA-65 Key (${activeBrowserKey.publicKeySha256Hex.slice(0, 12)}...)`
                : activeVault?.custodyMode === "external-watch"
                  ? "Watch-only external Testnet contract (import encrypted key to sign)"
                  : "Sandbox demo keypair (convenience mode for quick tours)"}
            </span>
          </div>
          <span
            className={`status-pill ${
              activeBrowserKey
                ? "status-pill--custody-nc"
                : activeVault?.custodyMode === "external-watch"
                  ? "status-pill--live"
                  : "status-pill--warn"
            }`}
          >
            {activeBrowserKey
              ? "NON-CUSTODIAL KEY"
              : activeVault?.custodyMode === "external-watch"
                ? "WATCH ONLY"
                : "SANDBOX DEMO"}
          </span>
        </div>

        {/* TAB 1: Create Non-Custodial Vault */}
        {tab === "create" ? (
          <div role="tabpanel" aria-labelledby={createTabId} className="vault-tab-panel">
            <div className="vault-security-callout">
              <ShieldCheckIcon />
              <div>
                <strong>True Zero-Custody Deployment (NIST FIPS 204 ML-DSA-65)</strong>
                <p>
                  Clicking below runs <code className="mono-code">ml_dsa65.keygen()</code>{" "}
                  locally inside your browser. Only the <strong>1,952-byte public key</strong>{" "}
                  is sent to <code className="mono-code">POST /api/vault/provision</code> to
                  deploy fresh <code className="mono-code">PqGuardian</code> +{" "}
                  <code className="mono-code">OrbitGuardAccount</code> contracts on Stellar
                  Testnet. Your 4,032-byte secret key never leaves browser memory.
                </p>
              </div>
            </div>

            {!isLive ? (
              <div className="modal-notice modal-notice--warn" role="status">
                <ShieldAlertIcon />
                <span>
                  {isConnecting
                    ? "Connecting to local Testnet sandbox..."
                    : isRpcReadOnly
                      ? "Connected via read-only browser Stellar Testnet RPC. Switch to Tab 2 to inspect any C... vault live, or run pnpm demo locally to deploy a new Non-Custodial Vault."
                      : "Sandbox offline. Run pnpm demo to deploy a live non-custodial Testnet vault."}
                </span>
              </div>
            ) : null}

            {createError ? (
              <div className="modal-notice modal-notice--danger" role="alert">
                <XCircleIcon />
                <span>{createError}</span>
              </div>
            ) : null}

            {createSuccess ? (
              <div
                className="modal-notice modal-notice--ok"
                role="status"
                data-testid="vault-provision-success"
              >
                <CheckCircleIcon />
                <span>{createSuccess}</span>
              </div>
            ) : null}

            <form
              className="policy-form"
              onSubmit={(e) => void handleCreateSubmit(e)}
              noValidate
            >
              <div className="form-field">
                <label htmlFor={labelId}>Vault Label</label>
                <input
                  id={labelId}
                  type="text"
                  value={vaultLabel}
                  onChange={(e) => setVaultLabel(e.target.value)}
                  maxLength={48}
                  className="text-input"
                  data-testid="vault-create-label-input"
                />
              </div>

              <div className="policy-limits-grid">
                <div className="form-field">
                  <label htmlFor={dailyId}>Initial 24h Daily Limit (XLM)</label>
                  <input
                    id={dailyId}
                    type="text"
                    inputMode="decimal"
                    value={dailyLimitXlm}
                    onChange={(e) => setDailyLimitXlm(e.target.value)}
                    className="text-input tabular-nums"
                    data-testid="vault-create-daily-input"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor={perTxId}>Initial Max Per-Tx Cap (XLM)</label>
                  <input
                    id={perTxId}
                    type="text"
                    inputMode="decimal"
                    value={maxPerTxXlm}
                    onChange={(e) => setMaxPerTxXlm(e.target.value)}
                    className="text-input tabular-nums"
                    data-testid="vault-create-pertx-input"
                  />
                </div>
              </div>

              <div className="modal-footer">
                {activeBrowserKey ? (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setTab("backup")}
                  >
                    <DownloadIcon />
                    <span>Back Up Browser Key</span>
                  </button>
                ) : null}
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!isLive || isCreating || isBusy}
                  data-testid="create-noncustodial-vault-btn"
                >
                  {isCreating ? (
                    <>
                      <span className="inline-spinner" aria-hidden="true" />
                      <span>Generating ML-DSA-65 &amp; Deploying on Testnet...</span>
                    </>
                  ) : (
                    <>
                      <KeyIcon />
                      <span>Create Non-Custodial Vault</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* TAB 2: Vault Switcher & Attach External Contract */}
        {tab === "manage" ? (
          <div role="tabpanel" aria-labelledby={manageTabId} className="vault-tab-panel">
            <div className="vault-list-section">
              <h3 className="vault-section-heading">Managed &amp; Attached Vaults</h3>
              <ul className="vault-cards-list" data-testid="vault-switcher-list">
                {vaults.map((v) => {
                  const isActive = activeVault?.id === v.id;
                  const holdsBrowserKey = Boolean(
                    browserVaultKeys[v.accountContractId],
                  );
                  return (
                    <li
                      key={v.id}
                      className={`vault-row-card ${
                        isActive ? "vault-row-card--active" : ""
                      }`}
                    >
                      <div className="vault-row-meta">
                        <div className="vault-row-top">
                          <strong>{v.label}</strong>
                          <span
                            className={`feed-badge ${
                              holdsBrowserKey
                                ? "feed-badge--nc"
                                : v.custodyMode === "external-watch"
                                  ? "feed-badge--pq"
                                  : "feed-badge--warn"
                            }`}
                          >
                            {holdsBrowserKey
                              ? "NON-CUSTODIAL KEY"
                              : v.custodyMode === "external-watch"
                                ? "WATCH ONLY"
                                : "SANDBOX DEMO"}
                          </span>
                        </div>
                        <div className="vault-row-ids mono-code">
                          <span title={v.accountContractId}>
                            Acct: {truncateMiddle(v.accountContractId, 8, 6)}
                          </span>
                          <a
                            href={`https://stellar.expert/explorer/testnet/contract/${v.accountContractId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="audit-tx-link"
                          >
                            <span>Explorer</span>
                            <ExternalLinkIcon />
                          </a>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={
                          isActive
                            ? "btn-ghost btn-compact"
                            : "btn-primary btn-compact"
                        }
                        disabled={
                          isActive ||
                          !canInspectRpc ||
                          switchingVaultId !== null ||
                          isBusy
                        }
                        onClick={() => void handleSwitch(v.id)}
                        data-testid={`select-vault-btn-${v.id}`}
                      >
                        {isActive
                          ? "Active"
                          : switchingVaultId === v.id
                            ? "Switching..."
                            : "Switch"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <form
              className="attach-vault-box"
              onSubmit={(e) => void handleAttachSubmit(e)}
              noValidate
            >
              <h3 className="vault-section-heading">
                Attach Existing Stellar Testnet Account
              </h3>
              <p className="vendor-toggle-hint">
                Paste any live Protocol 30 <code className="mono-code">OrbitGuardAccount</code>{" "}
                contract ID (<code className="mono-code">C...</code>) to inspect live on-chain
                telemetry directly from Stellar Testnet RPC
                {isRpcReadOnly ? " (browser-direct, zero backend required)." : "."}
              </p>

              {attachError ? (
                <div className="modal-notice modal-notice--danger" role="alert">
                  <XCircleIcon />
                  <span>{attachError}</span>
                </div>
              ) : null}

              <div className="attach-inputs-row">
                <div className="form-field">
                  <label htmlFor={attachAddrId}>OrbitGuardAccount Contract ID</label>
                  <input
                    id={attachAddrId}
                    type="text"
                    placeholder="CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC"
                    value={attachContractId}
                    onChange={(e) => {
                      setAttachContractId(e.target.value);
                      if (attachError) setAttachError(null);
                    }}
                    className="text-input mono-code"
                    data-testid="attach-vault-contract-input"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor={attachLabelId}>Label (optional)</label>
                  <input
                    id={attachLabelId}
                    type="text"
                    placeholder="M1 Base Contract"
                    value={attachLabel}
                    onChange={(e) => setAttachLabel(e.target.value)}
                    className="text-input"
                    data-testid="attach-vault-label-input"
                  />
                </div>
              </div>

              <div className="attach-footer-row">
                <button
                  type="button"
                  className="btn-ghost btn-compact"
                  onClick={() => {
                    setAttachContractId(
                      "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
                    );
                    setAttachLabel("M1 Verified Base Account");
                    setAttachError(null);
                  }}
                >
                  Fill M1 Base Contract
                </button>
                <button
                  type="submit"
                  className="btn-primary btn-compact"
                  disabled={!canInspectRpc || isAttaching || isBusy}
                  data-testid="attach-vault-submit-btn"
                >
                  {isAttaching ? "Reading Stellar RPC..." : "Attach Testnet Account"}
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {/* TAB 3: Encrypted Key Backup / Import & Safe .env Export */}
        {tab === "backup" ? (
          <div role="tabpanel" aria-labelledby={backupTabId} className="vault-tab-panel">
            {backupMessage ? (
              <div
                className={`modal-notice ${
                  backupMessage.tone === "ok"
                    ? "modal-notice--ok"
                    : "modal-notice--danger"
                }`}
                role="status"
                data-testid="vault-backup-status"
              >
                {backupMessage.tone === "ok" ? (
                  <CheckCircleIcon />
                ) : (
                  <XCircleIcon />
                )}
                <span>{backupMessage.text}</span>
              </div>
            ) : null}

            <div className="backup-two-col">
              {/* Export Encrypted Backup (or crisp guide callout when no browser key yet) */}
              {activeBrowserKey ? (
                <div className="backup-card">
                  <h3 className="vault-section-heading">
                    Export Encrypted Key Backup (AES-256-GCM)
                  </h3>
                  <p className="vendor-toggle-hint">
                    Encrypts your browser-held ML-DSA-65 seed with Web Crypto{" "}
                    <code className="mono-code">PBKDF2-SHA256</code> (120,000 iterations) +{" "}
                    <code className="mono-code">AES-256-GCM</code>.
                  </p>
                  <div className="form-field">
                    <label htmlFor={exportPassId}>Encryption Passphrase (min 6 chars)</label>
                    <input
                      id={exportPassId}
                      type="password"
                      value={exportPassphrase}
                      onChange={(e) => setExportPassphrase(e.target.value)}
                      placeholder="Enter strong passphrase"
                      className="text-input"
                      data-testid="backup-export-passphrase-input"
                    />
                  </div>
                  <div className="backup-btn-row">
                    <button
                      type="button"
                      className="btn-primary btn-compact"
                      onClick={() => void handleExportEncrypted()}
                      data-testid="backup-export-btn"
                    >
                      <DownloadIcon />
                      <span>Encrypt &amp; Download JSON</span>
                    </button>
                    {exportedJson ? (
                      <button
                        type="button"
                        className="btn-ghost btn-compact"
                        onClick={() =>
                          void handleCopy(
                            "backup-json",
                            exportedJson,
                            "Encrypted backup JSON",
                          )
                        }
                      >
                        <CopyIcon />
                        <span>
                          {copiedId === "backup-json" ? "Copied" : "Copy JSON"}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div
                  className="backup-card backup-empty-callout"
                  data-testid="backup-no-browser-key-callout"
                >
                  <div className="backup-empty-head">
                    <KeyIcon width={16} height={16} />
                    <h3 className="vault-section-heading">
                      Browser Key Backup Locked (No Non-Custodial Key)
                    </h3>
                  </div>
                  <p className="vendor-toggle-hint">
                    Active vault{" "}
                    <strong>{activeVault?.label ?? "Default Sandbox"}</strong> does not
                    hold a browser-generated ML-DSA-65 private key. Create a{" "}
                    <strong>Non-Custodial Vault</strong> in Tab 1 to unlock{" "}
                    <code className="mono-code">PBKDF2-SHA256</code> +{" "}
                    <code className="mono-code">AES-256-GCM</code> encrypted browser key
                    backup.
                  </p>
                  <div className="backup-btn-row">
                    <button
                      type="button"
                      className="btn-primary btn-compact"
                      onClick={() => setTab("create")}
                      data-testid="backup-jump-to-create-btn"
                    >
                      <KeyIcon width={14} height={14} />
                      <span>Create Non-Custodial Vault →</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Import Encrypted Backup */}
              <div className="backup-card">
                <h3 className="vault-section-heading">
                  Restore Encrypted Key Backup
                </h3>
                <p className="vendor-toggle-hint">
                  Load a previously exported{" "}
                  <code className="mono-code">.orbitguard.json</code> file and
                  decrypt it strictly inside browser memory.
                </p>
                <div className="backup-file-row">
                  <label className="btn-ghost btn-compact file-upload-label">
                    <UploadIcon />
                    <span>Load .orbitguard.json File</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleFileUpload}
                      className="visually-hidden"
                      aria-label="Upload encrypted OrbitGuard vault backup JSON"
                    />
                  </label>
                  <span className="meta-hint mono-code">
                    {importFileName ?? "No file loaded"}
                  </span>
                </div>
                <div className="form-field">
                  <label htmlFor={importJsonId}>Encrypted Backup JSON</label>
                  <textarea
                    id={importJsonId}
                    rows={3}
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder='{"format":"orbitguard-vault-backup-v1",...}'
                    className="text-input mono-code textarea-compact"
                    data-testid="backup-import-json-input"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor={importPassId}>Decryption Passphrase</label>
                  <input
                    id={importPassId}
                    type="password"
                    value={importPassphrase}
                    onChange={(e) => setImportPassphrase(e.target.value)}
                    placeholder="Passphrase used during export"
                    className="text-input"
                    data-testid="backup-import-passphrase-input"
                  />
                </div>
                <button
                  type="button"
                  className="btn-ghost btn-compact"
                  disabled={!importJsonText.trim() || !importPassphrase}
                  onClick={() => void handleImportEncrypted()}
                  data-testid="backup-import-btn"
                >
                  <UploadIcon />
                  <span>Decrypt &amp; Restore in Browser</span>
                </button>
              </div>
            </div>

            {/* Safe Zero-Secret .env Export */}
            <div className="code-block-shell">
              <div className="code-block-bar">
                <span className="mono-code">
                  .env.orbitguard (Safe Non-Secret Config Export)
                </span>
                <button
                  type="button"
                  className="btn-ghost btn-compact"
                  onClick={() =>
                    void handleCopy("safe-env", safeEnvSnippet, "Safe .env config")
                  }
                  data-testid="copy-safe-env-btn"
                >
                  <CopyIcon />
                  <span>{copiedId === "safe-env" ? "Copied" : "Copy .env"}</span>
                </button>
              </div>
              <pre className="code-pre code-pre--compact">
                <code>{safeEnvSnippet}</code>
              </pre>
            </div>
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
}

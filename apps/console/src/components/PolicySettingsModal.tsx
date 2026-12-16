import { useEffect, useId, useState, type FormEvent } from "react";
import { formatXlm, truncateMiddle } from "../lib/format";
import type {
  ConnectionMode,
  PolicyUpdateRequest,
  SerializedAccountSnapshot,
} from "../types";
import {
  KeyIcon,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "./Icons";
import { ModalDialog } from "./ModalDialog";

interface PolicySettingsModalProps {
  open: boolean;
  onClose: () => void;
  account: SerializedAccountSnapshot;
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  connectionMode: ConnectionMode;
  canSubmitGovernance: boolean;
  isNonCustodialBrowserKey: boolean;
  isSubmitting: boolean;
  onSubmitPolicy: (payload: PolicyUpdateRequest) => Promise<boolean>;
}

const STELLAR_ADDRESS_PATTERN = /^[GC][A-Z2-7]{55}$/;
const POSITIVE_XLM_PATTERN = /^\d+(\.\d{1,7})?$/;

export function PolicySettingsModal({
  open,
  onClose,
  account,
  merchants,
  connectionMode,
  canSubmitGovernance,
  isNonCustodialBrowserKey,
  isSubmitting,
  onSubmitPolicy,
}: PolicySettingsModalProps) {
  const dailyId = useId();
  const perTxId = useId();
  const newMerchantId = useId();
  const errorBannerId = useId();

  const [dailyLimitXlm, setDailyLimitXlm] = useState(
    account.policy.dailyLimitXlm,
  );
  const [maxPerTxXlm, setMaxPerTxXlm] = useState(account.policy.maxPerTxXlm);
  const [draftAllowlist, setDraftAllowlist] = useState<string[]>(
    account.allowlist,
  );
  const [customMerchant, setCustomMerchant] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [merchantInputError, setMerchantInputError] = useState<string | null>(
    null,
  );

  const isConnecting = connectionMode === "connecting";
  const isLiveReady = connectionMode === "live" && canSubmitGovernance;

  // Sync draft state whenever modal opens or on-chain policy updates while closed
  useEffect(() => {
    if (open) {
      setDailyLimitXlm(account.policy.dailyLimitXlm);
      setMaxPerTxXlm(account.policy.maxPerTxXlm);
      setDraftAllowlist(account.allowlist);
      setCustomMerchant("");
      setFormError(null);
      setMerchantInputError(null);
    }
  }, [
    open,
    account.policy.dailyLimitXlm,
    account.policy.maxPerTxXlm,
    account.allowlist,
  ]);

  const untrustedIncluded = draftAllowlist.includes(merchants.untrusted);

  const getMerchantRoleLabel = (address: string): string => {
    if (address === merchants.allowlisted) return "Signal & Stream API";
    if (address === merchants.untrusted) return "Untrusted Vendor Probe";
    return "Custom Merchant";
  };

  const handleToggleUntrusted = () => {
    setFormError(null);
    setDraftAllowlist((prev) =>
      prev.includes(merchants.untrusted)
        ? prev.filter((addr) => addr !== merchants.untrusted)
        : [...prev, merchants.untrusted],
    );
  };

  const handleRemoveMerchant = (address: string) => {
    setFormError(null);
    setDraftAllowlist((prev) => prev.filter((item) => item !== address));
  };

  const handleAddCustomMerchant = () => {
    const trimmed = customMerchant.trim().toUpperCase();
    if (!trimmed) {
      setMerchantInputError("Enter a Stellar G... or C... address.");
      return;
    }
    if (!STELLAR_ADDRESS_PATTERN.test(trimmed)) {
      setMerchantInputError(
        "Invalid Stellar address. Expected a 56-character G... account or C... contract ID.",
      );
      return;
    }
    if (draftAllowlist.includes(trimmed)) {
      setMerchantInputError("This address is already in the allowlist.");
      return;
    }
    if (draftAllowlist.length >= 64) {
      setMerchantInputError("Allowlist cannot exceed 64 merchants.");
      return;
    }
    setMerchantInputError(null);
    setFormError(null);
    setDraftAllowlist((prev) => [...prev, trimmed]);
    setCustomMerchant("");
  };

  const validateLimits = (): string | null => {
    const dailyTrim = dailyLimitXlm.trim();
    const perTxTrim = maxPerTxXlm.trim();
    if (
      !POSITIVE_XLM_PATTERN.test(dailyTrim) ||
      Number.parseFloat(dailyTrim) <= 0
    ) {
      return "Daily Limit must be a positive XLM decimal (up to 7 decimal places).";
    }
    if (
      !POSITIVE_XLM_PATTERN.test(perTxTrim) ||
      Number.parseFloat(perTxTrim) <= 0
    ) {
      return "Max Per-Tx Cap must be a positive XLM decimal (up to 7 decimal places).";
    }
    if (Number.parseFloat(perTxTrim) > Number.parseFloat(dailyTrim)) {
      return "Max Per-Tx Cap cannot exceed the 24h Daily Limit.";
    }
    return null;
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isConnecting || !isLiveReady || isSubmitting) return;

    const validationError = validateLimits();
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setFormError(null);
    const ok = await onSubmitPolicy({
      dailyLimitXlm: dailyLimitXlm.trim(),
      maxPerTxXlm: maxPerTxXlm.trim(),
      allowlist: draftAllowlist,
    });
    if (ok) {
      onClose();
    } else {
      setFormError(
        "On-chain policy update failed. Check the top status bar for the decoded Soroban error.",
      );
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="On-Chain Policy Settings"
      subtitle="Signed with CAP-87 ML-DSA-65 (orbitguard-pq-v1) via PqGuardian and enforced inside OrbitGuardAccount.__check_auth."
      size="md"
      testId="policy-settings-modal"
    >
      <form
        className="policy-form"
        method="POST"
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
      >
        {/* Current On-Chain Summary Strip */}
        <dl className="modal-summary-strip tabular-nums">
          <div>
            <dt>Current 24h Limit</dt>
            <dd>{formatXlm(account.policy.dailyLimitXlm)} XLM</dd>
          </div>
          <div>
            <dt>Current Per-Tx Cap</dt>
            <dd>{formatXlm(account.policy.maxPerTxXlm)} XLM</dd>
          </div>
          <div>
            <dt>Allowlisted</dt>
            <dd>
              {account.allowlist.length} merchant
              {account.allowlist.length === 1 ? "" : "s"}
            </dd>
          </div>
          <div>
            <dt>Guardian Nonce</dt>
            <dd>#{account.guardianNonce}</dd>
          </div>
        </dl>

        {isNonCustodialBrowserKey ? (
          <div className="modal-notice modal-notice--ok" role="status">
            <ShieldCheckIcon />
            <span>
              <strong>Non-Custodial Browser Signing Active:</strong> Signed
              locally in browser memory via{" "}
              <code className="mono-code">ml_dsa65.sign(..., orbitguard-pq-v1)</code>{" "}
              and relayed via <code className="mono-code">/api/governance/submit</code>.
            </span>
          </div>
        ) : !isLiveReady ? (
          <div className="modal-notice modal-notice--warn" role="status">
            <ShieldAlertIcon />
            <span>
              {isConnecting
                ? "Connecting to local Stellar Testnet sandbox..."
                : connectionMode === "live"
                  ? "Watch-only vault has no guardian key loaded. Import an encrypted key in Vaults or switch to a managed vault."
                  : connectionMode === "rpc-readonly"
                    ? "Live Testnet RPC (Read-Only Preview). Run pnpm demo locally to sign and submit ML-DSA-65 policy updates to Stellar Testnet."
                    : "Sandbox offline (Snapshot mode). Run pnpm demo to submit live ML-DSA-65 policy updates to Stellar Testnet."}
            </span>
          </div>
        ) : null}

        {formError ? (
          <div
            id={errorBannerId}
            className="modal-notice modal-notice--danger"
            role="alert"
            data-testid="policy-form-error"
          >
            <XCircleIcon />
            <span>{formError}</span>
          </div>
        ) : null}

        {/* Editable Spending Limits */}
        <div className="policy-limits-grid">
          <div className="form-field">
            <label htmlFor={dailyId}>Daily Limit (XLM)</label>
            <input
              id={dailyId}
              name="dailyLimitXlm"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              required
              value={dailyLimitXlm}
              onChange={(e) => {
                setDailyLimitXlm(e.target.value);
                if (formError) setFormError(null);
              }}
              aria-invalid={formError ? "true" : undefined}
              aria-describedby={formError ? errorBannerId : undefined}
              className="text-input tabular-nums"
              data-testid="policy-daily-limit-input"
            />
          </div>

          <div className="form-field">
            <label htmlFor={perTxId}>Max Per-Tx Cap (XLM)</label>
            <input
              id={perTxId}
              name="maxPerTxXlm"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              required
              value={maxPerTxXlm}
              onChange={(e) => {
                setMaxPerTxXlm(e.target.value);
                if (formError) setFormError(null);
              }}
              aria-invalid={formError ? "true" : undefined}
              aria-describedby={formError ? errorBannerId : undefined}
              className="text-input tabular-nums"
              data-testid="policy-max-per-tx-input"
            />
          </div>
        </div>

        {/* One-Click Sandbox Untrusted Vendor Toggle */}
        <div className="vendor-toggle-box">
          <div className="vendor-toggle-copy">
            <div className="vendor-toggle-title">
              {untrustedIncluded ? <ShieldCheckIcon /> : <ShieldAlertIcon />}
              <span>Sandbox Untrusted Vendor</span>
              <code className="mono-code">
                {truncateMiddle(merchants.untrusted, 7, 6)}
              </code>
            </div>
            <p className="vendor-toggle-hint">
              {untrustedIncluded
                ? "Included in draft allowlist. Submitting flips Untrusted Vendor probe from BLOCKED to SETTLED."
                : "Currently excluded. Toggle on to allowlist this vendor on-chain and test live policy changes."}
            </p>
          </div>
          <button
            type="button"
            className={`btn-toggle-vendor ${
              untrustedIncluded
                ? "btn-toggle-vendor--remove"
                : "btn-toggle-vendor--add"
            }`}
            onClick={handleToggleUntrusted}
            data-testid="toggle-untrusted-vendor-btn"
          >
            {untrustedIncluded ? "Remove Vendor" : "+ Allowlist Vendor"}
          </button>
        </div>

        {/* Allowlist Manager */}
        <fieldset className="allowlist-fieldset">
          <legend>Allowlisted Merchants ({draftAllowlist.length})</legend>

          {draftAllowlist.length === 0 ? (
            <p className="allowlist-empty">
              No merchants allowlisted. All AI agent transfers will be rejected
              with MERCHANT_NOT_ALLOWLISTED #6.
            </p>
          ) : (
            <ul
              className="allowlist-editor-list"
              data-testid="policy-allowlist-items"
            >
              {draftAllowlist.map((address) => (
                <li key={address} className="allowlist-editor-item">
                  <div className="allowlist-addr-info">
                    <code className="mono-code" title={address}>
                      {truncateMiddle(address, 10, 8)}
                    </code>
                    <span className="allowlist-role">
                      {getMerchantRoleLabel(address)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-remove-mini"
                    onClick={() => handleRemoveMerchant(address)}
                    aria-label={`Remove ${address} from allowlist`}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="add-merchant-row">
            <label htmlFor={newMerchantId} className="visually-hidden">
              Add Stellar G or C merchant address
            </label>
            <input
              id={newMerchantId}
              name="customMerchant"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Add Stellar G... or C... address"
              value={customMerchant}
              onChange={(e) => {
                setCustomMerchant(e.target.value);
                if (merchantInputError) setMerchantInputError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleAddCustomMerchant();
                }
              }}
              aria-invalid={merchantInputError ? "true" : undefined}
              className="text-input mono-code"
              data-testid="policy-add-merchant-input"
            />
            <button
              type="button"
              className="btn-ghost btn-compact"
              onClick={handleAddCustomMerchant}
              data-testid="policy-add-merchant-btn"
            >
              <PlusIcon />
              <span>Add</span>
            </button>
          </div>
          {merchantInputError ? (
            <p className="field-inline-error" role="alert">
              {merchantInputError}
            </p>
          ) : null}
        </fieldset>

        {/* Footer Actions */}
        <footer className="modal-footer">
          <button
            type="button"
            className="btn-ghost"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={isConnecting || !isLiveReady || isSubmitting}
            data-testid="policy-submit-btn"
          >
            {isConnecting ? (
              <>
                <span className="inline-spinner" aria-hidden="true" />
                <span>Connecting...</span>
              </>
            ) : isSubmitting ? (
              <>
                <span className="inline-spinner" aria-hidden="true" />
                <span>
                  {isNonCustodialBrowserKey
                    ? "Browser-Signing ML-DSA-65..."
                    : "Signing & Updating On-Chain..."}
                </span>
              </>
            ) : (
              <>
                <KeyIcon />
                <span>
                  {isNonCustodialBrowserKey
                    ? "Sign Locally (ML-DSA-65) & Update On-Chain"
                    : "Sign with ML-DSA-65 & Update On-Chain"}
                </span>
              </>
            )}
          </button>
        </footer>
      </form>
    </ModalDialog>
  );
}

import { useEffect, useId, useState, type FormEvent } from "react";
import type { ConnectionMode } from "../types";
import { SendIcon } from "./Icons";

type DestinationPreset = "allowlisted" | "untrusted" | "custom";

interface CustomPaymentProbeProps {
  merchants: {
    allowlisted: string;
    untrusted: string;
  };
  connectionMode: ConnectionMode;
  canRunPayments: boolean;
  isBusy: boolean;
  isRunningCustom: boolean;
  onSendCustomProbe: (payload: {
    amountXlm: string;
    merchantAddress: string;
  }) => void;
  onOfflineClick: () => void;
}

const STELLAR_ADDRESS_PATTERN = /^[GC][A-Z2-7]{55}$/;
const POSITIVE_XLM_PATTERN = /^\d+(\.\d{1,7})?$/;

export function CustomPaymentProbe({
  merchants,
  connectionMode,
  canRunPayments,
  isBusy,
  isRunningCustom,
  onSendCustomProbe,
  onOfflineClick,
}: CustomPaymentProbeProps) {
  const amountId = useId();
  const presetId = useId();
  const addressId = useId();

  const [amountXlm, setAmountXlm] = useState("2.25");
  const [preset, setPreset] = useState<DestinationPreset>("allowlisted");
  const [merchantAddress, setMerchantAddress] = useState(merchants.allowlisted);
  const [validationError, setValidationError] = useState<string | null>(null);

  const isConnecting = connectionMode === "connecting";
  const isLiveReady = connectionMode === "live" && canRunPayments;

  // Keep synced when vault or sandbox merchants hydrate
  useEffect(() => {
    if (preset === "allowlisted") {
      setMerchantAddress(merchants.allowlisted);
    } else if (preset === "untrusted") {
      setMerchantAddress(merchants.untrusted);
    }
  }, [merchants.allowlisted, merchants.untrusted, preset]);

  const handlePresetChange = (next: DestinationPreset) => {
    setPreset(next);
    setValidationError(null);
    if (next === "allowlisted") {
      setMerchantAddress(merchants.allowlisted);
    } else if (next === "untrusted") {
      setMerchantAddress(merchants.untrusted);
    } else {
      setMerchantAddress("");
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isConnecting) return;
    if (!isLiveReady) {
      onOfflineClick();
      return;
    }
    if (isBusy) return;

    const amt = amountXlm.trim();
    const addr = merchantAddress.trim().toUpperCase();

    if (!POSITIVE_XLM_PATTERN.test(amt) || Number.parseFloat(amt) <= 0) {
      setValidationError("Enter a positive XLM amount (up to 7 decimals).");
      return;
    }
    if (!STELLAR_ADDRESS_PATTERN.test(addr)) {
      setValidationError("Enter a valid 56-character Stellar G... or C... address.");
      return;
    }

    setValidationError(null);
    onSendCustomProbe({ amountXlm: amt, merchantAddress: addr });
  };

  return (
    <section
      className="custom-probe-strip"
      aria-label="Custom on-chain payment probe"
      data-testid="custom-payment-probe"
    >
      <form className="custom-probe-form" onSubmit={handleSubmit} noValidate>
        <div className="custom-probe-title">
          <span className="custom-probe-dot" aria-hidden="true" />
          <span className="custom-probe-label">Live Probe</span>
        </div>

        <div className="custom-probe-amount-wrap">
          <label htmlFor={amountId} className="visually-hidden">
            Payment amount in XLM
          </label>
          <input
            id={amountId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={amountXlm}
            onChange={(e) => {
              setAmountXlm(e.target.value);
              if (validationError) setValidationError(null);
            }}
            placeholder="2.25"
            className="probe-input probe-input--amount mono-code tabular-nums"
            data-testid="custom-probe-amount-input"
          />
          <span className="probe-unit mono-code">XLM</span>
        </div>

        <div className="custom-probe-select-wrap">
          <label htmlFor={presetId} className="visually-hidden">
            Merchant preset
          </label>
          <select
            id={presetId}
            value={preset}
            onChange={(e) =>
              handlePresetChange(e.target.value as DestinationPreset)
            }
            className="probe-select"
            data-testid="custom-probe-preset-select"
          >
            <option value="allowlisted">Allowlisted API</option>
            <option value="untrusted">Untrusted Vendor</option>
            <option value="custom">Custom G.../C...</option>
          </select>
        </div>

        <div className="custom-probe-addr-wrap">
          <label htmlFor={addressId} className="visually-hidden">
            Recipient Stellar G or C address
          </label>
          <input
            id={addressId}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={merchantAddress}
            onChange={(e) => {
              const nextVal = e.target.value;
              setMerchantAddress(nextVal);
              if (
                nextVal.trim() !== merchants.allowlisted &&
                nextVal.trim() !== merchants.untrusted
              ) {
                setPreset("custom");
              }
              if (validationError) setValidationError(null);
            }}
            placeholder="Paste Stellar G... or C... address"
            className="probe-input probe-input--addr mono-code"
            data-testid="custom-probe-address-input"
          />
        </div>

        <button
          type="submit"
          className="btn-probe-submit"
          disabled={isConnecting}
          aria-disabled={isConnecting || !isLiveReady || isBusy ? "true" : undefined}
          aria-busy={isRunningCustom ? "true" : undefined}
          data-testid="custom-probe-submit-btn"
        >
          {isConnecting ? (
            <>
              <span className="inline-spinner" aria-hidden="true" />
              <span>Connecting...</span>
            </>
          ) : isRunningCustom ? (
            <>
              <span className="inline-spinner" aria-hidden="true" />
              <span>Probing...</span>
            </>
          ) : (
            <>
              <SendIcon />
              <span>Send Custom Probe</span>
            </>
          )}
        </button>
      </form>

      {validationError ? (
        <p className="probe-error-inline" role="alert" data-testid="custom-probe-error">
          {validationError}
        </p>
      ) : null}
    </section>
  );
}

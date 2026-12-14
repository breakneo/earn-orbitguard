import { describe, expect, it } from "vitest";
import { xdr } from "@stellar/stellar-sdk";
import {
  OrbitGuardPolicyError,
  formatContractLinks,
  formatTxLinks,
  parseContractError,
  stroopsToXlm,
  xlmToStroops,
} from "../src/index.js";

describe("OrbitGuard Error Decoder & Explorer Link Utilities", () => {
  it("decodes all policy contract errors cleanly", () => {
    const cases: Array<[string, string, number]> = [
      ["HostError: Error(Contract, #1)", "ACCOUNT_FROZEN", 1],
      ["HostError: Error(Contract, #4)", "PER_TX_CAP_EXCEEDED", 4],
      ["HostError: Error(Contract, #5)", "DAILY_LIMIT_EXCEEDED", 5],
      ["HostError: Error(Contract, #6)", "MERCHANT_NOT_ALLOWLISTED", 6],
      ["HostError: Error(Contract, #8)", "AGENT_CANNOT_MUTATE_ACCOUNT", 8],
      ["HostError: Error(Contract, #9)", "UNAUTHORIZED_TOKEN", 9],
      ["HostError: Error(Contract, #14)", "INVALID_NONCE", 14],
      ["HostError: Error(Contract, #15)", "SIGNATURE_EXPIRED", 15],
    ];

    for (const [raw, expectedCode, expectedNum] of cases) {
      const decoded = parseContractError(raw);
      expect(decoded.code).toBe(expectedCode);
      expect(decoded.contractErrorNumber).toBe(expectedNum);
      expect(decoded.isPolicyRejection).toBe(true);
    }
  });

  it("decodes host crypto verification errors for agent vs guardian scopes", () => {
    const agentErr = parseContractError("HostError: Error(Crypto, InvalidInput)");
    expect(agentErr.code).toBe("INVALID_AGENT_SIG");
    expect(agentErr.isPolicyRejection).toBe(true);

    const guardianErr = parseContractError(
      "HostError: Error(Crypto, InvalidInput)",
      { scope: "guardian" },
    );
    expect(guardianErr.code).toBe("INVALID_GUARDIAN_SIG");
    expect(guardianErr.isPolicyRejection).toBe(true);

    const wrapped = new OrbitGuardPolicyError(agentErr);
    expect(parseContractError(wrapped).code).toBe("INVALID_AGENT_SIG");
  });

  it("decodes guardian contract error codes under guardian scope", () => {
    const nonceErr = parseContractError("Error(Contract, #1)", {
      scope: "guardian",
    });
    expect(nonceErr.code).toBe("INVALID_NONCE");

    const expErr = parseContractError("Error(Contract, #2)", {
      scope: "guardian",
    });
    expect(expErr.code).toBe("SIGNATURE_EXPIRED");
  });

  it("extracts inner ScError::Contract and ScError::Crypto from DiagnosticEvents over outer Auth wrapper", () => {
    const makeDiag = (scErr: xdr.ScError) =>
      new xdr.DiagnosticEvent({
        inSuccessfulContractCall: false,
        event: new xdr.ContractEvent({
          ext: xdr.ExtensionPoint.v0(),
          type: xdr.ContractEventType.diagnostic,
          body: xdr.ContractEventBody.v0(
            new xdr.ContractEventV0({
              topics: [xdr.ScVal.scvSymbol("error"), xdr.ScVal.scvError(scErr)],
              data: xdr.ScVal.scvString("check_auth failed"),
            }),
          ),
        }),
      });

    const overCap = parseContractError("HostError: Error(Auth, InvalidAction)", {
      diagnosticEvents: [
        makeDiag(xdr.ScError.sceContract(4)),
        makeDiag(xdr.ScError.sceAuth(xdr.ScErrorCode.scecInvalidAction)),
      ],
    });
    expect(overCap.code).toBe("PER_TX_CAP_EXCEEDED");
    expect(overCap.contractErrorNumber).toBe(4);

    const badSig = parseContractError("HostError: Error(Auth, InvalidAction)", {
      diagnosticEvents: [
        makeDiag(xdr.ScError.sceCrypto(xdr.ScErrorCode.scecInvalidInput)),
        makeDiag(xdr.ScError.sceAuth(xdr.ScErrorCode.scecInvalidAction)),
      ],
    });
    expect(badSig.code).toBe("INVALID_AGENT_SIG");
  });

  it("formats Stellar Expert & Stellar Lab URLs and converts stroops/XLM accurately", () => {
    const txHash =
      "80242c56031740c2873caa66e6ba989f6529e99093380824c35d1d84423b5631";
    const txLinks = formatTxLinks(txHash, "testnet");
    expect(txLinks.stellarExpert).toBe(
      `https://stellar.expert/explorer/testnet/tx/${txHash}`,
    );
    expect(txLinks.stellarLab).toBe(
      `https://lab.stellar.org/r/testnet/tx/${txHash}`,
    );

    const contractLinks = formatContractLinks(
      "CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
      "testnet",
    );
    expect(contractLinks.stellarLab).toBe(
      "https://lab.stellar.org/r/testnet/contract/CAS4FAFDK4KLI6KDI3WDRGAYI2V4EBCCI4EGBTX62JCO2JXI3TPLC6QC",
    );

    expect(stroopsToXlm(250_000_000n)).toBe("25");
    expect(stroopsToXlm(1_500_000n)).toBe("0.15");
    expect(stroopsToXlm(1n)).toBe("0.0000001");
    expect(xlmToStroops("2.5")).toBe(25_000_000n);
    expect(xlmToStroops("0.0000001")).toBe(1n);
    expect(() => xlmToStroops("1.12345678")).toThrow(RangeError);
  });
});

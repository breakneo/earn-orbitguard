import { describe, expect, it } from "vitest";
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  ML_DSA_65_SIGNATURE_LEN,
  NATIVE_XLM_SAC_TESTNET,
  TESTNET_DEPLOYMENTS,
  TESTNET_NETWORK_PASSPHRASE,
  buildDelegatedGuardianAuthEntry,
  computeAuthEntryPayloadHash,
  encodeAgentSignatureScVal,
  encodeDelegatedSignatureScVal,
  generateGuardianKeypair,
  signAgentAuthEntry,
  verifyGuardianDigest,
} from "../src/index.js";

function makeSampleTransferEntry(accountId: string, merchantId: string) {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(NATIVE_XLM_SAC_TESTNET).toScAddress(),
        functionName: "transfer",
        args: [
          new Address(accountId).toScVal(),
          new Address(merchantId).toScVal(),
          nativeToScVal(10_000_000n, { type: "i128" }),
        ],
      }),
    ),
    subInvocations: [],
  });

  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(accountId).toScAddress(),
        nonce: 42n,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation,
  });
}

describe("Soroban CAP-71 Custom Account Auth Entry Signing", () => {
  it("encodes AccountSignature::Agent and AccountSignature::Delegated ScVals cleanly", () => {
    const fakeSig = new Uint8Array(64).fill(0xab);
    const agentScVal = encodeAgentSignatureScVal(fakeSig);
    const decodedAgent = scValToNative(agentScVal) as unknown[];
    expect(decodedAgent[0]).toBe("Agent");
    expect(Buffer.from(decodedAgent[1] as Uint8Array)).toEqual(
      Buffer.from(fakeSig),
    );

    const delScVal = encodeDelegatedSignatureScVal();
    expect(scValToNative(delScVal)).toEqual(["Delegated"]);
  });

  it("signs CAP-71 AddressV2 auth entries using SorobanAuthorizationWithAddress preimage", async () => {
    const agentKp = Keypair.random();
    const merchantKp = Keypair.random();
    const entry = makeSampleTransferEntry(
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      merchantKp.publicKey(),
    );

    const signedV2 = await signAgentAuthEntry({
      entry,
      agentKeypair: agentKp,
      validUntilLedgerSeq: 6_300_000,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      useAddressV2: true,
    });

    expect(signedV2.credentials.type).toBe("sorobanCredentialsAddressV2");
    if (signedV2.credentials.type !== "sorobanCredentialsAddressV2") {
      throw new Error("Expected AddressV2");
    }
    expect(signedV2.credentials.addressV2.signatureExpirationLedger).toBe(
      6_300_000,
    );

    // Independently recompute AddressV2 payload hash and verify Ed25519 signature
    const payloadHash = computeAuthEntryPayloadHash(
      signedV2,
      6_300_000,
      TESTNET_NETWORK_PASSPHRASE,
    );
    const decodedSig = scValToNative(
      signedV2.credentials.addressV2.signature,
    ) as [string, Uint8Array];
    expect(decodedSig[0]).toBe("Agent");
    expect(decodedSig[1].length).toBe(64);
    expect(agentKp.verify(Buffer.from(payloadHash), Buffer.from(decodedSig[1]))).toBe(
      true,
    );

    // Ensure AddressV2 payload hash differs from legacy Address payload hash
    const legacyHash = computeAuthEntryPayloadHash(
      entry,
      6_300_000,
      TESTNET_NETWORK_PASSPHRASE,
    );
    expect(Buffer.from(payloadHash)).not.toEqual(Buffer.from(legacyHash));
  });

  it("constructs CAP-71 AddressWithDelegates entry with valid ML-DSA-65 PqGuardian signature", () => {
    const guardianKp = generateGuardianKeypair(new Uint8Array(32).fill(5));
    const merchantKp = Keypair.random();
    const entry = makeSampleTransferEntry(
      TESTNET_DEPLOYMENTS.orbitGuardAccountContractId,
      merchantKp.publicKey(),
    );

    const delegated = buildDelegatedGuardianAuthEntry({
      entry,
      guardianContractId: TESTNET_DEPLOYMENTS.pqGuardianContractId,
      guardianSecretKey: guardianKp.secretKey,
      validUntilLedgerSeq: 6_300_123,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      deterministic: true,
    });

    expect(delegated.credentials.type).toBe(
      "sorobanCredentialsAddressWithDelegates",
    );
    if (
      delegated.credentials.type !== "sorobanCredentialsAddressWithDelegates"
    ) {
      throw new Error("Expected AddressWithDelegates");
    }

    const { addressCredentials, delegates } =
      delegated.credentials.addressWithDelegates;
    expect(scValToNative(addressCredentials.signature)).toEqual(["Delegated"]);
    expect(delegates).toHaveLength(1);

    const delegate = delegates[0]!;
    expect(Address.fromScAddress(delegate.address).toString()).toBe(
      TESTNET_DEPLOYMENTS.pqGuardianContractId,
    );
    const mlDsaSig = scValToNative(delegate.signature) as Uint8Array;
    expect(mlDsaSig.length).toBe(ML_DSA_65_SIGNATURE_LEN);

    const payloadHash = computeAuthEntryPayloadHash(
      delegated,
      6_300_123,
      TESTNET_NETWORK_PASSPHRASE,
    );
    expect(verifyGuardianDigest(mlDsaSig, payloadHash, guardianKp.publicKey)).toBe(
      true,
    );
  });
});

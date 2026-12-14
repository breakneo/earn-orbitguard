import {
  Address,
  type Keypair,
  authorizeEntry,
  hash,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ED25519_SIGNATURE_LEN,
  GUARDIAN_CONTEXT_BYTES,
  ML_DSA_65_SIGNATURE_LEN,
} from "./constants.js";
import { signGuardianDigest } from "./pq.js";

/**
 * Encodes `AccountSignature::Agent(BytesN<64>)` for `OrbitGuardAccount::__check_auth`.
 * Matches Soroban's contracttype enum tuple variant XDR encoding: `Vec([Symbol("Agent"), Bytes(64)])`.
 */
export function encodeAgentSignatureScVal(
  ed25519Signature: Uint8Array,
): xdr.ScVal {
  if (ed25519Signature.length !== ED25519_SIGNATURE_LEN) {
    throw new RangeError(
      `Ed25519 signature must be ${ED25519_SIGNATURE_LEN} bytes, got ${ed25519Signature.length}`,
    );
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Agent"),
    xdr.ScVal.scvBytes(Uint8Array.from(ed25519Signature)),
  ]);
}

/**
 * Encodes `AccountSignature::Delegated` for CAP-71 `OrbitGuardAccount::__check_auth`.
 * Matches Soroban's contracttype unit variant XDR encoding: `Vec([Symbol("Delegated")])`.
 */
export function encodeDelegatedSignatureScVal(): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Delegated")]);
}

/**
 * Encodes `BytesN<3309>` FIPS 204 ML-DSA-65 signature for `PqGuardian::__check_auth`.
 */
export function encodeMlDsaSignatureScVal(
  mlDsaSignature: Uint8Array,
): xdr.ScVal {
  if (mlDsaSignature.length !== ML_DSA_65_SIGNATURE_LEN) {
    throw new RangeError(
      `ML-DSA-65 signature must be ${ML_DSA_65_SIGNATURE_LEN} bytes, got ${mlDsaSignature.length}`,
    );
  }
  return xdr.ScVal.scvBytes(Uint8Array.from(mlDsaSignature));
}

/** Extracts `SorobanAddressCredentials` from Address, AddressV2, or AddressWithDelegates credentials. */
export function getAddressCredentialsFromEntry(
  entry: xdr.SorobanAuthorizationEntry,
): xdr.SorobanAddressCredentials | null {
  switch (entry.credentials.type) {
    case "sorobanCredentialsAddress":
      return entry.credentials.address;
    case "sorobanCredentialsAddressV2":
      return entry.credentials.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return entry.credentials.addressWithDelegates.addressCredentials;
    case "sorobanCredentialsSourceAccount":
      return null;
  }
}

/**
 * Upgrades a legacy `SorobanCredentials::Address` auth entry into a Protocol 30 CAP-71
 * `SorobanCredentials::AddressV2` entry so the signature binds `address` via
 * `HashIdPreimage::SorobanAuthorizationWithAddress`.
 */
export function upgradeAuthEntryToAddressV2(
  entry: xdr.SorobanAuthorizationEntry,
): xdr.SorobanAuthorizationEntry {
  if (entry.credentials.type !== "sorobanCredentialsAddress") {
    return entry;
  }
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      entry.credentials.address,
    ),
    rootInvocation: entry.rootInvocation,
  });
}

/**
 * Computes the exact 32-byte SHA-256 authorization payload hash that `OrbitGuardAccount::__check_auth`
 * receives as `signature_payload`, supporting both legacy `Address` and CAP-71 `AddressV2` /
 * `AddressWithDelegates` preimages.
 */
export function computeAuthEntryPayloadHash(
  entry: xdr.SorobanAuthorizationEntry,
  validUntilLedgerSeq: number,
  networkPassphrase: string,
): Uint8Array {
  const addrCred = getAddressCredentialsFromEntry(entry);
  if (!addrCred) {
    throw new Error(
      `Cannot compute payload hash for credential type "${entry.credentials.type}"`,
    );
  }
  const networkId = hash(Buffer.from(networkPassphrase));
  let preimage: xdr.HashIdPreimage;

  if (entry.credentials.type === "sorobanCredentialsAddress") {
    preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId,
        nonce: addrCred.nonce,
        signatureExpirationLedger: validUntilLedgerSeq,
        invocation: entry.rootInvocation,
      }),
    );
  } else {
    preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(
      new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
        networkId,
        nonce: addrCred.nonce,
        signatureExpirationLedger: validUntilLedgerSeq,
        address: addrCred.address,
        invocation: entry.rootInvocation,
      }),
    );
  }

  return Uint8Array.from(hash(Buffer.from(preimage.toXdr())));
}

export interface SignAgentAuthEntryParams {
  entry: xdr.SorobanAuthorizationEntry;
  agentKeypair: Keypair;
  validUntilLedgerSeq: number;
  networkPassphrase: string;
  /**
   * When true (default), upgrades legacy `Address` credentials to Protocol 30 CAP-71
   * `AddressV2` so the Ed25519 signature commits to the contract address as well.
   */
  useAddressV2?: boolean;
}

/**
 * Signs a `SorobanAuthorizationEntry` for an `OrbitGuardAccount` custom contract
 * using the active Ed25519 AI agent key (`AccountSignature::Agent(BytesN<64>)`).
 */
export async function signAgentAuthEntry(
  params: SignAgentAuthEntryParams,
): Promise<xdr.SorobanAuthorizationEntry> {
  const {
    agentKeypair,
    validUntilLedgerSeq,
    networkPassphrase,
    useAddressV2 = true,
  } = params;

  const targetEntry = useAddressV2
    ? upgradeAuthEntryToAddressV2(params.entry)
    : params.entry;

  return authorizeEntry(
    targetEntry,
    (_preimage, payload) => {
      const sigBytes = Uint8Array.from(agentKeypair.sign(Buffer.from(payload)));
      return Promise.resolve({
        signatureScVal: encodeAgentSignatureScVal(sigBytes),
      });
    },
    validUntilLedgerSeq,
    networkPassphrase,
  );
}

export interface BuildDelegatedGuardianAuthEntryParams {
  entry: xdr.SorobanAuthorizationEntry;
  guardianContractId: string;
  guardianSecretKey: Uint8Array;
  validUntilLedgerSeq: number;
  networkPassphrase: string;
  context?: Uint8Array;
  deterministic?: boolean;
}

/**
 * Wraps an authorization entry into a Protocol 30 CAP-71 `AddressWithDelegates` entry
 * delegating `OrbitGuardAccount` authorization (`AccountSignature::Delegated`) to
 * `PqGuardian` signed with FIPS 204 ML-DSA-65 (context `orbitguard-pq-v1`).
 */
export function buildDelegatedGuardianAuthEntry(
  params: BuildDelegatedGuardianAuthEntryParams,
): xdr.SorobanAuthorizationEntry {
  const {
    entry,
    guardianContractId,
    guardianSecretKey,
    validUntilLedgerSeq,
    networkPassphrase,
    context = GUARDIAN_CONTEXT_BYTES,
    deterministic = false,
  } = params;

  const addrCred = getAddressCredentialsFromEntry(entry);
  if (!addrCred) {
    throw new Error(
      `Expected address-based auth entry for CAP-71 delegation, got "${entry.credentials.type}"`,
    );
  }

  const delegatedStub = new xdr.SorobanAuthorizationEntry({
    rootInvocation: entry.rootInvocation,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({
        addressCredentials: new xdr.SorobanAddressCredentials({
          address: addrCred.address,
          nonce: addrCred.nonce,
          signatureExpirationLedger: validUntilLedgerSeq,
          signature: encodeDelegatedSignatureScVal(),
        }),
        delegates: [
          new xdr.SorobanDelegateSignature({
            address: new Address(guardianContractId).toScAddress(),
            signature: xdr.ScVal.scvVoid(),
            nestedDelegates: [],
          }),
        ],
      }),
    ),
  });

  const payloadHash = computeAuthEntryPayloadHash(
    delegatedStub,
    validUntilLedgerSeq,
    networkPassphrase,
  );
  const mlDsaSig = signGuardianDigest(payloadHash, guardianSecretKey, {
    context,
    deterministic,
  });

  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: entry.rootInvocation,
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({
        addressCredentials: new xdr.SorobanAddressCredentials({
          address: addrCred.address,
          nonce: addrCred.nonce,
          signatureExpirationLedger: validUntilLedgerSeq,
          signature: encodeDelegatedSignatureScVal(),
        }),
        delegates: [
          new xdr.SorobanDelegateSignature({
            address: new Address(guardianContractId).toScAddress(),
            signature: encodeMlDsaSignatureScVal(mlDsaSig),
            nestedDelegates: [],
          }),
        ],
      }),
    ),
  });
}

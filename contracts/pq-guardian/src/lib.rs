#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Vec,
};

/// Size in bytes of a FIPS 204 encoded ML-DSA-65 public key.
pub const ML_DSA_65_PUBLIC_KEY_LEN: usize = 1952;

/// Size in bytes of a FIPS 204 encoded ML-DSA-65 signature.
pub const ML_DSA_65_SIGNATURE_LEN: usize = 3309;

/// FIPS 204 domain-separation context string verified by Protocol 30 CAP-87 host functions.
pub const GUARDIAN_CONTEXT: &[u8] = b"orbitguard-pq-v1";

/// Domain-separation prefix for explicit governance digest preimages.
pub const GOV_DOMAIN_TAG: &[u8] = b"ORBITGUARD_GOV_V1";

/// Action tag for self-rotating the guardian's ML-DSA-65 public key.
pub const ROTATE_GUARDIAN_TAG: &[u8] = b"ORBITGUARD_ROTATE_GUARDIAN_V1";

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_EXTEND_TO: u32 = 60 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardianError {
    /// Provided nonce does not match the expected monotonic nonce for the target account.
    InvalidNonce = 1,
    /// Current ledger timestamp is strictly past the signature's `expires_at` timestamp.
    SignatureExpired = 2,
    /// Monotonic nonce reached `u64::MAX`.
    NonceOverflow = 3,
    /// Contract storage has not been initialized.
    NotInitialized = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Current ML-DSA-65 public key stored in instance storage.
    PublicKey,
    /// Per-account monotonic replay-protection nonce stored in persistent storage.
    Nonce(Address),
}

#[contractevent(topics = ["ORBITGRD", "grd_init"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianInitializedEvent {
    pub pubkey_sha256: BytesN<32>,
}

#[contractevent(topics = ["ORBITGRD", "gov_auth"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GovernanceAuthorizedEvent {
    #[topic]
    pub account: Address,
    pub action_hash: BytesN<32>,
    pub nonce: u64,
    pub digest: BytesN<32>,
}

#[contractevent(topics = ["ORBITGRD", "grd_rot"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianKeyRotatedEvent {
    pub old_pubkey_sha256: BytesN<32>,
    pub new_pubkey_sha256: BytesN<32>,
    pub nonce: u64,
}

#[contract]
pub struct PqGuardian;

#[contractimpl]
impl PqGuardian {
    /// Initializes the post-quantum guardian with a FIPS 204 ML-DSA-65 public key.
    pub fn __constructor(env: Env, public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN>) {
        env.storage()
            .instance()
            .set(&DataKey::PublicKey, &public_key);
        bump_instance_ttl(&env);

        let pubkey_sha256 = sha256_pubkey(&env, &public_key);
        GuardianInitializedEvent { pubkey_sha256 }.publish(&env);
    }

    /// Authorizes a governance action for `account` using Protocol 30 CAP-87 ML-DSA-65 verification.
    ///
    /// Security guarantees:
    /// - `account.require_auth()` ensures only `account` (via cross-contract invocation from
    ///   `OrbitGuardAccount`) can consume its own governance nonce.
    /// - Enforces `env.ledger().timestamp() <= expires_at`.
    /// - Enforces strict monotonic `nonce` equality before verifying and incrementing.
    /// - Binds network ID, guardian contract address, target account address, nonce, expiry,
    ///   and action hash into a canonical SHA-256 digest verified with FIPS 204 context
    ///   `GUARDIAN_CONTEXT`.
    pub fn authorize_governance(
        env: Env,
        account: Address,
        action_hash: BytesN<32>,
        nonce: u64,
        expires_at: u64,
        signature: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<BytesN<32>, GuardianError> {
        account.require_auth();

        if env.ledger().timestamp() > expires_at {
            return Err(GuardianError::SignatureExpired);
        }

        let expected_nonce = read_nonce(&env, &account);
        if nonce != expected_nonce {
            return Err(GuardianError::InvalidNonce);
        }

        let public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::PublicKey)
            .ok_or(GuardianError::NotInitialized)?;

        let digest = build_governance_digest(&env, &account, &action_hash, nonce, expires_at);
        let context = Bytes::from_slice(&env, GUARDIAN_CONTEXT);

        // Traps in the Soroban host with Error(Crypto, InvalidInput) if verification fails.
        env.crypto()
            .ml_dsa_65_verify(&public_key, &digest.clone().into(), &signature, &context);

        let next_nonce = expected_nonce
            .checked_add(1)
            .ok_or(GuardianError::NonceOverflow)?;
        write_nonce(&env, &account, next_nonce);
        bump_instance_ttl(&env);

        GovernanceAuthorizedEvent {
            account,
            action_hash,
            nonce,
            digest: digest.clone(),
        }
        .publish(&env);

        Ok(digest)
    }

    /// Rotates the guardian's own ML-DSA-65 public key using a valid signature from the current key.
    pub fn rotate_guardian_key(
        env: Env,
        new_public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN>,
        nonce: u64,
        expires_at: u64,
        signature: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), GuardianError> {
        if env.ledger().timestamp() > expires_at {
            return Err(GuardianError::SignatureExpired);
        }

        let self_addr = env.current_contract_address();
        let expected_nonce = read_nonce(&env, &self_addr);
        if nonce != expected_nonce {
            return Err(GuardianError::InvalidNonce);
        }

        let old_public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::PublicKey)
            .ok_or(GuardianError::NotInitialized)?;

        let action_hash = hash_rotate_guardian_action(&env, &new_public_key);
        let digest = build_governance_digest(&env, &self_addr, &action_hash, nonce, expires_at);
        let context = Bytes::from_slice(&env, GUARDIAN_CONTEXT);

        env.crypto()
            .ml_dsa_65_verify(&old_public_key, &digest.into(), &signature, &context);

        let next_nonce = expected_nonce
            .checked_add(1)
            .ok_or(GuardianError::NonceOverflow)?;
        write_nonce(&env, &self_addr, next_nonce);
        env.storage()
            .instance()
            .set(&DataKey::PublicKey, &new_public_key);
        bump_instance_ttl(&env);

        GuardianKeyRotatedEvent {
            old_pubkey_sha256: sha256_pubkey(&env, &old_public_key),
            new_pubkey_sha256: sha256_pubkey(&env, &new_public_key),
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Returns the stored ML-DSA-65 public key (1952 bytes).
    pub fn get_public_key(env: Env) -> Result<BytesN<ML_DSA_65_PUBLIC_KEY_LEN>, GuardianError> {
        env.storage()
            .instance()
            .get(&DataKey::PublicKey)
            .ok_or(GuardianError::NotInitialized)
    }

    /// Returns the SHA-256 fingerprint of the active ML-DSA-65 public key.
    pub fn get_public_key_hash(env: Env) -> Result<BytesN<32>, GuardianError> {
        let pk = Self::get_public_key(env.clone())?;
        Ok(sha256_pubkey(&env, &pk))
    }

    /// Returns the FIPS 204 context bytes required for ML-DSA-65 signing.
    pub fn get_context(env: Env) -> Bytes {
        Bytes::from_slice(&env, GUARDIAN_CONTEXT)
    }

    /// Returns the next expected governance nonce for `account`.
    pub fn get_nonce(env: Env, account: Address) -> u64 {
        read_nonce(&env, &account)
    }

    /// Computes the exact 32-byte digest that the ML-DSA-65 guardian key must sign
    /// for `authorize_governance`.
    pub fn compute_governance_digest(
        env: Env,
        account: Address,
        action_hash: BytesN<32>,
        nonce: u64,
        expires_at: u64,
    ) -> BytesN<32> {
        build_governance_digest(&env, &account, &action_hash, nonce, expires_at)
    }

    /// Computes the exact 32-byte digest that the ML-DSA-65 guardian key must sign
    /// for `rotate_guardian_key`.
    pub fn compute_rotate_guardian_digest(
        env: Env,
        new_public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN>,
        nonce: u64,
        expires_at: u64,
    ) -> BytesN<32> {
        let self_addr = env.current_contract_address();
        let action_hash = hash_rotate_guardian_action(&env, &new_public_key);
        build_governance_digest(&env, &self_addr, &action_hash, nonce, expires_at)
    }
}

#[contractimpl]
impl CustomAccountInterface for PqGuardian {
    type Signature = BytesN<ML_DSA_65_SIGNATURE_LEN>;
    type Error = GuardianError;

    /// Native Soroban CAP-71 / CAP-87 `__check_auth` entry point.
    ///
    /// Allows `PqGuardian` to act as a post-quantum delegated signer for `OrbitGuardAccount`
    /// (via `env.custom_account().delegate_auth`) or as a standalone ML-DSA-65 account.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        let public_key: BytesN<ML_DSA_65_PUBLIC_KEY_LEN> = env
            .storage()
            .instance()
            .get(&DataKey::PublicKey)
            .ok_or(GuardianError::NotInitialized)?;
        let context = Bytes::from_slice(&env, GUARDIAN_CONTEXT);
        env.crypto()
            .ml_dsa_65_verify(&public_key, &signature_payload.into(), &signature, &context);
        Ok(())
    }
}

fn read_nonce(env: &Env, account: &Address) -> u64 {
    env.storage()
        .persistent()
        .get(&DataKey::Nonce(account.clone()))
        .unwrap_or(0)
}

fn write_nonce(env: &Env, account: &Address, next_nonce: u64) {
    let key = DataKey::Nonce(account.clone());
    env.storage().persistent().set(&key, &next_nonce);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
}

fn bump_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

fn sha256_pubkey(env: &Env, public_key: &BytesN<ML_DSA_65_PUBLIC_KEY_LEN>) -> BytesN<32> {
    let bytes: Bytes = public_key.clone().into();
    env.crypto().sha256(&bytes).into()
}

fn hash_rotate_guardian_action(
    env: &Env,
    new_public_key: &BytesN<ML_DSA_65_PUBLIC_KEY_LEN>,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, ROTATE_GUARDIAN_TAG);
    let pk_bytes: Bytes = new_public_key.clone().into();
    preimage.append(&pk_bytes);
    env.crypto().sha256(&preimage).into()
}

fn build_governance_digest(
    env: &Env,
    account: &Address,
    action_hash: &BytesN<32>,
    nonce: u64,
    expires_at: u64,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, GOV_DOMAIN_TAG);
    preimage.append(&Bytes::from_slice(
        env,
        &env.ledger().network_id().to_array(),
    ));
    preimage.append(&env.current_contract_address().to_xdr(env));
    preimage.append(&account.to_xdr(env));
    preimage.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
    preimage.append(&Bytes::from_slice(env, &expires_at.to_be_bytes()));
    preimage.append(&Bytes::from_slice(env, &action_hash.to_array()));
    env.crypto().sha256(&preimage).into()
}

#[cfg(test)]
mod test;

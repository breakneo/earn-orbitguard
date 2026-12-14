#![cfg(test)]
extern crate std;

use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, BytesN as _, Events, Ledger as _},
    vec,
    xdr::{ScErrorCode, ScErrorType},
    Address, BytesN, Env, Error, IntoVal, Val,
};

use crate::{
    GuardianError, PqGuardian, PqGuardianArgs, PqGuardianClient, GUARDIAN_CONTEXT,
    ML_DSA_65_PUBLIC_KEY_LEN, ML_DSA_65_SIGNATURE_LEN,
};

fn generate_keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn public_key_bytes(
    env: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
) -> BytesN<ML_DSA_65_PUBLIC_KEY_LEN> {
    BytesN::<ML_DSA_65_PUBLIC_KEY_LEN>::from_array(env, &signer.verifying_key().encode().into())
}

fn sign_digest(
    env: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
    digest: &BytesN<32>,
    context: &[u8],
) -> BytesN<ML_DSA_65_SIGNATURE_LEN> {
    let signature = signer
        .sign_deterministic(digest.to_array().as_slice(), context)
        .unwrap();
    BytesN::<ML_DSA_65_SIGNATURE_LEN>::from_array(env, &signature.encode().into())
}

fn sign_val(
    env: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
    payload: &BytesN<32>,
    context: &[u8],
) -> Val {
    sign_digest(env, signer, payload, context).into_val(env)
}

fn create_guardian(env: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> Address {
    let pk = public_key_bytes(env, signer);
    env.register(PqGuardian, PqGuardianArgs::__constructor(&pk))
}

fn invalid_crypto_error() -> Error {
    Error::from_type_and_code(ScErrorType::Crypto, ScErrorCode::InvalidInput)
}

/// Helper mock account contract that invokes `PqGuardian::authorize_governance` on its own behalf.
#[contract]
pub struct MockCallerAccount;

#[contractimpl]
impl MockCallerAccount {
    pub fn call_authorize(
        env: Env,
        guardian: Address,
        action_hash: BytesN<32>,
        nonce: u64,
        expires_at: u64,
        signature: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> BytesN<32> {
        PqGuardianClient::new(&env, &guardian).authorize_governance(
            &env.current_contract_address(),
            &action_hash,
            &nonce,
            &expires_at,
            &signature,
        )
    }
}

#[test]
fn test_check_auth_valid_ml_dsa_65_signature() {
    let env = Env::default();
    let signer = generate_keypair(7);
    let guardian = create_guardian(&env, &signer);

    let payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &signer, &payload, GUARDIAN_CONTEXT),
            &vec![&env],
        ),
        Ok(())
    );
}

#[test]
fn test_check_auth_rejects_wrong_key_payload_and_context() {
    let env = Env::default();
    let signer = generate_keypair(1);
    let attacker = generate_keypair(2);
    let guardian = create_guardian(&env, &signer);

    let payload = BytesN::random(&env);
    let other_payload = BytesN::random(&env);

    // Wrong key
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &attacker, &payload, GUARDIAN_CONTEXT),
            &vec![&env],
        ),
        Err(Ok(invalid_crypto_error()))
    );

    // Wrong payload
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &signer, &other_payload, GUARDIAN_CONTEXT),
            &vec![&env],
        ),
        Err(Ok(invalid_crypto_error()))
    );

    // Empty / mismatched FIPS 204 domain-separation context
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &signer, &payload, b""),
            &vec![&env],
        ),
        Err(Ok(invalid_crypto_error()))
    );
}

#[test]
fn test_authorize_governance_succeeds_increments_nonce_and_emits_event() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);

    let signer = generate_keypair(10);
    let guardian = create_guardian(&env, &signer);
    let caller = env.register(MockCallerAccount, ());

    let guardian_client = PqGuardianClient::new(&env, &guardian);
    let caller_client = MockCallerAccountClient::new(&env, &caller);

    assert_eq!(guardian_client.get_nonce(&caller), 0);
    assert_eq!(
        guardian_client.get_context(),
        soroban_sdk::Bytes::from_slice(&env, GUARDIAN_CONTEXT)
    );

    let action_hash = BytesN::random(&env);
    let expires_at = 1_700_000_300;
    let digest = guardian_client.compute_governance_digest(&caller, &action_hash, &0, &expires_at);
    let sig = sign_digest(&env, &signer, &digest, GUARDIAN_CONTEXT);

    let returned = caller_client.call_authorize(&guardian, &action_hash, &0, &expires_at, &sig);
    assert!(!env.events().all().events().is_empty());
    assert_eq!(returned, digest);
    assert_eq!(guardian_client.get_nonce(&caller), 1);

    // Replaying the exact same signed action with nonce 0 must fail with InvalidNonce.
    let replay_res =
        caller_client.try_call_authorize(&guardian, &action_hash, &0, &expires_at, &sig);
    assert!(replay_res.is_err());
    assert_eq!(guardian_client.get_nonce(&caller), 1);
}

#[test]
fn test_authorize_governance_rejects_expired_and_tampered_signatures() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_500);

    let signer = generate_keypair(11);
    let guardian = create_guardian(&env, &signer);
    let caller = env.register(MockCallerAccount, ());

    let guardian_client = PqGuardianClient::new(&env, &guardian);
    let caller_client = MockCallerAccountClient::new(&env, &caller);

    // Expired signature
    let action_hash = BytesN::random(&env);
    let expired_at = 1_700_000_499;
    let digest = guardian_client.compute_governance_digest(&caller, &action_hash, &0, &expired_at);
    let sig = sign_digest(&env, &signer, &digest, GUARDIAN_CONTEXT);

    let res = caller_client.try_call_authorize(&guardian, &action_hash, &0, &expired_at, &sig);
    assert!(res.is_err());
    assert_eq!(guardian_client.get_nonce(&caller), 0);

    // Tampered signature byte must trap in host verification and leave nonce unchanged
    let valid_expiry = 1_700_000_900;
    let digest2 =
        guardian_client.compute_governance_digest(&caller, &action_hash, &0, &valid_expiry);
    let mut raw_sig = sign_digest(&env, &signer, &digest2, GUARDIAN_CONTEXT).to_array();
    raw_sig[42] ^= 0xFF;
    let tampered_sig = BytesN::from_array(&env, &raw_sig);

    let res2 =
        caller_client.try_call_authorize(&guardian, &action_hash, &0, &valid_expiry, &tampered_sig);
    assert!(res2.is_err());
    assert_eq!(guardian_client.get_nonce(&caller), 0);
}

#[test]
fn test_authorize_governance_blocks_unauthenticated_direct_caller() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);

    let signer = generate_keypair(12);
    let guardian = create_guardian(&env, &signer);
    let victim_account = Address::generate(&env);

    let guardian_client = PqGuardianClient::new(&env, &guardian);
    let action_hash = BytesN::random(&env);
    let expires_at = 1_700_000_600;
    let digest =
        guardian_client.compute_governance_digest(&victim_account, &action_hash, &0, &expires_at);
    let sig = sign_digest(&env, &signer, &digest, GUARDIAN_CONTEXT);

    // Calling authorize_governance directly without victim_account authorizing must fail
    // so an attacker cannot burn victim_account's nonce.
    let res = guardian_client.try_authorize_governance(
        &victim_account,
        &action_hash,
        &0,
        &expires_at,
        &sig,
    );
    assert!(res.is_err());
    assert_eq!(guardian_client.get_nonce(&victim_account), 0);
}

#[test]
fn test_rotate_guardian_key_revokes_old_and_activates_new() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);

    let old_signer = generate_keypair(20);
    let new_signer = generate_keypair(21);
    let guardian = create_guardian(&env, &old_signer);
    let guardian_client = PqGuardianClient::new(&env, &guardian);

    let new_pk = public_key_bytes(&env, &new_signer);
    let expires_at = 1_700_000_600;
    let digest = guardian_client.compute_rotate_guardian_digest(&new_pk, &0, &expires_at);
    let sig = sign_digest(&env, &old_signer, &digest, GUARDIAN_CONTEXT);

    guardian_client.rotate_guardian_key(&new_pk, &0, &expires_at, &sig);
    assert_eq!(guardian_client.get_public_key(), new_pk);
    assert_eq!(guardian_client.get_nonce(&guardian), 1);

    // Old key must no longer pass __check_auth; new key must pass.
    let payload = BytesN::random(&env);
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &old_signer, &payload, GUARDIAN_CONTEXT),
            &vec![&env],
        ),
        Err(Ok(invalid_crypto_error()))
    );
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(
            &guardian,
            &payload,
            sign_val(&env, &new_signer, &payload, GUARDIAN_CONTEXT),
            &vec![&env],
        ),
        Ok(())
    );

    // Replaying rotation with nonce 0 fails with InvalidNonce.
    let replay = guardian_client.try_rotate_guardian_key(&new_pk, &0, &expires_at, &sig);
    assert_eq!(replay, Err(Ok(GuardianError::InvalidNonce)));
}

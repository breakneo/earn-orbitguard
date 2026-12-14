#![cfg(test)]
extern crate std;

use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use pq_guardian::{
    PqGuardian, PqGuardianArgs, PqGuardianClient, GUARDIAN_CONTEXT, ML_DSA_65_PUBLIC_KEY_LEN,
};
use proptest::prelude::*;
use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    symbol_short,
    testutils::{Address as _, BytesN as _, Events, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
        HashIdPreimageSorobanAuthorizationWithAddress, Int128Parts, InvokeContractArgs, Limits,
        ScAddress, ScErrorCode, ScErrorType, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, StringM, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, MuxedAddress, Symbol, TryFromVal, Val, Vec,
};

use crate::{
    AccountError, AccountSignature, OrbitGuardAccount, OrbitGuardAccountArgs,
    OrbitGuardAccountClient, DAILY_WINDOW_SECONDS, ML_DSA_65_SIGNATURE_LEN,
};

// -----------------------------------------------------------------------------
// Cryptographic Helpers (Deterministic Test Keys)
// -----------------------------------------------------------------------------

fn ml_dsa_keypair(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn ml_dsa_pubkey(
    env: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
) -> BytesN<ML_DSA_65_PUBLIC_KEY_LEN> {
    BytesN::<ML_DSA_65_PUBLIC_KEY_LEN>::from_array(env, &signer.verifying_key().encode().into())
}

fn ml_dsa_sign(
    env: &Env,
    signer: &ExpandedSigningKey<MlDsa65>,
    digest: &BytesN<32>,
    context: &[u8],
) -> BytesN<ML_DSA_65_SIGNATURE_LEN> {
    let sig = signer
        .sign_deterministic(digest.to_array().as_slice(), context)
        .unwrap();
    BytesN::<ML_DSA_65_SIGNATURE_LEN>::from_array(env, &sig.encode().into())
}

fn ed25519_keypair(seed: u8) -> EdSigningKey {
    EdSigningKey::from_bytes(&[seed; 32])
}

fn ed25519_pubkey(env: &Env, signer: &EdSigningKey) -> BytesN<32> {
    BytesN::from_array(env, &signer.verifying_key().to_bytes())
}

fn sign_agent(env: &Env, signer: &EdSigningKey, payload: &BytesN<32>) -> Val {
    let sig_bytes = signer.sign(payload.to_array().as_slice()).to_bytes();
    AccountSignature::Agent(BytesN::from_array(env, &sig_bytes)).into_val(env)
}

fn token_transfer_ctx(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Context {
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args: (from.clone(), to.clone(), amount).into_val(env),
    })
}

fn token_approve_ctx(
    env: &Env,
    token: &Address,
    from: &Address,
    spender: &Address,
    amount: i128,
    expiration_ledger: u32,
) -> Context {
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("approve"),
        args: (from.clone(), spender.clone(), amount, expiration_ledger).into_val(env),
    })
}

fn mpp_settle_ctx(
    env: &Env,
    settlement_contract: &Address,
    from: &Address,
    merchant: &Address,
    amount: i128,
) -> Context {
    Context::Contract(ContractContext {
        contract: settlement_contract.clone(),
        fn_name: symbol_short!("settle"),
        args: (from.clone(), merchant.clone(), amount).into_val(env),
    })
}

fn i128_scval(amount: i128) -> ScVal {
    ScVal::I128(Int128Parts {
        hi: (amount >> 64) as i64,
        lo: amount as u64,
    })
}

fn to_scval<T: IntoVal<Env, Val>>(env: &Env, value: T) -> ScVal {
    let val: Val = value.into_val(env);
    ScVal::try_from_val(env, &val).unwrap()
}

fn auth_entry_payload(
    env: &Env,
    nonce: i64,
    signature_expiration_ledger: u32,
    invocation: &SorobanAuthorizedInvocation,
) -> BytesN<32> {
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: XdrHash(env.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger,
        invocation: invocation.clone(),
    });
    let xdr_bytes = preimage.to_xdr(Limits::none()).unwrap();
    env.crypto()
        .sha256(&Bytes::from_slice(env, &xdr_bytes))
        .into()
}

/// CAP-71 / Protocol 30 address-bound authorization payload preimage used for
/// `SorobanCredentials::AddressV2` and `SorobanCredentials::AddressWithDelegates`.
fn auth_entry_payload_with_address(
    env: &Env,
    address: &ScAddress,
    nonce: i64,
    signature_expiration_ledger: u32,
    invocation: &SorobanAuthorizedInvocation,
) -> BytesN<32> {
    let preimage = HashIdPreimage::SorobanAuthorizationWithAddress(
        HashIdPreimageSorobanAuthorizationWithAddress {
            network_id: XdrHash(env.ledger().network_id().to_array()),
            address: address.clone(),
            nonce,
            signature_expiration_ledger,
            invocation: invocation.clone(),
        },
    );
    let xdr_bytes = preimage.to_xdr(Limits::none()).unwrap();
    env.crypto()
        .sha256(&Bytes::from_slice(env, &xdr_bytes))
        .into()
}

fn assert_diagnostic_contract_error(env: &Env, expected: AccountError) {
    let needle = std::format!("Error(Contract, #{})", expected as u32);
    let found = env
        .host()
        .get_diagnostic_events()
        .unwrap()
        .0
        .iter()
        .any(|event| std::format!("{event}").contains(&needle));
    assert!(found, "expected diagnostic event containing {needle}");
}

struct TestFixture {
    env: Env,
    guardian_signer: ExpandedSigningKey<MlDsa65>,
    agent_signer: EdSigningKey,
    guardian: Address,
    account: Address,
    token: Address,
    merchant: Address,
}

impl TestFixture {
    fn new(daily_limit: i128, max_per_tx: i128) -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(1_700_000_000);
        env.ledger().set_sequence_number(100);

        let guardian_signer = ml_dsa_keypair(1);
        let agent_signer = ed25519_keypair(2);

        let guardian_pk = ml_dsa_pubkey(&env, &guardian_signer);
        let guardian = env.register(PqGuardian, PqGuardianArgs::__constructor(&guardian_pk));

        let token_admin = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(token_admin)
            .address();
        let merchant = Address::generate(&env);
        let agent_pk = ed25519_pubkey(&env, &agent_signer);

        let account = env.register(
            OrbitGuardAccount,
            OrbitGuardAccountArgs::__constructor(
                &guardian,
                &agent_pk,
                &Some(token.clone()),
                &daily_limit,
                &max_per_tx,
                &vec![&env, merchant.clone()],
            ),
        );

        Self {
            env,
            guardian_signer,
            agent_signer,
            guardian,
            account,
            token,
            merchant,
        }
    }

    fn client(&self) -> OrbitGuardAccountClient<'_> {
        OrbitGuardAccountClient::new(&self.env, &self.account)
    }
}

/// Simple CAP-71 delegate signer contract used to test policy-constrained delegated agents.
#[contract]
pub struct DelegateAgentMock;

#[contractimpl]
impl CustomAccountInterface for DelegateAgentMock {
    type Signature = ();
    type Error = AccountError;

    fn __check_auth(
        _env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        _auth_contexts: Vec<Context>,
    ) -> Result<(), AccountError> {
        Ok(())
    }
}

/// Simple MPP settlement contract requiring the smart account's authorization.
#[contract]
pub struct MockMppSettlement;

#[contractimpl]
impl MockMppSettlement {
    pub fn settle(from: Address, _merchant: Address, _amount: i128) {
        from.require_auth();
    }
}

// -----------------------------------------------------------------------------
// Unit & Integration Tests
// -----------------------------------------------------------------------------

#[test]
fn test_allowlisted_within_budget_transfer_passes_and_updates_spend_state() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();

    let cfg = client.get_config();
    assert_eq!(cfg.guardian, fx.guardian);
    assert!(!cfg.frozen);
    assert!(client.is_allowlisted(&fx.merchant));
    assert_eq!(client.get_allowlist(), vec![&fx.env, fx.merchant.clone()]);
    assert_eq!(client.get_nonce(), 0);

    let payload = BytesN::random(&fx.env);
    let ctx = token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 250_000);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![&fx.env, ctx],
        )
        .unwrap();
    assert!(!fx.env.events().all().events().is_empty());

    let state = client.get_spend_state();
    assert_eq!(state.window_spent, 250_000);
    assert_eq!(state.remaining_daily, 750_000);
    assert_eq!(state.total_spent, 250_000);
    assert_eq!(state.tx_count, 1);
    assert_eq!(state.last_spend_ts, 1_700_000_000);
    assert_eq!(state.window_resets_at, 1_700_000_000 + DAILY_WINDOW_SECONDS);
}

#[test]
fn test_real_sac_token_transfer_end_to_end_with_ed25519_auth() {
    let env = Env::default();
    env.ledger().set_timestamp(1_700_000_000);
    env.ledger().set_sequence_number(50);

    let guardian_signer = ml_dsa_keypair(9);
    let agent_signer = ed25519_keypair(10);
    let guardian = env.register(
        PqGuardian,
        PqGuardianArgs::__constructor(&ml_dsa_pubkey(&env, &guardian_signer)),
    );

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token = sac.address();
    let merchant = Address::generate(&env);

    let account = env.register(
        OrbitGuardAccount,
        OrbitGuardAccountArgs::__constructor(
            &guardian,
            &ed25519_pubkey(&env, &agent_signer),
            &Some(token.clone()),
            &500_000_i128,
            &200_000_i128,
            &vec![&env, merchant.clone()],
        ),
    );

    // Mint 1,000,000 units into the smart account (mocking only the token admin mint).
    env.mock_all_auths();
    StellarAssetClient::new(&env, &token).mint(&account, &1_000_000);

    // Build a real SorobanAuthorizationEntry signed by the AI Agent Ed25519 key.
    let account_sc: ScAddress = account.clone().into();
    let merchant_sc: ScAddress = merchant.clone().into();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: token.clone().into(),
            function_name: StringM::try_from("transfer").unwrap().into(),
            args: std::vec![
                ScVal::Address(account_sc.clone()),
                ScVal::Address(merchant_sc),
                i128_scval(150_000),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let nonce = 42_i64;
    let expiration_ledger = 200_u32;
    let payload = auth_entry_payload(&env, nonce, expiration_ledger, &invocation);
    let sig_bytes = agent_signer.sign(payload.to_array().as_slice()).to_bytes();
    let sig_scval = to_scval(
        &env,
        AccountSignature::Agent(BytesN::from_array(&env, &sig_bytes)),
    );

    env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: account_sc,
            nonce,
            signature_expiration_ledger: expiration_ledger,
            signature: sig_scval,
        }),
        root_invocation: invocation,
    }]);

    // Execute real SAC transfer!
    let token_client = TokenClient::new(&env, &token);
    token_client.transfer(&account, &merchant, &150_000);

    assert_eq!(token_client.balance(&account), 850_000);
    assert_eq!(token_client.balance(&merchant), 150_000);

    let spend = OrbitGuardAccountClient::new(&env, &account).get_spend_state();
    assert_eq!(spend.window_spent, 150_000);
    assert_eq!(spend.remaining_daily, 350_000);
    assert_eq!(spend.tx_count, 1);
}

#[test]
fn test_over_per_tx_cap_and_batched_per_tx_bypass_rejected() {
    let fx = TestFixture::new(1_000_000, 200_000);
    let payload = BytesN::random(&fx.env);

    // Single transfer > max_per_tx
    let err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 200_001),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, AccountError::ExceedsPerTxLimit);

    // Batched transfers each <= max_per_tx, but total in one tx > max_per_tx
    let batch_err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 150_000),
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 100_000),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(batch_err, AccountError::ExceedsPerTxLimit);
    assert_eq!(fx.client().get_spend_state().window_spent, 0);
}

#[test]
fn test_cumulative_daily_cap_and_24h_window_rollover() {
    let fx = TestFixture::new(500_000, 300_000);
    let client = fx.client();

    // Spend 1: 300,000 at t0
    let p1 = BytesN::random(&fx.env);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p1,
            sign_agent(&fx.env, &fx.agent_signer, &p1),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 300_000),
            ],
        )
        .unwrap();

    // Spend 2 at IDENTICAL whole-second timestamp (CAP-88 consecutive ledger same second): 200,000 -> hits 500,000 exact
    let p2 = BytesN::random(&fx.env);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p2,
            sign_agent(&fx.env, &fx.agent_signer, &p2),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 200_000),
            ],
        )
        .unwrap();

    assert_eq!(client.get_spend_state().remaining_daily, 0);

    // Spend 3: even 1 unit rejected while still within 24h window (t0 + 86399)
    fx.env
        .ledger()
        .set_timestamp(1_700_000_000 + DAILY_WINDOW_SECONDS - 1);
    let p3 = BytesN::random(&fx.env);
    let err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p3,
            sign_agent(&fx.env, &fx.agent_signer, &p3),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 1),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, AccountError::ExceedsDailyLimit);

    // Advance to exact 24h boundary -> window rolls over!
    fx.env
        .ledger()
        .set_timestamp(1_700_000_000 + DAILY_WINDOW_SECONDS);
    let view_before = client.get_spend_state();
    assert_eq!(view_before.window_spent, 0);
    assert_eq!(view_before.remaining_daily, 500_000);

    let p4 = BytesN::random(&fx.env);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p4,
            sign_agent(&fx.env, &fx.agent_signer, &p4),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 250_000),
            ],
        )
        .unwrap();

    let view_after = client.get_spend_state();
    assert_eq!(view_after.window_spent, 250_000);
    assert_eq!(view_after.remaining_daily, 250_000);
    assert_eq!(view_after.total_spent, 750_000);
    assert_eq!(view_after.tx_count, 3);
}

#[test]
fn test_non_allowlisted_merchant_and_unauthorized_ops_rejected() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let rogue_merchant = Address::generate(&fx.env);
    let wrong_token = Address::generate(&fx.env);
    let payload = BytesN::random(&fx.env);

    // Non-allowlisted merchant
    let err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &rogue_merchant, 10_000),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, AccountError::MerchantNotAllowlisted);

    // Unauthorized token contract
    let err_tok = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &wrong_token, &fx.account, &fx.merchant, 10_000),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err_tok, AccountError::UnauthorizedToken);

    // Agent trying to mutate OrbitGuardAccount itself
    let self_ctx = Context::Contract(ContractContext {
        contract: fx.account.clone(),
        fn_name: Symbol::new(&fx.env, "set_frozen_via_auth"),
        args: (false,).into_val(&fx.env),
    });
    let err_self = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![&fx.env, self_ctx],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err_self, AccountError::AgentCannotMutateAccount);

    // Unauthorized function (`burn`)
    let burn_ctx = Context::Contract(ContractContext {
        contract: fx.token.clone(),
        fn_name: symbol_short!("burn"),
        args: (fx.account.clone(), 10_000_i128).into_val(&fx.env),
    });
    let err_burn = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![&fx.env, burn_ctx],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err_burn, AccountError::UnauthorizedOperation);

    // Negative / zero transfer amount
    for bad_amount in [-50_i128, 0_i128] {
        let err_amt = fx
            .env
            .try_invoke_contract_check_auth::<AccountError>(
                &fx.account,
                &payload,
                sign_agent(&fx.env, &fx.agent_signer, &payload),
                &vec![
                    &fx.env,
                    token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, bad_amount),
                ],
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err_amt, AccountError::InvalidAmount);
    }
}

#[test]
fn test_approve_mpp_settle_and_cap84_muxed_address_enforcement() {
    let fx = TestFixture::new(1_000_000, 400_000);
    let payload = BytesN::random(&fx.env);

    // 1) SEP-41 approve for MPP session allowance
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_approve_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 100_000, 500),
            ],
        )
        .unwrap();
    assert_eq!(fx.client().get_spend_state().window_spent, 100_000);

    // 2) Zero-amount approve revocation passes without consuming budget
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_approve_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 0, 500),
            ],
        )
        .unwrap();
    assert_eq!(fx.client().get_spend_state().window_spent, 100_000);

    // 3) MPP settlement call `settle(from, merchant, amount)`
    let settlement_router = Address::generate(&fx.env);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                mpp_settle_ctx(
                    &fx.env,
                    &settlement_router,
                    &fx.account,
                    &fx.merchant,
                    150_000,
                ),
            ],
        )
        .unwrap();
    assert_eq!(fx.client().get_spend_state().window_spent, 250_000);

    // 4) CAP-84 MuxedAddress recipient passes when base address is allowlisted
    let muxed_merchant = MuxedAddress::new(fx.merchant.clone(), 9_876_543_210_u64);
    let muxed_ctx = Context::Contract(ContractContext {
        contract: fx.token.clone(),
        fn_name: symbol_short!("transfer"),
        args: (fx.account.clone(), muxed_merchant, 50_000_i128).into_val(&fx.env),
    });
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![&fx.env, muxed_ctx],
        )
        .unwrap();
    assert_eq!(fx.client().get_spend_state().window_spent, 300_000);
}

#[test]
fn test_ml_dsa_65_emergency_freeze_and_unfreeze() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();
    let expires_at = 1_700_000_600;

    // Guardian signs emergency_freeze (nonce 0) with ML-DSA-65
    let freeze_digest = client.preview_freeze_digest(&true, &0, &expires_at);
    let freeze_sig = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &freeze_digest,
        GUARDIAN_CONTEXT,
    );
    client.emergency_freeze(&0, &expires_at, &freeze_sig);
    assert!(!fx.env.events().all().events().is_empty());

    assert!(client.get_config().frozen);
    assert_eq!(client.get_nonce(), 1);

    // Agent transfer must be immediately blocked while frozen
    let payload = BytesN::random(&fx.env);
    let err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 10_000),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, AccountError::AccountFrozen);

    // Guardian signs unfreeze (nonce 1) with ML-DSA-65
    let unfreeze_digest = client.preview_freeze_digest(&false, &1, &expires_at);
    let unfreeze_sig = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &unfreeze_digest,
        GUARDIAN_CONTEXT,
    );
    client.unfreeze(&1, &expires_at, &unfreeze_sig);
    assert!(!fx.env.events().all().events().is_empty());

    assert!(!client.get_config().frozen);
    assert_eq!(client.get_nonce(), 2);

    // Agent transfer succeeds again after unfreeze
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 10_000),
            ],
        )
        .unwrap();
}

#[test]
fn test_ml_dsa_65_invalid_tampered_replayed_and_expired_governance_rejected() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();
    let expires_at = 1_700_000_600;
    let freeze_digest = client.preview_freeze_digest(&true, &0, &expires_at);

    // 1) Wrong ML-DSA-65 signer key
    let attacker_pq = ml_dsa_keypair(99);
    let bad_key_sig = ml_dsa_sign(&fx.env, &attacker_pq, &freeze_digest, GUARDIAN_CONTEXT);
    assert!(client
        .try_emergency_freeze(&0, &expires_at, &bad_key_sig)
        .is_err());
    assert!(!client.get_config().frozen);

    // 2) Tampered signature byte
    let mut raw = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &freeze_digest,
        GUARDIAN_CONTEXT,
    )
    .to_array();
    raw[0] ^= 0x01;
    let tampered = BytesN::from_array(&fx.env, &raw);
    assert!(client
        .try_emergency_freeze(&0, &expires_at, &tampered)
        .is_err());
    assert!(!client.get_config().frozen);

    // 3) Wrong FIPS 204 domain-separation context
    let wrong_ctx_sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &freeze_digest, b"wrong-ctx");
    assert!(client
        .try_emergency_freeze(&0, &expires_at, &wrong_ctx_sig)
        .is_err());

    // 4) Expired signature
    let past_expiry = 1_699_999_999;
    let expired_digest = client.preview_freeze_digest(&true, &0, &past_expiry);
    let expired_sig = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &expired_digest,
        GUARDIAN_CONTEXT,
    );
    assert_eq!(
        client.try_emergency_freeze(&0, &past_expiry, &expired_sig),
        Err(Ok(AccountError::SignatureExpired))
    );

    // 5) Valid execution succeeds, then replay with nonce 0 fails with InvalidNonce
    let valid_sig = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &freeze_digest,
        GUARDIAN_CONTEXT,
    );
    client.emergency_freeze(&0, &expires_at, &valid_sig);
    assert_eq!(
        client.try_emergency_freeze(&0, &expires_at, &valid_sig),
        Err(Ok(AccountError::InvalidNonce))
    );
}

#[test]
fn test_ml_dsa_65_rotate_agent_key_revokes_old_and_authorizes_new() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();

    let new_agent = ed25519_keypair(77);
    let new_agent_pk = ed25519_pubkey(&fx.env, &new_agent);
    let expires_at = 1_700_000_600;

    let digest = client.preview_rotate_agent_digest(&new_agent_pk, &0, &expires_at);
    let sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &digest, GUARDIAN_CONTEXT);
    client.rotate_agent_key(&new_agent_pk, &0, &expires_at, &sig);
    assert!(!fx.env.events().all().events().is_empty());

    assert_eq!(client.get_config().agent_public_key, new_agent_pk);
    assert_eq!(client.get_nonce(), 1);

    let payload = BytesN::random(&fx.env);
    let ctx = token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 50_000);

    // Old compromised agent key must fail host ed25519_verify!
    let old_res = fx.env.try_invoke_contract_check_auth::<soroban_sdk::Error>(
        &fx.account,
        &payload,
        sign_agent(&fx.env, &fx.agent_signer, &payload),
        &vec![&fx.env, ctx.clone()],
    );
    assert_eq!(
        old_res,
        Err(Ok(soroban_sdk::Error::from_type_and_code(
            ScErrorType::Crypto,
            ScErrorCode::InvalidInput,
        )))
    );

    // New rotated agent key succeeds!
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &new_agent, &payload),
            &vec![&fx.env, ctx],
        )
        .unwrap();
}

#[test]
fn test_ml_dsa_65_update_policy_caps_and_allowlist() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();

    let new_merchant = Address::generate(&fx.env);
    let add = vec![&fx.env, new_merchant.clone()];
    let remove = vec![&fx.env, fx.merchant.clone()];
    let expires_at = 1_700_000_600;

    // Invalid policy (max_per_tx > daily_limit) rejected cleanly without consuming nonce
    let bad_digest =
        client.preview_update_policy_digest(&100, &200, &add, &remove, &0, &expires_at);
    let bad_sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &bad_digest, GUARDIAN_CONTEXT);
    assert_eq!(
        client.try_update_policy(&100, &200, &add, &remove, &0, &expires_at, &bad_sig),
        Err(Ok(AccountError::InvalidPolicy))
    );
    assert_eq!(client.get_nonce(), 0);

    // Valid policy update: lower daily_limit to 400_000, max_per_tx to 150_000, swap merchant
    let digest =
        client.preview_update_policy_digest(&400_000, &150_000, &add, &remove, &0, &expires_at);
    let sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &digest, GUARDIAN_CONTEXT);
    client.update_policy(&400_000, &150_000, &add, &remove, &0, &expires_at, &sig);
    assert!(!fx.env.events().all().events().is_empty());

    let policy = client.get_policy();
    assert_eq!(policy.daily_limit, 400_000);
    assert_eq!(policy.max_per_tx, 150_000);
    assert_eq!(policy.merchant_count, 1);
    assert!(!client.is_allowlisted(&fx.merchant));
    assert!(client.is_allowlisted(&new_merchant));

    let payload = BytesN::random(&fx.env);
    // Removed merchant now rejected
    let err_old = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 50_000),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err_old, AccountError::MerchantNotAllowlisted);

    // New merchant within new max_per_tx succeeds
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &payload,
            sign_agent(&fx.env, &fx.agent_signer, &payload),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &new_merchant, 150_000),
            ],
        )
        .unwrap();
}

#[test]
fn test_cap71_delegated_guardian_override_with_real_ml_dsa_65() {
    let fx = TestFixture::new(1_000_000, 300_000);
    let client = fx.client();

    let account_sc: ScAddress = fx.account.clone().into();
    let guardian_sc: ScAddress = fx.guardian.clone().into();

    // Invoke `set_frozen_via_auth(true)` authorized purely via CAP-71 AddressWithDelegates -> PqGuardian!
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: account_sc.clone(),
            function_name: StringM::try_from("set_frozen_via_auth").unwrap().into(),
            args: std::vec![ScVal::Bool(true)].try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    };

    let nonce = 7_i64;
    let expiration_ledger = 200_u32;
    let payload = auth_entry_payload_with_address(
        &fx.env,
        &account_sc,
        nonce,
        expiration_ledger,
        &invocation,
    );
    let guardian_sig = to_scval(
        &fx.env,
        ml_dsa_sign(&fx.env, &fx.guardian_signer, &payload, GUARDIAN_CONTEXT),
    );
    let acct_sig = to_scval(&fx.env, AccountSignature::Delegated);

    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc.clone(),
                    nonce,
                    signature_expiration_ledger: expiration_ledger,
                    signature: acct_sig.clone(),
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: guardian_sc.clone(),
                    signature: guardian_sig,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: invocation,
    }]);

    client.set_frozen_via_auth(&true);
    assert!(client.get_config().frozen);

    // Ensure Guardian nonce on PqGuardian remained untouched by CAP-71 native auth
    assert_eq!(
        PqGuardianClient::new(&fx.env, &fx.guardian).get_nonce(&fx.account),
        0
    );

    // While frozen, CAP-71 PQ Guardian can still execute an emergency SAC token recovery
    // sweep to a cold recovery address (not on merchant allowlist and exceeding daily_limit)!
    fx.env.mock_all_auths();
    StellarAssetClient::new(&fx.env, &fx.token).mint(&fx.account, &2_000_000);

    let cold_vault = Address::generate(&fx.env);
    let cold_vault_sc: ScAddress = cold_vault.clone().into();
    let sweep_invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: fx.token.clone().into(),
            function_name: StringM::try_from("transfer").unwrap().into(),
            args: std::vec![
                ScVal::Address(account_sc.clone()),
                ScVal::Address(cold_vault_sc),
                i128_scval(2_000_000),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let sweep_nonce = 8_i64;
    let sweep_payload = auth_entry_payload_with_address(
        &fx.env,
        &account_sc,
        sweep_nonce,
        expiration_ledger,
        &sweep_invocation,
    );
    let sweep_sig = to_scval(
        &fx.env,
        ml_dsa_sign(
            &fx.env,
            &fx.guardian_signer,
            &sweep_payload,
            GUARDIAN_CONTEXT,
        ),
    );
    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc,
                    nonce: sweep_nonce,
                    signature_expiration_ledger: expiration_ledger,
                    signature: acct_sig,
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: guardian_sc,
                    signature: sweep_sig,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: sweep_invocation,
    }]);

    let token_client = TokenClient::new(&fx.env, &fx.token);
    token_client.transfer(&fx.account, &cold_vault, &2_000_000);
    assert_eq!(token_client.balance(&fx.account), 0);
    assert_eq!(token_client.balance(&cold_vault), 2_000_000);
}

#[test]
fn test_lowering_daily_limit_below_current_spend_blocks_further_spend() {
    let fx = TestFixture::new(1_000_000, 500_000);
    let client = fx.client();

    let p1 = BytesN::random(&fx.env);
    fx.env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p1,
            sign_agent(&fx.env, &fx.agent_signer, &p1),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 400_000),
            ],
        )
        .unwrap();

    // Guardian lowers daily_limit to 200_000 mid-window (below 400_000 already spent)
    let expires_at = 1_700_000_600;
    let empty: Vec<Address> = Vec::new(&fx.env);
    let digest =
        client.preview_update_policy_digest(&200_000, &100_000, &empty, &empty, &0, &expires_at);
    let sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &digest, GUARDIAN_CONTEXT);
    client.update_policy(&200_000, &100_000, &empty, &empty, &0, &expires_at, &sig);

    let state = client.get_spend_state();
    assert_eq!(state.window_spent, 400_000);
    assert_eq!(state.remaining_daily, 0);

    // Any further spend in current window must be rejected cleanly without underflow
    let p2 = BytesN::random(&fx.env);
    let err = fx
        .env
        .try_invoke_contract_check_auth::<AccountError>(
            &fx.account,
            &p2,
            sign_agent(&fx.env, &fx.agent_signer, &p2),
            &vec![
                &fx.env,
                token_transfer_ctx(&fx.env, &fx.token, &fx.account, &fx.merchant, 1),
            ],
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, AccountError::ExceedsDailyLimit);
}

#[test]
fn test_real_sac_transfer_with_cap71_address_v2_credentials() {
    let fx = TestFixture::new(500_000, 200_000);
    fx.env.mock_all_auths();
    StellarAssetClient::new(&fx.env, &fx.token).mint(&fx.account, &500_000);

    let account_sc: ScAddress = fx.account.clone().into();
    let merchant_sc: ScAddress = fx.merchant.clone().into();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: fx.token.clone().into(),
            function_name: StringM::try_from("transfer").unwrap().into(),
            args: std::vec![
                ScVal::Address(account_sc.clone()),
                ScVal::Address(merchant_sc),
                i128_scval(125_000),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };

    let nonce = 101_i64;
    let expiration_ledger = 250_u32;
    let payload = auth_entry_payload_with_address(
        &fx.env,
        &account_sc,
        nonce,
        expiration_ledger,
        &invocation,
    );
    let sig_bytes = fx
        .agent_signer
        .sign(payload.to_array().as_slice())
        .to_bytes();
    let sig_scval = to_scval(
        &fx.env,
        AccountSignature::Agent(BytesN::from_array(&fx.env, &sig_bytes)),
    );

    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: account_sc,
            nonce,
            signature_expiration_ledger: expiration_ledger,
            signature: sig_scval,
        }),
        root_invocation: invocation,
    }]);

    let token_client = TokenClient::new(&fx.env, &fx.token);
    token_client.transfer(&fx.account, &fx.merchant, &125_000);
    assert_eq!(token_client.balance(&fx.merchant), 125_000);
    assert_eq!(fx.client().get_spend_state().window_spent, 125_000);
}

#[test]
fn test_cross_account_governance_signature_replay_rejected() {
    let fx = TestFixture::new(1_000_000, 300_000);
    // Register a second OrbitGuardAccount sharing the same PqGuardian
    let second_account = fx.env.register(
        OrbitGuardAccount,
        OrbitGuardAccountArgs::__constructor(
            &fx.guardian,
            &ed25519_pubkey(&fx.env, &fx.agent_signer),
            &Some(fx.token.clone()),
            &1_000_000_i128,
            &300_000_i128,
            &vec![&fx.env, fx.merchant.clone()],
        ),
    );
    let client_a = fx.client();
    let client_b = OrbitGuardAccountClient::new(&fx.env, &second_account);

    let expires_at = 1_700_000_600;
    let digest_for_a = client_a.preview_freeze_digest(&true, &0, &expires_at);
    let sig_for_a = ml_dsa_sign(
        &fx.env,
        &fx.guardian_signer,
        &digest_for_a,
        GUARDIAN_CONTEXT,
    );

    // Replaying Account A's ML-DSA-65 signature against Account B MUST fail!
    assert!(client_b
        .try_emergency_freeze(&0, &expires_at, &sig_for_a)
        .is_err());
    assert!(!client_b.get_config().frozen);
    assert_eq!(client_b.get_nonce(), 0);

    // Original signature still works cleanly for Account A
    client_a.emergency_freeze(&0, &expires_at, &sig_for_a);
    assert!(client_a.get_config().frozen);
    assert_eq!(client_a.get_nonce(), 1);
    assert_eq!(client_b.get_nonce(), 0);
}

#[test]
fn test_cap71_delegated_agent_enforces_policy_and_rejects_unknown_or_empty_delegates() {
    let fx = TestFixture::new(500_000, 200_000);
    let client = fx.client();

    let delegate_agent = fx.env.register(DelegateAgentMock, ());
    let stranger_delegate = fx.env.register(DelegateAgentMock, ());
    let settlement = fx.env.register(MockMppSettlement, ());

    // Register `delegate_agent` via ML-DSA-65 governance
    let expires_at = 1_700_000_600;
    let digest = client.preview_set_delegate_digest(&Some(delegate_agent.clone()), &0, &expires_at);
    let sig = ml_dsa_sign(&fx.env, &fx.guardian_signer, &digest, GUARDIAN_CONTEXT);
    client.set_delegate_agent(&Some(delegate_agent.clone()), &0, &expires_at, &sig);

    let account_sc: ScAddress = fx.account.clone().into();
    let merchant_sc: ScAddress = fx.merchant.clone().into();
    let delegate_sc: ScAddress = delegate_agent.clone().into();
    let stranger_sc: ScAddress = stranger_delegate.clone().into();
    let acct_sig = to_scval(&fx.env, AccountSignature::Delegated);

    let build_settle_invocation = |amt: i128| SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: settlement.clone().into(),
            function_name: StringM::try_from("settle").unwrap().into(),
            args: std::vec![
                ScVal::Address(account_sc.clone()),
                ScVal::Address(merchant_sc.clone()),
                i128_scval(amt),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };

    // 1) Registered delegate_agent within policy succeeds!
    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc.clone(),
                    nonce: 1,
                    signature_expiration_ledger: 200,
                    signature: acct_sig.clone(),
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: delegate_sc.clone(),
                    signature: ScVal::Void,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: build_settle_invocation(100_000),
    }]);
    MockMppSettlementClient::new(&fx.env, &settlement).settle(&fx.account, &fx.merchant, &100_000);
    assert_eq!(client.get_spend_state().window_spent, 100_000);

    // 2) Registered delegate_agent over max_per_tx fails with ExceedsPerTxLimit!
    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc.clone(),
                    nonce: 2,
                    signature_expiration_ledger: 200,
                    signature: acct_sig.clone(),
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: delegate_sc,
                    signature: ScVal::Void,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: build_settle_invocation(250_000),
    }]);
    let over_res = MockMppSettlementClient::new(&fx.env, &settlement).try_settle(
        &fx.account,
        &fx.merchant,
        &250_000,
    );
    assert!(over_res.is_err());
    assert_diagnostic_contract_error(&fx.env, AccountError::ExceedsPerTxLimit);

    // 3) Unregistered stranger delegate fails with UnknownDelegate!
    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc.clone(),
                    nonce: 3,
                    signature_expiration_ledger: 200,
                    signature: acct_sig.clone(),
                },
                delegates: std::vec![SorobanDelegateSignature {
                    address: stranger_sc,
                    signature: ScVal::Void,
                    nested_delegates: VecM::default(),
                }]
                .try_into()
                .unwrap(),
            },
        ),
        root_invocation: build_settle_invocation(10_000),
    }]);
    let stranger_res = MockMppSettlementClient::new(&fx.env, &settlement).try_settle(
        &fx.account,
        &fx.merchant,
        &10_000,
    );
    assert!(stranger_res.is_err());
    assert_diagnostic_contract_error(&fx.env, AccountError::UnknownDelegate);

    // 4) Empty delegate list fails with InsufficientDelegates!
    fx.env.set_auths(&[SorobanAuthorizationEntry {
        credentials: SorobanCredentials::AddressWithDelegates(
            SorobanAddressCredentialsWithDelegates {
                address_credentials: SorobanAddressCredentials {
                    address: account_sc.clone(),
                    nonce: 4,
                    signature_expiration_ledger: 200,
                    signature: acct_sig,
                },
                delegates: VecM::default(),
            },
        ),
        root_invocation: build_settle_invocation(10_000),
    }]);
    let empty_res = MockMppSettlementClient::new(&fx.env, &settlement).try_settle(
        &fx.account,
        &fx.merchant,
        &10_000,
    );
    assert!(empty_res.is_err());
    assert_diagnostic_contract_error(&fx.env, AccountError::InsufficientDelegates);
}

// -----------------------------------------------------------------------------
// Property / Invariant Tests (Budget Cap & Overflow Safety)
// -----------------------------------------------------------------------------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    #[test]
    fn prop_budget_cap_and_overflow_safety_across_arbitrary_spend_sequences(
        daily_limit in 1_i128..=10_000_000_i128,
        per_tx_ratio in 1_u32..=100_u32,
        ops in proptest::collection::vec(
            (
                prop_oneof![
                    Just(0_u64),                      // CAP-88 equal consecutive timestamp
                    1_u64..=40_000_u64,               // within 24h window
                    86_400_u64..=200_000_u64,         // window rollover
                ],
                prop_oneof![
                    -1000_i128..=0_i128,              // non-positive amounts
                    1_i128..=15_000_000_i128,         // normal & over-cap amounts
                    Just(i128::MAX),                  // overflow boundary
                ],
                any::<bool>(),                        // allowlisted merchant or not
            ),
            1..=20,
        ),
    ) {
        let max_per_tx = ((daily_limit * i128::from(per_tx_ratio)) / 100).max(1).min(daily_limit);
        let fx = TestFixture::new(daily_limit, max_per_tx);
        let rogue = Address::generate(&fx.env);
        let client = fx.client();

        let mut now: u64 = 1_700_000_000;
        let mut model_window_start: u64 = now;
        let mut model_window_spent: i128 = 0;
        let mut model_tx_count: u64 = 0;

        for (delta_ts, amount, allowlisted) in ops {
            now = now.saturating_add(delta_ts);
            fx.env.ledger().set_timestamp(now);

            let recipient = if allowlisted { &fx.merchant } else { &rogue };
            let payload = BytesN::random(&fx.env);
            let ctx = token_transfer_ctx(&fx.env, &fx.token, &fx.account, recipient, amount);

            let res = fx.env.try_invoke_contract_check_auth::<AccountError>(
                &fx.account,
                &payload,
                sign_agent(&fx.env, &fx.agent_signer, &payload),
                &vec![&fx.env, ctx],
            );

            let (eff_start, eff_spent) = if model_tx_count == 0
                || now.saturating_sub(model_window_start) >= DAILY_WINDOW_SECONDS
            {
                (now, 0_i128)
            } else {
                (model_window_start, model_window_spent)
            };

            let expected_ok = allowlisted
                && amount > 0
                && amount <= max_per_tx
                && eff_spent
                    .checked_add(amount)
                    .is_some_and(|next| next <= daily_limit);

            if expected_ok {
                prop_assert!(res.is_ok(), "expected spend to succeed, got {:?}", res);
                model_window_start = eff_start;
                model_window_spent = eff_spent + amount;
                model_tx_count += 1;
            } else {
                prop_assert!(res.is_err(), "expected spend to be rejected for amount={amount}, allowlisted={allowlisted}");
            }

            let state = client.get_spend_state();
            prop_assert!(state.window_spent >= 0);
            prop_assert!(state.window_spent <= daily_limit);
            prop_assert_eq!(state.remaining_daily, daily_limit - state.window_spent);
            prop_assert_eq!(state.tx_count, model_tx_count);
        }
    }
}

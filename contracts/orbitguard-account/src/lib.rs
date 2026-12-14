#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Error as SdkError, MuxedAddress, Symbol, TryFromVal, Val, Vec,
};

/// Rolling daily spend budget window in seconds (24 hours).
pub const DAILY_WINDOW_SECONDS: u64 = 86_400;

/// Maximum number of allowlisted merchants stored per smart account.
pub const MAX_MERCHANTS: u32 = 64;

/// Size in bytes of a FIPS 204 encoded ML-DSA-65 signature.
pub const ML_DSA_65_SIGNATURE_LEN: usize = 3309;

const ACTION_FREEZE_TAG: &[u8] = b"ORBITGUARD_ACTION_FREEZE_V1";
const ACTION_UNFREEZE_TAG: &[u8] = b"ORBITGUARD_ACTION_UNFREEZE_V1";
const ACTION_ROTATE_AGENT_TAG: &[u8] = b"ORBITGUARD_ACTION_ROTATE_AGENT_V1";
const ACTION_UPDATE_POLICY_TAG: &[u8] = b"ORBITGUARD_ACTION_UPDATE_POLICY_V1";
const ACTION_SET_DELEGATE_TAG: &[u8] = b"ORBITGUARD_ACTION_SET_DELEGATE_V1";

const TRANSFER_FN: Symbol = symbol_short!("transfer");
const APPROVE_FN: Symbol = symbol_short!("approve");
const PAY_FN: Symbol = symbol_short!("pay");
const SETTLE_FN: Symbol = symbol_short!("settle");

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_TTL_EXTEND_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const PERSISTENT_TTL_EXTEND_TO: u32 = 60 * DAY_IN_LEDGERS;

/// Typed client interface for the paired `PqGuardian` CAP-87 contract.
#[contractclient(name = "PqGuardianClient")]
pub trait PqGuardianInterface {
    fn authorize_governance(
        env: Env,
        account: Address,
        action_hash: BytesN<32>,
        nonce: u64,
        expires_at: u64,
        signature: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> BytesN<32>;

    fn get_nonce(env: Env, account: Address) -> u64;

    fn compute_governance_digest(
        env: Env,
        account: Address,
        action_hash: BytesN<32>,
        nonce: u64,
        expires_at: u64,
    ) -> BytesN<32>;
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    /// Smart account is frozen by the Post-Quantum Guardian; all agent spend is blocked.
    AccountFrozen = 1,
    /// Policy bounds are invalid (negative values or `max_per_tx > daily_limit`).
    InvalidPolicy = 2,
    /// Transfer or approval amount is invalid (e.g., negative or zero transfer).
    InvalidAmount = 3,
    /// Single-transaction spend exceeds `max_per_tx`.
    ExceedsPerTxLimit = 4,
    /// Cumulative 24h rolling window spend would exceed `daily_limit`.
    ExceedsDailyLimit = 5,
    /// Recipient / spender / merchant is not in the on-chain merchant allowlist.
    MerchantNotAllowlisted = 6,
    /// Operation is not permitted for the AI agent signer.
    UnauthorizedOperation = 7,
    /// AI agent signer is never permitted to authorize calls against this account contract.
    AgentCannotMutateAccount = 8,
    /// Token contract does not match the configured policy token.
    UnauthorizedToken = 9,
    /// CAP-71 delegated auth entry provided no delegated signers.
    InsufficientDelegates = 10,
    /// CAP-71 delegated auth entry attached an unregistered signer address.
    UnknownDelegate = 11,
    /// Checked arithmetic overflowed while updating policy spend counters.
    ArithmeticOverflow = 12,
    /// Merchant allowlist exceeded `MAX_MERCHANTS`.
    TooManyMerchants = 13,
    /// Guardian governance nonce did not match the expected monotonic nonce.
    InvalidNonce = 14,
    /// Guardian governance signature expired (`ledger_timestamp > expires_at`).
    SignatureExpired = 15,
    /// Paired `PqGuardian` rejected the governance authorization.
    GuardianRejected = 16,
    /// Token or settlement invocation arguments did not match expected ABI.
    MalformedAuthArgs = 17,
    /// Account storage has not been initialized.
    NotInitialized = 18,
}

/// Signature payload accepted by `OrbitGuardAccount::__check_auth`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AccountSignature {
    /// Autonomous AI Agent signing with its active Ed25519 key (strictly policy-constrained).
    Agent(BytesN<64>),
    /// CAP-71 delegated authorization forwarded to the registered `PqGuardian` (full override)
    /// or optional registered `delegate_agent` signer contract (policy-constrained).
    Delegated,
}

/// Static + governance-mutable account configuration.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountConfig {
    pub guardian: Address,
    pub agent_public_key: BytesN<32>,
    pub delegate_agent: Option<Address>,
    pub token: Option<Address>,
    pub frozen: bool,
}

/// Active on-chain spending policy enforced on AI agent payments.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendingPolicy {
    pub daily_limit: i128,
    pub max_per_tx: i128,
    pub window_seconds: u64,
    pub merchant_count: u32,
}

/// Persisted rolling 24h spending ledger state.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendState {
    pub window_start: u64,
    pub window_spent: i128,
    pub total_spent: i128,
    pub tx_count: u64,
    pub last_spend_ts: u64,
}

/// Read-only view of spending state evaluated at the current ledger timestamp.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendStateView {
    pub window_start: u64,
    pub window_spent: i128,
    pub remaining_daily: i128,
    pub total_spent: i128,
    pub tx_count: u64,
    pub last_spend_ts: u64,
    pub window_resets_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
enum DataKey {
    Config,
    Policy,
    SpendState,
    MerchantList,
    Merchant(Address),
}

#[contractevent(topics = ["ORBITGRD", "acct_init"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountInitializedEvent {
    pub guardian: Address,
    pub agent_public_key: BytesN<32>,
    pub daily_limit: i128,
    pub max_per_tx: i128,
    pub merchant_count: u32,
}

#[contractevent(topics = ["ORBITGRD", "spend_ok"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSpendApprovedEvent {
    pub tx_amount: i128,
    pub window_spent: i128,
    pub remaining_daily: i128,
    pub window_start: u64,
    pub tx_count: u64,
}

#[contractevent(topics = ["ORBITGRD", "freeze"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FreezeStateChangedEvent {
    pub frozen: bool,
    pub nonce: u64,
}

#[contractevent(topics = ["ORBITGRD", "key_rot"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentKeyRotatedEvent {
    pub old_agent_key: BytesN<32>,
    pub new_agent_key: BytesN<32>,
    pub nonce: u64,
}

#[contractevent(topics = ["ORBITGRD", "pol_upd"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdatedEvent {
    pub daily_limit: i128,
    pub max_per_tx: i128,
    pub added_count: u32,
    pub removed_count: u32,
    pub merchant_count: u32,
    pub nonce: u64,
}

#[contractevent(topics = ["ORBITGRD", "del_upd"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegateAgentUpdatedEvent {
    pub delegate_agent: Option<Address>,
    pub nonce: u64,
}

#[contract]
pub struct OrbitGuardAccount;

#[contractimpl]
impl OrbitGuardAccount {
    /// Atomically deploys and initializes the OrbitGuard Policy Smart Account.
    pub fn __constructor(
        env: Env,
        guardian: Address,
        agent_public_key: BytesN<32>,
        token: Option<Address>,
        daily_limit: i128,
        max_per_tx: i128,
        initial_merchants: Vec<Address>,
    ) -> Result<(), AccountError> {
        validate_policy_limits(daily_limit, max_per_tx)?;

        let mut merchant_list: Vec<Address> = Vec::new(&env);
        for merchant in initial_merchants.iter() {
            if !is_merchant_stored(&env, &merchant) {
                if merchant_list.len() >= MAX_MERCHANTS {
                    return Err(AccountError::TooManyMerchants);
                }
                set_merchant_stored(&env, &merchant);
                merchant_list.push_back(merchant);
            }
        }

        let config = AccountConfig {
            guardian: guardian.clone(),
            agent_public_key: agent_public_key.clone(),
            delegate_agent: None,
            token,
            frozen: false,
        };
        let policy = SpendingPolicy {
            daily_limit,
            max_per_tx,
            window_seconds: DAILY_WINDOW_SECONDS,
            merchant_count: merchant_list.len(),
        };
        let spend_state = SpendState {
            window_start: env.ledger().timestamp(),
            window_spent: 0,
            total_spent: 0,
            tx_count: 0,
            last_spend_ts: 0,
        };

        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::Policy, &policy);
        env.storage()
            .instance()
            .set(&DataKey::SpendState, &spend_state);
        env.storage()
            .instance()
            .set(&DataKey::MerchantList, &merchant_list);
        bump_instance_ttl(&env);

        AccountInitializedEvent {
            guardian,
            agent_public_key,
            daily_limit,
            max_per_tx,
            merchant_count: merchant_list.len(),
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Explicit Post-Quantum ML-DSA-65 Governance Entry Points (CAP-87)
    // -------------------------------------------------------------------------

    /// Immediately freezes the smart account, blocking all subsequent AI agent spend.
    /// Authorized by an ML-DSA-65 signature verified by the paired `PqGuardian`.
    pub fn emergency_freeze(
        env: Env,
        nonce: u64,
        expires_at: u64,
        guardian_sig: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), AccountError> {
        let mut config = load_config(&env)?;
        let action_hash = hash_freeze_action(&env, true);
        verify_guardian_governance(
            &env,
            &config.guardian,
            &action_hash,
            nonce,
            expires_at,
            guardian_sig,
        )?;

        config.frozen = true;
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        FreezeStateChangedEvent {
            frozen: true,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Restores normal policy-constrained AI agent operation after a freeze.
    /// Authorized by an ML-DSA-65 signature verified by the paired `PqGuardian`.
    pub fn unfreeze(
        env: Env,
        nonce: u64,
        expires_at: u64,
        guardian_sig: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), AccountError> {
        let mut config = load_config(&env)?;
        let action_hash = hash_freeze_action(&env, false);
        verify_guardian_governance(
            &env,
            &config.guardian,
            &action_hash,
            nonce,
            expires_at,
            guardian_sig,
        )?;

        config.frozen = false;
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        FreezeStateChangedEvent {
            frozen: false,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Immediately revokes the active Ed25519 agent key and activates `new_agent_public_key`.
    /// Authorized by an ML-DSA-65 signature verified by the paired `PqGuardian`.
    pub fn rotate_agent_key(
        env: Env,
        new_agent_public_key: BytesN<32>,
        nonce: u64,
        expires_at: u64,
        guardian_sig: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), AccountError> {
        let mut config = load_config(&env)?;
        let action_hash = hash_rotate_agent_action(&env, &new_agent_public_key);
        verify_guardian_governance(
            &env,
            &config.guardian,
            &action_hash,
            nonce,
            expires_at,
            guardian_sig,
        )?;

        let old_agent_key = config.agent_public_key.clone();
        config.agent_public_key = new_agent_public_key.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        AgentKeyRotatedEvent {
            old_agent_key,
            new_agent_key: new_agent_public_key,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Updates `daily_limit`, `max_per_tx`, and adds/removes merchants from the allowlist.
    /// Authorized by an ML-DSA-65 signature verified by the paired `PqGuardian`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_policy(
        env: Env,
        daily_limit: i128,
        max_per_tx: i128,
        add_merchants: Vec<Address>,
        remove_merchants: Vec<Address>,
        nonce: u64,
        expires_at: u64,
        guardian_sig: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), AccountError> {
        validate_policy_limits(daily_limit, max_per_tx)?;
        let config = load_config(&env)?;
        let action_hash = hash_update_policy_action(
            &env,
            daily_limit,
            max_per_tx,
            &add_merchants,
            &remove_merchants,
        );
        verify_guardian_governance(
            &env,
            &config.guardian,
            &action_hash,
            nonce,
            expires_at,
            guardian_sig,
        )?;

        let (added_count, removed_count, merchant_count) = apply_policy_update(
            &env,
            daily_limit,
            max_per_tx,
            &add_merchants,
            &remove_merchants,
        )?;
        bump_instance_ttl(&env);

        PolicyUpdatedEvent {
            daily_limit,
            max_per_tx,
            added_count,
            removed_count,
            merchant_count,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    /// Sets or clears an optional CAP-71 delegate signer contract constrained by the spending policy.
    /// Authorized by an ML-DSA-65 signature verified by the paired `PqGuardian`.
    pub fn set_delegate_agent(
        env: Env,
        delegate_agent: Option<Address>,
        nonce: u64,
        expires_at: u64,
        guardian_sig: BytesN<ML_DSA_65_SIGNATURE_LEN>,
    ) -> Result<(), AccountError> {
        let mut config = load_config(&env)?;
        let action_hash = hash_set_delegate_action(&env, &delegate_agent);
        verify_guardian_governance(
            &env,
            &config.guardian,
            &action_hash,
            nonce,
            expires_at,
            guardian_sig,
        )?;

        config.delegate_agent = delegate_agent.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        DelegateAgentUpdatedEvent {
            delegate_agent,
            nonce,
        }
        .publish(&env);

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Native CAP-71 Self-Auth Governance Entry Points
    // -------------------------------------------------------------------------

    /// Toggles freeze state via native Soroban `require_auth` (only passes when
    /// `OrbitGuardAccount` delegates auth to `PqGuardian` via CAP-71).
    pub fn set_frozen_via_auth(env: Env, frozen: bool) -> Result<(), AccountError> {
        env.current_contract_address().require_auth();
        let mut config = load_config(&env)?;
        config.frozen = frozen;
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        let nonce = PqGuardianClient::new(&env, &config.guardian)
            .get_nonce(&env.current_contract_address());
        FreezeStateChangedEvent { frozen, nonce }.publish(&env);
        Ok(())
    }

    /// Rotates the Ed25519 agent key via native Soroban `require_auth` (CAP-71 Guardian only).
    pub fn rotate_agent_key_via_auth(
        env: Env,
        new_agent_public_key: BytesN<32>,
    ) -> Result<(), AccountError> {
        env.current_contract_address().require_auth();
        let mut config = load_config(&env)?;
        let old_agent_key = config.agent_public_key.clone();
        config.agent_public_key = new_agent_public_key.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance_ttl(&env);

        let nonce = PqGuardianClient::new(&env, &config.guardian)
            .get_nonce(&env.current_contract_address());
        AgentKeyRotatedEvent {
            old_agent_key,
            new_agent_key: new_agent_public_key,
            nonce,
        }
        .publish(&env);
        Ok(())
    }

    /// Updates policy via native Soroban `require_auth` (CAP-71 Guardian only).
    pub fn update_policy_via_auth(
        env: Env,
        daily_limit: i128,
        max_per_tx: i128,
        add_merchants: Vec<Address>,
        remove_merchants: Vec<Address>,
    ) -> Result<(), AccountError> {
        env.current_contract_address().require_auth();
        validate_policy_limits(daily_limit, max_per_tx)?;
        let config = load_config(&env)?;
        let (added_count, removed_count, merchant_count) = apply_policy_update(
            &env,
            daily_limit,
            max_per_tx,
            &add_merchants,
            &remove_merchants,
        )?;
        bump_instance_ttl(&env);

        let nonce = PqGuardianClient::new(&env, &config.guardian)
            .get_nonce(&env.current_contract_address());
        PolicyUpdatedEvent {
            daily_limit,
            max_per_tx,
            added_count,
            removed_count,
            merchant_count,
            nonce,
        }
        .publish(&env);
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Read-Only View & Digest Helper Functions
    // -------------------------------------------------------------------------

    /// Returns the smart account configuration (guardian, active agent key, delegate, token, freeze flag).
    pub fn get_config(env: Env) -> Result<AccountConfig, AccountError> {
        load_config(&env)
    }

    /// Returns the active spending policy (daily limit, per-tx cap, 24h window length, allowlist count).
    pub fn get_policy(env: Env) -> Result<SpendingPolicy, AccountError> {
        load_policy(&env)
    }

    /// Returns the current spending state evaluated at `env.ledger().timestamp()`,
    /// accounting for automatic 24h rolling window rollover.
    pub fn get_spend_state(env: Env) -> Result<SpendStateView, AccountError> {
        let policy = load_policy(&env)?;
        let state = load_spend_state(&env)?;
        let now = env.ledger().timestamp();

        let (effective_start, effective_spent) = effective_window(&state, &policy, now);
        let remaining_daily = policy.daily_limit.saturating_sub(effective_spent).max(0);
        let window_resets_at = effective_start.saturating_add(policy.window_seconds);

        Ok(SpendStateView {
            window_start: effective_start,
            window_spent: effective_spent,
            remaining_daily,
            total_spent: state.total_spent,
            tx_count: state.tx_count,
            last_spend_ts: state.last_spend_ts,
            window_resets_at,
        })
    }

    /// Returns `true` if `merchant` is currently on the on-chain allowlist.
    pub fn is_allowlisted(env: Env, merchant: Address) -> bool {
        is_merchant_stored(&env, &merchant)
    }

    /// Returns all currently allowlisted merchant addresses for UI inspection.
    pub fn get_allowlist(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::MerchantList)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Returns the next expected ML-DSA-65 governance nonce for this smart account.
    pub fn get_nonce(env: Env) -> Result<u64, AccountError> {
        let config = load_config(&env)?;
        Ok(
            PqGuardianClient::new(&env, &config.guardian)
                .get_nonce(&env.current_contract_address()),
        )
    }

    /// Returns the canonical 32-byte digest for `emergency_freeze` (`freeze = true`)
    /// or `unfreeze` (`freeze = false`).
    pub fn preview_freeze_digest(
        env: Env,
        freeze: bool,
        nonce: u64,
        expires_at: u64,
    ) -> Result<BytesN<32>, AccountError> {
        let config = load_config(&env)?;
        let action_hash = hash_freeze_action(&env, freeze);
        Ok(
            PqGuardianClient::new(&env, &config.guardian).compute_governance_digest(
                &env.current_contract_address(),
                &action_hash,
                &nonce,
                &expires_at,
            ),
        )
    }

    /// Returns the canonical 32-byte digest for `rotate_agent_key`.
    pub fn preview_rotate_agent_digest(
        env: Env,
        new_agent_public_key: BytesN<32>,
        nonce: u64,
        expires_at: u64,
    ) -> Result<BytesN<32>, AccountError> {
        let config = load_config(&env)?;
        let action_hash = hash_rotate_agent_action(&env, &new_agent_public_key);
        Ok(
            PqGuardianClient::new(&env, &config.guardian).compute_governance_digest(
                &env.current_contract_address(),
                &action_hash,
                &nonce,
                &expires_at,
            ),
        )
    }

    /// Returns the canonical 32-byte digest for `update_policy`.
    pub fn preview_update_policy_digest(
        env: Env,
        daily_limit: i128,
        max_per_tx: i128,
        add_merchants: Vec<Address>,
        remove_merchants: Vec<Address>,
        nonce: u64,
        expires_at: u64,
    ) -> Result<BytesN<32>, AccountError> {
        let config = load_config(&env)?;
        let action_hash = hash_update_policy_action(
            &env,
            daily_limit,
            max_per_tx,
            &add_merchants,
            &remove_merchants,
        );
        Ok(
            PqGuardianClient::new(&env, &config.guardian).compute_governance_digest(
                &env.current_contract_address(),
                &action_hash,
                &nonce,
                &expires_at,
            ),
        )
    }

    /// Returns the canonical 32-byte digest for `set_delegate_agent`.
    pub fn preview_set_delegate_digest(
        env: Env,
        delegate_agent: Option<Address>,
        nonce: u64,
        expires_at: u64,
    ) -> Result<BytesN<32>, AccountError> {
        let config = load_config(&env)?;
        let action_hash = hash_set_delegate_action(&env, &delegate_agent);
        Ok(
            PqGuardianClient::new(&env, &config.guardian).compute_governance_digest(
                &env.current_contract_address(),
                &action_hash,
                &nonce,
                &expires_at,
            ),
        )
    }
}

#[contractimpl]
impl CustomAccountInterface for OrbitGuardAccount {
    type Signature = AccountSignature;
    type Error = AccountError;

    /// Soroban Custom Account entry point invoked automatically by the host on `require_auth`.
    ///
    /// - `AccountSignature::Agent(sig)`: verifies Ed25519 signature against `agent_public_key`,
    ///   then enforces freeze status, allowlist, per-transaction cap, and 24h rolling daily cap.
    /// - `AccountSignature::Delegated`: CAP-71 delegation to either `PqGuardian` (full ML-DSA-65
    ///   governance override) or the optional `delegate_agent` contract (policy-constrained).
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        let config = load_config(&env)?;

        match signature {
            AccountSignature::Agent(ed25519_sig) => {
                env.crypto().ed25519_verify(
                    &config.agent_public_key,
                    &signature_payload.into(),
                    &ed25519_sig,
                );
                enforce_agent_policy(&env, &config, &auth_contexts)
            }
            AccountSignature::Delegated => {
                let delegates = env.custom_account().get_delegated_signers();
                if delegates.is_empty() {
                    return Err(AccountError::InsufficientDelegates);
                }

                let mut guardian_present = false;
                for delegate in delegates.iter() {
                    if delegate == config.guardian {
                        guardian_present = true;
                    } else if config.delegate_agent.as_ref() == Some(&delegate) {
                        // Registered policy-constrained delegate signer contract.
                    } else {
                        return Err(AccountError::UnknownDelegate);
                    }
                }

                // Forward auth to every validated delegate via CAP-71.
                for delegate in delegates.iter() {
                    env.custom_account().delegate_auth(&delegate);
                }

                if guardian_present {
                    // Post-Quantum ML-DSA-65 Guardian approved via CAP-71 + CAP-87:
                    // full governance & recovery authority without agent caps.
                    Ok(())
                } else {
                    // Delegated agent contract remains strictly bound by spending policy.
                    enforce_agent_policy(&env, &config, &auth_contexts)
                }
            }
        }
    }
}

fn enforce_agent_policy(
    env: &Env,
    config: &AccountConfig,
    auth_contexts: &Vec<Context>,
) -> Result<(), AccountError> {
    if config.frozen {
        return Err(AccountError::AccountFrozen);
    }

    if auth_contexts.is_empty() {
        return Err(AccountError::UnauthorizedOperation);
    }

    let curr_contract = env.current_contract_address();
    let policy = load_policy(env)?;
    let mut tx_total: i128 = 0;

    for context in auth_contexts.iter() {
        let contract_ctx = match context {
            Context::Contract(c) => c,
            Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                return Err(AccountError::UnauthorizedOperation);
            }
        };

        if contract_ctx.contract == curr_contract {
            return Err(AccountError::AgentCannotMutateAccount);
        }

        let amount = if contract_ctx.fn_name == TRANSFER_FN {
            check_policy_token(config, &contract_ctx.contract)?;
            parse_and_check_payment_args(env, &curr_contract, &contract_ctx.args, 3, false)?
        } else if contract_ctx.fn_name == APPROVE_FN {
            check_policy_token(config, &contract_ctx.contract)?;
            // Standard SAC/SEP-41 approve(from, spender, amount, expiration_ledger);
            // amount == 0 is allowed for revoking an existing allowance to an allowlisted spender.
            parse_and_check_payment_args(env, &curr_contract, &contract_ctx.args, 4, true)?
        } else if contract_ctx.fn_name == PAY_FN || contract_ctx.fn_name == SETTLE_FN {
            // MPP / x402 settlement contract call: pay/settle(from, merchant, amount, ...)
            parse_and_check_payment_args(env, &curr_contract, &contract_ctx.args, 3, false)?
        } else {
            return Err(AccountError::UnauthorizedOperation);
        };

        tx_total = tx_total
            .checked_add(amount)
            .ok_or(AccountError::ArithmeticOverflow)?;
    }

    if tx_total > policy.max_per_tx {
        return Err(AccountError::ExceedsPerTxLimit);
    }

    if tx_total == 0 {
        // Allowance revocation (approve with amount 0) does not consume budget.
        return Ok(());
    }

    let mut state = load_spend_state(env)?;
    let now = env.ledger().timestamp();
    let (effective_start, effective_spent) = effective_window(&state, &policy, now);

    let new_window_spent = effective_spent
        .checked_add(tx_total)
        .ok_or(AccountError::ArithmeticOverflow)?;
    if new_window_spent > policy.daily_limit {
        return Err(AccountError::ExceedsDailyLimit);
    }

    let new_total_spent = state
        .total_spent
        .checked_add(tx_total)
        .ok_or(AccountError::ArithmeticOverflow)?;
    let new_tx_count = state
        .tx_count
        .checked_add(1)
        .ok_or(AccountError::ArithmeticOverflow)?;

    state.window_start = effective_start;
    state.window_spent = new_window_spent;
    state.total_spent = new_total_spent;
    state.tx_count = new_tx_count;
    state.last_spend_ts = now;

    env.storage().instance().set(&DataKey::SpendState, &state);
    bump_instance_ttl(env);

    let remaining_daily = policy.daily_limit.saturating_sub(new_window_spent).max(0);
    AgentSpendApprovedEvent {
        tx_amount: tx_total,
        window_spent: new_window_spent,
        remaining_daily,
        window_start: effective_start,
        tx_count: new_tx_count,
    }
    .publish(env);

    Ok(())
}

fn check_policy_token(config: &AccountConfig, contract: &Address) -> Result<(), AccountError> {
    if let Some(ref allowed_token) = config.token {
        if contract != allowed_token {
            return Err(AccountError::UnauthorizedToken);
        }
    }
    Ok(())
}

fn parse_and_check_payment_args(
    env: &Env,
    curr_contract: &Address,
    args: &Vec<Val>,
    min_len: u32,
    allow_zero: bool,
) -> Result<i128, AccountError> {
    if args.len() < min_len {
        return Err(AccountError::MalformedAuthArgs);
    }

    let from_val = args.get(0).ok_or(AccountError::MalformedAuthArgs)?;
    let from =
        Address::try_from_val(env, &from_val).map_err(|_| AccountError::MalformedAuthArgs)?;
    if &from != curr_contract {
        return Err(AccountError::UnauthorizedOperation);
    }

    let recipient_val = args.get(1).ok_or(AccountError::MalformedAuthArgs)?;
    let recipient = extract_recipient_address(env, &recipient_val)?;
    if !is_merchant_stored(env, &recipient) {
        return Err(AccountError::MerchantNotAllowlisted);
    }

    let amount_val = args.get(2).ok_or(AccountError::MalformedAuthArgs)?;
    let amount =
        i128::try_from_val(env, &amount_val).map_err(|_| AccountError::MalformedAuthArgs)?;

    if allow_zero {
        if amount < 0 {
            return Err(AccountError::InvalidAmount);
        }
    } else if amount <= 0 {
        return Err(AccountError::InvalidAmount);
    }

    Ok(amount)
}

/// Extracts the underlying `Address` from either a plain `Address` (`G`/`C`) or a
/// Protocol 30 CAP-84 `MuxedAddress` (`M`/`W`) argument.
fn extract_recipient_address(env: &Env, val: &Val) -> Result<Address, AccountError> {
    if let Ok(addr) = Address::try_from_val(env, val) {
        return Ok(addr);
    }
    if let Ok(muxed) = MuxedAddress::try_from_val(env, val) {
        return Ok(muxed.address());
    }
    Err(AccountError::MalformedAuthArgs)
}

fn effective_window(state: &SpendState, policy: &SpendingPolicy, now: u64) -> (u64, i128) {
    if state.tx_count == 0 || now.saturating_sub(state.window_start) >= policy.window_seconds {
        (now, 0)
    } else {
        (state.window_start, state.window_spent)
    }
}

fn validate_policy_limits(daily_limit: i128, max_per_tx: i128) -> Result<(), AccountError> {
    if daily_limit < 0 || max_per_tx < 0 || max_per_tx > daily_limit {
        return Err(AccountError::InvalidPolicy);
    }
    Ok(())
}

fn verify_guardian_governance(
    env: &Env,
    guardian: &Address,
    action_hash: &BytesN<32>,
    nonce: u64,
    expires_at: u64,
    signature: BytesN<ML_DSA_65_SIGNATURE_LEN>,
) -> Result<BytesN<32>, AccountError> {
    let client = PqGuardianClient::new(env, guardian);
    match client.try_authorize_governance(
        &env.current_contract_address(),
        action_hash,
        &nonce,
        &expires_at,
        &signature,
    ) {
        Ok(Ok(digest)) => Ok(digest),
        Err(Ok(err)) if err == SdkError::from_contract_error(1) => Err(AccountError::InvalidNonce),
        Err(Ok(err)) if err == SdkError::from_contract_error(2) => {
            Err(AccountError::SignatureExpired)
        }
        _ => Err(AccountError::GuardianRejected),
    }
}

fn apply_policy_update(
    env: &Env,
    daily_limit: i128,
    max_per_tx: i128,
    add_merchants: &Vec<Address>,
    remove_merchants: &Vec<Address>,
) -> Result<(u32, u32, u32), AccountError> {
    let mut merchant_list: Vec<Address> = env
        .storage()
        .instance()
        .get(&DataKey::MerchantList)
        .unwrap_or_else(|| Vec::new(env));

    let mut added_count: u32 = 0;
    for merchant in add_merchants.iter() {
        if !is_merchant_stored(env, &merchant) {
            if merchant_list.len() >= MAX_MERCHANTS {
                return Err(AccountError::TooManyMerchants);
            }
            set_merchant_stored(env, &merchant);
            merchant_list.push_back(merchant);
            added_count += 1;
        }
    }

    let mut removed_count: u32 = 0;
    for merchant in remove_merchants.iter() {
        if is_merchant_stored(env, &merchant) {
            env.storage()
                .persistent()
                .remove(&DataKey::Merchant(merchant.clone()));
            let mut next_list: Vec<Address> = Vec::new(env);
            for existing in merchant_list.iter() {
                if existing != merchant {
                    next_list.push_back(existing);
                }
            }
            merchant_list = next_list;
            removed_count += 1;
        }
    }

    let merchant_count = merchant_list.len();
    let policy = SpendingPolicy {
        daily_limit,
        max_per_tx,
        window_seconds: DAILY_WINDOW_SECONDS,
        merchant_count,
    };

    env.storage()
        .instance()
        .set(&DataKey::MerchantList, &merchant_list);
    env.storage().instance().set(&DataKey::Policy, &policy);

    Ok((added_count, removed_count, merchant_count))
}

fn hash_freeze_action(env: &Env, freeze: bool) -> BytesN<32> {
    let tag = if freeze {
        ACTION_FREEZE_TAG
    } else {
        ACTION_UNFREEZE_TAG
    };
    let mut preimage = Bytes::from_slice(env, tag);
    preimage.push_back(u8::from(freeze));
    env.crypto().sha256(&preimage).into()
}

fn hash_rotate_agent_action(env: &Env, new_agent_public_key: &BytesN<32>) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, ACTION_ROTATE_AGENT_TAG);
    preimage.append(&Bytes::from_slice(env, &new_agent_public_key.to_array()));
    env.crypto().sha256(&preimage).into()
}

fn hash_update_policy_action(
    env: &Env,
    daily_limit: i128,
    max_per_tx: i128,
    add_merchants: &Vec<Address>,
    remove_merchants: &Vec<Address>,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, ACTION_UPDATE_POLICY_TAG);
    preimage.append(&Bytes::from_slice(env, &daily_limit.to_be_bytes()));
    preimage.append(&Bytes::from_slice(env, &max_per_tx.to_be_bytes()));
    preimage.append(&Bytes::from_slice(env, &add_merchants.len().to_be_bytes()));
    for merchant in add_merchants.iter() {
        preimage.append(&merchant.to_xdr(env));
    }
    preimage.append(&Bytes::from_slice(
        env,
        &remove_merchants.len().to_be_bytes(),
    ));
    for merchant in remove_merchants.iter() {
        preimage.append(&merchant.to_xdr(env));
    }
    env.crypto().sha256(&preimage).into()
}

fn hash_set_delegate_action(env: &Env, delegate_agent: &Option<Address>) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, ACTION_SET_DELEGATE_TAG);
    match delegate_agent {
        Some(addr) => {
            preimage.push_back(1);
            preimage.append(&addr.to_xdr(env));
        }
        None => {
            preimage.push_back(0);
        }
    }
    env.crypto().sha256(&preimage).into()
}

fn load_config(env: &Env) -> Result<AccountConfig, AccountError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(AccountError::NotInitialized)
}

fn load_policy(env: &Env) -> Result<SpendingPolicy, AccountError> {
    env.storage()
        .instance()
        .get(&DataKey::Policy)
        .ok_or(AccountError::NotInitialized)
}

fn load_spend_state(env: &Env) -> Result<SpendState, AccountError> {
    env.storage()
        .instance()
        .get(&DataKey::SpendState)
        .ok_or(AccountError::NotInitialized)
}

fn is_merchant_stored(env: &Env, merchant: &Address) -> bool {
    let key = DataKey::Merchant(merchant.clone());
    env.storage().persistent().has(&key)
}

fn set_merchant_stored(env: &Env, merchant: &Address) {
    let key = DataKey::Merchant(merchant.clone());
    env.storage().persistent().set(&key, &true);
    env.storage()
        .persistent()
        .extend_ttl(&key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND_TO);
}

fn bump_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;

#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    Address, Env, Symbol, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

/// Installation parameters passed when attaching `RecipientCapPolicy` to a
/// smart account `ContextRule`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecipientCapParams {
    pub usdc_token: Address,
    pub vault: Address,
    pub max_cap: i128,
    pub expiry_ledger: u32,
}

/// Persistent policy configuration and cumulative spend state per
/// `(account, context_rule_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecipientCapConfig {
    pub usdc_token: Address,
    pub vault: Address,
    pub max_cap: i128,
    pub spent: i128,
    pub expiry_ledger: u32,
}

/// Storage keys scoped by `(account, context_rule_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    PolicyConfig(Address, u32),
}

/// Explicit contract errors for `RecipientCapPolicy`.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PolicyError {
    AlreadyInstalled = 1,
    NotInstalled = 2,
    InvalidParams = 3,
    ContextRuleMismatch = 4,
    NoAuthenticatedSigners = 5,
    InvalidContextType = 6,
    WrongTokenContract = 7,
    InvalidFunction = 8,
    InvalidArguments = 9,
    WrongSender = 10,
    WrongRecipient = 11,
    InvalidAmount = 12,
    PolicyExpired = 13,
    CapExceeded = 14,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyInstalled {
    #[topic]
    pub account: Address,
    pub context_rule_id: u32,
    pub usdc_token: Address,
    pub vault: Address,
    pub max_cap: i128,
    pub expiry_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUninstalled {
    #[topic]
    pub account: Address,
    pub context_rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyEnforced {
    #[topic]
    pub account: Address,
    pub context_rule_id: u32,
    pub vault: Address,
    pub amount: i128,
    pub spent: i128,
}

#[contract]
pub struct RecipientCapPolicy;

/// Returns `(threshold, max_ttl)` using the Soroban ledger's maximum renewable TTL.
fn max_ttl_params(e: &Env) -> (u32, u32) {
    let max_ttl = e.storage().max_ttl();
    let threshold = max_ttl.saturating_sub(1);
    (threshold, max_ttl)
}

fn read_config_readonly(e: &Env, account: &Address, context_rule_id: u32) -> RecipientCapConfig {
    let key = DataKey::PolicyConfig(account.clone(), context_rule_id);
    e.storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(e, PolicyError::NotInstalled))
}

#[contractimpl]
impl Policy for RecipientCapPolicy {
    type AccountParams = RecipientCapParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        // Validate that at least one signer authenticated and that every
        // authenticated signer actually belongs to the supplied context rule.
        if authenticated_signers.is_empty()
            || !authenticated_signers
                .iter()
                .all(|s| context_rule.signers.contains(&s))
        {
            panic_with_error!(e, PolicyError::NoAuthenticatedSigners);
        }

        if let Some(valid_until) = context_rule.valid_until {
            if valid_until < e.ledger().sequence() {
                panic_with_error!(e, PolicyError::PolicyExpired);
            }
        }

        let key = DataKey::PolicyConfig(smart_account.clone(), context_rule.id);
        let mut config = read_config_readonly(e, &smart_account, context_rule.id);

        // Validate stored configuration integrity before enforcing.
        if config.max_cap <= 0
            || config.spent < 0
            || config.spent > config.max_cap
            || config.vault == config.usdc_token
            || config.vault == smart_account
        {
            panic_with_error!(e, PolicyError::InvalidParams);
        }

        // Validate the supplied context rule type, USDC target, and attachment.
        match &context_rule.context_type {
            ContextRuleType::CallContract(target) if target == &config.usdc_token => {}
            _ => panic_with_error!(e, PolicyError::ContextRuleMismatch),
        }
        if !context_rule
            .policies
            .contains(e.current_contract_address())
        {
            panic_with_error!(e, PolicyError::ContextRuleMismatch);
        }

        // Rule a) Invoked contract must be the configured USDC SAC token, and
        // fn_name MUST equal "transfer" (rejecting approve, transfer_from, burn, etc.).
        let ContractContext {
            contract,
            fn_name,
            args,
        } = match context {
            Context::Contract(ctx) => ctx,
            _ => panic_with_error!(e, PolicyError::InvalidContextType),
        };

        if contract != config.usdc_token {
            panic_with_error!(e, PolicyError::WrongTokenContract);
        }

        if fn_name != Symbol::new(e, "transfer") {
            panic_with_error!(e, PolicyError::InvalidFunction);
        }

        // Rule b) Extract (from, to, amount) from args:
        // verify from == smart_account, to == config.vault, and amount > 0.
        if args.len() != 3 {
            panic_with_error!(e, PolicyError::InvalidArguments);
        }

        let from_val = args
            .get(0)
            .unwrap_or_else(|| panic_with_error!(e, PolicyError::InvalidArguments));
        let to_val = args
            .get(1)
            .unwrap_or_else(|| panic_with_error!(e, PolicyError::InvalidArguments));
        let amount_val = args
            .get(2)
            .unwrap_or_else(|| panic_with_error!(e, PolicyError::InvalidArguments));

        let from = Address::try_from_val(e, &from_val)
            .unwrap_or_else(|_| panic_with_error!(e, PolicyError::InvalidArguments));
        let to = Address::try_from_val(e, &to_val)
            .unwrap_or_else(|_| panic_with_error!(e, PolicyError::InvalidArguments));
        let amount = i128::try_from_val(e, &amount_val)
            .unwrap_or_else(|_| panic_with_error!(e, PolicyError::InvalidArguments));

        if from != smart_account {
            panic_with_error!(e, PolicyError::WrongSender);
        }
        if to != config.vault {
            panic_with_error!(e, PolicyError::WrongRecipient);
        }
        if amount <= 0 {
            panic_with_error!(e, PolicyError::InvalidAmount);
        }

        // Rule c) Verify current ledger sequence is strictly before expiry_ledger.
        if e.ledger().sequence() >= config.expiry_ledger {
            panic_with_error!(e, PolicyError::PolicyExpired);
        }

        // Rule d) Verify cumulative spend does not exceed max_cap and update persistent storage.
        let new_spent = config
            .spent
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(e, PolicyError::CapExceeded));
        if new_spent > config.max_cap {
            panic_with_error!(e, PolicyError::CapExceeded);
        }

        config.spent = new_spent;
        let (threshold, max_ttl) = max_ttl_params(e);
        e.storage().persistent().set(&key, &config);
        e.storage().persistent().extend_ttl(&key, threshold, max_ttl);

        PolicyEnforced {
            account: smart_account,
            context_rule_id: context_rule.id,
            vault: config.vault,
            amount,
            spent: new_spent,
        }
        .publish(e);
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        if install_params.max_cap <= 0
            || install_params.expiry_ledger <= e.ledger().sequence()
            || install_params.vault == install_params.usdc_token
            || install_params.vault == smart_account
        {
            panic_with_error!(e, PolicyError::InvalidParams);
        }

        match &context_rule.context_type {
            ContextRuleType::CallContract(target) if target == &install_params.usdc_token => {}
            _ => panic_with_error!(e, PolicyError::ContextRuleMismatch),
        }

        let key = DataKey::PolicyConfig(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, PolicyError::AlreadyInstalled);
        }

        let config = RecipientCapConfig {
            usdc_token: install_params.usdc_token.clone(),
            vault: install_params.vault.clone(),
            max_cap: install_params.max_cap,
            spent: 0,
            expiry_ledger: install_params.expiry_ledger,
        };

        let (threshold, max_ttl) = max_ttl_params(e);
        e.storage().persistent().set(&key, &config);
        e.storage().persistent().extend_ttl(&key, threshold, max_ttl);

        PolicyInstalled {
            account: smart_account,
            context_rule_id: context_rule.id,
            usdc_token: install_params.usdc_token,
            vault: install_params.vault,
            max_cap: install_params.max_cap,
            expiry_ledger: install_params.expiry_ledger,
        }
        .publish(e);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        let key = DataKey::PolicyConfig(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, PolicyError::NotInstalled);
        }

        e.storage().persistent().remove(&key);

        PolicyUninstalled {
            account: smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl RecipientCapPolicy {
    /// Returns the stored configuration and spend counter for `(account, context_rule_id)`.
    /// Strictly read-only: never modifies storage or extends TTL.
    pub fn get_config(e: Env, account: Address, context_rule_id: u32) -> RecipientCapConfig {
        read_config_readonly(&e, &account, context_rule_id)
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::{
        auth::{
            Context, ContractContext, ContractExecutable, CreateContractHostFnContext,
            CustomAccountInterface,
        },
        contract, contractimpl,
        crypto::Hash,
        map,
        testutils::{storage::Persistent as _, Address as _, Ledger as _},
        token::{Client as TokenClient, StellarAssetClient},
        vec,
        xdr::{
            Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
            InvokeContractArgs, Limits, ScVal, SorobanAddressCredentials,
            SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
            SorobanCredentials, ToXdr, VecM, WriteXdr,
        },
        Bytes, BytesN, Env, IntoVal, Map, String, Symbol, Val,
    };
    use stellar_accounts::smart_account::{
        do_check_auth, AuthPayload, SmartAccount, SmartAccountError,
    };

    const MAX_CAP: i128 = 100_0000000; // 100 USDC (7 decimals)
    const EXPIRY_LEDGER: u32 = 1_000;

    // -----------------------------------------------------------------------
    // Genuine OpenZeppelin v0.7.3 SmartAccount + Delegated Session Signer
    // -----------------------------------------------------------------------

    #[contract]
    struct TestSmartAccount;

    #[contractimpl]
    impl CustomAccountInterface for TestSmartAccount {
        type Error = SmartAccountError;
        type Signature = AuthPayload;

        fn __check_auth(
            e: Env,
            signature_payload: Hash<32>,
            signatures: AuthPayload,
            auth_contexts: Vec<Context>,
        ) -> Result<(), Self::Error> {
            do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
        }
    }

    #[contractimpl(contracttrait)]
    impl SmartAccount for TestSmartAccount {}

    #[contract]
    struct TestSessionAccount;

    #[contractimpl]
    impl CustomAccountInterface for TestSessionAccount {
        type Error = SmartAccountError;
        type Signature = Val;

        fn __check_auth(
            _e: Env,
            _signature_payload: Hash<32>,
            _signatures: Val,
            _auth_contexts: Vec<Context>,
        ) -> Result<(), Self::Error> {
            Ok(())
        }
    }

    #[contract]
    struct MockDemoVault;

    #[contractimpl]
    impl MockDemoVault {
        pub fn receive(_env: Env) {}
    }

    // -----------------------------------------------------------------------
    // Direct unit-test fixture
    // -----------------------------------------------------------------------

    struct TestFixture {
        env: Env,
        policy_id: Address,
        client: RecipientCapPolicyClient<'static>,
        smart_account: Address,
        usdc_token: Address,
        demo_vault: Address,
        context_rule: ContextRule,
    }

    fn setup() -> TestFixture {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let policy_id = env.register(RecipientCapPolicy, ());
        let client = RecipientCapPolicyClient::new(&env, &policy_id);

        let smart_account = Address::generate(&env);
        let usdc_token = Address::generate(&env);
        let demo_vault = Address::generate(&env);
        let session_signer = Signer::Delegated(Address::generate(&env));

        let context_rule = ContextRule {
            id: 1,
            context_type: ContextRuleType::CallContract(usdc_token.clone()),
            name: String::from_str(&env, "veloce-vault-cap"),
            signers: vec![&env, session_signer],
            signer_ids: Vec::new(&env),
            policies: vec![&env, policy_id.clone()],
            policy_ids: Vec::new(&env),
            valid_until: Some(EXPIRY_LEDGER),
        };

        let params = RecipientCapParams {
            usdc_token: usdc_token.clone(),
            vault: demo_vault.clone(),
            max_cap: MAX_CAP,
            expiry_ledger: EXPIRY_LEDGER,
        };

        client.install(&params, &context_rule, &smart_account);

        TestFixture {
            env,
            policy_id,
            client,
            smart_account,
            usdc_token,
            demo_vault,
            context_rule,
        }
    }

    fn transfer_context(
        env: &Env,
        token: &Address,
        fn_name: &str,
        from: &Address,
        to: &Address,
        amount: i128,
    ) -> Context {
        let mut args = Vec::new(env);
        args.push_back(from.into_val(env));
        args.push_back(to.into_val(env));
        args.push_back(amount.into_val(env));

        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(env, fn_name),
            args,
        })
    }

    // -----------------------------------------------------------------------
    // Unit Tests
    // -----------------------------------------------------------------------

    #[test]
    fn valid_cumulative_transfers_within_cap() {
        let fx = setup();

        let ctx1 = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            40_0000000,
        );
        fx.client.enforce(
            &ctx1,
            &fx.context_rule.signers,
            &fx.context_rule,
            &fx.smart_account,
        );
        assert_eq!(
            fx.client
                .get_config(&fx.smart_account, &fx.context_rule.id)
                .spent,
            40_0000000
        );

        let ctx2 = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            60_0000000,
        );
        fx.client.enforce(
            &ctx2,
            &fx.context_rule.signers,
            &fx.context_rule,
            &fx.smart_account,
        );
        assert_eq!(
            fx.client
                .get_config(&fx.smart_account, &fx.context_rule.id)
                .spent,
            MAX_CAP
        );
    }

    #[test]
    fn wrong_sender_recipient_and_token_contract_rejected() {
        let fx = setup();

        // Wrong sender
        let other_sender = Address::generate(&fx.env);
        let wrong_sender_ctx = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &other_sender,
            &fx.demo_vault,
            10_0000000,
        );
        assert_eq!(
            fx.client
                .try_enforce(
                    &wrong_sender_ctx,
                    &fx.context_rule.signers,
                    &fx.context_rule,
                    &fx.smart_account,
                )
                .unwrap_err()
                .unwrap(),
            PolicyError::WrongSender.into()
        );

        // Wrong recipient
        let attacker = Address::generate(&fx.env);
        let wrong_recipient_ctx = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &attacker,
            10_0000000,
        );
        assert_eq!(
            fx.client
                .try_enforce(
                    &wrong_recipient_ctx,
                    &fx.context_rule.signers,
                    &fx.context_rule,
                    &fx.smart_account,
                )
                .unwrap_err()
                .unwrap(),
            PolicyError::WrongRecipient.into()
        );

        // Wrong token contract
        let fake_token = Address::generate(&fx.env);
        let wrong_token_ctx = transfer_context(
            &fx.env,
            &fake_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            10_0000000,
        );
        assert_eq!(
            fx.client
                .try_enforce(
                    &wrong_token_ctx,
                    &fx.context_rule.signers,
                    &fx.context_rule,
                    &fx.smart_account,
                )
                .unwrap_err()
                .unwrap(),
            PolicyError::WrongTokenContract.into()
        );

        assert_eq!(
            fx.client
                .get_config(&fx.smart_account, &fx.context_rule.id)
                .spent,
            0
        );
    }

    #[test]
    fn zero_and_negative_amounts_rejected() {
        let fx = setup();

        for invalid_amount in [0_i128, -1_i128, -10_0000000_i128] {
            let ctx = transfer_context(
                &fx.env,
                &fx.usdc_token,
                "transfer",
                &fx.smart_account,
                &fx.demo_vault,
                invalid_amount,
            );
            assert_eq!(
                fx.client
                    .try_enforce(
                        &ctx,
                        &fx.context_rule.signers,
                        &fx.context_rule,
                        &fx.smart_account,
                    )
                    .unwrap_err()
                    .unwrap(),
                PolicyError::InvalidAmount.into()
            );
        }
    }

    #[test]
    fn cumulative_cap_exceeded_rejected() {
        let fx = setup();

        let ctx1 = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            60_0000000,
        );
        fx.client.enforce(
            &ctx1,
            &fx.context_rule.signers,
            &fx.context_rule,
            &fx.smart_account,
        );

        let ctx2 = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            40_0000001,
        );
        assert_eq!(
            fx.client
                .try_enforce(
                    &ctx2,
                    &fx.context_rule.signers,
                    &fx.context_rule,
                    &fx.smart_account,
                )
                .unwrap_err()
                .unwrap(),
            PolicyError::CapExceeded.into()
        );
        assert_eq!(
            fx.client
                .get_config(&fx.smart_account, &fx.context_rule.id)
                .spent,
            60_0000000
        );
    }

    #[test]
    fn at_and_after_expiry_rejected() {
        let fx = setup();

        for expired_seq in [EXPIRY_LEDGER, EXPIRY_LEDGER + 50] {
            fx.env.ledger().with_mut(|li| {
                li.sequence_number = expired_seq;
            });

            let ctx = transfer_context(
                &fx.env,
                &fx.usdc_token,
                "transfer",
                &fx.smart_account,
                &fx.demo_vault,
                10_0000000,
            );
            assert_eq!(
                fx.client
                    .try_enforce(
                        &ctx,
                        &fx.context_rule.signers,
                        &fx.context_rule,
                        &fx.smart_account,
                    )
                    .unwrap_err()
                    .unwrap(),
                PolicyError::PolicyExpired.into()
            );
        }
    }

    #[test]
    fn approve_and_other_disallowed_functions_rejected() {
        let fx = setup();

        let mut approve_args = Vec::new(&fx.env);
        approve_args.push_back(fx.smart_account.clone().into_val(&fx.env));
        approve_args.push_back(fx.demo_vault.clone().into_val(&fx.env));
        approve_args.push_back(10_0000000_i128.into_val(&fx.env));
        approve_args.push_back((EXPIRY_LEDGER + 500).into_val(&fx.env));

        let approve_ctx = Context::Contract(ContractContext {
            contract: fx.usdc_token.clone(),
            fn_name: Symbol::new(&fx.env, "approve"),
            args: approve_args,
        });
        assert_eq!(
            fx.client
                .try_enforce(
                    &approve_ctx,
                    &fx.context_rule.signers,
                    &fx.context_rule,
                    &fx.smart_account,
                )
                .unwrap_err()
                .unwrap(),
            PolicyError::InvalidFunction.into()
        );

        for fn_name in ["transfer_from", "burn", "clawback", "mint"] {
            let ctx = transfer_context(
                &fx.env,
                &fx.usdc_token,
                fn_name,
                &fx.smart_account,
                &fx.demo_vault,
                10_0000000,
            );
            assert_eq!(
                fx.client
                    .try_enforce(
                        &ctx,
                        &fx.context_rule.signers,
                        &fx.context_rule,
                        &fx.smart_account,
                    )
                    .unwrap_err()
                    .unwrap(),
                PolicyError::InvalidFunction.into()
            );
        }
    }

    #[test]
    fn invalid_install_params_rejected() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let policy_id = env.register(RecipientCapPolicy, ());
        let client = RecipientCapPolicyClient::new(&env, &policy_id);
        let smart_account = Address::generate(&env);
        let usdc_token = Address::generate(&env);
        let demo_vault = Address::generate(&env);
        let session_signer = Signer::Delegated(Address::generate(&env));

        let rule = ContextRule {
            id: 1,
            context_type: ContextRuleType::CallContract(usdc_token.clone()),
            name: String::from_str(&env, "veloce-vault-cap"),
            signers: vec![&env, session_signer],
            signer_ids: Vec::new(&env),
            policies: vec![&env, policy_id],
            policy_ids: Vec::new(&env),
            valid_until: Some(EXPIRY_LEDGER),
        };

        let bad_cases = [
            // cap <= 0
            RecipientCapParams {
                usdc_token: usdc_token.clone(),
                vault: demo_vault.clone(),
                max_cap: 0,
                expiry_ledger: EXPIRY_LEDGER,
            },
            RecipientCapParams {
                usdc_token: usdc_token.clone(),
                vault: demo_vault.clone(),
                max_cap: -5,
                expiry_ledger: EXPIRY_LEDGER,
            },
            // expiry <= current ledger (100)
            RecipientCapParams {
                usdc_token: usdc_token.clone(),
                vault: demo_vault.clone(),
                max_cap: MAX_CAP,
                expiry_ledger: 100,
            },
            RecipientCapParams {
                usdc_token: usdc_token.clone(),
                vault: demo_vault,
                max_cap: MAX_CAP,
                expiry_ledger: 99,
            },
            // vault == usdc_token
            RecipientCapParams {
                usdc_token: usdc_token.clone(),
                vault: usdc_token.clone(),
                max_cap: MAX_CAP,
                expiry_ledger: EXPIRY_LEDGER,
            },
            // vault == smart_account
            RecipientCapParams {
                usdc_token,
                vault: smart_account.clone(),
                max_cap: MAX_CAP,
                expiry_ledger: EXPIRY_LEDGER,
            },
        ];

        for params in bad_cases {
            assert_eq!(
                client
                    .try_install(&params, &rule, &smart_account)
                    .unwrap_err()
                    .unwrap(),
                PolicyError::InvalidParams.into()
            );
        }
    }

    #[test]
    fn default_create_contract_and_mismatched_call_contract_rejected() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let policy_id = env.register(RecipientCapPolicy, ());
        let client = RecipientCapPolicyClient::new(&env, &policy_id);
        let smart_account = Address::generate(&env);
        let usdc_token = Address::generate(&env);
        let other_contract = Address::generate(&env);
        let demo_vault = Address::generate(&env);
        let session_signer = Signer::Delegated(Address::generate(&env));

        let params = RecipientCapParams {
            usdc_token: usdc_token.clone(),
            vault: demo_vault,
            max_cap: MAX_CAP,
            expiry_ledger: EXPIRY_LEDGER,
        };

        let bad_context_types = [
            ContextRuleType::Default,
            ContextRuleType::CreateContract(BytesN::from_array(&env, &[7u8; 32])),
            ContextRuleType::CallContract(other_contract),
        ];

        for (idx, ctx_type) in bad_context_types.into_iter().enumerate() {
            let rule = ContextRule {
                id: (idx + 1) as u32,
                context_type: ctx_type,
                name: String::from_str(&env, "veloce-bad-rule"),
                signers: vec![&env, session_signer.clone()],
                signer_ids: Vec::new(&env),
                policies: vec![&env, policy_id.clone()],
                policy_ids: Vec::new(&env),
                valid_until: Some(EXPIRY_LEDGER),
            };
            assert_eq!(
                client
                    .try_install(&params, &rule, &smart_account)
                    .unwrap_err()
                    .unwrap(),
                PolicyError::ContextRuleMismatch.into()
            );
        }

        // Verify enforce also rejects a CreateContract context even if installed validly.
        let valid_rule = ContextRule {
            id: 10,
            context_type: ContextRuleType::CallContract(usdc_token),
            name: String::from_str(&env, "veloce-vault-cap"),
            signers: vec![&env, session_signer],
            signer_ids: Vec::new(&env),
            policies: vec![&env, policy_id],
            policy_ids: Vec::new(&env),
            valid_until: Some(EXPIRY_LEDGER),
        };
        client.install(&params, &valid_rule, &smart_account);

        let create_ctx = Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: ContractExecutable::Wasm(BytesN::from_array(&env, &[1u8; 32])),
            salt: BytesN::from_array(&env, &[2u8; 32]),
        });
        assert_eq!(
            client
                .try_enforce(&create_ctx, &valid_rule.signers, &valid_rule, &smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::InvalidContextType.into()
        );
    }

    #[test]
    fn duplicate_installation_rejected() {
        let fx = setup();
        let params = RecipientCapParams {
            usdc_token: fx.usdc_token.clone(),
            vault: fx.demo_vault.clone(),
            max_cap: MAX_CAP,
            expiry_ledger: EXPIRY_LEDGER,
        };
        assert_eq!(
            fx.client
                .try_install(&params, &fx.context_rule, &fx.smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::AlreadyInstalled.into()
        );
    }

    #[test]
    fn unrecognized_authenticated_signer_rejected() {
        let fx = setup();
        let ctx = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            10_0000000,
        );

        let empty_signers: Vec<Signer> = Vec::new(&fx.env);
        assert_eq!(
            fx.client
                .try_enforce(&ctx, &empty_signers, &fx.context_rule, &fx.smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::NoAuthenticatedSigners.into()
        );

        let rogue = Signer::Delegated(Address::generate(&fx.env));
        let rogue_signers = vec![&fx.env, rogue.clone()];
        assert_eq!(
            fx.client
                .try_enforce(&ctx, &rogue_signers, &fx.context_rule, &fx.smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::NoAuthenticatedSigners.into()
        );

        let mixed_signers = vec![&fx.env, fx.context_rule.signers.get(0).unwrap(), rogue];
        assert_eq!(
            fx.client
                .try_enforce(&ctx, &mixed_signers, &fx.context_rule, &fx.smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::NoAuthenticatedSigners.into()
        );
    }

    #[test]
    fn unauthenticated_install_and_uninstall_fail() {
        let env = Env::default();
        env.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let policy_id = env.register(RecipientCapPolicy, ());
        let client = RecipientCapPolicyClient::new(&env, &policy_id);
        let smart_account = Address::generate(&env);
        let usdc_token = Address::generate(&env);
        let demo_vault = Address::generate(&env);
        let session_signer = Signer::Delegated(Address::generate(&env));

        let context_rule = ContextRule {
            id: 1,
            context_type: ContextRuleType::CallContract(usdc_token.clone()),
            name: String::from_str(&env, "veloce-vault-cap"),
            signers: vec![&env, session_signer],
            signer_ids: Vec::new(&env),
            policies: vec![&env, policy_id],
            policy_ids: Vec::new(&env),
            valid_until: Some(EXPIRY_LEDGER),
        };
        let params = RecipientCapParams {
            usdc_token,
            vault: demo_vault,
            max_cap: MAX_CAP,
            expiry_ledger: EXPIRY_LEDGER,
        };

        env.set_auths(&[]);
        assert!(client
            .try_install(&params, &context_rule, &smart_account)
            .is_err());

        // Install with auth mocked, then strip auths and attempt uninstall.
        env.mock_all_auths();
        client.install(&params, &context_rule, &smart_account);

        env.set_auths(&[]);
        assert!(client.try_uninstall(&context_rule, &smart_account).is_err());
    }

    #[test]
    fn storage_ttl_renewal_and_readonly_getter() {
        let fx = setup();
        let key = DataKey::PolicyConfig(fx.smart_account.clone(), fx.context_rule.id);
        let max_ttl = fx.env.as_contract(&fx.policy_id, || fx.env.storage().max_ttl());

        let ttl_after_install = fx.env.as_contract(&fx.policy_id, || {
            fx.env.storage().persistent().get_ttl(&key)
        });
        assert_eq!(ttl_after_install, max_ttl);

        // Advance ledgers, call get_config(), and verify TTL was NOT modified.
        fx.env.ledger().with_mut(|li| {
            li.sequence_number += 200;
        });
        let cfg = fx.client.get_config(&fx.smart_account, &fx.context_rule.id);
        assert_eq!(cfg.spent, 0);

        let ttl_after_getter = fx.env.as_contract(&fx.policy_id, || {
            fx.env.storage().persistent().get_ttl(&key)
        });
        assert_eq!(ttl_after_getter, max_ttl - 200);

        // Enforce renews the TTL back to max_ttl.
        let ctx = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            25_0000000,
        );
        fx.client.enforce(
            &ctx,
            &fx.context_rule.signers,
            &fx.context_rule,
            &fx.smart_account,
        );

        let ttl_after_enforce = fx.env.as_contract(&fx.policy_id, || {
            fx.env.storage().persistent().get_ttl(&key)
        });
        assert_eq!(ttl_after_enforce, max_ttl);
    }

    #[test]
    fn uninstall_and_reinstall_resets_spent_state() {
        let fx = setup();

        let ctx = transfer_context(
            &fx.env,
            &fx.usdc_token,
            "transfer",
            &fx.smart_account,
            &fx.demo_vault,
            80_0000000,
        );
        fx.client.enforce(
            &ctx,
            &fx.context_rule.signers,
            &fx.context_rule,
            &fx.smart_account,
        );
        assert_eq!(
            fx.client
                .get_config(&fx.smart_account, &fx.context_rule.id)
                .spent,
            80_0000000
        );

        // Uninstall removes config; duplicate uninstall fails with NotInstalled.
        fx.client.uninstall(&fx.context_rule, &fx.smart_account);
        assert_eq!(
            fx.client
                .try_get_config(&fx.smart_account, &fx.context_rule.id)
                .unwrap_err()
                .unwrap(),
            PolicyError::NotInstalled.into()
        );
        assert_eq!(
            fx.client
                .try_uninstall(&fx.context_rule, &fx.smart_account)
                .unwrap_err()
                .unwrap(),
            PolicyError::NotInstalled.into()
        );

        // Reinstall on the same (smart_account, context_rule.id) starts clean with spent == 0.
        let fresh_params = RecipientCapParams {
            usdc_token: fx.usdc_token.clone(),
            vault: fx.demo_vault.clone(),
            max_cap: 50_0000000,
            expiry_ledger: EXPIRY_LEDGER + 500,
        };
        fx.client
            .install(&fresh_params, &fx.context_rule, &fx.smart_account);
        let reinstalled = fx.client.get_config(&fx.smart_account, &fx.context_rule.id);
        assert_eq!(reinstalled.spent, 0);
        assert_eq!(reinstalled.max_cap, 50_0000000);
    }

    // -----------------------------------------------------------------------
    // Mandatory Real SmartAccount + Real SAC Integration Test (__check_auth)
    // -----------------------------------------------------------------------

    fn to_scval<T: IntoVal<Env, Val>>(e: &Env, value: T) -> ScVal {
        ScVal::try_from_val(e, &value.into_val(e)).unwrap()
    }

    fn contract_fn_invocation(
        contract: &Address,
        name: &str,
        args: std::vec::Vec<ScVal>,
    ) -> SorobanAuthorizedInvocation {
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.into(),
                function_name: name.try_into().unwrap(),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: VecM::default(),
        }
    }

    struct AuthEntrySpec<'a> {
        account: &'a Address,
        session_delegate: &'a Address,
        signer: &'a Signer,
        rule_id: u32,
        expiration_ledger: u32,
    }

    impl<'a> AuthEntrySpec<'a> {
        fn build(
            &self,
            e: &Env,
            nonce: i64,
            root_invocation: SorobanAuthorizedInvocation,
        ) -> [SorobanAuthorizationEntry; 2] {
            let preimage =
                HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
                    network_id: XdrHash(e.ledger().get().network_id),
                    nonce,
                    signature_expiration_ledger: self.expiration_ledger,
                    invocation: root_invocation.clone(),
                });
            let sig_payload_bytes = e
                .crypto()
                .sha256(&Bytes::from_slice(
                    e,
                    &preimage.to_xdr(Limits::none()).unwrap(),
                ))
                .to_bytes();

            let mut digest_preimage: Bytes = sig_payload_bytes.into();
            digest_preimage.append(&vec![e, self.rule_id].to_xdr(e));
            let auth_digest = e.crypto().sha256(&digest_preimage).to_bytes();

            let payload = AuthPayload {
                signers: map![e, (self.signer.clone(), Bytes::new(e))],
                context_rule_ids: vec![e, self.rule_id],
            };

            let account_entry = SorobanAuthorizationEntry {
                credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                    address: self.account.into(),
                    nonce,
                    signature_expiration_ledger: self.expiration_ledger,
                    signature: to_scval(e, payload),
                }),
                root_invocation,
            };

            let delegate_entry = SorobanAuthorizationEntry {
                credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                    address: self.session_delegate.into(),
                    nonce: nonce + 1000,
                    signature_expiration_ledger: self.expiration_ledger,
                    signature: ScVal::Void,
                }),
                root_invocation: contract_fn_invocation(
                    self.account,
                    "__check_auth",
                    std::vec![to_scval(e, auth_digest)],
                ),
            };

            [account_entry, delegate_entry]
        }
    }

    #[test]
    fn smart_account_integration_end_to_end_via_check_auth() {
        let e = Env::default();
        e.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let policy_id = e.register(RecipientCapPolicy, ());
        let policy_client = RecipientCapPolicyClient::new(&e, &policy_id);

        let sac_admin = Address::generate(&e);
        let sac = e.register_stellar_asset_contract_v2(sac_admin);
        let usdc_id = sac.address();
        let stellar_asset = StellarAssetClient::new(&e, &usdc_id);
        let token_client = TokenClient::new(&e, &usdc_id);

        let demo_vault = e.register(MockDemoVault, ());
        let attacker = Address::generate(&e);

        let smart_account = e.register(TestSmartAccount, ());
        let account_client = TestSmartAccountClient::new(&e, &smart_account);
        let session_delegate = e.register(TestSessionAccount, ());
        let session_signer = Signer::Delegated(session_delegate.clone());

        // Mint 100 USDC to the smart account and attach RecipientCapPolicy with 120 USDC cap
        // (allowing us to also verify rollback when a 60 USDC transfer fails SAC balance check).
        e.mock_all_auths();
        stellar_asset.mint(&smart_account, &100_0000000);

        let install_params = RecipientCapParams {
            usdc_token: usdc_id.clone(),
            vault: demo_vault.clone(),
            max_cap: 120_0000000,
            expiry_ledger: EXPIRY_LEDGER,
        };
        let policies_map: Map<Address, Val> = map![&e, (policy_id.clone(), install_params.into_val(&e))];

        let rule = account_client.add_context_rule(
            &ContextRuleType::CallContract(usdc_id.clone()),
            &String::from_str(&e, "veloce-usdc-cap"),
            &Some(EXPIRY_LEDGER),
            &vec![&e, session_signer.clone()],
            &policies_map,
        );
        let rule_id = rule.id;
        assert_eq!(policy_client.get_config(&smart_account, &rule_id).spent, 0);

        // From here on, disable mock_all_auths and exercise genuine __check_auth authorization!
        let auth_spec = AuthEntrySpec {
            account: &smart_account,
            session_delegate: &session_delegate,
            signer: &session_signer,
            rule_id,
            expiration_ledger: 500,
        };

        // 1. Authorized USDC transfer (50 USDC) to DemoVault succeeds and increments spent.
        let valid_inv = contract_fn_invocation(
            &usdc_id,
            "transfer",
            std::vec![
                to_scval(&e, smart_account.clone()),
                to_scval(&e, demo_vault.clone()),
                to_scval(&e, 50_0000000_i128),
            ],
        );
        let auth1 = auth_spec.build(&e, 1, valid_inv);
        e.set_auths(&auth1);
        token_client.transfer(&smart_account, &demo_vault, &50_0000000);

        assert_eq!(token_client.balance(&smart_account), 50_0000000);
        assert_eq!(token_client.balance(&demo_vault), 50_0000000);
        assert_eq!(
            policy_client.get_config(&smart_account, &rule_id).spent,
            50_0000000
        );

        // 2. Transfer to an attacker address fails through __check_auth and leaves spent unchanged.
        let attacker_inv = contract_fn_invocation(
            &usdc_id,
            "transfer",
            std::vec![
                to_scval(&e, smart_account.clone()),
                to_scval(&e, attacker.clone()),
                to_scval(&e, 10_0000000_i128),
            ],
        );
        let auth2 = auth_spec.build(&e, 2, attacker_inv);
        e.set_auths(&auth2);
        assert!(token_client
            .try_transfer(&smart_account, &attacker, &10_0000000)
            .is_err());
        assert_eq!(token_client.balance(&attacker), 0);
        assert_eq!(
            policy_client.get_config(&smart_account, &rule_id).spent,
            50_0000000
        );

        // 3. approve() fails through __check_auth and leaves spent unchanged.
        let approve_inv = contract_fn_invocation(
            &usdc_id,
            "approve",
            std::vec![
                to_scval(&e, smart_account.clone()),
                to_scval(&e, demo_vault.clone()),
                to_scval(&e, 10_0000000_i128),
                to_scval(&e, 900_u32),
            ],
        );
        let auth3 = auth_spec.build(&e, 3, approve_inv);
        e.set_auths(&auth3);
        assert!(token_client
            .try_approve(&smart_account, &demo_vault, &10_0000000, &900)
            .is_err());
        assert_eq!(
            policy_client.get_config(&smart_account, &rule_id).spent,
            50_0000000
        );

        // 4. Failed token transfer (60 USDC > 50 USDC remaining SAC balance, within 120 cap)
        // must roll back policy spent counter atomically.
        let over_balance_inv = contract_fn_invocation(
            &usdc_id,
            "transfer",
            std::vec![
                to_scval(&e, smart_account.clone()),
                to_scval(&e, demo_vault.clone()),
                to_scval(&e, 60_0000000_i128),
            ],
        );
        let auth4 = auth_spec.build(&e, 4, over_balance_inv);
        e.set_auths(&auth4);
        assert!(token_client
            .try_transfer(&smart_account, &demo_vault, &60_0000000)
            .is_err());
        assert_eq!(token_client.balance(&smart_account), 50_0000000);
        assert_eq!(
            policy_client.get_config(&smart_account, &rule_id).spent,
            50_0000000
        );

        // 5. Revoke the context rule on-chain (self-auth on smart_account) and verify transfer fails.
        e.mock_all_auths();
        account_client.remove_context_rule(&rule_id);
        assert_eq!(
            policy_client
                .try_get_config(&smart_account, &rule_id)
                .unwrap_err()
                .unwrap(),
            PolicyError::NotInstalled.into()
        );

        let post_revoke_inv = contract_fn_invocation(
            &usdc_id,
            "transfer",
            std::vec![
                to_scval(&e, smart_account.clone()),
                to_scval(&e, demo_vault.clone()),
                to_scval(&e, 10_0000000_i128),
            ],
        );
        let auth5 = auth_spec.build(&e, 5, post_revoke_inv);
        e.set_auths(&auth5);
        assert!(token_client
            .try_transfer(&smart_account, &demo_vault, &10_0000000)
            .is_err());
        assert_eq!(token_client.balance(&demo_vault), 50_0000000);
    }
}

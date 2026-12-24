#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    vec, Address, BytesN, Env, IntoVal, Symbol,
};

/// Base Sepolia official Circle CCTP V2 destination domain ID.
pub const BASE_SEPOLIA_CCTP_DOMAIN: u32 = 6;

/// Circle CCTP V2 standard finality threshold enforced on outbound burns.
pub const CCTP_STANDARD_FINALITY_THRESHOLD: u32 = 2000;

/// Scale factor between Stellar USDC SAC (7 decimals) and CCTP canonical EVM USDC (6 decimals).
pub const STROOPS_PER_CANONICAL_UNIT: i128 = 10;

mod router_interface {
    #![allow(clippy::too_many_arguments)]

    use soroban_sdk::{contractclient, Address, BytesN, Env};

    #[contractclient(name = "VeloceRouterClient")]
    pub trait VeloceRouterInterface {
        fn bridge_usdc(
            env: Env,
            sender: Address,
            amount: i128,
            destination_domain: u32,
            recipient: BytesN<20>,
            max_cctp_fee: i128,
            min_finality_threshold: u32,
        );
    }
}

pub use router_interface::{VeloceRouterClient, VeloceRouterInterface};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    UsdcToken,
    FeeCollector,
    VeloceRouter,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ForwarderError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidConfiguration = 3,
    QuoteExpired = 4,
    InvalidFeeAmount = 5,
    InvalidDestinationDomain = 6,
    ZeroRecipient = 7,
    InvalidAmount = 8,
    InvalidPrecision = 9,
    InvalidMaxFee = 10,
    InvalidFinalityThreshold = 11,
    BalanceConservationFailed = 12,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ForwarderInitialized {
    #[topic]
    pub admin: Address,
    pub usdc_token: Address,
    pub fee_collector: Address,
    pub veloce_router: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeForwardedBridge {
    #[topic]
    pub sender: Address,
    pub fee_collector: Address,
    pub veloce_router: Address,
    pub destination_domain: u32,
    pub recipient: BytesN<20>,
    pub bridge_amount: i128,
    pub fee_amount: i128,
    pub quote_expiry_ledger: u32,
    pub max_cctp_fee: i128,
    pub min_finality_threshold: u32,
}

#[contract]
pub struct FeeForwarder;

fn extend_instance_to_max(env: &Env) {
    let max_ttl = env.storage().max_ttl();
    let threshold = max_ttl.saturating_sub(1);
    env.storage().instance().extend_ttl(threshold, max_ttl);
}

fn read_key(env: &Env, key: &DataKey) -> Address {
    env.storage()
        .instance()
        .get(key)
        .unwrap_or_else(|| panic_with_error!(env, ForwarderError::NotInitialized))
}

fn require_initialized(env: &Env) {
    if !env.storage().instance().has(&DataKey::Admin)
        || !env.storage().instance().has(&DataKey::UsdcToken)
        || !env.storage().instance().has(&DataKey::FeeCollector)
        || !env.storage().instance().has(&DataKey::VeloceRouter)
    {
        panic_with_error!(env, ForwarderError::NotInitialized);
    }
}

#[contractimpl]
impl FeeForwarder {
    /// Atomically initializes the fee forwarder at deployment with `admin`, Stellar
    /// `usdc_token` SAC, relayer service `fee_collector`, and `veloce_router`.
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc_token: Address,
        fee_collector: Address,
        veloce_router: Address,
    ) {
        if env.storage().instance().has(&DataKey::Admin)
            || env.storage().instance().has(&DataKey::UsdcToken)
            || env.storage().instance().has(&DataKey::FeeCollector)
            || env.storage().instance().has(&DataKey::VeloceRouter)
        {
            panic_with_error!(&env, ForwarderError::AlreadyInitialized);
        }

        let forwarder = env.current_contract_address();
        if usdc_token == fee_collector
            || usdc_token == veloce_router
            || fee_collector == veloce_router
            || usdc_token == forwarder
            || fee_collector == forwarder
            || veloce_router == forwarder
            || admin == forwarder
        {
            panic_with_error!(&env, ForwarderError::InvalidConfiguration);
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::UsdcToken, &usdc_token);
        env.storage()
            .instance()
            .set(&DataKey::FeeCollector, &fee_collector);
        env.storage()
            .instance()
            .set(&DataKey::VeloceRouter, &veloce_router);
        extend_instance_to_max(&env);

        ForwarderInitialized {
            admin,
            usdc_token,
            fee_collector,
            veloce_router,
        }
        .publish(&env);
    }

    pub fn admin(env: Env) -> Address {
        read_key(&env, &DataKey::Admin)
    }

    pub fn usdc_token(env: Env) -> Address {
        read_key(&env, &DataKey::UsdcToken)
    }

    pub fn fee_collector(env: Env) -> Address {
        read_key(&env, &DataKey::FeeCollector)
    }

    pub fn veloce_router(env: Env) -> Address {
        read_key(&env, &DataKey::VeloceRouter)
    }

    pub fn bump_instance_ttl(env: Env) {
        let admin = read_key(&env, &DataKey::Admin);
        admin.require_auth();
        extend_instance_to_max(&env);
    }

    /// Atomically collects an application-level USDC service fee to `fee_collector`
    /// and forwards `bridge_amount` to `VeloceRouter::bridge_usdc` while the relayer
    /// sponsors Stellar XLM network fees.
    #[allow(clippy::too_many_arguments)]
    pub fn forward_bridge(
        env: Env,
        sender: Address,
        bridge_amount: i128,
        fee_amount: i128,
        quote_expiry_ledger: u32,
        destination_domain: u32,
        recipient: BytesN<20>,
        max_cctp_fee: i128,
        min_finality_threshold: u32,
    ) {
        sender.require_auth();
        require_initialized(&env);

        if env.ledger().sequence() > quote_expiry_ledger {
            panic_with_error!(&env, ForwarderError::QuoteExpired);
        }

        if fee_amount <= 0 {
            panic_with_error!(&env, ForwarderError::InvalidFeeAmount);
        }

        if destination_domain != BASE_SEPOLIA_CCTP_DOMAIN {
            panic_with_error!(&env, ForwarderError::InvalidDestinationDomain);
        }

        if recipient.to_array() == [0u8; 20] {
            panic_with_error!(&env, ForwarderError::ZeroRecipient);
        }

        if bridge_amount <= 0 || bridge_amount.checked_add(fee_amount).is_none() {
            panic_with_error!(&env, ForwarderError::InvalidAmount);
        }
        if bridge_amount < STROOPS_PER_CANONICAL_UNIT
            || bridge_amount % STROOPS_PER_CANONICAL_UNIT != 0
        {
            panic_with_error!(&env, ForwarderError::InvalidPrecision);
        }

        if max_cctp_fee < 0
            || max_cctp_fee >= bridge_amount
            || max_cctp_fee % STROOPS_PER_CANONICAL_UNIT != 0
        {
            panic_with_error!(&env, ForwarderError::InvalidMaxFee);
        }

        if min_finality_threshold != CCTP_STANDARD_FINALITY_THRESHOLD {
            panic_with_error!(&env, ForwarderError::InvalidFinalityThreshold);
        }

        let usdc_token = read_key(&env, &DataKey::UsdcToken);
        let fee_collector = read_key(&env, &DataKey::FeeCollector);
        let veloce_router = read_key(&env, &DataKey::VeloceRouter);
        let forwarder = env.current_contract_address();

        let token_client = token::Client::new(&env, &usdc_token);
        let pre_balance = token_client.balance(&forwarder);

        token_client.transfer(&sender, &fee_collector, &fee_amount);
        token_client.transfer(&sender, &forwarder, &bridge_amount);

        let live_until_ledger = env.ledger().sequence();
        token_client.approve(&forwarder, &veloce_router, &bridge_amount, &live_until_ledger);

        // Authorize the downstream USDC_SAC::transfer(forwarder -> veloce_router) invoked by VeloceRouter.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: usdc_token.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: vec![
                        &env,
                        forwarder.clone().into_val(&env),
                        veloce_router.clone().into_val(&env),
                        bridge_amount.into_val(&env),
                    ],
                },
                sub_invocations: vec![&env],
            }),
        ]);

        let router_client = VeloceRouterClient::new(&env, &veloce_router);
        router_client.bridge_usdc(
            &forwarder,
            &bridge_amount,
            &destination_domain,
            &recipient,
            &max_cctp_fee,
            &min_finality_threshold,
        );

        let post_balance = token_client.balance(&forwarder);
        if post_balance != pre_balance {
            panic_with_error!(&env, ForwarderError::BalanceConservationFailed);
        }

        if token_client.allowance(&forwarder, &veloce_router) != 0 {
            token_client.approve(&forwarder, &veloce_router, &0, &live_until_ledger);
        }

        extend_instance_to_max(&env);

        FeeForwardedBridge {
            sender,
            fee_collector,
            veloce_router,
            destination_domain,
            recipient,
            bridge_amount,
            fee_amount,
            quote_expiry_ledger,
            max_cctp_fee,
            min_finality_threshold,
        }
        .publish(&env);
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::{
        testutils::{
            Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, Ledger as _,
        },
        token::{Client as TokenClient, StellarAssetClient},
        vec, Env, IntoVal, Symbol,
    };

    mod mock_router {
        #![allow(clippy::too_many_arguments)]

        use soroban_sdk::{contract, contractimpl, contracttype, token, Address, BytesN, Env};

        #[contracttype]
        #[derive(Clone, Debug, Eq, PartialEq)]
        pub struct MockRouterCall {
            pub sender: Address,
            pub amount: i128,
            pub destination_domain: u32,
            pub recipient: BytesN<20>,
            pub max_cctp_fee: i128,
            pub min_finality_threshold: u32,
        }

        #[contracttype]
        #[derive(Clone, Debug)]
        pub enum MockKey {
            UsdcToken,
            ShouldFail,
            PartialPullAmount,
            SkipPull,
            LastCall,
        }

        #[contract]
        pub struct MockVeloceRouter;

        #[contractimpl]
        impl MockVeloceRouter {
            pub fn __constructor(env: Env, usdc_token: Address) {
                env.storage().instance().set(&MockKey::UsdcToken, &usdc_token);
            }

            pub fn configure_fail(env: Env, should_fail: bool) {
                env.storage().instance().set(&MockKey::ShouldFail, &should_fail);
                env.storage().instance().remove(&MockKey::PartialPullAmount);
                env.storage().instance().remove(&MockKey::SkipPull);
            }

            pub fn configure_partial_pull(env: Env, pull_amount: i128) {
                env.storage()
                    .instance()
                    .set(&MockKey::PartialPullAmount, &pull_amount);
            }

            pub fn configure_skip_pull(env: Env, skip: bool) {
                env.storage().instance().set(&MockKey::SkipPull, &skip);
            }

            pub fn last_call(env: Env) -> Option<MockRouterCall> {
                env.storage().instance().get(&MockKey::LastCall)
            }

            pub fn bridge_usdc(
                env: Env,
                sender: Address,
                amount: i128,
                destination_domain: u32,
                recipient: BytesN<20>,
                max_cctp_fee: i128,
                min_finality_threshold: u32,
            ) {
                sender.require_auth();

                if env
                    .storage()
                    .instance()
                    .get(&MockKey::ShouldFail)
                    .unwrap_or(false)
                {
                    panic!("mock router failure");
                }

                let skip_pull = env
                    .storage()
                    .instance()
                    .get(&MockKey::SkipPull)
                    .unwrap_or(false);
                if !skip_pull {
                    let pull_amount: i128 = env
                        .storage()
                        .instance()
                        .get(&MockKey::PartialPullAmount)
                        .unwrap_or(amount);
                    let router = env.current_contract_address();
                    let usdc: Address = env
                        .storage()
                        .instance()
                        .get(&MockKey::UsdcToken)
                        .expect("usdc configured");
                    let sac = token::Client::new(&env, &usdc);
                    sac.transfer(&sender, &router, &pull_amount);
                }

                env.storage().instance().set(
                    &MockKey::LastCall,
                    &MockRouterCall {
                        sender,
                        amount,
                        destination_domain,
                        recipient,
                        max_cctp_fee,
                        min_finality_threshold,
                    },
                );
            }
        }
    }

    use mock_router::{MockVeloceRouter, MockVeloceRouterArgs, MockVeloceRouterClient};

    struct TestFixture {
        env: Env,
        forwarder: FeeForwarderClient<'static>,
        router: MockVeloceRouterClient<'static>,
        token: TokenClient<'static>,
        admin: Address,
        fee_collector: Address,
        sender: Address,
        usdc_address: Address,
    }

    fn setup() -> TestFixture {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 1_000;
        });

        let admin = Address::generate(&env);
        let fee_collector = Address::generate(&env);
        let sender = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(token_admin);
        let usdc_address = sac.address();
        let stellar_asset = StellarAssetClient::new(&env, &usdc_address);
        let token = TokenClient::new(&env, &usdc_address);
        stellar_asset.mint(&sender, &500_0000000);

        let router_id = env.register(
            MockVeloceRouter,
            MockVeloceRouterArgs::__constructor(&usdc_address),
        );
        let router = MockVeloceRouterClient::new(&env, &router_id);

        let forwarder_id = env.register(
            FeeForwarder,
            FeeForwarderArgs::__constructor(&admin, &usdc_address, &fee_collector, &router_id),
        );
        let forwarder = FeeForwarderClient::new(&env, &forwarder_id);

        TestFixture {
            env,
            forwarder,
            router,
            token,
            admin,
            fee_collector,
            sender,
            usdc_address,
        }
    }

    fn sample_recipient(env: &Env) -> BytesN<20> {
        BytesN::from_array(
            env,
            &[
                0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
                0x00, 0x11, 0x22, 0x33, 0x44, 0x55,
            ],
        )
    }

    #[test]
    fn constructor_sets_config_and_getters() {
        let fx = setup();
        assert_eq!(fx.forwarder.admin(), fx.admin);
        assert_eq!(fx.forwarder.usdc_token(), fx.usdc_address);
        assert_eq!(fx.forwarder.fee_collector(), fx.fee_collector);
        assert_eq!(fx.forwarder.veloce_router(), fx.router.address);
    }

    #[test]
    #[should_panic]
    fn deployment_without_constructor_args_rejected() {
        let env = Env::default();
        env.register(FeeForwarder, ());
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn constructor_rejects_duplicate_usdc_and_collector() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let shared = Address::generate(&env);
        let router = Address::generate(&env);
        env.register(
            FeeForwarder,
            FeeForwarderArgs::__constructor(&admin, &shared, &shared, &router),
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn constructor_rejects_duplicate_collector_and_router() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let usdc = Address::generate(&env);
        let shared = Address::generate(&env);
        env.register(
            FeeForwarder,
            FeeForwarderArgs::__constructor(&admin, &usdc, &shared, &shared),
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn constructor_rejects_forwarder_self_reference() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let usdc = Address::generate(&env);
        let collector = Address::generate(&env);
        let forwarder_id = Address::generate(&env);
        env.register_at(
            &forwarder_id,
            FeeForwarder,
            FeeForwarderArgs::__constructor(&admin, &usdc, &collector, &forwarder_id),
        );
    }

    #[test]
    fn forward_bridge_transfers_fee_and_bridges_conserving_balance_and_zero_allowance() {
        let fx = setup();
        let recipient = sample_recipient(&fx.env);
        let bridge_amount = 25_0000000_i128;
        let fee_amount = 1_5000000_i128;
        let expiry = 1_050_u32;
        let max_cctp_fee = 50000_i128;

        let events_before = fx.env.events().all().events().len();

        fx.forwarder.forward_bridge(
            &fx.sender,
            &bridge_amount,
            &fee_amount,
            &expiry,
            &BASE_SEPOLIA_CCTP_DOMAIN,
            &recipient,
            &max_cctp_fee,
            &CCTP_STANDARD_FINALITY_THRESHOLD,
        );

        assert!(fx.env.events().all().events().len() > events_before);

        assert_eq!(
            fx.env.auths(),
            std::vec![(
                fx.sender.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        fx.forwarder.address.clone(),
                        Symbol::new(&fx.env, "forward_bridge"),
                        vec![
                            &fx.env,
                            fx.sender.into_val(&fx.env),
                            bridge_amount.into_val(&fx.env),
                            fee_amount.into_val(&fx.env),
                            expiry.into_val(&fx.env),
                            BASE_SEPOLIA_CCTP_DOMAIN.into_val(&fx.env),
                            recipient.into_val(&fx.env),
                            max_cctp_fee.into_val(&fx.env),
                            CCTP_STANDARD_FINALITY_THRESHOLD.into_val(&fx.env),
                        ],
                    )),
                    sub_invocations: std::vec![
                        AuthorizedInvocation {
                            function: AuthorizedFunction::Contract((
                                fx.usdc_address.clone(),
                                Symbol::new(&fx.env, "transfer"),
                                vec![
                                    &fx.env,
                                    fx.sender.into_val(&fx.env),
                                    fx.fee_collector.clone().into_val(&fx.env),
                                    fee_amount.into_val(&fx.env),
                                ],
                            )),
                            sub_invocations: std::vec![],
                        },
                        AuthorizedInvocation {
                            function: AuthorizedFunction::Contract((
                                fx.usdc_address.clone(),
                                Symbol::new(&fx.env, "transfer"),
                                vec![
                                    &fx.env,
                                    fx.sender.into_val(&fx.env),
                                    fx.forwarder.address.clone().into_val(&fx.env),
                                    bridge_amount.into_val(&fx.env),
                                ],
                            )),
                            sub_invocations: std::vec![],
                        },
                    ],
                }
            )]
        );

        assert_eq!(
            fx.token.balance(&fx.sender),
            500_0000000 - bridge_amount - fee_amount
        );
        assert_eq!(fx.token.balance(&fx.fee_collector), fee_amount);
        assert_eq!(fx.token.balance(&fx.forwarder.address), 0);
        assert_eq!(fx.token.balance(&fx.router.address), bridge_amount);
        assert_eq!(
            fx.token.allowance(&fx.forwarder.address, &fx.router.address),
            0
        );

        let recorded = fx.router.last_call().expect("router invoked");
        assert_eq!(recorded.sender, fx.forwarder.address);
        assert_eq!(recorded.amount, bridge_amount);
        assert_eq!(recorded.destination_domain, BASE_SEPOLIA_CCTP_DOMAIN);
        assert_eq!(recorded.recipient, recipient);
        assert_eq!(recorded.max_cctp_fee, max_cctp_fee);
        assert_eq!(
            recorded.min_finality_threshold,
            CCTP_STANDARD_FINALITY_THRESHOLD
        );
    }

    #[test]
    fn expired_quote_invalid_fee_precision_and_domain_rejected() {
        let fx = setup();
        let recipient = sample_recipient(&fx.env);

        // Expired quote (ledger sequence = 1_000 > expiry = 999)
        assert_eq!(
            fx.forwarder
                .try_forward_bridge(
                    &fx.sender,
                    &10_0000000,
                    &1_0000000,
                    &999,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &recipient,
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            ForwarderError::QuoteExpired.into()
        );

        // Zero or negative service fee rejected
        for bad_fee in [0_i128, -100_i128] {
            assert_eq!(
                fx.forwarder
                    .try_forward_bridge(
                        &fx.sender,
                        &10_0000000,
                        &bad_fee,
                        &1_050,
                        &BASE_SEPOLIA_CCTP_DOMAIN,
                        &recipient,
                        &0,
                        &CCTP_STANDARD_FINALITY_THRESHOLD,
                    )
                    .unwrap_err()
                    .unwrap(),
                ForwarderError::InvalidFeeAmount.into()
            );
        }

        // Precision / invalid amount / domain / recipient / finality
        assert_eq!(
            fx.forwarder
                .try_forward_bridge(
                    &fx.sender,
                    &10_0000001,
                    &1_0000000,
                    &1_050,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &recipient,
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            ForwarderError::InvalidPrecision.into()
        );
        assert_eq!(
            fx.forwarder
                .try_forward_bridge(
                    &fx.sender,
                    &10_0000000,
                    &1_0000000,
                    &1_050,
                    &0,
                    &recipient,
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            ForwarderError::InvalidDestinationDomain.into()
        );
        assert_eq!(
            fx.forwarder
                .try_forward_bridge(
                    &fx.sender,
                    &10_0000000,
                    &1_0000000,
                    &1_050,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &BytesN::from_array(&fx.env, &[0u8; 20]),
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            ForwarderError::ZeroRecipient.into()
        );
    }

    #[test]
    fn non_mocked_auth_verifies_contract_auth_and_sender_sub_invocations() {
        let env = Env::default();
        env.ledger().with_mut(|li| {
            li.sequence_number = 2_000;
        });
        let admin = Address::generate(&env);
        let fee_collector = Address::generate(&env);
        let sender = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
        let usdc_address = sac.address();
        let stellar_asset = StellarAssetClient::new(&env, &usdc_address);
        let token = TokenClient::new(&env, &usdc_address);
        stellar_asset
            .mock_auths(&[soroban_sdk::testutils::MockAuth {
                address: &token_admin,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &usdc_address,
                    fn_name: "mint",
                    args: vec![&env, sender.into_val(&env), 100_0000000_i128.into_val(&env)],
                    sub_invokes: &[],
                },
            }])
            .mint(&sender, &100_0000000);

        let router_id = env.register(
            MockVeloceRouter,
            MockVeloceRouterArgs::__constructor(&usdc_address),
        );
        let forwarder_id = env.register(
            FeeForwarder,
            FeeForwarderArgs::__constructor(&admin, &usdc_address, &fee_collector, &router_id),
        );
        let forwarder = FeeForwarderClient::new(&env, &forwarder_id);
        let recipient = sample_recipient(&env);

        // Unauthenticated call fails.
        assert!(forwarder
            .try_forward_bridge(
                &sender,
                &10_0000000,
                &5000000,
                &2_050,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .is_err());

        // Authorized root + both USDC_SAC transfers succeeds; FeeForwarder::authorize_as_current_contract
        // handles downstream transfer(forwarder -> router) without sender needing to authorize it.
        forwarder
            .mock_auths(&[soroban_sdk::testutils::MockAuth {
                address: &sender,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &forwarder_id,
                    fn_name: "forward_bridge",
                    args: vec![
                        &env,
                        sender.into_val(&env),
                        10_0000000_i128.into_val(&env),
                        5000000_i128.into_val(&env),
                        2_050_u32.into_val(&env),
                        BASE_SEPOLIA_CCTP_DOMAIN.into_val(&env),
                        recipient.into_val(&env),
                        0_i128.into_val(&env),
                        CCTP_STANDARD_FINALITY_THRESHOLD.into_val(&env),
                    ],
                    sub_invokes: &[
                        soroban_sdk::testutils::MockAuthInvoke {
                            contract: &usdc_address,
                            fn_name: "transfer",
                            args: vec![
                                &env,
                                sender.into_val(&env),
                                fee_collector.into_val(&env),
                                5000000_i128.into_val(&env),
                            ],
                            sub_invokes: &[],
                        },
                        soroban_sdk::testutils::MockAuthInvoke {
                            contract: &usdc_address,
                            fn_name: "transfer",
                            args: vec![
                                &env,
                                sender.into_val(&env),
                                forwarder_id.into_val(&env),
                                10_0000000_i128.into_val(&env),
                            ],
                            sub_invokes: &[],
                        },
                    ],
                },
            }])
            .forward_bridge(
                &sender,
                &10_0000000,
                &5000000,
                &2_050,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            );

        assert_eq!(token.balance(&sender), 89_5000000);
        assert_eq!(token.balance(&fee_collector), 5000000);
        assert_eq!(token.balance(&forwarder_id), 0);
        assert_eq!(token.balance(&router_id), 10_0000000);
        assert_eq!(token.allowance(&forwarder_id, &router_id), 0);
    }

    #[test]
    fn failed_partial_or_skipped_router_reverts_atomically_including_fee() {
        let fx = setup();
        let recipient = sample_recipient(&fx.env);
        let initial_sender = fx.token.balance(&fx.sender);
        let events_before = fx.env.events().all().events().len();

        // 1. Router panic rolls back fee transfer and bridge transfer.
        fx.router.configure_fail(&true);
        assert!(fx
            .forwarder
            .try_forward_bridge(
                &fx.sender,
                &20_0000000,
                &1_0000000,
                &1_050,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .is_err());
        assert_eq!(fx.token.balance(&fx.sender), initial_sender);
        assert_eq!(fx.token.balance(&fx.fee_collector), 0);
        assert_eq!(fx.token.balance(&fx.forwarder.address), 0);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(fx.env.events().all().events().len(), events_before);

        // 2. Partial pull is rejected at the Soroban host auth boundary because
        // `authorize_as_current_contract` binds the exact `bridge_amount`, rolling back all transfers.
        fx.router.configure_fail(&false);
        fx.router.configure_partial_pull(&5_0000000);
        let partial_res = fx.forwarder.try_forward_bridge(
            &fx.sender,
            &20_0000000,
            &1_0000000,
            &1_050,
            &BASE_SEPOLIA_CCTP_DOMAIN,
            &recipient,
            &0,
            &CCTP_STANDARD_FINALITY_THRESHOLD,
        );
        assert!(partial_res.is_err());
        assert_eq!(fx.token.balance(&fx.sender), initial_sender);
        assert_eq!(fx.token.balance(&fx.fee_collector), 0);
        assert_eq!(fx.token.balance(&fx.forwarder.address), 0);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(
            fx.token.allowance(&fx.forwarder.address, &fx.router.address),
            0
        );

        // 3. Skipped pull violates balance conservation and leaves zero allowance.
        fx.router.configure_skip_pull(&true);
        let err_skip = fx
            .forwarder
            .try_forward_bridge(
                &fx.sender,
                &20_0000000,
                &1_0000000,
                &1_050,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err_skip, ForwarderError::BalanceConservationFailed.into());
        assert_eq!(fx.token.balance(&fx.sender), initial_sender);
        assert_eq!(fx.token.balance(&fx.fee_collector), 0);
        assert_eq!(fx.token.balance(&fx.forwarder.address), 0);
        assert_eq!(
            fx.token.allowance(&fx.forwarder.address, &fx.router.address),
            0
        );
    }
}

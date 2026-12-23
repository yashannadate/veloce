#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env,
};

/// Base Sepolia official Circle CCTP V2 destination domain ID.
pub const BASE_SEPOLIA_CCTP_DOMAIN: u32 = 6;

/// Circle CCTP V2 standard finality threshold enforced on Stellar outbound burns.
pub const CCTP_STANDARD_FINALITY_THRESHOLD: u32 = 2000;

/// Scale factor between Stellar USDC SAC (7 decimals) and CCTP canonical EVM USDC (6 decimals).
pub const STROOPS_PER_CANONICAL_UNIT: i128 = 10;

mod cctp_interface {
    #![allow(clippy::too_many_arguments)]

    use soroban_sdk::{contractclient, Address, BytesN, Env};

    /// Authoritative Circle `TokenMessengerMinter` Soroban interface on Stellar Testnet
    /// (`CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`).
    #[contractclient(name = "TokenMessengerMinterClient")]
    pub trait TokenMessengerMinterInterface {
        fn deposit_for_burn(
            env: Env,
            caller: Address,
            amount: i128,
            destination_domain: u32,
            mint_recipient: BytesN<32>,
            burn_token: Address,
            destination_caller: BytesN<32>,
            max_fee: i128,
            min_finality_threshold: u32,
        );

        fn get_min_fee_amount(env: Env, burn_token: Address, amount: i128) -> i128;
    }
}

pub use cctp_interface::{TokenMessengerMinterClient, TokenMessengerMinterInterface};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    UsdcToken,
    TokenMessengerMinter,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RouterError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidDestinationDomain = 3,
    ZeroRecipient = 4,
    InvalidAmount = 5,
    InvalidPrecision = 6,
    InvalidMaxFee = 7,
    InsufficientMaxFee = 8,
    InvalidFinalityThreshold = 9,
    InvalidConfiguration = 10,
    BalanceConservationFailed = 11,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterInitialized {
    #[topic]
    pub admin: Address,
    pub usdc_token: Address,
    pub token_messenger_minter: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BridgeInitiated {
    #[topic]
    pub sender: Address,
    pub destination_domain: u32,
    pub recipient: BytesN<20>,
    pub mint_recipient: BytesN<32>,
    pub amount_7dec: i128,
    pub amount_6dec: i128,
    pub max_cctp_fee: i128,
    pub min_finality_threshold: u32,
}

#[contract]
pub struct VeloceRouter;

fn max_ttl_params(env: &Env) -> (u32, u32) {
    let max_ttl = env.storage().max_ttl();
    let threshold = max_ttl.saturating_sub(1);
    (threshold, max_ttl)
}

fn extend_instance_to_max(env: &Env) {
    let (threshold, max_ttl) = max_ttl_params(env);
    env.storage().instance().extend_ttl(threshold, max_ttl);
}

fn read_admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, RouterError::NotInitialized))
}

fn read_usdc_token(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::UsdcToken)
        .unwrap_or_else(|| panic_with_error!(env, RouterError::NotInitialized))
}

fn read_token_messenger_minter(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::TokenMessengerMinter)
        .unwrap_or_else(|| panic_with_error!(env, RouterError::NotInitialized))
}

fn require_initialized(env: &Env) {
    if !env.storage().instance().has(&DataKey::Admin)
        || !env.storage().instance().has(&DataKey::UsdcToken)
        || !env.storage().instance().has(&DataKey::TokenMessengerMinter)
    {
        panic_with_error!(env, RouterError::NotInitialized);
    }
}

fn left_pad_evm_address(env: &Env, evm_addr: &BytesN<20>) -> BytesN<32> {
    let mut padded = [0u8; 32];
    let raw = evm_addr.to_array();
    padded[12..32].copy_from_slice(&raw);
    BytesN::from_array(env, &padded)
}

#[contractimpl]
impl VeloceRouter {
    /// Atomically initializes the router at deployment with `admin`, Stellar `usdc_token` SAC,
    /// and Circle's `token_messenger_minter` contract address.
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc_token: Address,
        token_messenger_minter: Address,
    ) {
        if env.storage().instance().has(&DataKey::Admin)
            || env.storage().instance().has(&DataKey::UsdcToken)
            || env.storage().instance().has(&DataKey::TokenMessengerMinter)
        {
            panic_with_error!(&env, RouterError::AlreadyInitialized);
        }

        let router = env.current_contract_address();
        if usdc_token == token_messenger_minter
            || usdc_token == router
            || token_messenger_minter == router
            || admin == router
        {
            panic_with_error!(&env, RouterError::InvalidConfiguration);
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::UsdcToken, &usdc_token);
        env.storage()
            .instance()
            .set(&DataKey::TokenMessengerMinter, &token_messenger_minter);
        extend_instance_to_max(&env);

        RouterInitialized {
            admin,
            usdc_token,
            token_messenger_minter,
        }
        .publish(&env);
    }

    pub fn admin(env: Env) -> Address {
        read_admin(&env)
    }

    pub fn usdc_token(env: Env) -> Address {
        read_usdc_token(&env)
    }

    pub fn token_messenger_minter(env: Env) -> Address {
        read_token_messenger_minter(&env)
    }

    pub fn bump_instance_ttl(env: Env) {
        let admin = read_admin(&env);
        admin.require_auth();
        extend_instance_to_max(&env);
    }

    /// Atomically pulls 7-decimal USDC from `sender`, approves Circle's
    /// `TokenMessengerMinter` for the current ledger, and invokes `deposit_for_burn`
    /// targeting an ordinary Base Sepolia `0x...` (`BytesN<20>`) recipient.
    ///
    /// Precision rule: `amount` and `max_cctp_fee` are denominated in 7-decimal
    /// Stellar stroops and must be exact multiples of `10` so conversion to
    /// Base Sepolia 6-decimal USDC (`amount / 10`) loses zero dust.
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
        require_initialized(&env);

        if destination_domain != BASE_SEPOLIA_CCTP_DOMAIN {
            panic_with_error!(&env, RouterError::InvalidDestinationDomain);
        }

        if recipient.to_array() == [0u8; 20] {
            panic_with_error!(&env, RouterError::ZeroRecipient);
        }

        if amount <= 0 {
            panic_with_error!(&env, RouterError::InvalidAmount);
        }
        if amount < STROOPS_PER_CANONICAL_UNIT || amount % STROOPS_PER_CANONICAL_UNIT != 0 {
            panic_with_error!(&env, RouterError::InvalidPrecision);
        }

        if max_cctp_fee < 0
            || max_cctp_fee >= amount
            || max_cctp_fee % STROOPS_PER_CANONICAL_UNIT != 0
        {
            panic_with_error!(&env, RouterError::InvalidMaxFee);
        }

        if min_finality_threshold != CCTP_STANDARD_FINALITY_THRESHOLD {
            panic_with_error!(&env, RouterError::InvalidFinalityThreshold);
        }

        let usdc_token = read_usdc_token(&env);
        let token_messenger_minter = read_token_messenger_minter(&env);
        let router = env.current_contract_address();

        let messenger = TokenMessengerMinterClient::new(&env, &token_messenger_minter);
        let min_fee = messenger.get_min_fee_amount(&usdc_token, &amount);
        if max_cctp_fee < min_fee {
            panic_with_error!(&env, RouterError::InsufficientMaxFee);
        }

        let mint_recipient = left_pad_evm_address(&env, &recipient);
        let destination_caller = BytesN::from_array(&env, &[0u8; 32]);

        let token_client = token::Client::new(&env, &usdc_token);
        let pre_balance = token_client.balance(&router);
        token_client.transfer(&sender, &router, &amount);

        // Single-ledger approval consumed immediately by `TokenMessengerMinter::deposit_for_burn`.
        let live_until_ledger = env.ledger().sequence();
        token_client.approve(&router, &token_messenger_minter, &amount, &live_until_ledger);

        messenger.deposit_for_burn(
            &router,
            &amount,
            &destination_domain,
            &mint_recipient,
            &usdc_token,
            &destination_caller,
            &max_cctp_fee,
            &min_finality_threshold,
        );

        let post_balance = token_client.balance(&router);
        if post_balance != pre_balance {
            panic_with_error!(&env, RouterError::BalanceConservationFailed);
        }

        if token_client.allowance(&router, &token_messenger_minter) != 0 {
            token_client.approve(&router, &token_messenger_minter, &0, &live_until_ledger);
        }

        extend_instance_to_max(&env);

        BridgeInitiated {
            sender,
            destination_domain,
            recipient,
            mint_recipient,
            amount_7dec: amount,
            amount_6dec: amount / STROOPS_PER_CANONICAL_UNIT,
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
        testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _},
        token::{Client as TokenClient, StellarAssetClient},
        vec, Env, IntoVal, Symbol,
    };

    mod mock_messenger {
        #![allow(clippy::too_many_arguments)]

        use soroban_sdk::{contract, contractimpl, contracttype, token, Address, BytesN, Env};

        #[contracttype]
        #[derive(Clone, Debug, Eq, PartialEq)]
        pub struct MockMessengerCall {
            pub caller: Address,
            pub amount: i128,
            pub destination_domain: u32,
            pub mint_recipient: BytesN<32>,
            pub burn_token: Address,
            pub destination_caller: BytesN<32>,
            pub max_fee: i128,
            pub min_finality_threshold: u32,
        }

        #[contracttype]
        #[derive(Clone, Debug)]
        pub enum MockKey {
            MinFee,
            ShouldFail,
            PartialPullNumerator,
            SkipPull,
            LastCall,
        }

        #[contract]
        pub struct MockTokenMessengerMinter;

        #[contractimpl]
        impl MockTokenMessengerMinter {
            pub fn configure(env: Env, min_fee: i128, should_fail: bool) {
                env.storage().instance().set(&MockKey::MinFee, &min_fee);
                env.storage()
                    .instance()
                    .set(&MockKey::ShouldFail, &should_fail);
                env.storage()
                    .instance()
                    .remove(&MockKey::PartialPullNumerator);
                env.storage().instance().remove(&MockKey::SkipPull);
            }

            pub fn configure_partial_pull(env: Env, pull_numerator: i128) {
                env.storage()
                    .instance()
                    .set(&MockKey::PartialPullNumerator, &pull_numerator);
            }

            pub fn configure_skip_pull(env: Env, skip_pull: bool) {
                env.storage()
                    .instance()
                    .set(&MockKey::SkipPull, &skip_pull);
            }

            pub fn last_call(env: Env) -> Option<MockMessengerCall> {
                env.storage().instance().get(&MockKey::LastCall)
            }

            pub fn get_min_fee_amount(env: Env, _burn_token: Address, _amount: i128) -> i128 {
                env.storage()
                    .instance()
                    .get(&MockKey::MinFee)
                    .unwrap_or(0_i128)
            }

            pub fn deposit_for_burn(
                env: Env,
                caller: Address,
                amount: i128,
                destination_domain: u32,
                mint_recipient: BytesN<32>,
                burn_token: Address,
                destination_caller: BytesN<32>,
                max_fee: i128,
                min_finality_threshold: u32,
            ) {
                caller.require_auth();

                let should_fail: bool = env
                    .storage()
                    .instance()
                    .get(&MockKey::ShouldFail)
                    .unwrap_or(false);
                if should_fail {
                    panic!("mock CCTP deposit_for_burn failure");
                }

                let skip_pull: bool = env
                    .storage()
                    .instance()
                    .get(&MockKey::SkipPull)
                    .unwrap_or(false);
                if !skip_pull {
                    let pull_amount: i128 = env
                        .storage()
                        .instance()
                        .get(&MockKey::PartialPullNumerator)
                        .unwrap_or(amount);

                    let messenger = env.current_contract_address();
                    let sac = token::Client::new(&env, &burn_token);
                    sac.transfer_from(&messenger, &caller, &messenger, &pull_amount);
                }

                env.storage().instance().set(
                    &MockKey::LastCall,
                    &MockMessengerCall {
                        caller,
                        amount,
                        destination_domain,
                        mint_recipient,
                        burn_token,
                        destination_caller,
                        max_fee,
                        min_finality_threshold,
                    },
                );
            }
        }
    }

    use mock_messenger::{MockTokenMessengerMinter, MockTokenMessengerMinterClient};

    struct TestFixture {
        env: Env,
        router: VeloceRouterClient<'static>,
        messenger: MockTokenMessengerMinterClient<'static>,
        token: TokenClient<'static>,
        admin: Address,
        user: Address,
        usdc_address: Address,
    }

    fn setup() -> TestFixture {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(token_admin);
        let usdc_address = sac.address();
        let stellar_asset = StellarAssetClient::new(&env, &usdc_address);
        let token = TokenClient::new(&env, &usdc_address);
        stellar_asset.mint(&user, &500_0000000);

        let messenger_id = env.register(MockTokenMessengerMinter, ());
        let messenger = MockTokenMessengerMinterClient::new(&env, &messenger_id);
        messenger.configure(&0, &false);

        let router_id = env.register(
            VeloceRouter,
            VeloceRouterArgs::__constructor(&admin, &usdc_address, &messenger_id),
        );
        let router = VeloceRouterClient::new(&env, &router_id);

        TestFixture {
            env,
            router,
            messenger,
            token,
            admin,
            user,
            usdc_address,
        }
    }

    fn sample_evm_recipient(env: &Env) -> BytesN<20> {
        BytesN::from_array(
            env,
            &[
                0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee,
                0xff, 0x00, 0x12, 0x34, 0x56, 0x78,
            ],
        )
    }

    #[test]
    fn constructor_sets_immutable_config_and_getters() {
        let fx = setup();
        assert_eq!(fx.router.admin(), fx.admin);
        assert_eq!(fx.router.usdc_token(), fx.usdc_address);
        assert_eq!(fx.router.token_messenger_minter(), fx.messenger.address);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn constructor_rejects_same_usdc_and_messenger() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let shared = Address::generate(&env);
        env.register(
            VeloceRouter,
            VeloceRouterArgs::__constructor(&admin, &shared, &shared),
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn constructor_rejects_usdc_matching_router_address() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let router_id = Address::generate(&env);
        let messenger = Address::generate(&env);
        env.register_at(
            &router_id,
            VeloceRouter,
            VeloceRouterArgs::__constructor(&admin, &router_id, &messenger),
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn constructor_rejects_messenger_matching_router_address() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let router_id = Address::generate(&env);
        let usdc = Address::generate(&env);
        env.register_at(
            &router_id,
            VeloceRouter,
            VeloceRouterArgs::__constructor(&admin, &usdc, &router_id),
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn constructor_rejects_admin_matching_router_address() {
        let env = Env::default();
        let router_id = Address::generate(&env);
        let usdc = Address::generate(&env);
        let messenger = Address::generate(&env);
        env.register_at(
            &router_id,
            VeloceRouter,
            VeloceRouterArgs::__constructor(&router_id, &usdc, &messenger),
        );
    }

    #[test]
    #[should_panic]
    fn deployment_without_constructor_args_rejected() {
        let env = Env::default();
        env.register(VeloceRouter, ());
    }

    #[test]
    fn bridge_usdc_succeeds_and_converts_precision() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);
        let amount_7dec = 10_5000000_i128; // 10.500000 USDC -> 10_500_000 (6 decimals)
        let max_fee = 50000_i128; // 0.005000 USDC

        fx.messenger.configure(&10000, &false);

        let events_before = fx.env.events().all().events().len();

        fx.router.bridge_usdc(
            &fx.user,
            &amount_7dec,
            &BASE_SEPOLIA_CCTP_DOMAIN,
            &recipient,
            &max_fee,
            &CCTP_STANDARD_FINALITY_THRESHOLD,
        );

        let events_after = fx.env.events().all().events().len();
        assert!(events_after > events_before);

        assert_eq!(
            fx.env.auths(),
            std::vec![(
                fx.user.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        fx.router.address.clone(),
                        Symbol::new(&fx.env, "bridge_usdc"),
                        vec![
                            &fx.env,
                            fx.user.into_val(&fx.env),
                            amount_7dec.into_val(&fx.env),
                            BASE_SEPOLIA_CCTP_DOMAIN.into_val(&fx.env),
                            recipient.into_val(&fx.env),
                            max_fee.into_val(&fx.env),
                            CCTP_STANDARD_FINALITY_THRESHOLD.into_val(&fx.env),
                        ],
                    )),
                    sub_invocations: std::vec![AuthorizedInvocation {
                        function: AuthorizedFunction::Contract((
                            fx.usdc_address.clone(),
                            Symbol::new(&fx.env, "transfer"),
                            vec![
                                &fx.env,
                                fx.user.into_val(&fx.env),
                                fx.router.address.clone().into_val(&fx.env),
                                amount_7dec.into_val(&fx.env),
                            ],
                        )),
                        sub_invocations: std::vec![],
                    }],
                }
            )]
        );

        assert_eq!(fx.token.balance(&fx.user), 500_0000000 - amount_7dec);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(fx.token.balance(&fx.messenger.address), amount_7dec);
        assert_eq!(
            fx.token.allowance(&fx.router.address, &fx.messenger.address),
            0
        );

        let recorded = fx.messenger.last_call().expect("messenger called");
        assert_eq!(recorded.caller, fx.router.address);
        assert_eq!(recorded.amount, amount_7dec);
        assert_eq!(recorded.destination_domain, BASE_SEPOLIA_CCTP_DOMAIN);
        assert_eq!(recorded.burn_token, fx.usdc_address);
        assert_eq!(recorded.destination_caller, BytesN::from_array(&fx.env, &[0u8; 32]));
        assert_eq!(recorded.max_fee, max_fee);
        assert_eq!(
            recorded.min_finality_threshold,
            CCTP_STANDARD_FINALITY_THRESHOLD
        );

        let expected_padded = left_pad_evm_address(&fx.env, &recipient);
        assert_eq!(recorded.mint_recipient, expected_padded);
    }

    #[test]
    fn invalid_amounts_precision_and_fees_rejected() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);

        for bad_amount in [0_i128, -10_0000000_i128] {
            assert_eq!(
                fx.router
                    .try_bridge_usdc(
                        &fx.user,
                        &bad_amount,
                        &BASE_SEPOLIA_CCTP_DOMAIN,
                        &recipient,
                        &0,
                        &CCTP_STANDARD_FINALITY_THRESHOLD,
                    )
                    .unwrap_err()
                    .unwrap(),
                RouterError::InvalidAmount.into()
            );
        }

        // Sub-6-decimal amounts (not divisible by 10 stroops) must be rejected cleanly.
        for bad_precision in [1_i128, 9_i128, 10_0000001_i128] {
            assert_eq!(
                fx.router
                    .try_bridge_usdc(
                        &fx.user,
                        &bad_precision,
                        &BASE_SEPOLIA_CCTP_DOMAIN,
                        &recipient,
                        &0,
                        &CCTP_STANDARD_FINALITY_THRESHOLD,
                    )
                    .unwrap_err()
                    .unwrap(),
                RouterError::InvalidPrecision.into()
            );
        }

        for bad_fee in [-10_i128, 10_0000000_i128, 10_0000010_i128, 15_i128] {
            assert_eq!(
                fx.router
                    .try_bridge_usdc(
                        &fx.user,
                        &10_0000000,
                        &BASE_SEPOLIA_CCTP_DOMAIN,
                        &recipient,
                        &bad_fee,
                        &CCTP_STANDARD_FINALITY_THRESHOLD,
                    )
                    .unwrap_err()
                    .unwrap(),
                RouterError::InvalidMaxFee.into()
            );
        }

        fx.messenger.configure(&50000, &false);
        assert_eq!(
            fx.router
                .try_bridge_usdc(
                    &fx.user,
                    &10_0000000,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &recipient,
                    &10000,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            RouterError::InsufficientMaxFee.into()
        );
    }

    #[test]
    fn invalid_domain_zero_recipient_and_finality_rejected() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);

        assert_eq!(
            fx.router
                .try_bridge_usdc(
                    &fx.user,
                    &10_0000000,
                    &0,
                    &recipient,
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            RouterError::InvalidDestinationDomain.into()
        );

        assert_eq!(
            fx.router
                .try_bridge_usdc(
                    &fx.user,
                    &10_0000000,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &BytesN::from_array(&fx.env, &[0u8; 20]),
                    &0,
                    &CCTP_STANDARD_FINALITY_THRESHOLD,
                )
                .unwrap_err()
                .unwrap(),
            RouterError::ZeroRecipient.into()
        );

        assert_eq!(
            fx.router
                .try_bridge_usdc(
                    &fx.user,
                    &10_0000000,
                    &BASE_SEPOLIA_CCTP_DOMAIN,
                    &recipient,
                    &0,
                    &1000,
                )
                .unwrap_err()
                .unwrap(),
            RouterError::InvalidFinalityThreshold.into()
        );
    }

    #[test]
    fn non_mocked_auth_enforces_root_and_nested_usdc_transfer() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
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
                    args: vec![&env, user.into_val(&env), 100_0000000_i128.into_val(&env)],
                    sub_invokes: &[],
                },
            }])
            .mint(&user, &100_0000000);

        let messenger_id = env.register(MockTokenMessengerMinter, ());
        let router_id = env.register(
            VeloceRouter,
            VeloceRouterArgs::__constructor(&admin, &usdc_address, &messenger_id),
        );
        let router = VeloceRouterClient::new(&env, &router_id);

        let recipient = sample_evm_recipient(&env);

        // 1. Missing all auth fails.
        assert!(router
            .try_bridge_usdc(
                &user,
                &10_0000000,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .is_err());

        // 2. Authorizing root bridge_usdc WITHOUT nested USDC transfer fails.
        assert!(router
            .mock_auths(&[soroban_sdk::testutils::MockAuth {
                address: &user,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &router_id,
                    fn_name: "bridge_usdc",
                    args: vec![
                        &env,
                        user.into_val(&env),
                        10_0000000_i128.into_val(&env),
                        BASE_SEPOLIA_CCTP_DOMAIN.into_val(&env),
                        recipient.into_val(&env),
                        0_i128.into_val(&env),
                        CCTP_STANDARD_FINALITY_THRESHOLD.into_val(&env),
                    ],
                    sub_invokes: &[],
                },
            }])
            .try_bridge_usdc(
                &user,
                &10_0000000,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .is_err());

        // 3. Authorizing root + nested USDC_SAC::transfer succeeds.
        router
            .mock_auths(&[soroban_sdk::testutils::MockAuth {
                address: &user,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &router_id,
                    fn_name: "bridge_usdc",
                    args: vec![
                        &env,
                        user.into_val(&env),
                        10_0000000_i128.into_val(&env),
                        BASE_SEPOLIA_CCTP_DOMAIN.into_val(&env),
                        recipient.into_val(&env),
                        0_i128.into_val(&env),
                        CCTP_STANDARD_FINALITY_THRESHOLD.into_val(&env),
                    ],
                    sub_invokes: &[soroban_sdk::testutils::MockAuthInvoke {
                        contract: &usdc_address,
                        fn_name: "transfer",
                        args: vec![
                            &env,
                            user.into_val(&env),
                            router_id.into_val(&env),
                            10_0000000_i128.into_val(&env),
                        ],
                        sub_invokes: &[],
                    }],
                },
            }])
            .bridge_usdc(
                &user,
                &10_0000000,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            );

        assert_eq!(token.balance(&user), 90_0000000);
        assert_eq!(token.balance(&messenger_id), 10_0000000);
    }

    #[test]
    fn failed_cctp_call_reverts_atomically() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);
        let initial_balance = fx.token.balance(&fx.user);
        let events_before = fx.env.events().all().events().len();

        fx.messenger.configure(&0, &true);

        let res = fx.router.try_bridge_usdc(
            &fx.user,
            &25_0000000,
            &BASE_SEPOLIA_CCTP_DOMAIN,
            &recipient,
            &0,
            &CCTP_STANDARD_FINALITY_THRESHOLD,
        );
        assert!(res.is_err());
        assert_eq!(fx.env.events().all().events().len(), events_before);

        // User funds, router balance, and messenger balance must remain completely unchanged.
        assert_eq!(fx.token.balance(&fx.user), initial_balance);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(fx.token.balance(&fx.messenger.address), 0);
        assert_eq!(
            fx.token.allowance(&fx.router.address, &fx.messenger.address),
            0
        );
        assert!(fx.messenger.last_call().is_none());
    }

    #[test]
    fn partial_token_consumption_reverts_with_zero_residual_balance_or_allowance() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);
        let initial_balance = fx.token.balance(&fx.user);
        let events_before = fx.env.events().all().events().len();

        // Messenger pulls only 10 USDC out of 25 USDC transferred to the router.
        fx.messenger.configure_partial_pull(&10_0000000);

        let err = fx
            .router
            .try_bridge_usdc(
                &fx.user,
                &25_0000000,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, RouterError::BalanceConservationFailed.into());
        assert_eq!(fx.env.events().all().events().len(), events_before);

        assert_eq!(fx.token.balance(&fx.user), initial_balance);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(fx.token.balance(&fx.messenger.address), 0);
        assert_eq!(
            fx.token.allowance(&fx.router.address, &fx.messenger.address),
            0
        );
        assert!(fx.messenger.last_call().is_none());
    }

    #[test]
    fn zero_token_consumption_reverts_and_preserves_zero_allowance() {
        let fx = setup();
        let recipient = sample_evm_recipient(&fx.env);
        let initial_balance = fx.token.balance(&fx.user);

        // Messenger ignores transfer_from completely, leaving full amount and allowance on router.
        fx.messenger.configure_skip_pull(&true);

        let err = fx
            .router
            .try_bridge_usdc(
                &fx.user,
                &15_0000000,
                &BASE_SEPOLIA_CCTP_DOMAIN,
                &recipient,
                &0,
                &CCTP_STANDARD_FINALITY_THRESHOLD,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, RouterError::BalanceConservationFailed.into());

        assert_eq!(fx.token.balance(&fx.user), initial_balance);
        assert_eq!(fx.token.balance(&fx.router.address), 0);
        assert_eq!(fx.token.balance(&fx.messenger.address), 0);
        assert_eq!(
            fx.token.allowance(&fx.router.address, &fx.messenger.address),
            0
        );
        assert!(fx.messenger.last_call().is_none());
    }
}

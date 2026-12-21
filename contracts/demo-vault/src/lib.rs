#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    UsdcToken,
    Balance(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum VaultError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    InsufficientBalance = 4,
    Overflow = 5,
    BalanceNotFound = 6,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInitialized {
    #[topic]
    pub admin: Address,
    pub usdc_token: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    #[topic]
    pub user: Address,
    pub amount: i128,
    pub balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub user: Address,
    pub amount: i128,
    pub balance: i128,
}

#[contract]
pub struct DemoVault;

/// Returns `(threshold, max_ttl)` using the Soroban ledger's maximum renewable TTL.
///
/// Note: Soroban's maximum TTL is renewable, not permanent. Entries still expire
/// if not bumped before their live-until ledger, so users must renew persistent
/// balances (via `deposit`, `withdraw`, or `bump_balance_ttl`) and the admin
/// must renew the instance (or via normal deposit/withdraw traffic) before expiry.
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
        .unwrap_or_else(|| panic_with_error!(env, VaultError::NotInitialized))
}

fn read_usdc_token(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::UsdcToken)
        .unwrap_or_else(|| panic_with_error!(env, VaultError::NotInitialized))
}

fn require_initialized(env: &Env) {
    if !env.storage().instance().has(&DataKey::Admin)
        || !env.storage().instance().has(&DataKey::UsdcToken)
    {
        panic_with_error!(env, VaultError::NotInitialized);
    }
}

#[contractimpl]
impl DemoVault {
    /// Initializes the vault with `admin` and the `usdc_token` SAC address.
    ///
    /// Requires `admin` authorization before mutating any state and rejects
    /// reinitialization.
    pub fn init(env: Env, admin: Address, usdc_token: Address) {
        admin.require_auth();

        if env.storage().instance().has(&DataKey::Admin)
            || env.storage().instance().has(&DataKey::UsdcToken)
        {
            panic_with_error!(&env, VaultError::AlreadyInitialized);
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::UsdcToken, &usdc_token);
        extend_instance_to_max(&env);

        VaultInitialized { admin, usdc_token }.publish(&env);
    }

    /// Returns the configured vault admin address. Pure read-only view.
    pub fn admin(env: Env) -> Address {
        read_admin(&env)
    }

    /// Returns the configured USDC SAC token address. Pure read-only view.
    pub fn usdc_token(env: Env) -> Address {
        read_usdc_token(&env)
    }

    /// Renews the contract instance and code TTL to the ledger maximum.
    /// Requires `admin` authorization.
    pub fn bump_instance_ttl(env: Env) {
        let admin = read_admin(&env);
        admin.require_auth();
        extend_instance_to_max(&env);
    }

    /// Renews `user`'s existing persistent balance TTL to the ledger maximum.
    ///
    /// Requires `user` authorization and fails with [`VaultError::BalanceNotFound`]
    /// without creating a storage entry if `user` has no stored balance.
    /// Maximum TTL is renewable, not permanent, so users must renew balances
    /// before expiry.
    pub fn bump_balance_ttl(env: Env, user: Address) {
        user.require_auth();
        require_initialized(&env);

        let key = DataKey::Balance(user);
        if !env.storage().persistent().has(&key) {
            panic_with_error!(&env, VaultError::BalanceNotFound);
        }

        let (threshold, max_ttl) = max_ttl_params(&env);
        env.storage().persistent().extend_ttl(&key, threshold, max_ttl);
    }

    /// Deposits `amount` (7-decimal USDC stroops) from `user` into the vault.
    pub fn deposit(env: Env, user: Address, amount: i128) {
        user.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, VaultError::InvalidAmount);
        }

        require_initialized(&env);
        let usdc_token = read_usdc_token(&env);

        token::Client::new(&env, &usdc_token).transfer(
            &user,
            env.current_contract_address(),
            &amount,
        );

        let key = DataKey::Balance(user.clone());
        let current_balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);
        let new_balance = current_balance
            .checked_add(amount)
            .unwrap_or_else(|| panic_with_error!(&env, VaultError::Overflow));

        let (threshold, max_ttl) = max_ttl_params(&env);
        env.storage().persistent().set(&key, &new_balance);
        env.storage().persistent().extend_ttl(&key, threshold, max_ttl);
        extend_instance_to_max(&env);

        Deposit {
            user,
            amount,
            balance: new_balance,
        }
        .publish(&env);
    }

    /// Withdraws `amount` (7-decimal USDC stroops) back to `user`.
    ///
    /// Removes `user`'s persistent balance entry when their remaining balance
    /// reaches zero. Failed token transfers atomically roll back storage and
    /// events.
    pub fn withdraw(env: Env, user: Address, amount: i128) {
        user.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, VaultError::InvalidAmount);
        }

        require_initialized(&env);
        let usdc_token = read_usdc_token(&env);

        let key = DataKey::Balance(user.clone());
        let current_balance: i128 = env.storage().persistent().get(&key).unwrap_or(0);

        if current_balance < amount {
            panic_with_error!(&env, VaultError::InsufficientBalance);
        }

        let new_balance = current_balance
            .checked_sub(amount)
            .unwrap_or_else(|| panic_with_error!(&env, VaultError::InsufficientBalance));

        if new_balance == 0 {
            env.storage().persistent().remove(&key);
        } else {
            let (threshold, max_ttl) = max_ttl_params(&env);
            env.storage().persistent().set(&key, &new_balance);
            env.storage().persistent().extend_ttl(&key, threshold, max_ttl);
        }
        extend_instance_to_max(&env);

        token::Client::new(&env, &usdc_token).transfer(
            &env.current_contract_address(),
            &user,
            &amount,
        );

        Withdraw {
            user,
            amount,
            balance: new_balance,
        }
        .publish(&env);
    }

    /// Returns the vault's recorded USDC balance (7 decimals) for `user`.
    /// Strictly read-only: never modifies storage or extends TTL.
    pub fn balance(env: Env, user: Address) -> i128 {
        require_initialized(&env);
        let key = DataKey::Balance(user);
        env.storage().persistent().get(&key).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    extern crate std;

    use super::*;
    use soroban_sdk::{
        testutils::{
            storage::{Instance as _, Persistent as _},
            Address as _, Events as _, Ledger as _,
        },
        token::{Client as TokenClient, StellarAssetClient},
        Env, IntoVal,
    };

    struct TestFixture {
        env: Env,
        vault: DemoVaultClient<'static>,
        token: TokenClient<'static>,
        stellar_asset: StellarAssetClient<'static>,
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

        let vault_id = env.register(DemoVault, ());
        let vault = DemoVaultClient::new(&env, &vault_id);
        vault.init(&admin, &usdc_address);

        TestFixture {
            env,
            vault,
            token,
            stellar_asset,
            admin,
            user,
            usdc_address,
        }
    }

    #[test]
    fn init_getters_and_reinit_rejection() {
        let fx = setup();

        assert_eq!(fx.vault.admin(), fx.admin);
        assert_eq!(fx.vault.usdc_token(), fx.usdc_address);

        let err = fx
            .vault
            .try_init(&fx.admin, &fx.usdc_address)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, VaultError::AlreadyInitialized.into());
    }

    #[test]
    fn uninitialized_operations_rejected() {
        let env = Env::default();
        env.mock_all_auths();

        let user = Address::generate(&env);
        let vault_id = env.register(DemoVault, ());
        let vault = DemoVaultClient::new(&env, &vault_id);

        assert_eq!(
            vault.try_admin().unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_usdc_token().unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_balance(&user).unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_deposit(&user, &10_0000000).unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_withdraw(&user, &10_0000000).unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_bump_instance_ttl().unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
        assert_eq!(
            vault.try_bump_balance_ttl(&user).unwrap_err().unwrap(),
            VaultError::NotInitialized.into()
        );
    }

    #[test]
    fn deposit_partial_and_full_withdraw_lifecycle_removes_zero_balance() {
        let fx = setup();

        assert_eq!(fx.vault.balance(&fx.user), 0);

        fx.vault.deposit(&fx.user, &150_0000000);
        assert_eq!(fx.vault.balance(&fx.user), 150_0000000);
        assert_eq!(fx.token.balance(&fx.user), 350_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 150_0000000);

        fx.vault.withdraw(&fx.user, &60_0000000);
        assert_eq!(fx.vault.balance(&fx.user), 90_0000000);
        assert_eq!(fx.token.balance(&fx.user), 410_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 90_0000000);

        // Full remaining withdrawal removes the persistent balance entry.
        fx.vault.withdraw(&fx.user, &90_0000000);
        assert_eq!(fx.vault.balance(&fx.user), 0);
        assert_eq!(fx.token.balance(&fx.user), 500_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 0);

        fx.env.as_contract(&fx.vault.address, || {
            let key = DataKey::Balance(fx.user.clone());
            assert!(!fx.env.storage().persistent().has(&key));
        });
        assert_eq!(
            fx.vault
                .try_bump_balance_ttl(&fx.user)
                .unwrap_err()
                .unwrap(),
            VaultError::BalanceNotFound.into()
        );
    }

    #[test]
    fn zero_and_negative_deposit_and_withdraw_rejected() {
        let fx = setup();
        fx.vault.deposit(&fx.user, &100_0000000);

        for invalid in [0_i128, -1_i128, -50_0000000_i128] {
            assert_eq!(
                fx.vault
                    .try_deposit(&fx.user, &invalid)
                    .unwrap_err()
                    .unwrap(),
                VaultError::InvalidAmount.into()
            );
            assert_eq!(
                fx.vault
                    .try_withdraw(&fx.user, &invalid)
                    .unwrap_err()
                    .unwrap(),
                VaultError::InvalidAmount.into()
            );
        }

        assert_eq!(fx.vault.balance(&fx.user), 100_0000000);
    }

    #[test]
    fn over_withdraw_rejected() {
        let fx = setup();

        fx.vault.deposit(&fx.user, &50_0000000);
        let err = fx
            .vault
            .try_withdraw(&fx.user, &50_0000001)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, VaultError::InsufficientBalance.into());
        assert_eq!(fx.vault.balance(&fx.user), 50_0000000);
    }

    #[test]
    fn multi_user_accounting_and_token_balance_invariant() {
        let fx = setup();
        let user_b = Address::generate(&fx.env);
        fx.stellar_asset.mint(&user_b, &300_0000000);

        fx.vault.deposit(&fx.user, &120_0000000);
        fx.vault.deposit(&user_b, &200_0000000);
        assert_eq!(
            fx.token.balance(&fx.vault.address),
            fx.vault.balance(&fx.user) + fx.vault.balance(&user_b)
        );

        fx.vault.withdraw(&fx.user, &45_0000000);
        fx.vault.deposit(&user_b, &25_0000000);
        assert_eq!(fx.vault.balance(&fx.user), 75_0000000);
        assert_eq!(fx.vault.balance(&user_b), 225_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 300_0000000);

        // User A cannot withdraw User B's funds.
        assert_eq!(
            fx.vault
                .try_withdraw(&fx.user, &75_0000001)
                .unwrap_err()
                .unwrap(),
            VaultError::InsufficientBalance.into()
        );
        assert_eq!(fx.vault.balance(&user_b), 225_0000000);
    }

    #[test]
    fn unfunded_deposit_rolls_back() {
        let fx = setup();
        let unfunded_user = Address::generate(&fx.env);

        let before_vault_token = fx.token.balance(&fx.vault.address);
        let events_before = fx.env.events().all().events().len();

        let res = fx.vault.try_deposit(&unfunded_user, &10_0000000);
        assert!(res.is_err());

        assert_eq!(fx.vault.balance(&unfunded_user), 0);
        assert_eq!(fx.token.balance(&fx.vault.address), before_vault_token);
        assert_eq!(fx.env.events().all().events().len(), events_before);

        fx.env.as_contract(&fx.vault.address, || {
            assert!(!fx
                .env
                .storage()
                .persistent()
                .has(&DataKey::Balance(unfunded_user.clone())));
        });
    }

    #[test]
    fn failed_withdraw_rolls_back_when_vault_token_balance_insufficient() {
        let fx = setup();
        fx.vault.deposit(&fx.user, &100_0000000);

        // Simulate an external token shortfall on the vault's SAC balance via burn.
        fx.stellar_asset.burn(&fx.vault.address, &60_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 40_0000000);

        let events_before = fx.env.events().all().events().len();
        let res = fx.vault.try_withdraw(&fx.user, &80_0000000);
        assert!(res.is_err());

        // Atomic rollback preserves internal balance and vault SAC balance.
        assert_eq!(fx.vault.balance(&fx.user), 100_0000000);
        assert_eq!(fx.token.balance(&fx.vault.address), 40_0000000);
        assert_eq!(fx.env.events().all().events().len(), events_before);
    }

    #[test]
    fn instance_and_balance_ttl_renewal_and_ledger_survival() {
        let fx = setup();

        // Bump nonexistent balance must fail without creating an entry.
        assert_eq!(
            fx.vault
                .try_bump_balance_ttl(&fx.user)
                .unwrap_err()
                .unwrap(),
            VaultError::BalanceNotFound.into()
        );
        fx.env.as_contract(&fx.vault.address, || {
            assert!(!fx
                .env
                .storage()
                .persistent()
                .has(&DataKey::Balance(fx.user.clone())));
        });

        fx.vault.deposit(&fx.user, &100_0000000);

        let max_ttl = fx.env.as_contract(&fx.vault.address, || fx.env.storage().max_ttl());
        let (inst_ttl_0, bal_ttl_0) = fx.env.as_contract(&fx.vault.address, || {
            (
                fx.env.storage().instance().get_ttl(),
                fx.env
                    .storage()
                    .persistent()
                    .get_ttl(&DataKey::Balance(fx.user.clone())),
            )
        });
        assert_eq!(inst_ttl_0, max_ttl);
        assert_eq!(bal_ttl_0, max_ttl);

        // Advance ledgers significantly and verify balance() is strictly read-only.
        let advance = 10_000_u32;
        fx.env.ledger().with_mut(|li| {
            li.sequence_number += advance;
        });

        assert_eq!(fx.vault.balance(&fx.user), 100_0000000);

        let (inst_ttl_after_read, bal_ttl_after_read) =
            fx.env.as_contract(&fx.vault.address, || {
                (
                    fx.env.storage().instance().get_ttl(),
                    fx.env
                        .storage()
                        .persistent()
                        .get_ttl(&DataKey::Balance(fx.user.clone())),
                )
            });
        assert_eq!(inst_ttl_after_read, max_ttl - advance);
        assert_eq!(bal_ttl_after_read, max_ttl - advance);

        // Explicit TTL bumps restore both to max_ttl.
        fx.vault.bump_instance_ttl();
        fx.vault.bump_balance_ttl(&fx.user);

        let (inst_ttl_renewed, bal_ttl_renewed) = fx.env.as_contract(&fx.vault.address, || {
            (
                fx.env.storage().instance().get_ttl(),
                fx.env
                    .storage()
                    .persistent()
                    .get_ttl(&DataKey::Balance(fx.user.clone())),
            )
        });
        assert_eq!(inst_ttl_renewed, max_ttl);
        assert_eq!(bal_ttl_renewed, max_ttl);

        // Advance further (past original max_ttl) to prove survival after renewal.
        fx.env.ledger().with_mut(|li| {
            li.sequence_number += max_ttl - 50;
        });
        assert_eq!(fx.vault.admin(), fx.admin);
        assert_eq!(fx.vault.balance(&fx.user), 100_0000000);
    }

    #[test]
    fn non_mocked_auth_failures_for_init_deposit_withdraw_and_ttl_renewal() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(token_admin);
        let usdc_address = sac.address();

        let vault_id = env.register(DemoVault, ());
        let vault = DemoVaultClient::new(&env, &vault_id);

        // 1. init without auth fails.
        env.set_auths(&[]);
        assert!(vault.try_init(&admin, &usdc_address).is_err());

        // Authorize init properly using mock_auths only for init + mint + initial deposit.
        env.mock_all_auths();
        StellarAssetClient::new(&env, &usdc_address).mint(&user, &200_0000000);
        vault.init(&admin, &usdc_address);
        vault.deposit(&user, &100_0000000);

        // Clear all mocked auths and verify unauthenticated calls fail.
        env.set_auths(&[]);
        assert!(vault.try_deposit(&user, &10_0000000).is_err());
        assert!(vault.try_withdraw(&user, &10_0000000).is_err());
        assert!(vault.try_bump_instance_ttl().is_err());
        assert!(vault.try_bump_balance_ttl(&user).is_err());

        // Wrong signer authorizing bump_instance_ttl (e.g., non-admin user) also fails.
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &user,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &vault.address,
                fn_name: "bump_instance_ttl",
                args: soroban_sdk::Vec::new(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(vault.try_bump_instance_ttl().is_err());

        // Wrong signer authorizing deposit for `user` also fails.
        env.mock_auths(&[soroban_sdk::testutils::MockAuth {
            address: &admin,
            invoke: &soroban_sdk::testutils::MockAuthInvoke {
                contract: &vault.address,
                fn_name: "deposit",
                args: (&user, 10_0000000_i128).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        assert!(vault.try_deposit(&user, &10_0000000).is_err());
    }
}

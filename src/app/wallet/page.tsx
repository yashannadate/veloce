"use client";

import React, { useState } from "react";
import NextLink from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Link as AstryxLink } from "@astryxdesign/core/Link";
import { Section } from "@astryxdesign/core/Section";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Fingerprint,
  Landmark,
  Layers,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  formatStroopsToUsdc,
  stellarExpertContractUrl,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";

const MotionVStack = motion.create(VStack);

export default function WalletPage() {
  const {
    smartAccountId,
    isOwnerConnected,
    snapshot,
    liveEvents,
    busyAction,
    inspectAccount,
    createWalletAction,
    reconnectWalletAction,
    ownerWithdrawAction,
    renewVaultStorageAction,
    refreshSnapshot,
    setBanner,
  } = useVeloce();

  const [withdrawAmount, setWithdrawAmount] = useState("1");
  const [accountLookup, setAccountLookup] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [isFunding, setIsFunding] = useState(false);

  async function getTestnetUsdc() {
    if (!smartAccountId || isFunding) return;
    setIsFunding(true);
    setBanner(null);
    try {
      const response = await fetch("/api/veloce/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: smartAccountId }),
      });
      const result: unknown = await response.json();
      if (
        !response.ok ||
        typeof result !== "object" ||
        result === null ||
        !("ok" in result) ||
        result.ok !== true
      ) {
        const message =
          typeof result === "object" &&
          result !== null &&
          "error" in result &&
          typeof result.error === "string"
            ? result.error
            : "Could not add Testnet USDC. Please try again.";
        throw new Error(message);
      }

      const transactionHash =
        "hash" in result && typeof result.hash === "string"
          ? result.hash
          : undefined;
      setBanner({
        tone: "success",
        title: "$25 Testnet USDC received",
        detail: "Your spendable wallet balance is being refreshed.",
        ...(transactionHash ? { txHash: transactionHash } : {}),
      });
      await refreshSnapshot(smartAccountId);
    } catch (error) {
      setBanner({
        tone: "error",
        title: "Could not add Testnet USDC",
        detail:
          error instanceof Error
            ? error.message
            : "Please try again shortly.",
      });
    } finally {
      setIsFunding(false);
    }
  }

  const walletUsdcStr = snapshot
    ? formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)
    : "0.00";
  const vaultUsdcStr = snapshot
    ? formatStroopsToUsdc(snapshot.vaultBalanceStroops, 2)
    : "0.00";
  const totalProtectedStr = snapshot
    ? formatStroopsToUsdc(
        BigInt(snapshot.usdcBalanceStroops) +
          BigInt(snapshot.vaultBalanceStroops),
        2
      )
    : "0.00";

  const cleanedWithdraw = withdrawAmount.trim();
  let withdrawStroops: bigint | null = null;
  if (/^\d+(?:\.\d{1,7})?$/.test(cleanedWithdraw)) {
    const [whole, frac = ""] = cleanedWithdraw.split(".");
    withdrawStroops = BigInt(`${whole}${frac.padEnd(7, "0")}`);
  }
  const availableVaultStroops = snapshot?.vaultBalanceStroops ?? 0n;
  const exceedsVaultBalance =
    withdrawStroops !== null &&
    snapshot !== null &&
    withdrawStroops > availableVaultStroops;
  const isWithdrawAmountInvalid =
    withdrawStroops === null || withdrawStroops <= 0n;

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={1220}
          width="100%"
          paddingInline={4}
          paddingBlock={10}
          gap={10}
          className="mx-auto min-w-0 sm:px-6"
        >
          {/* Dedicated Page Header */}
          <HStack
            align="end"
            justify="between"
            wrap="wrap"
            gap={4}
            className="border-b border-[#E9E9EE] pb-6"
          >
            <VStack gap={2} maxWidth={620}>
              <HStack align="center" gap={2}>
                <Badge
                  variant="neutral"
                  label="Passkey Wallet & Vault"
                  icon={<Wallet className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Passkey Wallet{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  &amp; Protected Vault
                </Text>
              </Heading>
              <Text size="sm" as="p" className="text-base leading-relaxed text-[#475569]">
                Manage your biometric Passkey Wallet, check spendable vs. Protected Vault balances, and withdraw back to your wallet anytime.
              </Text>
            </VStack>

            <HStack align="center" gap={3} wrap="wrap">
              <Button
                variant="secondary"
                size="sm"
                label={isFunding ? "Funding..." : "Get $25 Testnet USDC"}
                isLoading={isFunding}
                isDisabled={!smartAccountId || isFunding}
                onClick={() => void getTestnetUsdc()}
              />
              <Button
                as={NextLink}
                href="/transfers"
                variant="secondary"
                size="sm"
                label="Add Funds"
                endContent={<ArrowRight className="h-3.5 w-3.5" />}
              />
            </HStack>
          </HStack>

          {/* Band 1: Passkey Custody & Direct Vault Controls */}
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            width="100%"
            gap={6}
            align="stretch"
          >
            {/* Left Card: Biometric Custody Status */}
            <Card padding={6} elevation="none">
              <VStack gap={5} justify="between" className="h-full">
                <VStack gap={5} width="100%">
                  <HStack align="center" justify="between" wrap="wrap" gap={3}>
                    <HStack align="center" gap={3}>
                      <VStack
                        align="center"
                        justify="center"
                        className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F3F0FF] text-[#060615]"
                      >
                        <ScanFace className="h-5 w-5" />
                      </VStack>
                      <VStack gap={0.5}>
                        <Heading
                          level={2}
                          className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                        >
                          Passkey Wallet Status
                        </Heading>
                        <Text size="sm" className="leading-relaxed text-[#475569]">
                          {smartAccountId
                            ? isOwnerConnected
                              ? "Passkey wallet active in this session"
                              : "Viewing synced wallet balances"
                            : "No wallet selected"}
                        </Text>
                      </VStack>
                    </HStack>

                    {smartAccountId && (
                      <AstryxLink
                        href={stellarExpertContractUrl(smartAccountId)}
                        isExternalLink
                        weight="medium"
                      >
                        Explorer
                      </AstryxLink>
                    )}
                  </HStack>

                  {/* Soft Lavender Balance Summary Header */}
                  <VStack
                    gap={4}
                    width="100%"
                    className="rounded-2xl border border-indigo-100/70 bg-[#F4F3F8] p-5"
                  >
                    <VStack gap={1}>
                      <Text size="xsm" className="text-[#7C7C84]">
                        Total Protected Assets
                      </Text>
                      <Text
                        as="span"
                        type="inherit"
                        className="text-3xl font-normal tracking-tight text-[#111113] tabular-nums"
                      >
                        ${totalProtectedStr}
                      </Text>
                    </VStack>

                    <Divider />

                    <Grid columns={{ minWidth: 150, max: 2 }} width="100%" gap={4}>
                      <VStack gap={0.5}>
                        <Text size="xsm" className="text-[#7C7C84]">
                          Spendable Wallet USDC
                        </Text>
                        <Text
                          size="xl"
                          weight="semibold"
                          className="text-[#111113]"
                          hasTabularNumbers
                        >
                          ${walletUsdcStr}
                        </Text>
                      </VStack>

                      <VStack gap={0.5}>
                        <Text size="xsm" className="text-[#7C7C84]">
                          Vault Balance
                        </Text>
                        <Text
                          size="xl"
                          weight="semibold"
                          color="accent"
                          hasTabularNumbers
                        >
                          ${vaultUsdcStr}
                        </Text>
                      </VStack>
                    </Grid>
                  </VStack>
                </VStack>

                <Grid columns={{ minWidth: 180, max: 2 }} width="100%" gap={3}>
                  <Button
                    variant="primary"
                    label="Create New Passkey Wallet"
                    icon={<Fingerprint className="h-4 w-4" />}
                    isLoading={busyAction === "createWallet"}
                    isDisabled={
                      busyAction !== null && busyAction !== "createWallet"
                    }
                    onClick={() => void createWalletAction()}
                    width="100%"
                  />
                  <Button
                    variant="secondary"
                    label="Reconnect Existing Passkey"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    isLoading={busyAction === "reconnectWallet"}
                    isDisabled={
                      busyAction !== null &&
                      busyAction !== "reconnectWallet"
                    }
                    onClick={() => void reconnectWalletAction()}
                    width="100%"
                  />
                </Grid>
              </VStack>
            </Card>

            {/* Right Card: Direct Owner Withdrawals */}
            <Card padding={6} elevation="none">
              <VStack gap={5} justify="between" className="h-full">
                <VStack gap={5} width="100%">
                  <HStack align="center" gap={3}>
                    <VStack
                      align="center"
                      justify="center"
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] text-[#060615]"
                    >
                      <Landmark className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Direct Owner Withdrawals
                      </Heading>
                      <Text size="sm" className="leading-relaxed text-[#475569]">
                        Requires your owner passkey signature—session keys cannot withdraw from the vault.
                      </Text>
                    </VStack>
                  </HStack>

                  <VStack gap={2} width="100%">
                    <HStack align="end" gap={2} wrap="wrap">
                      <VStack className="flex-1 min-w-[160px]">
                        <TextInput
                          label="Withdrawal Amount (USDC)"
                          value={withdrawAmount}
                          onChange={(val) => setWithdrawAmount(val)}
                          placeholder="1.00"
                          inputMode="decimal"
                          width="100%"
                        />
                      </VStack>
                      <Button
                        variant="secondary"
                        size="sm"
                        label="Max"
                        isDisabled={availableVaultStroops <= 0n}
                        onClick={() => setWithdrawAmount(vaultUsdcStr)}
                      />
                      <Button
                        variant="primary"
                        label="Withdraw to Wallet"
                        icon={<Fingerprint className="h-4 w-4" />}
                        isLoading={busyAction === "ownerWithdraw"}
                        isDisabled={
                          exceedsVaultBalance ||
                          isWithdrawAmountInvalid ||
                          (busyAction !== null && busyAction !== "ownerWithdraw")
                        }
                        onClick={() => void ownerWithdrawAction(withdrawAmount)}
                      />
                    </HStack>
                    {exceedsVaultBalance && (
                      <Text size="xsm" className="text-rose-600">
                        Exceeds available vault balance (${vaultUsdcStr})
                      </Text>
                    )}
                  </VStack>
                </VStack>

                {/* Inline Callout Strip to Policy Engine */}
                <HStack
                  align="center"
                  justify="between"
                  wrap="wrap"
                  gap={3}
                  width="100%"
                  className="rounded-2xl bg-[#F3F0FF] p-4"
                >
                  <HStack align="center" gap={2} className="min-w-0">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-[#5E5CE6]" />
                    <Text size="sm" weight="medium" className="text-[#111113]">
                      Automate prompt-free deposits with on-chain USDC limits.
                    </Text>
                  </HStack>
                  <Button
                    href="/policy"
                    as={NextLink}
                    variant="secondary"
                    size="sm"
                    label="Policy Engine"
                    endContent={<ArrowUpRight className="h-3.5 w-3.5" />}
                  />
                </HStack>
              </VStack>
            </Card>
          </Grid>

          {/* Band 2: Collapsed-by-Default Developer Tools + Recent Wallet Activity */}
          <VStack gap={6} width="100%">
            <VStack
              width="100%"
              className="overflow-hidden rounded-2xl border border-[#E9E9EE] bg-[#FAFAFC]"
            >
              <button
                type="button"
                suppressHydrationWarning
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-[#F4F3F8]/70"
              >
                <HStack align="center" gap={3}>
                  <Layers className="h-4 w-4 text-[#5E5CE6]" />
                  <Text size="sm" weight="semibold" className="text-[#111113]">
                    Advanced Account &amp; Storage Tools
                  </Text>
                </HStack>
                <ChevronDown
                  className={`h-4 w-4 text-[#7C7C84] transition-transform duration-200 ${
                    advancedOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              <AnimatePresence initial={false}>
                {advancedOpen && (
                  <MotionVStack
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    width="100%"
                    className="overflow-hidden border-t border-[#E9E9EE] bg-white"
                  >
                    <VStack gap={5} padding={5} width="100%">
                      {/* Switch Read-Only Account Preview */}
                      <HStack
                        align="center"
                        justify="between"
                        gap={4}
                        width="100%"
                        className="flex-col sm:flex-row items-stretch sm:items-center"
                      >
                        <VStack gap={0.5} className="shrink-0">
                          <Text size="sm" weight="semibold" className="text-[#111113]">
                            Inspect Any Public Smart Account
                          </Text>
                          <Text size="sm" className="text-[#475569]">
                            Inspect any deployed Stellar smart account without connecting keys
                          </Text>
                        </VStack>

                        <HStack
                          align="center"
                          gap={2}
                          className="w-full sm:w-auto sm:min-w-[360px]"
                        >
                          <VStack className="flex-1 min-w-0">
                            <TextInput
                              label="Smart Account Preview"
                              isLabelHidden
                              value={accountLookup}
                              onChange={(val) => setAccountLookup(val)}
                              placeholder="Paste another smart account address to view"
                              width="100%"
                            />
                          </VStack>
                          <Button
                            variant="primary"
                            size="sm"
                            label="Load"
                            isLoading={busyAction === "refresh"}
                            isDisabled={
                              busyAction !== null && busyAction !== "refresh"
                            }
                            onClick={() => void inspectAccount(accountLookup)}
                          />
                        </HStack>
                      </HStack>

                      <Divider />

                      {/* Vault Storage Renewal */}
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={3}
                        width="100%"
                      >
                        <VStack gap={0.5} maxWidth={460}>
                          <Text size="sm" weight="semibold" className="text-[#111113]">
                            Vault Storage Renewal
                          </Text>
                          <Text size="sm" className="text-[#475569]">
                            Extend persistent vault balance storage duration cleanly before network expiration.
                          </Text>
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Renew Storage"
                          icon={<Layers className="h-3.5 w-3.5 text-[#060615]" />}
                          isLoading={busyAction === "bumpTtl"}
                          isDisabled={
                            busyAction !== null && busyAction !== "bumpTtl"
                          }
                          onClick={() => void renewVaultStorageAction()}
                        />
                      </HStack>
                    </VStack>
                  </MotionVStack>
                )}
              </AnimatePresence>
            </VStack>

            {/* Recent Wallet Activity */}
            <VStack id="activity" width="100%" className="scroll-mt-24">
              <Card padding={0} elevation="none">
                <VStack gap={0} className="overflow-hidden rounded-2xl bg-[#FFFFFF]">
                  <HStack
                    align="center"
                    justify="between"
                    wrap="wrap"
                    gap={3}
                    paddingInline={5}
                    paddingBlock={3}
                    className="border-b border-[#E9E9EE] bg-[#F7F7FA]"
                  >
                    <HStack align="center" gap={2}>
                      <Activity className="h-4 w-4 text-[#5E5CE6]" />
                      <Text size="sm" weight="semibold" className="text-[#111113]">
                        Recent Wallet Activity
                      </Text>
                      <Badge variant="neutral" label={`${liveEvents.length}`} />
                    </HStack>
                    <HStack align="center" gap={3}>
                      {liveEvents.length > 5 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          label={showAllActivity ? "Show recent 5" : "Show all"}
                          onClick={() => setShowAllActivity((prev) => !prev)}
                        />
                      )}
                      <Text size="2xs" className="text-[#475569]">
                        Live browser session receipts
                      </Text>
                    </HStack>
                  </HStack>

                  {liveEvents.length === 0 ? (
                    <VStack padding={8} gap={3} align="center">
                      <VStack
                        align="center"
                        justify="center"
                        className="h-11 w-11 rounded-2xl bg-[#F3F0FF] text-[#5E5CE6]"
                      >
                        <Activity className="h-5 w-5" />
                      </VStack>
                      <VStack gap={1} align="center">
                        <Text size="sm" weight="semibold" className="text-[#111113]">
                          No live receipts in this session yet
                        </Text>
                        <Text
                          size="sm"
                          justify="center"
                          className="max-w-lg text-[#475569]"
                        >
                          Create or sign in to a passkey wallet, verify a transfer route, or trigger a vault action to log real-time receipts here.
                        </Text>
                      </VStack>
                    </VStack>
                  ) : (
                    <VStack gap={0}>
                      {(showAllActivity
                        ? liveEvents
                        : liveEvents.slice(0, 5)
                      ).map((evt, idx) => (
                        <React.Fragment key={evt.id}>
                          {idx > 0 && <Divider />}
                          <HStack
                            align="center"
                            justify="between"
                            wrap="wrap"
                            gap={3}
                            padding={4}
                          >
                            <VStack gap={1} maxWidth={680}>
                              <HStack align="center" gap={2} wrap="wrap">
                                <Text size="xsm" weight="semibold">
                                  {evt.title}
                                </Text>
                                <Badge
                                  variant={
                                    evt.status === "success"
                                      ? "success"
                                      : evt.status === "blocked"
                                        ? "error"
                                        : "neutral"
                                  }
                                  label={
                                    evt.status === "blocked"
                                      ? "Blocked by Policy"
                                      : evt.status === "success"
                                        ? "Confirmed"
                                        : "Info"
                                  }
                                />
                              </HStack>
                              <Text size="xsm" color="secondary" as="p">
                                {evt.detail}
                              </Text>
                            </VStack>

                            <HStack align="center" gap={3}>
                              <Text size="2xs" color="secondary">
                                {new Date(evt.timestamp).toLocaleTimeString()}
                              </Text>
                              {evt.txHash && (
                                <AstryxLink
                                  href={stellarExpertTxUrl(evt.txHash)}
                                  isExternalLink
                                  weight="medium"
                                >
                                  View Receipt
                                </AstryxLink>
                              )}
                            </HStack>
                          </HStack>
                        </React.Fragment>
                      ))}
                    </VStack>
                  )}
                </VStack>
              </Card>
            </VStack>
          </VStack>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

"use client";

import React, { useEffect, useState } from "react";
import NextLink from "next/link";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Section } from "@astryxdesign/core/Section";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpFromLine,
  ArrowUpRight,
  Fingerprint,
  KeyRound,
  Landmark,
  ScanFace,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { StrKey } from "@stellar/stellar-sdk";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import { formatStroopsToUsdc } from "@/lib/orchestrator";

function parsePositiveUsdcToStroops(raw: string): bigint | null {
  const cleaned = raw.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) {
    return null;
  }
  const [whole, frac = ""] = cleaned.split(".");
  const parsed = BigInt(`${whole}${frac.padEnd(7, "0")}`);
  return parsed > 0n ? parsed : null;
}

export default function WalletPage() {
  const {
    smartAccountId,
    isOwnerConnected,
    snapshot,
    busyAction,
    createWalletAction,
    reconnectWalletAction,
    ownerDepositAction,
    ownerWithdrawAction,
    ownerTransferAction,
    swapAssetsAction,
    refreshSnapshot,
    recordActivityEvent,
    setBanner,
  } = useVeloce();

  const [vaultTab, setVaultTab] = useState<"deposit" | "withdraw">("deposit");
  const [vaultAmount, setVaultAmount] = useState("1");
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendAsset, setSendAsset] = useState<"USDC" | "XLM">("USDC");
  const [sendRecipient, setSendRecipient] = useState("");
  const [sendAmount, setSendAmount] = useState("1");
  const [swapModalOpen, setSwapModalOpen] = useState(false);
  const [swapDirection, setSwapDirection] = useState<
    "usdc_to_xlm" | "xlm_to_usdc"
  >("usdc_to_xlm");
  const [swapAmount, setSwapAmount] = useState("1");
  const [swapQuoteOut, setSwapQuoteOut] = useState<string | null>(null);
  const [swapQuoteLoading, setSwapQuoteLoading] = useState(false);
  const [swapQuoteError, setSwapQuoteError] = useState<string | null>(null);
  const [fundingAsset, setFundingAsset] = useState<"USDC" | "XLM" | null>(null);

  const isFunding = fundingAsset !== null;

  async function requestTestnetFaucet(asset: "USDC" | "XLM") {
    if (!smartAccountId || fundingAsset !== null || busyAction !== null) return;
    setFundingAsset(asset);
    setBanner(null);
    try {
      const response = await fetch("/api/veloce/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: smartAccountId, asset }),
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
            : `Could not add Testnet ${asset}. Please try again.`;
        throw new Error(message);
      }

      const transactionHash =
        "hash" in result && typeof result.hash === "string"
          ? result.hash
          : undefined;
      await recordActivityEvent({
        kind: "deposit_executed",
        title:
          asset === "USDC"
            ? "Received Testnet USDC ($25.00 USDC)"
            : "Received Testnet XLM (25.00 XLM)",
        detail:
          asset === "USDC"
            ? "Added $25.00 Testnet USDC to your Spendable Wallet."
            : "Added 25.00 Testnet XLM to your Native XLM Balance.",
        ...(transactionHash ? { txHash: transactionHash } : {}),
        status: "success",
      });
      setBanner({
        tone: "success",
        title:
          asset === "USDC"
            ? "$25 Testnet USDC Received"
            : "25 Testnet XLM Received",
        detail:
          asset === "USDC"
            ? "Your spendable wallet balance is being refreshed."
            : "Your native XLM balance is being refreshed.",
        ...(transactionHash ? { txHash: transactionHash } : {}),
      });
      await refreshSnapshot(smartAccountId);
    } catch (error) {
      setBanner({
        tone: "error",
        title: `Could not add Testnet ${asset}`,
        detail:
          error instanceof Error
            ? error.message
            : "Please try again shortly.",
      });
    } finally {
      setFundingAsset(null);
    }
  }

  const walletUsdcStr = snapshot
    ? formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)
    : "0.00";
  const walletXlmStr = snapshot
    ? formatStroopsToUsdc(snapshot.xlmBalanceStroops, 2)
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

  const availableWalletStroops = snapshot?.usdcBalanceStroops ?? 0n;
  const availableXlmStroops = snapshot?.xlmBalanceStroops ?? 0n;
  const availableVaultStroops = snapshot?.vaultBalanceStroops ?? 0n;

  const swapInAsset = swapDirection === "usdc_to_xlm" ? "USDC" : "XLM";
  const swapOutAsset = swapDirection === "usdc_to_xlm" ? "XLM" : "USDC";
  const availableSwapInStroops =
    swapDirection === "usdc_to_xlm"
      ? availableWalletStroops
      : availableXlmStroops;
  const availableSwapInLabel =
    swapDirection === "usdc_to_xlm" ? walletUsdcStr : walletXlmStr;
  const swapAmountStroops = parsePositiveUsdcToStroops(swapAmount);
  const swapExceedsBalance =
    swapAmountStroops !== null &&
    snapshot !== null &&
    swapAmountStroops > availableSwapInStroops;
  const swapBelowMin =
    swapAmountStroops !== null && swapAmountStroops < 100_000n;
  const isSwapAmountInvalid =
    swapAmount.trim().length > 0 && swapAmountStroops === null;
  const canOpenSwapQuote =
    swapModalOpen &&
    swapAmountStroops !== null &&
    swapAmountStroops >= 100_000n;

  useEffect(() => {
    if (!canOpenSwapQuote || swapAmountStroops === null) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSwapQuoteLoading(true);
      setSwapQuoteError(null);
      void fetch(
        `/api/veloce/swap-xlm?direction=${swapDirection}&amountStroops=${swapAmountStroops.toString()}`,
        { cache: "no-store", signal: controller.signal }
      )
        .then(async (res) => {
          const json = (await res.json()) as {
            ok?: boolean;
            error?: string;
            quote?: { expectedOutFormatted?: string };
          };
          if (cancelled) return;
          if (!res.ok || !json.ok || !json.quote?.expectedOutFormatted) {
            throw new Error(json.error || "Unable to fetch live DEX rate.");
          }
          setSwapQuoteOut(json.quote.expectedOutFormatted);
        })
        .catch((err) => {
          if (cancelled || controller.signal.aborted) return;
          setSwapQuoteOut(null);
          setSwapQuoteError(
            err instanceof Error
              ? err.message
              : "Could not load Stellar DEX quote right now."
          );
        })
        .finally(() => {
          if (!cancelled) setSwapQuoteLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [canOpenSwapQuote, swapDirection, swapAmountStroops]);

  async function handleSwapSubmit() {
    if (busyAction !== null) return;
    const ok = await swapAssetsAction(swapDirection, swapAmount);
    if (ok) {
      setSwapModalOpen(false);
      setSwapAmount("1");
      setSwapQuoteOut(null);
    }
  }

  const vaultAmountStroops = parsePositiveUsdcToStroops(vaultAmount);
  const vaultMaxStroops =
    vaultTab === "deposit" ? availableWalletStroops : availableVaultStroops;
  const vaultMaxStr = vaultTab === "deposit" ? walletUsdcStr : vaultUsdcStr;
  const exceedsVaultTabBalance =
    vaultAmountStroops !== null &&
    snapshot !== null &&
    vaultAmountStroops > vaultMaxStroops;
  const isVaultAmountInvalid =
    vaultAmount.trim().length > 0 && vaultAmountStroops === null;
  const isVaultBusy =
    busyAction === "ownerDeposit" || busyAction === "ownerWithdraw";

  const selectedSendAssetStroops =
    sendAsset === "XLM" ? availableXlmStroops : availableWalletStroops;
  const selectedSendAssetLabel =
    sendAsset === "XLM" ? walletXlmStr : walletUsdcStr;
  const sendAmountStroops = parsePositiveUsdcToStroops(sendAmount);
  const exceedsSpendableBalance =
    sendAmountStroops !== null &&
    snapshot !== null &&
    sendAmountStroops > selectedSendAssetStroops;
  const isSendAmountInvalid =
    sendAmount.trim().length > 0 && sendAmountStroops === null;
  const cleanRecipient = sendRecipient.trim();
  const isRecipientFormatValid =
    cleanRecipient.length === 0 ||
    ((StrKey.isValidEd25519PublicKey(cleanRecipient) ||
      StrKey.isValidContract(cleanRecipient) ||
      StrKey.isValidMed25519PublicKey(cleanRecipient)) &&
      cleanRecipient !== smartAccountId);

  async function handleSendSubmit() {
    if (busyAction !== null) return;
    const ok = await ownerTransferAction(sendRecipient, sendAmount, sendAsset);
    if (ok) {
      setSendModalOpen(false);
      setSendRecipient("");
      setSendAmount("1");
    }
  }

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
                  label="Wallet & Vault"
                  icon={<Wallet className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Wallet &amp;{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  Vault
                </Text>
              </Heading>
              <Text size="sm" as="p" className="text-base leading-relaxed text-[#475569]">
                Manage your biometric Passkey Wallet, move funds between spendable USDC and your Protected Vault, or send USDC anytime.
              </Text>
            </VStack>
          </HStack>

          {/* Band 1: Responsive Passkey Onboarding vs. Active Wallet & Protected Vault */}
          {!isOwnerConnected ? (
            <VStack width="100%" align="center" className="py-2 sm:py-6">
              <Card
                padding={6}
                elevation="none"
                className="mx-auto w-full max-w-xl border border-[#E9E9EE] bg-white sm:p-8"
              >
                <VStack gap={6} width="100%">
                  <HStack align="start" gap={4} width="100%">
                    <VStack
                      align="center"
                      justify="center"
                      className="h-12 w-12 shrink-0 rounded-2xl border border-indigo-100 bg-[#F4F3F8] text-[#5E5CE6]"
                    >
                      <Fingerprint className="h-6 w-6" />
                    </VStack>
                    <VStack gap={1.5} className="min-w-0 flex-1">
                      <Heading
                        level={2}
                        className="text-xl font-medium tracking-[-0.02em] text-[#111113] sm:text-2xl"
                      >
                        Passkey Setup
                      </Heading>
                      <Text size="sm" className="leading-relaxed text-[#475569]">
                        Create a non-custodial Stellar wallet secured by biometrics on this device, or sign in with a passkey you created earlier. Zero seed phrases required.
                      </Text>
                    </VStack>
                  </HStack>

                  {busyAction === "createWallet" && (
                    <VStack
                      gap={1}
                      width="100%"
                      className="rounded-2xl border border-[#5E5CE6]/25 bg-[#F4F3F8] px-4 py-3.5"
                    >
                      <Text size="sm" weight="semibold" className="text-[#111113]">
                        Creating Passkey...
                      </Text>
                      <Text size="xsm" className="text-[#475569]">
                        Confirm with Face ID, Touch ID, Windows Hello, or device PIN
                      </Text>
                    </VStack>
                  )}

                  {busyAction === "reconnectWallet" && (
                    <VStack
                      gap={1}
                      width="100%"
                      className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA] px-4 py-3.5"
                    >
                      <Text size="sm" weight="semibold" className="text-[#111113]">
                        Waiting for Passkey...
                      </Text>
                      <Text size="xsm" className="text-[#475569]">
                        Select your saved Veloce passkey to unlock wallet and vault actions.
                      </Text>
                    </VStack>
                  )}

                  <Grid columns={{ minWidth: 200, max: 2 }} width="100%" gap={3}>
                    <VStack className="veloce-indigo veloce-btn-wrap" width="100%">
                      <Button
                        variant="primary"
                        label={
                          busyAction === "createWallet"
                            ? "Creating Passkey..."
                            : "Create New Passkey"
                        }
                        icon={<Fingerprint className="h-4 w-4" />}
                        isLoading={busyAction === "createWallet"}
                        isDisabled={busyAction !== null}
                        onClick={() => void createWalletAction()}
                        width="100%"
                      />
                    </VStack>
                    <Button
                      variant="secondary"
                      label={
                        busyAction === "reconnectWallet"
                          ? "Signing In..."
                          : "Sign In with Existing Passkey"
                      }
                      icon={<KeyRound className="h-4 w-4" />}
                      isLoading={busyAction === "reconnectWallet"}
                      isDisabled={busyAction !== null}
                      onClick={() => void reconnectWalletAction()}
                      width="100%"
                    />
                  </Grid>
                </VStack>
              </Card>
            </VStack>
          ) : (
            <Grid
              columns={{ minWidth: 300, max: 2 }}
              width="100%"
              gap={6}
              align="stretch"
            >
              {/* Left Card: Spendable Wallet & Balances */}
              <Card padding={6} elevation="none">
                <VStack gap={5} justify="between" className="h-full" width="100%">
                  <VStack gap={5} width="100%">
                    <HStack align="center" gap={3}>
                      <VStack
                        align="center"
                        justify="center"
                        className="h-11 w-11 shrink-0 rounded-xl border border-[#E9E9EE] bg-[#F3F0FF] text-[#060615]"
                      >
                        <ScanFace className="h-5 w-5" />
                      </VStack>
                      <VStack gap={0.5} className="min-w-0">
                        <Heading
                          level={2}
                          className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                        >
                          Spendable Wallet &amp; Balances
                        </Heading>
                        <Text size="sm" className="leading-relaxed text-[#475569]">
                          Passkey wallet active in this session
                        </Text>
                      </VStack>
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

                      <Grid columns={{ minWidth: 140, max: 2 }} width="100%" gap={4}>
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

                      <Divider />

                      <VStack gap={2} width="100%">
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={3}
                          width="100%"
                        >
                          <VStack gap={0.5} className="min-w-0">
                            <Text size="xsm" className="text-[#7C7C84]">
                              Native XLM Balance
                            </Text>
                            <HStack align="center" gap={2} wrap="wrap">
                              <Text
                                size="lg"
                                weight="semibold"
                                className="text-[#111113]"
                                hasTabularNumbers
                              >
                                {walletXlmStr} XLM
                              </Text>
                              <Badge variant="green" label="$0.00 User XLM Gas" />
                            </HStack>
                          </VStack>

                          <Button
                            variant="secondary"
                            size="sm"
                            label={
                              busyAction === "swapXlm"
                                ? "Swapping..."
                                : "Swap USDC <-> XLM"
                            }
                            icon={<ArrowLeftRight className="h-3.5 w-3.5" />}
                            isLoading={busyAction === "swapXlm"}
                            isDisabled={busyAction !== null || isFunding}
                            onClick={() => {
                              setSwapQuoteOut(null);
                              setSwapQuoteError(null);
                              setSwapModalOpen(true);
                            }}
                          />
                        </HStack>

                        <Text size="2xs" className="text-[#475569]">
                          Swap between Spendable USDC and Native XLM on Stellar DEX with $0.00 User XLM gas.
                        </Text>
                      </VStack>
                    </VStack>
                  </VStack>

                  <VStack gap={3} width="100%">
                    <VStack className="veloce-btn-wrap" width="100%">
                      <Button
                        variant="primary"
                        label="Send USDC / XLM"
                        icon={<Send className="h-4 w-4" />}
                        isDisabled={busyAction !== null || isFunding}
                        onClick={() => setSendModalOpen(true)}
                        width="100%"
                      />
                    </VStack>
                    <Grid columns={{ minWidth: 130, max: 2 }} width="100%" gap={2}>
                      <Button
                        variant="secondary"
                        size="sm"
                        label={
                          fundingAsset === "USDC"
                            ? "Adding USDC..."
                            : "Get $25 Testnet USDC"
                        }
                        isLoading={fundingAsset === "USDC"}
                        isDisabled={!smartAccountId || isFunding || busyAction !== null}
                        onClick={() => void requestTestnetFaucet("USDC")}
                        width="100%"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        label={
                          fundingAsset === "XLM"
                            ? "Adding XLM..."
                            : "Get 25 Testnet XLM"
                        }
                        isLoading={fundingAsset === "XLM"}
                        isDisabled={!smartAccountId || isFunding || busyAction !== null}
                        onClick={() => void requestTestnetFaucet("XLM")}
                        width="100%"
                      />
                    </Grid>
                    <Button
                      as={NextLink}
                      href="/transfers"
                      variant="ghost"
                      size="sm"
                      label="Send & Receive Across Chains"
                      endContent={<ArrowRight className="h-3.5 w-3.5" />}
                      width="100%"
                    />
                  </VStack>
                </VStack>
              </Card>

              {/* Right Card: Unified Protected Vault (Deposit + Withdraw) */}
              <Card padding={6} elevation="none">
                <VStack gap={5} justify="between" className="h-full" width="100%">
                  <VStack gap={5} width="100%">
                    <HStack align="center" gap={3}>
                      <VStack
                        align="center"
                        justify="center"
                        className="h-11 w-11 shrink-0 rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] text-[#060615]"
                      >
                        <Landmark className="h-5 w-5" />
                      </VStack>
                      <VStack gap={0.5} className="min-w-0">
                        <Heading
                          level={2}
                          className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                        >
                          Protected Vault
                        </Heading>
                        <Text size="sm" className="leading-relaxed text-[#475569]">
                          Move USDC between your spendable wallet and policy-protected vault using your owner passkey.
                        </Text>
                      </VStack>
                    </HStack>

                    <SegmentedControl
                      label="Vault Action"
                      value={vaultTab}
                      onChange={(next) => {
                        if (next === "deposit" || next === "withdraw") {
                          setVaultTab(next);
                        }
                      }}
                      layout="fill"
                      size="sm"
                    >
                      <SegmentedControlItem
                        value="deposit"
                        label="Deposit"
                        icon={<ArrowDownToLine className="h-3.5 w-3.5" />}
                      />
                      <SegmentedControlItem
                        value="withdraw"
                        label="Withdraw"
                        icon={<ArrowUpFromLine className="h-3.5 w-3.5" />}
                      />
                    </SegmentedControl>

                    <VStack gap={3} width="100%">
                      <HStack align="center" justify="between" width="100%">
                        <Text size="xsm" className="text-[#475569]">
                          {vaultTab === "deposit"
                            ? "Spendable Wallet USDC → Vault Balance"
                            : "Vault Balance → Spendable Wallet USDC"}
                        </Text>
                        <Text
                          size="xsm"
                          weight="semibold"
                          hasTabularNumbers
                          className="text-[#111113]"
                        >
                          Available: ${vaultMaxStr}
                        </Text>
                      </HStack>

                      <HStack align="end" gap={2} wrap="wrap" width="100%">
                        <VStack className="min-w-[160px] flex-1">
                          <TextInput
                            label={
                              vaultTab === "deposit"
                                ? "Deposit Amount (USDC)"
                                : "Withdrawal Amount (USDC)"
                            }
                            value={vaultAmount}
                            onChange={(val) => setVaultAmount(val)}
                            placeholder="1.00"
                            inputMode="decimal"
                            width="100%"
                          />
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Max"
                          isDisabled={vaultMaxStroops <= 0n || isVaultBusy}
                          onClick={() => setVaultAmount(vaultMaxStr)}
                        />
                      </HStack>

                      {exceedsVaultTabBalance && (
                        <Text size="xsm" className="text-rose-600">
                          {vaultTab === "deposit"
                            ? `Exceeds available wallet USDC ($${walletUsdcStr})`
                            : `Exceeds available vault balance ($${vaultUsdcStr})`}
                        </Text>
                      )}
                      {isVaultAmountInvalid && !exceedsVaultTabBalance && (
                        <Text size="xsm" className="text-rose-600">
                          Enter a valid positive USDC amount (up to 7 decimal places).
                        </Text>
                      )}

                      <Button
                        variant="primary"
                        label={
                          busyAction === "ownerDeposit"
                            ? "Depositing to Vault..."
                            : busyAction === "ownerWithdraw"
                              ? "Withdrawing to Wallet..."
                              : vaultTab === "deposit"
                                ? "Deposit to Vault"
                                : "Withdraw to Wallet"
                        }
                        icon={<Fingerprint className="h-4 w-4" />}
                        isLoading={isVaultBusy}
                        isDisabled={
                          vaultAmountStroops === null ||
                          exceedsVaultTabBalance ||
                          (busyAction !== null && !isVaultBusy)
                        }
                        onClick={() =>
                          void (vaultTab === "deposit"
                            ? ownerDepositAction(vaultAmount)
                            : ownerWithdrawAction(vaultAmount))
                        }
                        width="100%"
                      />
                    </VStack>
                  </VStack>

                  {/* Inline Callout Strip to Spending Limits */}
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
                        Protect your wallet with daily USDC spending limits.
                      </Text>
                    </HStack>
                    <Button
                      href="/policy"
                      as={NextLink}
                      variant="secondary"
                      size="sm"
                      label="Spending Limits"
                      endContent={<ArrowUpRight className="h-3.5 w-3.5" />}
                    />
                  </HStack>
                </VStack>
              </Card>
            </Grid>
          )}
        </VStack>
      </Section>

      {/* Swap USDC <-> XLM Modal */}
      <Dialog
        isOpen={swapModalOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && busyAction !== "swapXlm") {
            setSwapModalOpen(false);
          }
        }}
        width="min(480px, calc(100vw - 2rem))"
        padding={5}
        purpose="form"
      >
        <VStack gap={4} width="100%">
          <DialogHeader
            title="Swap USDC & XLM"
            subtitle="Convert between Spendable USDC and Native XLM using live Stellar DEX liquidity ($0.00 User XLM gas)."
            onOpenChange={(isOpen) => {
              if (!isOpen && busyAction !== "swapXlm") {
                setSwapModalOpen(false);
              }
            }}
            hasDivider
          />

          <SegmentedControl
            label="Swap Direction"
            value={swapDirection}
            onChange={(next) => {
              if (next === "usdc_to_xlm" || next === "xlm_to_usdc") {
                setSwapDirection(next);
                setSwapQuoteOut(null);
                setSwapQuoteError(null);
              }
            }}
            layout="fill"
            size="sm"
          >
            <SegmentedControlItem value="usdc_to_xlm" label="USDC -> XLM" />
            <SegmentedControlItem value="xlm_to_usdc" label="XLM -> USDC" />
          </SegmentedControl>

          <HStack
            align="center"
            justify="between"
            width="100%"
            className="rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] px-4 py-2.5"
          >
            <Text size="xsm" className="text-[#475569]">
              Available {swapInAsset}
            </Text>
            <Text
              size="sm"
              weight="semibold"
              hasTabularNumbers
              className="text-[#111113]"
            >
              {swapInAsset === "USDC"
                ? `$${availableSwapInLabel} USDC`
                : `${availableSwapInLabel} XLM`}
            </Text>
          </HStack>

          <HStack align="end" gap={2} width="100%">
            <VStack className="min-w-0 flex-1">
              <TextInput
                label={`Amount to Swap (${swapInAsset})`}
                value={swapAmount}
                onChange={(val) => {
                  setSwapAmount(val);
                  setSwapQuoteOut(null);
                  setSwapQuoteError(null);
                }}
                placeholder="1.00"
                inputMode="decimal"
                width="100%"
              />
            </VStack>
            <Button
              variant="secondary"
              size="sm"
              label="Max"
              isDisabled={
                availableSwapInStroops <= 0n || busyAction === "swapXlm"
              }
              onClick={() => {
                setSwapAmount(availableSwapInLabel);
                setSwapQuoteOut(null);
                setSwapQuoteError(null);
              }}
            />
          </HStack>

          {swapExceedsBalance && (
            <Text size="xsm" className="text-rose-600">
              {swapInAsset === "USDC"
                ? `Exceeds available wallet USDC ($${walletUsdcStr})`
                : `Exceeds available native XLM (${walletXlmStr} XLM)`}
            </Text>
          )}
          {swapBelowMin && !isSwapAmountInvalid && (
            <Text size="xsm" className="text-rose-600">
              {swapInAsset === "USDC"
                ? "Minimum swap amount is $0.01 USDC."
                : "Minimum swap amount is 0.01 XLM."}
            </Text>
          )}
          {isSwapAmountInvalid && (
            <Text size="xsm" className="text-rose-600">
              Enter a valid positive {swapInAsset} amount (up to 7 decimal places).
            </Text>
          )}

          <Card
            padding={4}
            variant="muted"
            className="rounded-xl border border-[#E9E9EE] bg-[#F8F9FA]"
          >
            <VStack gap={2} width="100%">
              <HStack align="center" justify="between" width="100%">
                <Text size="xsm" className="text-[#475569]">
                  Estimated Receive
                </Text>
                <Text
                  size="sm"
                  weight="semibold"
                  hasTabularNumbers
                  className="text-[#111113]"
                >
                  {swapQuoteLoading
                    ? "Quoting Stellar DEX..."
                    : swapQuoteOut && !isSwapAmountInvalid && !swapBelowMin
                      ? swapOutAsset === "USDC"
                        ? `~$${swapQuoteOut} USDC`
                        : `~${swapQuoteOut} XLM`
                      : `-- ${swapOutAsset}`}
                </Text>
              </HStack>
              <HStack align="center" justify="between" width="100%">
                <Text size="2xs" className="text-[#7C7C84]">
                  Network Gas Fee
                </Text>
                <Badge variant="green" label="$0.00 User XLM" />
              </HStack>
              {swapQuoteError && (
                <Text size="2xs" className="text-rose-600">
                  {swapQuoteError}
                </Text>
              )}
            </VStack>
          </Card>

          <Grid columns={{ minWidth: 140, max: 2 }} gap={3} width="100%">
            <Button
              variant="secondary"
              label="Cancel"
              isDisabled={busyAction === "swapXlm"}
              onClick={() => setSwapModalOpen(false)}
              width="100%"
            />
            <Button
              variant="primary"
              label={
                busyAction === "swapXlm"
                  ? "Swapping..."
                  : `Swap ${swapInAsset} to ${swapOutAsset}`
              }
              icon={<ArrowLeftRight className="h-4 w-4" />}
              isLoading={busyAction === "swapXlm"}
              isDisabled={
                swapAmountStroops === null ||
                swapBelowMin ||
                swapExceedsBalance ||
                swapQuoteLoading ||
                Boolean(swapQuoteError) ||
                (busyAction !== null && busyAction !== "swapXlm")
              }
              onClick={() => void handleSwapSubmit()}
              width="100%"
            />
          </Grid>
        </VStack>
      </Dialog>

      {/* Send / Spend USDC or XLM Modal */}
      <Dialog
        isOpen={sendModalOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && busyAction !== "ownerTransfer") {
            setSendModalOpen(false);
          }
        }}
        width="min(480px, calc(100vw - 2rem))"
        padding={5}
        purpose="form"
      >
        <VStack gap={4} width="100%">
          <DialogHeader
            title={`Send / Spend ${sendAsset}`}
            subtitle={`Send ${sendAsset} directly from your Spendable Wallet using your owner passkey ($0.00 User XLM).`}
            onOpenChange={(isOpen) => {
              if (!isOpen && busyAction !== "ownerTransfer") {
                setSendModalOpen(false);
              }
            }}
            hasDivider
          />

          <SegmentedControl
            label="Asset"
            value={sendAsset}
            onChange={(next) => {
              if (next === "USDC" || next === "XLM") {
                setSendAsset(next);
              }
            }}
            layout="fill"
            size="sm"
          >
            <SegmentedControlItem value="USDC" label="USDC" />
            <SegmentedControlItem value="XLM" label="XLM" />
          </SegmentedControl>

          <HStack
            align="center"
            justify="between"
            width="100%"
            className="rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] px-4 py-2.5"
          >
            <Text size="xsm" className="text-[#475569]">
              {sendAsset === "USDC" ? "Spendable Wallet USDC" : "Native XLM Balance"}
            </Text>
            <Text
              size="sm"
              weight="semibold"
              hasTabularNumbers
              className="text-[#111113]"
            >
              {sendAsset === "USDC"
                ? `$${selectedSendAssetLabel} USDC`
                : `${selectedSendAssetLabel} XLM`}
            </Text>
          </HStack>

          <TextInput
            label="Recipient Stellar Address"
            value={sendRecipient}
            onChange={(val) => setSendRecipient(val)}
            placeholder="G... or C... address"
            width="100%"
          />
          {!isRecipientFormatValid && (
            <Text size="xsm" className="text-rose-600">
              {cleanRecipient === smartAccountId
                ? "Recipient cannot be your own passkey wallet."
                : "Enter a valid Stellar G..., C..., or M... address."}
            </Text>
          )}

          <HStack align="end" gap={2} width="100%">
            <VStack className="min-w-0 flex-1">
              <TextInput
                label={`Amount (${sendAsset})`}
                value={sendAmount}
                onChange={(val) => setSendAmount(val)}
                placeholder="1.00"
                inputMode="decimal"
                width="100%"
              />
            </VStack>
            <Button
              variant="secondary"
              size="sm"
              label="Max"
              isDisabled={
                selectedSendAssetStroops <= 0n || busyAction === "ownerTransfer"
              }
              onClick={() => setSendAmount(selectedSendAssetLabel)}
            />
          </HStack>

          {exceedsSpendableBalance && (
            <Text size="xsm" className="text-rose-600">
              {sendAsset === "USDC"
                ? `Exceeds available wallet USDC ($${walletUsdcStr})`
                : `Exceeds available native XLM (${walletXlmStr} XLM)`}
            </Text>
          )}
          {isSendAmountInvalid && !exceedsSpendableBalance && (
            <Text size="xsm" className="text-rose-600">
              Enter a valid positive {sendAsset} amount (up to 7 decimal places).
            </Text>
          )}

          <Grid columns={{ minWidth: 140, max: 2 }} gap={3} width="100%">
            <Button
              variant="secondary"
              label="Cancel"
              isDisabled={busyAction === "ownerTransfer"}
              onClick={() => setSendModalOpen(false)}
              width="100%"
            />
            <Button
              variant="primary"
              label={
                busyAction === "ownerTransfer"
                  ? `Sending ${sendAsset}...`
                  : `Send ${sendAsset}`
              }
              icon={<Fingerprint className="h-4 w-4" />}
              isLoading={busyAction === "ownerTransfer"}
              isDisabled={
                !cleanRecipient ||
                !isRecipientFormatValid ||
                sendAmountStroops === null ||
                exceedsSpendableBalance ||
                (busyAction !== null && busyAction !== "ownerTransfer")
              }
              onClick={() => void handleSendSubmit()}
              width="100%"
            />
          </Grid>
        </VStack>
      </Dialog>
    </VeloceShell>
  );
}

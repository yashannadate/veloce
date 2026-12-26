"use client";

import React, { useState } from "react";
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
    refreshSnapshot,
    recordActivityEvent,
    setBanner,
  } = useVeloce();

  const [vaultTab, setVaultTab] = useState<"deposit" | "withdraw">("deposit");
  const [vaultAmount, setVaultAmount] = useState("1");
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendRecipient, setSendRecipient] = useState("");
  const [sendAmount, setSendAmount] = useState("1");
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
      await recordActivityEvent({
        kind: "deposit_executed",
        title: "Received Testnet USDC ($25.00 USDC)",
        detail: "Added $25.00 Testnet USDC to your Spendable Wallet.",
        ...(transactionHash ? { txHash: transactionHash } : {}),
        status: "success",
      });
      setBanner({
        tone: "success",
        title: "$25 Testnet USDC Received",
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

  const availableWalletStroops = snapshot?.usdcBalanceStroops ?? 0n;
  const availableVaultStroops = snapshot?.vaultBalanceStroops ?? 0n;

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

  const sendAmountStroops = parsePositiveUsdcToStroops(sendAmount);
  const exceedsSpendableBalance =
    sendAmountStroops !== null &&
    snapshot !== null &&
    sendAmountStroops > availableWalletStroops;
  const isSendAmountInvalid =
    sendAmount.trim().length > 0 && sendAmountStroops === null;
  const cleanRecipient = sendRecipient.trim();
  const isRecipientFormatValid =
    cleanRecipient.length === 0 ||
    (/^[CGM][A-Z2-7]{55,}$/.test(cleanRecipient) &&
      cleanRecipient !== smartAccountId);

  async function handleSendSubmit() {
    const ok = await ownerTransferAction(sendRecipient, sendAmount);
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
                    </VStack>
                  </VStack>

                  <VStack gap={3} width="100%">
                    <VStack className="veloce-btn-wrap" width="100%">
                      <Button
                        variant="primary"
                        label="Send USDC"
                        icon={<Send className="h-4 w-4" />}
                        isDisabled={busyAction !== null}
                        onClick={() => setSendModalOpen(true)}
                        width="100%"
                      />
                    </VStack>
                    <Grid columns={{ minWidth: 140, max: 2 }} width="100%" gap={2}>
                      <Button
                        variant="secondary"
                        size="sm"
                        label={isFunding ? "Funding..." : "Get $25 Testnet USDC"}
                        isLoading={isFunding}
                        isDisabled={!smartAccountId || isFunding}
                        onClick={() => void getTestnetUsdc()}
                        width="100%"
                      />
                      <Button
                        as={NextLink}
                        href="/transfers"
                        variant="secondary"
                        size="sm"
                        label="Add Funds"
                        endContent={<ArrowRight className="h-3.5 w-3.5" />}
                        width="100%"
                      />
                    </Grid>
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

      {/* Send / Spend USDC Modal */}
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
            title="Send / Spend USDC"
            subtitle="Send directly from your Spendable Wallet USDC using your owner passkey ($0.00 User XLM)."
            onOpenChange={(isOpen) => {
              if (!isOpen && busyAction !== "ownerTransfer") {
                setSendModalOpen(false);
              }
            }}
            hasDivider
          />

          <HStack
            align="center"
            justify="between"
            width="100%"
            className="rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] px-4 py-2.5"
          >
            <Text size="xsm" className="text-[#475569]">
              Spendable Wallet USDC
            </Text>
            <Text
              size="sm"
              weight="semibold"
              hasTabularNumbers
              className="text-[#111113]"
            >
              ${walletUsdcStr} USDC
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
                label="Amount (USDC)"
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
                availableWalletStroops <= 0n || busyAction === "ownerTransfer"
              }
              onClick={() => setSendAmount(walletUsdcStr)}
            />
          </HStack>

          {exceedsSpendableBalance && (
            <Text size="xsm" className="text-rose-600">
              Exceeds available wallet USDC (${walletUsdcStr})
            </Text>
          )}
          {isSendAmountInvalid && !exceedsSpendableBalance && (
            <Text size="xsm" className="text-rose-600">
              Enter a valid positive USDC amount (up to 7 decimal places).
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
                busyAction === "ownerTransfer" ? "Sending USDC..." : "Send USDC"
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

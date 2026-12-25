"use client";

import React, { useState } from "react";
import NextLink from "next/link";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Section } from "@astryxdesign/core/Section";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  Clock,
  Fingerprint,
  KeyRound,
  Landmark,
  Lock,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  DEFAULT_RULE_TTL_LEDGERS,
  formatStroopsToUsdc,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";

export default function PolicyPage() {
  const {
    isOwnerConnected,
    snapshot,
    busyAction,
    banner,
    policyProgress,
    createWalletAction,
    reconnectWalletAction,
    setupPolicyAction,
    revokePolicyAction,
  } = useVeloce();

  const [capUsdc, setCapUsdc] = useState("100");
  const [ttlHours, setTtlHours] = useState("24");

  const maxCap = snapshot?.policyConfig.maxCapStroops ?? 0n;
  const spent = snapshot?.policyConfig.spentStroops ?? 0n;
  const remaining = maxCap > spent ? maxCap - spent : 0n;
  const progressPct =
    maxCap > 0n
      ? Math.min(100, Number((spent * 10000n) / maxCap) / 100)
      : 0;

  // ~720 ledgers per hour on Stellar (~5s ledger close)
  const parsedHours = Math.max(1, Number.parseFloat(ttlHours) || 24);
  const computedTtlLedgers = Math.max(
    100,
    Math.round(parsedHours * 720) || DEFAULT_RULE_TTL_LEDGERS
  );

  const remainingLedgers =
    snapshot?.policyConfig.expiryLedger && snapshot.latestLedger
      ? Math.max(0, snapshot.policyConfig.expiryLedger - snapshot.latestLedger)
      : 0;
  const remainingHoursApprox = (remainingLedgers / 720).toFixed(1);

  const statusBadge =
    snapshot?.policyBadgeStatus === "ACTIVE" ? (
      <Badge
        variant="success"
        label="Active Limit"
        icon={<StatusDot variant="success" label="Active" isPulsing />}
      />
    ) : snapshot?.policyBadgeStatus === "PARTIAL" ? (
      <Badge
        variant="warning"
        label="Partial Setup"
        icon={<StatusDot variant="warning" label="Partial" />}
      />
    ) : (
      <Badge
        variant="neutral"
        label="Not Installed"
        icon={<StatusDot variant="neutral" label="Not Installed" />}
      />
    );

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={1220}
          width="100%"
          paddingInline={4}
          paddingBlock={10}
          gap={8}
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
            <VStack gap={2} maxWidth={640}>
              <HStack align="center" gap={2}>
                <Badge
                  variant="neutral"
                  label="Spending Limits & Rules"
                  icon={<Shield className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Spending Caps, Expiry{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  &amp; Owner Revocation
                </Text>
              </Heading>
              <Text size="sm" as="p" className="text-base leading-relaxed text-[#475569]">
                Set a cumulative USDC spending limit and time window for automated deposits, or revoke access with one tap.
              </Text>
            </VStack>

            <HStack gap={2} wrap="wrap" align="center">
              <Button
                as={NextLink}
                href="/sessions"
                variant="secondary"
                size="sm"
                label="Instant Deposits"
                endContent={<ArrowRight className="h-3.5 w-3.5" />}
              />
            </HStack>
          </HStack>

          {/* 2-Column Policy Configuration & Kill-Switch Grid */}
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            width="100%"
            gap={8}
            align="start"
          >
            {/* Left Column: Active Policy + Kill-Switch */}
            <VStack gap={6} className="min-w-0">
              <Card padding={6} elevation="none">
                <VStack gap={5}>
                  <HStack align="center" justify="between" wrap="wrap" gap={2}>
                    <HStack align="center" gap={3}>
                      <VStack
                        align="center"
                        justify="center"
                        className="h-10 w-10 rounded-lg border border-[#E9E9EE] bg-[#F3F0FF] text-[#060615]"
                      >
                        <ShieldCheck className="h-5 w-5" />
                      </VStack>
                      <VStack gap={0.5}>
                        <Heading
                          level={2}
                          className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                        >
                          Active Spending Limit
                        </Heading>
                        <Text size="sm" className="leading-relaxed text-[#475569]">
                          Live on-chain spending rule status
                        </Text>
                      </VStack>
                    </HStack>

                    {statusBadge}
                  </HStack>

                  <Card padding={4} variant="muted">
                    <VStack gap={3}>
                      <HStack align="center" justify="between">
                        <Text size="xsm" color="secondary">
                          Cumulative Allowance Used
                        </Text>
                        <Text size="xsm" weight="semibold" hasTabularNumbers>
                          {snapshot?.policyConfig.installed
                            ? `$${formatStroopsToUsdc(spent)} / $${formatStroopsToUsdc(maxCap)} USDC`
                            : "$0.00 / $0.00 USDC"}
                        </Text>
                      </HStack>

                      <ProgressBar
                        label="Cumulative Spending Allowance"
                        value={
                          snapshot?.policyConfig.installed
                            ? Math.max(progressPct, spent > 0n ? 4 : 0)
                            : 0
                        }
                        max={100}
                        isLabelHidden
                        variant={
                          snapshot?.policyConfig.installed && spent >= maxCap
                            ? "warning"
                            : "accent"
                        }
                      />

                      <HStack align="center" justify="between" wrap="wrap" gap={2}>
                        <Text size="xsm" color="secondary" hasTabularNumbers>
                          Remaining:{" "}
                          <Text weight="semibold" color="primary">
                            ${formatStroopsToUsdc(remaining)} USDC
                          </Text>
                        </Text>
                        <Badge
                          variant="neutral"
                          label={
                            remainingLedgers > 0
                              ? `Expires in ~${remainingHoursApprox} hrs`
                              : "No active expiry"
                          }
                          icon={<Clock className="h-3 w-3 text-[#060615]" />}
                        />
                      </HStack>
                    </VStack>
                  </Card>

                  <HStack gap={2} wrap="wrap">
                    <Badge
                      variant="green"
                      label="Transfers Only"
                      icon={<Lock className="h-3 w-3" />}
                    />
                    <Badge
                      variant="blue"
                      label="Protected Vault Only"
                      icon={<Landmark className="h-3 w-3" />}
                    />
                    <Badge
                      variant="red"
                      label="Approvals Blocked"
                      icon={<Ban className="h-3 w-3" />}
                    />
                  </HStack>
                </VStack>
              </Card>

              {(snapshot?.policyBadgeStatus === "ACTIVE" ||
                snapshot?.policyBadgeStatus === "PARTIAL") && (
                <VStack
                  gap={4}
                  width="100%"
                  className="rounded-2xl border border-rose-200/70 bg-white p-6"
                >
                  <HStack align="start" gap={3} width="100%">
                    <VStack
                      align="center"
                      justify="center"
                      className="h-10 w-10 shrink-0 rounded-xl bg-rose-500/10 text-rose-600"
                    >
                      <ShieldAlert className="h-5 w-5" />
                    </VStack>
                    <VStack gap={1} className="min-w-0">
                      <Heading
                        level={2}
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Instant Owner Kill-Switch
                      </Heading>
                      <Text size="sm" as="p" className="leading-relaxed text-[#475569]">
                        Immediately disable all automated session permissions with your owner passkey. Your vault balances remain safely intact.
                      </Text>
                    </VStack>
                  </HStack>

                  {policyProgress?.kind === "revoke" && (
                    <VStack
                      gap={2}
                      width="100%"
                      className="rounded-xl border border-rose-200/80 bg-rose-50/60 p-4"
                    >
                      <HStack align="center" justify="between" wrap="wrap" gap={2}>
                        <Text size="xsm" weight="semibold" className="text-[#111113]">
                          {policyProgress.stepTitle}
                        </Text>
                        <Badge
                          variant="neutral"
                          label={
                            policyProgress.phase === "awaiting_passkey"
                              ? "Waiting for Passkey"
                              : "Confirming On-Chain"
                          }
                        />
                      </HStack>
                      <Text size="xsm" className="leading-relaxed text-[#475569]">
                        {policyProgress.stepDescription}
                      </Text>
                    </VStack>
                  )}

                  <Button
                    variant="destructive"
                    label={
                      busyAction === "revokeRules"
                        ? policyProgress?.totalSteps === 1
                          ? "Revoking Session Access..."
                          : `Revoking All Sessions (${policyProgress?.currentStep ?? 1}/${policyProgress?.totalSteps ?? 2})...`
                        : "Revoke All Session Access"
                    }
                    icon={<ShieldAlert className="h-4 w-4" />}
                    isLoading={busyAction === "revokeRules"}
                    isDisabled={!isOwnerConnected || busyAction !== null}
                    onClick={() => void revokePolicyAction()}
                    width="100%"
                  />
                </VStack>
              )}
            </VStack>

            {/* Right Column: Authorize Policy Form + Sessions Lab Link */}
            <VStack gap={6} className="min-w-0">
              <Card padding={6} elevation="none">
                <VStack gap={5}>
                  <VStack gap={1}>
                    <Heading
                      level={2}
                      className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Set New Spending Limit
                    </Heading>
                    <Text size="sm" as="p" className="leading-relaxed text-[#475569]">
                      Approve two quick passkey steps to set your cumulative USDC limit and connect it to your Protected Vault.
                    </Text>
                  </VStack>

                  {!isOwnerConnected && (
                    <VStack
                      width="100%"
                      className="rounded-2xl border border-indigo-100/80 bg-[#F4F3F8] p-4"
                    >
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={3}
                        width="100%"
                      >
                        <HStack align="center" gap={3} className="min-w-0">
                          <VStack
                            align="center"
                            justify="center"
                            className="h-9 w-9 shrink-0 rounded-xl bg-[#5E5CE6] text-white"
                          >
                            <Fingerprint className="h-4 w-4" />
                          </VStack>
                          <VStack gap={0.5} className="min-w-0">
                            <Text size="xsm" weight="semibold" className="text-[#111113]">
                              Passkey connection needed
                            </Text>
                            <Text size="2xs" className="text-[#475569]">
                              Connect or create your owner passkey wallet to sign a policy.
                            </Text>
                          </VStack>
                        </HStack>
                        <HStack gap={2} wrap="wrap">
                          <Button
                            variant="secondary"
                            size="sm"
                            label="Sign In"
                            icon={<KeyRound className="h-3.5 w-3.5" />}
                            isLoading={busyAction === "reconnectWallet"}
                            isDisabled={
                              busyAction !== null &&
                              busyAction !== "reconnectWallet"
                            }
                            onClick={() => void reconnectWalletAction()}
                          />
                          <Button
                            variant="primary"
                            size="sm"
                            label="Create Wallet"
                            icon={<Fingerprint className="h-3.5 w-3.5" />}
                            isLoading={busyAction === "createWallet"}
                            isDisabled={
                              busyAction !== null &&
                              busyAction !== "createWallet"
                            }
                            onClick={() => void createWalletAction()}
                          />
                        </HStack>
                      </HStack>
                    </VStack>
                  )}

                  <Grid columns={{ minWidth: 180, max: 2 }} width="100%" gap={4}>
                    <TextInput
                      label="Maximum Spending Cap (USDC)"
                      value={capUsdc}
                      onChange={(val) => setCapUsdc(val)}
                      placeholder="100"
                      inputMode="decimal"
                      width="100%"
                    />
                    <TextInput
                      label="Validity Window (Hours)"
                      value={ttlHours}
                      onChange={(val) => setTtlHours(val)}
                      placeholder="24"
                      inputMode="numeric"
                      width="100%"
                    />
                  </Grid>

                  <Card padding={4} variant="muted">
                    <VStack gap={2}>
                      <Text size="sm" weight="semibold" className="text-[#111113]">
                        What this authorization allows
                      </Text>
                      <HStack align="center" gap={2}>
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#5E5CE6] shrink-0" />
                        <Text size="sm" className="text-[#475569]">
                          Automated vault deposits up to ${capUsdc || "0"} USDC
                          cumulative
                        </Text>
                      </HStack>
                      <HStack align="center" gap={2}>
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#5E5CE6] shrink-0" />
                        <Text size="sm" className="text-[#475569]">
                          Automatic expiration after ~{parsedHours} hours
                        </Text>
                      </HStack>
                      <HStack align="center" gap={2}>
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#5E5CE6] shrink-0" />
                        <Text size="sm" className="text-[#475569]">
                          Hard rejection of third-party recipients &amp; token
                          approvals
                        </Text>
                      </HStack>
                    </VStack>
                  </Card>

                  {policyProgress?.kind === "setup" ? (
                    <VStack
                      gap={3}
                      width="100%"
                      className="rounded-2xl border border-[#5E5CE6]/30 bg-[#F4F3F8] p-4"
                    >
                      <HStack align="center" justify="between" wrap="wrap" gap={2}>
                        <Text size="xsm" weight="semibold" className="text-[#111113]">
                          {policyProgress.stepTitle}
                        </Text>
                        <Badge
                          variant="neutral"
                          label={
                            policyProgress.phase === "awaiting_passkey"
                              ? "Waiting for Passkey"
                              : "Activating On-Chain"
                          }
                        />
                      </HStack>
                      <HStack gap={2} width="100%">
                        <VStack
                          className={`h-1.5 flex-1 rounded-full ${
                            policyProgress.currentStep >= 1
                              ? "bg-[#5E5CE6]"
                              : "bg-indigo-200/70"
                          }`}
                        />
                        <VStack
                          className={`h-1.5 flex-1 rounded-full ${
                            policyProgress.currentStep >= 2
                              ? "bg-[#5E5CE6]"
                              : "bg-indigo-200/70"
                          }`}
                        />
                      </HStack>
                      <Text size="xsm" className="leading-relaxed text-[#475569]">
                        {policyProgress.stepDescription}
                      </Text>
                    </VStack>
                  ) : (
                    <VStack
                      gap={1}
                      width="100%"
                      className="rounded-2xl border border-indigo-100/80 bg-[#F4F3F8] p-4"
                    >
                      <Text size="xsm" weight="semibold" className="text-[#111113]">
                        Two quick passkey confirmations required
                      </Text>
                      <Text size="xsm" className="leading-relaxed text-[#475569]">
                        Step 1 locks your USDC spending cap and transfers-only rule. Step 2 pairs your Protected Vault—both prompts are normal and required by Stellar smart accounts.
                      </Text>
                    </VStack>
                  )}

                  {banner?.tone === "success" &&
                    (banner.title === "Spending Policy Activated" ||
                      banner.title === "Session Access Revoked") &&
                    banner.txHash && (
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={2}
                        className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3"
                      >
                        <Text size="xsm" weight="medium" className="text-emerald-900">
                          {banner.title}
                        </Text>
                        <a
                          href={stellarExpertTxUrl(banner.txHash)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-medium text-[#5E5CE6] underline"
                        >
                          View Receipt
                        </a>
                      </HStack>
                    )}

                  <button
                    type="button"
                    suppressHydrationWarning
                    disabled={!isOwnerConnected || busyAction !== null}
                    onClick={() =>
                      void setupPolicyAction(capUsdc, computedTtlLedgers)
                    }
                    className={`flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-medium transition ${
                      !isOwnerConnected
                        ? "bg-neutral-200 text-neutral-500 cursor-not-allowed"
                        : "bg-[#5E5CE6] text-white hover:bg-[#4F46E5] disabled:opacity-60"
                    }`}
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <Text as="span" type="inherit">
                      {busyAction === "setupDualRules"
                        ? policyProgress?.phase === "confirming_on_chain"
                          ? `Activating Policy On-Chain (${policyProgress.currentStep}/${policyProgress.totalSteps})...`
                          : `Waiting for Passkey (${policyProgress?.currentStep ?? 1}/${policyProgress?.totalSteps ?? 2})...`
                        : "Sign & Activate Spending Policy"}
                    </Text>
                  </button>
                </VStack>
              </Card>

              <VStack
                padding={6}
                className="privy-hero-panel privy-grain-overlay rounded-2xl border border-[#E9E9EE] text-[#060615]"
              >
                <HStack align="center" justify="between" wrap="wrap" gap={4}>
                  <VStack gap={1} maxWidth={320}>
                    <Text size="sm" weight="semibold" className="text-[#111113]">
                      Test your guardrails live
                    </Text>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      Run prompt-free deposits or simulate blocked attacks in Instant Deposits &amp; Security Checks.
                    </Text>
                  </VStack>
                  <Button
                    as={NextLink}
                    href="/sessions"
                    variant="primary"
                    size="sm"
                    label="Open Sessions Lab"
                    endContent={<ArrowRight className="h-3.5 w-3.5" />}
                  />
                </HStack>
              </VStack>
            </VStack>
          </Grid>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

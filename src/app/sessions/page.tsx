"use client";

import React, { useState } from "react";
import NextLink from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Link as AstryxLink } from "@astryxdesign/core/Link";
import { Section } from "@astryxdesign/core/Section";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  Ban,
  ChevronDown,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  formatStroopsToUsdc,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";

const MotionVStack = motion.create(VStack);

export default function SessionsPage() {
  const {
    snapshot,
    sessionKeyMatchesPolicy,
    busyAction,
    attackResult,
    sessionDepositAction,
    runSecurityCheckAction,
    rotateSessionKeyAction,
  } = useVeloce();

  const [depositAmount, setDepositAmount] = useState("1");
  const [sessionToolsOpen, setSessionToolsOpen] = useState(false);

  const hasActivePolicy = snapshot?.policyBadgeStatus === "ACTIVE";
  const maxCap = snapshot?.policyConfig.maxCapStroops ?? 0n;
  const spent = snapshot?.policyConfig.spentStroops ?? 0n;
  const remaining = maxCap > spent ? maxCap - spent : 0n;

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
                  label="Instant Deposits & Security Checks"
                  icon={<KeyRound className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Instant Deposits{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  &amp; Security Checks
                </Text>
              </Heading>
              <Text size="sm" as="p" className="text-base leading-relaxed text-[#475569]">
                Move USDC into your Protected Vault with one click under your Spending Limit, or test live security checks against unauthorized transfers.
              </Text>
            </VStack>

            <HStack gap={2} wrap="wrap" align="center">
              <Button
                as={NextLink}
                href="/policy"
                variant="secondary"
                size="sm"
                label="Spending Rules"
                endContent={<ArrowRight className="h-3.5 w-3.5" />}
              />
            </HStack>
          </HStack>

          {/* 2-Column Instant Deposit & Security Checks Grid */}
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            width="100%"
            gap={8}
            align="start"
          >
            {/* Left Column: Instant Deposit + Collapsed Session Controls */}
            <VStack gap={5} className="min-w-0">
              <VStack className="min-w-0 privy-hero-panel privy-grain-overlay rounded-3xl border border-[#E9E9EE] p-4 sm:p-5">
                <Card padding={6} elevation="none" variant="default">
                  <VStack gap={5}>
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={3}
                      className="border-b border-[#E9E9EE] pb-4"
                    >
                      <HStack align="center" gap={3}>
                        <VStack
                          align="center"
                          justify="center"
                          className="h-10 w-10 rounded-lg border border-[#E9E9EE] bg-[#F3F0FF] text-[#060615]"
                        >
                          <Zap className="h-5 w-5" />
                        </VStack>
                        <VStack gap={0.5}>
                          <Heading
                            level={2}
                            className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                          >
                            One-Click Instant Deposit
                          </Heading>
                          <Text size="sm" className="leading-relaxed text-[#475569]">
                            Runs automatically within your Spending Limit (no passkey prompt)
                          </Text>
                        </VStack>
                      </HStack>

                      <Badge
                        variant={hasActivePolicy ? "success" : "neutral"}
                        label={hasActivePolicy ? "Authorized" : "Limit Required"}
                        icon={
                          <StatusDot
                            variant={hasActivePolicy ? "success" : "neutral"}
                            label={
                              hasActivePolicy ? "Authorized" : "Limit Required"
                            }
                            isPulsing={hasActivePolicy}
                          />
                        }
                      />
                    </HStack>

                    <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                      <Card padding={4} variant="muted">
                        <VStack gap={1}>
                          <Text size="2xs" className="text-[#475569]">
                            Spendable Wallet USDC
                          </Text>
                          <Text
                            size="2xl"
                            weight="medium"
                            hasTabularNumbers
                            className="text-[#111113]"
                          >
                            $
                            {snapshot
                              ? formatStroopsToUsdc(
                                  snapshot.usdcBalanceStroops,
                                  2
                                )
                              : "0.00"}
                          </Text>
                        </VStack>
                      </Card>

                      <Card padding={4} variant="muted">
                        <VStack gap={1}>
                          <Text size="2xs" className="text-[#475569]">
                            Remaining Spending Limit
                          </Text>
                          <Text
                            size="2xl"
                            weight="medium"
                            hasTabularNumbers
                            className="text-[#5E5CE6]"
                          >
                            ${formatStroopsToUsdc(remaining, 2)}
                          </Text>
                        </VStack>
                      </Card>
                    </Grid>

                    <VStack gap={3}>
                      <TextInput
                        label="Deposit Amount (USDC)"
                        value={depositAmount}
                        onChange={(val) => setDepositAmount(val)}
                        placeholder="1.00"
                        inputMode="decimal"
                        width="100%"
                      />
                      <VStack className="veloce-btn-wrap veloce-indigo" width="100%">
                        <Button
                          variant="primary"
                          label="Execute Instant Deposit"
                          icon={<Zap className="h-4 w-4" />}
                          isLoading={busyAction === "sessionDeposit"}
                          isDisabled={
                            busyAction !== null &&
                            busyAction !== "sessionDeposit"
                          }
                          onClick={() => void sessionDepositAction(depositAmount)}
                          width="100%"
                        />
                      </VStack>
                    </VStack>

                    {!hasActivePolicy ? (
                      <HStack align="center" gap={2} wrap="wrap">
                        <Text size="sm" className="text-[#475569]">
                          No active Spending Limit found on this Passkey Wallet.
                        </Text>
                        <Button
                          as={NextLink}
                          href="/policy"
                          variant="ghost"
                          size="sm"
                          label="Set Spending Limit →"
                        />
                      </HStack>
                    ) : (
                      !sessionKeyMatchesPolicy && (
                        <HStack
                          align="center"
                          justify="between"
                          gap={2}
                          wrap="wrap"
                          className="rounded-xl border border-indigo-100/80 bg-[#F4F3F8] p-3"
                        >
                          <Text size="xsm" className="text-[#475569]">
                            Session key changed or policy not active—click Re-Authorize Policy on /policy.
                          </Text>
                          <Button
                            as={NextLink}
                            href="/policy"
                            variant="secondary"
                            size="sm"
                            label="Re-Authorize Policy →"
                          />
                        </HStack>
                      )
                    )}
                  </VStack>
                </Card>
              </VStack>

              {/* Collapsed-by-default Session Key Rotation Disclosure */}
              <VStack
                width="100%"
                className="overflow-hidden rounded-2xl border border-[#E9E9EE] bg-[#FAFAFC]"
              >
                <button
                  type="button"
                  suppressHydrationWarning
                  aria-expanded={sessionToolsOpen}
                  onClick={() => setSessionToolsOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-5 py-3.5 text-left transition hover:bg-[#F4F3F8]/70"
                >
                  <HStack align="center" gap={2}>
                    <KeyRound className="h-4 w-4 text-[#5E5CE6]" />
                    <Text size="sm" weight="semibold" className="text-[#111113]">
                      Advanced Session Controls
                    </Text>
                  </HStack>
                  <ChevronDown
                    className={`h-4 w-4 text-[#7C7C84] transition-transform duration-200 ${
                      sessionToolsOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                <AnimatePresence initial={false}>
                  {sessionToolsOpen && (
                    <MotionVStack
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                      width="100%"
                      className="overflow-hidden border-t border-[#E9E9EE] bg-white"
                    >
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={3}
                        padding={4}
                        width="100%"
                      >
                        <VStack gap={0.5} maxWidth={320}>
                          <Text size="sm" weight="semibold" className="text-[#111113]">
                            Rotate Browser Session Key
                          </Text>
                          <Text size="sm" className="text-[#475569]">
                            Generate a fresh session credential for future spending rules.
                          </Text>
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Rotate Session Key"
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          onClick={rotateSessionKeyAction}
                        />
                      </HStack>
                    </MotionVStack>
                  )}
                </AnimatePresence>
              </VStack>
            </VStack>

            {/* Right Card: Security Checks */}
            <VStack className="min-w-0">
              <Card padding={6} elevation="none" variant="default">
                <VStack gap={5}>
                  <HStack align="center" gap={3}>
                    <VStack
                      align="center"
                      justify="center"
                      className="h-10 w-10 rounded-lg border border-[#FECACA] bg-[#FEF3F2] text-[#D92D20]"
                    >
                      <ShieldAlert className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Security Checks
                      </Heading>
                      <Text size="sm" className="leading-relaxed text-[#475569]">
                        Verify live that Spending Limits block unauthorized transfers and token approvals.
                      </Text>
                    </VStack>
                  </HStack>

                  <VStack gap={3}>
                    <Card padding={4} variant="muted">
                      <VStack gap={3}>
                        <VStack gap={1}>
                          <Text
                            size="sm"
                            weight="semibold"
                            className="text-[#111113]"
                          >
                            1. Unauthorized Recipient Transfer
                          </Text>
                          <Text size="sm" className="leading-relaxed text-[#475569]">
                            Attempts to send USDC from the Passkey Wallet to an external address instead of the Protected Vault.
                          </Text>
                        </VStack>
                        <Button
                          variant="destructive"
                          label="Test Unauthorized Recipient"
                          icon={<ShieldAlert className="h-3.5 w-3.5" />}
                          isLoading={busyAction === "attackRecipient"}
                          isDisabled={
                            busyAction !== null &&
                            busyAction !== "attackRecipient"
                          }
                          onClick={() =>
                            void runSecurityCheckAction("wrong_recipient")
                          }
                          width="100%"
                        />
                      </VStack>
                    </Card>

                    <Card padding={4} variant="muted">
                      <VStack gap={3}>
                        <VStack gap={1}>
                          <Text
                            size="sm"
                            weight="semibold"
                            className="text-[#111113]"
                          >
                            2. Token Approval Bypass
                          </Text>
                          <Text size="sm" className="leading-relaxed text-[#475569]">
                            Attempts to grant an unrestricted spending approval outside of direct Protected Vault deposits.
                          </Text>
                        </VStack>
                        <Button
                          variant="destructive"
                          label="Test Token Approval Bypass"
                          icon={<Ban className="h-3.5 w-3.5" />}
                          isLoading={busyAction === "attackApprove"}
                          isDisabled={
                            busyAction !== null &&
                            busyAction !== "attackApprove"
                          }
                          onClick={() =>
                            void runSecurityCheckAction("approve_bypass")
                          }
                          width="100%"
                        />
                      </VStack>
                    </Card>
                  </VStack>

                  {attackResult && (
                    <VStack
                      padding={4}
                      gap={2}
                      className="rounded-2xl border border-emerald-200 bg-emerald-50/70"
                    >
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={2}
                      >
                        <HStack align="center" gap={1.5}>
                          <ShieldCheck className="h-4 w-4 text-emerald-700" />
                          <Text
                            size="xsm"
                            weight="semibold"
                            className="text-emerald-900"
                          >
                            Blocked by On-Chain Spending Limit
                          </Text>
                        </HStack>
                        {attackResult.txHash && (
                          <AstryxLink
                            href={stellarExpertTxUrl(attackResult.txHash)}
                            isExternalLink
                            weight="medium"
                          >
                            View Proof
                          </AstryxLink>
                        )}
                      </HStack>
                      <Text size="xsm" className="text-[#060615]">
                        {attackResult.errorSummary}
                      </Text>
                      <Text size="2xs" className="text-[#7C7C84]">
                        Wallet balance, vault balance, and spending limit remained completely unchanged.
                      </Text>
                    </VStack>
                  )}
                </VStack>
              </Card>
            </VStack>
          </Grid>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

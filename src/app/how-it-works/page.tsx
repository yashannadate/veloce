"use client";

import React, { useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  Fingerprint,
  Globe,
  KeyRound,
  Landmark,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";

const MotionVStack = motion.create(VStack);

interface LifecycleStep {
  id: number;
  label: string;
  headline: string;
  plainEnglish: string;
  underTheHood: string;
  zeroGasReason: string;
  activeNode: number;
}

const LIFECYCLE_STEPS: LifecycleStep[] = [
  {
    id: 0,
    label: "1. Biometric Passkey Wallet & XLM Swap",
    headline: "Biometric WebAuthn P-256 passkeys, $25 faucet & 1-tap XLM-to-USDC swap",
    plainEnglish:
      "Sign in with Face ID, Touch ID, Windows Hello, or device PIN - staying signed in across refreshes. Claim $25 Testnet USDC, check Spendable USDC and Native XLM balances, send USDC or XLM gaslessly, or convert XLM (> 0.1 XLM) into USDC in 1 tap.",
    underTheHood:
      "Your device creates a hardware-backed WebAuthn P-256 keypair tied to your Soroban smart account (C...). Convert XLM to USDC queries live Horizon Testnet DEX strict-send paths and executes a passkey-authorized swap settled via USDC SAC.",
    zeroGasReason:
      "Wallet deploy, USDC/XLM transfers, faucet top-ups, and Stellar DEX XLM-to-USDC swaps are gas-sponsored with $0.00 User XLM.",
    activeNode: 0,
  },
  {
    id: 1,
    label: "2. Protected Savings Vault",
    headline: "Isolate savings from spendable USDC with passkey-only withdrawals",
    plainEnglish:
      "Keep everyday Spendable Wallet USDC and XLM ready for sends, swaps, and cross-chain transfers, while locking long-term savings inside your isolated Protected Vault.",
    underTheHood:
      "DemoVault tracks deposited USDC balances per smart account separately from everyday wallet tokens. Withdrawals enforce strict CEI balance checks and require direct biometric owner authorization.",
    zeroGasReason:
      "Depositing to and withdrawing from your Protected Vault runs gaslessly for $0.00 User XLM.",
    activeNode: 1,
  },
  {
    id: 2,
    label: "3. On-Chain Spending Limits",
    headline: "One-tap daily USDC caps that fail closed on unauthorized calls",
    plainEnglish:
      "Enable a daily USDC spending limit and approved contact allowlist in one passkey confirmation. Unauthorized destinations and open token approvals fail immediately.",
    underTheHood:
      "RecipientCapPolicy verifies every authorized transfer against your remaining daily cap, expiry, and approved destination on-chain - rejecting approve() bypasses atomically.",
    zeroGasReason:
      "Activating or pausing your daily spending limit runs with $0.00 User XLM, and you retain 1-tap instant pause control.",
    activeNode: 2,
  },
  {
    id: 3,
    label: "4. Cross-Chain & Stealth USDC Rails",
    headline: "Circle CCTP across Base, Ethereum, Arbitrum, Optimism & Polygon with stealth claiming",
    plainEnglish:
      "Choose your destination network (Base Sepolia Domain 6 default), send USDC with automatic Base Sepolia delivery, toggle optional one-time stealth privacy, and claim incoming stealth payments extension-free.",
    underTheHood:
      "VeloceRouter & FeeForwarder initiate Stellar-side CCTP V2 burns (Domain 27 -> Domain 6), /api/veloce/settle-base executes MessageTransmitter::receiveMessage, and /api/veloce/claim-stealth sweeps stealth addresses via EIP-3009 signatures.",
    zeroGasReason:
      "Stellar sends and Base Sepolia stealth claims require $0.00 User XLM or destination ETH from the end user.",
    activeNode: 3,
  },
];

type FirewallScenarioId = "valid" | "wrong_recipient" | "approve_bypass";

interface FirewallScenario {
  id: FirewallScenarioId;
  buttonLabel: string;
  actionSummary: string;
  outcomeTitle: string;
  allowed: boolean;
  checks: { label: string; passed: boolean; detail: string }[];
}

const FIREWALL_SCENARIOS: Record<FirewallScenarioId, FirewallScenario> = {
  valid: {
    id: "valid",
    buttonLabel: "Authorized Transfer Within Daily Limit ($2.00 USDC)",
    actionSummary:
      "Authorized Transfer requests $2.00 USDC within your Daily Spending Limit",
    outcomeTitle: "Approved & Settled Atomically",
    allowed: true,
    checks: [
      {
        label: "Transfers Only",
        passed: true,
        detail: "Call matches an Authorized Transfer - not an open approval",
      },
      {
        label: "Vault & Allowlist Locked",
        passed: true,
        detail: "Destination strictly matches approved Protected Vault allowlist",
      },
      {
        label: "Within $100 Daily Spending Limit",
        passed: true,
        detail: "Cumulative usage stays under authorized Daily Spending Limit",
      },
    ],
  },
  wrong_recipient: {
    id: "wrong_recipient",
    buttonLabel: "Unauthorized External Transfer ($5.00 USDC)",
    actionSummary:
      "Blocked attempt tries to bypass your Daily Spending Limit allowlist",
    outcomeTitle: "Blocked: Recipient is not on your approved allowlist",
    allowed: false,
    checks: [
      {
        label: "Transfers Only",
        passed: true,
        detail: "Function is a USDC transfer, proceeding to allowlist check",
      },
      {
        label: "Allowlist Guard",
        passed: false,
        detail: "Destination mismatch - blocked atomically on-chain",
      },
      {
        label: "Balance & Daily Limit Preserved",
        passed: true,
        detail: "Transaction fails closed; $0.00 moved and daily cap stays intact",
      },
    ],
  },
  approve_bypass: {
    id: "approve_bypass",
    buttonLabel: "Token Approval Bypass (approve())",
    actionSummary:
      "Untrusted request asks for an unlimited USDC spending approval outside Daily Spending Limit rules",
    outcomeTitle: "Blocked: Persistent token approvals are disabled",
    allowed: false,
    checks: [
      {
        label: "Transfers Only",
        passed: false,
        detail: "Persistent token approvals (approve) are rejected on-chain",
      },
      {
        label: "Fail-Closed Guardrail",
        passed: true,
        detail: "Smart account Daily Spending Limit aborts before ledger state updates",
      },
      {
        label: "Zero Allowance Leakage",
        passed: true,
        detail: "Protected Vault funds and wallet balances stay completely intact",
      },
    ],
  },
};

const PIPELINE_NODES = [
  { label: "1. Biometric Passkey Wallet", icon: Fingerprint },
  { label: "2. Protected Savings Vault", icon: ShieldCheck },
  { label: "3. On-Chain Spending Limits", icon: KeyRound },
  { label: "4. Cross-Chain & Stealth Rails", icon: Globe },
];

export default function HowItWorksPage() {
  const { smartAccountId } = useVeloce();
  const [stepIdx, setStepIdx] = useState<number>(0);
  const [scenarioId, setScenarioId] = useState<FirewallScenarioId>("valid");
  const [simVaultUsdc, setSimVaultUsdc] = useState<number>(2);
  const [simSpentUsdc, setSimSpentUsdc] = useState<number>(2);
  void smartAccountId;

  const activeStep = LIFECYCLE_STEPS[stepIdx];
  const scenario = FIREWALL_SCENARIOS[scenarioId];

  function handleSelectScenario(id: FirewallScenarioId) {
    setScenarioId(id);
    if (id === "valid") {
      setSimVaultUsdc((prev) => (prev + 2 <= 100 ? prev + 2 : 2));
      setSimSpentUsdc((prev) => (prev + 2 <= 100 ? prev + 2 : 2));
    }
  }

  return (
    <VeloceShell>
      {/* Section A - Hero */}
      <VStack as="section" width="100%" className="overflow-x-hidden bg-white py-12 sm:py-20">
        <VStack
          gap={6}
          align="start"
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <Badge variant="purple" label="System Architecture" />

          <Heading
            level={1}
            className="max-w-3xl text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-[52px]"
          >
            How Veloce secures and moves{" "}
            <Text as="span" type="inherit" className="text-neutral-400">
              every digital dollar
            </Text>
          </Heading>

          <Text className="max-w-2xl text-base leading-relaxed text-[#475569] sm:text-lg">
            Explore how biometric passkeys, isolated savings vaults, on-chain
            spending limits, and gasless cross-chain rails work together from
            first sign-in to final settlement.
          </Text>

          <HStack gap={3} align="center" wrap="wrap">
            <VStack className="veloce-indigo">
              <Button
                as={Link}
                href="/wallet"
                variant="primary"
                size="lg"
                label="Open Wallet & Vault"
                icon={<Fingerprint className="h-4 w-4" />}
              />
            </VStack>
            <Button
              as={Link}
              href="/policy"
              variant="secondary"
              size="lg"
              label="Configure Spending Limits"
            />
          </HStack>
        </VStack>
      </VStack>

      {/* Section B - Interactive 4-Step Transaction Lifecycle */}
      <VStack
        as="section"
        width="100%"
        className="overflow-x-hidden border-y border-[#ECEEF2] bg-[#F4F3F8] py-14 sm:py-20"
      >
        <VStack
          gap={8}
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <VStack gap={2} className="max-w-2xl">
            <Text
              as="span"
              className="text-[11px] font-semibold uppercase tracking-widest text-[#5E5CE6]"
            >
              TRANSACTION LIFECYCLE
            </Text>
            <Heading
              level={2}
              className="text-2xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Four steps from biometric sign-in{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                to cross-chain settlement
              </Text>
            </Heading>
          </VStack>

          {/* Clickable Step Pills with Framer Motion layoutId */}
          <HStack gap={2} wrap="wrap" width="100%">
            {LIFECYCLE_STEPS.map((step) => {
              const isSelected = step.id === stepIdx;
              return (
                <ClickableCard
                  key={step.id}
                  label={step.label}
                  onClick={() => setStepIdx(step.id)}
                  padding={0}
                  variant="transparent"
                >
                  <VStack className="relative overflow-hidden rounded-full border border-[#E5E4EE] bg-white px-4 py-2">
                    {isSelected && (
                      <MotionVStack
                        layoutId="lifecycle-step-pill"
                        transition={{
                          type: "spring",
                          stiffness: 420,
                          damping: 32,
                        }}
                        className="absolute inset-0 rounded-full bg-[#5E5CE6]"
                      />
                    )}
                    <Text
                      as="span"
                      type="inherit"
                      className={`relative z-10 text-sm font-medium ${
                        isSelected ? "text-white" : "text-[#475569]"
                      }`}
                    >
                      {step.label}
                    </Text>
                  </VStack>
                </ClickableCard>
              );
            })}
          </HStack>

          {/* Interactive Architecture Flow Card */}
          <Card padding={6} className="border-[#E5E4EE] bg-white">
            <VStack gap={6} width="100%">
              {/* Animated Pipeline Visualization */}
              <VStack
                width="100%"
                className="rounded-2xl border border-[#ECEEF2] bg-[#FAFAFC] p-5"
              >
                <Grid
                  columns={{ minWidth: 180, max: 4 }}
                  gap={4}
                  width="100%"
                  align="center"
                >
                  {PIPELINE_NODES.map((node, idx) => {
                    const Icon = node.icon;
                    const reached = idx <= activeStep.activeNode;
                    const isCurrent = idx === activeStep.activeNode;
                    return (
                      <MotionVStack
                        key={node.label}
                        animate={{
                          scale: isCurrent ? 1.02 : 1,
                          opacity: reached ? 1 : 0.6,
                        }}
                        transition={{ duration: 0.25 }}
                        className={
                          isCurrent
                            ? "rounded-xl border border-[#5E5CE6] bg-white p-4 shadow-sm"
                            : reached
                              ? "rounded-xl border border-emerald-200 bg-emerald-50/50 p-4"
                              : "rounded-xl border border-[#ECEEF2] bg-white p-4"
                        }
                      >
                        <VStack gap={2} align="start">
                          <HStack align="center" justify="between" width="100%">
                            <VStack
                              align="center"
                              justify="center"
                              className={
                                isCurrent
                                  ? "h-8 w-8 rounded-lg bg-[#5E5CE6] text-white"
                                  : reached
                                    ? "h-8 w-8 rounded-lg bg-emerald-500/15 text-emerald-700"
                                    : "h-8 w-8 rounded-lg bg-[#F4F3F8] text-[#7C7C84]"
                              }
                            >
                              <Icon className="h-4 w-4" />
                            </VStack>
                            {reached && (
                              <CheckCircle2
                                className={`h-4 w-4 ${
                                  isCurrent
                                    ? "text-[#5E5CE6]"
                                    : "text-emerald-600"
                                }`}
                              />
                            )}
                          </HStack>
                          <Text
                            size="xsm"
                            weight="semibold"
                            className="text-[#111113]"
                          >
                            {node.label}
                          </Text>
                        </VStack>
                      </MotionVStack>
                    );
                  })}
                </Grid>

                {/* Animated Packet Flow Track */}
                <VStack width="100%" className="mt-4 overflow-hidden rounded-full bg-[#ECEEF2] h-1.5">
                  <MotionVStack
                    animate={{
                      width: `${((activeStep.activeNode + 1) / 4) * 100}%`,
                    }}
                    transition={{ type: "spring", stiffness: 260, damping: 28 }}
                    className="h-full rounded-full bg-[#5E5CE6]"
                  />
                </VStack>
              </VStack>

              {/* Step Explanation */}
              <AnimatePresence mode="wait">
                <MotionVStack
                  key={activeStep.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.2 }}
                  gap={4}
                  width="100%"
                >
                  <Heading
                    level={3}
                    className="text-2xl font-normal tracking-[-0.02em] text-[#111113]"
                  >
                    {activeStep.headline}
                  </Heading>

                  <Grid
                    columns={{ minWidth: 240, max: 3 }}
                    gap={4}
                    width="100%"
                  >
                    <Card padding={4} variant="muted">
                      <VStack gap={1.5}>
                        <Text
                          size="2xs"
                          weight="semibold"
                          className="uppercase tracking-wider text-[#5E5CE6]"
                        >
                          For Users
                        </Text>
                        <Text
                          size="sm"
                          className="leading-relaxed text-[#111113]"
                        >
                          {activeStep.plainEnglish}
                        </Text>
                      </VStack>
                    </Card>

                    <Card padding={4} variant="muted">
                      <VStack gap={1.5}>
                        <Text
                          size="2xs"
                          weight="semibold"
                          className="uppercase tracking-wider text-[#7C7C84]"
                        >
                          Under the Hood
                        </Text>
                        <Text
                          size="sm"
                          className="leading-relaxed text-[#475569]"
                        >
                          {activeStep.underTheHood}
                        </Text>
                      </VStack>
                    </Card>

                    <Card padding={4} variant="muted">
                      <VStack gap={1.5}>
                        <Text
                          size="2xs"
                          weight="semibold"
                          className="uppercase tracking-wider text-emerald-700"
                        >
                          Why $0 User XLM Works
                        </Text>
                        <Text
                          size="sm"
                          className="leading-relaxed text-[#475569]"
                        >
                          {activeStep.zeroGasReason}
                        </Text>
                      </VStack>
                    </Card>
                  </Grid>
                </MotionVStack>
              </AnimatePresence>
            </VStack>
          </Card>
        </VStack>
      </VStack>

      {/* Section C - Interactive "Try the Security Firewall" Sandbox */}
      <VStack as="section" width="100%" className="bg-white py-16 sm:py-20">
        <VStack
          gap={8}
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <VStack gap={2} className="max-w-2xl">
            <Text
              as="span"
              className="text-[11px] font-semibold uppercase tracking-widest text-[#5E5CE6]"
            >
              INTERACTIVE SANDBOX
            </Text>
            <Heading
              level={2}
              className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Try the security firewall{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                yourself
              </Text>
            </Heading>
            <Text className="text-base text-[#475569]">
              Simulate both a valid deposit and malicious requests to see why
              Veloce enforces strict spending boundaries on-chain.
            </Text>
          </VStack>

          <Grid
            columns={{ minWidth: 320, max: 2 }}
            gap={8}
            width="100%"
            align="start"
          >
            {/* Left: Interactive Action Triggers */}
            <VStack gap={3} width="100%">
              {(
                Object.values(FIREWALL_SCENARIOS) as FirewallScenario[]
              ).map((item) => {
                const isSelected = item.id === scenarioId;
                return (
                  <ClickableCard
                    key={item.id}
                    label={item.buttonLabel}
                    onClick={() => handleSelectScenario(item.id)}
                    padding={0}
                    variant="transparent"
                    width="100%"
                  >
                    <VStack
                      gap={1.5}
                      align="start"
                      width="100%"
                      className={
                        isSelected
                          ? "rounded-2xl border border-[#5E5CE6] bg-[#F4F3F8] p-5 transition-colors"
                          : "rounded-2xl border border-[#ECEEF2] bg-white p-5 transition-colors hover:border-[#5E5CE6]/40"
                      }
                    >
                      <HStack align="center" justify="between" width="100%">
                        <Text
                          size="sm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          {item.buttonLabel}
                        </Text>
                        {item.allowed ? (
                          <Zap className="h-4 w-4 text-[#5E5CE6]" />
                        ) : (
                          <ShieldAlert className="h-4 w-4 text-rose-600" />
                        )}
                      </HStack>
                      <Text size="xsm" className="text-[#475569]">
                        {item.actionSummary}
                      </Text>
                    </VStack>
                  </ClickableCard>
                );
              })}
            </VStack>

            {/* Right: Live Animated Firewall Evaluation */}
            <Card padding={6} className="border-[#ECEEF2] bg-[#FAFAFC]">
              <VStack gap={5} width="100%">
                <HStack
                  align="center"
                  justify="between"
                  wrap="wrap"
                  gap={3}
                  className="border-b border-[#ECEEF2] pb-4"
                >
                  <VStack gap={0.5}>
                    <Text size="2xs" className="text-[#7C7C84]">
                      Simulated Protected Vault
                    </Text>
                    <Text className="text-2xl font-medium tracking-[-0.02em] text-[#111113] tabular-nums">
                      ${simVaultUsdc.toFixed(2)} USDC
                    </Text>
                  </VStack>
                  <VStack gap={0.5} align="end">
                    <Text size="2xs" className="text-[#7C7C84]">
                      Simulated Cap Used
                    </Text>
                    <Text
                      size="sm"
                      weight="semibold"
                      className="text-[#5E5CE6] tabular-nums"
                    >
                      ${simSpentUsdc.toFixed(2)} / $100.00 USDC
                    </Text>
                  </VStack>
                </HStack>

                <AnimatePresence mode="wait">
                  <MotionVStack
                    key={`${scenario.id}-${simVaultUsdc}`}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.2 }}
                    gap={3}
                    width="100%"
                  >
                    <HStack
                      align="center"
                      gap={2}
                      className={`rounded-xl px-4 py-3 ${
                        scenario.allowed
                          ? "border border-emerald-200 bg-emerald-50 text-emerald-900"
                          : "border border-rose-200 bg-rose-50 text-rose-900"
                      }`}
                    >
                      {scenario.allowed ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                      ) : (
                        <Ban className="h-4 w-4 shrink-0 text-rose-600" />
                      )}
                      <Text size="sm" weight="semibold">
                        {scenario.outcomeTitle}
                      </Text>
                    </HStack>

                    {scenario.checks.map((chk) => (
                      <HStack
                        key={chk.label}
                        align="start"
                        justify="between"
                        gap={3}
                        className="rounded-xl border border-[#ECEEF2] bg-white p-3.5"
                      >
                        <VStack gap={0.5}>
                          <Text
                            size="xsm"
                            weight="semibold"
                            className="text-[#111113]"
                          >
                            {chk.label}
                          </Text>
                          <Text size="xsm" className="text-[#475569]">
                            {chk.detail}
                          </Text>
                        </VStack>
                        {chk.passed ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" />
                        )}
                      </HStack>
                    ))}
                  </MotionVStack>
                </AnimatePresence>
              </VStack>
            </Card>
          </Grid>
        </VStack>
      </VStack>

      {/* Section C2 - Complete Platform Capabilities Breakdown */}
      <VStack
        as="section"
        width="100%"
        className="border-t border-[#ECEEF2] bg-white py-14 sm:py-18"
      >
        <VStack
          gap={8}
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <VStack gap={2} className="max-w-2xl">
            <Text
              as="span"
              className="text-[11px] font-semibold uppercase tracking-widest text-[#5E5CE6]"
            >
              COMPLETE CAPABILITIES
            </Text>
            <Heading
              level={2}
              className="text-2xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Everything built into{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                Veloce today
              </Text>
            </Heading>
          </VStack>

          <Grid columns={{ minWidth: 260, max: 2 }} gap={5} width="100%">
            <Card padding={6} className="border-[#ECEEF2] bg-[#FAFAFC]">
              <VStack gap={3} align="start">
                <HStack align="center" justify="between" width="100%">
                  <VStack
                    align="center"
                    justify="center"
                    className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                  >
                    <Wallet className="h-5 w-5" />
                  </VStack>
                  <Badge variant="green" label="Wallet & Vault" />
                </HStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  USDC &lt;-&gt; XLM Swap &amp; Gasless Transfers
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Track live Spendable USDC and Native XLM balances side by side,
                  claim $25 Testnet USDC or 25 Testnet XLM from the faucet, send
                  USDC or XLM gaslessly to any Stellar G.../C... address, or swap
                  bidirectionally between USDC and XLM via live Stellar DEX.
                </Text>
                <Button
                  as={Link}
                  href="/wallet"
                  variant="secondary"
                  size="sm"
                  label="Open Wallet & Vault"
                  endContent={<ArrowRight className="h-3.5 w-3.5" />}
                />
              </VStack>
            </Card>

            <Card padding={6} className="border-[#ECEEF2] bg-[#FAFAFC]">
              <VStack gap={3} align="start">
                <HStack align="center" justify="between" width="100%">
                  <VStack
                    align="center"
                    justify="center"
                    className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                  >
                    <RefreshCw className="h-5 w-5" />
                  </VStack>
                  <Badge variant="purple" label="Multi-Chain CCTP" />
                </HStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Auto-Settled Cross-Chain &amp; Stealth Inbox
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Select from Base Sepolia (Domain 6 default), Ethereum Sepolia,
                  Arbitrum Sepolia, OP Sepolia, and Polygon Amoy. Base Sepolia
                  transfers settle automatically server-side, while Private Stealth
                  Delivery pairs auto-scanning with 1-tap EIP-3009 claims.
                </Text>
                <Button
                  as={Link}
                  href="/transfers"
                  variant="secondary"
                  size="sm"
                  label="Open Send & Receive"
                  endContent={<ArrowRight className="h-3.5 w-3.5" />}
                />
              </VStack>
            </Card>

            <Card padding={6} className="border-[#ECEEF2] bg-[#FAFAFC]">
              <VStack gap={3} align="start">
                <HStack align="center" justify="between" width="100%">
                  <VStack
                    align="center"
                    justify="center"
                    className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                  >
                    <Landmark className="h-5 w-5" />
                  </VStack>
                  <Badge variant="info" label="CEI + Guardrails" />
                </HStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Protected Vault &amp; 1-Tap Daily Limits
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Move USDC smoothly between Spendable Wallet and Protected Vault,
                  set single-prompt daily USDC caps and contact allowlists on-chain,
                  and enforce strict CEI balance/address validation before signing.
                </Text>
                <Button
                  as={Link}
                  href="/policy"
                  variant="secondary"
                  size="sm"
                  label="Open Spending Limits"
                  endContent={<ArrowRight className="h-3.5 w-3.5" />}
                />
              </VStack>
            </Card>

            <Card padding={6} className="border-[#ECEEF2] bg-[#FAFAFC]">
              <VStack gap={3} align="start">
                <HStack align="center" justify="between" width="100%">
                  <VStack
                    align="center"
                    justify="center"
                    className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                  >
                    <ShieldCheck className="h-5 w-5" />
                  </VStack>
                  <Badge variant="neutral" label="Activity & Proofs" />
                </HStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Timestamped Activity &amp; Live Explorer Links
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Every faucet credit, XLM swap, vault transfer, stealth claim, and
                  spending limit update logs to Activity automatically with signed
                  amounts, category filters, BaseScan / Stellar Explorer links, and
                  Circle attestation inspection.
                </Text>
                <Button
                  as={Link}
                  href="/activity"
                  variant="secondary"
                  size="sm"
                  label="Open Activity"
                  endContent={<ArrowRight className="h-3.5 w-3.5" />}
                />
              </VStack>
            </Card>
          </Grid>
        </VStack>
      </VStack>

      {/* Section D - 3-Card Architecture Summary + Bottom CTA */}
      <VStack
        as="section"
        width="100%"
        className="border-t border-[#ECEEF2] bg-[#F7F6FA] py-16 sm:py-20"
      >
        <VStack
          gap={10}
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <Grid columns={{ minWidth: 260, max: 3 }} gap={6} width="100%">
            <Card padding={6} className="border-[#ECEEF2] bg-white">
              <VStack gap={3} align="start">
                <VStack
                  align="center"
                  justify="center"
                  className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                >
                  <Fingerprint className="h-5 w-5" />
                </VStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Hardware-Backed Passkeys
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Private biometric material stays inside your device hardware
                  enclave - never stored on Veloce servers.
                </Text>
              </VStack>
            </Card>

            <Card padding={6} className="border-[#ECEEF2] bg-white">
              <VStack gap={3} align="start">
                <VStack
                  align="center"
                  justify="center"
                  className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                >
                  <Globe className="h-5 w-5" />
                </VStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Auto-Settled Cross-Chain &amp; Stealth
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Move USDC across chains with automatic Base Sepolia settlement,
                  optional one-time stealth privacy, and extension-free claims.
                </Text>
              </VStack>
            </Card>

            <Card padding={6} className="border-[#ECEEF2] bg-white">
              <VStack gap={3} align="start">
                <VStack
                  align="center"
                  justify="center"
                  className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                >
                  <Shield className="h-5 w-5" />
                </VStack>
                <Heading level={3} className="text-lg font-medium text-[#111113]">
                  Instant One-Tap Pause &amp; Control
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Pause active daily spending limits in one biometric tap
                  while leaving every vaulted dollar completely intact.
                </Text>
              </VStack>
            </Card>
          </Grid>

          <Card padding={8} className="border-[#27272A] bg-[#111113] sm:p-10">
            <HStack
              align="center"
              justify="between"
              wrap="wrap"
              gap={6}
              width="100%"
            >
              <VStack gap={2} className="max-w-xl">
                <Heading
                  level={2}
                  className="text-2xl font-normal tracking-[-0.02em] text-white sm:text-3xl"
                >
                  Ready to test the real Stellar Testnet flow?
                </Heading>
                <Text size="sm" className="text-[#A1A1AA]">
                  Create a passkey smart wallet in Wallet &amp; Vault or
                  configure your first daily cap in Spending Limits.
                </Text>
              </VStack>

              <HStack gap={3} wrap="wrap">
                <VStack className="veloce-indigo">
                  <Button
                    as={Link}
                    href="/wallet"
                    variant="primary"
                    size="lg"
                    label="Open Wallet & Vault"
                    endContent={<ArrowRight className="h-4 w-4" />}
                  />
                </VStack>
                <VStack className="veloce-dark-surface">
                  <Button
                    as={Link}
                    href="/policy"
                    variant="secondary"
                    size="lg"
                    label="Configure Spending Limits"
                  />
                </VStack>
              </HStack>
            </HStack>
          </Card>
        </VStack>
      </VStack>
    </VeloceShell>
  );
}

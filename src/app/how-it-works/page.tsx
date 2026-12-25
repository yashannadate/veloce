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
  Shield,
  ShieldAlert,
  ShieldCheck,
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
    label: "1. Biometric Passkey Wallet",
    headline: "Create a smart wallet with Face ID or Touch ID",
    plainEnglish:
      "You tap Create Wallet once and approve a biometric prompt on your phone or laptop. There are zero 12-word recovery phrases or browser extensions.",
    underTheHood:
      "Your device generates a hardware-backed WebAuthn P-256 credential tied to a programmable Stellar smart account. Only your biometric signature owns the wallet and vault.",
    zeroGasReason:
      "Account deployment is sponsored by Veloce's relayer so you never need native XLM just to get started.",
    activeNode: 0,
  },
  {
    id: 1,
    label: "2. Policy-Protected Vault",
    headline: "Lock spending rules into an on-chain firewall",
    plainEnglish:
      "Before any automation runs, your passkey authorizes a policy setting the maximum cumulative USDC limit, strict vault destination, and expiration timer.",
    underTheHood:
      "Dual smart-account context rules pair an Ed25519 session signer with RecipientCapPolicy—restricting USDC transfers strictly to DemoVault within max_cap before expiry.",
    zeroGasReason:
      "Policy installation and owner kill-switch revocations are gas-sponsored with $0.00 User XLM.",
    activeNode: 1,
  },
  {
    id: 2,
    label: "3. Zero-Prompt Automated Sessions",
    headline: "Execute instant deposits while blocking unauthorized calls",
    plainEnglish:
      "Approved vault deposits execute in one click with zero biometric popups, while transfers to wrong recipients or token approvals fail immediately on-chain.",
    underTheHood:
      "During validation, the smart account and RecipientCapPolicy verify every parameter before funds move. Violations fail closed so balances and remaining caps stay intact.",
    zeroGasReason:
      "Session-signed deposits are relayed cleanly for $0.00 User XLM, and you can revoke access anytime with your passkey.",
    activeNode: 2,
  },
  {
    id: 3,
    label: "4. Cross-Chain & Stealth USDC Rails",
    headline: "Bridge Stellar USDC to one-time Base Sepolia stealth addresses",
    plainEnglish:
      "Send USDC from Stellar to Base Sepolia with zero XLM—optionally paying a small service fee in USDC—and receive privately via one-time addresses unlocked locally.",
    underTheHood:
      "VeloceRouter atomically pulls USDC and calls Circle TokenMessengerMinter (CCTP), FeeForwarder collects optional USDC service fees with signed quotes, and client-side secp256k1 stealth keys derive one-time 0x... claim addresses.",
    zeroGasReason:
      "Every Stellar cross-chain transaction is relayed with $0.00 User XLM—either free sponsored or paid via an application-level USDC service fee.",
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
    buttonLabel: "Valid Automated Vault Deposit ($2.00 USDC)",
    actionSummary: "Session Key requests USDC transfer of $2.00 to Protected Vault",
    outcomeTitle: "Approved & Settled Atomically",
    allowed: true,
    checks: [
      {
        label: "Transfers Only",
        passed: true,
        detail: "Call matches direct USDC transfer — not an open approval",
      },
      {
        label: "Vault-Locked",
        passed: true,
        detail: "Destination strictly matches your Protected Vault",
      },
      {
        label: "Within $100 Cap",
        passed: true,
        detail: "Cumulative usage stays under authorized allowance before expiry",
      },
    ],
  },
  wrong_recipient: {
    id: "wrong_recipient",
    buttonLabel: "Unauthorized External Wallet Transfer ($5.00 USDC)",
    actionSummary: "Compromised key tries to send $5.00 USDC to an external wallet",
    outcomeTitle: "Blocked: Recipient does not match Protected Vault",
    allowed: false,
    checks: [
      {
        label: "Transfers Only",
        passed: true,
        detail: "Function is a USDC transfer, proceeding to destination check",
      },
      {
        label: "Vault-Locked",
        passed: false,
        detail: "Destination mismatch — blocked atomically inside __check_auth",
      },
      {
        label: "Balance & Cap Preserved",
        passed: true,
        detail: "Transaction fails closed; $0.00 moved and cap remains untouched",
      },
    ],
  },
  approve_bypass: {
    id: "approve_bypass",
    buttonLabel: "Token Approval Bypass (approve())",
    actionSummary: "Compromised key requests an unlimited USDC spending approval",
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
        detail: "Smart account authorization aborts before ledger state updates",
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
  { label: "Biometric Passkey Wallet", icon: Fingerprint },
  { label: "RecipientCapPolicy Vault", icon: ShieldCheck },
  { label: "Zero-Prompt Sessions", icon: KeyRound },
  { label: "VeloceRouter · Stealth Rails", icon: Globe },
];

export default function HowItWorksPage() {
  const { openModal } = useVeloce();
  const [stepIdx, setStepIdx] = useState<number>(0);
  const [scenarioId, setScenarioId] = useState<FirewallScenarioId>("valid");
  const [simVaultUsdc, setSimVaultUsdc] = useState<number>(2);
  const [simSpentUsdc, setSimSpentUsdc] = useState<number>(2);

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
      {/* Section A — Hero */}
      <VStack as="section" width="100%" className="bg-white py-14 sm:py-20">
        <VStack
          gap={6}
          align="start"
          className="mx-auto w-full max-w-[1220px] px-4 sm:px-6"
        >
          <Badge variant="purple" label="Architecture Guide · Plain English" />

          <Heading
            level={1}
            className="max-w-3xl text-[40px] font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-[52px]"
          >
            How Veloce protects and automates{" "}
            <Text as="span" type="inherit" className="text-neutral-400">
              every dollar on Stellar
            </Text>
          </Heading>

          <Text className="max-w-2xl text-base leading-relaxed text-[#475569] sm:text-lg">
            See how biometric passkeys, gas sponsorship, and smart-contract
            spending guardrails work together—even if you are completely new to
            wallets and smart accounts.
          </Text>

          <HStack gap={3} align="center" wrap="wrap">
            <VStack className="veloce-indigo">
              <Button
                variant="primary"
                size="lg"
                label="Launch Live Wallet"
                icon={<Fingerprint className="h-4 w-4" />}
                onClick={() => openModal("passkey")}
              />
            </VStack>
            <Button
              as={Link}
              href="/sessions"
              variant="secondary"
              size="lg"
              label="Open Sessions Lab"
            />
          </HStack>
        </VStack>
      </VStack>

      {/* Section B — Interactive 4-Step Transaction Lifecycle */}
      <VStack
        as="section"
        width="100%"
        className="border-y border-[#ECEEF2] bg-[#F4F3F8] py-16 sm:py-20"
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
              className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Four steps from passkey sign-in{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                to automated safety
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

      {/* Section C — Interactive "Try the Security Firewall" Sandbox */}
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

      {/* Section D — 3-Card Architecture Summary + Bottom CTA */}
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
                  Non-Custodial Passkeys
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Private biometric material stays inside your device hardware
                  enclave—never stored on Veloce servers.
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
                  Zero-XLM Cross-Chain &amp; Stealth
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Bridge Stellar USDC via VeloceRouter or FeeForwarder (USDC fee)
                  to one-time Base Sepolia stealth addresses with $0.00 User XLM.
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
                  Owner Instant Kill-Switch
                </Heading>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Revoke all delegated session keys in one passkey confirmation
                  while leaving every vaulted dollar intact.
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
                  Create a passkey smart wallet in Passkey Wallet &amp; Vault or
                  lock your first spending cap in the Policy Engine.
                </Text>
              </VStack>

              <HStack gap={3} wrap="wrap">
                <VStack className="veloce-indigo">
                  <Button
                    as={Link}
                    href="/wallet"
                    variant="primary"
                    size="lg"
                    label="Open Passkey Wallet"
                    endContent={<ArrowRight className="h-4 w-4" />}
                  />
                </VStack>
                <VStack className="veloce-dark-surface">
                  <Button
                    as={Link}
                    href="/policy"
                    variant="secondary"
                    size="lg"
                    label="Open Policy Engine"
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

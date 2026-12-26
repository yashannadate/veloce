"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { motion, useScroll, useTransform } from "framer-motion";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Fingerprint,
  Globe,
  KeyRound,
  Landmark,
  Lock,
  ScanFace,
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
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { VeloceLogo } from "@/components/VeloceLogo";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import { formatStroopsToUsdc, shortAddress } from "@/lib/orchestrator";

const MotionVStack = motion.create(VStack);

interface ShowcaseItem {
  id: number;
  title: string;
  description: string;
  route: string;
  ctaLabel: string;
  icon: "passkey" | "rails" | "policy" | "sessions";
}

const SHOWCASE_ITEMS: ShowcaseItem[] = [
  {
    id: 0,
    title: "Wallet & Vault",
    description:
      "Hardware-backed WebAuthn passkeys manage Stellar smart accounts with Spendable USDC, native XLM visibility, gasless USDC/XLM sends, 1-tap USDC <-> XLM DEX swaps, and isolated vault savings.",
    route: "/wallet",
    ctaLabel: "Open Wallet & Vault",
    icon: "passkey",
  },
  {
    id: 1,
    title: "Send & Receive",
    description:
      "Move USDC via Circle CCTP across Base, Ethereum, Arbitrum, Optimism, and Polygon with automatic Base Sepolia settlement, $0.00 User XLM, and optional one-time stealth privacy.",
    route: "/transfers",
    ctaLabel: "Open Send & Receive",
    icon: "rails",
  },
  {
    id: 2,
    title: "Spending Limits",
    description:
      "Govern every transfer with programmable daily USDC limits, approved contacts, and one-tap on-chain pause controls.",
    route: "/policy",
    ctaLabel: "Open Spending Limits",
    icon: "policy",
  },
  {
    id: 3,
    title: "Activity",
    description:
      "Review every deposit, cross-chain send, and limit change with live Stellar & Base Sepolia verification.",
    route: "/activity",
    ctaLabel: "Open Activity",
    icon: "sessions",
  },
];

const APPROACH_PILLARS = [
  {
    title: "Create Wallets Instantly",
    description:
      "Onboard users in seconds with Face ID, Touch ID, or device PIN - zero seed phrases, zero extensions, and zero gas fees.",
    icon: Fingerprint,
  },
  {
    title: "Protect Savings in Vaults",
    description:
      "Separate spendable USDC and native XLM (with 1-tap USDC <-> XLM DEX swaps) from locked vault savings that only your passkey can withdraw.",
    icon: Landmark,
  },
  {
    title: "Move USDC Across Chains",
    description:
      "Route Circle CCTP USDC across Base, Ethereum, Arbitrum, Optimism, and Polygon with automatic Base Sepolia settlement and one-tap stealth privacy.",
    icon: Globe,
  },
  {
    title: "Enforce Spending Limits",
    description:
      "Govern every transfer with programmable daily caps and approved contact rules enforced directly on-chain.",
    icon: ShieldCheck,
  },
];

const WORKSPACE_DIRECTORY = [
  {
    title: "Wallet & Vault",
    description:
      "Create or reconnect passkey wallets, track spendable USDC and native XLM balances, run 1-tap USDC <-> XLM DEX swaps, send USDC or XLM gaslessly, and manage Protected Vault deposits and withdrawals.",
    href: "/wallet",
    cta: "Open Wallet & Vault",
    icon: Wallet,
  },
  {
    title: "Spending Limits",
    description:
      "Set daily USDC spending caps and approved-contact limits enforced on-chain with instant one-tap pause.",
    href: "/policy",
    cta: "Open Spending Limits",
    icon: Zap,
  },
  {
    title: "Send & Receive",
    description:
      "Send Circle CCTP USDC across Base, Ethereum, Arbitrum, Optimism, and Polygon with auto-settled Base Sepolia delivery and one-time stealth privacy.",
    href: "/transfers",
    cta: "Open Send & Receive",
    icon: Activity,
  },
];

const SECURITY_METRICS = [
  {
    value: "$0 User XLM",
    label: "Sponsored gas execution for every user action",
  },
  {
    value: "~5s Finality",
    label: "Deterministic Stellar Testnet ledger settlement",
  },
  {
    value: "Daily Caps",
    label: "Fail-closed on-chain verification rejects any policy violation",
  },
  {
    value: "100% Non-Custodial",
    label: "Passkey ownership with instant one-tap pause controls",
  },
];

function IosStatusBar() {
  return (
    <HStack
      align="center"
      justify="between"
      width="100%"
      className="px-2 pb-3 pt-1"
    >
      <Text
        as="span"
        size="xsm"
        weight="semibold"
        className="text-[#060615] tabular-nums tracking-tight"
      >
        9:41
      </Text>

      <HStack
        align="center"
        justify="end"
        className="h-[26px] w-[96px] rounded-full bg-[#09090B] px-2.5"
      >
        <VStack className="h-2.5 w-2.5 rounded-full bg-[#1E1B4B] ring-1 ring-[#312E81]" />
      </HStack>

      <HStack align="center" gap={1.5} className="text-[#060615]">
        <svg
          width="16"
          height="11"
          viewBox="0 0 16 11"
          fill="none"
          aria-hidden="true"
        >
          <rect x="0.5" y="7" width="2.6" height="3.5" rx="0.8" fill="currentColor" />
          <rect x="4.5" y="5" width="2.6" height="5.5" rx="0.8" fill="currentColor" />
          <rect x="8.5" y="3" width="2.6" height="7.5" rx="0.8" fill="currentColor" />
          <rect x="12.5" y="0.5" width="2.6" height="10" rx="0.8" fill="currentColor" />
        </svg>
        <svg
          width="14"
          height="11"
          viewBox="0 0 14 11"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M7 9.2C7.65 9.2 8.15 9.7 8.15 10.35C8.15 11 7.65 11.5 7 11.5C6.35 11.5 5.85 11 5.85 10.35C5.85 9.7 6.35 9.2 7 9.2Z"
            fill="currentColor"
          />
          <path
            d="M4.1 7.2C5.7 5.8 8.3 5.8 9.9 7.2"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M1.7 4.7C4.65 2.15 9.35 2.15 12.3 4.7"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
        <svg
          width="22"
          height="11"
          viewBox="0 0 22 11"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="0.75"
            y="1"
            width="17.5"
            height="9"
            rx="2.3"
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <rect x="2.5" y="2.75" width="14" height="5.5" rx="1" fill="currentColor" />
          <path
            d="M19.8 4V7"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </HStack>
    </HStack>
  );
}

export default function HomePage() {
  const { isOwnerConnected, snapshot, openModal } = useVeloce();
  const [activeScreen, setActiveScreen] = useState<number>(0);
  const heroStageRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: heroStageRef,
    offset: ["start end", "end start"],
  });
  const consoleParallaxY = useTransform(scrollYProgress, [0, 1], [-12, 16]);
  const iphoneParallaxY = useTransform(scrollYProgress, [0, 1], [16, -14]);

  const walletUsdc = snapshot
    ? Number(formatStroopsToUsdc(snapshot.usdcBalanceStroops))
    : 18;
  const vaultUsdc = snapshot
    ? Number(formatStroopsToUsdc(snapshot.vaultBalanceStroops))
    : 2;
  const combinedTotal = walletUsdc + vaultUsdc;

  const formatUsd = (amount: number) =>
    amount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const showcaseWalletUsd = snapshot ? formatUsd(walletUsdc) : "15.74";
  const showcaseVaultUsd = snapshot ? formatUsd(vaultUsdc) : "2.00";
  const showcaseAccountLabel = snapshot?.smartAccountId
    ? shortAddress(snapshot.smartAccountId, 4, 4)
    : "CBHB...53BL";

  const policyInstalled = snapshot?.policyConfig.installed ?? false;
  const capUsdc = policyInstalled
    ? Number(formatStroopsToUsdc(snapshot!.policyConfig.maxCapStroops))
    : 100;
  const spentUsdc = policyInstalled
    ? Number(formatStroopsToUsdc(snapshot!.policyConfig.spentStroops))
    : 2;
  const capPercent =
    capUsdc > 0 ? Math.min(100, Math.round((spentUsdc / capUsdc) * 100)) : 2;
  const expiryLedger = snapshot?.policyConfig.expiryLedger;
  const remainingHours =
    policyInstalled &&
    snapshot &&
    expiryLedger !== undefined &&
    expiryLedger > snapshot.latestLedger
      ? Math.max(
          1,
          Math.round(((expiryLedger - snapshot.latestLedger) * 5) / 3600)
        )
      : 24;

  const renderShowcaseIcon = (icon: ShowcaseItem["icon"], isActive: boolean) => {
    const colorClass = isActive ? "text-[#5E5CE6]" : "text-[#7C7C84]";
    if (icon === "passkey") return <ScanFace className={`h-5 w-5 ${colorClass}`} />;
    if (icon === "rails") return <Globe className={`h-5 w-5 ${colorClass}`} />;
    if (icon === "policy") return <Shield className={`h-5 w-5 ${colorClass}`} />;
    return <KeyRound className={`h-5 w-5 ${colorClass}`} />;
  };

  return (
    <VeloceShell>
      {/* 1. Hero Section (2-Column Split) */}
      <VStack as="section" width="100%" className="bg-white py-14 sm:py-20">
        <VStack className="mx-auto w-full max-w-[1220px] px-4 sm:px-6">
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            gap={10}
            align="center"
            width="100%"
          >
            {/* Left Column - Privy / Unifold Editorial Typography */}
            <VStack gap={5} align="start" width="100%">
              <MotionVStack
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.45,
                  delay: 0.05,
                  ease: [0.22, 1, 0.36, 1],
                }}
                className="will-change-transform"
              >
                <Badge
                  variant="neutral"
                  label="Stellar Testnet · Zero-Gas Passkey Infrastructure"
                />
              </MotionVStack>

              <Heading
                level={1}
                className="text-[44px] font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-[54px]"
              >
                <VStack className="overflow-hidden pb-2 -mb-2">
                  <MotionVStack
                    initial={{ opacity: 0, y: "105%" }}
                    animate={{ opacity: 1, y: "0%" }}
                    transition={{
                      duration: 0.65,
                      delay: 0.12,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className="will-change-transform"
                  >
                    <Text as="span" type="inherit">
                      Build products that hold, move,
                    </Text>
                  </MotionVStack>
                </VStack>
                <VStack className="overflow-hidden pb-3 -mb-3">
                  <MotionVStack
                    initial={{ opacity: 0, y: "105%" }}
                    animate={{ opacity: 1, y: "0%" }}
                    transition={{
                      duration: 0.65,
                      delay: 0.22,
                      ease: [0.22, 1, 0.36, 1],
                    }}
                    className="will-change-transform"
                  >
                    <Text as="span" type="inherit" className="text-neutral-400">
                      and protect digital assets
                    </Text>
                  </MotionVStack>
                </VStack>
              </Heading>

              <MotionVStack
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.55,
                  delay: 0.32,
                  ease: [0.22, 1, 0.36, 1],
                }}
                width="100%"
                className="will-change-transform"
              >
                <Text className="max-w-xl text-base leading-relaxed text-[#475569] sm:text-lg">
                  Spin up zero-gas passkey wallets on Stellar, run 1-tap
                  USDC &lt;-&gt; XLM DEX swaps, route Circle CCTP USDC across
                  Base, Ethereum, Arbitrum, Optimism, and Polygon, and protect
                  funds under fail-closed on-chain guardrails.
                </Text>
              </MotionVStack>

              <MotionVStack
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.55,
                  delay: 0.4,
                  ease: [0.22, 1, 0.36, 1],
                }}
                className="will-change-transform"
              >
                <HStack gap={3} align="center" className="flex-wrap pt-1">
                  <VStack className="veloce-indigo">
                    <Button
                      as={Link}
                      href="/wallet"
                      variant="primary"
                      size="lg"
                      label="Get Started"
                      endContent={<ArrowRight className="h-4 w-4" />}
                    />
                  </VStack>
                </HStack>
              </MotionVStack>
            </VStack>

            {/* Right Column - Privy + Unifold Atmospheric Product Collage */}
            <MotionVStack
              ref={heroStageRef}
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
              width="100%"
              className="relative min-h-[540px] overflow-hidden rounded-3xl border border-indigo-200/70 bg-[radial-gradient(circle_at_20%_15%,#C7D2FE_0%,#DDD6FE_45%,#EEF2FF_100%)] ring-1 ring-inset ring-white/60 will-change-transform"
            >
              {/* Subtle Inline SVG Grain Overlay */}
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.22] mix-blend-overlay"
              >
                <filter id="veloce-hero-grain">
                  <feTurbulence
                    type="fractalNoise"
                    baseFrequency="0.85"
                    numOctaves="3"
                    stitchTiles="stitch"
                  />
                </filter>
                <rect
                  width="100%"
                  height="100%"
                  filter="url(#veloce-hero-grain)"
                />
              </svg>

              {/* Back-Right Layer: Veloce Treasury & Policy Console Card (Privy Style) */}
              <MotionVStack
                initial={{ opacity: 0, y: 28 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.65,
                  delay: 0.2,
                  ease: [0.22, 1, 0.36, 1],
                }}
                style={{ y: consoleParallaxY }}
                className="relative z-0 mx-auto mt-6 w-[calc(100%-2rem)] max-w-[350px] overflow-hidden rounded-2xl border border-neutral-200/80 bg-white/95 shadow-[0_20px_50px_-12px_rgba(17,17,19,0.12)] backdrop-blur-md will-change-transform sm:absolute sm:right-4 sm:top-10 sm:mt-0 sm:w-[368px] sm:max-w-none"
              >
                {/* Browser Top Bar */}
                <HStack
                  align="center"
                  justify="between"
                  width="100%"
                  className="border-b border-[#ECEEF2] bg-[#FAFAFC] px-4 py-2.5"
                >
                  <HStack align="center" gap={1.5}>
                    <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                    <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                    <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                  </HStack>

                  <HStack
                    align="center"
                    gap={1.5}
                    className="rounded-full border border-neutral-200/80 bg-white px-2.5 py-0.5 text-[10px] font-medium text-neutral-500"
                  >
                    <Lock className="h-2.5 w-2.5 text-emerald-600" />
                    <Text as="span" type="inherit">
                      veloce.app/policy
                    </Text>
                  </HStack>

                  <VStack className="w-8" />
                </HStack>

                <VStack gap={4} width="100%" className="p-5">
                  <HStack
                    align="center"
                    justify="between"
                    width="100%"
                    className="border-b border-[#ECEEF2] pb-3"
                  >
                    <VeloceLogo variant="accent" height={18} />
                    <Text
                      as="span"
                      type="inherit"
                      className="inline-flex items-center rounded-full bg-[#5E5CE6]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#5E5CE6]"
                    >
                      Policy Guardrails
                    </Text>
                  </HStack>

                  {/* Metrics Row */}
                  <Grid columns={{ minWidth: 130, max: 2 }} gap={3} width="100%">
                    <VStack
                      gap={1}
                      className="rounded-xl border border-[#ECEEF2] bg-[#FAFAFC] p-3"
                    >
                      <Text size="xsm" className="text-[#475569]">
                        Protected Vault
                      </Text>
                      <Text className="text-xl font-medium tracking-[-0.02em] text-[#111113] tabular-nums">
                        ${formatUsd(vaultUsdc)}
                      </Text>
                      <Text size="2xs" weight="medium" className="text-[#059669]">
                        Passkey-Only
                      </Text>
                    </VStack>

                    <VStack
                      gap={1}
                      className="rounded-xl border border-[#ECEEF2] bg-[#FAFAFC] p-3"
                    >
                      <Text size="xsm" className="text-[#475569]">
                        Active Spend Cap
                      </Text>
                      <Text className="text-xl font-medium tracking-[-0.02em] text-[#111113] tabular-nums">
                        ${formatUsd(capUsdc)}
                      </Text>
                      <Text size="2xs" weight="medium" className="text-[#5E5CE6]">
                        Transfers Only
                      </Text>
                    </VStack>
                  </Grid>

                  {/* 14-Bar Ascending Chart + Balance Legend */}
                  <VStack gap={3} width="100%">
                    <HStack
                      align="end"
                      justify="between"
                      gap={1}
                      width="100%"
                      className="h-14 pt-1"
                    >
                      {[
                        { h: "h-3", tone: "bg-[#5E5CE6]/25" },
                        { h: "h-4", tone: "bg-[#5E5CE6]/30" },
                        { h: "h-3.5", tone: "bg-[#5E5CE6]/30" },
                        { h: "h-5", tone: "bg-[#5E5CE6]/40" },
                        { h: "h-6", tone: "bg-[#5E5CE6]/45" },
                        { h: "h-5.5", tone: "bg-[#5E5CE6]/50" },
                        { h: "h-7", tone: "bg-[#5E5CE6]/60" },
                        { h: "h-8", tone: "bg-[#5E5CE6]/65" },
                        { h: "h-7.5", tone: "bg-[#5E5CE6]/70" },
                        { h: "h-9", tone: "bg-[#5E5CE6]/75" },
                        { h: "h-10", tone: "bg-[#5E5CE6]/85" },
                        { h: "h-11", tone: "bg-[#5E5CE6]/90" },
                        { h: "h-12", tone: "bg-[#5E5CE6]" },
                        { h: "h-14", tone: "bg-[#5E5CE6]" },
                      ].map((bar, idx) => (
                        <VStack
                          key={idx}
                          className={`${bar.h} flex-1 rounded-t-sm ${bar.tone}`}
                        />
                      ))}
                    </HStack>

                    <Text
                      size="2xs"
                      className="text-right font-medium text-[#475569] tabular-nums"
                    >
                      Spendable Wallet ${formatUsd(walletUsdc)} · Protected Vault $
                      {formatUsd(vaultUsdc)}
                    </Text>
                  </VStack>
                </VStack>
              </MotionVStack>

              {/* Front-Left Layer: Interactive Mobile Wallet & Deposit Rail Frame (Unifold + iPhone 16 Pro Style) */}
              <MotionVStack
                initial={{ opacity: 0, y: 44 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.7,
                  delay: 0.32,
                  ease: [0.22, 1, 0.36, 1],
                }}
                style={{ y: iphoneParallaxY }}
                className="relative z-10 mx-auto mt-[-18px] w-[296px] will-change-transform sm:absolute sm:bottom-0 sm:left-6 sm:mt-0 sm:w-[310px] md:left-8"
              >
                <VStack className="relative w-full rounded-t-[48px] border border-[#2C2C30] bg-[#111113] p-[10px] pb-0 shadow-[0_28px_60px_-10px_rgba(17,17,19,0.32)]">
                  {/* Side Hardware Buttons */}
                  <VStack
                    aria-hidden="true"
                    className="absolute -left-[3px] top-[82px] h-5 w-[3px] rounded-l bg-[#2E2E33]"
                  />
                  <VStack
                    aria-hidden="true"
                    className="absolute -left-[3px] top-[118px] h-10 w-[3px] rounded-l bg-[#2E2E33]"
                  />
                  <VStack
                    aria-hidden="true"
                    className="absolute -left-[3px] top-[168px] h-10 w-[3px] rounded-l bg-[#2E2E33]"
                  />
                  <VStack
                    aria-hidden="true"
                    className="absolute -right-[3px] top-[134px] h-14 w-[3px] rounded-r bg-[#2E2E33]"
                  />

                  <VStack
                    width="100%"
                    gap={3}
                    className="overflow-hidden rounded-t-[39px] bg-[#FAFAFC] px-4 pb-10 pt-3.5 sm:px-5"
                  >
                    <IosStatusBar />

                    {/* Centered Passkey Pill + Balance */}
                    <VStack gap={1.5} align="center" width="100%">
                      <Badge
                        variant="purple"
                        label={
                          isOwnerConnected ? "Passkey Active" : "Passkey Active"
                        }
                      />
                      <Text className="text-[32px] font-medium leading-tight tracking-[-0.03em] text-[#111113] tabular-nums">
                        ${formatUsd(combinedTotal)}
                      </Text>
                    </VStack>

                    {/* Interactive Funding & Action List */}
                    <VStack gap={2} width="100%">
                      <MotionVStack
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.42,
                          delay: 0.44,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        width="100%"
                        className="will-change-transform"
                      >
                        <ClickableCard
                          label="Instant Vault Deposit"
                          onClick={() => openModal("passkey")}
                          padding={0}
                          variant="transparent"
                          width="100%"
                        >
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-[#ECEEF2] bg-white px-3 py-2.5 transition-colors hover:border-[#5E5CE6]/50"
                          >
                            <HStack align="center" gap={2}>
                              <VStack
                                align="center"
                                justify="center"
                                className="h-8 w-8 rounded-lg bg-[#5E5CE6]/10 text-[#5E5CE6]"
                              >
                                <Zap className="h-4 w-4" />
                              </VStack>
                              <VStack gap={0} align="start">
                                <Text size="xsm" weight="semibold" className="text-[#111113]">
                                  Instant Vault Deposit
                                </Text>
                                <Text size="2xs" className="text-[#475569]">
                                  Zero biometric popups · Instant
                                </Text>
                              </VStack>
                            </HStack>
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
                          </HStack>
                        </ClickableCard>
                      </MotionVStack>

                      <MotionVStack
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.42,
                          delay: 0.5,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        width="100%"
                        className="will-change-transform"
                      >
                        <ClickableCard
                          label="Cross-Chain USDC Bridge"
                          onClick={() => openModal("cctp")}
                          padding={0}
                          variant="transparent"
                          width="100%"
                        >
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-[#ECEEF2] bg-white px-3 py-2.5 transition-colors hover:border-[#5E5CE6]/50"
                          >
                            <HStack align="center" gap={2}>
                              <VStack
                                align="center"
                                justify="center"
                                className="h-8 w-8 rounded-lg bg-[#EFF6FF] text-[#2563EB]"
                              >
                                <Globe className="h-4 w-4" />
                              </VStack>
                              <VStack gap={0} align="start">
                                <Text size="xsm" weight="semibold" className="text-[#111113]">
                                  Cross-Chain USDC Bridge
                                </Text>
                                <Text size="2xs" className="text-[#475569]">
                                  Base, ETH, Arb, OP &amp; Polygon · $0.00 User XLM
                                </Text>
                              </VStack>
                            </HStack>
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
                          </HStack>
                        </ClickableCard>
                      </MotionVStack>

                      <MotionVStack
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.42,
                          delay: 0.56,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        width="100%"
                        className="will-change-transform"
                      >
                        <ClickableCard
                          label="Stellar Anchor Discovery"
                          onClick={() => openModal("sep")}
                          padding={0}
                          variant="transparent"
                          width="100%"
                        >
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-[#ECEEF2] bg-white px-3 py-2.5 transition-colors hover:border-[#5E5CE6]/50"
                          >
                            <HStack align="center" gap={2}>
                              <VStack
                                align="center"
                                justify="center"
                                className="h-8 w-8 rounded-lg bg-[#F4F3F8] text-[#111113]"
                              >
                                <CreditCard className="h-4 w-4" />
                              </VStack>
                              <VStack gap={0} align="start">
                                <Text size="xsm" weight="semibold" className="text-[#111113]">
                                  Stellar Anchor Discovery
                                </Text>
                                <Text size="2xs" className="text-[#475569]">
                                  Live endpoint &amp; settlement preview
                                </Text>
                              </VStack>
                            </HStack>
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
                          </HStack>
                        </ClickableCard>
                      </MotionVStack>

                      <MotionVStack
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.42,
                          delay: 0.62,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        width="100%"
                        className="will-change-transform"
                      >
                        <Link href="/policy" className="block w-full no-underline">
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-[#ECEEF2] bg-white px-3 py-2.5 transition-colors hover:border-[#5E5CE6]/50"
                          >
                            <HStack align="center" gap={2}>
                              <VStack
                                align="center"
                                justify="center"
                                className="h-8 w-8 rounded-lg bg-[#ECFDF5] text-[#059669]"
                              >
                                <ShieldCheck className="h-4 w-4" />
                              </VStack>
                              <VStack gap={0} align="start">
                                <Text size="xsm" weight="semibold" className="text-[#111113]">
                                  On-Chain Spending Limit
                                </Text>
                                <Text size="2xs" className="text-[#475569]">
                                  Vault-Locked · Active
                                </Text>
                              </VStack>
                            </HStack>
                            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
                          </HStack>
                        </Link>
                      </MotionVStack>
                    </VStack>
                  </VStack>
                </VStack>
              </MotionVStack>

              {/* Subtle Bottom Gradient Fade */}
              <VStack
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-16 bg-gradient-to-t from-[#E6E8FF]/90 to-transparent"
              />
            </MotionVStack>
          </Grid>
        </VStack>
      </VStack>

      {/* 2. The Veloce Approach (3-Column Infrastructure Strip) */}
      <VStack
        as="section"
        width="100%"
        className="border-y border-[#ECEEF2] bg-[#FAFAFC] py-16 sm:py-20"
      >
        <MotionVStack
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          gap={8}
          className="mx-auto w-full max-w-[1220px] px-4 will-change-transform sm:px-6"
        >
          <VStack gap={2} className="max-w-2xl">
            <Text
              size="xsm"
              weight="semibold"
              className="uppercase tracking-wider text-[#5E5CE6]"
            >
              The Veloce Approach
            </Text>
            <Heading
              level={2}
              className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              One platform for every wallet,{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                vault, and cross-chain payment
              </Text>
            </Heading>
          </VStack>

          <Grid columns={{ minWidth: 240, max: 4 }} gap={5} width="100%">
            {APPROACH_PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <Card
                  key={pillar.title}
                  variant="default"
                  className="border-[#ECEEF2] bg-white p-6"
                >
                  <VStack gap={3} align="start">
                    <VStack
                      align="center"
                      justify="center"
                      className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                    >
                      <Icon className="h-5 w-5" />
                    </VStack>
                    <Heading
                      level={3}
                      className="text-lg font-medium tracking-[-0.02em] text-[#060615]"
                    >
                      {pillar.title}
                    </Heading>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      {pillar.description}
                    </Text>
                  </VStack>
                </Card>
              );
            })}
          </Grid>
        </MotionVStack>
      </VStack>

      {/* 3. Interactive 4-Screen Product Showcase (Turnkey Pattern) */}
      <VStack as="section" width="100%" className="bg-white py-16 sm:py-20">
        <MotionVStack
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          gap={8}
          className="mx-auto w-full max-w-[1220px] px-4 will-change-transform sm:px-6"
        >
          <VStack gap={2} className="max-w-2xl">
            <Heading
              level={2}
              className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Easily deploy, protect,{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                and automate across your stack
              </Text>
            </Heading>
            <Text className="text-base text-[#475569]">
              Inspect each live capability inside our interactive workspace.
            </Text>
          </VStack>

          <VStack width="100%">
            <Grid
              columns={{ minWidth: 320, max: 2 }}
              gap={8}
              align="center"
              width="100%"
            >
              {/* Left Interactive Tabs */}
              <VStack gap={3} width="100%">
                {SHOWCASE_ITEMS.map((item) => {
                  const isActive = activeScreen === item.id;
                  return (
                    <ClickableCard
                      key={item.id}
                      label={item.title}
                      onClick={() => setActiveScreen(item.id)}
                      padding={0}
                      variant="transparent"
                      width="100%"
                    >
                      <VStack
                        gap={2}
                        align="start"
                        width="100%"
                        className={
                          isActive
                            ? "rounded-2xl border border-[#5E5CE6] bg-white p-5 shadow-sm transition-colors"
                            : "rounded-2xl border border-transparent bg-[#F7F6FA] p-5 transition-colors hover:border-[#ECEEF2]"
                        }
                      >
                        <HStack align="center" gap={3}>
                          {renderShowcaseIcon(item.icon, isActive)}
                          <Text
                            weight="semibold"
                            size="base"
                            className={
                              isActive ? "text-[#060615]" : "text-[#475569]"
                            }
                          >
                            {item.title}
                          </Text>
                        </HStack>

                        {isActive && (
                          <VStack gap={3} align="start" width="100%">
                            <Text size="sm" className="leading-relaxed text-[#475569]">
                              {item.description}
                            </Text>
                            <Link
                              href={item.route}
                              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5E5CE6] hover:underline"
                            >
                              {item.ctaLabel}
                              <ArrowRight className="h-3.5 w-3.5" />
                            </Link>
                          </VStack>
                        )}
                      </VStack>
                    </ClickableCard>
                  );
                })}
              </VStack>

              {/* Right Soft Lavender Showcase Stage - Real Veloce Web App Cards */}
              <VStack
                width="100%"
                className="veloce-grid-bg overflow-hidden rounded-3xl border border-[#E6E4F0] bg-[#F4F3F8] p-5 sm:p-8"
              >
                <VStack
                  width="100%"
                  className="overflow-hidden rounded-2xl border border-[#ECEEF2] bg-white shadow-sm"
                >
                  {/* Browser Card Header Bar */}
                  <HStack
                    align="center"
                    justify="between"
                    width="100%"
                    className="border-b border-[#ECEEF2] bg-[#FAFAFC] px-4 py-3"
                  >
                    <HStack align="center" gap={1.5}>
                      <VStack className="h-2.5 w-2.5 rounded-full bg-neutral-200" />
                      <VStack className="h-2.5 w-2.5 rounded-full bg-neutral-200" />
                      <VStack className="h-2.5 w-2.5 rounded-full bg-neutral-200" />
                    </HStack>

                    <HStack
                      align="center"
                      gap={1.5}
                      className="rounded-full border border-[#ECEEF2] bg-white px-3 py-1 text-[11px] font-medium text-[#475569]"
                    >
                      <Lock className="h-3 w-3 text-[#059669]" />
                      <Text as="span" type="inherit">
                        {`veloce.app${SHOWCASE_ITEMS[activeScreen]?.route ?? "/wallet"}`}
                      </Text>
                    </HStack>

                    <VStack className="w-8" />
                  </HStack>

                  {/* Active Route Preview Body */}
                  <VStack gap={4} width="100%" className="p-5 sm:p-6">
                    {activeScreen === 0 && (
                      <VStack gap={4} width="100%">
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                        >
                          <HStack align="center" gap={3}>
                            <VStack
                              align="center"
                              justify="center"
                              className="h-9 w-9 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                            >
                              <ScanFace className="h-4 w-4" />
                            </VStack>
                            <VStack gap={0}>
                              <Text size="sm" weight="semibold" className="text-[#111113]">
                                Passkey Smart Account
                              </Text>
                              <Text size="xsm" className="font-mono text-[#475569]">
                                {showcaseAccountLabel}
                              </Text>
                            </VStack>
                          </HStack>
                          <Badge variant="success" label="$0.00 User XLM" />
                        </HStack>

                        <Grid columns={{ minWidth: 160, max: 2 }} gap={3} width="100%">
                          <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-4">
                            <VStack gap={1}>
                              <Text size="xsm" className="text-[#475569]">
                                Spendable Wallet
                              </Text>
                              <Text className="text-xl font-medium tracking-[-0.02em] text-[#111113] tabular-nums">
                                ${showcaseWalletUsd} USDC
                              </Text>
                            </VStack>
                          </Card>
                          <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-4">
                            <VStack gap={1}>
                              <Text size="xsm" className="text-[#475569]">
                                Protected Vault
                              </Text>
                              <Text className="text-xl font-medium tracking-[-0.02em] text-[#5E5CE6] tabular-nums">
                                ${showcaseVaultUsd} USDC
                              </Text>
                            </VStack>
                          </Card>
                        </Grid>

                        <Grid columns={{ minWidth: 150, max: 2 }} gap={3} width="100%">
                          <Button
                            as={Link}
                            href="/wallet"
                            variant="primary"
                            size="sm"
                            label="Withdraw from Vault"
                            width="100%"
                          />
                          <Button
                            as={Link}
                            href="/wallet"
                            variant="secondary"
                            size="sm"
                            label="Renew Storage TTL"
                            width="100%"
                          />
                        </Grid>
                      </VStack>
                    )}

                    {activeScreen === 1 && (
                      <VStack gap={4} width="100%">
                        <Grid
                          columns={{ minWidth: 130, max: 2 }}
                          gap={2}
                          width="100%"
                          className="rounded-xl border border-[#ECEEF2] bg-[#F7F6FA] p-1"
                        >
                          <VStack
                            align="center"
                            justify="center"
                            className="rounded-lg bg-[#111113] px-3 py-1.5 text-white"
                          >
                            <Text
                              as="span"
                              type="inherit"
                              className="text-xs font-medium text-white"
                            >
                              Send Money
                            </Text>
                          </VStack>
                          <VStack
                            align="center"
                            justify="center"
                            className="rounded-lg px-3 py-1.5 text-[#475569]"
                          >
                            <Text
                              as="span"
                              type="inherit"
                              className="text-xs font-medium text-[#475569]"
                            >
                              Receive Privately
                            </Text>
                          </VStack>
                        </Grid>

                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                          className="rounded-xl border border-[#ECEEF2] bg-[#F7F6FA] px-3.5 py-2.5"
                        >
                          <Text size="xsm" weight="medium" className="text-[#111113]">
                            Stellar → Base, ETH, Arb, OP &amp; Polygon
                          </Text>
                          <Badge variant="green" label="No XLM Needed ($0.00 Gas)" />
                        </HStack>

                        <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-3.5">
                          <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                            <VStack gap={0.5}>
                              <Text size="xsm" weight="semibold" className="text-[#111113]">
                                Pay network fee in USDC ($0.25)
                              </Text>
                              <Text size="2xs" className="text-[#475569]">
                                Deducted automatically from USDC balance
                              </Text>
                            </VStack>
                            <Badge variant="purple" label="USDC Fee On" />
                          </HStack>
                        </Card>

                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                          className="rounded-xl border border-indigo-100 bg-[#F4F3F8] px-3.5 py-2.5"
                        >
                          <Badge
                            variant="green"
                            label="One-time private destination ready"
                            icon={<CheckCircle2 className="h-3 w-3" />}
                          />
                          <Link
                            href="/transfers"
                            className="text-xs font-medium text-[#5E5CE6] hover:underline"
                          >
                            Open Send &amp; Receive →
                          </Link>
                        </HStack>
                      </VStack>
                    )}

                    {activeScreen === 2 && (
                      <VStack gap={4} width="100%">
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                        >
                          <HStack align="center" gap={2}>
                            <ShieldCheck className="h-5 w-5 text-[#5E5CE6]" />
                            <Text size="sm" weight="semibold" className="text-[#111113]">
                              Daily Spending Limit Active
                            </Text>
                          </HStack>
                          <Badge variant="info" label={`~${remainingHours}h Remaining`} />
                        </HStack>

                        <HStack gap={2} wrap="wrap">
                          <Badge variant="purple" label="Approved Contacts Only" />
                          <Badge variant="error" label="Open Approvals Blocked" />
                        </HStack>

                        <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-4">
                          <VStack gap={2} width="100%">
                            <HStack align="center" justify="between" width="100%">
                              <Text size="xsm" className="text-[#475569]">
                                Daily Allowance Used
                              </Text>
                              <Text
                                size="xsm"
                                weight="semibold"
                                className="text-[#111113] tabular-nums"
                              >
                                ${formatUsd(spentUsdc)} / ${formatUsd(capUsdc)} USDC
                              </Text>
                            </HStack>
                            <ProgressBar
                              label="Cumulative spend progress"
                              isLabelHidden
                              value={capPercent}
                              max={100}
                            />
                          </VStack>
                        </Card>

                        <Button
                          as={Link}
                          href="/policy"
                          variant="destructive"
                          size="sm"
                          label="Pause Spending Limit"
                          icon={<ShieldAlert className="h-3.5 w-3.5" />}
                          width="100%"
                        />
                      </VStack>
                    )}

                    {activeScreen === 3 && (
                      <VStack gap={3} width="100%">
                        <HStack align="center" justify="between" width="100%">
                          <Text size="sm" weight="semibold" className="text-[#111113]">
                            Activity &amp; Network Verification
                          </Text>
                          <Badge variant="success" label="Live History" />
                        </HStack>

                        <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-3.5">
                          <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                            <HStack align="center" gap={2}>
                              <CheckCircle2 className="h-4 w-4 text-[#059669]" />
                              <Text size="xsm" weight="medium" className="text-[#111113]">
                                Sent to Base Sepolia 0x74...f44e
                              </Text>
                            </HStack>
                            <Badge variant="success" label="Completed" />
                          </HStack>
                        </Card>

                        <Card variant="muted" className="border-[#ECEEF2] bg-[#F7F6FA] p-3.5">
                          <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                            <HStack align="center" gap={2}>
                              <CheckCircle2 className="h-4 w-4 text-[#059669]" />
                              <Text size="xsm" weight="medium" className="text-[#111113]">
                                Received Testnet USDC (+$25.00)
                              </Text>
                            </HStack>
                            <Badge variant="success" label="Completed" />
                          </HStack>
                        </Card>

                        <Button
                          as={Link}
                          href="/activity"
                          variant="secondary"
                          size="sm"
                          label="Open Activity"
                          width="100%"
                        />
                      </VStack>
                    )}
                  </VStack>
                </VStack>
              </VStack>
            </Grid>
          </VStack>
        </MotionVStack>
      </VStack>

      {/* 4. Core Workspace Directory + 6 Use Cases */}
      <VStack
        as="section"
        width="100%"
        className="border-t border-[#ECEEF2] bg-[#F7F6FA] py-16 sm:py-20"
      >
        <MotionVStack
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          gap={10}
          className="mx-auto w-full max-w-[1220px] px-4 will-change-transform sm:px-6"
        >
          {/* 3 Workspace Directory Cards */}
          <VStack gap={6} width="100%">
            <VStack gap={2} className="max-w-2xl">
              <Text
                size="xsm"
                weight="semibold"
                className="uppercase tracking-wider text-[#5E5CE6]"
              >
                Workspace Modules
              </Text>
              <Heading
                level={2}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Dedicated controls{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  for every stage
                </Text>
              </Heading>
            </VStack>

            <Grid columns={{ minWidth: 260, max: 3 }} gap={5} width="100%">
              {WORKSPACE_DIRECTORY.map((item) => {
                const Icon = item.icon;
                return (
                  <Card
                    key={item.title}
                    variant="default"
                    className="border-[#ECEEF2] bg-white p-6"
                  >
                    <VStack gap={4} align="start" justify="between" className="h-full">
                      <VStack gap={3} align="start">
                        <VStack
                          align="center"
                          justify="center"
                          className="h-10 w-10 rounded-xl bg-[#F4F3F8] text-[#5E5CE6]"
                        >
                          <Icon className="h-5 w-5" />
                        </VStack>
                        <Heading
                          level={3}
                          className="text-lg font-medium tracking-[-0.02em] text-[#060615]"
                        >
                          {item.title}
                        </Heading>
                        <Text size="sm" className="leading-relaxed text-[#475569]">
                          {item.description}
                        </Text>
                      </VStack>

                      <Link
                        href={item.href}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5E5CE6] hover:underline"
                      >
                        {item.cta}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </VStack>
                  </Card>
                );
              })}
            </Grid>
          </VStack>

          {/* Asymmetric Privy-Style Visual Bento Grid */}
          <VStack gap={6} width="100%">
            <VStack gap={2} className="max-w-2xl">
              <Text
                as="span"
                className="text-[11px] font-semibold uppercase tracking-widest text-[#5E5CE6]"
              >
                USE CASES
              </Text>
              <Heading
                level={2}
                className="text-[36px] font-normal leading-[1.1] tracking-[-0.03em] text-[#111113] sm:text-[44px]"
              >
                Support any flow with{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  policy-bounded wallets
                </Text>
              </Heading>
            </VStack>

            {/* Row 1: 12-Column Asymmetric Split (7 + 5) */}
            <VStack width="100%" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Card 1 (lg:col-span-7): Automate treasury & vault operations */}
              <Link
                href="/policy"
                className="group block overflow-hidden rounded-3xl border border-indigo-100/80 bg-[#EEF0FB] transition hover:-translate-y-0.5 lg:col-span-7 no-underline"
              >
                <VStack
                  gap={5}
                  justify="between"
                  className="h-full pl-6 pt-7 pb-0 sm:pl-8"
                >
                  <VStack gap={2} className="pr-6 sm:pr-8">
                    <Heading
                      level={3}
                      className="text-xl font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Automate treasury &amp; vault operations
                    </Heading>
                    <Text size="sm" className="max-w-lg leading-relaxed text-[#475569]">
                      Route and protect capital with destination-locked transfers,
                      cumulative USDC caps, and instant owner revocation.
                    </Text>
                  </VStack>

                  {/* Flush Bottom-Right Browser Window Mockup */}
                  <VStack className="mt-auto w-full pl-2 pt-2 sm:pl-6">
                    <VStack className="rounded-tl-2xl border-l border-t border-indigo-100/80 bg-white p-5 pb-5 shadow-lg">
                      <VStack gap={4} width="100%">
                        {/* Window Header */}
                        <HStack align="center" justify="between" width="100%">
                          <HStack align="center" gap={1.5}>
                            <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                            <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                            <VStack className="h-2 w-2 rounded-full bg-neutral-200" />
                          </HStack>
                          <HStack
                            align="center"
                            justify="center"
                            className="rounded-full bg-[#5E5CE6]/10 px-2.5 py-0.5"
                          >
                            <Text
                              as="span"
                              type="inherit"
                              className="text-[11px] font-medium text-[#5E5CE6]"
                            >
                              veloce.app/policy
                            </Text>
                          </HStack>
                        </HStack>

                        {/* Metrics */}
                        <HStack
                          align="end"
                          justify="between"
                          gap={4}
                          wrap="wrap"
                          width="100%"
                        >
                          <VStack gap={0.5}>
                            <Text size="xsm" className="text-[#7C7C84]">
                              Vault &amp; Policy Overview
                            </Text>
                            <Text className="text-2xl font-medium tracking-[-0.02em] text-[#111113] tabular-nums">
                              ${formatUsd(combinedTotal)}
                            </Text>
                          </VStack>

                          <VStack gap={0.5} align="end">
                            <Text size="2xs" className="text-[#7C7C84]">
                              Active Policy Cap
                            </Text>
                            <Text
                              size="sm"
                              weight="semibold"
                              className="text-[#5E5CE6] tabular-nums"
                            >
                              ${formatUsd(capUsdc)} USDC
                            </Text>
                          </VStack>
                        </HStack>

                        {/* 16 Slender Vertical Bars */}
                        <HStack
                          align="end"
                          justify="between"
                          gap={1}
                          width="100%"
                          className="h-14 border-b border-neutral-100 pb-2"
                        >
                          {[
                            { h: "h-3", tone: "bg-[#5E5CE6]/25" },
                            { h: "h-4", tone: "bg-[#5E5CE6]/25" },
                            { h: "h-5", tone: "bg-[#5E5CE6]/30" },
                            { h: "h-4", tone: "bg-[#5E5CE6]/30" },
                            { h: "h-6", tone: "bg-[#5E5CE6]/35" },
                            { h: "h-5", tone: "bg-[#5E5CE6]/40" },
                            { h: "h-7", tone: "bg-[#5E5CE6]/45" },
                            { h: "h-6", tone: "bg-[#5E5CE6]/50" },
                            { h: "h-8", tone: "bg-[#5E5CE6]/60" },
                            { h: "h-7", tone: "bg-[#5E5CE6]/65" },
                            { h: "h-9", tone: "bg-[#5E5CE6]/75" },
                            { h: "h-8", tone: "bg-[#5E5CE6]/80" },
                            { h: "h-10", tone: "bg-[#5E5CE6]/85" },
                            { h: "h-9", tone: "bg-[#5E5CE6]/90" },
                            { h: "h-11", tone: "bg-[#5E5CE6]" },
                            { h: "h-12", tone: "bg-[#5E5CE6]" },
                          ].map((bar, idx) => (
                            <VStack
                              key={idx}
                              className={`${bar.h} w-2 rounded-t-sm ${bar.tone}`}
                            />
                          ))}
                        </HStack>

                        {/* 2 Subtle Status Rows */}
                        <VStack gap={2} width="100%">
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-neutral-100 bg-[#FAFAFC] px-3 py-2"
                          >
                            <Text size="xsm" weight="medium" className="text-[#111113]">
                              USDC Wallet -&gt; Protected Vault
                            </Text>
                            <Text
                              as="span"
                              type="inherit"
                              className="inline-flex items-center rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700"
                            >
                              Transfers Only
                            </Text>
                          </HStack>
                          <HStack
                            align="center"
                            justify="between"
                            width="100%"
                            className="rounded-xl border border-neutral-100 bg-[#FAFAFC] px-3 py-2"
                          >
                            <Text size="xsm" weight="medium" className="text-[#111113]">
                              Unapproved Recipients
                            </Text>
                            <Text
                              as="span"
                              type="inherit"
                              className="inline-flex items-center rounded-full bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-600"
                            >
                              Blocked On-Chain
                            </Text>
                          </HStack>
                        </VStack>
                      </VStack>
                    </VStack>
                  </VStack>
                </VStack>
              </Link>

              {/* Card 2 (lg:col-span-5): Cross-chain & fiat onboarding */}
              <Link
                href="/transfers"
                className="group relative block overflow-hidden rounded-3xl border border-indigo-100/80 bg-[#F3F4FC] p-7 transition hover:-translate-y-0.5 lg:col-span-5 no-underline"
              >
                <VStack gap={5} justify="between" className="relative h-full">
                  <VStack gap={2}>
                    <Heading
                      level={3}
                      className="text-xl font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Cross-chain &amp; fiat onboarding
                    </Heading>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      Route Circle CCTP USDC across Base, Ethereum, Arbitrum,
                      Optimism, and Polygon with auto-settled Base Sepolia
                      delivery and anchor discovery.
                    </Text>
                  </VStack>

                  {/* Floating Settlement Card over Subtle Dotted Radial Arc */}
                  <VStack className="relative mt-auto pt-6">
                    <VStack
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-4 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full border border-dashed border-[#5E5CE6]/25"
                    />
                    <VStack
                      aria-hidden="true"
                      className="privy-grain-overlay pointer-events-none absolute -inset-2 rounded-3xl border border-dashed border-[#5E5CE6]/20"
                    />
                    <VStack className="relative rounded-2xl border border-indigo-100/80 bg-white p-4 shadow-md">
                      <VStack gap={3} width="100%">
                        <HStack align="center" justify="between" width="100%">
                          <Text
                            as="span"
                            type="inherit"
                            className="inline-flex items-center rounded-full bg-[#5E5CE6]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#5E5CE6]"
                          >
                            Cross-Chain USDC Settlement
                          </Text>
                          <Globe className="h-4 w-4 text-[#5E5CE6]" />
                        </HStack>

                        <HStack
                          align="center"
                          justify="between"
                          width="100%"
                          className="rounded-xl border border-neutral-100 bg-[#FAFAFC] p-3"
                        >
                          <VStack gap={0}>
                            <Text size="xsm" weight="semibold" className="text-[#111113]">
                              Multi-Chain CCTP -&gt; Base Auto-Settle
                            </Text>
                            <Text size="2xs" className="text-[#7C7C84]">
                              Circle Iris V2 Attested
                            </Text>
                          </VStack>
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        </HStack>

                        <HStack
                          align="center"
                          justify="between"
                          width="100%"
                          className="rounded-xl border border-neutral-100 bg-[#FAFAFC] p-3"
                        >
                          <VStack gap={0}>
                            <Text size="xsm" weight="semibold" className="text-[#111113]">
                              Anchor stellar.toml
                            </Text>
                            <Text size="2xs" className="text-[#7C7C84]">
                              SEP-45 / SEP-24 Ready
                            </Text>
                          </VStack>
                          <Text
                            as="span"
                            type="inherit"
                            className="inline-flex items-center rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700"
                          >
                            Live
                          </Text>
                        </HStack>
                      </VStack>
                    </VStack>
                  </VStack>
                </VStack>
              </Link>
            </VStack>

            {/* Row 2: 3 Equal Visual Cards */}
            <VStack width="100%" className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Card 3 (lg:col-span-4): Enforce daily spending limits */}
              <Link
                href="/policy"
                className="group block overflow-hidden rounded-3xl border border-indigo-100/80 bg-[#EEF0FB] p-6 transition hover:-translate-y-0.5 lg:col-span-4 no-underline"
              >
                <VStack gap={5} justify="between" className="h-full">
                  <VStack gap={2}>
                    <Heading
                      level={3}
                      className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Enforce daily spending limits
                    </Heading>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      Cap daily USDC spending and approved contacts with strict
                      on-chain protection and one-tap pause.
                    </Text>
                  </VStack>

                  {/* Clean On-Chain Limit Verification Summary Card */}
                  <VStack
                    gap={3}
                    justify="center"
                    className="mt-auto min-h-[155px] rounded-2xl border border-indigo-100/80 bg-white p-4 shadow-xs"
                  >
                    <HStack align="center" justify="between" width="100%">
                      <Text size="xsm" weight="semibold" className="text-[#111113]">
                        Daily Spending Guardrail
                      </Text>
                      <Text
                        as="span"
                        type="inherit"
                        className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                      >
                        Active
                      </Text>
                    </HStack>
                    <HStack
                      align="center"
                      justify="between"
                      width="100%"
                      className="rounded-xl bg-[#F7F6FA] px-3 py-2 text-xs text-[#475569]"
                    >
                      <Text as="span" type="inherit">
                        Daily Cap
                      </Text>
                      <Text as="span" type="inherit" className="font-semibold text-[#111113] tabular-nums">
                        $25.00 USDC
                      </Text>
                    </HStack>
                    <HStack
                      align="center"
                      justify="between"
                      width="100%"
                      className="rounded-xl bg-[#F7F6FA] px-3 py-2 text-xs text-[#475569]"
                    >
                      <Text as="span" type="inherit">
                        One-Tap Pause
                      </Text>
                      <Text as="span" type="inherit" className="font-medium text-[#5E5CE6]">
                        1 Passkey Prompt
                      </Text>
                    </HStack>
                  </VStack>
                </VStack>
              </Link>

              {/* Card 4 (lg:col-span-4): Protect DeFi & savings vaults */}
              <Link
                href="/policy"
                className="group block overflow-hidden rounded-3xl border border-indigo-100/80 bg-[#F3F4FC] px-6 pt-6 pb-0 transition hover:-translate-y-0.5 lg:col-span-4 no-underline"
              >
                <VStack gap={5} justify="between" className="h-full">
                  <VStack gap={2}>
                    <Heading
                      level={3}
                      className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Protect DeFi &amp; savings vaults
                    </Heading>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      Separate everyday balances from locked vault savings with
                      strict transfer-only protection.
                    </Text>
                  </VStack>

                  {/* Flush-Bottom On-Chain Vault Guardrail Card */}
                  <VStack
                    gap={0}
                    width="100%"
                    className="mt-auto rounded-t-2xl bg-gradient-to-br from-[#1E1B4B] via-[#312E81] to-[#5E5CE6] p-5 text-white shadow-lg"
                  >
                    <HStack align="center" justify="between" width="100%">
                      <VStack
                        align="center"
                        justify="center"
                        className="rounded-xl bg-white/15 p-2 backdrop-blur-xs"
                      >
                        <ShieldCheck className="h-4 w-4 text-white" />
                      </VStack>
                      <Text
                        as="span"
                        type="inherit"
                        className="inline-flex items-center rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] font-medium text-white/90"
                      >
                        Protected Vault
                      </Text>
                    </HStack>

                    <VStack gap={0.5} className="mt-3">
                      <Text
                        as="span"
                        type="inherit"
                        className="text-xs text-indigo-200"
                      >
                        Protected Vault
                      </Text>
                      <Text
                        as="span"
                        type="inherit"
                        className="text-2xl font-medium text-white tabular-nums"
                      >
                        ${formatUsd(vaultUsdc)} USDC
                      </Text>
                    </VStack>

                    <VStack
                      gap={1.5}
                      width="100%"
                      className="mt-3 border-t border-white/15 pt-3 text-[11px] text-indigo-100"
                    >
                      <Text as="span" type="inherit">
                        ✓ Withdrawals: Owner Passkey Only
                      </Text>
                      <Text as="span" type="inherit">
                        ✓ Token Approvals: Blocked On-Chain
                      </Text>
                    </VStack>
                  </VStack>
                </VStack>
              </Link>

              {/* Card 5 (lg:col-span-4): Consumer passkey wallets */}
              <Link
                href="/wallet"
                className="group block overflow-hidden rounded-3xl border border-indigo-100/80 bg-[#EEF0FB] p-6 transition hover:-translate-y-0.5 lg:col-span-4 no-underline"
              >
                <VStack gap={5} justify="between" className="h-full">
                  <VStack gap={2}>
                    <Heading
                      level={3}
                      className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                    >
                      Consumer passkey wallets
                    </Heading>
                    <Text size="sm" className="leading-relaxed text-[#475569]">
                      Onboard users with Face ID or Touch ID in seconds without browser
                      extensions or seed phrases.
                    </Text>
                  </VStack>

                  {/* Clean Biometric Passkey Onboarding Card */}
                  <VStack
                    gap={3}
                    width="100%"
                    className="mt-auto rounded-2xl border border-indigo-100/80 bg-white p-4 shadow-xs"
                  >
                    <HStack align="center" justify="between" width="100%" gap={2}>
                      <HStack align="center" gap={2} className="min-w-0">
                        <VStack
                          align="center"
                          justify="center"
                          className="h-9 w-9 shrink-0 rounded-xl bg-[#5E5CE6]/10 text-[#5E5CE6]"
                        >
                          <Fingerprint className="h-4 w-4" />
                        </VStack>
                        <VStack gap={0} className="min-w-0">
                          <Text
                            as="span"
                            type="inherit"
                            className="whitespace-nowrap text-xs font-medium text-[#111113]"
                          >
                            Biometric Passkey
                          </Text>
                          <Text
                            as="span"
                            type="inherit"
                            className="text-[11px] text-neutral-400"
                          >
                            No seed phrases
                          </Text>
                        </VStack>
                      </HStack>

                      <Text
                        as="span"
                        type="inherit"
                        className="inline-flex shrink-0 items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                      >
                        0.00 XLM Gas
                      </Text>
                    </HStack>

                    <HStack
                      align="center"
                      justify="between"
                      width="100%"
                      className="rounded-xl bg-[#F7F6FA] px-3.5 py-2.5"
                    >
                      <Text
                        as="span"
                        type="inherit"
                        className="text-[11px] text-neutral-500"
                      >
                        Spendable USDC
                      </Text>
                      <Text
                        as="span"
                        type="inherit"
                        className="text-base font-semibold text-[#111113] tabular-nums"
                      >
                        ${formatUsd(walletUsdc)}
                      </Text>
                    </HStack>
                  </VStack>
                </VStack>
              </Link>
            </VStack>
          </VStack>
        </MotionVStack>
      </VStack>

      {/* 5. Verified Security & Performance Strip + Matte Black Banner */}
      <VStack as="section" width="100%" className="bg-white py-16 sm:py-20">
        <MotionVStack
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          gap={10}
          className="mx-auto w-full max-w-[1220px] px-4 will-change-transform sm:px-6"
        >
          <Grid columns={{ minWidth: 200, max: 4 }} gap={4} width="100%">
            {SECURITY_METRICS.map((metric) => (
              <Card
                key={metric.value}
                variant="muted"
                className="border-[#ECEEF2] bg-[#F7F6FA] p-5"
              >
                <VStack gap={1.5}>
                  <Text className="text-2xl font-medium tracking-[-0.03em] text-[#060615] tabular-nums">
                    {metric.value}
                  </Text>
                  <Text size="xsm" className="leading-relaxed text-[#475569]">
                    {metric.label}
                  </Text>
                </VStack>
              </Card>
            ))}
          </Grid>

          <Card
            variant="default"
            className="border-[#27272A] bg-[#111113] p-8 sm:p-12"
          >
            <Grid
              columns={{ minWidth: 280, max: 2 }}
              gap={6}
              align="center"
              width="100%"
            >
              <VStack gap={3} align="start">
                <HStack align="center" gap={3} className="flex-wrap">
                  <VeloceLogo variant="light" height={24} />
                  <Badge variant="purple" label="Live Stellar Testnet" />
                </HStack>
                <Heading
                  level={2}
                  className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-white sm:text-4xl"
                >
                  Launch policy-enforced smart accounts today
                </Heading>
                <Text className="max-w-xl text-sm leading-relaxed text-[#A1A1AA] sm:text-base">
                  Spin up a zero-gas passkey wallet in seconds or walk through
                  Veloce&apos;s fail-closed security architecture interactively.
                </Text>
              </VStack>

              <HStack
                gap={3}
                align="center"
                justify="end"
                className="flex-wrap"
                width="100%"
              >
                <VStack className="veloce-indigo">
                  <Button
                    variant="primary"
                    size="lg"
                    label="Launch Passkey Wallet"
                    icon={<Fingerprint className="h-4 w-4" />}
                    onClick={() => openModal("passkey")}
                  />
                </VStack>
                <VStack className="veloce-dark-surface">
                  <Button
                    as={Link}
                    href="/how-it-works"
                    variant="secondary"
                    size="lg"
                    label="How It Works"
                  />
                </VStack>
              </HStack>
            </Grid>
          </Card>
        </MotionVStack>
      </VStack>
    </VeloceShell>
  );
}

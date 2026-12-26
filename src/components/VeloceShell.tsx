"use client";

import React, { useEffect, useRef, useState } from "react";
import NextLink from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Grid } from "@astryxdesign/core/Grid";
import { HStack } from "@astryxdesign/core/HStack";
import { Link as AstryxLink } from "@astryxdesign/core/Link";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ChevronDown,
  ChevronRight,
  Check,
  Clock,
  Copy,
  Fingerprint,
  Globe,
  KeyRound,
  LogOut,
  Menu,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { stellarExpertTxUrl } from "@/lib/orchestrator";
import { SmoothScrollProvider } from "@/components/SmoothScrollProvider";
import { VeloceLogo } from "@/components/VeloceLogo";
import { useVeloce } from "@/components/VeloceProvider";
import VeloceModal from "@/sdk/VeloceModal";

const MotionVStack = motion.create(VStack);

interface MegaMenuLink {
  href: string;
  title: string;
  description: string;
  icon: "wallet" | "transfers" | "policy" | "activity";
}

interface MegaMenuColumn {
  heading: string;
  items: MegaMenuLink[];
}

const PRODUCT_MENU_COLUMNS: MegaMenuColumn[] = [
  {
    heading: "WALLET & TRANSFERS",
    items: [
      {
        href: "/wallet",
        title: "Wallet & Vault",
        description:
          "Biometric passkey custody, spendable balances & protected vault",
        icon: "wallet",
      },
      {
        href: "/transfers",
        title: "Send & Receive",
        description:
          "Gasless Base Sepolia transfers & private stealth delivery",
        icon: "transfers",
      },
    ],
  },
  {
    heading: "CONTROLS & HISTORY",
    items: [
      {
        href: "/policy",
        title: "Spending Limits",
        description:
          "Daily USDC spending limits, approved contacts & one-tap controls",
        icon: "policy",
      },
      {
        href: "/activity",
        title: "Activity",
        description:
          "Transaction receipts, timestamps, filters & network status",
        icon: "activity",
      },
    ],
  },
];

const MOBILE_PRODUCT_CATEGORIES = PRODUCT_MENU_COLUMNS;
const PRODUCT_PATHS = ["/wallet", "/policy", "/transfers", "/activity"];

function renderMenuIcon(icon: MegaMenuLink["icon"]) {
  switch (icon) {
    case "wallet":
      return <Wallet className="h-4 w-4 text-[#5E5CE6]" />;
    case "transfers":
      return <Globe className="h-4 w-4 text-[#5E5CE6]" />;
    case "policy":
      return <ShieldCheck className="h-4 w-4 text-[#5E5CE6]" />;
    case "activity":
      return <Clock className="h-4 w-4 text-[#5E5CE6]" />;
  }
}

export function VeloceShell({
  children,
}: {
  children: React.ReactNode;
  theme?: "light" | "dark";
}) {
  const pathname = usePathname();
  const {
    smartAccountId,
    isOwnerConnected,
    snapshot,
    sessionSigner,
    busyAction,
    banner,
    lastTxHash,
    modalOpen,
    modalTab,
    closeModal,
    setBanner,
    createWalletAction,
    reconnectWalletAction,
    signOutAction,
    setupPolicyAction,
    sessionDepositAction,
    revokePolicyAction,
  } = useVeloce();

  const [productMenuOpen, setProductMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileProductOpen, setMobileProductOpen] = useState(true);
  const [prevPathname, setPrevPathname] = useState(pathname);
  const [navCount, setNavCount] = useState(0);
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
  const copyFeedbackTimeout = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  async function copyActiveAccountAddress() {
    try {
      await navigator.clipboard.writeText(smartAccountId);
      setCopiedAddress(smartAccountId);
      setBanner({
        tone: "success",
        title: "Address Copied",
        detail: `${smartAccountId.slice(0, 6)}...${smartAccountId.slice(-4)} copied to clipboard.`,
      });
      if (copyFeedbackTimeout.current) {
        clearTimeout(copyFeedbackTimeout.current);
      }
      copyFeedbackTimeout.current = setTimeout(() => {
        setCopiedAddress(null);
        copyFeedbackTimeout.current = null;
      }, 2_000);
    } catch {
      setBanner({
        tone: "error",
        title: "Could not copy address",
        detail: "Your browser could not copy the smart account address.",
      });
    }
  }

  if (pathname !== prevPathname) {
    setPrevPathname(pathname);
    setNavCount((prev) => prev + 1);
    setProductMenuOpen(false);
    setMobileMenuOpen(false);
  }

  useEffect(() => {
    if (!productMenuOpen && !mobileMenuOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setProductMenuOpen(false);
        setMobileMenuOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [productMenuOpen, mobileMenuOpen]);

  useEffect(() => {
    if (!mobileMenuOpen || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileMenuOpen]);

  useEffect(
    () => () => {
      if (copyFeedbackTimeout.current) {
        clearTimeout(copyFeedbackTimeout.current);
      }
    },
    []
  );

  const isOverviewActive = pathname === "/";
  const isProductActive = PRODUCT_PATHS.some((p) => pathname.startsWith(p));
  const isHowItWorksActive = pathname.startsWith("/how-it-works");

  return (
    <SmoothScrollProvider>
      <VStack
        minHeight="100vh"
        width="100%"
        className="min-w-0 overflow-x-clip bg-[#FFFFFF] text-[#060615]"
      >
        {/* Top Navbar: Single-Row Mobile Bar + Desktop Mega-Menu Bar */}
        <VStack
          as="header"
          width="100%"
          className="sticky top-0 z-40 min-w-0 border-b border-[#E9E9EE] bg-[#FFFFFF]/95 backdrop-blur-md text-[#060615]"
        >
          {/* Single-Row Mobile Top Bar (md:hidden) */}
          <HStack
            align="center"
            justify="between"
            width="100%"
            gap={2}
            className="h-14 px-3 sm:px-4 md:hidden"
          >
            <NextLink
              href="/"
              onClick={() => setMobileMenuOpen(false)}
              className="no-underline shrink-0"
            >
              <VeloceLogo variant="accent" height={20} />
            </NextLink>

            <HStack align="center" gap={1.5} className="min-w-0 shrink-0">
              {isOwnerConnected && smartAccountId && (
                <button
                  type="button"
                  onClick={() => void copyActiveAccountAddress()}
                  aria-label="Copy active Passkey Wallet address"
                  title="Copy wallet address"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#E9E9EE] bg-[#F7F7FA] px-2 py-1 text-[11px] font-medium text-[#111113] transition hover:border-[#5E5CE6]/40 hover:bg-[#F4F3F8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5E5CE6] focus-visible:ring-offset-2"
                >
                  <StatusDot
                    variant="success"
                    label="Active Passkey Wallet"
                    isPulsing
                  />
                  <Text as="span" type="inherit" className="tabular-nums">
                    {copiedAddress === smartAccountId
                      ? "Copied!"
                      : `${smartAccountId.slice(0, 4)}...${smartAccountId.slice(-4)}`}
                  </Text>
                  {copiedAddress === smartAccountId ? (
                    <Check aria-hidden="true" className="h-3 w-3" />
                  ) : (
                    <Copy aria-hidden="true" className="h-3 w-3" />
                  )}
                </button>
              )}

              <button
                type="button"
                suppressHydrationWarning
                aria-label="Toggle navigation menu"
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white text-[#111113] transition hover:bg-neutral-50"
              >
                {mobileMenuOpen ? (
                  <X className="h-4 w-4" />
                ) : (
                  <Menu className="h-4 w-4" />
                )}
              </button>
            </HStack>
          </HStack>

          {/* Desktop 3-Item Nav Bar (hidden on < md) */}
          <HStack
            align="center"
            justify="between"
            gap={2}
            paddingInline={4}
            paddingBlock={3}
            maxWidth={1220}
            width="100%"
            className="mx-auto hidden min-w-0 md:flex md:px-6"
          >
            <HStack align="center" gap={4} className="min-w-0 lg:gap-6">
              <NextLink href="/" className="no-underline shrink-0">
                <VeloceLogo variant="accent" height={24} />
              </NextLink>

              <HStack as="nav" align="center" gap={1} className="min-w-0">
                <Button
                  href="/"
                  as={NextLink}
                  label="Overview"
                  variant={isOverviewActive ? "primary" : "ghost"}
                  size="sm"
                  className="shrink-0"
                />

                {/* Hover + Click Product Mega-Menu Trigger */}
                <VStack
                  className="relative"
                  onMouseEnter={() => setProductMenuOpen(true)}
                  onMouseLeave={() => setProductMenuOpen(false)}
                >
                  <Button
                    label="Product"
                    variant={isProductActive ? "primary" : "ghost"}
                    size="sm"
                    endContent={
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform duration-200 ${
                          productMenuOpen ? "rotate-180" : ""
                        }`}
                      />
                    }
                    onClick={() => setProductMenuOpen((prev) => !prev)}
                    className="shrink-0"
                  />

                  <AnimatePresence>
                    {productMenuOpen && (
                      <MotionVStack
                        initial={{ opacity: 0, y: 8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.98 }}
                        transition={{ duration: 0.16, ease: "easeOut" }}
                        className="absolute left-0 top-full z-50 pt-2 will-change-transform"
                      >
                        <VStack className="mx-auto w-[560px] max-w-[min(42rem,calc(100vw-3rem))] rounded-2xl border border-neutral-200/80 bg-white p-5 shadow-[0_24px_60px_-15px_rgba(17,17,19,0.14)]">
                          <Grid
                            columns={{ minWidth: 220, max: 2 }}
                            gap={4}
                            width="100%"
                            align="start"
                            className="mx-auto max-w-2xl grid-cols-1 md:grid-cols-2"
                          >
                            {PRODUCT_MENU_COLUMNS.map((col) => (
                              <VStack key={col.heading} gap={3} width="100%">
                                <Text
                                  as="span"
                                  type="inherit"
                                  className="text-[11px] font-semibold uppercase tracking-widest text-[#7C7C84]"
                                >
                                  {col.heading}
                                </Text>
                                <VStack gap={1.5} width="100%">
                                  {col.items.map((item) => {
                                    const itemActive = pathname.startsWith(
                                      item.href
                                    );
                                    return (
                                      <NextLink
                                        key={item.href}
                                        href={item.href}
                                        onClick={() => setProductMenuOpen(false)}
                                        className={`group block rounded-xl p-2.5 transition no-underline ${
                                          itemActive
                                            ? "bg-[#F4F3F8]"
                                            : "hover:bg-[#F7F6FA]"
                                        }`}
                                      >
                                        <HStack
                                          align="start"
                                          gap={3}
                                          width="100%"
                                        >
                                          <VStack
                                            align="center"
                                            justify="center"
                                            className="mt-0.5 h-8 w-8 shrink-0 rounded-lg border border-indigo-100/80 bg-[#F4F3F8]"
                                          >
                                            {renderMenuIcon(item.icon)}
                                          </VStack>
                                          <VStack gap={0.5} className="min-w-0">
                                            <Text
                                              as="span"
                                              type="inherit"
                                              className="text-xs font-semibold text-[#111113] transition-colors group-hover:text-[#5E5CE6]"
                                            >
                                              {item.title}
                                            </Text>
                                            <Text
                                              as="span"
                                              type="inherit"
                                              className="text-[11px] leading-snug text-[#7C7C84]"
                                            >
                                              {item.description}
                                            </Text>
                                          </VStack>
                                        </HStack>
                                      </NextLink>
                                    );
                                  })}
                                </VStack>
                              </VStack>
                            ))}
                          </Grid>
                        </VStack>
                      </MotionVStack>
                    )}
                  </AnimatePresence>
                </VStack>

                <Button
                  href="/how-it-works"
                  as={NextLink}
                  label="How It Works"
                  variant={isHowItWorksActive ? "primary" : "ghost"}
                  size="sm"
                  className="shrink-0"
                />
              </HStack>
            </HStack>

            {/* Desktop Right Action Pills */}
            <HStack align="center" gap={1.5} className="min-w-0 shrink-0 lg:gap-2">
              {isOwnerConnected && smartAccountId ? (
                <>
                  <button
                    type="button"
                    onClick={() => void copyActiveAccountAddress()}
                    aria-label="Copy active Passkey Wallet address"
                    title="Copy wallet address"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#E9E9EE] bg-[#F7F7FA] px-2.5 py-1.5 text-xs font-medium text-[#111113] transition hover:border-[#5E5CE6]/40 hover:bg-[#F4F3F8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5E5CE6] focus-visible:ring-offset-2"
                  >
                    <StatusDot
                      variant="success"
                      label="Active Passkey Wallet"
                      isPulsing
                    />
                    <Text as="span" type="inherit" className="tabular-nums">
                      {copiedAddress === smartAccountId
                        ? "Copied!"
                        : `${smartAccountId.slice(0, 4)}...${smartAccountId.slice(-4)}`}
                    </Text>
                    {copiedAddress === smartAccountId ? (
                      <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                  </button>

                  <Button
                    variant="secondary"
                    size="sm"
                    label="Sign Out"
                    icon={<LogOut className="h-3.5 w-3.5" />}
                    isLoading={busyAction === "signOut"}
                    isDisabled={busyAction !== null && busyAction !== "signOut"}
                    onClick={() => void signOutAction()}
                  />
                </>
              ) : (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Sign In"
                    icon={<KeyRound className="h-3.5 w-3.5" />}
                    isLoading={busyAction === "reconnectWallet"}
                    isDisabled={
                      busyAction !== null && busyAction !== "reconnectWallet"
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
                      busyAction !== null && busyAction !== "createWallet"
                    }
                    onClick={() => void createWalletAction()}
                  />
                </>
              )}
            </HStack>
          </HStack>
        </VStack>

        {/* Privy-Style Full-Screen Mobile Navigation Drawer */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <MotionVStack
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-x-0 top-14 bottom-0 z-50 overflow-y-auto bg-white will-change-transform md:hidden"
            >
              <VStack
                width="100%"
                className="divide-y divide-neutral-200/80 border-t border-neutral-200/80"
              >
                {/* Expandable Products Accordion Row */}
                <VStack width="100%">
                  <button
                    type="button"
                    suppressHydrationWarning
                    aria-expanded={mobileProductOpen}
                    onClick={() => setMobileProductOpen((prev) => !prev)}
                    className="flex w-full items-center justify-between px-5 py-4 text-left text-base font-medium text-[#111113]"
                  >
                    <Text as="span" type="inherit">
                      Products
                    </Text>
                    <ChevronDown
                      className={`h-4 w-4 text-neutral-500 transition-transform duration-200 ${
                        mobileProductOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  <AnimatePresence initial={false}>
                    {mobileProductOpen && (
                      <MotionVStack
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{
                          duration: 0.2,
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        width="100%"
                        className="overflow-hidden bg-[#FAFAFC]"
                      >
                        <VStack
                          gap={5}
                          paddingInline={5}
                          paddingBlock={4}
                          width="100%"
                        >
                          {MOBILE_PRODUCT_CATEGORIES.map((col) => (
                            <VStack key={col.heading} gap={3} width="100%">
                              <Text
                                as="span"
                                type="inherit"
                                className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400"
                              >
                                {col.heading}
                              </Text>
                              <VStack gap={2} width="100%">
                                {col.items.map((item) => {
                                  const active = pathname.startsWith(item.href);
                                  return (
                                    <NextLink
                                      key={item.href}
                                      href={item.href}
                                      onClick={() => setMobileMenuOpen(false)}
                                      className={`block rounded-xl border px-3.5 py-3 transition no-underline ${
                                        active
                                          ? "border-[#5E5CE6]/40 bg-[#F4F3F8]"
                                          : "border-neutral-200/80 bg-white hover:bg-neutral-50"
                                      }`}
                                    >
                                      <HStack
                                        align="center"
                                        justify="between"
                                        gap={3}
                                        width="100%"
                                      >
                                        <HStack
                                          align="start"
                                          gap={3}
                                          className="min-w-0"
                                        >
                                          <VStack
                                            align="center"
                                            justify="center"
                                            className="mt-0.5 h-8 w-8 shrink-0 rounded-lg border border-indigo-100/80 bg-[#F4F3F8]"
                                          >
                                            {renderMenuIcon(item.icon)}
                                          </VStack>
                                          <VStack gap={0.5} className="min-w-0">
                                            <Text
                                              as="span"
                                              type="inherit"
                                              className="text-sm font-medium text-[#111113]"
                                            >
                                              {item.title}
                                            </Text>
                                            <Text
                                              as="span"
                                              type="inherit"
                                              className="text-xs leading-snug text-[#7C7C84]"
                                            >
                                              {item.description}
                                            </Text>
                                          </VStack>
                                        </HStack>
                                        <ChevronRight className="h-4 w-4 shrink-0 text-neutral-400" />
                                      </HStack>
                                    </NextLink>
                                  );
                                })}
                              </VStack>
                            </VStack>
                          ))}
                        </VStack>
                      </MotionVStack>
                    )}
                  </AnimatePresence>
                </VStack>

                {/* Direct Link Rows */}
                <NextLink
                  href="/how-it-works"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex w-full items-center justify-between px-5 py-4 text-base font-medium text-[#111113] transition hover:bg-neutral-50 no-underline"
                >
                  <Text as="span" type="inherit">
                    How It Works
                  </Text>
                  <ChevronRight className="h-4 w-4 text-neutral-400" />
                </NextLink>

                <NextLink
                  href="/"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex w-full items-center justify-between px-5 py-4 text-base font-medium text-[#111113] transition hover:bg-neutral-50 no-underline"
                >
                  <Text as="span" type="inherit">
                    Overview
                  </Text>
                  <ChevronRight className="h-4 w-4 text-neutral-400" />
                </NextLink>
              </VStack>

              {/* Bottom Stacked Full-Width Pill CTAs */}
              <VStack className="space-y-3 px-5 pb-8 pt-6" width="100%">
                {isOwnerConnected && smartAccountId ? (
                  <>
                    <button
                      type="button"
                      suppressHydrationWarning
                      onClick={() => void copyActiveAccountAddress()}
                      className="flex w-full items-center justify-center gap-2 rounded-full border border-neutral-300 bg-white py-3 text-sm font-medium text-[#111113] transition hover:bg-neutral-50"
                    >
                      {copiedAddress === smartAccountId ? (
                        <Check className="h-4 w-4 text-emerald-700" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                      <Text as="span" type="inherit">
                        {copiedAddress === smartAccountId
                          ? "Copied!"
                          : `Copy Address (${smartAccountId.slice(0, 4)}...${smartAccountId.slice(-4)})`}
                      </Text>
                    </button>

                    <button
                      type="button"
                      suppressHydrationWarning
                      disabled={busyAction !== null && busyAction !== "signOut"}
                      onClick={() => {
                        setMobileMenuOpen(false);
                        void signOutAction();
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-full bg-[#111113] py-3 text-sm font-medium text-white transition hover:bg-[#060615] disabled:opacity-50"
                    >
                      <LogOut className="h-4 w-4" />
                      <Text as="span" type="inherit">
                        Sign Out
                      </Text>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      suppressHydrationWarning
                      disabled={
                        busyAction !== null && busyAction !== "reconnectWallet"
                      }
                      onClick={() => {
                        setMobileMenuOpen(false);
                        void reconnectWalletAction();
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-full border border-neutral-300 bg-white py-3 text-sm font-medium text-[#111113] transition hover:bg-neutral-50 disabled:opacity-50"
                    >
                      <KeyRound className="h-4 w-4" />
                      <Text as="span" type="inherit">
                        Sign In
                      </Text>
                    </button>

                    <button
                      type="button"
                      suppressHydrationWarning
                      disabled={
                        busyAction !== null && busyAction !== "createWallet"
                      }
                      onClick={() => {
                        setMobileMenuOpen(false);
                        void createWalletAction();
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-full bg-[#111113] py-3 text-sm font-medium text-white transition hover:bg-[#060615] disabled:opacity-50"
                    >
                      <Fingerprint className="h-4 w-4" />
                      <Text as="span" type="inherit">
                        Create Wallet
                      </Text>
                    </button>
                  </>
                )}
              </VStack>
            </MotionVStack>
          )}
        </AnimatePresence>

        {/* Global Viewport-Fixed Floating Toast Notification */}
        <AnimatePresence>
          {banner && (
            <MotionVStack
              key={`${banner.title}-${banner.detail ?? ""}`}
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.97 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              role="status"
              aria-live="polite"
              className="fixed bottom-4 left-4 right-4 z-50 rounded-2xl bg-white shadow-[0_20px_50px_-12px_rgba(17,17,19,0.22)] will-change-transform sm:bottom-5 sm:left-auto sm:right-5 sm:w-[420px]"
            >
              <Banner
                status={banner.tone === "error" ? "error" : banner.tone}
                title={banner.title}
                description={banner.detail}
                isDismissable
                dismissLabel="Dismiss"
                onDismiss={() => setBanner(null)}
                endContent={
                  banner.txHash ? (
                    <AstryxLink
                      href={
                        banner.txHash.startsWith("0x")
                          ? `https://sepolia.basescan.org/tx/${banner.txHash}`
                          : stellarExpertTxUrl(banner.txHash)
                      }
                      isExternalLink
                      weight="medium"
                    >
                      View Receipt
                    </AstryxLink>
                  ) : undefined
                }
              />
            </MotionVStack>
          )}
        </AnimatePresence>

        {/* GPU-Accelerated Page Content Transition */}
        <VStack as="main" width="100%" className="flex-1 min-w-0 bg-[#FFFFFF]">
          <MotionVStack
            key={pathname}
            initial={navCount > 0 ? { opacity: 0, y: 8 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            width="100%"
            className="flex-1 min-w-0 will-change-transform"
          >
            {children}
          </MotionVStack>
        </VStack>

        {/* Turnkey-Style Matte-Black Footer */}
        <VStack
          as="footer"
          width="100%"
          className="border-t border-white/10 bg-[#111113] text-white"
        >
          <VStack
            maxWidth={1220}
            width="100%"
            paddingInline={4}
            paddingBlock={10}
            gap={10}
            className="mx-auto min-w-0 sm:px-6 sm:py-12"
          >
            <VStack
              width="100%"
              className="grid grid-cols-1 gap-10 lg:grid-cols-12"
            >
              {/* Brand Lockup + Tagline + Social Icon Row */}
              <VStack gap={4} align="start" className="min-w-0 lg:col-span-4">
                <NextLink href="/" className="no-underline">
                  <VeloceLogo variant="light" height={24} />
                </NextLink>
                <Text
                  as="p"
                  type="inherit"
                  className="max-w-xs text-sm leading-relaxed text-[#A1A1AA]"
                >
                  Non-custodial passkey smart accounts &amp; on-chain spending
                  limits on Stellar.
                </Text>

                <HStack align="center" gap={3} paddingBlockStart={1}>
                  <a
                    href="https://x.com/veloceapp"
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Veloce on X"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                    </svg>
                  </a>

                  <a
                    href="https://github.com/yashannadate/veloce"
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Veloce on GitHub"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        clipRule="evenodd"
                        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
                      />
                    </svg>
                  </a>
                </HStack>
              </VStack>

              {/* 4 Clean Link Columns */}
              <Grid
                columns={{ minWidth: 130, max: 4 }}
                gap={8}
                width="100%"
                align="start"
                className="lg:col-span-8"
              >
                <VStack gap={3} className="min-w-0">
                  <Text
                    as="span"
                    type="inherit"
                    className="text-xs font-semibold uppercase tracking-wider text-white"
                  >
                    Product
                  </Text>
                  <VStack gap={2}>
                    <NextLink
                      href="/"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Overview
                    </NextLink>
                    <NextLink
                      href="/wallet"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Wallet &amp; Vault
                    </NextLink>
                    <NextLink
                      href="/policy"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Spending Limits
                    </NextLink>
                    <NextLink
                      href="/transfers"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Send &amp; Receive
                    </NextLink>
                    <NextLink
                      href="/activity"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Activity
                    </NextLink>
                  </VStack>
                </VStack>

                <VStack gap={3} className="min-w-0">
                  <Text
                    as="span"
                    type="inherit"
                    className="text-xs font-semibold uppercase tracking-wider text-white"
                  >
                    Architecture
                  </Text>
                  <VStack gap={2}>
                    <NextLink
                      href="/how-it-works"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      How It Works
                    </NextLink>
                    <NextLink
                      href="/wallet"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Gasless Relayer
                    </NextLink>
                    <NextLink
                      href="/activity"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Network Verification
                    </NextLink>
                  </VStack>
                </VStack>

                <VStack gap={3} className="min-w-0">
                  <Text
                    as="span"
                    type="inherit"
                    className="text-xs font-semibold uppercase tracking-wider text-white"
                  >
                    Developers
                  </Text>
                  <VStack gap={2}>
                    <a
                      href="https://github.com/yashannadate/veloce"
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      GitHub Repository
                    </a>
                    <a
                      href="https://github.com/yashannadate/veloce/tree/main/contracts"
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Smart Contracts
                    </a>
                    <a
                      href="https://stellar.expert/explorer/testnet"
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Stellar Expert Testnet
                    </a>
                  </VStack>
                </VStack>

                <VStack gap={3} className="min-w-0">
                  <Text
                    as="span"
                    type="inherit"
                    className="text-xs font-semibold uppercase tracking-wider text-white"
                  >
                    Community
                  </Text>
                  <VStack gap={2}>
                    <a
                      href="https://x.com/veloceapp"
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      X (Twitter)
                    </a>
                    <a
                      href="https://stellar.org"
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-[#A1A1AA] transition hover:text-white no-underline"
                    >
                      Stellar Network
                    </a>
                  </VStack>
                </VStack>
              </Grid>
            </VStack>

            {/* Bottom Legal Bar */}
            <HStack
              align="center"
              justify="between"
              wrap="wrap"
              gap={4}
              paddingBlockStart={6}
              className="border-t border-white/10"
            >
              <Text as="span" type="inherit" className="text-xs text-[#A1A1AA]">
                © 2026 Veloce. Built on Stellar Soroban.
              </Text>
              <Text as="span" type="inherit" className="text-xs text-[#A1A1AA]">
                Passkey Custody · Policy Guardrails · Zero-Gas Execution
              </Text>
            </HStack>
          </VStack>
        </VStack>

        {/* Drop-In Modal */}
        <VeloceModal
          open={modalOpen}
          onClose={closeModal}
          defaultTab={modalTab}
          smartAccountId={smartAccountId}
          snapshot={snapshot}
          sessionSigner={sessionSigner}
          busyAction={busyAction}
          lastTxHash={lastTxHash}
          onCreateWallet={createWalletAction}
          onReconnectWallet={reconnectWalletAction}
          onSetupDualRules={setupPolicyAction}
          onSessionDeposit={sessionDepositAction}
          onRevokeRules={revokePolicyAction}
          onStatusMessage={(msg) => setBanner(msg)}
        />
      </VStack>
    </SmoothScrollProvider>
  );
}

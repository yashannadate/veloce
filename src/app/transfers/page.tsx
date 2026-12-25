"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import NextLink from "next/link";
import { motion } from "framer-motion";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Section } from "@astryxdesign/core/Section";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  BadgeCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  CreditCard,
  Eye,
  EyeOff,
  Fuel,
  Globe,
  KeyRound,
  Radar,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  CCTP_SOURCE_CHAINS,
  buildCctpForwarderPreview,
  type CctpAttestationResult,
  type CctpChainKey,
} from "@/lib/cctp";
import {
  formatStroopsDecimal,
  type SignedFeeQuote,
} from "@/lib/feeForwarder";
import {
  DEFAULT_DEMO_VAULT_ID,
  recordPublicSessionEvent,
  shortAddress,
} from "@/lib/orchestrator";
import {
  SEP_ANCHOR_DIRECTORY,
  buildSep45SessionPreview,
  type AnchorTomlDiscoveryResult,
} from "@/lib/sep45";
import {
  deriveStealthAddress,
  deriveStealthPrivateKey,
  generateStealthKeyBundle,
  isValidStealthMetaAddress,
  scanStealthAnnouncements,
  type DerivedStealthPayment,
  type MatchedStealthPayment,
  type StealthAnnouncementRecord,
} from "@/lib/stealth";

type PayQuoteResponse = SignedFeeQuote & {
  feeForwarderConfigured?: boolean;
};

const MotionVStack = motion.create(VStack);

export default function TransfersPage() {
  const {
    smartAccountId,
    setBanner,
    banner,
    routerBridgeAction,
    clearFailedBridgeIntentAction,
    resetBridgeModeStateAction,
    isOwnerConnected,
    busyAction,
    openModal,
  } = useVeloce();

  const [cctpChain, setCctpChain] = useState<CctpChainKey>("base-sepolia");
  const [cctpAmount, setCctpAmount] = useState("25");
  const [burnTxHash, setBurnTxHash] = useState("");
  const [cctpLoading, setCctpLoading] = useState(false);
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [cctpError, setCctpError] = useState<string | null>(null);

  // Outbound Stellar -> Base Sepolia (Direct or Stealth + Optional FeeForwarder)
  const [routerAmount, setRouterAmount] = useState("25");
  const [recipientMode, setRecipientMode] = useState<"direct" | "stealth">(
    "stealth"
  );
  const [routerRecipient, setRouterRecipient] = useState("");
  const [stealthMetaInput, setStealthMetaInput] = useState("");
  const [derivedStealth, setDerivedStealth] =
    useState<DerivedStealthPayment | null>(null);
  const [stealthDeriveError, setStealthDeriveError] = useState<string | null>(
    null
  );
  const [routerMaxFee, setRouterMaxFee] = useState("0.01");

  const [useFeeForwarder, setUseFeeForwarder] = useState(true);
  const [feeQuote, setFeeQuote] = useState<PayQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [lastBridgeBurnHash, setLastBridgeBurnHash] = useState<string | null>(
    null
  );

  // Phase 3 Private Stealth Inbox (strictly client-side keys, collapsed by default)
  const [inboxMetaAddress, setInboxMetaAddress] = useState("");
  const [inboxSpendPub, setInboxSpendPub] = useState("");
  const [inboxSpendPriv, setInboxSpendPriv] = useState("");
  const [inboxViewPriv, setInboxViewPriv] = useState("");
  const [showInboxKeys, setShowInboxKeys] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [matchedPayments, setMatchedPayments] = useState<
    MatchedStealthPayment[]
  >([]);
  const [totalAnnouncementsCount, setTotalAnnouncementsCount] = useState<
    number | null
  >(null);
  const [recoveredKeys, setRecoveredKeys] = useState<
    Record<
      string,
      { stealthPrivateKey: string; stealthAddress: string; revealed: boolean }
    >
  >({});

  // Anchor discovery
  const [sepAnchorId, setSepAnchorId] = useState(SEP_ANCHOR_DIRECTORY[0].id);
  const [sepAmount, setSepAmount] = useState("50");
  const [sepLoading, setSepLoading] = useState(false);
  const [sepToml, setSepToml] = useState<AnchorTomlDiscoveryResult | null>(
    null
  );

  const targetAccount =
    smartAccountId || "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";

  const cctpChainOptions = useMemo(
    () =>
      Object.values(CCTP_SOURCE_CHAINS).map((c) => ({
        value: c.key,
        label: c.label,
      })),
    []
  );

  const sepAnchorOptions = useMemo(
    () =>
      SEP_ANCHOR_DIRECTORY.map((anchor) => ({
        value: anchor.id,
        label: anchor.name,
      })),
    []
  );

  const validQuoteAmount = useMemo(() => {
    const trimmed = routerAmount.trim();
    return /^\d+(?:\.\d{1,6})?$/.test(trimmed) && Number(trimmed) > 0
      ? trimmed
      : null;
  }, [routerAmount]);

  // Fetch live USDC application fee quote when FeeForwarder mode is active
  useEffect(() => {
    if (!useFeeForwarder || !validQuoteAmount) return;
    let cancelled = false;
    const controller = new AbortController();

    const timer = setTimeout(() => {
      setQuoteLoading(true);
      setQuoteError(null);
      void fetch(
        `/api/veloce/pay?amountUsdc=${encodeURIComponent(validQuoteAmount)}`,
        { cache: "no-store", signal: controller.signal }
      )
        .then(async (res) => {
          const json = (await res.json()) as {
            success?: boolean;
            data?: PayQuoteResponse;
            error?: string;
          };
          if (cancelled) return;
          if (!res.ok || !json.success || !json.data) {
            throw new Error("Unable to fetch USDC service fee quote.");
          }
          setFeeQuote(json.data);
        })
        .catch(() => {
          if (cancelled || controller.signal.aborted) return;
          setFeeQuote(null);
          setQuoteError(
            "Live USDC fee quote temporarily unavailable. You can switch to Direct Router to send right away."
          );
        })
        .finally(() => {
          if (!cancelled) setQuoteLoading(false);
        });
    }, 60);

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [useFeeForwarder, validQuoteAmount]);

  const handleSelectBridgeMode = useCallback(
    (nextUseFeeForwarder: boolean) => {
      setUseFeeForwarder(nextUseFeeForwarder);
      setFeeQuote(null);
      setQuoteError(null);
      setQuoteLoading(nextUseFeeForwarder && Boolean(validQuoteAmount));
      resetBridgeModeStateAction();
    },
    [validQuoteAmount, resetBridgeModeStateAction]
  );

  const handleRouterAmountChange = useCallback(
    (nextAmount: string) => {
      setRouterAmount(nextAmount);
      setFeeQuote(null);
      setQuoteError(null);
      const trimmed = nextAmount.trim();
      const validNext = /^\d+(?:\.\d{1,6})?$/.test(trimmed) && Number(trimmed) > 0;
      setQuoteLoading(useFeeForwarder && validNext);
    },
    [useFeeForwarder]
  );

  const displayedQuote = validQuoteAmount ? feeQuote : null;
  const displayedQuoteError = !validQuoteAmount
    ? "Enter a valid positive USDC amount (up to 6 decimals)."
    : quoteError;

  const runInboxScanWithKeys = useCallback(
    async (spendPub: string, viewPriv: string) => {
      if (!spendPub.trim() || !viewPriv.trim()) {
        setScanError(
          "Create a stealth address or enter your recipient keys first."
        );
        return;
      }
      setScanError(null);
      setScanLoading(true);
      try {
        const res = await fetch(
          "/api/veloce/session?action=stealth-announcements",
          { cache: "no-store" }
        );
        const json = (await res.json()) as {
          success?: boolean;
          data?: { announcements?: StealthAnnouncementRecord[] };
        };
        if (!res.ok || !json.success || !json.data) {
          throw new Error("Unable to check incoming private transfers.");
        }
        const list = json.data.announcements ?? [];
        setTotalAnnouncementsCount(list.length);
        const matches = scanStealthAnnouncements({
          announcements: list,
          spendPubKey: spendPub,
          viewPrivKey: viewPriv,
        });
        setMatchedPayments(matches);
      } catch {
        setScanError(
          "Could not check incoming transfers right now. Please try again."
        );
      } finally {
        setScanLoading(false);
      }
    },
    []
  );

  // Auto-scan when valid recipient keys are loaded or pasted
  useEffect(() => {
    const cleanSpend = inboxSpendPub.trim();
    const cleanView = inboxViewPriv.trim();
    if (
      !/^(0x)?(02|03)[0-9a-fA-F]{64}$/.test(cleanSpend) ||
      !/^(0x)?[0-9a-fA-F]{64}$/.test(cleanView)
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void runInboxScanWithKeys(cleanSpend, cleanView);
    }, 240);
    return () => clearTimeout(timer);
  }, [inboxSpendPub, inboxViewPriv, runInboxScanWithKeys]);

  const cctpPreview = useMemo(() => {
    try {
      return buildCctpForwarderPreview({
        sourceChainKey: cctpChain,
        stellarRecipient: targetAccount,
        demoVaultId: DEFAULT_DEMO_VAULT_ID,
        amountUsdc: cctpAmount || "1",
        burnTxHash: burnTxHash || undefined,
      });
    } catch {
      return null;
    }
  }, [cctpChain, targetAccount, cctpAmount, burnTxHash]);

  const sepPreview = useMemo(() => {
    try {
      return buildSep45SessionPreview({
        anchorId: sepAnchorId,
        smartAccountId: targetAccount,
        amountUsdc: sepAmount || "50",
        paymentMethod: "debit_card",
      });
    } catch {
      return null;
    }
  }, [sepAnchorId, targetAccount, sepAmount]);

  function handleCopyValue(fieldKey: string, value: string) {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedField(fieldKey);
      setTimeout(() => {
        setCopiedField((curr) => (curr === fieldKey ? null : curr));
      }, 1500);
    });
  }

  function handleStealthMetaChange(nextValue: string) {
    setStealthMetaInput(nextValue);
    setStealthDeriveError(null);
    if (!nextValue.trim()) {
      setDerivedStealth(null);
      return;
    }
    if (!isValidStealthMetaAddress(nextValue)) {
      setDerivedStealth(null);
      setStealthDeriveError(
        "Enter a valid Veloce stealth address (starts with st:base:)."
      );
      return;
    }
    try {
      setDerivedStealth(deriveStealthAddress(nextValue));
    } catch {
      setDerivedStealth(null);
      setStealthDeriveError(
        "Could not generate a one-time Base Sepolia address from this input."
      );
    }
  }

  function handleCreateDemoStealthAndFill() {
    const bundle = generateStealthKeyBundle();
    setInboxMetaAddress(bundle.metaAddress);
    setInboxSpendPub(bundle.spendPubKey);
    setInboxSpendPriv(bundle.spendPrivKey);
    setInboxViewPriv(bundle.viewPrivKey);
    setRecoveredKeys({});
    setMatchedPayments([]);
    setScanError(null);

    setRecipientMode("stealth");
    setStealthMetaInput(bundle.metaAddress);
    setStealthDeriveError(null);
    setDerivedStealth(deriveStealthAddress(bundle.metaAddress));

    void runInboxScanWithKeys(bundle.spendPubKey, bundle.viewPrivKey);
  }

  async function handleInitiateOutboundBridge() {
    const effectiveRecipient =
      recipientMode === "stealth"
        ? derivedStealth?.stealthAddress ?? ""
        : routerRecipient.trim();

    const confirmedHash = await routerBridgeAction({
      amountUsdc: routerAmount,
      recipientEvmAddress: effectiveRecipient,
      maxCctpFeeUsdc: routerMaxFee,
      useFeeForwarder,
      quote: useFeeForwarder ? displayedQuote ?? undefined : undefined,
      stealthAnnouncement:
        recipientMode === "stealth" && derivedStealth
          ? {
              ephemeralPubKey: derivedStealth.ephemeralPubKey,
              viewTag: derivedStealth.viewTag,
              stealthAddress: derivedStealth.stealthAddress,
            }
          : undefined,
    });

    if (confirmedHash) {
      setLastBridgeBurnHash(confirmedHash);
      if (
        recipientMode === "stealth" &&
        inboxSpendPub.trim() &&
        inboxViewPriv.trim()
      ) {
        setTimeout(() => {
          void runInboxScanWithKeys(inboxSpendPub, inboxViewPriv);
        }, 350);
      }
    }
  }

  function handleRecoverStealthKeyLocally(match: MatchedStealthPayment) {
    setScanError(null);
    try {
      const recovered = deriveStealthPrivateKey({
        ephemeralPubKey: match.announcement.ephemeralPubKey,
        spendPrivKey: inboxSpendPriv,
        viewPrivKey: inboxViewPriv,
        expectedStealthAddress: match.stealthAddress,
      });
      setRecoveredKeys((prev) => ({
        ...prev,
        [match.announcement.id]: { ...recovered, revealed: false },
      }));
    } catch {
      setScanError(
        "Could not unlock the spending key. Make sure your keys match this transfer."
      );
    }
  }

  async function handleLookupAttestation() {
    setCctpError(null);
    setCctpAttestation(null);
    const domain = CCTP_SOURCE_CHAINS[cctpChain].domainId;
    if (!burnTxHash.trim()) {
      setCctpError(
        "Paste a source burn transaction hash to check its attestation."
      );
      return;
    }
    setCctpLoading(true);
    try {
      const res = await fetch(
        `/api/veloce/session?action=cctp&domain=${domain}&txHash=${encodeURIComponent(
          burnTxHash.trim()
        )}`,
        { cache: "no-store" }
      );
      const json = (await res.json()) as {
        success?: boolean;
        data?: CctpAttestationResult;
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error("Unable to check transfer status right now.");
      }
      setCctpAttestation(json.data);
      if (smartAccountId) {
        await recordPublicSessionEvent({
          smartAccountId,
          cctpBurnTxHash: burnTxHash.trim(),
          cctpSourceDomain: domain,
          event: {
            kind: "cctp_resumed",
            title:
              json.data.status === "complete"
                ? "Circle Attestation Ready"
                : "Pending / Unresolved",
            detail:
              json.data.status === "complete"
                ? "Circle Iris V2 reports the attestation is complete and ready for destination settlement; this does not verify a Base Sepolia receipt."
                : "Circle Iris V2 has not marked the attestation complete yet.",
            status: json.data.status === "complete" ? "success" : "info",
          },
        });
      }
    } catch {
      setCctpError("Unable to check transfer status right now. Please try again.");
    } finally {
      setCctpLoading(false);
    }
  }

  async function handleCheckFiatPartner() {
    setSepLoading(true);
    const selected =
      SEP_ANCHOR_DIRECTORY.find((a) => a.id === sepAnchorId) ??
      SEP_ANCHOR_DIRECTORY[0];
    try {
      const res = await fetch(
        `/api/veloce/session?action=sep-toml&domain=${encodeURIComponent(
          selected.homeDomain
        )}`,
        { cache: "no-store" }
      );
      const json = (await res.json()) as {
        success?: boolean;
        data?: AnchorTomlDiscoveryResult;
      };
      if (json.data) {
        setSepToml(json.data);
        if (smartAccountId) {
          await recordPublicSessionEvent({
            smartAccountId,
            sepAnchorDomain: selected.homeDomain,
            event: {
              kind: "sep_previewed",
              title: `Fiat Partner Checked (${selected.name})`,
              detail: json.data.reachable
                ? "Verified live fiat anchor service availability."
                : "Fiat anchor currently unreachable.",
              status: json.data.reachable ? "info" : "blocked",
            },
          });
        }
        setBanner({
          tone: json.data.reachable ? "info" : "error",
          title: selected.name,
          detail: json.data.reachable
            ? "Verified live anchor availability."
            : "Partner service is currently unreachable.",
        });
      }
    } finally {
      setSepLoading(false);
    }
  }

  const step1Done = isOwnerConnected;
  const step2Done = Boolean(lastBridgeBurnHash);
  const step3Done = cctpAttestation?.status === "complete";
  const step4Done = Object.keys(recoveredKeys).length > 0;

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
          {/* Page Header */}
          <HStack
            align="end"
            justify="between"
            wrap="wrap"
            gap={4}
            className="border-b border-[#E9E9EE] pb-6"
          >
            <VStack gap={2} maxWidth={680}>
              <HStack align="center" gap={2}>
                <Badge
                  variant="neutral"
                  label="Cross-Chain & Stealth Rails"
                  icon={<Globe className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="pb-2 text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Send USDC Across Chains{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  Privately
                </Text>
              </Heading>
              <Text
                size="sm"
                as="p"
                className="text-base leading-relaxed text-[#475569]"
              >
                Send USDC from Stellar to fresh one-time Base Sepolia addresses using only your passkey—with zero XLM needed and incoming transfers checked locally.
              </Text>
            </VStack>

            <HStack align="center" gap={3} wrap="wrap">
              <Button
                as={NextLink}
                href="/wallet"
                variant="secondary"
                size="sm"
                label="Passkey Wallet"
                endContent={<ArrowRight className="h-3.5 w-3.5" />}
              />
            </HStack>
          </HStack>

          {/* Primary Flow: Outbound Bridge + Private Stealth Inbox */}
          <Grid
            columns={{ minWidth: 340, max: 2 }}
            width="100%"
            gap={8}
            align="stretch"
          >
            {/* Left Card: Send USDC (Stellar to Base Sepolia) */}
            <Card padding={6} elevation="none">
              <MotionVStack
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                gap={5}
                width="100%"
              >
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
                      className="h-11 w-11 rounded-xl border border-indigo-100 bg-[#F4F3F8] text-[#5E5CE6]"
                    >
                      <Globe className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="pb-1 text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Stellar to Base Sepolia
                      </Heading>
                      <Text size="sm" className="text-[#475569]">
                        Passkey-authorized USDC transfer with zero user XLM
                      </Text>
                    </VStack>
                  </HStack>
                  <Badge
                    variant="neutral"
                    label="$0.00 User XLM"
                    icon={<Fuel className="h-3.5 w-3.5 text-[#5E5CE6]" />}
                  />
                </HStack>

                {/* 4-Step Bridge Progress Strip */}
                <Grid
                  columns={{ minWidth: 110, max: 4 }}
                  width="100%"
                  gap={2}
                >
                  {[
                    { label: "1. Passkey Auth", active: step1Done },
                    { label: "2. Stellar Burn", active: step2Done },
                    { label: "3. Attestation", active: step3Done },
                    { label: "4. Stealth Claim", active: step4Done },
                  ].map((step) => (
                    <Card
                      key={step.label}
                      padding={2}
                      variant="muted"
                      className={
                        step.active
                          ? "min-w-0 border-indigo-200 bg-[#F4F3F8]"
                          : "min-w-0 border-[#E9E9EE] bg-white"
                      }
                    >
                      <HStack align="center" gap={1.5}>
                        <CheckCircle2
                          className={`h-3.5 w-3.5 shrink-0 ${
                            step.active ? "text-[#5E5CE6]" : "text-neutral-300"
                          }`}
                        />
                        <Text
                          size="xsm"
                          weight={step.active ? "semibold" : "normal"}
                          className={
                            step.active ? "text-[#111113]" : "text-[#475569]"
                          }
                        >
                          {step.label}
                        </Text>
                      </HStack>
                    </Card>
                  ))}
                </Grid>

                {/* Recipient Mode Toggle + Quick Demo Action */}
                <VStack gap={2} width="100%">
                  <HStack
                    align="center"
                    justify="between"
                    wrap="wrap"
                    gap={2}
                    width="100%"
                  >
                    <Text size="xsm" weight="semibold" className="text-[#111113]">
                      Recipient Address Type
                    </Text>
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Use My Demo Stealth Address"
                      icon={<Sparkles className="h-3.5 w-3.5 text-[#5E5CE6]" />}
                      onClick={handleCreateDemoStealthAndFill}
                    />
                  </HStack>
                  <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={2}>
                    <VStack
                      className={
                        recipientMode === "stealth"
                          ? "veloce-indigo veloce-btn-wrap"
                          : "veloce-btn-wrap"
                      }
                    >
                      <Button
                        variant={recipientMode === "stealth" ? "primary" : "secondary"}
                        size="sm"
                        label="Private Stealth Address"
                        onClick={() => setRecipientMode("stealth")}
                        width="100%"
                      />
                    </VStack>
                    <VStack
                      className={
                        recipientMode === "direct"
                          ? "veloce-indigo veloce-btn-wrap"
                          : "veloce-btn-wrap"
                      }
                    >
                      <Button
                        variant={recipientMode === "direct" ? "primary" : "secondary"}
                        size="sm"
                        label="Standard 0x Address"
                        onClick={() => setRecipientMode("direct")}
                        width="100%"
                      />
                    </VStack>
                  </Grid>
                </VStack>

                {/* Bridge Inputs */}
                <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                  <TextInput
                    label="Amount (USDC)"
                    value={routerAmount}
                    onChange={handleRouterAmountChange}
                    inputMode="decimal"
                    width="100%"
                  />
                  <TextInput
                    label="Max CCTP Fee (USDC)"
                    value={routerMaxFee}
                    onChange={setRouterMaxFee}
                    inputMode="decimal"
                    width="100%"
                  />
                </Grid>

                {recipientMode === "stealth" ? (
                  <VStack gap={2} width="100%">
                    <TextInput
                      label="Recipient Stealth Address (st:base:...)"
                      value={stealthMetaInput}
                      onChange={handleStealthMetaChange}
                      placeholder="Paste st:base:... or click Use My Demo Stealth Address"
                      inputMode="text"
                      width="100%"
                    />
                    {stealthDeriveError && (
                      <Banner status="warning" title={stealthDeriveError} />
                    )}
                    {derivedStealth && (
                      <Card
                        padding={3}
                        variant="muted"
                        className="border-indigo-100 bg-[#F4F3F8]"
                      >
                        <VStack gap={1.5}>
                          <HStack
                            align="center"
                            justify="between"
                            wrap="wrap"
                            gap={2}
                          >
                            <Text
                              size="xsm"
                              weight="semibold"
                              className="text-[#111113]"
                            >
                              One-Time Base Sepolia Address Ready
                            </Text>
                            <Badge
                              variant="neutral"
                              label={`Tag ${derivedStealth.viewTag}`}
                            />
                          </HStack>
                          <HStack align="center" justify="between" gap={2}>
                            <Text
                              size="xsm"
                              className="min-w-0 break-all font-mono text-[#111113] tabular-nums"
                            >
                              {derivedStealth.stealthAddress}
                            </Text>
                            <Button
                              variant="ghost"
                              size="sm"
                              label=""
                              icon={
                                copiedField === "derived-addr" ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-700" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5 text-[#475569]" />
                                )
                              }
                              onClick={() =>
                                handleCopyValue(
                                  "derived-addr",
                                  derivedStealth.stealthAddress
                                )
                              }
                            />
                          </HStack>
                        </VStack>
                      </Card>
                    )}
                  </VStack>
                ) : (
                  <TextInput
                    label="Base Sepolia Recipient (0x...)"
                    value={routerRecipient}
                    onChange={setRouterRecipient}
                    placeholder="0x…"
                    inputMode="text"
                    width="100%"
                  />
                )}

                {/* Application-Level USDC Service Fee Toggle */}
                <Card
                  padding={4}
                  variant="muted"
                  className="border-[#E9E9EE] bg-[#F8F9FA]"
                >
                  <VStack gap={3} width="100%">
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      width="100%"
                    >
                      <VStack gap={0.5} className="min-w-0 flex-1">
                        <Text
                          size="sm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          Pay Network Gas in USDC (FeeForwarder)
                        </Text>
                        <Text size="xsm" className="text-[#475569]">
                          Application-level USDC service fee while the relayer sponsors Stellar XLM fees.
                        </Text>
                      </VStack>
                      <VStack className={useFeeForwarder ? "veloce-indigo" : ""}>
                        <Button
                          variant={useFeeForwarder ? "primary" : "secondary"}
                          size="sm"
                          label={
                            useFeeForwarder ? "USDC Fee Active" : "Direct Router"
                          }
                          onClick={() => handleSelectBridgeMode(!useFeeForwarder)}
                        />
                      </VStack>
                    </HStack>

                    {useFeeForwarder && (
                      <VStack
                        gap={2}
                        className="border-t border-[#E9E9EE] pt-3"
                      >
                        {quoteLoading && validQuoteAmount && (
                          <Text size="xsm" className="text-[#475569]">
                            Calculating USDC fee quote…
                          </Text>
                        )}
                        {displayedQuoteError && (
                          <Text size="xsm" className="text-rose-600">
                            {displayedQuoteError}
                          </Text>
                        )}
                        {displayedQuote && (
                          <Grid
                            columns={{ minWidth: 120, max: 2 }}
                            width="100%"
                            gap={2}
                          >
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Bridge Amount
                              </Text>
                              <Text
                                size="sm"
                                weight="semibold"
                                className="tabular-nums text-[#111113]"
                              >
                                $
                                {formatStroopsDecimal(
                                  BigInt(displayedQuote.bridgeAmountStroops),
                                  2
                                )}{" "}
                                USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Relayer Service Fee (USDC)
                              </Text>
                              <Text
                                size="sm"
                                weight="semibold"
                                className="tabular-nums text-[#5E5CE6]"
                              >
                                $
                                {formatStroopsDecimal(
                                  BigInt(displayedQuote.feeStroops),
                                  2
                                )}{" "}
                                USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Total USDC Debited
                              </Text>
                              <Text
                                size="sm"
                                weight="semibold"
                                className="tabular-nums text-[#111113]"
                              >
                                $
                                {formatStroopsDecimal(
                                  BigInt(displayedQuote.totalUsdcStroops),
                                  2
                                )}{" "}
                                USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                User XLM Gas Required
                              </Text>
                              <Text
                                size="sm"
                                weight="semibold"
                                className="tabular-nums text-emerald-700"
                              >
                                $0.00 User XLM
                              </Text>
                            </VStack>
                          </Grid>
                        )}
                        {displayedQuote &&
                          displayedQuote.feeForwarderConfigured === false && (
                            <HStack
                              align="center"
                              justify="between"
                              wrap="wrap"
                              gap={2}
                              className="rounded-xl border border-[#E9E9EE] bg-white p-3"
                            >
                              <Text
                                size="xsm"
                                className="min-w-0 flex-1 text-[#475569]"
                              >
                                Quote preview active. Fee-forwarding settles once enabled on this network; use Direct Router to send immediately via VeloceRouter.
                              </Text>
                              <Button
                                variant="secondary"
                                size="sm"
                                label="Use Direct Router"
                                onClick={() => handleSelectBridgeMode(false)}
                              />
                            </HStack>
                          )}
                      </VStack>
                    )}
                  </VStack>
                </Card>

                {isOwnerConnected ? (
                  <Button
                    variant="primary"
                    label="Send USDC"
                    isLoading={busyAction === "routerBridge"}
                    isDisabled={
                      (recipientMode === "stealth"
                        ? !derivedStealth
                        : !routerRecipient.trim()) ||
                      (useFeeForwarder &&
                        (quoteLoading ||
                          !displayedQuote ||
                          displayedQuote.feeForwarderConfigured === false))
                    }
                    onClick={() => void handleInitiateOutboundBridge()}
                    width="100%"
                  />
                ) : (
                  <Button
                    variant="secondary"
                    label="Connect Passkey Wallet"
                    onClick={() => openModal("passkey")}
                    width="100%"
                  />
                )}

                {(banner?.title === "CCTP Bridge Failed" ||
                  banner?.title === "Bridge Preparation Failed" ||
                  banner?.title === "Bridge Outcome Unknown") && (
                  <Button
                    variant="secondary"
                    label="Clear Failed Bridge Intent"
                    onClick={clearFailedBridgeIntentAction}
                    width="100%"
                  />
                )}

                {lastBridgeBurnHash && (
                  <Banner
                    status="success"
                    title="USDC Transfer Sent from Stellar"
                    description={`Receipt ${shortAddress(lastBridgeBurnHash, 6, 6)}. Check Circle attestation below before Base Sepolia claim.`}
                  />
                )}
              </MotionVStack>
            </Card>

            {/* Right Card: Private Stealth Inbox */}
            <Card padding={6} elevation="none">
              <MotionVStack
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
                gap={5}
                width="100%"
              >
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
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F8F9FA] text-[#111113]"
                    >
                      <Radar className="h-5 w-5 text-[#5E5CE6]" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="pb-1 text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Private Stealth{" "}
                        <Text
                          as="span"
                          type="inherit"
                          className="text-neutral-400"
                        >
                          Inbox
                        </Text>
                      </Heading>
                      <Text size="sm" className="text-[#475569]">
                        Receive Base Sepolia USDC to one-time private addresses.
                      </Text>
                    </VStack>
                  </HStack>
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Create Stealth Address"
                    icon={<KeyRound className="h-3.5 w-3.5" />}
                    onClick={handleCreateDemoStealthAndFill}
                  />
                </HStack>

                {inboxMetaAddress ? (
                  <Card
                    padding={3}
                    variant="muted"
                    className="border-indigo-100 bg-[#F4F3F8]"
                  >
                    <VStack gap={1.5}>
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={2}
                      >
                        <Text
                          size="xsm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          Your Shareable Stealth Address
                        </Text>
                        <Button
                          variant="ghost"
                          size="sm"
                          label={copiedField === "meta" ? "Copied" : "Copy"}
                          icon={
                            copiedField === "meta" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5 text-[#475569]" />
                            )
                          }
                          onClick={() =>
                            handleCopyValue("meta", inboxMetaAddress)
                          }
                        />
                      </HStack>
                      <Text
                        size="xsm"
                        className="break-all font-mono text-[#475569]"
                      >
                        {inboxMetaAddress}
                      </Text>
                    </VStack>
                  </Card>
                ) : (
                  <Card
                    padding={4}
                    variant="muted"
                    className="border-[#E9E9EE] bg-[#F8F9FA]"
                  >
                    <Text size="xsm" className="text-[#475569]">
                      Click{" "}
                      <Text weight="semibold" className="text-[#111113]">
                        Create Stealth Address
                      </Text>{" "}
                      to generate local receiving keys in your browser and automatically check for incoming private transfers.
                    </Text>
                  </Card>
                )}

                {/* Collapsible Advanced Recipient Keys */}
                <VStack
                  width="100%"
                  className="overflow-hidden rounded-xl border border-[#E9E9EE] bg-[#F8F9FA]"
                >
                  <button
                    type="button"
                    suppressHydrationWarning
                    aria-expanded={showInboxKeys}
                    onClick={() => setShowInboxKeys((prev) => !prev)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-white/70"
                  >
                    <HStack align="center" gap={2}>
                      <KeyRound className="h-4 w-4 text-[#5E5CE6]" />
                      <Text size="sm" weight="medium" className="text-[#111113]">
                        {showInboxKeys ? "Hide Keys" : "Show Keys"}
                      </Text>
                      {inboxSpendPub && (
                        <Badge variant="neutral" label="Keys Ready On-Device" />
                      )}
                    </HStack>
                    <ChevronDown
                      className={`h-4 w-4 text-[#475569] transition-transform ${
                        showInboxKeys ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {showInboxKeys && (
                    <VStack
                      gap={3}
                      padding={4}
                      className="border-t border-[#E9E9EE] bg-white"
                    >
                      <HStack align="end" gap={2} width="100%">
                        <VStack className="min-w-0 flex-1">
                          <TextInput
                            label="Spend Public Key"
                            value={inboxSpendPub}
                            onChange={setInboxSpendPub}
                            placeholder="0x02..."
                            inputMode="text"
                            width="100%"
                          />
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label=""
                          icon={
                            copiedField === "spend-pub" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() =>
                            handleCopyValue("spend-pub", inboxSpendPub)
                          }
                        />
                      </HStack>

                      <HStack align="end" gap={2} width="100%">
                        <VStack className="min-w-0 flex-1">
                          <TextInput
                            label="View Private Key (Local Only)"
                            value={inboxViewPriv}
                            onChange={setInboxViewPriv}
                            placeholder="0x..."
                            inputMode="text"
                            width="100%"
                          />
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label=""
                          icon={
                            copiedField === "view-priv" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() =>
                            handleCopyValue("view-priv", inboxViewPriv)
                          }
                        />
                      </HStack>

                      <HStack align="end" gap={2} width="100%">
                        <VStack className="min-w-0 flex-1">
                          <TextInput
                            label="Spend Private Key (Local Only)"
                            value={inboxSpendPriv}
                            onChange={setInboxSpendPriv}
                            placeholder="0x..."
                            inputMode="text"
                            width="100%"
                          />
                        </VStack>
                        <Button
                          variant="secondary"
                          size="sm"
                          label=""
                          icon={
                            copiedField === "spend-priv" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() =>
                            handleCopyValue("spend-priv", inboxSpendPriv)
                          }
                        />
                      </HStack>
                    </VStack>
                  )}
                </VStack>

                <Button
                  variant="primary"
                  label="Check for Transfers"
                  icon={<Radar className="h-4 w-4" />}
                  isLoading={scanLoading}
                  onClick={() =>
                    void runInboxScanWithKeys(inboxSpendPub, inboxViewPriv)
                  }
                  width="100%"
                />

                {scanError && <Banner status="warning" title={scanError} />}

                {totalAnnouncementsCount !== null && (
                  <Card padding={4} variant="muted" className="bg-[#F8F9FA]">
                    <VStack gap={3} width="100%">
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={2}
                        width="100%"
                      >
                        <Text
                          size="sm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          Incoming Private Transfers
                        </Text>
                        <Badge
                          variant={
                            matchedPayments.length > 0 ? "success" : "neutral"
                          }
                          label={`${matchedPayments.length} found (${totalAnnouncementsCount} checked)`}
                        />
                      </HStack>

                      {matchedPayments.length === 0 ? (
                        <Text size="xsm" className="text-[#475569]">
                          No incoming stealth transfers matched yet. Send a transfer using{" "}
                          <Text weight="semibold" className="text-[#111113]">
                            Use My Demo Stealth Address
                          </Text>{" "}
                          and it will appear here automatically.
                        </Text>
                      ) : (
                        <VStack gap={3} width="100%">
                          {matchedPayments.map((match) => {
                            const recovered =
                              recoveredKeys[match.announcement.id];
                            return (
                              <Card
                                key={match.announcement.id}
                                padding={3}
                                className="border border-indigo-100 bg-white"
                              >
                                <VStack gap={2} width="100%">
                                  <HStack
                                    align="center"
                                    justify="between"
                                    wrap="wrap"
                                    gap={2}
                                  >
                                    <Text
                                      size="sm"
                                      weight="semibold"
                                      className="tabular-nums text-[#111113]"
                                    >
                                      {match.announcement.amountUsdc} USDC
                                    </Text>
                                    <Badge
                                      variant="success"
                                      label={`Tag ${match.announcement.viewTag}`}
                                    />
                                  </HStack>
                                  <HStack align="center" justify="between" gap={2}>
                                    <Text
                                      size="xsm"
                                      className="min-w-0 break-all font-mono text-[#111113]"
                                    >
                                      One-Time Address: {match.stealthAddress}
                                    </Text>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      label=""
                                      icon={
                                        copiedField ===
                                        `match-${match.announcement.id}` ? (
                                          <Check className="h-3.5 w-3.5 text-emerald-700" />
                                        ) : (
                                          <Copy className="h-3.5 w-3.5 text-[#475569]" />
                                        )
                                      }
                                      onClick={() =>
                                        handleCopyValue(
                                          `match-${match.announcement.id}`,
                                          match.stealthAddress
                                        )
                                      }
                                    />
                                  </HStack>
                                  {showInboxKeys && (
                                    <Text
                                      size="xsm"
                                      className="break-all font-mono text-[#475569]"
                                    >
                                      Receipt: {shortAddress(match.announcement.burnTxHash, 8, 6)} · Ephemeral: {shortAddress(match.announcement.ephemeralPubKey, 8, 6)}
                                    </Text>
                                  )}
                                  {!recovered ? (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      label="Unlock Base Sepolia Key"
                                      isDisabled={!inboxSpendPriv.trim()}
                                      onClick={() =>
                                        handleRecoverStealthKeyLocally(match)
                                      }
                                      width="100%"
                                    />
                                  ) : (
                                    <VStack
                                      gap={1.5}
                                      className="rounded-xl bg-[#F4F3F8] p-2.5"
                                    >
                                      <HStack
                                        align="center"
                                        justify="between"
                                        wrap="wrap"
                                        gap={2}
                                      >
                                        <Text
                                          size="xsm"
                                          weight="semibold"
                                          className="text-[#111113]"
                                        >
                                          Unlocked Base Sepolia Key
                                        </Text>
                                        <HStack align="center" gap={1}>
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            label={
                                              recovered.revealed
                                                ? "Hide"
                                                : "Reveal"
                                            }
                                            icon={
                                              recovered.revealed ? (
                                                <EyeOff className="h-3.5 w-3.5" />
                                              ) : (
                                                <Eye className="h-3.5 w-3.5" />
                                              )
                                            }
                                            onClick={() =>
                                              setRecoveredKeys((prev) => ({
                                                ...prev,
                                                [match.announcement.id]: {
                                                  ...prev[
                                                    match.announcement.id
                                                  ],
                                                  revealed:
                                                    !prev[match.announcement.id]
                                                      .revealed,
                                                },
                                              }))
                                            }
                                          />
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            label={
                                              copiedField ===
                                              `pk-${match.announcement.id}`
                                                ? "Copied"
                                                : "Copy"
                                            }
                                            icon={
                                              copiedField ===
                                              `pk-${match.announcement.id}` ? (
                                                <Check className="h-3.5 w-3.5 text-emerald-700" />
                                              ) : (
                                                <Copy className="h-3.5 w-3.5" />
                                              )
                                            }
                                            onClick={() =>
                                              handleCopyValue(
                                                `pk-${match.announcement.id}`,
                                                recovered.stealthPrivateKey
                                              )
                                            }
                                          />
                                        </HStack>
                                      </HStack>
                                      <Text
                                        size="xsm"
                                        className="break-all font-mono text-[#111113]"
                                      >
                                        {recovered.revealed
                                          ? recovered.stealthPrivateKey
                                          : "•••••••••••••••••••••••••••••••• (ready on-device)"}
                                      </Text>
                                    </VStack>
                                  )}
                                </VStack>
                              </Card>
                            );
                          })}
                        </VStack>
                      )}
                    </VStack>
                  </Card>
                )}

                <Card padding={4} variant="muted" className="bg-[#F8F9FA]">
                  <Text size="xsm" className="leading-relaxed text-[#475569]">
                    Privacy boundary: Stealth payments keep the recipient&apos;s main Base Sepolia wallet unlinkable by using one-time addresses, and private keys stay in your browser. The Stellar sender address, USDC amount, and transaction time remain public on-chain.
                  </Text>
                </Card>
              </MotionVStack>
            </Card>
          </Grid>

          {/* Existing 2-Column Dedicated Rail Lookups */}
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            width="100%"
            gap={8}
            align="stretch"
          >
            {/* Left Card: Cross-Chain Attestation Lookup */}
            <Card padding={6} elevation="none">
              <VStack gap={5} justify="between" className="h-full">
                <VStack gap={5} width="100%">
                  <HStack align="center" gap={3}>
                    <VStack
                      align="center"
                      justify="center"
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F3F0FF] text-[#060615]"
                    >
                      <Globe className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="pb-1 text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Circle Attestation Lookup
                      </Heading>
                      <Text size="sm" className="leading-relaxed text-[#475569]">
                        Check attestation status across supported test networks
                      </Text>
                    </VStack>
                  </HStack>

                  <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                    <Selector
                      label="Source Chain"
                      options={cctpChainOptions}
                      value={cctpChain}
                      onChange={(val) => {
                        if (val) setCctpChain(val as CctpChainKey);
                      }}
                      width="100%"
                    />
                    <TextInput
                      label="Amount (USDC)"
                      value={cctpAmount}
                      onChange={(val) => setCctpAmount(val)}
                      placeholder="25"
                      inputMode="decimal"
                      width="100%"
                    />
                  </Grid>

                  <TextInput
                    label="Source Transfer Hash"
                    value={burnTxHash}
                    onChange={(val) => setBurnTxHash(val)}
                    placeholder="Paste 0x transaction hash..."
                    width="100%"
                  />

                  <Button
                    variant="primary"
                    label="Check Transfer Status"
                    icon={<Globe className="h-4 w-4" />}
                    isLoading={cctpLoading}
                    onClick={() => void handleLookupAttestation()}
                    width="100%"
                  />

                  {cctpError && <Banner status="warning" title={cctpError} />}

                  {cctpAttestation && (
                    <Banner
                      status={
                        cctpAttestation.status === "complete"
                          ? "success"
                          : "info"
                      }
                      title={
                        cctpAttestation.status === "complete"
                          ? "Circle Attestation Ready"
                          : "Pending / Unresolved"
                      }
                      description={
                        cctpAttestation.status === "complete"
                          ? "Circle Iris V2 reports the attestation is ready. Destination settlement still requires a separately verified Base Sepolia receipt."
                          : "Waiting for source chain finality and Circle attestation processing."
                      }
                    />
                  )}
                </VStack>

                {cctpPreview && (
                  <Card padding={4} variant="muted">
                    <VStack gap={1}>
                      <Text size="xsm" weight="semibold">
                        Estimated Route: {cctpPreview.sourceChain.label} →
                        Protected Vault
                      </Text>
                      <Text size="xsm" color="secondary">
                        Typical finality: ~
                        {cctpPreview.sourceChain.estimatedFinalitySeconds}{" "}
                        seconds
                      </Text>
                    </VStack>
                  </Card>
                )}
              </VStack>
            </Card>

            {/* Right Card: Stellar Anchor Discovery */}
            <Card padding={6} elevation="none">
              <VStack gap={5} justify="between" className="h-full">
                <VStack gap={5} width="100%">
                  <HStack align="center" gap={3}>
                    <VStack
                      align="center"
                      justify="center"
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F8F9FA] text-[#060615]"
                    >
                      <CreditCard className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="pb-1 text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Stellar Anchor Discovery
                      </Heading>
                      <Text size="sm" className="leading-relaxed text-[#475569]">
                        Verify live anchor endpoint availability and preview fiat-to-USDC settlement routes.
                      </Text>
                    </VStack>
                  </HStack>

                  <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                    <Selector
                      label="Partner Provider"
                      options={sepAnchorOptions}
                      value={sepAnchorId}
                      onChange={(val) => {
                        if (val) setSepAnchorId(val);
                      }}
                      width="100%"
                    />
                    <TextInput
                      label="Amount (USD)"
                      value={sepAmount}
                      onChange={(val) => setSepAmount(val)}
                      placeholder="50"
                      inputMode="decimal"
                      width="100%"
                    />
                  </Grid>

                  <Button
                    variant="primary"
                    label="Check Partner Availability"
                    icon={<BadgeCheck className="h-4 w-4" />}
                    isLoading={sepLoading}
                    onClick={() => void handleCheckFiatPartner()}
                    width="100%"
                  />

                  {sepToml && (
                    <Card padding={4} variant="muted">
                      <HStack align="center" justify="between">
                        <Text size="xsm" weight="medium">
                          {sepToml.homeDomain}
                        </Text>
                        <Badge
                          variant={sepToml.reachable ? "success" : "warning"}
                          label={
                            sepToml.reachable ? "Partner Live" : "Unavailable"
                          }
                        />
                      </HStack>
                    </Card>
                  )}
                </VStack>

                {sepPreview && (
                  <Card padding={4} variant="muted">
                    <Text size="sm" className="text-[#475569]">
                      Preview Output:{" "}
                      <Text weight="semibold" className="text-[#111113]">
                        ~{sepPreview.amountUsdc} USDC
                      </Text>{" "}
                      (Sandbox Anchor Metadata)
                    </Text>
                  </Card>
                )}
              </VStack>
            </Card>
          </Grid>

          {/* Bottom Navigation Callout Strip */}
          <HStack
            align="center"
            justify="between"
            wrap="wrap"
            gap={4}
            width="100%"
            className="rounded-2xl border border-indigo-100/80 bg-[#F4F3F8] p-5"
          >
            <HStack align="center" gap={3} className="min-w-0">
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#5E5CE6]" />
              <VStack gap={0}>
                <Text size="sm" weight="semibold" className="text-[#111113]">
                  Protect deposited USDC with Spending Limits
                </Text>
                <Text size="sm" className="leading-relaxed text-[#475569]">
                  Set cumulative USDC limits and test Instant Deposits into your Protected Vault.
                </Text>
              </VStack>
            </HStack>
            <Button
              as={NextLink}
              href="/policy"
              variant="primary"
              size="sm"
              label="Set Spending Limits"
              endContent={<ArrowRight className="h-3.5 w-3.5" />}
            />
          </HStack>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

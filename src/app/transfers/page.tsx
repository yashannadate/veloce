"use client";

import React, { useEffect, useMemo, useState } from "react";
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
  CheckCircle2,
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

  // Phase 3 Recipient Stealth Inbox & Local Key Discovery (strictly client-side keys)
  const [inboxMetaAddress, setInboxMetaAddress] = useState("");
  const [inboxSpendPub, setInboxSpendPub] = useState("");
  const [inboxSpendPriv, setInboxSpendPriv] = useState("");
  const [inboxViewPriv, setInboxViewPriv] = useState("");
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [matchedPayments, setMatchedPayments] = useState<
    MatchedStealthPayment[]
  >([]);
  const [totalAnnouncementsCount, setTotalAnnouncementsCount] = useState<
    number | null
  >(null);
  const [recoveredKeys, setRecoveredKeys] = useState<
    Record<string, { stealthPrivateKey: string; stealthAddress: string; revealed: boolean }>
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

    const timer = setTimeout(() => {
      setQuoteLoading(true);
      setQuoteError(null);
      void fetch(
        `/api/veloce/pay?amountUsdc=${encodeURIComponent(validQuoteAmount)}`,
        { cache: "no-store" }
      )
        .then(async (res) => {
          const json = (await res.json()) as {
            success?: boolean;
            data?: PayQuoteResponse;
            error?: string;
          };
          if (cancelled) return;
          if (!res.ok || !json.success || !json.data) {
            throw new Error(json.error || "Unable to fetch USDC fee quote.");
          }
          setFeeQuote(json.data);
        })
        .catch((err) => {
          if (cancelled) return;
          setFeeQuote(null);
          setQuoteError(
            err instanceof Error ? err.message : "Quote request failed."
          );
        })
        .finally(() => {
          if (!cancelled) setQuoteLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [useFeeForwarder, validQuoteAmount]);

  const displayedQuote = validQuoteAmount ? feeQuote : null;
  const displayedQuoteError = !validQuoteAmount
    ? "Enter a valid positive USDC amount (up to 6 decimals)."
    : quoteError;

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
        "Use st:base:<spendPubHex>:<viewPubHex> format with valid compressed secp256k1 keys."
      );
      return;
    }
    try {
      setDerivedStealth(deriveStealthAddress(nextValue));
    } catch (err) {
      setDerivedStealth(null);
      setStealthDeriveError(
        err instanceof Error ? err.message : "Could not derive stealth address."
      );
    }
  }

  function handleGenerateDemoRecipientMeta() {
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
    }
  }

  async function handleScanStealthInbox() {
    setScanError(null);
    if (!inboxSpendPub.trim() || !inboxViewPriv.trim()) {
      setScanError(
        "Generate or paste your local Spend Public Key and View Private Key to scan announcements."
      );
      return;
    }
    setScanLoading(true);
    try {
      const res = await fetch(
        "/api/veloce/session?action=stealth-announcements",
        { cache: "no-store" }
      );
      const json = (await res.json()) as {
        success?: boolean;
        data?: { announcements?: StealthAnnouncementRecord[] };
        error?: string;
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error || "Unable to fetch stealth announcements.");
      }
      const list = json.data.announcements ?? [];
      setTotalAnnouncementsCount(list.length);
      const matches = scanStealthAnnouncements({
        announcements: list,
        spendPubKey: inboxSpendPub,
        viewPrivKey: inboxViewPriv,
      });
      setMatchedPayments(matches);
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : "Stealth announcement scan failed."
      );
    } finally {
      setScanLoading(false);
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
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : "Local stealth key derivation failed."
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
        error?: string;
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(
          json.error || "Unable to query bridge attestation service"
        );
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
    } catch (err) {
      setCctpError(
        err instanceof Error ? err.message : "Attestation lookup failed"
      );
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
            : json.data.error || "Partner unreachable.",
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
                Stellar-to-Base USDC{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  &amp; One-Time Stealth
                </Text>
              </Heading>
              <Text
                size="sm"
                as="p"
                className="text-base leading-relaxed text-[#475569]"
              >
                Send USDC across chains from zero-XLM passkey smart accounts to fresh one-time Base Sepolia addresses, inspect Circle attestations, and scan incoming stealth payments locally.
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

          {/* Primary V3 Flow: Stellar to Base Sepolia + Stealth Inbox */}
          <Grid
            columns={{ minWidth: 340, max: 2 }}
            width="100%"
            gap={8}
            align="stretch"
          >
            {/* Outbound Bridge Card */}
            <Card padding={6} elevation="none">
              <MotionVStack
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                gap={5}
                width="100%"
              >
                <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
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
                        Zero-XLM passkey CCTP burn via VeloceRouter
                      </Text>
                    </VStack>
                  </HStack>
                  <Badge
                    variant="neutral"
                    label="$0.00 User XLM"
                    icon={<Fuel className="h-3.5 w-3.5 text-[#5E5CE6]" />}
                  />
                </HStack>

                {/* Step Progress Strip */}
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
                          ? "border-indigo-200 bg-[#F4F3F8]"
                          : "border-[#E9E9EE] bg-white"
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

                {/* Recipient Mode Toggle */}
                <VStack gap={2} width="100%">
                  <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                    <Text size="xsm" weight="semibold" className="text-[#111113]">
                      Base Sepolia Recipient Mode
                    </Text>
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Generate Demo Recipient Meta-Address"
                      icon={<Sparkles className="h-3.5 w-3.5 text-[#5E5CE6]" />}
                      onClick={handleGenerateDemoRecipientMeta}
                    />
                  </HStack>
                  <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={2}>
                    <Button
                      variant={recipientMode === "stealth" ? "primary" : "secondary"}
                      size="sm"
                      label="Stealth Meta-Address (st:base:...)"
                      onClick={() => setRecipientMode("stealth")}
                      width="100%"
                    />
                    <Button
                      variant={recipientMode === "direct" ? "primary" : "secondary"}
                      size="sm"
                      label="Direct 0x... Address"
                      onClick={() => setRecipientMode("direct")}
                      width="100%"
                    />
                  </Grid>
                </VStack>

                {/* Bridge Inputs */}
                <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                  <TextInput
                    label="Amount (USDC)"
                    value={routerAmount}
                    onChange={setRouterAmount}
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
                      label="Recipient Stealth Meta-Address (st:base:...)"
                      value={stealthMetaInput}
                      onChange={handleStealthMetaChange}
                      placeholder="st:base:02...:03..."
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
                        <VStack gap={1}>
                          <HStack align="center" justify="between" wrap="wrap" gap={2}>
                            <Text size="xsm" weight="semibold" className="text-[#111113]">
                              Derived One-Time Base Sepolia Address
                            </Text>
                            <Badge variant="neutral" label={`Tag ${derivedStealth.viewTag}`} />
                          </HStack>
                          <Text size="xsm" className="break-all font-mono text-[#111113] tabular-nums">
                            {derivedStealth.stealthAddress}
                          </Text>
                          <Text size="xsm" className="break-all font-mono text-[#475569]">
                            Ephemeral: {derivedStealth.ephemeralPubKey.slice(0, 18)}…
                          </Text>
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
                  className="border-indigo-100/80 bg-[#F4F3F8]"
                >
                  <VStack gap={3} width="100%">
                    <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                      <VStack gap={0.5}>
                        <Text size="sm" weight="semibold" className="text-[#111113]">
                          Pay Network Gas in USDC (FeeForwarder)
                        </Text>
                        <Text size="xsm" className="text-[#475569]">
                          Application-level USDC service fee paid to collector while the relayer sponsors Stellar XLM network fees.
                        </Text>
                      </VStack>
                      <Button
                        variant={useFeeForwarder ? "primary" : "secondary"}
                        size="sm"
                        label={useFeeForwarder ? "USDC Fee Active" : "Direct Router"}
                        onClick={() => setUseFeeForwarder((prev) => !prev)}
                      />
                    </HStack>

                    {useFeeForwarder && (
                      <VStack gap={1.5} className="border-t border-indigo-100 pt-3">
                        {quoteLoading && validQuoteAmount && (
                          <Text size="xsm" className="text-[#475569]">
                            Computing signed USDC service quote…
                          </Text>
                        )}
                        {displayedQuoteError && (
                          <Text size="xsm" className="text-rose-600">
                            {displayedQuoteError}
                          </Text>
                        )}
                        {displayedQuote && (
                          <Grid columns={{ minWidth: 120, max: 2 }} width="100%" gap={2}>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Bridge Amount
                              </Text>
                              <Text size="sm" weight="semibold" className="tabular-nums text-[#111113]">
                                ${formatStroopsDecimal(BigInt(displayedQuote.bridgeAmountStroops), 2)} USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Relayer Service Fee (USDC)
                              </Text>
                              <Text size="sm" weight="semibold" className="tabular-nums text-[#5E5CE6]">
                                ${formatStroopsDecimal(BigInt(displayedQuote.feeStroops), 2)} USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                Total USDC Debited
                              </Text>
                              <Text size="sm" weight="semibold" className="tabular-nums text-[#111113]">
                                ${formatStroopsDecimal(BigInt(displayedQuote.totalUsdcStroops), 2)} USDC
                              </Text>
                            </VStack>
                            <VStack gap={0.5}>
                              <Text size="xsm" color="secondary">
                                User XLM Gas Required
                              </Text>
                              <Text size="sm" weight="semibold" className="tabular-nums text-emerald-700">
                                $0.00 User XLM
                              </Text>
                            </VStack>
                          </Grid>
                        )}
                        {displayedQuote && displayedQuote.feeForwarderConfigured === false && (
                          <Text size="xsm" className="text-[#475569]">
                            Quote verified cleanly. Live on-chain FeeForwarder execution requires deploying FeeForwarder and setting NEXT_PUBLIC_FEE_FORWARDER_CONTRACT_ID; switch to Direct Router above to submit via the already-deployed VeloceRouter.
                          </Text>
                        )}
                      </VStack>
                    )}
                  </VStack>
                </Card>

                {isOwnerConnected ? (
                  <Button
                    variant="primary"
                    label={
                      useFeeForwarder
                        ? "Authorize USDC-Fee Bridge"
                        : "Authorize and Initiate Bridge"
                    }
                    isLoading={busyAction === "routerBridge"}
                    isDisabled={
                      recipientMode === "stealth"
                        ? !derivedStealth
                        : !routerRecipient.trim()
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

                {banner?.title === "CCTP Bridge Failed" && (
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
                    title="Stellar Burn Submitted"
                    description={`Burn tx: ${lastBridgeBurnHash}. Track Circle attestation below before Base Sepolia claim.`}
                  />
                )}
              </MotionVStack>
            </Card>

            {/* Recipient Stealth Inbox & Local Key Discovery Card */}
            <Card padding={6} elevation="none">
              <MotionVStack
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
                gap={5}
                width="100%"
              >
                <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                  <HStack align="center" gap={3}>
                    <VStack
                      align="center"
                      justify="center"
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] text-[#111113]"
                    >
                      <Radar className="h-5 w-5 text-[#5E5CE6]" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="pb-1 text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Stealth Inbox{" "}
                        <Text as="span" type="inherit" className="text-neutral-400">
                          &amp; Local Key Discovery
                        </Text>
                      </Heading>
                      <Text size="sm" className="text-[#475569]">
                        Scan public announcements &amp; recover one-time EVM keys on-device
                      </Text>
                    </VStack>
                  </HStack>
                  <Button
                    variant="secondary"
                    size="sm"
                    label="Generate Recipient Keys"
                    icon={<KeyRound className="h-3.5 w-3.5" />}
                    onClick={handleGenerateDemoRecipientMeta}
                  />
                </HStack>

                {inboxMetaAddress && (
                  <Card
                    padding={3}
                    variant="muted"
                    className="border-indigo-100 bg-[#F4F3F8]"
                  >
                    <VStack gap={1}>
                      <Text size="xsm" weight="semibold" className="text-[#111113]">
                        Active Recipient Meta-Address (Safe to Share)
                      </Text>
                      <Text size="xsm" className="break-all font-mono text-[#475569]">
                        {inboxMetaAddress}
                      </Text>
                    </VStack>
                  </Card>
                )}

                <Grid columns={{ minWidth: 160, max: 3 }} width="100%" gap={3}>
                  <TextInput
                    label="Spend Public Key (0x...)"
                    value={inboxSpendPub}
                    onChange={setInboxSpendPub}
                    placeholder="0x02..."
                    inputMode="text"
                    width="100%"
                  />
                  <TextInput
                    label="View Private Key (Local Only)"
                    value={inboxViewPriv}
                    onChange={setInboxViewPriv}
                    placeholder="0x..."
                    inputMode="text"
                    width="100%"
                  />
                  <TextInput
                    label="Spend Private Key (Local Only)"
                    value={inboxSpendPriv}
                    onChange={setInboxSpendPriv}
                    placeholder="0x..."
                    inputMode="text"
                    width="100%"
                  />
                </Grid>

                <Button
                  variant="primary"
                  label="Scan Announcements"
                  icon={<Radar className="h-4 w-4" />}
                  isLoading={scanLoading}
                  onClick={() => void handleScanStealthInbox()}
                  width="100%"
                />

                {scanError && <Banner status="warning" title={scanError} />}

                {totalAnnouncementsCount !== null && (
                  <Card padding={4} variant="muted">
                    <VStack gap={3} width="100%">
                      <HStack align="center" justify="between" wrap="wrap" gap={2} width="100%">
                        <Text size="sm" weight="semibold" className="text-[#111113]">
                          Scan Summary
                        </Text>
                        <Badge
                          variant={matchedPayments.length > 0 ? "success" : "neutral"}
                          label={`${matchedPayments.length} matched / ${totalAnnouncementsCount} total`}
                        />
                      </HStack>

                      {matchedPayments.length === 0 ? (
                        <Text size="xsm" className="text-[#475569]">
                          No announcements matched your viewing key and 1-byte view tag yet. Send a stealth transfer on the left first, then scan again.
                        </Text>
                      ) : (
                        <VStack gap={3} width="100%">
                          {matchedPayments.map((match) => {
                            const recovered = recoveredKeys[match.announcement.id];
                            return (
                              <Card
                                key={match.announcement.id}
                                padding={3}
                                className="border border-indigo-100 bg-white"
                              >
                                <VStack gap={2} width="100%">
                                  <HStack align="center" justify="between" wrap="wrap" gap={2}>
                                    <Text size="sm" weight="semibold" className="tabular-nums text-[#111113]">
                                      {match.announcement.amountUsdc} USDC
                                    </Text>
                                    <Badge
                                      variant="success"
                                      label={`Tag ${match.announcement.viewTag}`}
                                    />
                                  </HStack>
                                  <Text size="xsm" className="break-all font-mono text-[#111113]">
                                    One-Time Base Address: {match.stealthAddress}
                                  </Text>
                                  <Text size="xsm" className="break-all font-mono text-[#475569]">
                                    Burn Tx: {match.announcement.burnTxHash}
                                  </Text>
                                  {!recovered ? (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      label="Derive Spending Key Locally"
                                      isDisabled={!inboxSpendPriv.trim()}
                                      onClick={() => handleRecoverStealthKeyLocally(match)}
                                      width="100%"
                                    />
                                  ) : (
                                    <VStack gap={1.5} className="rounded-xl bg-[#F4F3F8] p-2.5">
                                      <HStack align="center" justify="between" gap={2}>
                                        <Text size="xsm" weight="semibold" className="text-[#111113]">
                                          Local One-Time EVM Spending Key
                                        </Text>
                                        <Button
                                          variant="secondary"
                                          size="sm"
                                          label={recovered.revealed ? "Hide Key" : "Reveal Key"}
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
                                                ...prev[match.announcement.id],
                                                revealed: !prev[match.announcement.id].revealed,
                                              },
                                            }))
                                          }
                                        />
                                      </HStack>
                                      <Text size="xsm" className="break-all font-mono text-[#111113]">
                                        {recovered.revealed
                                          ? recovered.stealthPrivateKey
                                          : "0x•••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••• (derived strictly on-device)"}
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

                <Card padding={4} variant="muted">
                  <Text size="xsm" className="leading-relaxed text-[#475569]">
                    Privacy boundary: Stealth derivation hides the recipient&apos;s main Base Sepolia wallet behind a fresh one-time address, and viewing/spending keys never leave your browser. The Stellar sender account, USDC amount, and transaction timing remain public on-chain.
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
                        cctpAttestation.status === "complete" ? "success" : "info"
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
                      className="h-11 w-11 rounded-xl border border-[#E9E9EE] bg-[#F7F7FA] text-[#060615]"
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
                          label={sepToml.reachable ? "Partner Live" : "Unavailable"}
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

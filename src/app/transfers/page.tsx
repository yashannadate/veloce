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
  ExternalLink,
  Eye,
  EyeOff,
  Fuel,
  Globe,
  Inbox,
  KeyRound,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Wrench,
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
  DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS,
  DEFAULT_FEE_FORWARDER_BPS,
  formatStroopsDecimal,
  type SignedFeeQuote,
} from "@/lib/feeForwarder";
import {
  DEFAULT_DEMO_VAULT_ID,
  formatStroopsToUsdc,
  recordPublicSessionEvent,
  shortAddress,
  stellarExpertTxUrl,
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

type TransferTab = "send" | "inbox";

const MotionVStack = motion.create(VStack);

export default function TransfersPage() {
  const {
    smartAccountId,
    snapshot,
    setBanner,
    banner,
    routerBridgeAction,
    clearFailedBridgeIntentAction,
    resetBridgeModeStateAction,
    isOwnerConnected,
    busyAction,
    openModal,
  } = useVeloce();

  const [activeTab, setActiveTab] = useState<TransferTab>("send");

  // Send Money state
  const [routerAmount, setRouterAmount] = useState("1");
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
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [routerMaxFee, setRouterMaxFee] = useState("0.01");

  const [useFeeForwarder, setUseFeeForwarder] = useState(true);
  const [feeQuote, setFeeQuote] = useState<PayQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [lastBridgeBurnHash, setLastBridgeBurnHash] = useState<string | null>(
    null
  );

  // Private Inbox state (strictly client-side keys; key drawer closed by default)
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

  // Collapsed Network & Developer Tools (Attestation lookup + Anchor discovery)
  const [showDevTools, setShowDevTools] = useState(false);
  const [cctpChain, setCctpChain] = useState<CctpChainKey>("base-sepolia");
  const [cctpAmount, setCctpAmount] = useState("25");
  const [burnTxHash, setBurnTxHash] = useState("");
  const [cctpLoading, setCctpLoading] = useState(false);
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [cctpError, setCctpError] = useState<string | null>(null);

  const [sepAnchorId, setSepAnchorId] = useState(SEP_ANCHOR_DIRECTORY[0].id);
  const [sepAmount, setSepAmount] = useState("50");
  const [sepLoading, setSepLoading] = useState(false);
  const [sepToml, setSepToml] = useState<AnchorTomlDiscoveryResult | null>(
    null
  );

  const targetAccount =
    smartAccountId || "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";
  const availableUsdcStroops = snapshot?.usdcBalanceStroops ?? 0n;
  const availableUsdcLabel = formatStroopsToUsdc(availableUsdcStroops, 2);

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

  // Fetch live USDC service fee quote when "Pay network fee in USDC" is active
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
            "Unable to load the USDC fee quote right now. You can switch off the USDC fee toggle to send with free sponsored fees."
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
      const validNext =
        /^\d+(?:\.\d{1,6})?$/.test(trimmed) && Number(trimmed) > 0;
      setQuoteLoading(useFeeForwarder && validNext);
    },
    [useFeeForwarder]
  );

  const handleQuickAmountSelect = useCallback(
    (preset: "1" | "5" | "10" | "max") => {
      if (preset !== "max") {
        handleRouterAmountChange(preset);
        return;
      }
      if (availableUsdcStroops <= 0n) {
        handleRouterAmountChange("0");
        return;
      }
      if (!useFeeForwarder) {
        const wholeCents = (availableUsdcStroops / 100_000n) * 100_000n;
        handleRouterAmountChange(formatStroopsDecimal(wholeCents, 2));
        return;
      }
      if (availableUsdcStroops <= DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS) {
        handleRouterAmountChange("0");
        return;
      }
      const net = availableUsdcStroops - DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS;
      const maxBridgeRaw =
        (net * 10_000n) / (10_000n + DEFAULT_FEE_FORWARDER_BPS);
      const wholeCents = (maxBridgeRaw / 100_000n) * 100_000n;
      handleRouterAmountChange(formatStroopsDecimal(wholeCents, 2));
    },
    [availableUsdcStroops, useFeeForwarder, handleRouterAmountChange]
  );

  const displayedQuote = validQuoteAmount ? feeQuote : null;
  const displayedQuoteError = !validQuoteAmount
    ? "Enter a valid USDC amount greater than $0.00."
    : quoteError;

  const summaryAmounts = useMemo(() => {
    const transferStr = validQuoteAmount
      ? Number(validQuoteAmount).toFixed(2)
      : "0.00";
    if (!useFeeForwarder) {
      return {
        transfer: transferStr,
        feeLabel: "Free (Sponsored)",
        total: transferStr,
        serviceFeeShort: "$0.00",
      };
    }
    if (displayedQuote) {
      const feeStr = formatStroopsDecimal(BigInt(displayedQuote.feeStroops), 2);
      const totalStr = formatStroopsDecimal(
        BigInt(displayedQuote.totalUsdcStroops),
        2
      );
      return {
        transfer: formatStroopsDecimal(
          BigInt(displayedQuote.bridgeAmountStroops),
          2
        ),
        feeLabel: `$${feeStr}`,
        total: totalStr,
        serviceFeeShort: `$${feeStr}`,
      };
    }
    return {
      transfer: transferStr,
      feeLabel: "$0.25+",
      total: validQuoteAmount
        ? (Number(validQuoteAmount) + 0.25).toFixed(2)
        : "0.25",
      serviceFeeShort: "$0.25",
    };
  }, [validQuoteAmount, useFeeForwarder, displayedQuote]);

  const runInboxScanWithKeys = useCallback(
    async (spendPub: string, viewPriv: string) => {
      if (!spendPub.trim() || !viewPriv.trim()) {
        setScanError("Generate a private receive link first to check incoming funds.");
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
          "Could not refresh your Private Inbox right now. Please try again."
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
        "Enter a valid Veloce private receive link (starts with st:base:)."
      );
      return;
    }
    try {
      setDerivedStealth(deriveStealthAddress(nextValue));
    } catch {
      setDerivedStealth(null);
      setStealthDeriveError(
        "Could not prepare a one-time Base Sepolia address from this link."
      );
    }
  }

  function ensureInboxBundleAndGenerate(fillRecipientField: boolean) {
    const bundle = generateStealthKeyBundle();
    setInboxMetaAddress(bundle.metaAddress);
    setInboxSpendPub(bundle.spendPubKey);
    setInboxSpendPriv(bundle.spendPrivKey);
    setInboxViewPriv(bundle.viewPrivKey);
    setRecoveredKeys({});
    setMatchedPayments([]);
    setScanError(null);

    if (fillRecipientField) {
      setRecipientMode("stealth");
      setStealthMetaInput(bundle.metaAddress);
      setStealthDeriveError(null);
      setDerivedStealth(deriveStealthAddress(bundle.metaAddress));
    }

    void runInboxScanWithKeys(bundle.spendPubKey, bundle.viewPrivKey);
  }

  function handleTestWithMyPrivateAddress() {
    if (inboxMetaAddress) {
      setRecipientMode("stealth");
      setStealthMetaInput(inboxMetaAddress);
      setStealthDeriveError(null);
      setDerivedStealth(deriveStealthAddress(inboxMetaAddress));
      return;
    }
    ensureInboxBundleAndGenerate(true);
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
        "Could not unlock this private address. Verify that your backup keys match."
      );
    }
  }

  async function handleLookupAttestation() {
    setCctpError(null);
    setCctpAttestation(null);
    const domain = CCTP_SOURCE_CHAINS[cctpChain].domainId;
    if (!burnTxHash.trim()) {
      setCctpError(
        "Paste a source transfer hash to check its verification status."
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
                ? "Transfer Verification Ready"
                : "Pending Verification",
            detail:
              json.data.status === "complete"
                ? "Cross-chain verification is complete and ready for destination settlement."
                : "Cross-chain verification is still in progress.",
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

  const isSendingBridge = busyAction === "routerBridge";
  const showProgressTracker = Boolean(
    isSendingBridge ||
      lastBridgeBurnHash ||
      Object.keys(recoveredKeys).length > 0
  );
  const step1Done = isOwnerConnected;
  const step2Done = Boolean(lastBridgeBurnHash);
  const step3Done = cctpAttestation?.status === "complete";
  const step4Done = Object.keys(recoveredKeys).length > 0;
  const hasBridgeErrorBanner =
    banner?.tone === "error" ||
    banner?.title === "Bridge Outcome Unknown";

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={720}
          width="100%"
          paddingInline={4}
          paddingBlock={10}
          gap={6}
          className="mx-auto min-w-0 sm:px-6"
        >
          {/* Compact Page Header */}
          <VStack align="center" gap={2} width="100%" className="text-center">
            <Badge
              variant="neutral"
              label="Cross-Chain Transfers"
              icon={<Globe className="h-3.5 w-3.5 text-[#5E5CE6]" />}
            />
            <Heading
              level={1}
              className="pb-1 text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Send USDC{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                Privately
              </Text>
            </Heading>
            <Text size="sm" as="p" className="max-w-lg leading-relaxed text-[#475569]">
              Move USDC from Stellar to Base Sepolia with your passkey—no XLM required, with one-time private receive addresses built in.
            </Text>
          </VStack>

          {/* Centered Main Transfer & Private Inbox Card */}
          <Card
            padding={6}
            elevation="none"
            className="w-full rounded-3xl border border-[#E9E9EE] bg-white shadow-[0_12px_36px_-18px_rgba(17,17,19,0.12)]"
          >
            <MotionVStack
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              gap={5}
              width="100%"
            >
              {/* Two-Tab Switcher */}
              <Grid
                columns={{ minWidth: 160, max: 2 }}
                width="100%"
                gap={2}
                className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA] p-1.5"
              >
                <Button
                  variant={activeTab === "send" ? "primary" : "ghost"}
                  size="sm"
                  label="Send Money"
                  icon={<Send className="h-3.5 w-3.5" />}
                  onClick={() => setActiveTab("send")}
                  width="100%"
                />
                <Button
                  variant={activeTab === "inbox" ? "primary" : "ghost"}
                  size="sm"
                  label={
                    matchedPayments.length > 0
                      ? `Private Inbox (${matchedPayments.length})`
                      : "Private Inbox"
                  }
                  icon={<Inbox className="h-3.5 w-3.5" />}
                  onClick={() => setActiveTab("inbox")}
                  width="100%"
                />
              </Grid>

              {activeTab === "send" ? (
                <VStack gap={5} width="100%">
                  {/* Route Summary Pill */}
                  <HStack
                    align="center"
                    justify="between"
                    wrap="wrap"
                    gap={2}
                    width="100%"
                    className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA] px-4 py-2.5"
                  >
                    <HStack align="center" gap={2}>
                      <Text size="xsm" weight="medium" className="text-[#111113]">
                        From: Stellar
                      </Text>
                      <ArrowRight className="h-3.5 w-3.5 text-[#475569]" />
                      <Text size="xsm" weight="medium" className="text-[#111113]">
                        To: Base Sepolia
                      </Text>
                    </HStack>
                    <Badge
                      variant="green"
                      label="No XLM Needed ($0.00 Gas)"
                      icon={<Fuel className="h-3 w-3" />}
                    />
                  </HStack>

                  {/* Clean Amount Box + Balance + Quick-Amount Pills */}
                  <Card
                    padding={4}
                    variant="muted"
                    className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                  >
                    <VStack gap={3} width="100%">
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={2}
                        width="100%"
                      >
                        <Text size="xsm" weight="medium" className="text-[#475569]">
                          Amount to Send
                        </Text>
                        <Text
                          size="xsm"
                          weight="semibold"
                          className="tabular-nums text-[#111113]"
                        >
                          Available: ${availableUsdcLabel} USDC
                        </Text>
                      </HStack>

                      <HStack
                        align="center"
                        gap={2}
                        width="100%"
                        className="rounded-xl border border-[#E9E9EE] bg-white px-3.5 py-2.5"
                      >
                        <Text
                          size="lg"
                          weight="semibold"
                          className="text-2xl text-[#475569]"
                        >
                          $
                        </Text>
                        <VStack className="min-w-0 flex-1">
                          <TextInput
                            label="Amount in USDC"
                            isLabelHidden
                            value={routerAmount}
                            onChange={handleRouterAmountChange}
                            placeholder="0.00"
                            inputMode="decimal"
                            width="100%"
                          />
                        </VStack>
                        <Badge variant="neutral" label="USDC" />
                      </HStack>

                      <HStack align="center" gap={2} wrap="wrap">
                        {(
                          [
                            { id: "1", label: "$1" },
                            { id: "5", label: "$5" },
                            { id: "10", label: "$10" },
                            { id: "max", label: "Max" },
                          ] as const
                        ).map((preset) => (
                          <Button
                            key={preset.id}
                            variant="secondary"
                            size="sm"
                            label={preset.label}
                            onClick={() => handleQuickAmountSelect(preset.id)}
                          />
                        ))}
                      </HStack>
                    </VStack>
                  </Card>

                  {/* Human-Friendly Recipient Selector */}
                  <VStack gap={3} width="100%">
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      width="100%"
                    >
                      <Text size="xsm" weight="semibold" className="text-[#111113]">
                        Recipient
                      </Text>
                      <Button
                        variant="ghost"
                        size="sm"
                        label="Test with My Private Address"
                        icon={<Sparkles className="h-3.5 w-3.5 text-[#5E5CE6]" />}
                        onClick={handleTestWithMyPrivateAddress}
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
                          variant={
                            recipientMode === "stealth" ? "primary" : "secondary"
                          }
                          size="sm"
                          label="Private Address (Recommended)"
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
                          variant={
                            recipientMode === "direct" ? "primary" : "secondary"
                          }
                          size="sm"
                          label="Standard Wallet (0x...)"
                          onClick={() => setRecipientMode("direct")}
                          width="100%"
                        />
                      </VStack>
                    </Grid>

                    {recipientMode === "stealth" ? (
                      <VStack gap={2} width="100%">
                        <TextInput
                          label="Recipient Private Address Link (st:base:...)"
                          value={stealthMetaInput}
                          onChange={handleStealthMetaChange}
                          placeholder="Paste recipient's st:base:... link or click 'Test with My Private Address' above"
                          inputMode="text"
                          width="100%"
                        />
                        {!stealthMetaInput.trim() ? (
                          <Text size="xsm" className="text-[#475569]">
                            Enter a Veloce private receive link (starts with st:base:...) or click Test with My Private Address above to auto-fill one.
                          </Text>
                        ) : stealthDeriveError ? (
                          <Banner status="warning" title={stealthDeriveError} />
                        ) : derivedStealth ? (
                          <Text size="xsm" className="text-emerald-700">
                            Valid private receive link detected—one-time Base Sepolia destination ready below.
                          </Text>
                        ) : null}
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
                                <Badge
                                  variant="green"
                                  label="One-time private destination ready"
                                  icon={<CheckCircle2 className="h-3 w-3" />}
                                />
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  label={
                                    copiedField === "derived-addr"
                                      ? "Copied"
                                      : "Copy Address"
                                  }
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
                              <Text
                                size="xsm"
                                className="break-all font-mono text-[#475569] tabular-nums"
                              >
                                {derivedStealth.stealthAddress}
                              </Text>
                            </VStack>
                          </Card>
                        )}
                      </VStack>
                    ) : (
                      <TextInput
                        label="Destination Wallet Address (Base Sepolia)"
                        value={routerRecipient}
                        onChange={setRouterRecipient}
                        placeholder="0x…"
                        inputMode="text"
                        width="100%"
                      />
                    )}
                  </VStack>

                  {/* Simple Network Fee Option */}
                  <Card
                    padding={4}
                    variant="muted"
                    className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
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
                            Pay network fee in USDC ({summaryAmounts.serviceFeeShort})
                          </Text>
                          <Text size="xsm" className="text-[#475569]">
                            {useFeeForwarder
                              ? "Fee is deducted automatically from your USDC balance—zero XLM needed."
                              : "Network fee is sponsored for free while you keep your full USDC transfer amount."}
                          </Text>
                        </VStack>
                        <VStack
                          className={useFeeForwarder ? "veloce-indigo" : ""}
                        >
                          <Button
                            variant={useFeeForwarder ? "primary" : "secondary"}
                            size="sm"
                            label={useFeeForwarder ? "USDC Fee On" : "Free Sponsored"}
                            onClick={() =>
                              handleSelectBridgeMode(!useFeeForwarder)
                            }
                          />
                        </VStack>
                      </HStack>

                      <VStack gap={2} className="border-t border-[#E9E9EE] pt-3">
                        {useFeeForwarder && quoteLoading && validQuoteAmount && (
                          <Text size="xsm" className="text-[#475569]">
                            Refreshing fee summary…
                          </Text>
                        )}
                        {useFeeForwarder && displayedQuoteError && (
                          <Text size="xsm" className="text-rose-600">
                            {displayedQuoteError}
                          </Text>
                        )}
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                        >
                          <Text size="xsm" className="tabular-nums text-[#475569]">
                            Transfer:{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              ${summaryAmounts.transfer}
                            </Text>{" "}
                            •{" "}
                            {useFeeForwarder ? "Service Fee: " : "Network Fee: "}
                            <Text weight="semibold" className="text-[#111113]">
                              {summaryAmounts.feeLabel}
                            </Text>{" "}
                            • Total:{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              ${summaryAmounts.total} USDC
                            </Text>
                          </Text>
                          <Badge variant="green" label="$0.00 XLM" />
                        </HStack>

                        {useFeeForwarder &&
                          displayedQuote?.feeForwarderConfigured === false && (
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
                                USDC fee collection is in preview on this network. Turn off the USDC fee option to send right away for free.
                              </Text>
                              <Button
                                variant="secondary"
                                size="sm"
                                label="Use Free Sponsored Fee"
                                onClick={() => handleSelectBridgeMode(false)}
                              />
                            </HStack>
                          )}
                      </VStack>
                    </VStack>
                  </Card>

                  {/* Collapsed Advanced Options (Closed by Default) */}
                  <VStack
                    width="100%"
                    className="overflow-hidden rounded-xl border border-[#E9E9EE] bg-[#F8F9FA]"
                  >
                    <button
                      type="button"
                      suppressHydrationWarning
                      aria-expanded={showAdvancedOptions}
                      onClick={() => setShowAdvancedOptions((prev) => !prev)}
                      className="flex w-full items-center justify-between px-4 py-2.5 text-left transition hover:bg-white/70"
                    >
                      <Text size="xsm" weight="medium" className="text-[#475569]">
                        Advanced Options
                      </Text>
                      <ChevronDown
                        className={`h-4 w-4 text-[#475569] transition-transform ${
                          showAdvancedOptions ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {showAdvancedOptions && (
                      <VStack
                        gap={2}
                        padding={4}
                        className="border-t border-[#E9E9EE] bg-white"
                      >
                        <TextInput
                          label="Max Cross-Chain Settlement Fee (USDC)"
                          value={routerMaxFee}
                          onChange={setRouterMaxFee}
                          inputMode="decimal"
                          width="100%"
                        />
                        <Text size="xsm" className="text-[#475569]">
                          Caps the maximum cross-chain relay fee accepted when finalizing the transfer on Base Sepolia.
                        </Text>
                      </VStack>
                    )}
                  </VStack>

                  {/* Primary Action CTA */}
                  {isOwnerConnected ? (
                    <Button
                      variant="primary"
                      label={
                        isSendingBridge
                          ? "Confirm with Passkey..."
                          : "Send USDC"
                      }
                      isLoading={isSendingBridge}
                      isDisabled={
                        isSendingBridge ||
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
                      variant="primary"
                      label="Connect Passkey Wallet"
                      onClick={() => openModal("passkey")}
                      width="100%"
                    />
                  )}

                  {hasBridgeErrorBanner && (
                    <Button
                      variant="secondary"
                      label="Clear Stuck Transfer"
                      onClick={clearFailedBridgeIntentAction}
                      width="100%"
                    />
                  )}

                  {/* Contextual 4-Step Progress Tracker (Shown When Active or Completed) */}
                  {showProgressTracker && (
                    <Card
                      padding={4}
                      variant="muted"
                      className="rounded-2xl border border-indigo-100 bg-[#F4F3F8]"
                    >
                      <VStack gap={3} width="100%">
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                          width="100%"
                        >
                          <Text
                            size="xsm"
                            weight="semibold"
                            className="text-[#111113]"
                          >
                            {lastBridgeBurnHash
                              ? "Transfer Progress"
                              : "Sending USDC..."}
                          </Text>
                          {lastBridgeBurnHash && (
                            <a
                              href={stellarExpertTxUrl(lastBridgeBurnHash)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] underline"
                            >
                              <Text as="span" type="inherit">
                                View Receipt
                              </Text>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </HStack>

                        <Grid
                          columns={{ minWidth: 120, max: 4 }}
                          width="100%"
                          gap={2}
                        >
                          {[
                            { label: "1. Passkey Approved", active: step1Done },
                            { label: "2. Sent from Stellar", active: step2Done },
                            { label: "3. Transfer Verified", active: step3Done },
                            { label: "4. Ready to Claim", active: step4Done },
                          ].map((step) => (
                            <Card
                              key={step.label}
                              padding={2}
                              variant="muted"
                              className={
                                step.active
                                  ? "min-w-0 border-indigo-200 bg-white"
                                  : "min-w-0 border-[#E9E9EE] bg-white/60"
                              }
                            >
                              <HStack align="center" gap={1.5}>
                                <CheckCircle2
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    step.active
                                      ? "text-[#5E5CE6]"
                                      : "text-neutral-300"
                                  }`}
                                />
                                <Text
                                  size="xsm"
                                  weight={step.active ? "semibold" : "normal"}
                                  className={
                                    step.active
                                      ? "text-[#111113]"
                                      : "text-[#475569]"
                                  }
                                >
                                  {step.label}
                                </Text>
                              </HStack>
                            </Card>
                          ))}
                        </Grid>

                        {lastBridgeBurnHash && (
                          <Text size="xsm" className="text-[#475569]">
                            Receipt {shortAddress(lastBridgeBurnHash, 6, 6)}. Switch to{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              Private Inbox
                            </Text>{" "}
                            when sending to a private link to unlock funds locally.
                          </Text>
                        )}
                      </VStack>
                    </Card>
                  )}
                </VStack>
              ) : (
                <VStack gap={5} width="100%">
                  {/* Your Private Receive Link */}
                  <Card
                    padding={4}
                    variant="muted"
                    className="rounded-2xl border border-indigo-100 bg-[#F4F3F8]"
                  >
                    <VStack gap={3} width="100%">
                      <VStack gap={1}>
                        <Text
                          size="sm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          Your Private Receive Address
                        </Text>
                        <Text size="xsm" className="leading-relaxed text-[#475569]">
                          Share this link to receive USDC privately—each payment lands in a fresh one-time address only you can unlock.
                        </Text>
                      </VStack>

                      {inboxMetaAddress ? (
                        <Card
                          padding={3}
                          className="rounded-xl border border-[#E9E9EE] bg-white"
                        >
                          <Text
                            size="xsm"
                            className="break-all font-mono text-[#111113]"
                          >
                            {inboxMetaAddress}
                          </Text>
                        </Card>
                      ) : (
                        <Card
                          padding={3}
                          className="rounded-xl border border-dashed border-[#C9C9CC] bg-white/80"
                        >
                          <Text size="xsm" className="text-[#475569]">
                            No private receive link generated in this browser yet. Click{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              Generate New Link
                            </Text>{" "}
                            to create one.
                          </Text>
                        </Card>
                      )}

                      <Grid
                        columns={{ minWidth: 160, max: 2 }}
                        width="100%"
                        gap={2}
                      >
                        <Button
                          variant="secondary"
                          size="sm"
                          label={copiedField === "meta" ? "Copied" : "Copy Link"}
                          isDisabled={!inboxMetaAddress}
                          icon={
                            copiedField === "meta" ? (
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                          onClick={() =>
                            handleCopyValue("meta", inboxMetaAddress)
                          }
                          width="100%"
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          label="Generate New Link"
                          icon={<KeyRound className="h-3.5 w-3.5" />}
                          onClick={() => ensureInboxBundleAndGenerate(false)}
                          width="100%"
                        />
                      </Grid>
                    </VStack>
                  </Card>

                  {/* Incoming Transfers List */}
                  <VStack gap={3} width="100%">
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      width="100%"
                    >
                      <VStack gap={0.5}>
                        <Text
                          size="sm"
                          weight="semibold"
                          className="text-[#111113]"
                        >
                          Incoming Transfers
                        </Text>
                        <Text size="xsm" className="text-[#475569]">
                          {scanLoading
                            ? "Checking automatically for incoming private payments..."
                            : totalAnnouncementsCount !== null
                              ? `Checked ${totalAnnouncementsCount} recent transfers automatically.`
                              : "Checks run automatically on your device."}
                        </Text>
                      </VStack>
                      <Button
                        variant="secondary"
                        size="sm"
                        label="Refresh Inbox"
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        isLoading={scanLoading}
                        onClick={() =>
                          void runInboxScanWithKeys(inboxSpendPub, inboxViewPriv)
                        }
                      />
                    </HStack>

                    {scanError && <Banner status="warning" title={scanError} />}

                    {matchedPayments.length === 0 ? (
                      <Card
                        padding={5}
                        variant="muted"
                        className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                      >
                        <VStack align="center" gap={1.5} className="text-center">
                          <Text
                            size="sm"
                            weight="medium"
                            className="text-[#111113]"
                          >
                            No incoming private transfers yet
                          </Text>
                          <Text size="xsm" className="text-[#475569]">
                            Send a payment using{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              Test with My Private Address
                            </Text>{" "}
                            on the Send Money tab and it will appear here automatically.
                          </Text>
                        </VStack>
                      </Card>
                    ) : (
                      <VStack gap={3} width="100%">
                        {matchedPayments.map((match) => {
                          const recovered =
                            recoveredKeys[match.announcement.id];
                          return (
                            <Card
                              key={match.announcement.id}
                              padding={4}
                              className="rounded-2xl border border-indigo-100 bg-white"
                            >
                              <VStack gap={3} width="100%">
                                <HStack
                                  align="center"
                                  justify="between"
                                  wrap="wrap"
                                  gap={2}
                                >
                                  <Text
                                    size="lg"
                                    weight="semibold"
                                    className="tabular-nums text-[#111113]"
                                  >
                                    {Number(match.announcement.amountUsdc).toFixed(2)}{" "}
                                    USDC
                                  </Text>
                                  <Badge
                                    variant="green"
                                    label="Ready to Claim"
                                    icon={<CheckCircle2 className="h-3 w-3" />}
                                  />
                                </HStack>

                                <HStack align="center" justify="between" gap={2}>
                                  <VStack gap={0.5} className="min-w-0 flex-1">
                                    <Text size="xsm" className="text-[#475569]">
                                      One-Time Destination Address
                                    </Text>
                                    <Text
                                      size="xsm"
                                      className="break-all font-mono text-[#111113]"
                                    >
                                      {match.stealthAddress}
                                    </Text>
                                  </VStack>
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

                                {!recovered ? (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    label="Unlock & Claim Funds"
                                    icon={<Lock className="h-3.5 w-3.5" />}
                                    isDisabled={!inboxSpendPriv.trim()}
                                    onClick={() =>
                                      handleRecoverStealthKeyLocally(match)
                                    }
                                    width="100%"
                                  />
                                ) : (
                                  <VStack
                                    gap={2}
                                    className="rounded-xl border border-[#E9E9EE] bg-[#F8F9FA] p-3"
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
                                        Claim Key Unlocked Locally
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
                                                ...prev[match.announcement.id],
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
                                        : "•••••••••••••••••••••••••••••••• (unlocked on-device)"}
                                    </Text>
                                    <Text size="xsm" className="leading-relaxed text-[#475569]">
                                      How to claim: Copy this one-time private key and import it into MetaMask or any Base Sepolia wallet (Import Account → Private Key) to access your USDC once Circle verification completes.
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

                  {/* Collapsed Backup & Key Management Drawer (Closed by Default) */}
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
                          Backup &amp; Key Management
                        </Text>
                        {inboxSpendPub && (
                          <Badge variant="neutral" label="Saved On-Device" />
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
                        <Text size="xsm" className="text-[#475569]">
                          These keys stay strictly in your browser to scan for incoming private transfers and unlock one-time destination funds.
                        </Text>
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
                </VStack>
              )}
            </MotionVStack>
          </Card>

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
                <Text size="xsm" className="leading-relaxed text-[#475569]">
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

          {/* Collapsed Network & Developer Tools Accordion (Closed by Default) */}
          <VStack
            width="100%"
            className="overflow-hidden rounded-2xl border border-[#E9E9EE] bg-white"
          >
            <button
              type="button"
              suppressHydrationWarning
              aria-expanded={showDevTools}
              onClick={() => setShowDevTools((prev) => !prev)}
              className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-[#F8F9FA]"
            >
              <HStack align="center" gap={3}>
                <Wrench className="h-4 w-4 text-[#475569]" />
                <VStack gap={0}>
                  <Text size="sm" weight="medium" className="text-[#111113]">
                    Network &amp; Developer Tools
                  </Text>
                  <Text size="xsm" className="text-[#475569]">
                    Cross-chain transfer attestation lookup &amp; Stellar fiat anchor check
                  </Text>
                </VStack>
              </HStack>
              <ChevronDown
                className={`h-4 w-4 text-[#475569] transition-transform ${
                  showDevTools ? "rotate-180" : ""
                }`}
              />
            </button>

            {showDevTools && (
              <VStack
                gap={6}
                padding={5}
                className="border-t border-[#E9E9EE] bg-[#F8F9FA]"
              >
                <Grid
                  columns={{ minWidth: 260, max: 2 }}
                  width="100%"
                  gap={5}
                  align="stretch"
                >
                  {/* Cross-Chain Attestation Lookup */}
                  <Card padding={5} elevation="none" className="bg-white">
                    <VStack gap={4} justify="between" className="h-full">
                      <VStack gap={4} width="100%">
                        <HStack align="center" gap={3}>
                          <Globe className="h-4 w-4 text-[#5E5CE6]" />
                          <Heading
                            level={2}
                            className="text-base font-medium text-[#111113]"
                          >
                            Cross-Chain Attestation Lookup
                          </Heading>
                        </HStack>

                        <Grid
                          columns={{ minWidth: 120, max: 2 }}
                          width="100%"
                          gap={3}
                        >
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
                          placeholder="Paste transaction hash..."
                          width="100%"
                        />

                        <Button
                          variant="primary"
                          size="sm"
                          label="Check Transfer Status"
                          isLoading={cctpLoading}
                          onClick={() => void handleLookupAttestation()}
                          width="100%"
                        />

                        {cctpError && (
                          <Banner status="warning" title={cctpError} />
                        )}

                        {cctpAttestation && (
                          <Banner
                            status={
                              cctpAttestation.status === "complete"
                                ? "success"
                                : "info"
                            }
                            title={
                              cctpAttestation.status === "complete"
                                ? "Transfer Verification Ready"
                                : "Pending Verification"
                            }
                            description={
                              cctpAttestation.status === "complete"
                                ? "Verification is ready; destination settlement requires a verified Base Sepolia receipt."
                                : "Waiting for source chain finality and verification."
                            }
                          />
                        )}
                      </VStack>

                      {cctpPreview && (
                        <Text size="xsm" color="secondary">
                          Route: {cctpPreview.sourceChain.label} → Vault (~
                          {cctpPreview.sourceChain.estimatedFinalitySeconds}s)
                        </Text>
                      )}
                    </VStack>
                  </Card>

                  {/* Stellar Anchor Discovery */}
                  <Card padding={5} elevation="none" className="bg-white">
                    <VStack gap={4} justify="between" className="h-full">
                      <VStack gap={4} width="100%">
                        <HStack align="center" gap={3}>
                          <CreditCard className="h-4 w-4 text-[#5E5CE6]" />
                          <Heading
                            level={2}
                            className="text-base font-medium text-[#111113]"
                          >
                            Stellar Anchor Discovery
                          </Heading>
                        </HStack>

                        <Grid
                          columns={{ minWidth: 120, max: 2 }}
                          width="100%"
                          gap={3}
                        >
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
                          size="sm"
                          label="Check Partner Availability"
                          icon={<BadgeCheck className="h-4 w-4" />}
                          isLoading={sepLoading}
                          onClick={() => void handleCheckFiatPartner()}
                          width="100%"
                        />

                        {sepToml && (
                          <Card padding={3} variant="muted">
                            <HStack align="center" justify="between">
                              <Text size="xsm" weight="medium">
                                {sepToml.homeDomain}
                              </Text>
                              <Badge
                                variant={
                                  sepToml.reachable ? "success" : "warning"
                                }
                                label={
                                  sepToml.reachable
                                    ? "Partner Live"
                                    : "Unavailable"
                                }
                              />
                            </HStack>
                          </Card>
                        )}
                      </VStack>

                      {sepPreview && (
                        <Text size="xsm" className="text-[#475569]">
                          Preview Output:{" "}
                          <Text weight="semibold" className="text-[#111113]">
                            ~{sepPreview.amountUsdc} USDC
                          </Text>{" "}
                          (Sandbox Metadata)
                        </Text>
                      )}
                    </VStack>
                  </Card>
                </Grid>
              </VStack>
            )}
          </VStack>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

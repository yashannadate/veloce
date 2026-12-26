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
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Fuel,
  Globe,
  Inbox,
  KeyRound,
  RefreshCw,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2,
  STELLAR_TESTNET_CCTP_DOMAIN,
  encodeReceiveMessageCalldata,
  type BaseSepoliaDeliveryStatus,
  type CctpAttestationResult,
} from "@/lib/cctp";
import {
  DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS,
  DEFAULT_FEE_FORWARDER_BPS,
  formatStroopsDecimal,
  type SignedFeeQuote,
} from "@/lib/feeForwarder";
import {
  formatStroopsToUsdc,
  shortAddress,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";
import {
  deriveStealthAddress,
  deriveStealthPrivateKey,
  generateStealthKeyBundle,
  isValidStealthMetaAddress,
  scanStealthAnnouncements,
  type DerivedStealthPayment,
  type MatchedStealthPayment,
  type StealthAnnouncementRecord,
  type StealthKeyBundle,
} from "@/lib/stealth";

type PayQuoteResponse = SignedFeeQuote & {
  feeForwarderConfigured?: boolean;
};

type TransferTab = "send" | "inbox";

const RECIPIENT_STEALTH_MAP_KEY = "veloce:stealth-recipient-bundles:v1";
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

function parseUsdcStroopsClient(value: string): bigint | null {
  const cleaned = value.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) return null;
  const [wholePart, fracPart = ""] = cleaned.split(".");
  const stroops =
    BigInt(wholePart) * 10_000_000n + BigInt(fracPart.padEnd(7, "0"));
  return stroops > 0n ? stroops : null;
}

function readStealthBundleMap(): Record<string, StealthKeyBundle> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(RECIPIENT_STEALTH_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<StealthKeyBundle>>;
    const valid: Record<string, StealthKeyBundle> = {};
    for (const [addr, bundle] of Object.entries(parsed)) {
      if (
        EVM_ADDRESS_REGEX.test(addr) &&
        bundle &&
        typeof bundle.metaAddress === "string" &&
        isValidStealthMetaAddress(bundle.metaAddress) &&
        typeof bundle.spendPubKey === "string" &&
        typeof bundle.viewPubKey === "string" &&
        typeof bundle.spendPrivKey === "string" &&
        typeof bundle.viewPrivKey === "string"
      ) {
        valid[addr.toLowerCase()] = bundle as StealthKeyBundle;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function getOrCreateStealthBundleForEvm(evmAddress: string): StealthKeyBundle {
  const normalized = evmAddress.trim().toLowerCase();
  const map = readStealthBundleMap();
  if (map[normalized]) {
    return map[normalized];
  }
  const bundle = generateStealthKeyBundle();
  if (typeof window !== "undefined") {
    map[normalized] = bundle;
    window.localStorage.setItem(RECIPIENT_STEALTH_MAP_KEY, JSON.stringify(map));
  }
  return bundle;
}

const MotionVStack = motion.create(VStack);

export default function SendAndReceivePage() {
  const {
    snapshot,
    setBanner,
    banner,
    latestCrossChainTx,
    routerBridgeAction,
    clearFailedBridgeIntentAction,
    resetBridgeModeStateAction,
    isOwnerConnected,
    busyAction,
    openModal,
  } = useVeloce();

  const [activeTab, setActiveTab] = useState<TransferTab>("send");

  // Send Money state - single standard 0x... recipient input + 1-toggle privacy switch
  const [routerAmount, setRouterAmount] = useState("1");
  const [routerRecipient, setRouterRecipient] = useState("");
  const [stealthEnabled, setStealthEnabled] = useState(true);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [routerMaxFee, setRouterMaxFee] = useState("0.01");

  const [useFeeForwarder, setUseFeeForwarder] = useState(false);
  const [feeQuote, setFeeQuote] = useState<PayQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Live 3-step cross-chain tracking
  const [lastBridgeBurnHash, setLastBridgeBurnHash] = useState<string | null>(
    null
  );
  const [lastBridgeRecipient, setLastBridgeRecipient] = useState<string | null>(
    null
  );
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [baseDelivery, setBaseDelivery] =
    useState<BaseSepoliaDeliveryStatus | null>(null);
  const [completingWalletMint, setCompletingWalletMint] = useState(false);
  const [manualMintTxHash, setManualMintTxHash] = useState<string | null>(null);

  // Receive Privately state (scan by Base Sepolia 0x... address)
  const [inboxWalletAddress, setInboxWalletAddress] = useState("");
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

  const availableUsdcStroops = snapshot?.usdcBalanceStroops ?? 0n;
  const availableUsdcLabel = formatStroopsToUsdc(availableUsdcStroops, 2);

  const trimmedRecipient = routerRecipient.trim();
  const isRecipientValid = EVM_ADDRESS_REGEX.test(trimmedRecipient);
  const isRecipientInvalid = trimmedRecipient.length > 0 && !isRecipientValid;

  const trimmedInboxAddress = inboxWalletAddress.trim();
  const isInboxAddressValid = EVM_ADDRESS_REGEX.test(trimmedInboxAddress);
  const isInboxAddressInvalid =
    trimmedInboxAddress.length > 0 && !isInboxAddressValid;

  // Resolve client-side bundle for Receive Privately tab when a valid 0x... address is entered
  const activeInboxBundle = useMemo<StealthKeyBundle | null>(() => {
    if (!isInboxAddressValid) return null;
    const existing = readStealthBundleMap()[trimmedInboxAddress.toLowerCase()];
    return existing ?? null;
  }, [isInboxAddressValid, trimmedInboxAddress]);

  const validQuoteAmount = useMemo(() => {
    const trimmed = routerAmount.trim();
    return /^\d+(?:\.\d{1,6})?$/.test(trimmed) && Number(trimmed) > 0
      ? trimmed
      : null;
  }, [routerAmount]);

  const scanStealthForWallet = useCallback(async (walletAddr: string) => {
    if (!EVM_ADDRESS_REGEX.test(walletAddr.trim())) {
      setMatchedPayments([]);
      return;
    }
    const existingBundle =
      readStealthBundleMap()[walletAddr.trim().toLowerCase()];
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
        throw new Error("Unable to scan incoming private payments.");
      }
      const list = json.data.announcements ?? [];
      setTotalAnnouncementsCount(list.length);
      if (!existingBundle) {
        setMatchedPayments([]);
        return;
      }
      const matches = scanStealthAnnouncements({
        announcements: list,
        spendPubKey: existingBundle.spendPubKey,
        viewPrivKey: existingBundle.viewPrivKey,
      });
      setMatchedPayments(matches);
    } catch {
      setScanError(
        "Could not scan incoming stealth payments right now. Please try again."
      );
    } finally {
      setScanLoading(false);
    }
  }, []);

  // Auto-populate tracking from persisted cross-chain receipt
  useEffect(() => {
    if (!latestCrossChainTx) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setLastBridgeBurnHash((prev) => prev || latestCrossChainTx.txHash);
      setLastBridgeRecipient((prev) =>
        prev || latestCrossChainTx.recipientEvmAddress || null
      );
    });
    return () => {
      active = false;
    };
  }, [latestCrossChainTx]);

  // Auto-scan Receive Privately whenever a valid 0x... address is entered
  useEffect(() => {
    if (!isInboxAddressValid) return;
    const timer = setTimeout(() => {
      void scanStealthForWallet(trimmedInboxAddress);
    }, 180);
    return () => clearTimeout(timer);
  }, [isInboxAddressValid, trimmedInboxAddress, scanStealthForWallet]);

  // Poll Circle Iris V2 (domain 27) & Base Sepolia delivery once Stellar burn confirms
  useEffect(() => {
    if (!lastBridgeBurnHash) return;
    let active = true;
    const recipient = lastBridgeRecipient;

    const pollStatus = async () => {
      try {
        const irisRes = await fetch(
          `/api/veloce/session?action=cctp&domain=${STELLAR_TESTNET_CCTP_DOMAIN}&txHash=${encodeURIComponent(
            lastBridgeBurnHash
          )}`,
          { cache: "no-store" }
        );
        const irisJson = (await irisRes.json()) as {
          success?: boolean;
          data?: CctpAttestationResult;
        };
        if (active && irisRes.ok && irisJson.success && irisJson.data) {
          setCctpAttestation(irisJson.data);
        }
      } catch {
        // Retry automatically on next poll tick.
      }

      if (recipient && EVM_ADDRESS_REGEX.test(recipient)) {
        try {
          const baseRes = await fetch(
            `/api/veloce/session?action=base-sepolia-delivery&recipient=${encodeURIComponent(
              recipient
            )}`,
            { cache: "no-store" }
          );
          const baseJson = (await baseRes.json()) as {
            success?: boolean;
            data?: BaseSepoliaDeliveryStatus;
          };
          if (active && baseRes.ok && baseJson.success && baseJson.data) {
            setBaseDelivery(baseJson.data);
          }
        } catch {
          // Non-fatal Base Sepolia RPC poll retry.
        }
      }
    };

    void pollStatus();
    const intervalId = window.setInterval(() => {
      if (cctpAttestation?.status === "complete" && baseDelivery?.delivered) {
        return;
      }
      void pollStatus();
    }, 4500);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [
    lastBridgeBurnHash,
    lastBridgeRecipient,
    cctpAttestation?.status,
    baseDelivery?.delivered,
  ]);

  // Fetch live USDC service fee quote when FeeForwarder mode is enabled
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
            "Unable to load the USDC fee quote right now. Enable Sponsored Gasless ($0.00) to send immediately."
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
      const net =
        availableUsdcStroops - DEFAULT_FEE_FORWARDER_BASE_FEE_STROOPS;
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
        feeLabel: "Sponsored ($0.00)",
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

  function handleCopyValue(fieldKey: string, value: string) {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedField(fieldKey);
      setBanner({
        tone: "success",
        title: "Copied to Clipboard",
        detail: "Ready to paste.",
      });
      setTimeout(() => {
        setCopiedField((curr) => (curr === fieldKey ? null : curr));
      }, 1500);
    });
  }

  async function handleConnectBrowserEvmAddress() {
    const ethereum = (
      window as unknown as {
        ethereum?: {
          request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
        };
      }
    ).ethereum;

    if (!ethereum) {
      setBanner({
        tone: "info",
        title: "No Browser Wallet Detected",
        detail:
          "Paste your Base Sepolia 0x... wallet address manually to scan for incoming private transfers.",
      });
      return;
    }

    try {
      const accounts = (await ethereum.request({
        method: "eth_requestAccounts",
      })) as string[];
      if (accounts?.[0] && EVM_ADDRESS_REGEX.test(accounts[0])) {
        setInboxWalletAddress(accounts[0]);
      }
    } catch {
      setBanner({
        tone: "error",
        title: "Wallet Request Cancelled",
        detail: "Paste your Base Sepolia 0x... address below to check your inbox.",
      });
    }
  }

  async function handleInitiateOutboundBridge() {
    if (!isRecipientValid) return;

    let derived: DerivedStealthPayment | null = null;
    if (stealthEnabled) {
      const bundle = getOrCreateStealthBundleForEvm(trimmedRecipient);
      derived = deriveStealthAddress(bundle.metaAddress);
    }

    const effectiveRecipient = derived ? derived.stealthAddress : trimmedRecipient;

    setCctpAttestation(null);
    setBaseDelivery(null);
    setManualMintTxHash(null);

    const confirmedHash = await routerBridgeAction({
      amountUsdc: routerAmount,
      recipientEvmAddress: effectiveRecipient,
      maxCctpFeeUsdc: routerMaxFee,
      useFeeForwarder,
      quote: useFeeForwarder ? displayedQuote ?? undefined : undefined,
      stealthAnnouncement: derived
        ? {
            ephemeralPubKey: derived.ephemeralPubKey,
            viewTag: derived.viewTag,
            stealthAddress: derived.stealthAddress,
          }
        : undefined,
    });

    if (confirmedHash) {
      setLastBridgeBurnHash(confirmedHash);
      setLastBridgeRecipient(effectiveRecipient);
      if (stealthEnabled) {
        setInboxWalletAddress(trimmedRecipient);
        setTimeout(() => {
          void scanStealthForWallet(trimmedRecipient);
        }, 350);
      }
    }
  }

  async function handleCompleteDeliveryInBrowserWallet() {
    if (
      !cctpAttestation?.message ||
      !cctpAttestation?.attestation ||
      cctpAttestation.attestation === "PENDING"
    ) {
      return;
    }
    const ethereum = (
      window as unknown as {
        ethereum?: {
          request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
        };
      }
    ).ethereum;

    if (!ethereum) {
      setBanner({
        tone: "info",
        title: "No Browser Wallet Detected",
        detail:
          "Circle attestation is ready. Open any Base Sepolia wallet or inspect BaseScan to finalize delivery.",
      });
      return;
    }

    setCompletingWalletMint(true);
    try {
      const accounts = (await ethereum.request({
        method: "eth_requestAccounts",
      })) as string[];
      if (!accounts?.[0]) {
        throw new Error(
          "Connect a Base Sepolia browser wallet to submit final mint delivery."
        );
      }
      try {
        await ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x14a34" }],
        });
      } catch {
        // Proceed with active Base Sepolia chain or prompt user.
      }
      const data = encodeReceiveMessageCalldata(
        cctpAttestation.message,
        cctpAttestation.attestation
      );
      const txHash = (await ethereum.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: accounts[0],
            to: BASE_SEPOLIA_MESSAGE_TRANSMITTER_V2,
            data,
          },
        ],
      })) as string;
      if (txHash) {
        setManualMintTxHash(txHash);
        setBanner({
          tone: "success",
          title: "Delivered to Base Sepolia",
          detail: "Circle CCTP mint transaction submitted to Base Sepolia.",
        });
      }
    } catch (err) {
      setBanner({
        tone: "error",
        title: "Delivery Cancelled",
        detail:
          err instanceof Error
            ? err.message
            : "Could not submit Base Sepolia delivery transaction.",
      });
    } finally {
      setCompletingWalletMint(false);
    }
  }

  function handleClaimStealthPaymentLocally(match: MatchedStealthPayment) {
    if (!activeInboxBundle) {
      setScanError(
        "No matching device key found for this wallet address in this browser."
      );
      return;
    }
    setScanError(null);
    try {
      const recovered = deriveStealthPrivateKey({
        ephemeralPubKey: match.announcement.ephemeralPubKey,
        spendPrivKey: activeInboxBundle.spendPrivKey,
        viewPrivKey: activeInboxBundle.viewPrivKey,
        expectedStealthAddress: match.stealthAddress,
      });
      setRecoveredKeys((prev) => ({
        ...prev,
        [match.announcement.id]: { ...recovered, revealed: false },
      }));
      setBanner({
        tone: "success",
        title: "Private Payment Unlocked",
        detail: `${Number(match.announcement.amountUsdc).toFixed(
          2
        )} USDC claim key unlocked locally on your device.`,
      });
    } catch {
      setScanError(
        "Could not unlock this private address. Verify that your Privacy Key Backup matches."
      );
    }
  }

  const isSendingBridge = busyAction === "routerBridge";
  const trackedRecipient = lastBridgeRecipient || trimmedRecipient || null;
  const showProgressTracker = Boolean(isSendingBridge || lastBridgeBurnHash);

  const step1Done = Boolean(lastBridgeBurnHash);
  const step2Done = cctpAttestation?.status === "complete";
  const settledBaseTxHash = manualMintTxHash || baseDelivery?.mintTxHash || null;
  const step3Done = Boolean(settledBaseTxHash || baseDelivery?.delivered);

  const hasBridgeErrorBanner =
    banner?.tone === "error" || banner?.title === "Bridge Outcome Unknown";

  const parsedAmountStroops = parseUsdcStroopsClient(routerAmount);
  const isAmountInvalid =
    routerAmount.trim().length > 0 && parsedAmountStroops === null;
  const requiredTotalStroops =
    parsedAmountStroops !== null
      ? useFeeForwarder && displayedQuote
        ? BigInt(displayedQuote.totalUsdcStroops)
        : parsedAmountStroops
      : null;
  const exceedsAvailableBalance =
    requiredTotalStroops !== null &&
    snapshot !== null &&
    requiredTotalStroops > availableUsdcStroops;

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={720}
          width="100%"
          paddingInline={4}
          paddingBlock={8}
          gap={6}
          className="mx-auto min-w-0 max-w-full overflow-x-hidden sm:px-6 sm:py-10"
        >
          {/* Compact Page Header */}
          <VStack align="center" gap={2} width="100%" className="text-center">
            <Badge
              variant="neutral"
              label="Send & Receive"
              icon={<Globe className="h-3.5 w-3.5 text-[#5E5CE6]" />}
            />
            <Heading
              level={1}
              className="pb-1 text-2xl font-normal leading-[1.14] tracking-[-0.03em] text-[#111113] sm:text-4xl"
            >
              Send &amp;{" "}
              <Text as="span" type="inherit" className="text-neutral-400">
                Receive
              </Text>
            </Heading>
            <Text
              size="sm"
              as="p"
              className="max-w-lg leading-relaxed text-[#475569]"
            >
              Send USDC from Stellar directly to any Base Sepolia wallet - zero XLM required - with optional one-time stealth privacy.
            </Text>
          </VStack>

          {/* Centered Main Send & Receive Card */}
          <Card
            padding={4}
            elevation="none"
            className="w-full max-w-full rounded-3xl border border-[#E9E9EE] bg-white shadow-[0_12px_36px_-18px_rgba(17,17,19,0.12)] sm:p-6"
          >
            <MotionVStack
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              gap={5}
              width="100%"
            >
              {/* Clean 2-Tab Switcher */}
              <Grid
                columns={{ minWidth: 140, max: 2 }}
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
                      ? `Receive Privately (${matchedPayments.length})`
                      : "Receive Privately"
                  }
                  icon={<Inbox className="h-3.5 w-3.5" />}
                  onClick={() => setActiveTab("inbox")}
                  width="100%"
                />
              </Grid>

              {activeTab === "send" ? (
                <VStack gap={5} width="100%">
                  {/* Route Summary Strip */}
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
                        Stellar
                      </Text>
                      <ArrowRight className="h-3.5 w-3.5 text-[#475569]" />
                      <Text size="xsm" weight="medium" className="text-[#111113]">
                        Base Sepolia
                      </Text>
                    </HStack>
                    <Badge
                      variant="green"
                      label="$0.00 User XLM"
                      icon={<Fuel className="h-3 w-3" />}
                    />
                  </HStack>

                  {/* Amount Input + Quick-Select Pills */}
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
                          Spendable Wallet: ${availableUsdcLabel} USDC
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

                      {isAmountInvalid && (
                        <Text size="xsm" className="text-rose-600">
                          Enter a valid positive USDC amount.
                        </Text>
                      )}
                      {exceedsAvailableBalance && !isAmountInvalid && (
                        <Text size="xsm" className="text-rose-600">
                          Exceeds your Spendable Wallet USDC (${availableUsdcLabel}).
                        </Text>
                      )}
                    </VStack>
                  </Card>

                  {/* Single Standard 0x... Recipient Input + Private Stealth Delivery Toggle */}
                  <VStack gap={3} width="100%">
                    <TextInput
                      label="Recipient Wallet Address (Base Sepolia 0x...)"
                      value={routerRecipient}
                      onChange={setRouterRecipient}
                      placeholder="Enter any Base Sepolia 0x... wallet address"
                      inputMode="text"
                      width="100%"
                    />

                    {isRecipientInvalid && (
                      <Text size="xsm" className="text-rose-600">
                        Enter a valid 42-character Base Sepolia address starting with 0x.
                      </Text>
                    )}

                    <Card
                      padding={4}
                      variant="muted"
                      className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                    >
                      <Switch
                        label="Private Stealth Delivery (Recommended)"
                        description={
                          stealthEnabled
                            ? "Converts destination into a fresh one-time 0x stealth address so observers cannot link this payment to the recipient's main wallet."
                            : "Delivers USDC directly to the recipient's standard Base Sepolia 0x address in ~15-20s - no claiming or token import required."
                        }
                        value={stealthEnabled}
                        onChange={setStealthEnabled}
                        labelPosition="start"
                        labelSpacing="spread"
                        width="100%"
                      />
                    </Card>
                  </VStack>

                  {/* Clean Network Fee Toggle */}
                  <Card
                    padding={4}
                    variant="muted"
                    className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                  >
                    <VStack gap={3} width="100%">
                      <Switch
                        label={
                          !useFeeForwarder
                            ? "Sponsored Gasless ($0.00)"
                            : `Pay Fee in USDC (${summaryAmounts.serviceFeeShort})`
                        }
                        description={
                          !useFeeForwarder
                            ? "Free - Veloce sponsors network gas so 100% of your transfer amount is sent."
                            : "Turn on Sponsored Gasless for $0.00 fee, or pay network service fees in USDC with zero XLM."
                        }
                        value={!useFeeForwarder}
                        onChange={(isSponsored) =>
                          handleSelectBridgeMode(!isSponsored)
                        }
                        labelPosition="start"
                        labelSpacing="spread"
                        width="100%"
                      />

                      <VStack gap={2} className="border-t border-[#E9E9EE] pt-3">
                        {useFeeForwarder && quoteLoading && validQuoteAmount && (
                          <Text size="xsm" className="text-[#475569]">
                            Refreshing USDC fee breakdown...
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
                            Send:{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              ${summaryAmounts.transfer}
                            </Text>{" "}
                            · Fee:{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              {summaryAmounts.feeLabel}
                            </Text>{" "}
                            · Total:{" "}
                            <Text weight="semibold" className="text-[#111113]">
                              ${summaryAmounts.total} USDC
                            </Text>
                          </Text>
                          <Badge variant="green" label="Zero XLM" />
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
                                USDC fee collection is unavailable on this network. Switch to Sponsored Gasless ($0.00) to send immediately.
                              </Text>
                              <Button
                                variant="secondary"
                                size="sm"
                                label="Use Sponsored Gasless"
                                onClick={() => handleSelectBridgeMode(false)}
                              />
                            </HStack>
                          )}
                      </VStack>
                    </VStack>
                  </Card>

                  {/* Collapsed Max Settlement Fee Option */}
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
                        Transfer Settings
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
                          Caps the maximum cross-chain relay fee accepted when finalizing USDC delivery on Base Sepolia.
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
                        !isRecipientValid ||
                        parsedAmountStroops === null ||
                        exceedsAvailableBalance ||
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

                  {/* 3-Step Live Cross-Chain Tracker */}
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
                            {step3Done
                              ? "Base Sepolia Delivery Confirmed"
                              : step2Done
                                ? "Circle Attestation Complete"
                                : step1Done
                                  ? "Verifying on Circle & Base Sepolia..."
                                  : "Sending USDC from Stellar..."}
                          </Text>
                          <HStack align="center" gap={3} wrap="wrap">
                            {lastBridgeBurnHash && (
                              <a
                                href={stellarExpertTxUrl(lastBridgeBurnHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] underline"
                              >
                                <Text as="span" type="inherit">
                                  Stellar Receipt
                                </Text>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                            {trackedRecipient &&
                              EVM_ADDRESS_REGEX.test(trackedRecipient) && (
                                <a
                                  href={
                                    settledBaseTxHash
                                      ? `https://sepolia.basescan.org/tx/${settledBaseTxHash}`
                                      : `https://sepolia.basescan.org/address/${trackedRecipient}#tokentxns`
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] underline"
                                >
                                  <Text as="span" type="inherit">
                                    BaseScan ↗
                                  </Text>
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                          </HStack>
                        </HStack>

                        <Grid
                          columns={{ minWidth: 160, max: 3 }}
                          width="100%"
                          gap={2}
                        >
                          {[
                            {
                              label: "1. Confirmed on Stellar",
                              done: step1Done,
                              sub: step1Done
                                ? shortAddress(lastBridgeBurnHash ?? "", 4, 4)
                                : "Awaiting passkey",
                            },
                            {
                              label: "2. Circle Attestation",
                              done: step2Done,
                              sub: step2Done
                                ? "Signed by Iris V2"
                                : step1Done
                                  ? "Waiting (~15-20s)"
                                  : "Pending step 1",
                            },
                            {
                              label: trackedRecipient
                                ? `3. Base Sepolia ${shortAddress(trackedRecipient, 4, 4)}`
                                : "3. Delivered to Base Sepolia",
                              done: step3Done,
                              sub: step3Done
                                ? "Minted on Base Sepolia"
                                : step2Done
                                  ? "Ready to settle"
                                  : "Waiting for attestation",
                            },
                          ].map((step) => (
                            <Card
                              key={step.label}
                              padding={3}
                              variant="muted"
                              className={
                                step.done
                                  ? "min-w-0 border-emerald-200 bg-white"
                                  : "min-w-0 border-[#E9E9EE] bg-white/75"
                              }
                            >
                              <VStack gap={1}>
                                <HStack align="center" gap={1.5}>
                                  <CheckCircle2
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      step.done
                                        ? "text-emerald-600"
                                        : "text-neutral-300"
                                    }`}
                                  />
                                  <Text
                                    size="xsm"
                                    weight={step.done ? "semibold" : "normal"}
                                    className="text-[#111113]"
                                  >
                                    {step.label}
                                  </Text>
                                </HStack>
                                <Text size="2xs" className="text-[#475569]">
                                  {step.sub}
                                </Text>
                              </VStack>
                            </Card>
                          ))}
                        </Grid>

                        {step2Done && !step3Done && (
                          <HStack
                            align="center"
                            justify="between"
                            wrap="wrap"
                            gap={2}
                            width="100%"
                            className="rounded-xl border border-[#E9E9EE] bg-white p-3"
                          >
                            <Text size="xsm" className="min-w-0 flex-1 text-[#475569]">
                              Circle signed the attestation. Click below to complete delivery in your Base Sepolia browser wallet, or inspect status in Activity.
                            </Text>
                            <Button
                              variant="primary"
                              size="sm"
                              label={
                                completingWalletMint
                                  ? "Confirming..."
                                  : "Complete in Browser Wallet"
                              }
                              isLoading={completingWalletMint}
                              onClick={() =>
                                void handleCompleteDeliveryInBrowserWallet()
                              }
                            />
                          </HStack>
                        )}

                        <HStack align="center" justify="end" width="100%">
                          <NextLink
                            href="/activity"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                          >
                            <Text as="span" type="inherit">
                              Inspect status on Activity
                            </Text>
                            <ArrowRight className="h-3 w-3" />
                          </NextLink>
                        </HStack>
                      </VStack>
                    </Card>
                  )}
                </VStack>
              ) : (
                <VStack gap={5} width="100%">
                  {/* Receive Privately - Scan Any Base Sepolia 0x... Wallet Address */}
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
                          Check Incoming Stealth Payments
                        </Text>
                        <Text size="xsm" className="leading-relaxed text-[#475569]">
                          Enter your Base Sepolia 0x... wallet address to scan for private one-time payments derived for you and claim them in one tap.
                        </Text>
                      </VStack>

                      <TextInput
                        label="Your Wallet Address (Base Sepolia 0x...)"
                        value={inboxWalletAddress}
                        onChange={setInboxWalletAddress}
                        placeholder="Enter any Base Sepolia 0x... wallet address"
                        inputMode="text"
                        width="100%"
                      />

                      {isInboxAddressInvalid && (
                        <Text size="xsm" className="text-rose-600">
                          Enter a valid 42-character Base Sepolia address starting with 0x.
                        </Text>
                      )}

                      <Grid
                        columns={{ minWidth: 150, max: 2 }}
                        width="100%"
                        gap={2}
                      >
                        <Button
                          variant="primary"
                          size="sm"
                          label="Scan Stealth Payments"
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          isLoading={scanLoading}
                          isDisabled={!isInboxAddressValid}
                          onClick={() =>
                            void scanStealthForWallet(trimmedInboxAddress)
                          }
                          width="100%"
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Use Connected Browser Wallet"
                          icon={<Wallet className="h-3.5 w-3.5" />}
                          onClick={() => void handleConnectBrowserEvmAddress()}
                          width="100%"
                        />
                      </Grid>
                    </VStack>
                  </Card>

                  {/* Incoming Private Payments List */}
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
                          Incoming Private Payments
                        </Text>
                        <Text size="xsm" className="text-[#475569]">
                          {scanLoading
                            ? "Scanning automatically for incoming stealth payments..."
                            : isInboxAddressValid &&
                                totalAnnouncementsCount !== null
                              ? `Scanned ${totalAnnouncementsCount} announcements for ${shortAddress(trimmedInboxAddress, 6, 4)}.`
                              : "Enter your Base Sepolia 0x... address above to scan."}
                        </Text>
                      </VStack>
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
                            No incoming private payments found
                          </Text>
                          <Text size="xsm" className="text-[#475569]">
                            Send USDC to this Base Sepolia address with Private Stealth Delivery enabled, and incoming transfers will appear here ready to claim.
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
                                      One-Time Stealth Address
                                    </Text>
                                    <Text
                                      size="xsm"
                                      className="break-all font-mono text-[#111113]"
                                    >
                                      {match.stealthAddress}
                                    </Text>
                                  </VStack>
                                  <a
                                    href={`https://sepolia.basescan.org/address/${match.stealthAddress}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                                  >
                                    <Text as="span" type="inherit">
                                      BaseScan
                                    </Text>
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                </HStack>

                                {!recovered ? (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    label="Claim to My Wallet"
                                    icon={<Wallet className="h-3.5 w-3.5" />}
                                    isDisabled={!activeInboxBundle}
                                    onClick={() =>
                                      handleClaimStealthPaymentLocally(match)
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
                                              : "Copy Key"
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
                                    <Text
                                      size="xsm"
                                      className="leading-relaxed text-[#475569]"
                                    >
                                      Import this one-time private key into any Base Sepolia wallet (Import Account -&gt; Private Key) to sweep your funds.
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

                  {/* Subtle Collapsed Privacy Key Backup Accordion */}
                  {activeInboxBundle && (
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
                            Privacy Key Backup
                          </Text>
                          <Badge variant="neutral" label="Saved On-Device" />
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
                            These keys stay strictly in your browser for {shortAddress(trimmedInboxAddress, 6, 4)} to scan incoming stealth transfers and unlock one-time funds.
                          </Text>

                          <HStack align="end" gap={2} width="100%">
                            <VStack className="min-w-0 flex-1">
                              <TextInput
                                label="View Private Key (Local Only)"
                                value={activeInboxBundle.viewPrivKey}
                                onChange={() => {}}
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
                                handleCopyValue(
                                  "view-priv",
                                  activeInboxBundle.viewPrivKey
                                )
                              }
                            />
                          </HStack>

                          <HStack align="end" gap={2} width="100%">
                            <VStack className="min-w-0 flex-1">
                              <TextInput
                                label="Spend Private Key (Local Only)"
                                value={activeInboxBundle.spendPrivKey}
                                onChange={() => {}}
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
                                handleCopyValue(
                                  "spend-priv",
                                  activeInboxBundle.spendPrivKey
                                )
                              }
                            />
                          </HStack>
                        </VStack>
                      )}
                    </VStack>
                  )}
                </VStack>
              )}
            </MotionVStack>
          </Card>

          {/* Bottom Callout Strip to Spending Limits */}
          <HStack
            align="center"
            justify="between"
            wrap="wrap"
            gap={4}
            width="100%"
            className="rounded-2xl border border-indigo-100/80 bg-[#F4F3F8] p-4 sm:p-5"
          >
            <HStack align="center" gap={3} className="min-w-0">
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#5E5CE6]" />
              <Text size="sm" weight="medium" className="text-[#111113]">
                Protect your wallet with daily USDC spending limits.
              </Text>
            </HStack>
            <Button
              as={NextLink}
              href="/policy"
              variant="primary"
              size="sm"
              label="Spending Limits"
              endContent={<ArrowRight className="h-3.5 w-3.5" />}
            />
          </HStack>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

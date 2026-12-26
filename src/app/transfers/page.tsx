"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import NextLink from "next/link";
import { motion } from "framer-motion";
import { parseSignature, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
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
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Fuel,
  Globe,
  Inbox,
  RefreshCw,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  CCTP_SOURCE_CHAINS,
  STELLAR_TESTNET_CCTP_DOMAIN,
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
const CLAIMED_STEALTH_TX_MAP_KEY = "veloce:claimed-stealth-txs:v1";
const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const BASE_SEPOLIA_USDC_ADDRESS = CCTP_SOURCE_CHAINS["base-sepolia"]
  .usdcAddress as Address;

function parseUsdcStroopsClient(value: string): bigint | null {
  const cleaned = value.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(cleaned)) return null;
  const [wholePart, fracPart = ""] = cleaned.split(".");
  const stroops =
    BigInt(wholePart) * 10_000_000n + BigInt(fracPart.padEnd(7, "0"));
  return stroops > 0n ? stroops : null;
}

function parseEvmUsdcUnits(value: string): bigint | null {
  const cleaned = value.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) return null;
  const [wholePart, fracPart = ""] = cleaned.split(".");
  const units = BigInt(wholePart) * 1_000_000n + BigInt(fracPart.padEnd(6, "0"));
  return units > 0n ? units : null;
}

function randomBytes32Hex(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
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

function readClaimedTxMap(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CLAIMED_STEALTH_TX_MAP_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveClaimedTx(announcementId: string, txHash: string) {
  if (typeof window === "undefined") return;
  const map = readClaimedTxMap();
  map[announcementId] = txHash;
  window.localStorage.setItem(CLAIMED_STEALTH_TX_MAP_KEY, JSON.stringify(map));
}

async function signEip3009StealthClaim(params: {
  stealthPrivateKey: Hex;
  stealthAddress: Address;
  recipientAddress: Address;
  valueUnits: bigint;
}) {
  const stealthAccount = privateKeyToAccount(params.stealthPrivateKey);
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const nonce = randomBytes32Hex();

  const signature = await stealthAccount.signTypedData({
    domain: {
      name: "USDC",
      version: "2",
      chainId: 84532,
      verifyingContract: BASE_SEPOLIA_USDC_ADDRESS,
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: params.stealthAddress,
      to: params.recipientAddress,
      value: params.valueUnits,
      validAfter,
      validBefore,
      nonce,
    },
  });

  const sig = parseSignature(signature);
  return {
    validAfter,
    validBefore,
    nonce,
    v: Number(sig.v ?? sig.yParity + 27),
    r: sig.r,
    s: sig.s,
  };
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

  // Concise Receipt & Automatic Background Settlement state
  const [lastBridgeBurnHash, setLastBridgeBurnHash] = useState<string | null>(
    null
  );
  const [lastBridgeDisplayRecipient, setLastBridgeDisplayRecipient] = useState<
    string | null
  >(null);
  const [lastBridgeOnChainRecipient, setLastBridgeOnChainRecipient] = useState<
    string | null
  >(null);
  const [lastBridgeAmount, setLastBridgeAmount] = useState<string | null>(null);
  const [lastBridgeStealthMode, setLastBridgeStealthMode] =
    useState<boolean>(true);
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [baseDelivery, setBaseDelivery] =
    useState<BaseSepoliaDeliveryStatus | null>(null);
  const [autoSettlingBase, setAutoSettlingBase] = useState(false);
  const [autoSettledTxHash, setAutoSettledTxHash] = useState<string | null>(
    null
  );
  const [settleNotice, setSettleNotice] = useState<string | null>(null);
  const settledBurnHashRef = useRef<string | null>(null);

  // Receive Privately state (scan by Base Sepolia 0x... address + Claim to Wallet via server relayer)
  const [inboxWalletAddress, setInboxWalletAddress] = useState("");
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [matchedPayments, setMatchedPayments] = useState<
    MatchedStealthPayment[]
  >([]);
  const [totalAnnouncementsCount, setTotalAnnouncementsCount] = useState<
    number | null
  >(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimedTxHashes, setClaimedTxHashes] = useState<
    Record<string, string>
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
        throw new Error("Unable to scan incoming stealth payments.");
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

  // Hydrate latest send receipt & saved stealth claim receipts on load
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setClaimedTxHashes(readClaimedTxMap());
      if (latestCrossChainTx) {
        setLastBridgeBurnHash((prev) => prev || latestCrossChainTx.txHash);
        setLastBridgeOnChainRecipient(
          (prev) => prev || latestCrossChainTx.recipientEvmAddress || null
        );
        setLastBridgeDisplayRecipient(
          (prev) => prev || latestCrossChainTx.recipientEvmAddress || null
        );
        setLastBridgeAmount(
          (prev) => prev || latestCrossChainTx.amountUsdc || null
        );
      }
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

  // Automatically verify attestation + settle Base Sepolia behind the scenes once Stellar burn confirms
  useEffect(() => {
    if (!lastBridgeBurnHash) return;
    let active = true;
    const onChainRecipient = lastBridgeOnChainRecipient;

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

          if (
            irisJson.data.status === "complete" &&
            irisJson.data.message &&
            irisJson.data.attestation &&
            irisJson.data.attestation !== "PENDING" &&
            settledBurnHashRef.current !== lastBridgeBurnHash &&
            !baseDelivery?.delivered
          ) {
            settledBurnHashRef.current = lastBridgeBurnHash;
            setAutoSettlingBase(true);
            setSettleNotice(null);
            void fetch("/api/veloce/settle-base", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                message: irisJson.data.message,
                attestation: irisJson.data.attestation,
                recipient: onChainRecipient,
              }),
            })
              .then(async (settleRes) => {
                const settleJson = (await settleRes.json()) as {
                  ok?: boolean;
                  txHash?: string;
                  alreadySettled?: boolean;
                  reason?: string;
                };
                if (!active) return;
                if (settleJson.ok && settleJson.txHash) {
                  setAutoSettledTxHash(settleJson.txHash);
                  const sentFmt = Number(
                    lastBridgeAmount || routerAmount || "1"
                  ).toFixed(2);
                  setBanner({
                    tone: "success",
                    title: `Sent $${sentFmt} USDC to Base Sepolia!`,
                    detail: "Cross-chain transfer confirmed on Base Sepolia.",
                  });
                } else if (settleJson.ok && settleJson.alreadySettled) {
                  const sentFmt = Number(
                    lastBridgeAmount || routerAmount || "1"
                  ).toFixed(2);
                  setBanner({
                    tone: "success",
                    title: `Sent $${sentFmt} USDC to Base Sepolia!`,
                    detail:
                      settleJson.reason ||
                      "Transfer confirmed on Base Sepolia.",
                  });
                } else {
                  setSettleNotice(
                    settleJson.reason ||
                      "Base Sepolia auto-settlement relayer is unavailable; track progress on BaseScan."
                  );
                }
              })
              .catch(() => {
                if (!active) return;
                setSettleNotice(
                  "Base Sepolia auto-settlement relayer is temporarily unavailable; track progress on BaseScan."
                );
              })
              .finally(() => {
                if (active) setAutoSettlingBase(false);
              });
          }
        }
      } catch {
        // Retry automatically on next poll tick.
      }

      if (onChainRecipient && EVM_ADDRESS_REGEX.test(onChainRecipient)) {
        try {
          const baseRes = await fetch(
            `/api/veloce/session?action=base-sepolia-delivery&recipient=${encodeURIComponent(
              onChainRecipient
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
    lastBridgeOnChainRecipient,
    lastBridgeAmount,
    routerAmount,
    cctpAttestation?.status,
    baseDelivery?.delivered,
    setBanner,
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

  async function handleInitiateOutboundBridge() {
    if (!isRecipientValid) return;

    let derived: DerivedStealthPayment | null = null;
    if (stealthEnabled) {
      const bundle = getOrCreateStealthBundleForEvm(trimmedRecipient);
      derived = deriveStealthAddress(bundle.metaAddress);
    }

    const effectiveRecipient = derived ? derived.stealthAddress : trimmedRecipient;

    settledBurnHashRef.current = null;
    setCctpAttestation(null);
    setBaseDelivery(null);
    setAutoSettlingBase(false);
    setAutoSettledTxHash(null);
    setSettleNotice(null);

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
      const sentFmt = Number(routerAmount).toFixed(2);
      setLastBridgeBurnHash(confirmedHash);
      setLastBridgeOnChainRecipient(effectiveRecipient);
      setLastBridgeDisplayRecipient(trimmedRecipient);
      setLastBridgeAmount(sentFmt);
      setLastBridgeStealthMode(stealthEnabled);
      setBanner({
        tone: "success",
        title: `Sent $${sentFmt} USDC to Base Sepolia!`,
        detail: "Stellar transfer confirmed; Base Sepolia settlement updating now.",
        txHash: confirmedHash,
      });
      if (stealthEnabled) {
        setInboxWalletAddress(trimmedRecipient);
        setTimeout(() => {
          void scanStealthForWallet(trimmedRecipient);
        }, 350);
      }
    }
  }

  async function handleClaimStealthToWallet(match: MatchedStealthPayment) {
    if (!activeInboxBundle || !isInboxAddressValid) {
      setScanError("Enter your valid Base Sepolia 0x... wallet address first.");
      return;
    }

    const claimUnits = parseEvmUsdcUnits(match.announcement.amountUsdc);
    if (!claimUnits) {
      setScanError("Invalid USDC claim amount on this stealth announcement.");
      return;
    }

    setScanError(null);
    setClaimingId(match.announcement.id);
    try {
      const recovered = deriveStealthPrivateKey({
        ephemeralPubKey: match.announcement.ephemeralPubKey,
        spendPrivKey: activeInboxBundle.spendPrivKey,
        viewPrivKey: activeInboxBundle.viewPrivKey,
        expectedStealthAddress: match.stealthAddress,
      });

      const signedClaim = await signEip3009StealthClaim({
        stealthPrivateKey: recovered.stealthPrivateKey as Hex,
        stealthAddress: match.stealthAddress as Address,
        recipientAddress: trimmedInboxAddress as Address,
        valueUnits: claimUnits,
      });

      const res = await fetch("/api/veloce/claim-stealth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: match.stealthAddress,
          to: trimmedInboxAddress,
          value: claimUnits.toString(),
          validAfter: signedClaim.validAfter.toString(),
          validBefore: signedClaim.validBefore.toString(),
          nonce: signedClaim.nonce,
          v: signedClaim.v,
          r: signedClaim.r,
          s: signedClaim.s,
          burnTxHash: match.announcement.burnTxHash,
        }),
      });

      const json = (await res.json()) as {
        ok?: boolean;
        txHash?: string;
        reason?: string;
      };

      if (!res.ok || !json.ok || !json.txHash) {
        setScanError(
          json.reason || "Could not sweep this stealth payment to your wallet yet."
        );
        return;
      }

      saveClaimedTx(match.announcement.id, json.txHash);
      setClaimedTxHashes((prev) => ({
        ...prev,
        [match.announcement.id]: json.txHash as string,
      }));
      setBanner({
        tone: "success",
        title: `Claimed $${Number(match.announcement.amountUsdc).toFixed(2)} USDC!`,
        detail: `Delivered directly to ${shortAddress(trimmedInboxAddress, 6, 4)} on Base Sepolia.`,
      });
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : "Could not claim this private payment right now."
      );
    } finally {
      setClaimingId(null);
    }
  }

  const isSendingBridge = busyAction === "routerBridge";
  const settledBaseTxHash = autoSettledTxHash || baseDelivery?.mintTxHash || null;
  const isBaseDelivered = Boolean(settledBaseTxHash || baseDelivery?.delivered);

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

  const receiptAmountLabel = Number(
    lastBridgeAmount || routerAmount || "1"
  ).toFixed(2);
  const receiptRecipientLabel =
    lastBridgeDisplayRecipient || lastBridgeOnChainRecipient || trimmedRecipient;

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

                  {/* Concise Consumer Transfer Receipt Card */}
                  {lastBridgeBurnHash && (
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
                          <HStack align="center" gap={2}>
                            <CheckCircle2
                              className={`h-4 w-4 ${
                                isBaseDelivered
                                  ? "text-emerald-600"
                                  : "text-[#5E5CE6]"
                              }`}
                            />
                            <Text
                              size="sm"
                              weight="semibold"
                              className="text-[#111113]"
                            >
                              Transfer Receipt
                            </Text>
                          </HStack>
                          <Badge
                            variant={isBaseDelivered ? "green" : "blue"}
                            label={
                              isBaseDelivered
                                ? "Delivered"
                                : autoSettlingBase || cctpAttestation?.status === "complete"
                                  ? "Settling on Base Sepolia..."
                                  : "Confirming (~15-20s)"
                            }
                          />
                        </HStack>

                        <Divider />

                        <VStack gap={2} width="100%">
                          <HStack align="center" justify="between" width="100%">
                            <Text size="xsm" className="text-[#475569]">
                              Amount
                            </Text>
                            <Text
                              size="xsm"
                              weight="semibold"
                              className="tabular-nums text-[#111113]"
                            >
                              ${receiptAmountLabel} USDC
                            </Text>
                          </HStack>

                          <HStack align="center" justify="between" width="100%">
                            <Text size="xsm" className="text-[#475569]">
                              Recipient
                            </Text>
                            <Text
                              size="xsm"
                              weight="medium"
                              className="font-mono text-[#111113]"
                            >
                              {receiptRecipientLabel
                                ? shortAddress(receiptRecipientLabel, 6, 4)
                                : "Base Sepolia 0x..."}
                            </Text>
                          </HStack>

                          <HStack align="center" justify="between" width="100%">
                            <Text size="xsm" className="text-[#475569]">
                              Delivery Mode
                            </Text>
                            <Text
                              size="xsm"
                              weight="medium"
                              className="text-[#111113]"
                            >
                              {lastBridgeStealthMode
                                ? "Private Stealth"
                                : "Direct"}
                            </Text>
                          </HStack>
                        </VStack>

                        {settleNotice && !isBaseDelivered && (
                          <Text size="xsm" className="text-[#475569]">
                            {settleNotice}
                          </Text>
                        )}

                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={3}
                          width="100%"
                          className="border-t border-[#E9E9EE] pt-3"
                        >
                          <a
                            href={stellarExpertTxUrl(lastBridgeBurnHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                          >
                            <Text as="span" type="inherit">
                              Stellar Receipt ↗
                            </Text>
                            <ExternalLink className="h-3 w-3" />
                          </a>

                          {lastBridgeOnChainRecipient &&
                            EVM_ADDRESS_REGEX.test(lastBridgeOnChainRecipient) && (
                              <a
                                href={
                                  settledBaseTxHash
                                    ? `https://sepolia.basescan.org/tx/${settledBaseTxHash}`
                                    : `https://sepolia.basescan.org/address/${lastBridgeOnChainRecipient}#tokentxns`
                                }
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                              >
                                <Text as="span" type="inherit">
                                  BaseScan ↗
                                </Text>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                        </HStack>
                      </VStack>
                    </Card>
                  )}
                </VStack>
              ) : (
                <VStack gap={5} width="100%">
                  {/* Receive Privately - Zero Extension Required */}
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
                          Receive Privately
                        </Text>
                        <Text size="xsm" className="leading-relaxed text-[#475569]">
                          Enter your Base Sepolia 0x... wallet address to scan for incoming stealth payments and claim them straight to your wallet.
                        </Text>
                      </VStack>

                      <TextInput
                        label="Your Wallet Address (Base Sepolia 0x...)"
                        value={inboxWalletAddress}
                        onChange={setInboxWalletAddress}
                        placeholder="Enter your Base Sepolia 0x... wallet address"
                        inputMode="text"
                        width="100%"
                      />

                      {isInboxAddressInvalid && (
                        <Text size="xsm" className="text-rose-600">
                          Enter a valid 42-character Base Sepolia address starting with 0x.
                        </Text>
                      )}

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
                            ? "Scanning for incoming stealth payments..."
                            : isInboxAddressValid &&
                                totalAnnouncementsCount !== null
                              ? `Checked ${totalAnnouncementsCount} transfers for ${shortAddress(trimmedInboxAddress, 6, 4)}.`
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
                            Transfers sent to this Base Sepolia address with Private Stealth Delivery enabled will appear here ready to claim.
                          </Text>
                        </VStack>
                      </Card>
                    ) : (
                      <VStack gap={3} width="100%">
                        {matchedPayments.map((match) => {
                          const claimTxHash =
                            claimedTxHashes[match.announcement.id];
                          const isClaimingThis =
                            claimingId === match.announcement.id;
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
                                    ${Number(match.announcement.amountUsdc).toFixed(2)}{" "}
                                    USDC
                                  </Text>
                                  <Badge
                                    variant={claimTxHash ? "green" : "blue"}
                                    label={
                                      claimTxHash ? "Claimed" : "Ready to Claim"
                                    }
                                    icon={<CheckCircle2 className="h-3 w-3" />}
                                  />
                                </HStack>

                                <HStack
                                  align="center"
                                  justify="between"
                                  wrap="wrap"
                                  gap={2}
                                >
                                  <VStack gap={0.5} className="min-w-0 flex-1">
                                    <Text size="xsm" className="text-[#475569]">
                                      Stealth Destination
                                    </Text>
                                    <Text
                                      size="xsm"
                                      className="font-mono text-[#111113]"
                                    >
                                      {shortAddress(match.stealthAddress, 6, 4)}
                                    </Text>
                                  </VStack>
                                  <a
                                    href={
                                      claimTxHash
                                        ? `https://sepolia.basescan.org/tx/${claimTxHash}`
                                        : `https://sepolia.basescan.org/address/${match.stealthAddress}`
                                    }
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                                  >
                                    <Text as="span" type="inherit">
                                      BaseScan ↗
                                    </Text>
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                </HStack>

                                {!claimTxHash && (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    label={
                                      isClaimingThis
                                        ? "Claiming to Wallet..."
                                        : "Claim to Wallet"
                                    }
                                    icon={<Wallet className="h-3.5 w-3.5" />}
                                    isLoading={isClaimingThis}
                                    isDisabled={
                                      !activeInboxBundle || claimingId !== null
                                    }
                                    onClick={() =>
                                      void handleClaimStealthToWallet(match)
                                    }
                                    width="100%"
                                  />
                                )}
                              </VStack>
                            </Card>
                          );
                        })}
                      </VStack>
                    )}
                  </VStack>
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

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
import { Selector } from "@astryxdesign/core/Selector";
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
  CCTP_DESTINATION_CHAINS,
  CCTP_SOURCE_CHAINS,
  STELLAR_TESTNET_CCTP_DOMAIN,
  getCctpExplorerAddressUrl,
  getCctpExplorerName,
  type BaseSepoliaDeliveryStatus,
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

interface LocalStealthPaymentRecord {
  id: string;
  recipientMainAddress: string;
  stealthAddress: string;
  ephemeralPubKey: string;
  viewTag: string;
  amount: string;
  stellarTxHash: string;
  baseTxHash?: string;
  timestamp: string;
  claimed: boolean;
  claimTxHash?: string;
}

const RECIPIENT_STEALTH_MAP_KEY = "veloce:stealth-recipient-bundles:v1";
const STEALTH_PAYMENT_RECORDS_KEY = "veloce:stealth-payment-records:v1";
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

function readLocalStealthRecords(): LocalStealthPaymentRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STEALTH_PAYMENT_RECORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as LocalStealthPaymentRecord[])
      : [];
  } catch {
    return [];
  }
}

function upsertLocalStealthRecord(record: LocalStealthPaymentRecord): void {
  if (typeof window === "undefined") return;
  const list = readLocalStealthRecords();
  const idx = list.findIndex(
    (item) =>
      item.stellarTxHash.toLowerCase() === record.stellarTxHash.toLowerCase() &&
      item.stealthAddress.toLowerCase() === record.stealthAddress.toLowerCase()
  );
  const next =
    idx >= 0
      ? list.map((item, i) => (i === idx ? { ...item, ...record } : item))
      : [record, ...list];
  window.localStorage.setItem(
    STEALTH_PAYMENT_RECORDS_KEY,
    JSON.stringify(next.slice(0, 200))
  );
}

function patchLocalStealthRecord(
  filter: { stellarTxHash: string; stealthAddress: string },
  patch: Partial<LocalStealthPaymentRecord>
): void {
  if (typeof window === "undefined") return;
  const list = readLocalStealthRecords();
  const next = list.map((item) =>
    item.stellarTxHash.toLowerCase() === filter.stellarTxHash.toLowerCase() &&
    item.stealthAddress.toLowerCase() === filter.stealthAddress.toLowerCase()
      ? { ...item, ...patch }
      : item
  );
  window.localStorage.setItem(STEALTH_PAYMENT_RECORDS_KEY, JSON.stringify(next));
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

function delayMs(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    recordActivityEvent,
    isOwnerConnected,
    busyAction,
    openModal,
  } = useVeloce();

  const [activeTab, setActiveTab] = useState<TransferTab>("send");

  // Destination CCTP chain (default: Base Sepolia Domain 6)
  const [destChainKey, setDestChainKey] = useState<CctpChainKey>("base-sepolia");

  // Send Money state - default Direct Base Sepolia (stealthEnabled = false)
  const [routerAmount, setRouterAmount] = useState("1");
  const [routerRecipient, setRouterRecipient] = useState("");
  const [stealthEnabled, setStealthEnabled] = useState(false);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [routerMaxFee, setRouterMaxFee] = useState("0.01");

  const [useFeeForwarder, setUseFeeForwarder] = useState(false);
  const [feeQuote, setFeeQuote] = useState<PayQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Concise Receipt & Awaiting Settlement state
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
    useState<boolean>(false);
  const [lastBridgeDestChain, setLastBridgeDestChain] =
    useState<CctpChainKey>("base-sepolia");
  const [baseDelivery, setBaseDelivery] =
    useState<BaseSepoliaDeliveryStatus | null>(null);
  const [autoSettlingBase, setAutoSettlingBase] = useState(false);
  const [autoSettledTxHash, setAutoSettledTxHash] = useState<string | null>(
    null
  );
  const [settleNotice, setSettleNotice] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const sendMutexRef = useRef(false);
  const claimMutexRef = useRef(false);

  // Receive Privately state (scan localStorage + /api/veloce/stealth-announcements + live Base Sepolia RPC)
  const [inboxWalletAddress, setInboxWalletAddress] = useState("");
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [matchedPayments, setMatchedPayments] = useState<
    MatchedStealthPayment[]
  >([]);
  const [liveStealthStatus, setLiveStealthStatus] = useState<
    Record<string, BaseSepoliaDeliveryStatus>
  >({});
  const [totalCheckedCount, setTotalCheckedCount] = useState<number | null>(
    null
  );
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimedTxHashes, setClaimedTxHashes] = useState<
    Record<string, string>
  >({});

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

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
    const normalizedInput = walletAddr.trim().toLowerCase();
    if (!EVM_ADDRESS_REGEX.test(normalizedInput)) {
      setMatchedPayments([]);
      return;
    }

    const existingBundle = readStealthBundleMap()[normalizedInput];
    setScanError(null);
    setScanLoading(true);

    try {
      // 1. Query dedicated server announcement endpoint + global announcements fallback
      const [targetedRes, allSessionRes] = await Promise.all([
        fetch(
          `/api/veloce/stealth-announcements?recipientMainAddress=${encodeURIComponent(
            normalizedInput
          )}`,
          { cache: "no-store" }
        ),
        fetch("/api/veloce/session?action=stealth-announcements", {
          cache: "no-store",
        }),
      ]);

      const targetedJson = (await targetedRes.json()) as {
        ok?: boolean;
        announcements?: StealthAnnouncementRecord[];
      };
      const allSessionJson = (await allSessionRes.json()) as {
        success?: boolean;
        data?: { announcements?: StealthAnnouncementRecord[] };
      };

      const serverDirectMatches = Array.isArray(targetedJson.announcements)
        ? targetedJson.announcements
        : [];
      const allServerRows = Array.isArray(allSessionJson.data?.announcements)
        ? allSessionJson.data.announcements
        : [];

      // 2. Query localStorage full stealth payment records matching recipientMainAddress
      const localMatches: StealthAnnouncementRecord[] =
        readLocalStealthRecords()
          .filter(
            (row) => row.recipientMainAddress.toLowerCase() === normalizedInput
          )
          .map((row) => ({
            id: row.id,
            ephemeralPubKey: row.ephemeralPubKey,
            viewTag: row.viewTag,
            stealthAddress: row.stealthAddress,
            burnTxHash: row.stellarTxHash,
            amountUsdc: row.amount,
            timestamp: row.timestamp,
            recipientMainAddress: row.recipientMainAddress,
            baseTxHash: row.baseTxHash,
            claimed: row.claimed,
            claimTxHash: row.claimTxHash,
          }));

      // 3. Cryptographic view-tag scan using recipient's local stealth bundle (if present)
      const cryptoMatches: MatchedStealthPayment[] = existingBundle
        ? scanStealthAnnouncements({
            announcements: [...serverDirectMatches, ...allServerRows, ...localMatches],
            spendPubKey: existingBundle.spendPubKey,
            viewPrivKey: existingBundle.viewPrivKey,
          })
        : [];

      // 4. Merge and deduplicate all matches by burnTxHash + stealthAddress
      const mergedMap = new Map<string, MatchedStealthPayment>();
      const addRecord = (rec: StealthAnnouncementRecord) => {
        const key = `${rec.burnTxHash.toLowerCase()}:${rec.stealthAddress.toLowerCase()}`;
        const prev = mergedMap.get(key)?.announcement;
        const combined: StealthAnnouncementRecord = {
          ...(prev ?? rec),
          ...rec,
          baseTxHash: rec.baseTxHash || prev?.baseTxHash,
          claimed: Boolean(rec.claimed || prev?.claimed || rec.claimTxHash || prev?.claimTxHash),
          claimTxHash: rec.claimTxHash || prev?.claimTxHash,
          recipientMainAddress:
            rec.recipientMainAddress || prev?.recipientMainAddress || normalizedInput,
        };
        mergedMap.set(key, {
          announcement: combined,
          viewTagMatched: true,
          stealthAddress: combined.stealthAddress,
        });
      };

      for (const m of cryptoMatches) addRecord(m.announcement);
      for (const r of serverDirectMatches) addRecord(r);
      for (const r of localMatches) addRecord(r);

      const mergedList = Array.from(mergedMap.values()).sort((a, b) =>
        b.announcement.timestamp.localeCompare(a.announcement.timestamp)
      );

      setTotalCheckedCount(
        Math.max(allServerRows.length, mergedList.length)
      );
      setMatchedPayments(mergedList);

      // Sync persisted claimed hashes
      const persistedClaims: Record<string, string> = { ...readClaimedTxMap() };
      for (const m of mergedList) {
        if (m.announcement.claimTxHash) {
          persistedClaims[m.announcement.id] = m.announcement.claimTxHash;
          saveClaimedTx(m.announcement.id, m.announcement.claimTxHash);
        }
      }
      setClaimedTxHashes(persistedClaims);

      // 5. Query live Base Sepolia USDC balance / Transfer logs for each matched stealthAddress
      const statusEntries = await Promise.all(
        mergedList.map(async (m) => {
          try {
            const res = await fetch(
              `/api/veloce/session?action=base-sepolia-delivery&recipient=${encodeURIComponent(
                m.stealthAddress
              )}`,
              { cache: "no-store" }
            );
            const json = (await res.json()) as {
              success?: boolean;
              data?: BaseSepoliaDeliveryStatus;
            };
            if (res.ok && json.success && json.data) {
              return [m.stealthAddress.toLowerCase(), json.data] as const;
            }
          } catch {
            // Non-fatal RPC status check fallback.
          }
          return null;
        })
      );

      const nextStatusMap: Record<string, BaseSepoliaDeliveryStatus> = {};
      for (const entry of statusEntries) {
        if (entry) nextStatusMap[entry[0]] = entry[1];
      }
      setLiveStealthStatus(nextStatusMap);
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

  async function awaitFullBaseSepoliaSettlement(params: {
    burnTxHash: string;
    onChainRecipient: string;
    amountFmt: string;
    isStealth: boolean;
  }) {
    setAutoSettlingBase(true);
    setSettleNotice(null);
    try {
      for (let attempt = 0; attempt < 22; attempt += 1) {
        if (!isMountedRef.current) return;

        const irisRes = await fetch(
          `/api/veloce/session?action=cctp&domain=${STELLAR_TESTNET_CCTP_DOMAIN}&txHash=${encodeURIComponent(
            params.burnTxHash
          )}`,
          { cache: "no-store" }
        );
        const irisJson = (await irisRes.json()) as {
          success?: boolean;
          data?: CctpAttestationResult;
        };

        if (
          irisRes.ok &&
          irisJson.success &&
          irisJson.data?.status === "complete" &&
          irisJson.data.message &&
          irisJson.data.attestation &&
          irisJson.data.attestation !== "PENDING"
        ) {
          const settleRes = await fetch("/api/veloce/settle-base", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              message: irisJson.data.message,
              attestation: irisJson.data.attestation,
              recipient: params.onChainRecipient,
            }),
          });
          const settleJson = (await settleRes.json()) as {
            ok?: boolean;
            txHash?: string;
            alreadySettled?: boolean;
            reason?: string;
          };

          if (settleJson.ok && settleJson.txHash) {
            if (!isMountedRef.current) return;
            setAutoSettledTxHash(settleJson.txHash);

            if (params.isStealth) {
              patchLocalStealthRecord(
                {
                  stellarTxHash: params.burnTxHash,
                  stealthAddress: params.onChainRecipient,
                },
                { baseTxHash: settleJson.txHash }
              );
              await fetch("/api/veloce/stealth-announcements", {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  burnTxHash: params.burnTxHash,
                  stealthAddress: params.onChainRecipient,
                  baseTxHash: settleJson.txHash,
                }),
              }).catch(() => undefined);
            }

            setBanner({
              tone: "success",
              title: `Sent $${params.amountFmt} USDC to Base Sepolia!`,
              detail: "Delivered on Base Sepolia and verified.",
            });
            return;
          }

          if (settleJson.ok && settleJson.alreadySettled) {
            const baseRes = await fetch(
              `/api/veloce/session?action=base-sepolia-delivery&recipient=${encodeURIComponent(
                params.onChainRecipient
              )}`,
              { cache: "no-store" }
            );
            const baseJson = (await baseRes.json()) as {
              success?: boolean;
              data?: BaseSepoliaDeliveryStatus;
            };
            if (baseRes.ok && baseJson.success && baseJson.data) {
              setBaseDelivery(baseJson.data);
            }
            setBanner({
              tone: "success",
              title: `Sent $${params.amountFmt} USDC to Base Sepolia!`,
              detail: "Delivered on Base Sepolia.",
            });
            return;
          }

          setSettleNotice(
            settleJson.reason ||
              "Base Sepolia relayer could not complete settlement automatically."
          );
          return;
        }

        await delayMs(3500);
      }

      setSettleNotice(
        "Circle attestation is taking longer than usual. Check Activity or BaseScan shortly."
      );
    } catch {
      setSettleNotice(
        "Network interrupted while waiting for Base Sepolia confirmation. Inspect status on BaseScan."
      );
    } finally {
      if (isMountedRef.current) {
        setAutoSettlingBase(false);
      }
    }
  }

  async function handleInitiateOutboundBridge() {
    if (sendMutexRef.current) return;
    if (destChainKey !== "base-sepolia") {
      setBanner({
        tone: "info",
        title: "Switch to Base Sepolia (Domain 6)",
        detail: `${CCTP_SOURCE_CHAINS[destChainKey].label} metadata is ready, while deployed Testnet router settlement currently targets Base Sepolia (Domain 6).`,
      });
      return;
    }
    if (!isRecipientValid || parsedAmountStroops === null || exceedsAvailableBalance) {
      return;
    }

    sendMutexRef.current = true;
    try {
      const normalizedMainRecipient = trimmedRecipient.toLowerCase();
      let derived: DerivedStealthPayment | null = null;
      if (stealthEnabled) {
        const bundle = getOrCreateStealthBundleForEvm(normalizedMainRecipient);
        derived = deriveStealthAddress(bundle.metaAddress);
      }

      const effectiveRecipient = derived ? derived.stealthAddress : trimmedRecipient;
      const sentFmt = Number(routerAmount).toFixed(2);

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
              recipientMainAddress: normalizedMainRecipient,
            }
          : undefined,
      });

      if (confirmedHash) {
        const nowIso = new Date().toISOString();
        setLastBridgeBurnHash(confirmedHash);
        setLastBridgeOnChainRecipient(effectiveRecipient);
        setLastBridgeDisplayRecipient(trimmedRecipient);
        setLastBridgeAmount(sentFmt);
        setLastBridgeStealthMode(stealthEnabled);
        setLastBridgeDestChain(destChainKey);

        if (stealthEnabled && derived) {
          upsertLocalStealthRecord({
            id: `${confirmedHash}:${derived.stealthAddress.toLowerCase()}`,
            recipientMainAddress: normalizedMainRecipient,
            stealthAddress: derived.stealthAddress,
            ephemeralPubKey: derived.ephemeralPubKey,
            viewTag: derived.viewTag,
            amount: sentFmt,
            stellarTxHash: confirmedHash,
            timestamp: nowIso,
            claimed: false,
          });

          await fetch("/api/veloce/stealth-announcements", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              recipientMainAddress: normalizedMainRecipient,
              stealthAddress: derived.stealthAddress,
              ephemeralPubKey: derived.ephemeralPubKey,
              viewTag: derived.viewTag,
              amountUsdc: sentFmt,
              burnTxHash: confirmedHash,
              timestamp: nowIso,
              claimed: false,
            }),
          }).catch(() => undefined);

          setInboxWalletAddress(trimmedRecipient);
        }

        // Await full Circle attestation + Base Sepolia settlement before completing!
        await awaitFullBaseSepoliaSettlement({
          burnTxHash: confirmedHash,
          onChainRecipient: effectiveRecipient,
          amountFmt: sentFmt,
          isStealth: stealthEnabled,
        });

        if (stealthEnabled) {
          void scanStealthForWallet(trimmedRecipient);
        }
      }
    } finally {
      sendMutexRef.current = false;
    }
  }

  async function handleClaimStealthToWallet(match: MatchedStealthPayment) {
    if (claimMutexRef.current) return;
    if (!activeInboxBundle || !isInboxAddressValid) {
      setScanError(
        "No matching local claim key was found in this browser for this address."
      );
      return;
    }

    const claimUnits = parseEvmUsdcUnits(match.announcement.amountUsdc);
    if (!claimUnits) {
      setScanError("Invalid USDC claim amount on this stealth payment.");
      return;
    }

    claimMutexRef.current = true;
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
        const msg =
          json.reason || "Could not sweep this stealth payment to your wallet yet.";
        setScanError(msg);
        setBanner({
          tone: "error",
          title: "Claim Failed",
          detail: msg,
        });
        return;
      }

      saveClaimedTx(match.announcement.id, json.txHash);
      patchLocalStealthRecord(
        {
          stellarTxHash: match.announcement.burnTxHash,
          stealthAddress: match.stealthAddress,
        },
        { claimed: true, claimTxHash: json.txHash }
      );
      await fetch("/api/veloce/stealth-announcements", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          burnTxHash: match.announcement.burnTxHash,
          stealthAddress: match.stealthAddress,
          claimed: true,
          claimTxHash: json.txHash,
        }),
      }).catch(() => undefined);

      setClaimedTxHashes((prev) => ({
        ...prev,
        [match.announcement.id]: json.txHash as string,
      }));
      const claimedFmt = Number(match.announcement.amountUsdc).toFixed(2);
      await recordActivityEvent({
        kind: "cctp_resumed",
        title: `Claimed $${claimedFmt} USDC (Stealth)`,
        detail: `Claimed private transfer to ${shortAddress(trimmedInboxAddress, 6, 4)} on Base Sepolia.`,
        txHash: json.txHash,
        status: "success",
      });
      setBanner({
        tone: "success",
        title: `Claimed $${claimedFmt} USDC!`,
        detail: `Delivered directly to ${shortAddress(trimmedInboxAddress, 6, 4)} on Base Sepolia.`,
      });
    } catch (err) {
      setScanError(
        err instanceof Error
          ? err.message
          : "Could not claim this private payment right now."
      );
    } finally {
      claimMutexRef.current = false;
      setClaimingId(null);
    }
  }

  const isSendingOrSettling =
    busyAction === "routerBridge" || autoSettlingBase;
  const settledBaseTxHash = autoSettledTxHash || baseDelivery?.mintTxHash || null;
  const isBaseDelivered = Boolean(settledBaseTxHash || baseDelivery?.delivered);

  const selectedChain = CCTP_SOURCE_CHAINS[destChainKey];
  const isBaseSepoliaSelected = destChainKey === "base-sepolia";
  const destinationOptions = CCTP_DESTINATION_CHAINS.map((c) => ({
    value: c.key,
    label: `${c.label} (Domain ${c.domainId})`,
  }));

  const receiptChain = CCTP_SOURCE_CHAINS[lastBridgeDestChain];
  const receiptExplorerName = getCctpExplorerName(lastBridgeDestChain);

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
              Send USDC from Stellar directly to any supported EVM wallet - zero XLM required - with optional one-time stealth privacy.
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
                  {/* Destination Network Selector + Route Summary Strip */}
                  <VStack gap={3} width="100%">
                    <Selector
                      label="Destination Network"
                      options={destinationOptions}
                      value={destChainKey}
                      onChange={(val) => {
                        if (val && val in CCTP_SOURCE_CHAINS) {
                          setDestChainKey(val as CctpChainKey);
                        }
                      }}
                      width="100%"
                    />

                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      width="100%"
                      className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA] px-4 py-2.5"
                    >
                      <HStack align="center" gap={2} wrap="wrap">
                        <Text size="xsm" weight="medium" className="text-[#111113]">
                          Stellar
                        </Text>
                        <ArrowRight className="h-3.5 w-3.5 text-[#475569]" />
                        <Text size="xsm" weight="medium" className="text-[#111113]">
                          {selectedChain.label} (Domain {selectedChain.domainId})
                        </Text>
                      </HStack>
                      <Badge
                        variant="green"
                        label="$0.00 User XLM"
                        icon={<Fuel className="h-3 w-3" />}
                      />
                    </HStack>

                    {!isBaseSepoliaSelected && (
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={3}
                        width="100%"
                        className="rounded-2xl border border-indigo-100 bg-[#F4F3F8] p-3.5"
                      >
                        <Text size="xsm" className="min-w-0 flex-1 text-[#475569]">
                          {selectedChain.label} (Domain {selectedChain.domainId}) CCTP config &amp; explorer tracking are active. Live Stellar Testnet router settlement currently targets Base Sepolia (Domain 6).
                        </Text>
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Use Base Sepolia"
                          onClick={() => setDestChainKey("base-sepolia")}
                        />
                      </HStack>
                    )}
                  </VStack>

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
                      label={`Recipient Wallet Address (${selectedChain.label} 0x...)`}
                      value={routerRecipient}
                      onChange={setRouterRecipient}
                      placeholder="Enter any 0x... wallet address"
                      inputMode="text"
                      width="100%"
                    />

                    {isRecipientInvalid && (
                      <Text size="xsm" className="text-rose-600">
                        Enter a valid 42-character {selectedChain.label} address starting with 0x.
                      </Text>
                    )}

                    <Card
                      padding={4}
                      variant="muted"
                      className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                    >
                      <Switch
                        label="Private Stealth Delivery"
                        description={
                          stealthEnabled
                            ? "Converts destination into a fresh one-time 0x stealth address so observers cannot link this payment to the recipient's main wallet."
                            : `Delivers USDC directly to the recipient's ${selectedChain.label} 0x address in ~15-20s - no claiming or token import required.`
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
                        busyAction === "routerBridge"
                          ? "Confirm with Passkey..."
                          : autoSettlingBase
                            ? `Settling on ${selectedChain.label}...`
                            : "Send USDC"
                      }
                      isLoading={isSendingOrSettling}
                      isDisabled={
                        isSendingOrSettling ||
                        !isBaseSepoliaSelected ||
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
                                ? `Delivered on ${receiptChain.label}`
                                : `Settling on ${receiptChain.label}...`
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
                                    ? `${receiptChain.explorerTxBaseUrl}${settledBaseTxHash}`
                                    : getCctpExplorerAddressUrl(
                                        lastBridgeDestChain,
                                        lastBridgeOnChainRecipient
                                      )
                                }
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] no-underline hover:underline"
                              >
                                <Text as="span" type="inherit">
                                  {receiptExplorerName} ↗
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
                  {/* Receive Privately - Persistent + Live Base Sepolia Scan */}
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
                        label="Refresh"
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
                            ? "Scanning saved stealth records & Base Sepolia..."
                            : isInboxAddressValid && totalCheckedCount !== null
                              ? `Checked ${totalCheckedCount} transfers for ${shortAddress(trimmedInboxAddress, 6, 4)}.`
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
                            claimedTxHashes[match.announcement.id] ||
                            match.announcement.claimTxHash;
                          const isClaimed = Boolean(
                            claimTxHash || match.announcement.claimed
                          );
                          const isClaimingThis =
                            claimingId === match.announcement.id;
                          const liveStatus =
                            liveStealthStatus[
                              match.stealthAddress.toLowerCase()
                            ];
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
                                    variant={isClaimed ? "green" : "blue"}
                                    label={
                                      isClaimed ? "Claimed" : "Ready to Claim"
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
                                      {liveStatus
                                        ? ` · On-chain: $${liveStatus.balanceUsdc} USDC`
                                        : ""}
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
                                        : match.announcement.baseTxHash
                                          ? `https://sepolia.basescan.org/tx/${match.announcement.baseTxHash}`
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

                                {!isClaimed && (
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

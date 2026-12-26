"use client";

import React, { useMemo, useState } from "react";
import NextLink from "next/link";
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
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  Activity,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CreditCard,
  ExternalLink,
  Globe,
  Landmark,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  Wrench,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  CCTP_SOURCE_CHAINS,
  STELLAR_TESTNET_CCTP_DOMAIN,
  type CctpAttestationResult,
  type CctpChainKey,
} from "@/lib/cctp";
import type { PublicSessionEvent } from "@/lib/db";
import {
  recordPublicSessionEvent,
  shortAddress,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";
import {
  SEP_ANCHOR_DIRECTORY,
  buildSep45SessionPreview,
  type AnchorTomlDiscoveryResult,
} from "@/lib/sep45";

type ActivityFilter = "all" | "sent" | "received" | "vault" | "limits";
type ActivitySort = "newest" | "oldest" | "highest" | "lowest";
type LookupSourceKey = "stellar-testnet" | CctpChainKey;

const FILTER_OPTIONS: Array<{ id: ActivityFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "sent", label: "Sent" },
  { id: "received", label: "Received" },
  { id: "vault", label: "Vault" },
  { id: "limits", label: "Limits" },
];

const SORT_OPTIONS: Array<{ value: ActivitySort; label: string }> = [
  { value: "newest", label: "Newest First" },
  { value: "oldest", label: "Oldest First" },
  { value: "highest", label: "Highest Amount" },
  { value: "lowest", label: "Lowest Amount" },
];

const LOOKUP_SOURCE_OPTIONS: Array<{ value: LookupSourceKey; label: string }> =
  [
    { value: "stellar-testnet", label: "Stellar Testnet (Domain 27)" },
    ...Object.values(CCTP_SOURCE_CHAINS).map((c) => ({
      value: c.key,
      label: `${c.label} (Domain ${c.domainId})`,
    })),
  ];

interface NormalizedActivityRow {
  event: PublicSessionEvent;
  category: Exclude<ActivityFilter, "all">;
  direction: "in" | "out" | "vault" | "limits";
  plainTitle: string;
  formattedDate: string;
  statusLabel: "Completed" | "Pending" | "Blocked";
  signedAmountLabel: string | null;
  numericAmount: number;
  timestampMs: number;
}

function formatActivityDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "Just now";
  const datePart = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(parsed);
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(parsed);
  return `${datePart} · ${timePart}`;
}

function parseUsdcFromEvent(evt: PublicSessionEvent): number {
  const combined = `${evt.title} ${evt.detail}`;
  const dollarMatch = /\$(\d+(?:\.\d+)?)/.exec(combined);
  if (dollarMatch) return Number.parseFloat(dollarMatch[1]) || 0;
  const usdcMatch = /(\d+(?:\.\d+)?)\s*USDC/i.exec(combined);
  if (usdcMatch) return Number.parseFloat(usdcMatch[1]) || 0;
  return 0;
}

function normalizeEventRow(evt: PublicSessionEvent): NormalizedActivityRow {
  const titleLower = evt.title.toLowerCase();
  const detailLower = evt.detail.toLowerCase();
  const numericAmount = parseUsdcFromEvent(evt);
  const timestampMs = new Date(evt.timestamp).getTime() || 0;
  const statusLabel: "Completed" | "Pending" | "Blocked" =
    evt.status === "blocked"
      ? "Blocked"
      : titleLower.includes("pending")
        ? "Pending"
        : "Completed";

  let category: Exclude<ActivityFilter, "all"> = "limits";
  let direction: NormalizedActivityRow["direction"] = "limits";
  let plainTitle = evt.title;
  let signedAmountLabel: string | null = null;

  if (
    titleLower.includes("converted") ||
    titleLower.includes("swapped")
  ) {
    category = "received";
    direction = "in";
    plainTitle = evt.title;
    if (/to\s+(\d+(?:\.\d+)?)\s*XLM/i.test(evt.title)) {
      const m = /to\s+(\d+(?:\.\d+)?)\s*XLM/i.exec(evt.title);
      const outXlm = m ? Number.parseFloat(m[1]) : 0;
      signedAmountLabel = outXlm > 0 ? `+${outXlm.toFixed(2)} XLM` : null;
    } else {
      const m = /to\s+\$?(\d+(?:\.\d+)?)\s*USDC/i.exec(evt.title);
      const outUsdc = m ? Number.parseFloat(m[1]) : numericAmount;
      signedAmountLabel = outUsdc > 0 ? `+$${outUsdc.toFixed(2)} USDC` : null;
    }
  } else if (
    titleLower.includes("claimed")
  ) {
    category = "received";
    direction = "in";
    plainTitle = evt.title;
    signedAmountLabel =
      numericAmount > 0 ? `+$${numericAmount.toFixed(2)} USDC` : null;
  } else if (
    titleLower.includes("received testnet xlm") ||
    detailLower.includes("native xlm balance")
  ) {
    category = "received";
    direction = "in";
    plainTitle = "Received Testnet XLM";
    const xlmMatch = /(\d+(?:\.\d+)?)\s*XLM/i.exec(evt.title);
    const xlmVal = xlmMatch ? Number.parseFloat(xlmMatch[1]) : numericAmount;
    signedAmountLabel = xlmVal > 0 ? `+${xlmVal.toFixed(2)} XLM` : null;
  } else if (
    titleLower.includes("received") ||
    titleLower.includes("faucet") ||
    detailLower.includes("added $25")
  ) {
    category = "received";
    direction = "in";
    plainTitle = "Received Testnet USDC";
    signedAmountLabel =
      numericAmount > 0 ? `+$${numericAmount.toFixed(2)} USDC` : null;
  } else if (evt.kind === "cctp_bridge_initiated" || titleLower.includes("sent")) {
    category = "sent";
    direction = "out";
    const evmMatch = /(0x[a-fA-F0-9]{4})[a-fA-F0-9]{32}([a-fA-F0-9]{4})/.exec(
      `${evt.title} ${evt.detail}`
    );
    const shortEvm = evmMatch ? `${evmMatch[1]}...${evmMatch[2]}` : "";
    if (evt.kind === "cctp_bridge_initiated") {
      plainTitle = shortEvm
        ? `Sent to Base Sepolia ${shortEvm}`
        : "Sent to Base Sepolia";
      signedAmountLabel =
        numericAmount > 0 ? `-$${numericAmount.toFixed(2)} USDC` : null;
    } else if (/\bxlm\b/i.test(evt.title)) {
      const xlmMatch = /(\d+(?:\.\d+)?)\s*XLM/i.exec(evt.title);
      const xlmVal = xlmMatch ? Number.parseFloat(xlmMatch[1]) : numericAmount;
      plainTitle = evt.title;
      signedAmountLabel =
        xlmVal > 0 ? `-${xlmVal.toFixed(2)} XLM` : null;
    } else {
      plainTitle = evt.title;
      signedAmountLabel =
        numericAmount > 0 ? `-$${numericAmount.toFixed(2)} USDC` : null;
    }
  } else if (
    evt.kind === "owner_withdraw" ||
    (evt.kind === "deposit_executed" &&
      (titleLower.includes("vault") || detailLower.includes("vault")))
  ) {
    category = "vault";
    direction = "vault";
    if (evt.kind === "owner_withdraw" || titleLower.includes("withdraw")) {
      plainTitle = "Withdrew from Vault";
      signedAmountLabel =
        numericAmount > 0 ? `+$${numericAmount.toFixed(2)} USDC` : null;
    } else {
      plainTitle = "Deposited to Vault";
      signedAmountLabel =
        numericAmount > 0 ? `-$${numericAmount.toFixed(2)} USDC` : null;
    }
  } else if (evt.kind === "wallet_created") {
    category = "received";
    direction = "in";
    plainTitle = "Created Passkey Wallet";
  } else if (evt.kind === "wallet_reconnected") {
    category = "limits";
    direction = "limits";
    plainTitle = "Signed In with Passkey";
  } else if (evt.kind === "dual_rules_installed") {
    category = "limits";
    direction = "limits";
    plainTitle =
      numericAmount > 0
        ? `Enabled Daily Limit ($${numericAmount.toFixed(0)}/day)`
        : "Enabled Daily Spending Limit";
  } else if (evt.kind === "rules_revoked") {
    category = "limits";
    direction = "limits";
    plainTitle = "Paused Daily Spending Limit";
  }

  return {
    event: evt,
    category,
    direction,
    plainTitle,
    formattedDate: formatActivityDateTime(evt.timestamp),
    statusLabel,
    signedAmountLabel,
    numericAmount,
    timestampMs,
  };
}

export default function ActivityPage() {
  const { smartAccountId, liveEvents, latestCrossChainTx, setBanner } =
    useVeloce();

  const [activeFilter, setActiveFilter] = useState<ActivityFilter>("all");
  const [sortBy, setSortBy] = useState<ActivitySort>("newest");
  const [showNetworkTools, setShowNetworkTools] = useState(false);

  const latestBridgeEventHash = useMemo(() => {
    const evt = liveEvents.find(
      (item) => item.kind === "cctp_bridge_initiated" && item.txHash
    );
    return evt?.txHash ?? "";
  }, [liveEvents]);

  const latestHashSuggestion =
    latestCrossChainTx?.txHash || latestBridgeEventHash || "";

  const [sourceKeyOverride, setSourceKeyOverride] =
    useState<LookupSourceKey | null>(null);
  const [burnTxHashOverride, setBurnTxHashOverride] = useState<string | null>(
    null
  );
  const [cctpAmountOverride, setCctpAmountOverride] = useState<string | null>(
    null
  );

  const sourceKey: LookupSourceKey =
    sourceKeyOverride ??
    (latestHashSuggestion && !latestHashSuggestion.startsWith("0x")
      ? "stellar-testnet"
      : "base-sepolia");
  const burnTxHash = burnTxHashOverride ?? latestHashSuggestion;
  const cctpAmount =
    cctpAmountOverride ?? (latestCrossChainTx?.amountUsdc || "25");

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
  const [sepError, setSepError] = useState<string | null>(null);

  const normalizedRows = useMemo(
    () => liveEvents.map(normalizeEventRow),
    [liveEvents]
  );

  const filteredAndSortedRows = useMemo(() => {
    const filtered =
      activeFilter === "all"
        ? normalizedRows
        : normalizedRows.filter((row) => row.category === activeFilter);

    const copy = [...filtered];
    copy.sort((a, b) => {
      switch (sortBy) {
        case "oldest":
          return a.timestampMs - b.timestampMs;
        case "highest":
          return b.numericAmount - a.numericAmount || b.timestampMs - a.timestampMs;
        case "lowest":
          return a.numericAmount - b.numericAmount || b.timestampMs - a.timestampMs;
        case "newest":
        default:
          return b.timestampMs - a.timestampMs;
      }
    });
    return copy;
  }, [normalizedRows, activeFilter, sortBy]);

  const sepAnchorOptions = useMemo(
    () =>
      SEP_ANCHOR_DIRECTORY.map((anchor) => ({
        value: anchor.id,
        label: anchor.name,
      })),
    []
  );

  const targetAccount =
    smartAccountId || "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";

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

  async function handleLookupAttestation() {
    setCctpError(null);
    setCctpAttestation(null);
    const trimmedHash = burnTxHash.trim();
    if (!trimmedHash) {
      setCctpError(
        "Paste a cross-chain transfer hash or send USDC first to pre-fill it automatically."
      );
      return;
    }

    const domain =
      sourceKey === "stellar-testnet"
        ? STELLAR_TESTNET_CCTP_DOMAIN
        : CCTP_SOURCE_CHAINS[sourceKey].domainId;

    setCctpLoading(true);
    try {
      const res = await fetch(
        `/api/veloce/session?action=cctp&domain=${domain}&txHash=${encodeURIComponent(
          trimmedHash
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
          json.error || "Unable to verify Circle attestation status right now."
        );
      }
      setCctpAttestation(json.data);
      setBanner({
        tone: json.data.status === "complete" ? "success" : "info",
        title:
          json.data.status === "complete"
            ? "Attestation Ready"
            : "Attestation Pending",
        detail: json.data.note,
      });

      if (smartAccountId) {
        await recordPublicSessionEvent({
          smartAccountId,
          cctpBurnTxHash: trimmedHash,
          cctpSourceDomain: domain,
          event: {
            kind: "cctp_resumed",
            title:
              json.data.status === "complete"
                ? "Cross-Chain Verification Ready"
                : "Pending Verification",
            detail:
              json.data.status === "complete"
                ? "Circle attestation verified for cross-chain delivery."
                : "Cross-chain transfer is still awaiting Circle finality.",
            status: json.data.status === "complete" ? "success" : "info",
          },
        });
      }
    } catch (err) {
      setCctpError(
        err instanceof Error
          ? err.message
          : "Unable to check transfer verification right now."
      );
    } finally {
      setCctpLoading(false);
    }
  }

  async function handleCheckFiatPartner() {
    setSepLoading(true);
    setSepError(null);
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
        error?: string;
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error || "Unable to verify anchor configuration.");
      }
      setSepToml(json.data);
      setBanner({
        tone: json.data.reachable ? "success" : "error",
        title: selected.name,
        detail: json.data.reachable
          ? "Verified live stellar.toml anchor availability."
          : "Partner anchor service is currently unreachable.",
      });
    } catch (err) {
      setSepError(
        err instanceof Error
          ? err.message
          : "Could not check Stellar anchor availability."
      );
    } finally {
      setSepLoading(false);
    }
  }

  function renderDirectionIcon(row: NormalizedActivityRow) {
    if (row.statusLabel === "Blocked") {
      return <ShieldAlert className="h-4 w-4 text-rose-600" />;
    }
    switch (row.direction) {
      case "in":
        return <ArrowDownLeft className="h-4 w-4 text-emerald-700" />;
      case "out":
        return <ArrowUpRight className="h-4 w-4 text-[#5E5CE6]" />;
      case "vault":
        return <Landmark className="h-4 w-4 text-[#111113]" />;
      case "limits":
        return <ShieldCheck className="h-4 w-4 text-[#5E5CE6]" />;
    }
  }

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={1100}
          width="100%"
          paddingInline={4}
          paddingBlock={8}
          gap={6}
          className="mx-auto min-w-0 max-w-full overflow-x-hidden sm:px-6 sm:py-10"
        >
          {/* Compact Page Header */}
          <HStack
            align="end"
            justify="between"
            wrap="wrap"
            gap={4}
            width="100%"
            className="border-b border-[#E9E9EE] pb-6"
          >
            <VStack gap={2} maxWidth={600} className="min-w-0">
              <Badge
                variant="neutral"
                label="Activity"
                icon={<Activity className="h-3.5 w-3.5 text-[#5E5CE6]" />}
              />
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Activity
              </Heading>
              <Text
                size="sm"
                as="p"
                className="text-base leading-relaxed text-[#475569]"
              >
                Clean, real-time history across sends, deposits, vault moves, and daily spending limits.
              </Text>
            </VStack>

            <HStack gap={2} wrap="wrap">
              <Button
                as={NextLink}
                href="/transfers"
                variant="primary"
                size="sm"
                label="Send & Receive"
                endContent={<ArrowRight className="h-3.5 w-3.5" />}
              />
              <Button
                as={NextLink}
                href="/wallet"
                variant="secondary"
                size="sm"
                label="Wallet & Vault"
                icon={<Wallet className="h-3.5 w-3.5" />}
              />
            </HStack>
          </HStack>

          {/* Main Activity List Card */}
          <Card padding={4} elevation="none" className="bg-white sm:p-6">
            <VStack gap={5} width="100%">
              {/* Filter Pills + Sort Dropdown */}
              <HStack
                align="center"
                justify="between"
                wrap="wrap"
                gap={3}
                width="100%"
              >
                <HStack align="center" gap={2} wrap="wrap">
                  {FILTER_OPTIONS.map((opt) => (
                    <Button
                      key={opt.id}
                      variant={activeFilter === opt.id ? "primary" : "secondary"}
                      size="sm"
                      label={opt.label}
                      onClick={() => setActiveFilter(opt.id)}
                    />
                  ))}
                </HStack>

                <VStack className="w-full sm:w-[200px]">
                  <Selector
                    label="Sort Activity"
                    isLabelHidden
                    options={SORT_OPTIONS}
                    value={sortBy}
                    onChange={(val) => {
                      if (val) setSortBy(val as ActivitySort);
                    }}
                    width="100%"
                  />
                </VStack>
              </HStack>

              <Divider />

              {filteredAndSortedRows.length === 0 ? (
                <Card
                  padding={6}
                  variant="muted"
                  className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                >
                  <VStack align="center" gap={2} className="text-center">
                    <Text size="sm" weight="medium" className="text-[#111113]">
                      No matching activity yet
                    </Text>
                    <Text size="xsm" className="max-w-md text-[#475569]">
                      Deposits, withdrawals, cross-chain sends, and spending limit updates appear here automatically.
                    </Text>
                  </VStack>
                </Card>
              ) : (
                <VStack gap={2} width="100%">
                  {filteredAndSortedRows.map((row) => (
                    <Card
                      key={row.event.id}
                      padding={4}
                      variant="muted"
                      className="rounded-2xl border border-[#E9E9EE] bg-[#FAFAFC]"
                    >
                      <HStack
                        align="center"
                        justify="between"
                        wrap="wrap"
                        gap={3}
                        width="100%"
                      >
                        {/* Left: Directional Icon + Plain-English Title + Formatted Date */}
                        <HStack
                          align="center"
                          gap={3}
                          className="min-w-0 flex-1"
                        >
                          <VStack
                            align="center"
                            justify="center"
                            className="h-10 w-10 shrink-0 rounded-full border border-[#E9E9EE] bg-white"
                          >
                            {renderDirectionIcon(row)}
                          </VStack>
                          <VStack gap={0.5} className="min-w-0 flex-1">
                            <HStack align="center" gap={2} wrap="wrap">
                              <Text
                                size="sm"
                                weight="semibold"
                                className="text-[#111113]"
                              >
                                {row.plainTitle}
                              </Text>
                              <Badge
                                variant={
                                  row.statusLabel === "Blocked"
                                    ? "red"
                                    : row.statusLabel === "Pending"
                                      ? "blue"
                                      : "green"
                                }
                                label={row.statusLabel}
                              />
                            </HStack>
                            <Text size="xsm" className="text-[#475569]">
                              {row.formattedDate}
                            </Text>
                          </VStack>
                        </HStack>

                        {/* Right: Signed Amount + Compact Explorer Link */}
                        <HStack
                          align="center"
                          gap={3}
                          className="shrink-0"
                        >
                          {row.signedAmountLabel && (
                            <Text
                              size="sm"
                              weight="semibold"
                              className={`tabular-nums ${
                                row.signedAmountLabel.startsWith("+")
                                  ? "text-emerald-700"
                                  : "text-[#111113]"
                              }`}
                            >
                              {row.signedAmountLabel}
                            </Text>
                          )}

                          {row.event.txHash && (
                            <a
                              href={
                                row.event.txHash.startsWith("0x")
                                  ? `https://sepolia.basescan.org/tx/${row.event.txHash}`
                                  : stellarExpertTxUrl(row.event.txHash)
                              }
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-full border border-[#E9E9EE] bg-white px-3 py-1 text-xs font-medium text-[#5E5CE6] no-underline transition hover:border-[#5E5CE6]/40"
                            >
                              <Text as="span" type="inherit">
                                {row.event.txHash.startsWith("0x")
                                  ? "BaseScan"
                                  : "Explorer"}
                              </Text>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </HStack>
                      </HStack>
                    </Card>
                  ))}
                </VStack>
              )}
            </VStack>
          </Card>

          {/* Collapsible Network Verification Tools Accordion */}
          <VStack
            width="100%"
            className="overflow-hidden rounded-2xl border border-[#E9E9EE] bg-white"
          >
            <button
              type="button"
              suppressHydrationWarning
              aria-expanded={showNetworkTools}
              onClick={() => setShowNetworkTools((prev) => !prev)}
              className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-[#F8F9FA]"
            >
              <HStack align="center" gap={3}>
                <Wrench className="h-4 w-4 text-[#5E5CE6]" />
                <VStack gap={0}>
                  <Text size="sm" weight="semibold" className="text-[#111113]">
                    Network Verification Tools
                  </Text>
                  <Text size="xsm" className="text-[#475569]">
                    Cross-chain Circle attestation lookup and Stellar anchor discovery
                  </Text>
                </VStack>
              </HStack>
              <ChevronDown
                className={`h-4 w-4 text-[#475569] transition-transform ${
                  showNetworkTools ? "rotate-180" : ""
                }`}
              />
            </button>

            {showNetworkTools && (
              <VStack
                gap={5}
                padding={5}
                className="border-t border-[#E9E9EE] bg-[#F8F9FA]"
              >
                <Grid
                  columns={{ minWidth: 280, max: 2 }}
                  width="100%"
                  gap={5}
                  align="stretch"
                >
                  {/* Cross-Chain Attestation Lookup */}
                  <Card padding={5} elevation="none" className="bg-white">
                    <VStack gap={4} justify="between" className="h-full" width="100%">
                      <VStack gap={4} width="100%">
                        <HStack
                          align="center"
                          justify="between"
                          wrap="wrap"
                          gap={2}
                        >
                          <HStack align="center" gap={2}>
                            <Globe className="h-4 w-4 text-[#5E5CE6]" />
                            <Heading
                              level={2}
                              className="text-base font-medium text-[#111113]"
                            >
                              Cross-Chain Attestation Lookup
                            </Heading>
                          </HStack>
                          {latestHashSuggestion && (
                            <Badge variant="green" label="Latest Hash Loaded" />
                          )}
                        </HStack>

                        <Grid
                          columns={{ minWidth: 140, max: 2 }}
                          width="100%"
                          gap={3}
                        >
                          <Selector
                            label="Source Chain"
                            options={LOOKUP_SOURCE_OPTIONS}
                            value={sourceKey}
                            onChange={(val) => {
                              if (val) setSourceKeyOverride(val as LookupSourceKey);
                            }}
                            width="100%"
                          />
                          <TextInput
                            label="Amount (USDC)"
                            value={cctpAmount}
                            onChange={setCctpAmountOverride}
                            placeholder="25"
                            inputMode="decimal"
                            width="100%"
                          />
                        </Grid>

                        <TextInput
                          label="Source Transfer Hash"
                          value={burnTxHash}
                          onChange={setBurnTxHashOverride}
                          placeholder="Paste Stellar or EVM transfer hash..."
                          width="100%"
                        />

                        <Button
                          variant="primary"
                          size="sm"
                          label={
                            cctpLoading
                              ? "Checking Circle Iris V2..."
                              : "Check Transfer Status"
                          }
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
                                : cctpAttestation.status === "error"
                                  ? "error"
                                  : "info"
                            }
                            title={
                              cctpAttestation.status === "complete"
                                ? "Transfer Verification Ready"
                                : "Pending Verification"
                            }
                            description={cctpAttestation.note}
                          />
                        )}
                      </VStack>

                      <Text size="xsm" className="text-[#475569]">
                        Pre-filled with latest transfer ({burnTxHash ? shortAddress(burnTxHash, 6, 6) : "none yet"}).
                      </Text>
                    </VStack>
                  </Card>

                  {/* Stellar Anchor Discovery */}
                  <Card padding={5} elevation="none" className="bg-white">
                    <VStack gap={4} justify="between" className="h-full" width="100%">
                      <VStack gap={4} width="100%">
                        <HStack align="center" gap={2}>
                          <CreditCard className="h-4 w-4 text-[#5E5CE6]" />
                          <Heading
                            level={2}
                            className="text-base font-medium text-[#111113]"
                          >
                            Stellar Anchor Discovery
                          </Heading>
                        </HStack>

                        <Grid
                          columns={{ minWidth: 140, max: 2 }}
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
                            onChange={setSepAmount}
                            placeholder="50"
                            inputMode="decimal"
                            width="100%"
                          />
                        </Grid>

                        <Button
                          variant="secondary"
                          size="sm"
                          label={
                            sepLoading
                              ? "Checking stellar.toml..."
                              : "Verify Anchor Endpoints"
                          }
                          isLoading={sepLoading}
                          onClick={() => void handleCheckFiatPartner()}
                          width="100%"
                        />

                        {sepError && <Banner status="warning" title={sepError} />}

                        {sepToml && (
                          <Card
                            padding={3}
                            variant="muted"
                            className="rounded-xl border border-[#E9E9EE] bg-[#F8F9FA]"
                          >
                            <VStack gap={1.5} width="100%">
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
                                  {sepToml.homeDomain}
                                </Text>
                                <Badge
                                  variant={sepToml.reachable ? "green" : "red"}
                                  label={sepToml.reachable ? "Reachable" : "Offline"}
                                />
                              </HStack>
                              {sepToml.transferServerSep24 && (
                                <Text
                                  size="xsm"
                                  className="break-all font-mono text-[#475569]"
                                >
                                  SEP-24: {sepToml.transferServerSep24}
                                </Text>
                              )}
                            </VStack>
                          </Card>
                        )}
                      </VStack>

                      {sepPreview && (
                        <Text size="xsm" className="text-[#475569]">
                          SEP-45 Preview: ${sepPreview.amountUsdc} USD to USDC ({sepPreview.anchor.homeDomain})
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

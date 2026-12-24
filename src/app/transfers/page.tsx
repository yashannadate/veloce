"use client";

import React, { useMemo, useState } from "react";
import NextLink from "next/link";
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
  CreditCard,
  Globe,
  ShieldCheck,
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
  SEP_ANCHOR_DIRECTORY,
  buildSep45SessionPreview,
  type AnchorTomlDiscoveryResult,
} from "@/lib/sep45";
import {
  DEFAULT_DEMO_VAULT_ID,
  recordPublicSessionEvent,
} from "@/lib/orchestrator";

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
  const [routerAmount, setRouterAmount] = useState("25");
  const [routerRecipient, setRouterRecipient] = useState("");
  const [routerMaxFee, setRouterMaxFee] = useState("0.01");
  const [cctpLoading, setCctpLoading] = useState(false);
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [cctpError, setCctpError] = useState<string | null>(null);

  const [sepAnchorId, setSepAnchorId] = useState(SEP_ANCHOR_DIRECTORY[0].id);
  const [sepAmount, setSepAmount] = useState("50");
  const [sepLoading, setSepLoading] = useState(false);
  const [sepToml, setSepToml] = useState<AnchorTomlDiscoveryResult | null>(null);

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
        throw new Error(json.error || "Unable to query bridge attestation service");
      }
      setCctpAttestation(json.data);
      if (smartAccountId) {
        await recordPublicSessionEvent({
          smartAccountId,
          cctpBurnTxHash: burnTxHash.trim(),
          cctpSourceDomain: domain,
          event: {
            kind: "cctp_resumed",
            title: json.data.status === "complete" ? "Circle Attestation Ready" : "Pending / Unresolved",
            detail: json.data.status === "complete"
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
            <VStack gap={2} maxWidth={640}>
              <HStack align="center" gap={2}>
                <Badge
                  variant="neutral"
                  label="Add Funds"
                  icon={<Globe className="h-3.5 w-3.5 text-[#060615]" />}
                />
              </HStack>
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Cross-Chain Bridge{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  &amp; Fiat On-Ramp
                </Text>
              </Heading>
              <Text size="sm" as="p" className="text-base leading-relaxed text-[#475569]">
                Verify cross-chain USDC transfers across supported test networks or check live fiat on-ramp partners for your Passkey Wallet.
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

          {/* 2-Column Dedicated Workspace */}
          <Grid
            columns={{ minWidth: 320, max: 2 }}
            width="100%"
            gap={8}
            align="stretch"
          >
            {/* Left Card: Cross-Chain USDC Bridge */}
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
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Cross-Chain USDC Bridge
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
                      title={cctpAttestation.status === "complete"
                        ? "Circle Attestation Ready"
                        : "Pending / Unresolved"}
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
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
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

          <Card padding={6} elevation="none">
            <VStack gap={5} width="100%">
              <VStack gap={2}>
                <Heading level={2}>Stellar to Base Sepolia</Heading>
                <Text size="sm" color="secondary">
                  Prepare a CCTP V2 burn from your passkey smart account through the deployed VeloceRouter.
                </Text>
              </VStack>

              <Grid columns={{ minWidth: 200, max: 3 }} width="100%" gap={3}>
                <TextInput
                  label="Amount (USDC)"
                  value={routerAmount}
                  onChange={setRouterAmount}
                  inputMode="decimal"
                  width="100%"
                />
                <TextInput
                  label="Base Sepolia Recipient"
                  value={routerRecipient}
                  onChange={setRouterRecipient}
                  placeholder="0x…"
                  inputMode="text"
                  width="100%"
                />
                <TextInput
                  label="Maximum CCTP Fee (USDC)"
                  value={routerMaxFee}
                  onChange={setRouterMaxFee}
                  inputMode="decimal"
                  width="100%"
                />
              </Grid>

              <Text size="sm" color="secondary">
                Amount and fee support up to 6 decimal places. The passkey authorizes the router and its nested USDC transfer; the router handles Circle approval internally.
              </Text>

              {isOwnerConnected ? (
                <Button
                  variant="primary"
                  label="Authorize and Initiate Bridge"
                  isLoading={busyAction === "routerBridge"}
                  onClick={() =>
                    void routerBridgeAction({
                      amountUsdc: routerAmount,
                      recipientEvmAddress: routerRecipient,
                      maxCctpFeeUsdc: routerMaxFee,
                    })
                  }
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

              <Text size="xsm" color="secondary">
                This action submits a Stellar Testnet bridge transaction after passkey approval. Base Sepolia settlement still depends on Circle attestation and has not been proven end to end.
              </Text>
            </VStack>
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

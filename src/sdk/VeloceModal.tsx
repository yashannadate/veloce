"use client";

import React, { useMemo, useState } from "react";
import NextLink from "next/link";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { HStack } from "@astryxdesign/core/HStack";
import { Link as AstryxLink } from "@astryxdesign/core/Link";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  CreditCard,
  Fingerprint,
  Globe,
  Landmark,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { VeloceLogo } from "@/components/VeloceLogo";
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
  DEFAULT_RULE_TTL_LEDGERS,
  formatStroopsToUsdc,
  recordPublicSessionEvent,
  stellarExpertTxUrl,
  type BrowserSessionSignerState,
  type SmartAccountSnapshot,
} from "@/lib/orchestrator";

export type VeloceTabKey = "passkey" | "cctp" | "sep";

export interface VeloceWidgetProps {
  smartAccountId?: string;
  snapshot?: SmartAccountSnapshot | null;
  sessionSigner: BrowserSessionSignerState;
  activeTab: VeloceTabKey;
  onTabChange: (tab: VeloceTabKey) => void;
  busyAction: string | null;
  onCreateWallet: () => Promise<void>;
  onReconnectWallet: () => Promise<void>;
  onSetupDualRules: (capUsdc: string, ttlLedgers: number) => Promise<void>;
  onSessionDeposit: (amountUsdc: string) => Promise<void>;
  onRevokeRules: () => Promise<void>;
  onStatusMessage?: (msg: {
    tone: "success" | "error" | "info";
    title: string;
    detail: string;
    txHash?: string;
  }) => void;
}

export function VeloceCheckoutWidget({
  smartAccountId,
  snapshot,
  activeTab,
  onTabChange,
  busyAction,
  onCreateWallet,
  onReconnectWallet,
  onSetupDualRules,
  onSessionDeposit,
  onRevokeRules,
  onStatusMessage,
}: VeloceWidgetProps) {
  const [capInput, setCapInput] = useState("100");
  const [depositInput, setDepositInput] = useState("2");

  const [cctpChain, setCctpChain] = useState<CctpChainKey>("base-sepolia");
  const [cctpAmount, setCctpAmount] = useState("25");
  const [burnTxHash, setBurnTxHash] = useState("");
  const [cctpLoading, setCctpLoading] = useState(false);
  const [cctpAttestation, setCctpAttestation] =
    useState<CctpAttestationResult | null>(null);
  const [cctpError, setCctpError] = useState<string | null>(null);

  const [sepAnchorId, setSepAnchorId] = useState(SEP_ANCHOR_DIRECTORY[0].id);
  const [sepAmount, setSepAmount] = useState("50");
  const [sepMethod, setSepMethod] = useState<
    "debit_card" | "bank_ach" | "sepa_instant"
  >("debit_card");
  const [sepLoading, setSepLoading] = useState(false);
  const [sepToml, setSepToml] = useState<AnchorTomlDiscoveryResult | null>(null);

  const policy = snapshot?.policyConfig;
  const maxCap = policy?.maxCapStroops ?? 0n;
  const spent = policy?.spentStroops ?? 0n;
  const spentPct =
    maxCap > 0n
      ? Math.min(100, Number((spent * 10000n) / maxCap) / 100)
      : 0;

  const targetAccountForPreview =
    smartAccountId || "CDZVZSUALLPJI5E65BC4SPGH3PQZ5URKBPZUMJYZ35MKQ5U62ZFRIKVY";

  const cctpPreview = useMemo(() => {
    try {
      return buildCctpForwarderPreview({
        sourceChainKey: cctpChain,
        stellarRecipient: targetAccountForPreview,
        demoVaultId: DEFAULT_DEMO_VAULT_ID,
        amountUsdc: cctpAmount || "1",
        burnTxHash: burnTxHash || undefined,
      });
    } catch {
      return null;
    }
  }, [cctpChain, targetAccountForPreview, cctpAmount, burnTxHash]);

  const sepPreview = useMemo(() => {
    try {
      return buildSep45SessionPreview({
        anchorId: sepAnchorId,
        smartAccountId: targetAccountForPreview,
        amountUsdc: sepAmount || "50",
        paymentMethod: sepMethod,
      });
    } catch {
      return null;
    }
  }, [sepAnchorId, targetAccountForPreview, sepAmount, sepMethod]);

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

  async function handleLookupCctpAttestation() {
    setCctpError(null);
    setCctpAttestation(null);
    const domain = CCTP_SOURCE_CHAINS[cctpChain].domainId;
    if (!burnTxHash.trim()) {
      setCctpError("Paste a source transaction hash to check attestation status.");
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
        throw new Error(json.error || "Unable to reach bridge attestation service");
      }
      setCctpAttestation(json.data);
      if (smartAccountId) {
        await recordPublicSessionEvent({
          smartAccountId,
          cctpBurnTxHash: burnTxHash.trim(),
          cctpSourceDomain: domain,
          event: {
            kind: "cctp_resumed",
            title: `Cross-Chain Bridge Checked (${CCTP_SOURCE_CHAINS[cctpChain].label})`,
            detail: "Looked up live cross-chain bridge attestation readiness.",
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

  async function handleDiscoverSepAnchor() {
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
              title: `Fiat Partner Verified (${selected.name})`,
              detail: json.data.reachable
                ? "Verified live fiat anchor service availability."
                : "Fiat anchor currently offline.",
              status: json.data.reachable ? "info" : "blocked",
            },
          });
        }
        onStatusMessage?.({
          tone: json.data.reachable ? "info" : "error",
          title: selected.name,
          detail: json.data.reachable
            ? "Fiat anchor availability confirmed."
            : json.data.error || "Could not reach fiat partner.",
        });
      }
    } finally {
      setSepLoading(false);
    }
  }

  const policyBadge =
    snapshot?.policyBadgeStatus === "ACTIVE" ? (
      <Badge
        variant="success"
        label="Policy Active"
        icon={<StatusDot variant="success" label="Active" isPulsing />}
      />
    ) : snapshot?.policyBadgeStatus === "PARTIAL" ? (
      <Badge
        variant="warning"
        label="Partial Policy"
        icon={<StatusDot variant="warning" label="Partial" />}
      />
    ) : (
      <Badge
        variant="neutral"
        label="No Active Policy"
        icon={<StatusDot variant="neutral" label="Inactive" />}
      />
    );

  return (
    <Card padding={0} elevation="none">
      <VStack
        gap={0}
        className="rounded-2xl border border-[#E9E9EE] bg-[#FFFFFF] overflow-hidden"
      >
        {/* Header Balance Strip */}
        <VStack
          gap={4}
          padding={5}
          className="border-b border-[#E9E9EE] bg-[#F7F7FA]"
        >
          <HStack align="center" justify="between" gap={2} wrap="wrap">
            <HStack align="center" gap={3}>
              <VeloceLogo variant="icon" height={36} />
              <VStack gap={0.5}>
                <Text weight="semibold" size="sm" className="text-[#060615]">
                  Passkey Smart Wallet
                </Text>
                <Text size="xsm" className="text-[#7C7C84]">
                  {smartAccountId
                    ? "Biometric wallet connected • Zero gas"
                    : "No wallet connected"}
                </Text>
              </VStack>
            </HStack>

            {policyBadge}
          </HStack>

          <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
            <Card padding={3} variant="default">
              <VStack gap={1}>
                <Text size="xsm" className="text-[#7C7C84]">
                  Wallet Balance
                </Text>
                <HStack align="center" justify="between">
                  <Text
                    size="2xl"
                    weight="medium"
                    hasTabularNumbers
                    className="text-[#060615]"
                  >
                    $
                    {snapshot
                      ? formatStroopsToUsdc(snapshot.usdcBalanceStroops, 2)
                      : "0.00"}
                  </Text>
                  <Text size="2xs" className="text-[#7C7C84]">
                    USDC
                  </Text>
                </HStack>
              </VStack>
            </Card>

            <Card padding={3} variant="default">
              <VStack gap={1}>
                <Text size="xsm" className="text-[#7C7C84]">
                  Vault Balance
                </Text>
                <HStack align="center" justify="between">
                  <Text
                    size="2xl"
                    weight="medium"
                    hasTabularNumbers
                    className="text-[#0000EE]"
                  >
                    $
                    {snapshot
                      ? formatStroopsToUsdc(snapshot.vaultBalanceStroops, 2)
                      : "0.00"}
                  </Text>
                  <Text size="2xs" className="text-[#7C7C84]">
                    USDC
                  </Text>
                </HStack>
              </VStack>
            </Card>
          </Grid>
        </VStack>

        {/* Astryx TabList */}
        <TabList
          value={activeTab}
          onChange={(next) => onTabChange(next as VeloceTabKey)}
          layout="fill"
          size="sm"
          hasDivider
        >
          <Tab
            value="passkey"
            label="Wallet & Policy"
            icon={<ShieldCheck className="h-3.5 w-3.5" />}
          />
          <Tab
            value="cctp"
            label="Cross-Chain"
            icon={<Globe className="h-3.5 w-3.5" />}
          />
          <Tab
            value="sep"
            label="Fiat On-Ramp"
            icon={<CreditCard className="h-3.5 w-3.5" />}
          />
        </TabList>

        {/* Tab Body */}
        <VStack gap={4} padding={5}>
          {activeTab === "passkey" && (
            <VStack gap={4}>
              {!smartAccountId ? (
                <Card padding={4} variant="muted">
                  <VStack gap={3}>
                    <Text size="sm" color="secondary">
                      Create a new biometric passkey wallet or reconnect your existing wallet in seconds with zero gas required.
                    </Text>
                    <Grid columns={{ minWidth: 150, max: 2 }} width="100%" gap={2}>
                      <Button
                        variant="primary"
                        label="Create Wallet"
                        icon={<Fingerprint className="h-4 w-4" />}
                        isLoading={busyAction === "createWallet"}
                        isDisabled={
                          busyAction !== null && busyAction !== "createWallet"
                        }
                        onClick={() => void onCreateWallet()}
                        width="100%"
                      />
                      <Button
                        variant="secondary"
                        label="Reconnect"
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        isLoading={busyAction === "reconnectWallet"}
                        isDisabled={
                          busyAction !== null && busyAction !== "reconnectWallet"
                        }
                        onClick={() => void onReconnectWallet()}
                        width="100%"
                      />
                    </Grid>
                  </VStack>
                </Card>
              ) : (
                <VStack gap={4}>
                  {/* Policy Guard Visualizer Card */}
                  <Card padding={4} variant="muted">
                    <VStack gap={3}>
                      <HStack align="center" gap={1.5} wrap="wrap">
                        <Text
                          as="span"
                          type="inherit"
                          className="inline-flex items-center rounded-full bg-neutral-900/5 px-2.5 py-0.5 text-[11px] font-medium text-[#475569]"
                        >
                          Session Key
                        </Text>
                        <ArrowRight className="h-3.5 w-3.5 text-[#71717A]" />
                        <Text
                          as="span"
                          type="inherit"
                          className="inline-flex items-center gap-1 rounded-full bg-[#5E5CE6]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#5E5CE6]"
                        >
                          <Lock className="h-3 w-3 shrink-0" />
                          Spending Guardrail
                        </Text>
                        <ArrowRight className="h-3.5 w-3.5 text-[#71717A]" />
                        <Text
                          as="span"
                          type="inherit"
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700"
                        >
                          <Landmark className="h-3 w-3 shrink-0" />
                          Protected Vault
                        </Text>
                      </HStack>

                      <VStack gap={1.5}>
                        <HStack align="center" justify="between">
                          <Text size="xsm" color="secondary">
                            Spending Cap Usage
                          </Text>
                          <Text size="xsm" weight="semibold" hasTabularNumbers>
                            {policy?.installed
                              ? `$${formatStroopsToUsdc(spent)} / $${formatStroopsToUsdc(maxCap)} USDC`
                              : "Not Activated"}
                          </Text>
                        </HStack>
                        <ProgressBar
                          label="Spending Cap Usage"
                          value={
                            policy?.installed
                              ? Math.max(spentPct, spent > 0n ? 4 : 0)
                              : 0
                          }
                          max={100}
                          isLabelHidden
                          variant={
                            policy?.installed && spent >= maxCap
                              ? "warning"
                              : "accent"
                          }
                        />
                      </VStack>
                    </VStack>
                  </Card>

                  {snapshot?.policyBadgeStatus !== "ACTIVE" ? (
                    <VStack gap={3}>
                      <TextInput
                        label="Authorized Spending Cap (USDC)"
                        value={capInput}
                        onChange={(val) => setCapInput(val)}
                        placeholder="100"
                        width="100%"
                      />
                      <Button
                        variant="primary"
                        label="Authorize Spending Policy"
                        icon={<ShieldCheck className="h-4 w-4" />}
                        isLoading={busyAction === "setupDualRules"}
                        isDisabled={
                          busyAction !== null && busyAction !== "setupDualRules"
                        }
                        onClick={() =>
                          void onSetupDualRules(
                            capInput,
                            DEFAULT_RULE_TTL_LEDGERS
                          )
                        }
                        width="100%"
                      />
                    </VStack>
                  ) : (
                    <VStack gap={3}>
                      <HStack align="end" gap={2} wrap="wrap">
                        <VStack className="flex-1 min-w-[120px]">
                          <TextInput
                            label="Quick Vault Deposit (USDC)"
                            value={depositInput}
                            onChange={(val) => setDepositInput(val)}
                            placeholder="2"
                            width="100%"
                          />
                        </VStack>
                        <Button
                          variant="primary"
                          label="Quick Deposit"
                          icon={<Zap className="h-3.5 w-3.5" />}
                          isLoading={busyAction === "sessionDeposit"}
                          isDisabled={
                            busyAction !== null &&
                            busyAction !== "sessionDeposit"
                          }
                          onClick={() => void onSessionDeposit(depositInput)}
                        />
                      </HStack>

                      <Divider />

                      <Button
                        variant="destructive"
                        label="Revoke Automated Access"
                        icon={<ShieldAlert className="h-3.5 w-3.5" />}
                        isLoading={busyAction === "revokeRules"}
                        isDisabled={
                          busyAction !== null && busyAction !== "revokeRules"
                        }
                        onClick={() => void onRevokeRules()}
                        width="100%"
                      />
                    </VStack>
                  )}
                </VStack>
              )}
            </VStack>
          )}

          {activeTab === "cctp" && (
            <VStack gap={3}>
              <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                <Selector
                  label="Source Network"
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
                  width="100%"
                />
              </Grid>

              <TextInput
                label="Resume Transfer from Burn Hash"
                value={burnTxHash}
                onChange={(val) => setBurnTxHash(val)}
                placeholder="Paste source burn transaction hash"
                width="100%"
              />

              <Button
                variant="primary"
                label="Check Bridge Attestation"
                icon={<Globe className="h-3.5 w-3.5" />}
                isLoading={cctpLoading}
                onClick={() => void handleLookupCctpAttestation()}
                width="100%"
              />

              {cctpError && (
                <Banner status="warning" title={cctpError} />
              )}

              {cctpAttestation && (
                <Banner
                  status={
                    cctpAttestation.status === "complete" ? "success" : "info"
                  }
                  title={`Attestation Status: ${cctpAttestation.status.replace("_", " ").toUpperCase()}`}
                  description={
                    cctpAttestation.status === "complete"
                      ? "Cross-chain transfer attestation verified and ready."
                      : "Waiting for source network confirmations."
                  }
                />
              )}

              {cctpPreview && (
                <Card padding={3} variant="muted">
                  <VStack gap={1}>
                    <Text size="xsm" weight="semibold">
                      Direct Route: {cctpPreview.sourceChain.label} → Stellar Vault
                    </Text>
                    <Text size="xsm" color="secondary">
                      Estimated settlement: ~
                      {cctpPreview.sourceChain.estimatedFinalitySeconds}s
                    </Text>
                  </VStack>
                </Card>
              )}
            </VStack>
          )}

          {activeTab === "sep" && (
            <VStack gap={3}>
              <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={3}>
                <Selector
                  label="Anchor Provider"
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
                  width="100%"
                />
              </Grid>

              <SegmentedControl
                label="Payment Method"
                value={sepMethod}
                onChange={(val) =>
                  setSepMethod(val as "debit_card" | "bank_ach" | "sepa_instant")
                }
                layout="fill"
                size="sm"
              >
                <SegmentedControlItem
                  value="debit_card"
                  label="Card"
                  icon={<CreditCard className="h-3.5 w-3.5" />}
                />
                <SegmentedControlItem
                  value="bank_ach"
                  label="Bank ACH"
                  icon={<Building2 className="h-3.5 w-3.5" />}
                />
                <SegmentedControlItem
                  value="sepa_instant"
                  label="SEPA"
                  icon={<Sparkles className="h-3.5 w-3.5" />}
                />
              </SegmentedControl>

              <Button
                variant="primary"
                label="Verify Fiat Partner Availability"
                icon={<BadgeCheck className="h-3.5 w-3.5" />}
                isLoading={sepLoading}
                onClick={() => void handleDiscoverSepAnchor()}
                width="100%"
              />

              {sepToml && (
                <Card padding={3} variant="muted">
                  <HStack align="center" justify="between">
                    <Text size="xsm" weight="medium">
                      {sepToml.homeDomain}
                    </Text>
                    <Badge
                      variant={sepToml.reachable ? "success" : "warning"}
                      label={sepToml.reachable ? "Available" : "Offline"}
                    />
                  </HStack>
                </Card>
              )}

              {sepPreview && (
                <Card padding={3} variant="muted">
                  <Text size="xsm" color="secondary">
                    Estimated output: ~{sepPreview.amountUsdc} USDC settled directly into your smart wallet.
                  </Text>
                </Card>
              )}
            </VStack>
          )}
        </VStack>
      </VStack>
    </Card>
  );
}

export interface VeloceModalProps
  extends Omit<VeloceWidgetProps, "activeTab" | "onTabChange"> {
  open: boolean;
  onClose: () => void;
  defaultTab?: VeloceTabKey;
  lastTxHash?: string;
}

export function VeloceModal({
  open,
  onClose,
  defaultTab = "passkey",
  lastTxHash,
  ...widgetProps
}: VeloceModalProps) {
  const [tabSelection, setTabSelection] = useState<{
    base: VeloceTabKey;
    value: VeloceTabKey;
  } | null>(null);

  const tab =
    tabSelection && tabSelection.base === defaultTab
      ? tabSelection.value
      : defaultTab;

  return (
    <Dialog
      isOpen={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          setTabSelection(null);
          onClose();
        }
      }}
      width={540}
      padding={4}
      purpose="info"
    >
      <VStack gap={4}>
        <HStack align="center" justify="between" width="100%">
          <VeloceLogo variant="accent" height={22} />
          <Badge variant="neutral" label="Non-Custodial Checkout" />
        </HStack>

        <DialogHeader
          title="Veloce Checkout"
          subtitle="Non-custodial passkey wallet, spending policy & cross-chain funding"
          onOpenChange={(isOpen) => {
            if (!isOpen) {
              setTabSelection(null);
              onClose();
            }
          }}
          hasDivider
        />

        <VeloceCheckoutWidget
          {...widgetProps}
          activeTab={tab}
          onTabChange={(next) =>
            setTabSelection({ base: defaultTab, value: next })
          }
        />

        {lastTxHash && (
          <Banner
            status="success"
            title="Transaction Confirmed"
            endContent={
              <AstryxLink
                href={stellarExpertTxUrl(lastTxHash)}
                isExternalLink
                weight="medium"
              >
                View Receipt
              </AstryxLink>
            }
          />
        )}

        <Divider />

        <HStack
          align="center"
          justify="between"
          wrap="wrap"
          gap={3}
          width="100%"
          className="rounded-xl bg-[#F7F6FA] px-3.5 py-2.5"
        >
          <NextLink
            href="/wallet"
            onClick={() => {
              setTabSelection(null);
              onClose();
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#111113] transition hover:text-[#5E5CE6] no-underline"
          >
            Open Wallet &amp; Vault →
          </NextLink>
          <NextLink
            href="/policy"
            onClick={() => {
              setTabSelection(null);
              onClose();
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#5E5CE6] transition hover:underline no-underline"
          >
            Open Policy &amp; Sessions →
          </NextLink>
        </HStack>
      </VStack>
    </Dialog>
  );
}

export default VeloceModal;

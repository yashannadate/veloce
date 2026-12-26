"use client";

import React, { useState } from "react";
import NextLink from "next/link";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Section } from "@astryxdesign/core/Section";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Fingerprint,
  KeyRound,
  Landmark,
  Lock,
  PauseCircle,
  Shield,
  ShieldCheck,
} from "lucide-react";
import { VeloceShell } from "@/components/VeloceShell";
import { useVeloce } from "@/components/VeloceProvider";
import {
  DEFAULT_RULE_TTL_LEDGERS,
  formatStroopsToUsdc,
  stellarExpertTxUrl,
} from "@/lib/orchestrator";

const LIMIT_PRESETS = ["10", "25", "50", "100"] as const;

export default function SpendingLimitsPage() {
  const {
    isOwnerConnected,
    snapshot,
    busyAction,
    banner,
    createWalletAction,
    reconnectWalletAction,
    setupPolicyAction,
    revokePolicyAction,
  } = useVeloce();

  const [capUsdc, setCapUsdc] = useState("25");
  const [ttlHours, setTtlHours] = useState("24");
  const [approvedContactsOnly, setApprovedContactsOnly] = useState(true);

  const isLimitActive =
    snapshot?.policyBadgeStatus === "ACTIVE" ||
    Boolean(snapshot?.usdcRule && snapshot?.policyConfig.installed);

  const maxCap = snapshot?.policyConfig.maxCapStroops ?? 0n;
  const spent = snapshot?.policyConfig.spentStroops ?? 0n;
  const remaining = maxCap > spent ? maxCap - spent : 0n;
  const maxCapLabel = formatStroopsToUsdc(maxCap, 0);
  const progressPct =
    maxCap > 0n
      ? Math.min(100, Number((spent * 10000n) / maxCap) / 100)
      : 0;

  // ~720 ledgers per hour on Stellar (~5s ledger close)
  const parsedHours = Math.max(1, Number.parseFloat(ttlHours) || 24);
  const computedTtlLedgers = Math.max(
    100,
    Math.round(parsedHours * 720) || DEFAULT_RULE_TTL_LEDGERS
  );

  const remainingLedgers =
    snapshot?.policyConfig.expiryLedger && snapshot.latestLedger
      ? Math.max(0, snapshot.policyConfig.expiryLedger - snapshot.latestLedger)
      : 0;
  const remainingHoursApprox = (remainingLedgers / 720).toFixed(1);

  const parsedCustomCap = Number.parseFloat(capUsdc.trim());
  const isCapValid = Number.isFinite(parsedCustomCap) && parsedCustomCap > 0;

  const statusBadge = isLimitActive ? (
    <Badge
      variant="success"
      label={`Active - Up to $${maxCapLabel}/day`}
      icon={<StatusDot variant="success" label="Active" isPulsing />}
    />
  ) : (
    <Badge
      variant="neutral"
      label="Paused"
      icon={<StatusDot variant="neutral" label="Paused" />}
    />
  );

  return (
    <VeloceShell theme="light">
      <Section variant="transparent" padding={0}>
        <VStack
          maxWidth={1220}
          width="100%"
          paddingInline={4}
          paddingBlock={8}
          gap={8}
          className="mx-auto min-w-0 max-w-full overflow-x-hidden sm:px-6 sm:py-10"
        >
          {/* Dedicated Page Header */}
          <HStack
            align="end"
            justify="between"
            wrap="wrap"
            gap={4}
            width="100%"
            className="border-b border-[#E9E9EE] pb-6"
          >
            <VStack gap={2} maxWidth={640} className="min-w-0">
              <Badge
                variant="neutral"
                label="Spending Limits"
                icon={<Shield className="h-3.5 w-3.5 text-[#5E5CE6]" />}
              />
              <Heading
                level={1}
                className="text-3xl font-normal leading-[1.12] tracking-[-0.03em] text-[#111113] sm:text-4xl"
              >
                Spending{" "}
                <Text as="span" type="inherit" className="text-neutral-400">
                  Limits
                </Text>
              </Heading>
              <Text
                size="sm"
                as="p"
                className="text-base leading-relaxed text-[#475569]"
              >
                Set how much USDC can move each day under on-chain protection, or pause your limit anytime with one passkey tap.
              </Text>
            </VStack>

            <Button
              as={NextLink}
              href="/wallet"
              variant="secondary"
              size="sm"
              label="Wallet & Vault"
              endContent={<ArrowRight className="h-3.5 w-3.5" />}
            />
          </HStack>

          {/* 2-Column Spending Limit Status + Controls Grid */}
          <Grid
            columns={{ minWidth: 290, max: 2 }}
            width="100%"
            gap={6}
            align="start"
          >
            {/* Left Column: Current Spending Limit Card */}
            <Card padding={6} elevation="none" className="bg-white">
              <VStack gap={5} width="100%">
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
                      className="h-10 w-10 shrink-0 rounded-xl border border-indigo-100 bg-[#F3F0FF] text-[#5E5CE6]"
                    >
                      <ShieldCheck className="h-5 w-5" />
                    </VStack>
                    <VStack gap={0.5}>
                      <Heading
                        level={2}
                        className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                      >
                        Spending Limit Status
                      </Heading>
                      <Text size="xsm" className="text-[#475569]">
                        Live protection enforced on-chain
                      </Text>
                    </VStack>
                  </HStack>

                  {statusBadge}
                </HStack>

                <Card padding={4} variant="muted" className="bg-[#F8F9FA]">
                  <VStack gap={3} width="100%">
                    <HStack align="center" justify="between" width="100%">
                      <Text size="xsm" color="secondary">
                        Daily Allowance Used
                      </Text>
                      <Text size="xsm" weight="semibold" hasTabularNumbers>
                        {isLimitActive
                          ? `$${formatStroopsToUsdc(spent)} / $${formatStroopsToUsdc(maxCap)} USDC`
                          : "$0.00 / $0.00 USDC"}
                      </Text>
                    </HStack>

                    <ProgressBar
                      label="Daily Spending Allowance"
                      value={
                        isLimitActive
                          ? Math.max(progressPct, spent > 0n ? 4 : 0)
                          : 0
                      }
                      max={100}
                      isLabelHidden
                      variant={
                        isLimitActive && spent >= maxCap ? "warning" : "accent"
                      }
                    />

                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      width="100%"
                    >
                      <Text size="xsm" color="secondary" hasTabularNumbers>
                        Remaining:{" "}
                        <Text weight="semibold" color="primary">
                          ${formatStroopsToUsdc(remaining)} USDC
                        </Text>
                      </Text>
                      <Badge
                        variant="neutral"
                        label={
                          isLimitActive && remainingLedgers > 0
                            ? `Resets in ~${remainingHoursApprox} hrs`
                            : "Paused"
                        }
                        icon={<Clock className="h-3 w-3 text-[#060615]" />}
                      />
                    </HStack>
                  </VStack>
                </Card>

                <HStack gap={2} wrap="wrap">
                  <Badge
                    variant="green"
                    label="Daily Cap Enforced"
                    icon={<Lock className="h-3 w-3" />}
                  />
                  <Badge
                    variant="blue"
                    label={
                      approvedContactsOnly
                        ? "Approved Contacts Only"
                        : "Vault-Protected Transfers"
                    }
                    icon={<Landmark className="h-3 w-3" />}
                  />
                </HStack>

                {isLimitActive && (
                  <Button
                    variant="destructive"
                    label={
                      busyAction === "revokeRules"
                        ? "Confirm Passkey to Pause..."
                        : "Pause Spending Limit"
                    }
                    icon={<PauseCircle className="h-4 w-4" />}
                    isLoading={busyAction === "revokeRules"}
                    isDisabled={!isOwnerConnected || busyAction !== null}
                    onClick={() => void revokePolicyAction()}
                    width="100%"
                  />
                )}
              </VStack>
            </Card>

            {/* Right Column: Plain-English Daily Spending Limit Configurator */}
            <Card padding={6} elevation="none" className="bg-white">
              <VStack gap={5} width="100%">
                <VStack gap={1}>
                  <Heading
                    level={2}
                    className="text-lg font-medium tracking-[-0.02em] text-[#111113]"
                  >
                    Configure Daily Spending Limit
                  </Heading>
                  <Text size="sm" as="p" className="leading-relaxed text-[#475569]">
                    Choose a daily cap and approve with one single passkey confirmation.
                  </Text>
                </VStack>

                {!isOwnerConnected && (
                  <VStack
                    width="100%"
                    className="rounded-2xl border border-indigo-100/80 bg-[#F4F3F8] p-4"
                  >
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={3}
                      width="100%"
                    >
                      <HStack align="center" gap={3} className="min-w-0">
                        <VStack
                          align="center"
                          justify="center"
                          className="h-9 w-9 shrink-0 rounded-xl bg-[#5E5CE6] text-white"
                        >
                          <Fingerprint className="h-4 w-4" />
                        </VStack>
                        <VStack gap={0.5} className="min-w-0">
                          <Text size="xsm" weight="semibold" className="text-[#111113]">
                            Passkey sign-in needed
                          </Text>
                          <Text size="2xs" className="text-[#475569]">
                            Sign in or create a passkey wallet to manage your spending limits.
                          </Text>
                        </VStack>
                      </HStack>
                      <HStack gap={2} wrap="wrap">
                        <Button
                          variant="secondary"
                          size="sm"
                          label="Sign In"
                          icon={<KeyRound className="h-3.5 w-3.5" />}
                          isLoading={busyAction === "reconnectWallet"}
                          isDisabled={
                            busyAction !== null &&
                            busyAction !== "reconnectWallet"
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
                      </HStack>
                    </HStack>
                  </VStack>
                )}

                {/* Preset Pills: $10, $25, $50, $100 */}
                <VStack gap={2} width="100%">
                  <Text size="xsm" weight="medium" className="text-[#111113]">
                    Quick Daily Limit Presets
                  </Text>
                  <HStack align="center" gap={2} wrap="wrap">
                    {LIMIT_PRESETS.map((preset) => (
                      <Button
                        key={preset}
                        variant={capUsdc === preset ? "primary" : "secondary"}
                        size="sm"
                        label={`$${preset}/day`}
                        onClick={() => setCapUsdc(preset)}
                      />
                    ))}
                  </HStack>
                </VStack>

                <Grid columns={{ minWidth: 160, max: 2 }} width="100%" gap={4}>
                  <TextInput
                    label="Daily Spending Limit (USDC)"
                    value={capUsdc}
                    onChange={(val) => setCapUsdc(val)}
                    placeholder="25"
                    inputMode="decimal"
                    width="100%"
                  />
                  <TextInput
                    label="Limit Window (Hours)"
                    value={ttlHours}
                    onChange={(val) => setTtlHours(val)}
                    placeholder="24"
                    inputMode="numeric"
                    width="100%"
                  />
                </Grid>

                {/* Approved Contacts Only Toggle */}
                <Card
                  padding={4}
                  variant="muted"
                  className="rounded-2xl border border-[#E9E9EE] bg-[#F8F9FA]"
                >
                  <Switch
                    label="Approved Contacts Only"
                    description="Restricts limit-protected transfers strictly to verified vault and approved destinations."
                    value={approvedContactsOnly}
                    onChange={setApprovedContactsOnly}
                    labelPosition="start"
                    labelSpacing="spread"
                    width="100%"
                  />
                </Card>

                <Card padding={4} variant="muted" className="bg-[#F8F9FA]">
                  <VStack gap={2}>
                    <Text size="sm" weight="semibold" className="text-[#111113]">
                      Protection summary
                    </Text>
                    <HStack align="center" gap={2}>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#5E5CE6]" />
                      <Text size="sm" className="text-[#475569]">
                        Caps daily USDC spending at ${capUsdc || "0"}/day
                      </Text>
                    </HStack>
                    <HStack align="center" gap={2}>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#5E5CE6]" />
                      <Text size="sm" className="text-[#475569]">
                        Expires automatically after ~{parsedHours} hours
                      </Text>
                    </HStack>
                    <HStack align="center" gap={2}>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#5E5CE6]" />
                      <Text size="sm" className="text-[#475569]">
                        Requires strictly one passkey prompt to enable or pause
                      </Text>
                    </HStack>
                  </VStack>
                </Card>

                {banner?.tone === "success" &&
                  (banner.title === "Spending Limit Saved" ||
                    banner.title === "Spending Limit Paused") &&
                  banner.txHash && (
                    <HStack
                      align="center"
                      justify="between"
                      wrap="wrap"
                      gap={2}
                      className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3"
                    >
                      <Text size="xsm" weight="medium" className="text-emerald-900">
                        {banner.title}
                      </Text>
                      <a
                        href={stellarExpertTxUrl(banner.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-[#5E5CE6] underline"
                      >
                        Explorer ↗
                      </a>
                    </HStack>
                  )}

                <Button
                  variant="primary"
                  label={
                    busyAction === "setupDualRules"
                      ? "Confirm Passkey..."
                      : isLimitActive
                        ? "Update Spending Limit"
                        : "Enable Spending Limit"
                  }
                  icon={<ShieldCheck className="h-4 w-4" />}
                  isLoading={busyAction === "setupDualRules"}
                  isDisabled={
                    !isOwnerConnected || !isCapValid || busyAction !== null
                  }
                  onClick={() =>
                    void setupPolicyAction(capUsdc.trim(), computedTtlLedgers)
                  }
                  width="100%"
                />
              </VStack>
            </Card>
          </Grid>
        </VStack>
      </Section>
    </VeloceShell>
  );
}

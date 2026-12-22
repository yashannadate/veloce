"use client";

import Image from "next/image";

export type VeloceLogoVariant = "dark" | "light" | "accent" | "mark" | "icon";

interface VeloceLogoProps {
  variant?: VeloceLogoVariant;
  height?: number;
  className?: string;
}

const ASSET_MAP: Record<
  VeloceLogoVariant,
  { src: string; ratio: number; label: string }
> = {
  dark: {
    src: "/brand/veloce-lockup-dark.svg",
    ratio: 177 / 39,
    label: "Veloce",
  },
  light: {
    src: "/brand/veloce-lockup-light.svg",
    ratio: 177 / 39,
    label: "Veloce",
  },
  accent: {
    src: "/brand/veloce-lockup-accent.svg",
    ratio: 177 / 39,
    label: "Veloce",
  },
  mark: {
    src: "/brand/veloce-mark.svg",
    ratio: 60 / 48,
    label: "Veloce mark",
  },
  icon: {
    src: "/brand/veloce-icon.svg",
    ratio: 1,
    label: "Veloce icon",
  },
};

export function VeloceLogo({
  variant = "accent",
  height = 26,
  className = "",
}: VeloceLogoProps) {
  const asset = ASSET_MAP[variant];
  const width = Math.round(height * asset.ratio);

  return (
    <Image
      src={asset.src}
      alt={asset.label}
      width={width}
      height={height}
      unoptimized
      className={`inline-block shrink-0 select-none ${className}`.trim()}
    />
  );
}

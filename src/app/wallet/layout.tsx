import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Wallet & Vault - Veloce",
};

export default function WalletLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

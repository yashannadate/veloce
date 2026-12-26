import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { AstryxProvider } from "@/components/AstryxProvider";
import { VeloceProvider } from "@/components/VeloceProvider";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title:
    "Veloce - Passkey smart wallets, cross-chain transfers, and guardrails.",
  description:
    "Non-custodial passkey smart wallet infrastructure on Stellar for gasless cross-chain USDC transfers, protected vaults, stealth payments, and on-chain spending guardrails.",
  openGraph: {
    title:
      "Veloce - Passkey smart wallets, cross-chain transfers, and guardrails.",
    description:
      "Non-custodial passkey smart wallet infrastructure on Stellar for gasless cross-chain USDC transfers, protected vaults, stealth payments, and on-chain spending guardrails.",
  },
  twitter: {
    card: "summary_large_image",
    title:
      "Veloce - Passkey smart wallets, cross-chain transfers, and guardrails.",
    description:
      "Non-custodial passkey smart wallet infrastructure on Stellar for gasless cross-chain USDC transfers, protected vaults, stealth payments, and on-chain spending guardrails.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#FFFFFF] text-[#111113] antialiased selection:bg-[#F3F0FF] selection:text-[#111113]"
      >
        <AstryxProvider>
          <VeloceProvider>{children}</VeloceProvider>
        </AstryxProvider>
      </body>
    </html>
  );
}

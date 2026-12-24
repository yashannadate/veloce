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
  title: "Veloce — Passkey Smart Wallets & Spending Guardrails",
  description:
    "Biometric smart wallets, non-custodial spending policies, and automated USDC settlement built for Stellar.",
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

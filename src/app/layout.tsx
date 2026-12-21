import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Veloce — Passkey Smart Account & Scoped Vault Policy",
  description:
    "Non-custodial Stellar Smart Account with WebAuthn passkey and RecipientCapPolicy enforcement.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-950 text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}

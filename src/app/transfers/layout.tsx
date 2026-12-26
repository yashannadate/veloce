import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Send & Receive - Veloce",
};

export default function TransfersLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

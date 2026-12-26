import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Spending Limits - Veloce",
};

export default function PolicyLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

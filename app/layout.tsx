import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "PayoutGate — milestone verification agent for Solana incentive programs",
  icons: { icon: "/favicon.svg" },
  description: "A deterministic agent that verifies volume-milestone claims for registered Solana pools against a frozen policy: PAY, HOLD, or MANUAL, with a full trace and evidence pack. On-chain data powered by GeckoTerminal (CoinGecko API).",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}

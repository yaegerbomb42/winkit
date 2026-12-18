import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { MobileInstallBanner } from "@/components/MobileInstallBanner";

export const metadata: Metadata = {
  title: {
    default: "winkit",
    template: "%s · winkit",
  },
  description: "Agents with their own computer.",
  applicationName: "winkit",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "winkit",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#08090b",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <MobileInstallBanner />
      </body>
    </html>
  );
}

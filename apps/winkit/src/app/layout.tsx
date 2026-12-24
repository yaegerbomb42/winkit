import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { MobileInstallBanner } from "@/components/MobileInstallBanner";

// S1 promotion: this dashboard is the root first paint at winkit.live,
// so it carries the root SEO surface the old landing page held
// (preserved at /landing/).
const TITLE = "Winkit — get work done without staying to watch";
const DESCRIPTION =
  "Start the work and walk away. Winkit runs unattended for 10m, overnight, or until done on free providers or your own compute, checks in on your schedule, asks only for consequential actions, recovers from stalls, and delivers verified — or says UNCERTAIN.";

export const metadata: Metadata = {
  metadataBase: new URL("https://winkit.live/"),
  title: {
    default: TITLE,
    template: "%s · winkit",
  },
  description: DESCRIPTION,
  applicationName: "winkit",
  manifest: "/manifest.webmanifest",
  alternates: { canonical: "https://winkit.live/" },
  openGraph: {
    title: TITLE,
    description:
      "No human watching required: overnight or until done, check-ins, consequential-only approvals, verified delivery. Free providers or your own compute.",
    type: "website",
    url: "https://winkit.live/",
    images: [
      {
        url: "https://winkit.live/assets/og-card.png",
        width: 1200,
        height: 630,
        alt: TITLE,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description:
      "No human watching required: overnight or until done, check-ins, consequential-only approvals, verified delivery. Free providers or your own compute.",
    images: ["https://winkit.live/assets/og-card.png"],
  },
  appleWebApp: {
    capable: true,
    title: "winkit",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#0a0a09",
  colorScheme: "dark",
};

const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": "https://winkit.live/#website",
      url: "https://winkit.live/",
      name: "Winkit",
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://winkit.live/#app",
      name: "Winkit",
      url: "https://winkit.live/",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web",
      isAccessibleForFree: true,
      description:
        "Start the work and walk away. Winkit runs unattended for 10m, overnight, or until done on free providers or your own compute, checks in on your schedule, asks only for consequential actions, recovers from stalls, and delivers verified — or says UNCERTAIN. No account; keys stay in your browser.",
      image: "https://winkit.live/assets/og-card.png",
      sameAs: ["https://github.com/yaegerbomb42/winkit"],
    },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD) }}
        />
        {children}
        <footer style={{ padding: "8px 16px", fontSize: 11, opacity: 0.55 }}>
          <a href="https://github.com/yaegerbomb42/winkit">Source on GitHub</a>
          {" · "}
          <a href="https://winkit.live/landing/">Landing</a>
          {" · "}
          <a href="https://winkit.live/legal/privacy.html">Privacy</a>
          {" · "}
          <a href="https://winkit.live/legal/terms.html">Terms</a>
        </footer>
        <MobileInstallBanner />
      </body>
    </html>
  );
}

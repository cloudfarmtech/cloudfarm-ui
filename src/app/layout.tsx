import type { Metadata } from "next";
import { connection } from "next/server";
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
// Branded sonner toast theme — imported directly here (not via a globals.css
// @import, which Turbopack drops in dev) so it reliably loads in dev AND prod.
// It is the styling contract for src/components/ui/sonner.tsx.
import "../components/ui/sonner-theme.css";
import { Providers } from "./providers";

// CloudFarm brand fonts — IBM Plex Sans / Mono, self-hosted via next/font so
// there is no third-party round trip and no layout shift (next/font ships a
// size-adjusted fallback). The `--font-plex-*` variables feed the
// `--font-body` / `--font-heading` / `--font-mono` tokens in
// src/styles/tokens/typography.css.
const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  variable: "--font-plex-sans",
});
const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
  variable: "--font-plex-mono",
});

export const metadata: Metadata = {
  title: "Cloud Console",
  description: "UI console for your private cloud.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // A CSP nonce is applied during server-side rendering, from the CSP header on
  // the REQUEST. A statically generated page has no request and therefore no
  // nonce, and an enforcing script-src would block Next's own scripts. Awaiting
  // `connection()` opts this tree into dynamic rendering so the nonce exists.
  //
  // The cost is small: the routes this makes dynamic (`/`, `/_not-found`,
  // `/login`, and the `/settings*` pages) are thin client shells — the login
  // form, the 404 page, and settings screens that read their session
  // client-side — so prerendering them would save only a near-empty document.
  // Rendering per request costs a few milliseconds and is exactly what makes
  // the nonce exist.
  await connection();

  return (
    <html
      lang="en"
      className={`h-full ${ibmPlexSans.variable} ${ibmPlexMono.variable}`}
    >
      <body className="min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

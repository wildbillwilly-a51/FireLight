import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { themeInitScript } from "@/lib/theme.ts";
import "./globals.css";
import "./ui.css";

export const metadata: Metadata = {
  title: "FireLight",
  description: "A private reader for your books.",
  manifest: "/manifest.webmanifest",
  applicationName: "FireLight",
  appleWebApp: { capable: true, title: "FireLight", statusBarStyle: "black-translucent" },
  icons: {
    icon: [{ url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  robots: { index: false, follow: false },
};

// No pinch or double-tap zoom: the reader has its own text size, and zooming an
// installed iPhone app left the header and footer too tall afterwards. Some
// browsers ignore these two settings, so globals.css (touch-action) and the
// app (gesture events) also stop zooming.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eeebe5" },
    { media: "(prefers-color-scheme: dark)", color: "#242220" },
  ],
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // The request proxy sets a per-response nonce for the Content-Security-Policy.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" data-theme="dark" data-theme-preference="system" suppressHydrationWarning>
      <head>
        <link rel="preload" href="/fonts/public-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossOrigin="" />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInitScript() }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

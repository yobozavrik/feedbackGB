import type { Metadata, Viewport } from "next";
// Self-hosted fonts (variable, all subsets incl. Cyrillic) — no build/runtime
// dependency on Google Fonts. See globals.css :root for --font-sans/--font-display.
import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import Script from "next/script";
import { Suspense } from "react";
import "@/styles/globals.css";
import { PostHogProvider } from "@/components/PostHogProvider";
import { ClientErrorReporter } from "@/components/ClientErrorReporter";

export const metadata: Metadata = {
  title: "Галя слухає — фідбек",
  description:
    "Внутрішній інструмент для продавчинь Галя Балувана: швидкий фідбек про асортимент, постачання та ідеї.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fdf8f3" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1313" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="uk"
      suppressHydrationWarning
    >
      <head>
        {/* Telegram Mini App SDK. Next.js 14 forces `beforeInteractive` scripts
            to live in the root layout — see
            https://nextjs.org/docs/app/api-reference/components/script#beforeinteractive
            The script is harmless on admin pages (small, no-op without
            `window.Telegram.WebApp`), and TelegramProvider in (app)/ relies on
            it being available as early as possible. */}
        <Script
          src="https://telegram.org/js/telegram-web-app.js"
          strategy="beforeInteractive"
        />
      </head>
      <body className="min-h-dvh font-sans antialiased">
        <Suspense fallback={null}>
          <PostHogProvider>
            <ClientErrorReporter />
            {children}
          </PostHogProvider>
        </Suspense>
      </body>
    </html>
  );
}

import type { Metadata } from "next";
import { headers } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

// CSP uses per-request nonces via proxy.ts; pages must be dynamically rendered
// so Next.js can attach the nonce to framework scripts.
export const dynamic = "force-dynamic";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Real Capital IMS",
  description: "Real Capital inventory, distribution and asset management system.",
  // Private system: never indexed (also sent as X-Robots-Tag and robots.txt).
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

// Applies the saved light/dark choice before first paint so dark mode never
// flashes white. Must stay in sync with the toggle in app/page.tsx.
const THEME_SCRIPT = `try{if(localStorage.getItem("rc-theme")==="dark")document.documentElement.dataset.theme="dark"}catch(e){}`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}

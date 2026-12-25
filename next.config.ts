import type { NextConfig } from "next";

const hstsHeader = process.env.NODE_ENV === "production"
  ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
  : [];

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Private company system: search engines must never index or cache it.
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          ...hstsHeader,
          // Baseline Content-Security-Policy. Deliberately does not restrict
          // script-src/style-src here: Next.js injects inline hydration and
          // Tailwind styles that require a nonce-based build integration to
          // tighten safely. object-src/base-uri/form-action/frame-ancestors
          // are safe to enforce statically and never break the app.
          { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
        ],
      },
    ];
  },
};

export default nextConfig;
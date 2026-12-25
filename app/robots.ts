import type { MetadataRoute } from "next";

// Private company system: ask every crawler to stay out of every path.
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}

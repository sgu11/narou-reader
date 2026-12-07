import type { NextConfig } from "next";

const securityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-XSS-Protection",
    value: "1; mode=block",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://hangeul.pstatic.net",
      "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net https://hangeul.pstatic.net",
      "img-src 'self' data: https:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  output: "standalone",
  turbopack: {
    root: process.cwd(),
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  // Disable x-powered-by header to avoid leaking framework info
  poweredByHeader: false,
  // Allow Next/Image to fetch + downsize external HTTPS covers.
  // The /_next/image proxy emits a thumbnail in WebP at the requested
  // width, so we serve a cached resized variant instead of the
  // origin's full-resolution image.
  images: {
    remotePatterns: [{ protocol: "https", hostname: "**" }],
    // Next.js validates the `w` query param against this whitelist before
    // letting the proxy fetch the origin. NovelCover renders at a handful
    // of fixed cover widths; without these entries the image proxy 400s
    // with "w parameter ... is not allowed" and the cover stays broken.
    imageSizes: [16, 32, 38, 48, 64, 76, 80, 96, 120, 128, 132, 180, 252, 256, 384],
  },
};

export default nextConfig;

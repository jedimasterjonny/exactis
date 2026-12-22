import type { NextConfig } from "next";

// Everything defaults to the app's own origin, as in the shipped
// content-security-policy guide's policy without nonces. script-src carries
// 'unsafe-inline' because Next emits five inline bootstrap scripts per
// document, and without a nonce or a hash for each one `script-src 'self'`
// blocks them and hydration dies with React error #412. A nonce cannot be the
// answer - the guide states a nonce must be regenerated per view, which forces
// every page dynamic and rules out PPR - and nor can hashes, since those
// scripts carry each render's flight data. style-src carries it for the
// style attributes and <style> elements the server renders - the vendored
// sidebar's and chart's, Base UI's - and the <style> next-themes writes.
// next dev adds 'unsafe-eval', which React's development build uses to
// rebuild server error stacks in the browser.
//
// So an injected inline script or event handler still runs. What it cannot do
// is reach another origin through a subresource or a request: fetch, beacons,
// sockets, images, fonts, media, frames, prefetches, stylesheets and scripts
// all stop at 'self'. form-action keeps a form from posting elsewhere,
// base-uri keeps a <base> from re-pointing the relative chunk URLs, and
// frame-ancestors stops clickjacking. What still leaves is a navigation - a
// link, a location change, window.open - and a WebRTC connection, over
// neither of which browsers enforce a directive. The policy is the same for
// every response, so none of it needs a request to be served.
//
// 'self' admits the dev server's HMR socket, since CSP3 matches ws: against an
// http page's own host and port, as WebKit has done since 2022
// (bugs.webkit.org 235873), and the futures worker, a same-origin chunk that
// script-src admits as worker-src's fallback; a blob: worker is refused.
//
// upgrade-insecure-requests is deliberately absent. WebKit applies it on
// http://localhost where the spec exempts it (bugs.webkit.org 250776), so
// every subresource of a dev or next start page is rewritten to https, nothing
// answers, and fonts and chunks fail silently. Headers are baked at build
// time, so a phase check could not spare next start. What the directive
// guarded, an http reference in our own markup on an https page, every current
// browser blocks or upgrades as mixed content, and HSTS covers navigations.
const isDevelopment = process.env.NODE_ENV === "development";
const contentSecurityPolicy = [
  "base-uri 'self'",
  "default-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
].join("; ");

const nextConfig: NextConfig = {
  // So a phone on the home network can use the dev server. next dev already
  // listens on every interface, but it serves its chunks and the HMR socket
  // only to a page loaded from localhost, so a page opened at a LAN address
  // renders and never hydrates: each chunk comes back 403. Matched against
  // the hostname of the request's Origin, and `*` is exactly one label, so
  // this admits the one /24 and nothing wider. next start never reads it.
  allowedDevOrigins: ["192.168.1.*"],
  // Top-level and stable-named in 16: it absorbed the removed `ppr`,
  // `dynamicIO` and `useCache` flags, and `experimental.cacheComponents` is a
  // deprecated alias for it. Off by default, and turning it on is not a
  // rename - data read outside a `<Suspense>` boundary and not marked
  // `use cache` becomes a build error rather than a route quietly going
  // dynamic.
  cacheComponents: true,
  experimental: {
    // On by default, and stated because .mcp.json depends on it: the
    // next-devtools server configured there is a client of the /_next/mcp
    // endpoint this enables, and switching it off leaves that server with
    // nothing to find.
    mcpServer: true,
    // Raises the default 1 MB Server Action payload limit so uploading a
    // .portfolio file up to maxPortfolioBytes (4 MB) fits with ~500 KB
    // headroom for multipart boundaries and Flight metadata while staying
    // within Vercel Hobby's 4.5 MB serverless payload ceiling and well
    // below proxyClientMaxBodySize's 10 MB default.
    serverActions: { bodySizeLimit: "4.5mb" },
    // Emits integrity="sha512-..." on the bootstrap chunks the build manifest
    // lists, which the browser verifies independently of any CSP. A client
    // component's chunk carries none, whether the HTML names it or the
    // runtime loads it from the flight payload, and nor do the inline
    // scripts, so it does not unlock a strict script-src.
    sri: { algorithm: "sha512" },
    // Type-checks props and return values of route files. Undocumented: no
    // page in the shipped docs, only JSDoc in config-shared.d.ts.
    strictRouteTypes: true,
  },
  headers(): Awaited<ReturnType<NonNullable<NextConfig["headers"]>>> {
    return [
      {
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), browsing-topics=()",
          },
          { key: "Referrer-Policy", value: "origin-when-cross-origin" },
          // preload is deliberately absent. It asks browsers to hardcode the
          // domain and every subdomain as HTTPS-only before a request is ever
          // made, and leaving that list takes months, so it is the one value
          // here that cannot be taken back. Add it when the domain is chosen
          // and submitted at hstspreload.org, not before.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
        ],
        source: "/:path*",
      },
    ];
  },
  images: { unoptimized: true },
  logging: {
    // An agent working here reads the terminal and cannot open a browser
    // console, so forwarding is worth more than it would be to a human.
    browserToTerminal: true,
    fetches: { fullUrl: true, hmrRefreshes: true },
  },
  output: "standalone",
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/@google-cloud/firestore/build/protos/**/*",
      "./node_modules/google-gax/build/protos/**/*",
      "./node_modules/google-proto-files/**/*",
    ],
  },
  // A `<Link>` prefetches one App Shell per route, shared by every link to
  // it, rather than a render per link. Every screen reads the store behind
  // the session check, which waits for the request, so the shell is the
  // frame and the screen's loading state, and the household streams in
  // after the click. Stated because from 16.4 an unset value warns on
  // stderr whenever cacheComponents is on, and e2e fails on anything next
  // start writes there. The next major removes the option and keeps this.
  partialPrefetching: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  reactCompiler: {
    compilationMode: "infer",
    // Default is "none", which silently skips any component the compiler
    // cannot handle.
    panicThreshold: "critical_errors",
  },
  reactStrictMode: true,
  serverExternalPackages: ["@google-cloud/firestore", "@google-cloud/storage"],
  trailingSlash: false,
  typedRoutes: true,
  typescript: { ignoreBuildErrors: false },
};

export default nextConfig;

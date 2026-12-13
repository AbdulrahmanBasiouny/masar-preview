/* Masar phased-launch routing Worker — PREPARED 2026-12-13, NOT DEPLOYED.
 *
 * Purpose (owner-approved phased launch): the NEW static marketing site
 * serves masar-academy.org marketing paths, while the CURRENT
 * WordPress / Tutor LMS / WooCommerce system keeps serving trainee
 * login, dashboard, courses, cart, checkout and certificates, untouched.
 *
 * Verified live paths (read-only inventory 2026-12-13,
 * files/wordpress-path-inventory-2026-12-13.md):
 *   trainee login  https://masar-academy.org/account-login/  (200, real form)
 *   trainee panel  https://masar-academy.org/control-panel/  (login form
 *                  when logged out — healthy)
 *   /dashboard/ and /my-account/ are 404 on the live site — DO NOT use
 *   them as login links (they still proxy to WordPress below so current
 *   behaviour is preserved exactly, 404 included).
 * WordPress answers most pages with a 307 adding ?v=c12e01f2a13f; the
 * query string is therefore passed through untouched on every route.
 *
 * Routing rule (phase 1, safest default): only an explicit allowlist
 * goes to the new static site — "/", root "*.html", "/p/*.html",
 * "/assets/*", "/img/*", "/photos/*", "/logo.webp". EVERYTHING else,
 * including unknown root paths (old blog articles at /<slug>/,
 * /category/*, signup forms, …), goes to WordPress. Ambiguous pairs
 * stay split exactly as inventoried: "/faq/", "/about/", "/contact/",
 * "/shop/", "/cart/" (no .html) -> WordPress in phase 1, while
 * "/faq.html", "/about.html", "/contact.html", "/shop.html",
 * "/cart.html" -> new site. Segment-aware matching guarantees
 * "/shop" never swallows "/shop.html".
 * "/sitemap.xml", "/sitemap_index.xml", WordPress child sitemaps and
 * "/robots.txt" -> WordPress until owner approves launch flip.
 * Prepared 2026-12-13 (dev only, not live): unified sitemap index in
 * sitemap.xml (new sitemap-new.xml + WordPress child sitemaps, old
 * paths preserved), launch robots.txt, index,follow meta and preview
 * footer removed. Only "/sitemap-new.xml" is a static exception so
 * the new marketing sitemap can be verified on staging.
 *
 * This file is standalone: it does not import or change the existing
 * API Worker (src/index.js) and is not referenced by wrangler.toml.
 * Deploy it later as its OWN Worker (see wrangler.staging-router.toml.example)
 * bound to a staging hostname first; only after staging tests pass and
 * the owner approves would its route move to masar-academy.org/*.
 * Rollback = delete/disable that one route; DNS and WordPress are never
 * changed by this Worker, so the current site returns instantly.
 *
 * Required env (plain vars, no secrets):
 *   STATIC_ORIGIN  e.g. https://masar-preview.pages.dev   (new static site)
 *   WP_ORIGIN      e.g. https://origin.masar-academy.org  (WordPress origin)
 *   API_ORIGIN     optional, e.g. https://masar-preview-worker-staging.<acct>.workers.dev
 *                  (existing API Worker; /api/* only. If unset, /api/* -> static.)
 *
 * Host-header rule (important): WP_ORIGIN must be a hostname that reaches
 * the same WordPress install while WordPress siteurl/home stay
 * https://masar-academy.org. Then WordPress emits redirects and cookies
 * for the public domain and no rewriting is needed. If the origin only
 * answers on a different vhost, add a Cloudflare Origin Rule
 * "Host header override: masar-academy.org" for WP_ORIGIN instead of
 * rewriting here. WP_ORIGIN host must NOT equal the public host, or the
 * Worker would fetch itself (loop) — handleRequest refuses that config.
 */

/* Explicit WordPress prefixes (documentation + fast path). Anything not
 * on the static allowlist falls through to WordPress anyway, so this
 * list being incomplete can never leak a trainee/commerce path to the
 * new site. Segment-aware: "/shop" matches "/shop" and "/shop/..."
 * but NOT "/shop.html". */
export const OLD_SYSTEM_PREFIXES = [
  // Trainee system (verified 2026-12-13)
  "/account-login",
  "/control-panel",
  "/masar-courses", // 30 courses + 189 lessons underneath
  "/courses",
  "/course",
  "/lesson",
  "/lessons",
  "/quiz",
  "/student-registration",
  "/instructor-registration",
  // WooCommerce commerce (all checkout variants stay on WordPress)
  "/shop",
  "/cart",
  "/checkout",
  "/checkout-3",
  "/main-checkout",
  "/check-out",
  "/order-pay",
  "/order-received",
  "/product", // 95 products
  "/product-category",
  // Certificate verification (real data stays on WordPress)
  "/certificate-verification",
  // Ambiguous pairs: extensionless -> WordPress in phase 1
  // (the .html versions are new-site pages, see static allowlist)
  "/faq",
  "/about",
  "/contact",
  // Old blog at root + categories (temporary, SEO decision later)
  "/masar-blog",
  "/category",
  "/feed",
  // 404 on live WordPress — proxied to preserve current behaviour,
  // never linked as login/dashboard entry points
  "/dashboard",
  "/my-account",
  // WordPress core / admin / assets (admin login slug is hidden by
  // WPS Hide Login; /wp-admin and wp-login.php still proxy so the
  // hidden slug and admin-bar flow keep working on the old system;
  // admin-ajax under /wp-admin/ is required by login/forms)
  "/wp-admin",
  "/wp-login.php",
  "/wp-json",
  "/wp-content",
  "/wp-includes",
  "/wp-cron.php",
  "/xmlrpc.php",
  // Phase-1 decision: WordPress keeps sitemap/robots (see header)
  "/robots.txt",
  "/sitemap.xml",
  "/sitemap_index.xml",
];

/* New-site static allowlist. Everything else defaults to WordPress. */
const STATIC_PREFIXES = ["/assets/", "/img/", "/photos/"];
const STATIC_EXACT = new Set(["/", "/logo.webp", "/favicon.ico", "/sitemap-new.xml"]); // prepared 2026-12-13: new-site sitemap only; /sitemap.xml + /robots.txt stay WordPress until owner launch flip
const STATIC_HTML = /^\/(?:p\/)?[^/]+\.html$/;

/* Duplicate policy pages (P1-5, verified 2026-12-13): policy-*.html carry
 * the same policy text as the canonical pages but have ZERO inbound hrefs
 * anywhere in the site, while privacy/terms/refund.html are the footer
 * links on every page (72 hrefs each). Redirect the orphans to the
 * canonical page so only one URL per policy is indexable/shareable.
 * NOT redirected: corporate.html vs for-companies.html are not duplicates
 * — corporate.html is the nav/footer landing page (175 hrefs, no form),
 * for-companies.html is the quote-request form page linked from every
 * footer (72 hrefs, #corpForm); redirecting either would break links and
 * the lead journey. The duplicates are also absent from sitemap.xml
 * (deliberately empty preview sitemap) and both search indexes. */
export const DUPLICATE_PAGE_REDIRECTS = {
  "/policy-privacy.html": "/privacy.html",
  "/policy-terms.html": "/terms.html",
  "/policy-exchange.html": "/refund.html",
};

/* Query params that mean "WordPress/WooCommerce/Tutor action" even on "/". */
const OLD_SYSTEM_QUERY_KEYS = ["wc-ajax", "add-to-cart", "tutor_action", "wc-api"];

const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade"];

export function classifyPath(url) {
  const path = url.pathname;
  if (path === "/api" || path.startsWith("/api/")) return "api";
  for (const key of OLD_SYSTEM_QUERY_KEYS) {
    if (url.searchParams.has(key)) return "old";
  }
  if (STATIC_EXACT.has(path) || STATIC_HTML.test(path)) return "static";
  for (const prefix of STATIC_PREFIXES) {
    if (path.startsWith(prefix)) return "static";
  }
  // Explicit old-system prefixes and, by default, every unknown path
  // (root blog articles, signup forms, old indexed links) -> WordPress.
  return "old";
}

function originFor(route, env) {
  if (route === "old") return env.WP_ORIGIN;
  if (route === "api") return env.API_ORIGIN || env.STATIC_ORIGIN;
  return env.STATIC_ORIGIN;
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  // Duplicate policy pages -> canonical page (see DUPLICATE_PAGE_REDIRECTS).
  // GET/HEAD only; query string preserved; no upstream fetch is made.
  const canonical = DUPLICATE_PAGE_REDIRECTS[url.pathname];
  if (canonical && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(null, {
      status: 301,
      headers: {
        location: new URL(canonical + url.search, url).toString(),
        "x-masar-route": "redirect",
      },
    });
  }
  const route = classifyPath(url);
  const origin = originFor(route, env);
  if (!origin) {
    return new Response("routing origin not configured", { status: 500 });
  }
  // Path + full query string passed untouched (WordPress ?v=… 307 flow,
  // WooCommerce/Tutor params). redirect:"manual" below lets that 307
  // reach the browser exactly as WordPress issued it.
  const target = new URL(url.pathname + url.search, origin);
  if (target.host === url.host) {
    // Loop guard: origin must be a different hostname than the public one.
    return new Response("routing loop: origin host equals public host", { status: 500 });
  }

  const headers = new Headers(request.headers);
  for (const h of HOP_BY_HOP) headers.delete(h);
  headers.delete("host"); // fetch sets Host from target; see header note above
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  headers.set("x-masar-router", "1");
  // Cookie header is passed through untouched (login session preserved).

  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body; // POST/PUT/etc. passed through (login, checkout)
    init.duplex = "half";
  }

  const upstream = await fetchImpl(target.toString(), init);

  const outHeaders = new Headers(upstream.headers);
  // Preserve every Set-Cookie separately (never comma-join session cookies).
  if (typeof upstream.headers.getSetCookie === "function") {
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length) {
      outHeaders.delete("set-cookie");
      for (const c of cookies) outHeaders.append("set-cookie", c);
    }
  }
  // If WordPress ever redirects to the origin hostname, rewrite it back
  // to the public host so users never leave masar-academy.org.
  const location = outHeaders.get("location");
  if (location) {
    try {
      const loc = new URL(location, target);
      if (loc.host === target.host) {
        loc.protocol = url.protocol;
        loc.host = url.host;
        outHeaders.set("location", loc.toString());
      }
    } catch { /* leave malformed Location untouched */ }
  }
  if (route === "old" || route === "api") {
    // Logged-in / commerce / API responses: never cache at the edge.
    outHeaders.set("cache-control", "private, no-store");
  }
  outHeaders.set("x-masar-route", route);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

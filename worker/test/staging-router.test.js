/* Local mock-origin tests for ../staging-router.js (no network, no Cloudflare).
   Run: node --test test/staging-router.test.js   (from worker/)
   Paths per read-only live inventory 2026-12-13: login /account-login/,
   panel /control-panel/; /dashboard/ and /my-account/ are live 404s. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyPath, handleRequest, DUPLICATE_PAGE_REDIRECTS } from "../staging-router.js";

const ENV = {
  STATIC_ORIGIN: "https://masar-preview.pages.dev",
  WP_ORIGIN: "https://origin.masar-academy.org",
  API_ORIGIN: "https://masar-preview-worker-staging.example.workers.dev",
};
const PUB = "https://masar-academy.org";

/* Mock origins: record every call, answer like each system would. */
function mockFetch(calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const u = new URL(url);
    if (u.host === "masar-preview.pages.dev") {
      if (u.pathname === "/" || u.pathname === "/index.html")
        return new Response("<h1>NEW SITE HOME</h1>", { status: 200, headers: { "content-type": "text/html" } });
      if (u.pathname.endsWith(".html"))
        return new Response("NEW " + u.pathname, { status: 200 });
      return new Response("new-site 404", { status: 404 });
    }
    if (u.host === "origin.masar-academy.org") {
      if (u.pathname.startsWith("/account-login")) {
        if (init.method === "POST") {
          const body = await new Response(init.body).text();
          return new Response("logged-in:" + body, {
            status: 302,
            headers: [
              ["location", "https://origin.masar-academy.org/control-panel/"],
              ["set-cookie", "wordpress_logged_in_x=abc; Path=/; HttpOnly"],
              ["set-cookie", "wp-settings-1=yz; Path=/"],
            ],
          });
        }
        return new Response("<form>OLD LOGIN</form>", { status: 200 });
      }
      if (u.pathname.startsWith("/control-panel"))
        return new Response("OLD PANEL cookie=" + (init.headers.get("cookie") || ""), { status: 200 });
      return new Response("OLD " + u.pathname, { status: 200 });
    }
    return new Response("API", { status: 200 });
  };
}

test("classify: static allowlist vs WordPress (incl. unknown -> WP)", () => {
  const c = (p) => classifyPath(new URL(PUB + p));
  // New static site
  assert.equal(c("/"), "static");
  assert.equal(c("/index.html"), "static");
  assert.equal(c("/programs.html"), "static");
  assert.equal(c("/p/pmp.html"), "static");
  assert.equal(c("/assets/site.js"), "static");
  assert.equal(c("/img/hero.webp"), "static");
  assert.equal(c("/photos/team.jpg"), "static");
  assert.equal(c("/logo.webp"), "static");
  // Ambiguous pairs: .html -> new site …
  assert.equal(c("/shop.html"), "static");
  assert.equal(c("/cart.html"), "static");
  assert.equal(c("/checkout.html"), "static");
  assert.equal(c("/faq.html"), "static");
  assert.equal(c("/about.html"), "static");
  assert.equal(c("/contact.html"), "static");
  // … extensionless -> WordPress in phase 1
  assert.equal(c("/shop/"), "old");
  assert.equal(c("/cart/"), "old");
  assert.equal(c("/faq/"), "old");
  assert.equal(c("/about/"), "old");
  assert.equal(c("/contact/"), "old");
  // Trainee system (verified live paths)
  assert.equal(c("/account-login/"), "old");
  assert.equal(c("/account-login"), "old");
  assert.equal(c("/control-panel/"), "old");
  assert.equal(c("/control-panel/my-courses/"), "old");
  assert.equal(c("/masar-courses/"), "old");
  assert.equal(c("/masar-courses/pmp/lessons/intro/"), "old");
  assert.equal(c("/courses/"), "old");
  assert.equal(c("/lesson/"), "old");
  assert.equal(c("/lesson/intro/"), "old");
  // Commerce: every checkout variant stays on WordPress
  assert.equal(c("/checkout/"), "old");
  assert.equal(c("/checkout-3/"), "old");
  assert.equal(c("/main-checkout/"), "old");
  assert.equal(c("/check-out/"), "old");
  assert.equal(c("/product/pmp/"), "old");
  assert.equal(c("/certificate-verification/"), "old");
  // Live 404s preserved on WordPress, never used as entry links
  assert.equal(c("/dashboard/"), "old");
  assert.equal(c("/my-account/"), "old");
  // WordPress core / API / assets
  assert.equal(c("/wp-admin/"), "old");
  assert.equal(c("/wp-admin/admin-ajax.php"), "old");
  assert.equal(c("/wp-login.php"), "old");
  assert.equal(c("/wp-json/wp/v2/pages"), "old");
  assert.equal(c("/wp-content/uploads/x.png"), "old");
  // Phase-1 sitemap/robots decision: WordPress keeps them
  assert.equal(c("/robots.txt"), "old");
  assert.equal(c("/sitemap.xml"), "old");
  assert.equal(c("/sitemap_index.xml"), "old");
  assert.equal(c("/page-sitemap.xml"), "old");
  assert.equal(c("/sitemap-new.xml"), "static"); // prepared new-site sitemap exception
  // Unknown root paths (old blog articles etc.) default to WordPress
  assert.equal(c("/some-old-blog-article/"), "old");
  assert.equal(c("/category/news/"), "old");
  assert.equal(c("/masar-blog/"), "old");
  assert.equal(c("/no-such-page"), "old");
  // WordPress action query params, even on "/"
  assert.equal(c("/?wc-ajax=update_order_review"), "old");
  assert.equal(c("/?add-to-cart=123"), "old");
  // API worker
  assert.equal(c("/api/lead"), "api");
});

test("homepage serves new static site", async () => {
  const calls = [];
  const res = await handleRequest(new Request(PUB + "/"), ENV, mockFetch(calls));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /NEW SITE HOME/);
  assert.equal(calls[0].url, "https://masar-preview.pages.dev/");
  assert.equal(res.headers.get("x-masar-route"), "static");
});

test("trainee login /account-login/ proxies to old system, no-store, query preserved", async () => {
  const calls = [];
  const res = await handleRequest(
    new Request(PUB + "/account-login/?v=c12e01f2a13f"), ENV, mockFetch(calls));
  assert.match(await res.text(), /OLD LOGIN/);
  assert.equal(calls[0].url, "https://origin.masar-academy.org/account-login/?v=c12e01f2a13f");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-masar-route"), "old");
});

test("control panel proxied with Cookie preserved", async () => {
  const calls = [];
  const req = new Request(PUB + "/control-panel/", { headers: { cookie: "wordpress_logged_in_x=abc" } });
  const res = await handleRequest(req, ENV, mockFetch(calls));
  assert.match(await res.text(), /OLD PANEL cookie=wordpress_logged_in_x=abc/);
  assert.equal(calls[0].url, "https://origin.masar-academy.org/control-panel/");
});

test("POST login passed through; Set-Cookie preserved; redirect host rewritten to public", async () => {
  const calls = [];
  const req = new Request(PUB + "/account-login/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "u=trainee&p=secret",
  });
  const res = await handleRequest(req, ENV, mockFetch(calls));
  assert.equal(res.status, 302);
  assert.equal(calls[0].init.method, "POST");
  assert.match(await res.text(), /logged-in:u=trainee/);
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.match(cookies[0], /wordpress_logged_in_x=abc/);
  assert.equal(res.headers.get("location"), PUB + "/control-panel/");
});

test("unknown root path (old blog article) goes to WordPress, not new-site 404", async () => {
  const calls = [];
  const res = await handleRequest(new Request(PUB + "/some-old-blog-article/"), ENV, mockFetch(calls));
  assert.equal(res.status, 200);
  assert.match(await res.text(), /OLD \/some-old-blog-article\//);
  assert.equal(calls[0].url, "https://origin.masar-academy.org/some-old-blog-article/");
});

test("ambiguous pairs split: /shop/ -> WP, /shop.html -> new site", async () => {
  const calls = [];
  const wp = await handleRequest(new Request(PUB + "/shop/"), ENV, mockFetch(calls));
  assert.match(await wp.text(), /OLD \/shop\//);
  const nw = await handleRequest(new Request(PUB + "/shop.html"), ENV, mockFetch(calls));
  assert.match(await nw.text(), /NEW \/shop\.html/);
});

test("checkout variants and certificate verification stay on WordPress", async () => {
  for (const p of ["/checkout-3/", "/main-checkout/", "/check-out/", "/certificate-verification/"]) {
    const calls = [];
    const res = await handleRequest(new Request(PUB + p), ENV, mockFetch(calls));
    assert.equal(res.headers.get("x-masar-route"), "old", p);
    assert.equal(calls[0].url, "https://origin.masar-academy.org" + p);
  }
});

test("/api/* goes to API worker origin", async () => {
  const calls = [];
  const res = await handleRequest(new Request(PUB + "/api/lead", { method: "POST", body: "{}" }), ENV, mockFetch(calls));
  assert.equal(await res.text(), "API");
  assert.match(calls[0].url, /workers\.dev\/api\/lead/);
});

test("loop guard: origin host == public host refused", async () => {
  const bad = { ...ENV, WP_ORIGIN: PUB };
  const res = await handleRequest(new Request(PUB + "/control-panel/"), bad, mockFetch([]));
  assert.equal(res.status, 500);
});

test("duplicate policy pages 301 to canonical, query preserved, no upstream fetch", async () => {
  assert.deepEqual(DUPLICATE_PAGE_REDIRECTS, {
    "/policy-privacy.html": "/privacy.html",
    "/policy-terms.html": "/terms.html",
    "/policy-exchange.html": "/refund.html",
  });
  for (const [dup, canon] of Object.entries(DUPLICATE_PAGE_REDIRECTS)) {
    const calls = [];
    const res = await handleRequest(
      new Request(PUB + dup + "?utm_source=x"), ENV, mockFetch(calls));
    assert.equal(res.status, 301, dup);
    assert.equal(res.headers.get("location"), PUB + canon + "?utm_source=x", dup);
    assert.equal(res.headers.get("x-masar-route"), "redirect", dup);
    assert.equal(calls.length, 0, dup + " must not hit an origin");
  }
});

test("canonical policy pages and corporate pair are NOT redirected", async () => {
  // privacy/terms/refund are the footer-linked canonicals; corporate.html
  // (landing, nav) and for-companies.html (quote form, footer) are distinct
  // pages, so both must keep serving from the static site.
  for (const p of ["/privacy.html", "/terms.html", "/refund.html",
                   "/corporate.html", "/for-companies.html"]) {
    const calls = [];
    const res = await handleRequest(new Request(PUB + p), ENV, mockFetch(calls));
    assert.equal(res.status, 200, p);
    assert.match(await res.text(), new RegExp("NEW " + p.replace(".", "\\.")), p);
    assert.equal(res.headers.get("x-masar-route"), "static", p);
  }
});

test("non-GET to a duplicate page is not redirected (falls through to static)", async () => {
  const calls = [];
  const res = await handleRequest(
    new Request(PUB + "/policy-privacy.html", { method: "POST", body: "x=1" }),
    ENV, mockFetch(calls));
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, "https://masar-preview.pages.dev/policy-privacy.html");
});

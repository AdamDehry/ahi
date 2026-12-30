/** What every answer tells the browser about itself: what a page of ours may load, and who may frame it. */
import type { MiddlewareHandler } from "hono";

export const pageHeaders = (connect = ""): MiddlewareHandler => async (c, next) => {
  await next();
  // "You have it already": the browser goes on with what it kept, and would put these in the place of the ones that came with it.
  if (c.res.status === 304) return;
  // Only the app itself may show one of its own PDFs inside a page (the file viewer on a computer). Nothing else may be framed.
  const pdf = (c.res.headers.get("Content-Type") ?? "").startsWith("application/pdf");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", pdf ? "SAMEORIGIN" : "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=()");
  c.header(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      // Plaid Link (vault connect) loads its script from cdn.plaid.com and opens an iframe from there.
      "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdn.plaid.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self' ws: wss: https://cdn.plaid.com https://production.plaid.com" + connect,
      "frame-src 'self' https://cdn.plaid.com",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      pdf ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
      "form-action 'self'",
    ].join("; "),
  );
};

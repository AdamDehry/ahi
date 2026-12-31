---
name: first-party-visit-count
description: Count visits, where they came from (platform and video) and how far they got on a small site with its own server, with no cookie, no visitor id and no outside analytics — short links per video, a "first time this visit" flag kept in the browser, our own devices and bots marked and left out, one command that prints the week. Also the leak check for a "pay to unlock" page (can the paid number be worked out from the free answers?). Use when a site must tie visits or sales to posts. Not for ad-platform pixels or multi-site tracking.
version: 1.1.1
category: code-quality
private: false
last_verified: 2026-12-29
verified_by: zali
---

# first-party-visit-count

The browser knows whether it was counted; the server only hears "first checkout this visit, came from ig4".

## Steps

1. **Links.** `site/<platform><number>` (`/ig4`), the letters alone for a profile link, the number alone for people who type
   what a video shows. The server answers 302 to the landing page with `?from=ig4`, and counts nothing: preview robots fetch
   links. Captions are mostly not tappable, so the typed form matters.
2. **In the browser,** keep `{ src, at, done[], link }` in local storage. A visit ends after 30 quiet minutes and
   nothing else ends it. The next one still counts for the last tagged link for 7 days, or buyers who come back lose their
   video. Send each step only the first time it happens. The link in the address counts on
   arrival only; then take it out of the address, or an old tab brings an old video back. Save the source on arrival but count the visit
   after two seconds on screen or at the first step, or a fast click loses the source.
3. **An arrival from one of our own pages, or back from the payment page, is never a new visit,** even with storage blocked.
   Do not count visits that begin on receipt pages.
4. **On the server,** allow a fixed list of step names and fields, use the server's clock, and never let a page report a sale.
   Put the source on the payment session, so the sale line written after payment carries it.
5. **The log is a public door onto the disk that holds the orders.** Give it its own file with a size cap and rotation, a
   limit per address held in memory only (Cloudflare's header or the last forwarded address, IPv6 by /64), and swallow write
   errors. Another site is a name from a short list or "other"; page, product and order only when they exist.
6. **Mark `own`, count bots:** `own` (`?own=1` once per device; each app's built-in browser is separate) and `bot` (name, driven
   browser, or an Origin that is not this host). Bots get one line with a number now and then, so a wrong rule shows as a big count.
7. **Report** (read the logs from the end, stop where the week starts) per source and per day in the owner's time zone; step days from noon so a clock change cannot repeat one.
8. **Privacy page:** every sentence must match the code, the time limits included. Say what is counted, that the source is noted, and what the browser remembers.

## Checks

- Walk it with a person-like browser: tagged landing with a click inside two seconds, reload, second tab, own device,
  scripts off, driven browser. Compare every line of the log.
- **A page opened before the ship sends no source. It must still be able to pay.** Test the payment call with none, null and
  nonsense.
- **Paid-page leak check:** for every product, compare the free JSON with the paid values, and try simple sums (list price
  less a "discount" field gave the paid price away). Hiding a value on the page is not enough. Also refuse inputs that would
  echo it back.

## Related skills

`headless-browser-on-vps`, `simplify-pass`.

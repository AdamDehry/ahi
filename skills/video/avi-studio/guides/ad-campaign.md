---
use_case: ad-campaign
version: 0.4
updated: 2026-12-15
summary: One product or offer, a commercial or a paid-ad set (incl. drama-series ads and short mystery-hook ads), made with the owner step by step; A/B still a seed
owner: avi
sources: avi-video-pipeline "stills-first" · l7W3QzU8w5s (Higgsfield MCP marketing agency, May 2026) · film.md · Higgsfield drama-ads workflow (read 2026-11-25) · three ad builds (2026-11-25, 2026-12-01, 2026-12-15)
---

# AD CAMPAIGN — the guide (seed)

*A seed, not yet built from a tutorial. It holds what we already know so Avi has one place to start; the
next ad or commercial tutorial the owner sends gets researched and folded in here (SKILL.md, "Updating a guide").
Where this seed is silent, use the matching step of `film.md`.*

Same studio loop as every guide: say the step → studio job → keep talking → the card lands with 2–4 options
→ the owner picks or fixes → lock → next.

## Steps

1. **The brief — interview, don't write.** Product, audience, the one thing the ad must make them feel or do,
   where it runs (Meta feed 4:5, Stories/Reels 9:16, YouTube 16:9, TV), length, offer, deadline, budget.
   Ask; don't assume. 🔒 the one-paragraph brief.
2. **Three concepts as stills.** One card, three options: a key frame and a one-line idea each
   (`nano-banana` or `gpt-image`, n 3). The owner picks one; numbered fixes. 🔒 the concept.
3. **Product as an element.** The product photographed or rebuilt as a clean sheet on grey (front, 3/4, back)
   — `higgsfield-product-photoshoot` or `gpt-image` edits from the owner's photos. The product must not drift:
   "Product consistency yes, character consistency no" for Marketing Studio [l7W3QzU8w5s] — a human lead goes
   through `film.md` §2 (sheet, one face) instead.
4. **Storyboard + all keyframes as stills first.** "Generate all keyframe stills first, get approval, THEN
   animate. Stills cost ~$0.04–0.10 each; animations cost ~$2.42 each. A bad still caught before animation
   saves the animation" (avi-video-pipeline). 🔒 the board.
5. **Motion.** Takes per `film.md` §7 (house prompt, draft first, four takes, numbered fixes). Branded
   avatars / UGC-style presenters: Higgsfield Marketing Studio via the `avi` engine (`higgsfield-generate`).
6. **Cut-downs and formats.** One master edit, then each placement's aspect and length; captions burned in for
   sound-off feeds. One folder card per format.
7. **Ship.** Scheduling to Meta is an outward action: The owner's explicit go, every time.

## Drama-series ads (ReelShort / DramaBox look) — added v0.2

A story ad: two characters, one room, a problem the product ends, a hook into the next episode. What our
first episode settled (11/25).

1. **Use Higgsfield's own `drama-ads` workflow as the reference for every prompt** (`get_workflow_instructions`
   `drama-ads`, then `get_workflow_bundle_file` for `references/sheet-realism.md`, `location.md`, `models.md`,
   `scripts/styles/live-action.md`). Its sheet and location templates are measured; follow them word for word
   where they say so. Keep the project's process in film.md; their files are prompt writers.
2. **Price with `get_drama_ads_config`** (purpose `film`, style `live-action`, items by role, three resolutions):
   free, live, and it names the models — live-action stills on `seedream_v5_pro` (≈2.5 credits each),
   clips on `seedance_2_5` (3 / 7 / 16 credits a second at 480p / 720p / 1080p, 11/25). Pass its `drama_ads_id`
   on every generation.
3. **Script rules that hold:** the first frame is a conflict between two people (a door bangs open); a cut on every
   line, 2.5–4 s; ≤ 2.8 words a second, synced lines ≤ 4 s, long explanation as V.O. over the product insert;
   the mute test (hook, turn and ending read with the sound off); one look to the lens, at the end, with the tagline.
4. **The product's UI is never generated.** Capture the real site at a phone's size
   with a headless browser; the clip's
   screen is a plain light-cream field, replaced in post; the printed document is the real render tracked onto the
   paper. Make the hero's signature the brand colour (a shirt in the site's own accent colour).
5. **Bible in one pass, ≈ 40 credits:** two options per character sheet and per location sheet, one per prop,
   one fix pass on the chosen location ("use as the exact base, keep everything except: 1. 2. 3."), then empty
   9:16 plates of the 2–3 setups from the locked sheet. Register every lock as a named Higgsfield Element.
   Max 8 concurrent jobs: a 10-item batch drops two; resubmit them.
6. **The free preview before any video: a story reel.** One 1080×1920 card per beat (plate + face insets + action
   + the burned caption), timed to the script, pushed in with ffmpeg zoompan — the owner sees the whole ad's
   rhythm for 0 video credits. Then price three budget plans (lean / house / 1080p) with the live quote.

### Episode 2 onward — reuse first, price from the last episode's real bill (added v0.3)

1. **Reuse ledger before any new piece.** List every locked element, voice sample, tool and paid segment from the
   earlier episodes and say what each one covers in this episode; only what is left gets priced. A paid line from an
   earlier episode makes a 1–2 s flashback (desaturated, tagged) for 0 credits and catches up new viewers.
2. **Continuity from the published cut, not the plan.** Read the last episode's real exit line and light (a word-timed
   transcript of the published file): it fixes the time of day, the wardrobe and what the other characters know.
3. **Quote = the live quote for the first pass + the last episode's measured multipliers.** Retakes and the owner's notes
   (our first episode: 1.49× the first 480p pass); upscale at the measured per-second rate, never a flat quote (one
   quoted 11 and charged 143.58). Show the basis line by line, and keep the arithmetic in a small script whose rates are
   constants with their sources.
4. **Anything that must read exactly is blank in the generation and filled in post:** a screen, a printed number, a
   wall clock (generate the clock plate with no hands; draw the time in post).
5. **A one-shot extra needs no sheet; a character who returns in a later episode gets one now.**
6. **Cross-platform check (Higgsfield credits vs fal.ai dollars):** the same shot list at each platform's published
   per-second and per-image rates, the break-even price of a credit, and one head-to-head beat (the hardest synced line,
   identical refs and prompt, 2 takes each, judged blind) before moving any production.

## Short standalone ads (10–30 s) with a mystery hook — added v0.4

From a short-ad build (12/15). The owner's ruling that day: **an ad is its own
commercial, never a clip from an episode** ("especially an AI scene"). It needs a mystery hook that keeps the
viewer on edge until the reveal.

1. **Pull the account's own numbers first.** Use Postiz `GET /public/v1/analytics/post/<id>?date=30`, then
   Graph API `ig_reels_avg_watch_time` for the watch time Postiz lacks. Postiz keeps two tokens joined by `___`;
   the first works. Meta echoes the token inside some error messages, so redact `EAA…` before printing or storing
   an error. Instagram's API has no retention curve; the owner reads that in the app under Insights → Retention.
2. **Pick one of the six structures that repeat** in 2025–26 winners:
   - fake-out genre (Claude SB LX, Liquid Death);
   - blind verdict (Pepsi);
   - guess-the-number gap (Rocket Money);
   - found object or unboxing (Meta's #1 format by hit rate);
   - puzzle or QR (Coinbase);
   - absurd story with a late surprise (Jeep, Levi's).

   For 10–30 s, use the guess-the-number, found-object or fake-out structures. The other three need TV reach or a serial.
3. **The Pepsi test:** the answer to the mystery must *be* the product claim. A mystery that is better than its
   payoff gets talk and no liking (Squarespace SB LX: big buzz, Ad Meter 2.59 of 54).
4. **The 15 s beat sheet:**
   - **hook 0–1 s:** the strange thing plus a face, no logo;
   - **hold 1–6 s:** escalate, never explain, show the category by about 5 s;
   - **reveal 6–9 s;**
   - **one line of payoff 9–12 s;**
   - **close 12–15 s:** the tagline card, with a last frame that loops back to the first.
5. **Pitch three concepts on paper first**, each with a beat-by-beat script and a credit estimate from a constants
   script (live quotes, the measured retake multiplier, upscale only the seconds that make the cut). Kling and
   Seedance bill whole takes (≥ 4–5 s), so price by clip, not by seconds used. Send a phone-width PDF with the
   summary in the caption; spend nothing until the owner picks.
6. **Standing ruling (owner, 12/15): ads use SAMPLE numbers, never a live deal.** Show a made-up sample payment
   on a sample sheet, with no real customer or price, composited in post onto a surface generated blank. Put
   fine print on the sheet or end card along the lines of "Sample numbers shown. Get the real numbers at
   <your site>." (Episodes keep their own real-number rule; ads don't.)
7. **A new formula ships ONE ad first** (owner, 12/15, final word). Make it, send it to his WhatsApp and chat, and
   stop. The rest of the set is made only after he says the formula works.

## Open — fold from the next tutorial

A/B variant strategy · Meta Ads scheduling via MCP (the `higgsfield-content-factory` skill does it; not yet
tried here) · cost per finished 30 s for our stack · retention curves after the first mystery ad ships.

## Changelog

- **v0.1 · 2026-11-03** — seed from what we already know; not yet built from an ad tutorial.
- **v0.2 · 2026-11-25** — drama-series ads: Higgsfield drama-ads workflow as prompt reference, live quote, real-UI rule, bible-in-one-pass, story reel.
- **v0.3 · 2026-12-01** — drama series, Ep 2 onward: reuse ledger, continuity from the published cut, quote from measured multipliers, blank-and-fill-in-post for clocks, cross-platform check.
- **v0.4 · 2026-12-15** — short standalone ads with a mystery hook: own numbers first, the six winning structures, the Pepsi test, the 15 s beat sheet, pitch three on paper before spending.

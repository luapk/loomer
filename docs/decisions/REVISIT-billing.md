# REVISIT: Billing — credit packs so users fund their own generation

**Status**: Implemented (14 Aug 2026). Currency and VAT decided below.
**Date**: 2026-08-14
**Requested by**: Paul ("how can other people buy tokens… I'm not footing the bill")

## The problem

Every image and every parse currently bills to Paul's Google and Anthropic
keys. Auth (see `REVISIT-auth.md`) closed the *anonymous* exposure, but any
signed-up member can still spend without limit. Sharing the link with anyone
outside a small circle of trust is currently a direct financial liability.

## What this proposes

A prepaid credit system. Users buy credit packs; generation debits credits;
at zero, generation refuses. Credits are sold at roughly **2× blended API
cost**, so the margin covers the Google bill with the remainder to Paul.

### Why credits and not raw token pass-through

1. **Insulation from price changes.** Google reprices models regularly. If
   we sold "tokens" at cost + markup, every price change is a pricing crisis.
   With credits we change the credit→image ratio and packs stay the same.
2. **Comprehensibility.** "This board will use 42 credits, you have 150" is
   legible. "This board will use 54,180 output tokens" is not.
3. **Prepaid caps the risk.** Money arrives before compute is spent. There is
   no scenario where a user runs up a bill we then have to chase.

## Unit economics

Measured API cost per image ([Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing),
Aug 2026):

| Model | Cost/image | Credits charged |
|---|---|---|
| `gemini-2.5-flash-image` | $0.039 | 1 |
| `gemini-3.1-flash-image` (1K) | $0.067 | 2 |
| `gemini-3-pro-image` (1K) | $0.134 | 3 |

Script parse (Claude Sonnet, ~$0.10/board): **2 credits**.

Packs (GBP, assuming ~1.26 USD/GBP — see open questions):

| Pack | Credits | Effective $/credit | Blended margin |
|---|---|---|---|
| £10 | 150 | ~$0.084 | ~2.15× on Flash |
| £25 | 400 (+7% bonus) | ~$0.079 | ~2.02× |
| £50 | 850 (+13% bonus) | ~$0.074 | ~1.90× |

A typical 24-shot board is ~40 images (16 reference candidates + 24 frames)
plus a parse — **~42 credits**. So the £10 pack is about three and a half
boards; it costs roughly $1.70 in API spend and returns roughly £2.85 of
revenue per board.

Note the Pro tier at 3 credits is slightly *under*-priced relative to Flash
(1.87× vs 2.15×) because credits must be integers. Acceptable — it nudges
users toward the cheaper model, which is also the faster one.

**Stripe fees** are ~1.5% + 20p on UK domestic cards, so ~3.5% on a £10
pack. This is why £10 is the minimum pack — below that, fees eat the margin.

## Data model

```prisma
model CreditLedger {
  id          String   @id @default(uuid())
  user_id     String
  user        User     @relation(fields: [user_id], references: [id], onDelete: Cascade)
  // Positive = credits added (purchase, grant, refund).
  // Negative = credits consumed (generation).
  delta       Int
  reason      String   // purchase | grant | signup_bonus | debit | refund
  // Provenance: Stripe payment intent, or storyboard+shot for a debit.
  stripe_ref    String?
  storyboard_id String?
  note        String?
  created_at  DateTime @default(now())

  @@index([user_id, created_at])
  @@map("credit_ledger")
}
```

Append-only. Balance is `SUM(delta)` for the user. Never a mutable
`balance` column — a single lost update there means either giving away
compute or taking credits a user paid for.

`User` gains:
- `auto_reload_pack` (`String?`) — pack ID to recharge with, null = off.
- `auto_reload_threshold` (`Int`, default 25) — recharge below this.
- `stripe_customer_id` (`String?`) — saved card for off-session charges.

## Flow: spending

1. Pre-flight — the generate button shows estimated cost against balance.
2. **Debit before the API call**, inside the same transaction that marks the
   frame `generating`.
3. On failure, write a compensating `refund` entry. Users never pay for
   errors — this matters more than it sounds, because a failed render is
   exactly when someone is most annoyed.
4. At zero, the route returns `402` with a `code: 'INSUFFICIENT_CREDITS'`;
   the UI opens the top-up sheet inline rather than dumping them to an error.

Admins are exempt from debits (Paul's own use stays free, and the ledger
records the exemption so usage is still visible).

## Flow: buying

- **Stripe Checkout** in hosted mode. No card details ever touch Loomer.
- The `checkout.session.completed` webhook writes the ledger entry. Purchases
  are credited by webhook, never by the browser redirect — a user closing the
  tab must not lose credits they paid for.
- Webhook idempotency: unique constraint on `stripe_ref` so a replayed event
  can't double-credit.
- **Auto-reload**: with a saved card, when a debit drops the balance below
  the threshold, charge the pack off-session. Runs mid-generation without
  interrupting it. Opt-in at first purchase, receipt emailed each time,
  switchable off in settings. This is the "never run out" mechanism.
- If an auto-reload charge fails (expired card), generation continues on
  remaining credits and the UI shows a persistent banner. We do not hard-stop
  someone mid-board over a declined card.

**Signup bonus**: 30 credits, enough for one small board. Without it, the
first-run experience is a paywall before anyone has seen the tool work.

## The dependency question

Stripe is not in the approved list in `CLAUDE.md`. Two routes:

1. **`stripe` npm package** — official SDK, typed, handles webhook signature
   verification. One dependency, well-maintained. **Recommended.**
2. **Dependency-free** — hosted Checkout links via REST, webhook signatures
   verified with `node:crypto` HMAC (the same approach as our session
   cookies). No new dependency, maybe 150 extra lines, and we own the
   signature-verification correctness.

Route 1 is recommended: payment code is the wrong place to hand-roll
signature verification to save one dependency. But route 2 is genuinely
viable and matches the auth precedent, so it's Paul's call.

No alternative provider is proposed. Paddle/Lemon Squeezy act as merchant of
record and handle VAT, which is attractive, but both take a significantly
larger cut and neither is in the stack.

## Decisions taken

- **Currency: GBP.** Packs are £10/£25/£50 (150/400/850 credits). API costs are
  in USD, so an adverse FX move compresses margin. Paul accepted that risk
  explicitly rather than pricing in USD.
- **VAT: not collected, deliberately deferred.** Paul's call, risk accepted and
  documented. Stripe Tax can be switched on later without touching the credit
  ledger — the grant path doesn't care what was charged, only that it settled.
- **Stripe SDK, not hand-rolled.** Webhook signature verification is the wrong
  place to save a dependency.

## What was built

- `src/lib/stripe.ts` — packs (GBP, in pence), client, customer creation.
- `POST /api/billing/checkout` — hosted Checkout session. Optionally saves the
  card (`setup_future_usage: off_session`) so auto top-up can charge it.
- `POST /api/billing/webhook` — **the only place a purchase grants credits.**
  Verifies the signature against `STRIPE_WEBHOOK_SECRET`, reads the raw body
  (a reserialised body fails verification), and grants with
  `payment_ref = stripe:<event.id>`. That column is unique, so Stripe's retries
  are no-ops rather than double payouts.
- `src/lib/auto-reload.ts` — off-session charge when a debit drops the balance
  below the user's threshold. Never awaited by the debit path and never throws:
  a card problem must not fail the render that triggered it. It charges but
  never grants — the credit still arrives by webhook, with the same idempotency.
  A decline is recorded and backed off for six hours.
- `GET/POST /api/billing/auto-reload` — settings.
- Billing UI: real purchase buttons, save-card opt-in, auto top-up controls.

## Risks and open questions

- **VAT is not being collected.** Decided, not forgotten. Selling digital
  services to consumers carries obligations that vary by buyer location; at
  low volume the exposure is small, but it grows with revenue and is not
  retroactively cheap to fix. Revisit before any real marketing push.
- **FX.** GBP prices against USD costs. Margin moves with the rate; the pack
  sizes are the lever if it drifts.
- **`stripe_customer_id` is not unique in the database.** Adding a unique
  constraint to an existing table makes `prisma db push` demand
  `--accept-data-loss`, which would fail the Vercel build. Only `ensureCustomer`
  writes it, once per user.
- **Refunds.** No self-serve refund flow proposed. Manual via the Stripe
  dashboard plus an admin ledger grant.
- **Credit expiry.** None proposed. Expiring prepaid credits is a common
  source of complaints and, in some jurisdictions, a consumer-rights problem.
- **Cost drift.** If Google raises prices, margin silently erodes. Mitigation:
  an admin dashboard showing realised cost vs revenue per board, so the ratio
  is observable rather than assumed.
- **Regeneration costs are user-driven.** Someone regenerating a frame twenty
  times spends twenty credits. That's correct — but the UI should make the
  per-click cost visible so it doesn't feel like a trap.

## What ships if approved

1. `CreditLedger` model + `src/lib/credits.ts` (`getBalance`, `debit`,
   `refund`, `grant`) — pure, unit-tested, no Stripe knowledge.
2. Debit/refund wired into `generate-refs`, `generate-shots`, `regen-shot`,
   `regen-ref`, `parse`.
3. `app/api/billing/checkout` + `app/api/billing/webhook`.
4. Balance pill in the header, top-up sheet, pre-flight estimate on generate,
   auto-reload settings, ledger history page.
5. Admin: grant credits, view per-user usage and realised margin.

Sequenced so step 1–2 can ship alone if Paul wants the spending gate live
before payments are wired up.

## Revisited 28 Dec 2026: three faults in the money paths

Found reading the code end to end, before card payment had taken a real
purchase. None was seen in production; each is shown by a test that fails on
the old code or follows directly from what Stripe sends.

1. **One purchase credited twice.** Hosted Checkout sends
   `checkout.session.completed` and `payment_intent.succeeded` for the same
   money, the checkout route copies the pack metadata onto both, and grants
   were keyed on the event id. The key is now the payment intent
   (`stripe:<pi_id>`), which both events share. This replaces "grants with
   `payment_ref = stripe:<event.id>`" above. `src/lib/stripe-purchase.ts`.
2. **A balance could be overdrawn.** `debit` read the balance and wrote the
   charge as two statements. Eight requests against five credits: six went
   through. Read and write now share one serializable transaction.
3. **Automatic top-up could charge several times for one shortfall.** Every
   debit under the threshold started its own off-session charge until the
   first one's webhook landed. A claim on the user row
   (`auto_reload_started_at`) now lets one request charge; it clears when the
   charge settles or fails and lapses after ten minutes.

### Two changes to how automatic top-up behaves

- **It now grants credits itself when the charge settles at once.** The
  original rule was "it charges but never grants". That rule protected against
  a double grant, which the payment-keyed ledger now does by construction: the
  webhook's grant for the same payment is a no-op. Granting at once is what
  lets the next change work.
- **It covers a render the balance cannot.** Before, top-up only ran *after* a
  debit that crossed the threshold. A user on 30 credits with a threshold of
  25 who started a 42-credit board was refused, with top-up switched on and a
  card saved. Now a debit that falls short tops up first and tries once more.
  It charges only if one pack would cover the render; otherwise it charges
  nothing and the render is refused as before. The billing page says so.

Still true: it never fails the render that triggered it, and a declined card
is left alone for six hours.

### Built the same day: the cost is shown before the spend

Step 4 of "What ships if approved" was only part done: the 402 led to a link
to the billing page. Now:

- The board prices its next render beside the button, on the chosen model,
  against the balance (`src/lib/board-cost.ts`).
- A render that is refused, or would be, opens the packs in place with the
  one that covers the shortfall picked out. Checkout returns to that board
  (`returnTo`, checked by `src/lib/return-path.ts`), and the board waits for
  the webhook before saying the credits are in.
- Packs live in `src/lib/packs.ts`, free of the Stripe SDK, so the browser
  can read them. `stripe.ts` re-exports them.

Prices and pack sizes were not changed.

## Revisited 29 Dec 2026: writing a board is charged

**Decision (Paul, 29 Dec 2026):** charge for writing the board. Until now the
plan, the shots, the continuity check and "Update shots" all called Claude for
nothing, so any free account could write boards without limit on the owner's
key.

**The price: 2 credits to plan a board, then 1 credit for each shot written.**

- `PLAN_CREDIT_COST = 2`, charged when writing starts, refunded if the plan
  fails. It exists so a plan is never free to ask for.
- `SHOT_WRITE_CREDIT_COST = 1`, charged per scene by `/write-shots` for the
  shots that scene is about to write, with a refund for any that do not come
  back. A retry asks only for the missing shots, so it is charged only for
  those. A scene rewritten on purpose is charged again: it costs again.
- A board the model writes in one request (the two fallbacks, and
  `mode: 'single'`) only learns its shot count at the end. It is charged then,
  as far as the balance goes (`debitUpTo`). The most an account can come out
  ahead this way is one board's shots, once, since a zero balance cannot start
  another plan.

**Why per shot and not a flat fee.** Cost follows shots. Estimated from the
two real boards in hand (Leo, 14 shots, 86k characters; Wrong Midnight, 21
shots, 143k characters) on Sonnet 4.6 at $3 in / $15 out with the skill
cached: about $0.55 for 12 shots, $0.87 for 21, $1.70 for 45. A flat 10
credits would have lost money on every board over about 19 shots, which is
most of the ones made so far. At 2 + 1 a shot the margin holds near 2x at any
length, the same as pictures. **These are estimates from output size, not
metered token counts**: `writing_usage` is logged per request and
`writing_meta` is stored per board, so the real figure can replace them.

**Not charged, on purpose:** the continuity check and "Update shots". They
make a paid board better and are small. If they are abused they are the next
thing to price.

**Where the user sees it.** The script page states the price before anything
is written. The cast checkpoint prices the shots against the balance. If the
balance won't write what is left the page stops before spending, keeps the
plan, and offers the packs; with automatic top-up on it leaves the server to
top up instead. A script refused for want of the plan fee is kept across the
trip to checkout.

## Revisited 29 Dec 2026: model prices, and Nano Banana 3 as the default

**Decisions (Paul, 29 Dec 2026):** raise Pro to 4 credits; Nano Banana 3 is
the best model, so it is the one a board starts on.

| Model | Google, a picture | Credits | Charged (at 6.25p a credit) | Kept a picture |
|---|---|---|---|---|
| Nano Banana | $0.039 | 1 | $0.079 | $0.040 |
| Nano Banana 2 | $0.067 | 2 | $0.158 | $0.091 |
| **Nano Banana 3** | **$0.0336** | **2** | **$0.158** | **$0.124** |
| Nano Banana Pro | $0.134 | 4 (was 3) | $0.315 | $0.181 |

Charged figures use the £25 pack and $1.26 to the pound, before Stripe's fee.

- **Nano Banana 3's price was a placeholder of 2 credits and stays at 2.**
  Google's rate is $0.0336 at the default 1K size ($30 per million output
  tokens, 1,120 tokens a picture), which is below the original Nano Banana.
  Source: search summaries of Google's pricing page and four third-party
  listings that agree with it. **Google's page itself could not be opened from
  the build environment**, so check it once by hand. Loomer never sets an
  image size, so it gets the 1K default; asking for 2K would cost $0.0504.
- **It is the default** (`DEFAULT_IMAGE_MODEL`), marked "Recommended". Google
  calls it its best and most precise image model, and it keeps three times
  what the old default did per picture. The original Nano Banana stays as the
  1-credit draft tier; Google lists it for shutdown no earlier than 15 March
  2027.
- **Pro at 4** keeps about 18 cents a picture, up from about 10. It is now
  described by what Google still positions it for, lettering and dense detail,
  and no longer carries a mark: with Nano Banana 3 better for most boards at
  half the price, Pro is a specialist choice, not the upsell.
- **An unlisted model** is charged the top rate, now 4.

A board that already saved a model keeps it and its price. A board with no
model of its own takes the new default, and only where Google lists it for
this key; otherwise it starts on the first model listed, as before.

## Revisited 29 Dec 2026: what "a board" means, and the welcome credits

**Decision (Paul, 29 Dec 2026):** the welcome credits should cover one
30-second board with an average number of frames.

**The reference board is now a 30-second film: 12 frames, 6 elements**
(`TYPICAL_BOARD`). It was 24 frames and 8 elements, a guess. Twelve frames is
a shot every 2.5 seconds: Wrong Midnight cuts every 2.1 (21 shots in about 44
seconds), Leo every 5.4 (14 in 76), and a commercial usually sits between 2
and 3. The two boards carry 13 elements over 21 shots and 6 over 14. Two real
boards is a thin sample; `shot_count` on stored boards will give a better
average once there are more of them.

**Every quoted board price now includes writing and reading it**, since both
are charged: plan 2, shots 12, read 2, then 24 pictures (12 stills, 12
frames).

| Model | A 30-second board | Costs the owner | Brings in (£25 pack) |
|---|---|---|---|
| Nano Banana | 40 credits | about $1.62 | £2.50 |
| Nano Banana 3 (default) | 64 | about $1.49 | £4.00 |
| Nano Banana Pro | 112 | about $3.90 | £7.00 |

Owner's cost is the estimated Claude spend ($0.55 to write, $0.13 to read)
plus Google's price for 24 pictures.

**Welcome credits: 70, up from 30** (`SIGNUP_BONUS_CREDITS`). That is the 64
for a board on the default model plus three redone frames. A unit check holds
the figure to the board price so a later price change cannot leave a new user
stranded part way. Used in full it costs the owner about $1.60 an account.
Accounts that already have their welcome credits are not topped up.

**Open risk, not addressed here:** sign-up asks for an email and a password
and nothing else, so the welcome credits can be farmed with throwaway
addresses at about $1.60 a time. If that shows up in the ledger, the fix is
confirming the email before the credits are granted.

The billing page and the packs quote boards on the default model and name it.
The earlier line in this file, "Signup bonus: 30 credits, enough for one small
board", is superseded by this section.

## 29 Dec 2026: a board is read by one request at a time

Found while testing the writing charge: one board was charged for reading its
script three times. Reloading the page, or opening the board in a second tab,
while it is being written makes the page pick the board up again, and both
runs then ask for the read. The shot-writing route already refuses a second
writer for the same scene; the read had no such guard and each request paid.

`Storyboard.parse_started_at` is now a claim on the read. The request that
takes it reads and pays; any other request for that board waits for the result
and is sent it, uncharged. The claim is cleared when the read ends and ignored
once it is older than the longest a request can run, so a read that was killed
cannot lock a board.

Not covered: two tabs that read the same board one after the other, the first
finishing before the second starts, each pay the 2 credits. Telling that apart
from "Rebuild the shot list", which re-reads the same script on purpose, needs
the page to say which it is asking for.

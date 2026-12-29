# REVISIT: where the list of image models comes from

**Status:** built and tested against a stand-in list. **Not yet run against Google's real list**, which needs the production key.

## What was wrong

The models a board could be rendered with were written down in four places: the picker's route, the page's own allow-list, the price table and the billing page. Nothing checked them against what Google offers, so:

- A model Google released did not appear until someone edited all four.
- A model Google switched off stayed in the picker, and every render on it failed.
- The check the route did make (a text request to each model) only caught quota errors. A model that no longer existed read as available.

By December 2026 the list was three models long. Google's deprecations page gives 25 June 2026 as the shutdown date for `gemini-3-pro-image-preview`, the picker's "Pro" option, and Nano Banana 3 (`gemini-nano-banana-3`) had been out since 8 December.

## What was built

- **Google is asked.** `src/lib/image-model-list.ts` lists the models the key can use, keeps the Gemini models that make pictures, and caches the answer for 30 minutes.
- **One place for what Google cannot tell us.** `src/lib/image-models.ts` holds the name shown, the price in credits and the number of reference pictures for each model. Prices, the billing page, the reference limit and the picker all read from it.
- **A model with an entry** is offered to everyone when Google lists it.
- **A model with no entry** is offered to admins only, under Google's own name, at the top price, described as new and untried. Adding an entry releases it to everyone.
- **A preview that has been replaced** is dropped from the picker once its replacement is listed. A board saved on it moves to the replacement, which is the same model at the same price, and the move is saved.
- **Any other known model that Google does not list is kept**, and the picker says it is not in Google's current list. Leaving a model out of a list is not proof it has stopped working, and moving a board changes what it costs.
- **If Google cannot be asked** (no key, no network), every known model is offered, as before.

## To confirm

- **Nano Banana 3 is priced at 2 credits.** Google's pricing page could not be read from the build environment. Third-party pages put it at about 3.4 cents for a 1K picture, which by the rule in `REVISIT-billing.md` would be 1 credit. Confirm and set it in `image-models.ts`.
- **The default stays `gemini-2.5-flash-image`,** which Google now describes as the legacy model. Changing the default changes what a board costs, so it was left alone.
- **`gemini-3.1-flash-image`** is in the registry on the strength of Google Cloud's page for it. If the Gemini API does not list it, it is simply never offered.

## Not done

- The reference limit for Nano Banana 3 is set to 6, the same as Pro. Google's guidance is up to 14. Whether more helps is a thing to try, not to assume.
- Nothing warns when a frame fails because its model has gone. The picker now steers boards away from that; a render on a model that vanishes mid-run fails as any other render does.

## 29 Dec 2026: the default moved to Nano Banana 3

The default was left on the original Nano Banana when the live list went in,
because changing it changes what a board costs. Paul has since made the call:
Nano Banana 3 is the best model and is the default. Prices and the reasoning
are in REVISIT-billing.md.

One consequence for this file's rules: the page used to hand its starting
model to `settleModel` as though the board had saved it, which was harmless
while the default was a model every key lists. It now passes nothing for a
board with no model of its own, so the default is taken only where Google
offers it.

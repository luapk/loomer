# REVISIT: Writing stage — one request → a plan, then shots in parallel

**Status**: Implemented on the branch. Not yet run against the real model — see "What has not been verified".
**Date**: 2026-12-26
**Touches**: PROJECT_BRIEF §3.1 (the skill is the thinking layer) and §3.6 (Inngest for job queues)

## The problem

The storyboard skill wrote a whole board in one streamed response inside one
request. A Vercel function is killed at 800 seconds. A long board does not
finish in that time: a production run was killed at the limit with no error
(the process is killed, so no `catch` runs) and, at the time, nothing saved.
Incremental saving and a stall watchdog turned that into "the tail is lost",
but the ceiling stayed, and the same single stream is why analysis takes about
ten minutes even when it finishes: output tokens arrive one after another, and
most of them are per-shot blocks that do not depend on each other's prose.

## What changed

The skill's own workflow has a seam. Steps 1–4 settle everything shots have to
agree on (the bible, the beats, the shot list with its Arijon annotations);
the skill says to "produce a shot list with these annotations *before* writing
prompts". Step 5 writes one block per shot against that list.

The writing stage now follows that seam:

1. **Plan** (`POST /api/storyboard`). One request: Steps 1–4, plus the Step 6
   audit run against the shot list. It streams as before and is saved as it
   streams.
2. **Shots** (`POST /api/storyboard/[id]/write-shots`). The shot list is split
   into groups and each group is written by its own request, several at a
   time. Each request gets the script and the plan, and writes Step 5 for its
   shots only.
3. **Assemble** (`POST /api/storyboard/[id]/assemble`). The plan and the
   blocks are joined, in shot order, into the same template-shaped markdown
   the single pass produced. The parser reads it unchanged.

Each shots request is its own function invocation with its own 800 seconds, so
no single request carries more than six shots.

### How shots are grouped

By location, not by position. A location's shots go to one writer even when
they are intercut with another location, because that is where the line of
interest and screen positions have to hold. A location with more than six
shots is split evenly; small locations are packed together so a board of
one-shot locations does not become one request per shot.

### What the browser does

The browser runs the groups: up to five at once, the first one alone until it
starts writing (so the others read the prompt cache it creates), halving on a
rate limit, three attempts per group, and a retry asks only for the shots
still missing. If the tab closes, the plan and every finished group are in the
database and reopening the board carries on.

## §3.1 — the skill is still the thinking layer

- `skills/storyboard/` is untouched. Both passes send the whole skill as the
  system prompt.
- Both passes produce markdown in the skill's template. Nothing asks the model
  for JSON and no part of the skill's reasoning has moved into TypeScript.
- The TypeScript added here reads structure, not meaning: it finds H2
  sections, reads the shot-list table for numbers and location IDs, and
  splits blocks on `### Shot` headings.

One thing is added that is not in the skill: the plan request asks for a
short `## Scene geography` section — per location, the line of interest, the
camera side, and who is frame left and right. In a single pass the model
carries that in its head from one block to the next. Split across requests it
has to be written down or two writers can pick opposite sides. It is given to
the shot writers and removed before the board is saved, so the shipped
markdown has only the template's sections.

## §3.6 — why not Inngest

The brief names Inngest for long-running work. It is not installed: it is not
in `package.json` and nothing in the app uses it. Adding it means a new
dependency, a new account, signing keys in Vercel and a served endpoint —
a larger change than this one, and one that should be its own decision.

The browser was chosen as the orchestrator instead because it needed nothing
new. The cost is that writing only progresses while a tab is open. That was
already true of the single pass, and it is now recoverable where before it
was not. `write-shots` takes a group index and is idempotent (it keeps what a
group already has and writes only what is missing), so a queue could call the
same route later without changing it.

**This is the part to review.** If Inngest is still the intent, pass 2 is the
obvious first workflow to move onto it.

## What is traded away

- **Writers do not see each other's prose.** A single pass can echo a phrase
  from shot 03 in shot 11. Now each group sees the plan and the script, not
  the other groups' blocks. Bible descriptions are quoted from the plan, so
  identity text stays consistent; incidental phrasing may not.
- **The audit runs on the plan, not the written shots.** It checks the shot
  list as planned. A problem introduced while writing a block is not caught
  by it. (The parser's integrity checks and the continuity check still run on
  the result.)
- **More input tokens.** Every group re-sends the skill, the script and the
  plan. Caching makes all but the first a cache read, which is why the cache
  lifetime was raised (below).

## Fallbacks

- The model writes the shot blocks in the plan anyway → the response is
  treated as a finished board.
- The shot list cannot be read as a numbered table → the same request writes
  the board in one pass, as before.
- A group leaves shots out → it is asked again for those shots only.
- A shot fails three attempts → the user chooses: retry, or keep the board up
  to the shot before the gap. A board is never assembled with a hole in its
  numbering.
- `mode: 'single'` on the request forces the old path.

## Prompt cache lifetime

The skill prompt is about 9k tokens and was cached for five minutes, so a
second board more than five minutes after the first paid for it again. System
and shared-context blocks are now marked `ttl: '1h'`. The installed SDK
(0.30.1) predates that option in its types, so it is sent through a local
structural type, and a request the API rejects before any text is retried
once with the default lifetime.

Every writing request now logs one JSON line (`event: "writing_usage"`) with
input, output, cache-write and cache-read tokens, time to first token and
total time. Before this the route logged nothing, which is why the audit
could only estimate where the ten minutes went.

## What has not been verified

- **No request in this change has been made to the real model.** There is no
  API key in the environment it was built in. The pipeline is covered end to
  end by browser tests against a stand-in server (`tests/e2e/writing.spec.ts`,
  `tests/e2e/fake-anthropic.ts`), which proves the plumbing — grouping,
  parallel requests, retries, resume, assembly, parsing — and nothing about
  what the model writes.
- **Whether the model follows the split.** That it stops after the plan,
  writes only the shots it is asked for, and holds the stated geography is
  expected from how the requests are worded, not observed. The fallbacks
  above exist because of this.
- **Whether quality holds.** Compare a board written both ways (`mode:
  'single'` against the default) before relying on it for client work.
- **Speed.** The estimate is roughly half the wall-clock time for a 30-shot
  board, and a 45-shot board finishing at all. It is arithmetic on output
  volume and concurrency, not a measurement. The usage log lines will give
  the real figure on the first run.
- **The one-hour cache option** on this SDK version and model. If the API
  refuses it, the fallback keeps requests working at the old lifetime;
  `cache_read_input_tokens` in the usage log shows which happened.

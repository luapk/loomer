# REVISIT: what a frame is given, and how big things are

**Status:** built and unit-tested, **not yet tried against the image model.** The diagnosis comes from 21 real frames; the cure has only been run against the same board's text. Needs a human to re-render that board before it is trusted.

## What went wrong

A 21-shot board ("Wrong Midnight") came back with:

- a brass orb in nearly every frame, including a balcony fifteen storeys away from it
- a 20 metre chrome hand drawn 4 to 5 metres tall, and a 1 cm fuse drawn as a ship's hawser
- a lit match forced into close-ups that describe it as "below frame"
- one character with three different faces
- an "S.C." patch on two people who do not wear it, and "TERRA" engraved on the orb
- two different designs for one ship
- extreme close-ups rendered as medium shots

## The decisions being revisited

1. **Every prop on the board was attached to every frame.** Commit `dfc3763` added this so a hero product would hold its look. It was never a section 3 decision, and it contradicts the brief, which says "Cap at 4 conditioning images per call". On this board it meant 7 to 9 reference pictures per frame. Google's guidance for `gemini-2.5-flash-image` is that it works best with up to 3.
2. **The story-state block told the model that any prop with a state covering this shot was "visibly true in this frame".** That was added for a board where a rope had to stay tied. Here it ordered a match, an orb and a patch into frames that do not show them.
3. **"Persisting from previous shots" was read as "on screen".** The storyboard skill uses that line for continuity of the world, not of the frame: "PROP-FUSE (the spark is out of frame below)".
4. **Nothing carried physical size.** A reference still fills its canvas whether it shows a matchstick or a tower, and the frame prompt gave shot size as a trade code ("ECU").

## What was built

### A frame is given only what it shows

- `continuity.props_in_frame` is a new parser field: the props the frame shows, for every shot.
- For boards parsed before it existed, `propsInFrame()` works it out. A prop introduced in the shot is in. A carried prop is in when the frame's description names it as on screen. "Below frame", "out of shot" and the like count as out. In a tight frame, "a glow from the orb" counts as out. A prop that is worn or held and is not named (a rope on wrists) stays in for any frame wider than a medium close-up.
- Reference pictures are capped: 4 by default, 6 for `gemini-3-pro-image`. Characters first, then the place and props, with props ahead of the place in tight frames. A scene master takes one slot.
- The story-state block lists only props in the frame.
- The frame editor's cast follows the same rule. Taking a prop out, or putting one in, is saved on the shot as `props_in_frame`.

On the Wrong Midnight board this takes every frame from 7 to 9 reference pictures down to between 1 and 4.

### Sizes are stated

- Each frame prompt carries a REAL SIZES block for the people, place and props in it, with large measurements put against a standing adult ("20 metres (about 12 times the height of a standing adult)").
- `real_size` is a new parser field. For older boards the size is read out of the Bible entry: the sentences with the largest measurements, skipping positions ("20cm above the skin") and, for a person, anything that is not about how they stand.
- A place with its own Bible entry that the frame names (the hand, inside the plaza) brings its size with it.
- Shot size is written out with what fills the frame, ahead of everything else in the prompt.

### Reference stills

- Stills and frames are told to keep surfaces plain unless the description spells out lettering.
- Entries that are one subject in two states, or a place inside another place, are linked (`based_on`, with fallbacks for older boards). The second still is drawn from the first.

## Deviation from the brief to confirm

The brief says 4 reference pictures per call. This allows 6 on the Pro model, which Google documents as holding more. If that is not wanted, `referenceBudget()` in `src/lib/frame-inputs.ts` is the one place to change.

## What this costs

- **A hero product no longer rides along.** It appears where the frame names it or where it is added in the frame editor. A board whose prompts say "the brush" for PROP-ORAL-B-IO will still match on "brush"; one that never names the product in a frame will not show it.
- **Frames rendered before this change are not marked out of date.** Every one of them would be, and that would read as the tool calling its own work stale. Re-render the board to get the new rules.
- **The fallback reads prose.** It will be wrong sometimes, in both directions. `props_in_frame` from the parser is the real answer and needs a re-parse.

## Not addressed

- **Faces.** Fewer competing pictures should help, and nothing here targets identity directly. A face close-up reference per character is the next step if it persists.
- **Scenes.** Intercut scenes still split by location, and the scene master stays opt-in (see `REVISIT-scene-master.md`).
- **Reference size.** The brief says to resize references to 1024. That is not done; it needs `sharp` as a direct dependency.
- **A linked still follows the first candidate** when the base has not been approved yet. Redoing the linked still after approval uses the approved one.

## How to test

1. Re-render the Wrong Midnight board on the default model.
2. Check frames 9 to 13 (the balcony): no orb, no patch on Atticus.
3. Check frames 1, 5 and 7: the hand should dwarf Rio.
4. Check frames 4, 8 and 20: no match unless the frame names it in view.
5. Check frames 16 to 21: one ship.
6. If faces still drift, try the Pro model before anything else.

## Second pass, after the board was rendered again

The re-rendered board was better (no orb on the balcony, one ship, a steadier face) and showed what the first pass had not fixed. The board was not written again, only its stills and frames, so none of the parser fields below were in play: everything here had to work from the text.

### What was still wrong

- **Sizes stated in metres were not held.** The 20 m hand came back about three times the height of the woman in front of it. The wide-shot wording also said a person takes "about half the frame height", which was read as a target.
- **A reflection was drawn as the thing.** Frame 8 wanted the ship as a faint, upside-down reflection in a puddle. Its still was attached, so it was drawn as a bright object on the paving, the size of a toy.
- **The street off the plaza was another town.** It was linked to the plaza, but the note sent with the plaza's picture was written for one thing in two states and told the model to take the background from the description.
- **"TERRA" stayed on the orb.** Nothing in the script asks for it.

### What changed

- **Proportions.** Where a frame holds something far bigger than a person, the prompt now gives a ladder: the largest thing, then each other thing as a fraction of it ("stands about 1.7 m, about one twelfth the size of the chrome hand"), and a plain instruction not to draw the giant as a few times a person's height. A wide shot is told to frame for the giant. The half-the-frame figure is gone. See `buildProportions` in `src/lib/scale-ledger.ts`.
- **One size across states.** A ship that is 20 m in wireframe is 20 m solid, even when the Bible says so only once.
- **Seen at one remove.** A prop the description names only as a reflection, a shadow or a picture is not sized and is described as such. When the description also asks for it to be faint, its reference still is not attached. See `src/lib/seen-indirectly.ts`. This is a further narrowing of "attach what the frame shows".
- **Same world.** A place linked to a different place is drawn from that place's picture with a note to share its architecture, paving, light sources and weather. One place at two times of day keeps the old note.
- **Lettering.** Reference prompts end with a reminder that unlabelled surfaces stay blank, and frames are told not to copy lettering seen in a still.
- **A size nudge per frame.** The frame editor can ask for anything in the frame to be drawn smaller, bigger or much bigger. It is stored on the shot (`continuity.size_in_frame`) and comes last in the size block, where it wins.

Frames rendered before this pass are not flagged as out of date by the new wording (the fingerprint's `rule` went from 2 to 3).

### Not addressed in this pass

- **Faces** are still held only by each character's one still.
- **Who stands on which side** in a two-shot seen from behind (frames 9 and 12 swapped the pair) depends on `screen_positions`, which this board does not have.
- **A thing caught mid-change** (frame 16, the ship half drawn) is drawn finished when its finished still is attached.

### How to test this pass

1. Redo the street still, then the orb still. The street should now share the plaza's lanterns and brick; the orb should carry no lettering.
2. Re-render frames 7, 8, 12 and 21.
3. Frame 7: the hand about twelve times her height. Frame 8: a faint reflection in a puddle and no ship on the ground. Frame 21: Rio small under a ship about twelve times her length.
4. If one is still off, open the frame, use "How big things are", and re-render.

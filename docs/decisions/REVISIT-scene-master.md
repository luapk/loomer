# REVISIT: giving photoreal frames a picture of their own scene

**Status:** built, off by default, **not yet tried against the image model.** Needs a human to run it on a real scene before it is trusted.

## The decision being revisited

Photoreal frames are rendered without sight of each other. `generate-shots` passes the previous frame only in `WATERCOLOUR_SKETCH`, with this comment:

> prevFrame spatial continuity is only safe in watercolour mode — in photoreal mode Gemini composites the image content rather than reading it as a spatial reference.

That was learned the hard way and it still stands. This change does not pass the previous frame in photoreal.

## The problem it leaves

Each photoreal frame gets the location's reference still and its own prompt. Where the door is, which side of the table someone sits on and where the light comes from are decided again for every frame. The continuity check can report the result but nothing prevents it.

## What was built

An option on the board, "Hold each scene's layout to its wide shot" (`Storyboard.scene_master`, default `false`, photoreal only).

When on:

- Each scene's widest shot is rendered first (`pickSceneMaster`: MWS or wider, the widest wins, the earliest of equals). A scene with no wide shot has no master and is rendered as before.
- The master's frame is attached to the scene's other frames under `GEOGRAPHY_REFERENCE_NOTE`, which says it is the same room from a different camera set-up and is to be used only for where things are.
- A frame records the master it was laid out against. If the master is re-rendered, those frames are marked out of date.
- Single-frame re-renders get the same guide.

## Why this might work where the previous frame did not

- The previous frame is usually a similar set-up to the one being asked for, which invites copying. A wide master is a different size from almost every frame that uses it.
- The instruction names the difference (different distance, angle and framing) rather than only forbidding copying.

That is a reason to test it, not evidence that it works.

## How to try it

1. Pick a board with one scene that has a wide shot and four or more other frames.
2. Render the scene with the option off. Keep the frames.
3. Switch it on and re-render the same scene.
4. Look for: the master inset or bordered inside another frame; close-ups that have turned into wides; furniture and people from the master appearing where the new camera could not see them.

If any of those show up more than occasionally, leave the option off and delete it. If the layout holds and none appear, consider making it the default for photoreal.

## What it costs

Nothing extra in credits: the master is a frame the board renders anyway. One more image is attached to each other frame in the scene.

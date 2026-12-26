/**
 * The ways a rendered frame can be re-directed from the frame editor.
 *
 * Grouped the way a director thinks about a set-up: how big the subject is,
 * who the shot covers, where the camera sits, what is on the front of it,
 * how the frame is arranged and lit, and what the performance is doing.
 *
 * A group marked `exclusive` holds alternatives (a shot cannot be both a
 * close-up and a wide), so picking one replaces another from the same group.
 * The rest combine freely.
 *
 * Each `prompt` is sent to the image model word for word and is also how a
 * kept variation is recognised in a stored prompt, so changing the wording of
 * an existing one orphans it on boards that already kept it.
 */

export interface ShotVariation {
  id: string;
  label: string;
  prompt: string; // injected into Director's note
}

/** The editor shows one section at a time. */
export const VARIATION_SECTIONS = ['Camera', 'Frame', 'Light', 'Performance'] as const;
export type VariationSection = (typeof VARIATION_SECTIONS)[number];

export interface VariationGroup {
  id: string;
  section: VariationSection;
  label: string;
  /** Alternatives: at most one of these applies to a frame. */
  exclusive: boolean;
  variations: ShotVariation[];
}

export const SHOT_VARIATION_GROUPS: VariationGroup[] = [
  {
    id: 'size',
    section: 'Camera',
    label: 'Shot size',
    exclusive: true,
    variations: [
      { id: 'wider', label: "One size wider", prompt: "Pull back, wider framing revealing more environment, subject smaller." },
      { id: 'tighter', label: "One size tighter", prompt: "Push in, tighter framing on subject, more intimate and intense." },
      { id: 'establishing', label: "Establishing", prompt: "Extreme wide establishing shot. The location fills the frame and any figures are small within it, so we read where we are before who is there." },
      { id: 'full', label: "Full shot", prompt: "Full shot. The subject is seen head to toe with a little room above and below, and enough of the surroundings to place them." },
      { id: 'cowboy', label: "Medium wide", prompt: "Medium wide (cowboy) shot. The subject is framed from mid-thigh up, with room for gesture and body language." },
      { id: 'medium', label: "Medium", prompt: "Medium shot. The subject is framed from the waist up, the neutral conversational distance." },
      { id: 'mcu', label: "Medium close-up", prompt: "Medium close-up. The subject is framed from the chest up, with the face clearly readable and a little of the setting still present." },
      { id: 'closeup', label: "Close-up", prompt: "Close-up. The face fills most of the frame from collarbone to hairline, and the background falls away." },
      { id: 'xcu', label: "Extreme close-up", prompt: "Extreme close-up on face, eyes, hands, or mouth filling the entire frame. Maximum intimacy and psychological intensity." },
      { id: 'insert', label: "Insert", prompt: "Extreme close-up insert, isolate a specific detail or object within the scene." },
    ],
  },
  {
    id: 'coverage',
    section: 'Camera',
    label: 'Coverage',
    exclusive: true,
    variations: [
      { id: 'single', label: "Clean single", prompt: "Clean single. One subject alone in the frame, with nobody else visible, not even an edge of a shoulder." },
      { id: 'two_shot', label: "Two-shot", prompt: "Two-shot. Both subjects share the frame at similar size, with the space between them visible, so the relationship reads in one picture." },
      { id: 'group', label: "Group shot", prompt: "Group shot. Everyone in the scene is in frame together, arranged in depth so that no face is hidden." },
      { id: 'ots', label: "Over the shoulder", prompt: "Over-the-shoulder composition, figure A in partial foreground (back of head/shoulder visible, slightly soft), figure B beyond as the in-focus subject. Maintain correct screen-side positions from the shot description." },
      { id: 'dirty_single', label: "Dirty single", prompt: "Dirty single, tight single on the primary subject in sharp focus, secondary character's shoulder or side of head entering the extreme foreground as a soft out-of-focus blur, giving relational depth without cutting away. Refer to the shot description to determine who is primary and who is the foreground presence." },
      { id: 'pov', label: "Point of view", prompt: "Strict first-person point-of-view, the camera IS one character's eyes. We see exactly what they see from their optical position. No face is visible; only body parts (hands, arms) may enter frame naturally. Normal lens geometry, no distortion." },
      { id: 'reaction', label: "Reaction shot", prompt: "Reaction shot. Hold on the listener or onlooker, not the person acting or speaking, so the moment lands on their face." },
    ],
  },
  {
    id: 'angle',
    section: 'Camera',
    label: 'Camera height',
    exclusive: true,
    variations: [
      { id: 'eye_level', label: "Eye level", prompt: "Camera at the subject's eye level, lens parallel to the ground. Neutral and observational, with no tilt up or down." },
      { id: 'low', label: "Low angle", prompt: "Low camera angle looking up, subjects dominant, powerful, looming." },
      { id: 'high', label: "High angle", prompt: "High camera angle looking down, subjects small, vulnerable, observed." },
      { id: 'ground', label: "Ground level", prompt: "Camera on the ground looking along it or steeply up. Floor texture sits in the foreground and the subject towers above." },
      { id: 'overhead', label: "Overhead", prompt: "Directly overhead bird's-eye view, god's-eye perspective, voyeuristic." },
    ],
  },
  {
    id: 'side',
    section: 'Camera',
    label: 'Camera side',
    exclusive: true,
    variations: [
      { id: 'frontal', label: "Front on", prompt: "Camera directly in front of the subject, square to their face and body. Flat, direct and confrontational." },
      { id: 'three_quarter', label: "Three-quarter", prompt: "Front three-quarter angle on the subject, camera roughly 45 degrees off the subject's facing direction, both eyes visible with one side of the face favoured, the far side foreshortened. The classic dimensional coverage angle: never flat-on, never full profile. Keep the subject's established screen side and eyeline direction." },
      { id: 'profile', label: "Profile", prompt: "Full side-on profile of the subject. One eye visible, the nose and jaw drawn as an outline against the background." },
      { id: 'behind', label: "From behind", prompt: "Camera behind the subject, looking past the back of their head and shoulders at what they are facing. Their face is not visible." },
    ],
  },
  {
    id: 'lens',
    section: 'Camera',
    label: 'Lens',
    exclusive: true,
    variations: [
      { id: 'wide_lens', label: "Wide lens", prompt: "Shot on a wide-angle lens (around 24mm), close to the subject. Expanded space, strong perspective lines, the background visibly further away." },
      { id: 'normal_lens', label: "Normal lens", prompt: "Shot on a normal lens (around 50mm). Natural perspective close to the human eye, with no stretching or compression." },
      { id: 'long_lens', label: "Long lens", prompt: "Shot on a long telephoto lens (around 135mm) from a distance. Compressed perspective, the background stacked up large and close behind the subject." },
      { id: 'macro', label: "Macro", prompt: "Macro lens at very close range. A tiny detail fills the frame with fine surface texture visible and a paper-thin plane of focus." },
      { id: 'fisheye', label: "Fisheye", prompt: "Extreme fisheye lens, barrel-distorted ultra-wide-angle with severe curved distortion at the frame edges, immersive and disorienting. External camera position (not POV), distorted perspective warping the whole scene." },
    ],
  },
  {
    id: 'composition',
    section: 'Frame',
    label: 'Composition',
    exclusive: false,
    variations: [
      { id: 'thirds', label: "Rule of thirds", prompt: "Compose on the rule of thirds. The subject sits on a vertical third line with their eyes on the upper third." },
      { id: 'centred', label: "Centred and symmetrical", prompt: "Dead-centre, symmetrical composition. The subject is on the vertical centre line and the setting balances evenly on both sides." },
      { id: 'negative_space', label: "Negative space", prompt: "Generous negative space. The subject is small and off to one side, and most of the frame is empty wall, sky or darkness." },
      { id: 'lead_room', label: "Looking room", prompt: "Leave looking room. The subject is placed to one side with open space in the direction they are facing." },
      { id: 'short_sided', label: "Short-sided", prompt: "Short-sided framing. The subject is pushed to the edge they are facing, with the empty space behind them, for unease." },
      { id: 'frame_in_frame', label: "Frame within a frame", prompt: "Frame within a frame. The subject is seen through a doorway, window, mirror or gap that boxes them inside the picture." },
      { id: 'leading_lines', label: "Leading lines", prompt: "Strong leading lines. Architecture, a road, a table edge or light converge on the subject and pull the eye to them." },
      { id: 'foreground', label: "Foreground element", prompt: "Strong out-of-focus foreground element framing or partially obscuring the scene." },
      { id: 'dutch', label: "Dutch tilt", prompt: "Canted Dutch angle, frame tilted, psychological unease or disorientation." },
    ],
  },
  {
    id: 'depth',
    section: 'Frame',
    label: 'Focus',
    exclusive: true,
    variations: [
      { id: 'shallow', label: "Shallow focus", prompt: "Shallow depth of field, subject sharp, background and foreground blurred to bokeh." },
      { id: 'deep', label: "Deep focus", prompt: "Deep focus, foreground, subject, and background all sharp simultaneously." },
      { id: 'soft_background', label: "Subject isolated", prompt: "The subject is crisply separated from a clean, simple, softly blurred background with nothing behind them competing for attention." },
    ],
  },
  {
    id: 'lighting',
    section: 'Light',
    label: 'Lighting',
    exclusive: false,
    variations: [
      { id: 'soft', label: "Soft and even", prompt: "Soft diffused high-key lighting, minimal shadows, gentle and naturalistic." },
      { id: 'noir', label: "High contrast", prompt: "High contrast low-key lighting, single hard source, deep shadows, noir register." },
      { id: 'side_light', label: "Side light", prompt: "Lit hard from one side. Half the face is bright and half falls into shadow, with a clear line down the nose." },
      { id: 'backlit', label: "Backlit rim", prompt: "Backlit. The key light is behind the subject, drawing a bright rim along hair and shoulders while the face stays softly filled." },
      { id: 'silhouette', label: "Silhouette", prompt: "Subjects as silhouettes against bright background, contre-jour, mysterious." },
      { id: 'top_light', label: "Top light", prompt: "Lit from directly overhead. Eye sockets fall into shadow and a pool of light sits on the floor or table around the subject." },
      { id: 'under_light', label: "Under light", prompt: "Lit from below. Shadows run upwards across the face, uncanny and theatrical." },
      { id: 'window', label: "Window light", prompt: "Lit by daylight through a window to one side. Soft and directional, falling off across the room." },
      { id: 'practical', label: "Practical sources", prompt: "Lit by practical sources only, lamps, screens, candles, windows motivating all light." },
      { id: 'neon', label: "Coloured light", prompt: "Lit by saturated coloured light, such as neon or a screen glow. Two contrasting hues, one warm and one cool, on opposite sides of the subject." },
    ],
  },
  {
    id: 'time',
    section: 'Light',
    label: 'Time of day',
    exclusive: true,
    variations: [
      { id: 'golden', label: "Golden hour", prompt: "Warm golden hour light, long shadows, amber fill, magic hour." },
      { id: 'midday', label: "Hard midday sun", prompt: "Hard midday sun from high overhead. Short, sharp shadows, bleached highlights and a bright, hot feel." },
      { id: 'overcast', label: "Overcast", prompt: "Flat overcast daylight. Soft and shadowless, with muted colour and a grey sky." },
      { id: 'blue_hour', label: "Blue hour", prompt: "Blue hour, just after sunset. Cool, deep blue ambient light with warm artificial lights starting to glow." },
      { id: 'night', label: "Night", prompt: "Night. Darkness dominates the frame, with the subject picked out by a few motivated sources and deep shadow elsewhere." },
    ],
  },
  {
    id: 'motion',
    section: 'Frame',
    label: 'Movement',
    exclusive: true,
    variations: [
      { id: 'frozen', label: "Frozen action", prompt: "Action frozen at its peak with a fast shutter. Everything is pin-sharp, including hair, fabric and droplets caught mid-air." },
      { id: 'motion_blur', label: "Motion blur", prompt: "A slow shutter. The moving subject streaks with motion blur while anything still stays sharp." },
      { id: 'panning', label: "Tracking blur", prompt: "Camera tracking with the moving subject. The subject is sharp and the background smears into horizontal streaks." },
      { id: 'handheld', label: "Handheld feel", prompt: "Handheld documentary feel. Slightly off-level, imperfectly framed, as if grabbed in the moment by an operator close to the action." },
      { id: 'locked_off', label: "Locked off", prompt: "Locked-off tripod frame. Perfectly level, composed and still, with clean verticals." },
    ],
  },
  {
    id: 'register',
    section: 'Performance',
    label: 'Mood',
    exclusive: true,
    variations: [
      { id: 'tension', label: "Heighten tension", prompt: "Heighten psychological tension, claustrophobic framing, oppressive composition." },
      { id: 'intimate', label: "More intimate", prompt: "More intimate and private, close, personal, a moment of vulnerability." },
      { id: 'epic', label: "Epic scale", prompt: "Grand scale, vast environment, characters dwarfed by their surroundings." },
      { id: 'calm', label: "Calm and still", prompt: "Calm and still. Open, balanced composition, relaxed posture, nothing in the frame pulling for attention." },
      { id: 'comic', label: "Playful", prompt: "Playful and comic. A clean, readable composition that makes the gag or the awkwardness easy to see, with a light touch." },
      { id: 'lonely', label: "Isolated", prompt: "Isolation. The subject is alone and small in a large, empty or indifferent space." },
    ],
  },
  {
    id: 'expression',
    section: 'Performance',
    label: 'Expression',
    exclusive: true,
    variations: [
      { id: 'neutral', label: "Neutral", prompt: "Character expression: neutral and unreadable. Face at rest, mouth closed, eyes steady." },
      { id: 'joy', label: "Joy", prompt: "Character expression: genuine joy or laughter, eyes crinkled, open smile, light and alive." },
      { id: 'amused', label: "Amused", prompt: "Character expression: quietly amused. A small closed-mouth smile at one corner and a glint in the eyes." },
      { id: 'tender', label: "Tender", prompt: "Character expression: tender and warm. Soft eyes, relaxed brow, a gentle half-smile." },
      { id: 'surprise', label: "Surprise", prompt: "Character expression: delighted surprise, eyebrows raised, eyes wide, an involuntary smile breaking through." },
      { id: 'awe', label: "Awe", prompt: "Character expression: awe and wonder. Eyes wide and lifted, lips slightly parted, face open." },
      { id: 'relief', label: "Relief", prompt: "Character expression: relief. Shoulders dropped, eyes closing or softening, breath let out." },
      { id: 'resolve', label: "Resolve", prompt: "Character expression: quiet determination, steady gaze, composed face, inner decision made." },
      { id: 'thinking', label: "Thinking", prompt: "Character expression: deep in thought. Gaze unfocused and off to one side, brow slightly drawn, lips pressed." },
      { id: 'confusion', label: "Confusion", prompt: "Character expression: genuine confusion or puzzlement, brow furrowed, head slightly tilted, trying to make sense of something." },
      { id: 'suspicion', label: "Suspicion", prompt: "Character expression: suspicion. Eyes narrowed and sidelong, head turned slightly away, mouth tight." },
      { id: 'smug', label: "Smug", prompt: "Character expression: smug and knowing. One eyebrow raised, a closed-mouth smirk, chin slightly lifted." },
      { id: 'embarrassed', label: "Embarrassed", prompt: "Character expression: embarrassment. Eyes dropped, a tight awkward smile, shoulders drawn in." },
      { id: 'worry', label: "Worry", prompt: "Character expression: worry. Inner brows pulled up and together, lips pressed, eyes searching." },
      { id: 'sadness', label: "Sadness", prompt: "Character expression: quiet sadness. Eyes lowered, mouth soft and turned down, face heavy." },
      { id: 'grief', label: "Grief", prompt: "Character expression: raw grief or anguish, eyes glistening, mouth drawn, weight of loss visible." },
      { id: 'fear', label: "Fear", prompt: "Character expression: wide-eyed fear or dread, pupils dilated, brow raised, jaw tense." },
      { id: 'shock', label: "Shock", prompt: "Character expression: sudden shock or disbelief, frozen, mouth slightly open, caught off-guard." },
      { id: 'disgust', label: "Disgust", prompt: "Character expression: disgust. Nose wrinkled, upper lip raised, head pulling back." },
      { id: 'rage', label: "Rage", prompt: "Character expression: barely-contained rage, jaw set, eyes narrowed, temples tight." },
      { id: 'pain', label: "Pain", prompt: "Character expression: physical pain. Eyes squeezed, teeth clenched, face tight with strain." },
      { id: 'bored', label: "Bored", prompt: "Character expression: boredom. Heavy eyelids, slack mouth, gaze drifting." },
    ],
  },
  {
    id: 'eyeline',
    section: 'Performance',
    label: 'Eyeline',
    exclusive: true,
    variations: [
      { id: 'to_camera', label: "To camera", prompt: "The subject looks straight down the lens, making direct eye contact with the viewer." },
      { id: 'off_camera', label: "Just off camera", prompt: "The subject looks just past the lens to one side, as if at someone standing beside the camera." },
      { id: 'eyes_down', label: "Eyes down", prompt: "The subject looks down, away from the lens, at their hands or the floor." },
      { id: 'looking_away', label: "Looking away", prompt: "The subject looks off into the distance beyond the edge of the frame, attention elsewhere." },
      { id: 'eyes_closed', label: "Eyes closed", prompt: "The subject has their eyes closed." },
    ],
  },
];

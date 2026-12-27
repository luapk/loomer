/**
 * A cut-down "Wrong Midnight" board: the one where an orb turned up in nearly
 * every frame and a 20 metre hand rendered as a tabletop ornament. Shared by
 * the tests for what a frame shows and for how big things are.
 */
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

const prop = (id: string, name: string, full_description: string, state_transitions: string | null = null) => ({
  id, name, full_description, state_transitions, reference_still_prompt: `${name} on a plain background.`, generates_reference_still: true,
});

export const board = {
  characters: [
    { id: 'CHAR-RIO', name: 'Rio Novak', full_description: 'Mid-twenties. Slim. Average height, reads as compact. Black bob.' },
    { id: 'CHAR-KEEKEEOKE', name: 'Keekeeoke', full_description: 'Chimpanzee, fully upright. Comes to the Captain\'s shoulder, approximately 160cm standing. Amber eyes.' },
  ],
  locations: [
    { id: 'LOC-PLAZA-NIGHT', name: 'The plaza', full_description: 'A rain-soaked plaza. At its centre a chrome hand 20 metres tall rises from a round stepped plinth. Paper lanterns strung at 8 metres.' },
    { id: 'LOC-STREET', name: 'The street', full_description: 'A narrow street running off the plaza. Shot on a 35mm lens look, 4 m wide.' },
  ],
  props: [
    prop('PROP-MATCH', 'Match', 'A wooden safety match, 5 cm long. Burnt black at the head once spent.', 'Shot 02: lit. Shots 03-21: spent, held in her right hand.'),
    prop('PROP-FUSE', 'Fuse', 'Black cord fuse, 1 cm thick, running up the arm of the hand.', 'Shots 02-05: burning. Shots 06-21: burnt out.'),
    prop('PROP-BRASS-ORB', 'Brass orb', 'A polished brass sphere 2.5 metres across, resting in the chrome palm. Plain, unmarked surface.', 'Shots 01-05: dark. Shot 06: blazes white. Shots 07-21: dark, spent.'),
    prop('PROP-SC-PATCH', 'S.C. patch', 'An embroidered patch the size of a playing card, reading "S.C.", on the right upper arm of the flight suit.'),
    prop('PROP-STORMCUNT-WIREFRAME', 'The Stormcunt (wireframe)', 'A ship 20 metres long drawn in lines of white light.'),
    prop('PROP-STORMCUNT-SOLID', 'The Stormcunt (solid)', 'Same ship as PROP-STORMCUNT-WIREFRAME, now solid. Gloss black hull, 20 metres long.'),
  ],
} as unknown as ParsedStoryboard;

export const shotOf = (
  n: number, scale: string, prompt: string,
  c: { characters?: string[]; location?: string; persisting?: string[]; introduced?: string[]; inFrame?: string[] } = {},
) => ({
  shot_number: n, key_frame_prompt: prompt,
  grammar: {
    scale, angle: 'Eye-level', lens: '35mm', screen_direction: 'Neutral', triangle_position: 'Head-on',
    camera_move: 'Static', line_of_interest: 'Rio to the hand', thirty_degree_check: 'n/a', cut_in: 'Hard cut', cut_out: 'Hard cut',
  },
  continuity: {
    characters: c.characters ?? ['CHAR-RIO'], location_id: c.location ?? 'LOC-PLAZA-NIGHT',
    props_persisting: c.persisting ?? [], props_introduced: c.introduced ?? [],
    light_direction: 'lanterns', time_of_day: 'night',
    ...(c.inFrame ? { props_in_frame: c.inFrame } : {}),
  },
}) as unknown as ParsedStoryboard['shots'][number];

// Every prop on the board "persists" from the Bible's point of view.
export const everything = board.props.map((p) => p.id);


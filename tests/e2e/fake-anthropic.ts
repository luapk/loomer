/**
 * A stand-in for the Anthropic Messages API, for end-to-end tests.
 *
 * The writing pipeline is mostly plumbing — streams, retries, parallel
 * requests, resume — and none of that can be exercised without a model on the
 * other end. This server speaks enough of the streaming Messages protocol for
 * the SDK to accept it, and answers the three kinds of request the app makes:
 *
 *   - the plan (pass 1)            → a bible, a shot list, scene geography, audit
 *   - a group of shots (pass 2)    → per-shot blocks for the shots asked for
 *   - a parser tool call           → schema-valid JSON read off the markdown
 *
 * It tests the plumbing, not the writing. Nothing here says anything about how
 * a real model responds to the prompts.
 *
 * Behaviour is steered by directives in the script text, so a test controls a
 * run just by what it types into the form:
 *
 *   [[shots:14]]        how many shots the plan lists (default 8)
 *   [[locations:3]]     how many locations they are spread over (default 2)
 *   [[drop:7]]          leave shot 7 out the first time it is asked for
 *   [[dead:7]]          never write shot 7
 *   [[ratelimit]]       answer the first shots request with a 429
 *   [[notable]]         write a plan whose shot list can't be read
 *   [[runaway]]         write the shot blocks in the plan despite being told not to
 *   [[slow:40]]         milliseconds between streamed chunks (default 4)
 *
 * GET /__log returns every request received; POST /__reset clears state.
 *
 * Run: tsx tests/e2e/fake-anthropic.ts   (port from FAKE_ANTHROPIC_PORT, default 3199)
 */
import http from 'node:http';

const PORT = Number(process.env.FAKE_ANTHROPIC_PORT ?? 3199);

type Block = { type: string; text?: string; cache_control?: { type: string; ttl?: string } };
type MessagesBody = {
  model: string;
  max_tokens: number;
  stream?: boolean;
  system?: string | Block[];
  messages: { role: string; content: string | Block[] }[];
  tools?: { name: string }[];
  tool_choice?: { type: string; name?: string };
};

type LogEntry = {
  kind: 'plan' | 'shots' | 'single' | 'tool' | 'continuity' | 'other';
  tool?: string;
  /** Continuity checks: whether it was a cut check, and what it was shown. */
  cut?: boolean;
  images?: number;
  references?: string[];
  text?: string;
  shots?: number[];
  status: number;
  /** cache_control on the system block and on each user block, in order. */
  systemCache: string | null;
  userCache: (string | null)[];
  /** Whether the cached user block was byte-identical to the previous shots request's. */
  contextHash: string;
  at: number;
};

let log: LogEntry[] = [];
/** How many times each shot has been requested, for [[drop:N]]. */
let asked = new Map<number, number>();
let rateLimited = false;

// ── Reading the request ─────────────────────────────────────────────────────

function textOf(content: string | Block[] | undefined): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  return content.map((b) => b.text ?? '').join('\n');
}

function cacheOf(block: Block | undefined): string | null {
  if (!block?.cache_control) return null;
  return block.cache_control.ttl ?? '5m';
}

function directive(text: string, name: string): string | null {
  const match = new RegExp(`\\[\\[${name}(?::([^\\]]+))?\\]\\]`).exec(text);
  return match ? (match[1] ?? '') : null;
}

function numbers(text: string, name: string): number[] {
  const out: number[] = [];
  const re = new RegExp(`\\[\\[${name}:(\\d+)\\]\\]`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(Number(m[1]));
  return out;
}

function hash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

// ── What gets written ───────────────────────────────────────────────────────

const LOCATIONS = ['LOC-CAFE-MORNING', 'LOC-GYM-DAY', 'LOC-SURGERY-DAY', 'LOC-BATHROOM-NIGHT', 'LOC-STREET-DUSK'];
const SCALES = ['WS', 'MS', 'MCU', 'CU', 'OTS'];

/** Which location a shot is in. Interleaved, so groups span non-adjacent shots. */
function locationOf(shot: number, locations: number): string {
  return LOCATIONS[(shot - 1) % locations]!;
}

function planMarkdown(script: string): string {
  const total = Number(directive(script, 'shots') ?? 8);
  const locations = Math.max(1, Math.min(LOCATIONS.length, Number(directive(script, 'locations') ?? 2)));
  const used = LOCATIONS.slice(0, locations);

  const rows = Array.from({ length: total }, (_, i) => {
    const n = i + 1;
    return `| ${pad(n)} | ${SCALES[i % SCALES.length]} | Static | ${locationOf(n, locations)} | CHAR-MAN | → | Beat ${n} of the film |`;
  });

  const table =
    directive(script, 'notable') !== null
      ? 'The shots are: an opening wide, then some closer ones, then the end.'
      : ['| # | Scale | Camera | Loc | Subject(s) | Direction | Function |', '|---|---|---|---|---|---|---|', ...rows].join('\n');

  const head = [
    '# The Test Film',
    '',
    'A storyboard written by the test model.',
    '',
    '## Narrative arc',
    '',
    'A man notices things, then is noticed.',
    '',
    '## Style lock',
    '',
    '- **Look**: Cinematic photoreal',
    '- **Lens**: 35mm at f/2.8',
    '- **Aspect ratio**: 16:9',
    '',
    '## Continuity Bible',
    '',
    '### Characters',
    '',
    '#### CHAR-MAN — The Man',
    '',
    'A man of 44 with short grey-flecked hair, a trimmed beard and a thin scar through his left eyebrow, wearing a navy overshirt.',
    '',
    '#### CHAR-WOMAN — The Woman',
    '',
    'A woman of 31 with a high dark bun and three gold rings on her right hand, wearing a cream knit.',
    '',
    '### Locations',
    '',
    ...used.flatMap((id) => [`#### ${id}`, '', `The ${id.split('-')[1]!.toLowerCase()}, lit from camera left by a large window, pale walls, a single doorway at the back.`, '']),
    '### Props',
    '',
    '#### PROP-BRUSH — Electric toothbrush',
    '',
    'A white electric toothbrush with a round head and a light ring at the neck.',
    '',
    '## Shot list summary',
    '',
    table,
    '',
  ];

  const geography = [
    '## Scene geography',
    '',
    ...used.map((id) => `- **${id}**: line of interest runs left to right; camera stays on the near side; CHAR-MAN frame left.`),
    '',
  ];

  const audit = ['## Followability audit', '', '- Geography is established before it is cut into.', '- No unmotivated axis crossings.', ''];

  let out = [...head, ...geography].join('\n');
  if (directive(script, 'runaway') !== null) {
    out += ['## Per-shot blocks', '', ...Array.from({ length: total }, (_, i) => shotBlock(i + 1, locations)), ''].join('\n');
  }
  return out + audit.join('\n');
}

function shotBlock(n: number, locations: number): string {
  const loc = locationOf(n, locations);
  return [
    `### Shot ${pad(n)} — ${loc} — Beat ${n}`,
    '',
    `**Function**: Beat ${n} of the film.`,
    '',
    '#### Grammar',
    '',
    `- **Scale**: ${SCALES[(n - 1) % SCALES.length]}`,
    '- **Angle**: Eye-level',
    '- **Camera move**: Static',
    '',
    '#### Action',
    '',
    `The man does thing ${n}.`,
    '',
    '#### Key frame prompt',
    '',
    `Shot ${n}: a man of 44 with short grey-flecked hair, a trimmed beard and a thin scar through his left eyebrow, wearing a navy overshirt, ` +
      `in the ${loc.split('-')[1]!.toLowerCase()}, lit from camera left by a large window. Eye-level, static, 35mm at f/2.8.`,
    '',
  ].join('\n');
}

function shotsMarkdown(wanted: number[], script: string): string {
  const locations = Math.max(1, Math.min(LOCATIONS.length, Number(directive(script, 'locations') ?? 2)));
  const drop = new Set(numbers(script, 'drop'));
  const dead = new Set(numbers(script, 'dead'));
  const blocks: string[] = [];
  for (const n of wanted) {
    const times = (asked.get(n) ?? 0) + 1;
    asked.set(n, times);
    if (dead.has(n)) continue;
    if (drop.has(n) && times === 1) continue;
    blocks.push(shotBlock(n, locations));
  }
  return blocks.join('\n');
}

// ── Parser tool output ──────────────────────────────────────────────────────

function entityIds(markdown: string, prefix: string): string[] {
  const ids = new Set<string>();
  const re = new RegExp(`^#{3,4}\\s+\`?(${prefix}-[A-Z0-9-]+)`, 'gm');
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) ids.add(m[1]!);
  return [...ids];
}

function entityBody(markdown: string, id: string): string {
  const start = markdown.indexOf(id);
  if (start === -1) return id;
  const after = markdown.slice(markdown.indexOf('\n', start) + 1);
  const end = after.search(/^#{1,4}\s/m);
  return (end === -1 ? after : after.slice(0, end)).trim() || id;
}

function globalsJson(markdown: string) {
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? 'Untitled';
  const shots = (markdown.match(/^\|\s*\d+\s*\|/gm) ?? []).length;
  const describe = (id: string) => {
    const body = entityBody(markdown, id);
    return { id, name: id, full_description: body, reference_still_prompt: body };
  };
  return {
    title,
    format: 'ad',
    duration_seconds: 30,
    total_shots: shots,
    narrative_arc: 'A man notices things, then is noticed.',
    style_lock: {
      look: 'Cinematic photoreal',
      dp_reference: 'Test DP',
      lens_default: '35mm at f/2.8',
      colour_grade: 'Naturalistic',
      film_stock_feel: 'Kodak Vision3 500T',
      lighting_register: 'Naturalistic motivated practicals',
      texture: 'Fine 35mm grain',
      negative_style: 'No HDR',
      aspect_ratio: '16:9',
      raw_block: 'LOOK: Cinematic photoreal',
    },
    characters: entityIds(markdown, 'CHAR').map((id) => ({
      ...describe(id),
      fields: {
        age: null, ethnicity_features: null, hair: null, build: null, face: null,
        wardrobe: null, distinguishing_details: null, voice: null, micro_behaviour: null,
      },
    })),
    locations: entityIds(markdown, 'LOC').map((id) => ({
      ...describe(id),
      fields: {
        type: null, place: null, geography: null, time_of_day: null, light_direction: null,
        palette: null, textures: null, props_signage_details: null, atmosphere: null,
      },
    })),
    props: entityIds(markdown, 'PROP').map((id) => ({
      ...describe(id),
      state_transitions: null,
      generates_reference_still: true,
    })),
    audit: { withholdings: [], visual_rhymes: [], flags_for_review: [] },
  };
}

function shotsJson(markdown: string) {
  const out: unknown[] = [];
  const re = /^###\s+Shot\s+(\d+)\s+—\s+(\S+)\s+—\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const n = Number(m[1]);
    const rest = markdown.slice(m.index);
    const prompt = /####\s+Key frame prompt\s+([\s\S]*?)(?=\n###\s|\n##\s|$)/.exec(rest)?.[1]?.trim() ?? `Shot ${n}.`;
    out.push({
      shot_number: n,
      descriptor: m[3]!.trim(),
      function: `Beat ${n} of the film.`,
      grammar: {
        scale: SCALES[(n - 1) % SCALES.length],
        angle: 'Eye-level',
        triangle_position: 'External',
        camera_move: 'Static',
        lens: '35mm at f/2.8',
        line_of_interest: 'Left to right',
        screen_direction: '→',
        thirty_degree_check: 'N/A',
        cut_in: 'Hard cut',
        cut_out: 'Hard cut',
      },
      continuity: {
        characters: ['CHAR-MAN'],
        location_id: m[2],
        props_persisting: [],
        props_introduced: [],
        light_direction: 'Camera left',
        time_of_day: 'Day',
      },
      action_beat: `The man does thing ${n}.`,
      dialogue_vo: null,
      sound_design: { sfx: null, ambient: null, music: null },
      key_frame_prompt: prompt,
    });
  }
  return { shots: out };
}

// ── Speaking the streaming protocol ─────────────────────────────────────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function streamMessage(
  res: http.ServerResponse,
  body: MessagesBody,
  content: { text: string } | { tool: string; input: unknown },
  slowMs: number,
  cacheRead: number,
) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  send('message_start', {
    type: 'message_start',
    message: {
      id: `msg_fake_${Date.now()}`, type: 'message', role: 'assistant', model: body.model, content: [],
      stop_reason: null, stop_sequence: null,
      usage: {
        input_tokens: 1000, output_tokens: 1,
        cache_creation_input_tokens: cacheRead > 0 ? 0 : 9000,
        cache_read_input_tokens: cacheRead,
      },
    },
  });

  let outputChars = 0;
  if ('text' in content) {
    send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    for (let i = 0; i < content.text.length; i += 160) {
      const piece = content.text.slice(i, i + 160);
      outputChars += piece.length;
      send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
      await sleep(slowMs);
    }
  } else {
    send('content_block_start', {
      type: 'content_block_start', index: 0,
      content_block: { type: 'tool_use', id: `toolu_fake_${Date.now()}`, name: content.tool, input: {} },
    });
    const json = JSON.stringify(content.input);
    for (let i = 0; i < json.length; i += 400) {
      const piece = json.slice(i, i + 400);
      outputChars += piece.length;
      send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: piece } });
      await sleep(slowMs);
    }
  }
  send('content_block_stop', { type: 'content_block_stop', index: 0 });
  send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'text' in content ? 'end_turn' : 'tool_use', stop_sequence: null },
    usage: { output_tokens: Math.ceil(outputChars / 4) },
  });
  send('message_stop', { type: 'message_stop' });
  res.end();
}

// ── The server ──────────────────────────────────────────────────────────────

async function handleMessages(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MessagesBody;

  const firstUser = body.messages[0];
  const userText = textOf(firstUser?.content);
  const userBlocks = Array.isArray(firstUser?.content) ? firstUser.content : [];
  const systemBlocks = Array.isArray(body.system) ? body.system : [];
  const script = /<script>([\s\S]*?)<\/script>/.exec(userText)?.[1] ?? userText;
  const slowMs = Number(directive(script, 'slow') ?? 4);

  const entry: LogEntry = {
    kind: 'single',
    status: 200,
    systemCache: cacheOf(systemBlocks[systemBlocks.length - 1]),
    userCache: userBlocks.map(cacheOf),
    contextHash: hash(textOf(userBlocks.slice(0, 1))),
    at: Date.now(),
  };
  log.push(entry);

  // The continuity check: non-streaming, with frames attached. Answers with
  // one finding on the last frame shown and one on a shot it was never shown,
  // which the route is expected to throw away.
  const systemText = typeof body.system === 'string' ? body.system : textOf(systemBlocks);
  if (!body.stream && systemText.includes('continuity supervisor')) {
    entry.kind = 'continuity';
    entry.cut = systemText.includes('pairs of storyboard frames');
    entry.images = userBlocks.filter((b) => (b as { type?: string }).type === 'image').length;
    entry.references = [...userText.matchAll(/^Reference — (.+):$/gm)].map((m) => m[1]!);
    entry.shots = [...userText.matchAll(/^Shot (\d+) — /gm)].map((m) => Number(m[1]));
    entry.text = userText;
    if (userText.includes('FAILCHECK')) {
      entry.status = 400;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fake: check refused' } }));
      return;
    }
    const last = entry.shots[entry.shots.length - 1] ?? 0;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: `msg_fake_${Date.now()}`, type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: JSON.stringify({
        issues: [
          { shot_number: last, related_shots: entry.shots.slice(0, -1), type: 'identity', description: `Finding on shot ${last}.`, severity: 'warning' },
          { shot_number: 999, type: 'other', description: 'A shot never shown.', severity: 'error' },
        ],
        summary: 'fake',
      }) }],
      stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    }));
    return;
  }

  // Small non-streaming asks (brand detection and the like).
  if (!body.stream) {
    entry.kind = 'other';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: `msg_fake_${Date.now()}`, type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: 'null' }], stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    }));
    return;
  }

  // Parser calls carry a forced tool.
  if (body.tools?.length && body.tool_choice?.name) {
    const tool = body.tool_choice.name;
    entry.kind = 'tool';
    entry.tool = tool;
    const input =
      tool === 'parse_storyboard_globals' ? globalsJson(userText)
        : tool === 'parse_storyboard_shots' ? shotsJson(userText)
        : { ...globalsJson(userText), ...shotsJson(userText) };
    await streamMessage(res, body, { tool, input }, 1, 0);
    return;
  }

  const shotsMatch = /Write Step 5 for shots? ([\d, ]+) only/.exec(userText);
  if (shotsMatch) {
    const wanted = shotsMatch[1]!.split(',').map((s) => Number(s.trim()));
    entry.kind = 'shots';
    entry.shots = wanted;
    if (directive(script, 'ratelimit') !== null && !rateLimited) {
      rateLimited = true;
      entry.status = 429;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0', 'x-should-retry': 'false' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited (test).' } }));
      return;
    }
    // Every shots request after the first one on a board reads the cache.
    const earlier = log.filter((e) => e.kind === 'shots' && e.status === 200 && e.contextHash === entry.contextHash).length;
    await streamMessage(res, body, { text: shotsMarkdown(wanted, script) }, slowMs, earlier > 1 ? 9000 : 0);
    return;
  }

  if (userText.includes('Do not write any `### Shot` blocks')) {
    entry.kind = 'plan';
    await streamMessage(res, body, { text: planMarkdown(script) }, slowMs, 0);
    return;
  }

  // The single-pass path: the whole board in one response.
  const total = Number(directive(script, 'shots') ?? 8);
  const locations = Math.max(1, Math.min(LOCATIONS.length, Number(directive(script, 'locations') ?? 2)));
  const plan = planMarkdown(script.replace('[[notable]]', '').replace('[[runaway]]', ''));
  const cut = plan.indexOf('## Scene geography');
  const auditAt = plan.indexOf('## Followability audit');
  const board =
    plan.slice(0, cut) +
    '## Per-shot blocks\n\n' +
    Array.from({ length: total }, (_, i) => shotBlock(i + 1, locations)).join('\n') +
    '\n' +
    plan.slice(auditAt);
  await streamMessage(res, body, { text: board }, slowMs, 0);
}

http
  .createServer((req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/__log') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(log));
      return;
    }
    if (req.method === 'POST' && url === '/__reset') {
      log = [];
      asked = new Map();
      rateLimited = false;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && url === '/__health') {
      res.writeHead(200);
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url.startsWith('/v1/messages')) {
      handleMessages(req, res).catch((err: unknown) => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(err) } }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`fake anthropic listening on ${PORT}`);
  });

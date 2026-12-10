// A street address's text to its parts, for matching a deal's typed street to a parcel record (docs/denver.md). Pure: no file, no network, no clock, no deal module. It
// never guesses: text with no street number has no street, and a unit is cut off and kept apart from the street. The suffix table is the one src/parcels.mjs uses for
// Colorado addresses (USPS Publication 28, appendix C1); a test holds the two in step.
import { createHash } from 'node:crypto';

export const DIRECTIONS = Object.freeze({ N: 'N', S: 'S', E: 'E', W: 'W', NE: 'NE', NW: 'NW', SE: 'SE', SW: 'SW', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW' });
export const SUFFIX_FORMS = Object.freeze([
  ['ST', 'STREET', 'STR', 'STRT'], ['AVE', 'AVENUE', 'AV', 'AVEN', 'AVN', 'AVNUE'], ['RD', 'ROAD'], ['DR', 'DRIVE', 'DRV', 'DRIV'], ['PL', 'PLACE'],
  ['CT', 'COURT', 'CRT'], ['CIR', 'CIRCLE', 'CIRC', 'CIRCL', 'CRCL'], ['BLVD', 'BOULEVARD', 'BOUL', 'BOULV', 'BLV'], ['LN', 'LANE'], ['WAY', 'WY'],
  ['PKWY', 'PARKWAY', 'PARKWY', 'PKY', 'PKWAY'], ['TRL', 'TRAIL', 'TRAILS', 'TRLS'], ['TER', 'TERRACE', 'TERR'], ['HWY', 'HIGHWAY', 'HIWAY', 'HIWY', 'HWAY'],
  ['LOOP', 'LP', 'LOOPS'], ['SQ', 'SQUARE', 'SQR', 'SQU'], ['PT', 'POINT'], ['XING', 'CROSSING', 'CRSSNG'], ['ALY', 'ALLEY', 'ALLY'], ['RDG', 'RIDGE'],
  ['VW', 'VIEW'], ['HL', 'HILL'], ['CRK', 'CREEK'], ['CYN', 'CANYON', 'CANYN', 'CNYN'], ['MTN', 'MOUNTAIN', 'MNTAIN', 'MNTN', 'MOUNTIN'], ['MT', 'MOUNT', 'MNT'],
  ['GLN', 'GLEN'], ['GRV', 'GROVE'], ['HTS', 'HEIGHTS'], ['MDW', 'MEADOW'], ['MDWS', 'MEADOWS'], ['PASS'], ['PATH', 'PATHS'], ['PIKE', 'PIKES'], ['ROW'],
  ['RUN'], ['WALK', 'WALKS'], ['VLY', 'VALLEY'], ['EST', 'ESTATE'], ['ESTS', 'ESTATES'], ['GDNS', 'GARDENS'], ['GDN', 'GARDEN'], ['CV', 'COVE'], ['BND', 'BEND'],
  ['LNDG', 'LANDING'], ['PARK', 'PRK'], ['PLZ', 'PLAZA'], ['SPG', 'SPRING'], ['SPGS', 'SPRINGS'], ['VIS', 'VISTA'], ['TRCE', 'TRACE'], ['CMN', 'COMMON'],
]);
const SUFFIXES = new Map(SUFFIX_FORMS.flatMap(([abbr, ...forms]) => [[abbr, abbr], ...forms.map((f) => [f, abbr])]));
const NUMBER_WORDS = Object.freeze({ FIRST: '1', SECOND: '2', THIRD: '3', FOURTH: '4', FIFTH: '5', SIXTH: '6', SEVENTH: '7', EIGHTH: '8', NINTH: '9', TENTH: '10', ELEVENTH: '11', TWELFTH: '12' });
const UNIT_MARKERS = new Set(['UNIT', 'UNT', 'STE', 'SUITE', 'APT', 'APARTMENT', 'BLDG', 'BUILDING', 'FL', 'FLOOR', 'RM', 'ROOM', 'SPC', 'SPACE', 'LOT', '#']);
const isDir = (t) => Object.hasOwn(DIRECTIONS, t);
// Words after which a number is the road's own number: HWY, HIGHWAY, ROUTE, RTE, CR, SH, US, INTERSTATE, I, IH, FM, SR, and COUNTY ROAD (the road word is a suffix in the table).
const ROAD_WORDS = new Set(['HWY', 'HIGHWAY', 'ROUTE', 'RTE', 'CR', 'SH', 'US', 'INTERSTATE', 'I', 'IH', 'FM', 'SR']);
const roadNumber = (tokens) => { const a = tokens[tokens.length - 2], b = tokens[tokens.length - 3]; return ROAD_WORDS.has(a) || (a === 'RD' || a === 'ROAD') && b === 'COUNTY' || (a === 'RD' || a === 'ROAD') && b === 'CR'; };

export const NO_NUMBER = 'The street has no number.';

// parseStreet(text) -> { ok: true, number, numberSuffix, rangeEnd, pre, core, suffix, post, unit } or { ok: false, reason }.
//   number: the street number as digits (a number); numberSuffix: a letter after it or "1/2", else null; rangeEnd: the top of a typed range ("100-110"), else null;
//   pre, post: the directions (N, S, E, W, NE...) before the name and after the suffix, else null; core: the name's words, normalised, joined by a space (no number,
//   no direction, no suffix); suffix: the USPS abbreviation, else null; unit: the unit's identifier, else null.
export function parseStreet(text) {
  let s = ` ${String(text ?? '').normalize('NFKD').replace(/[^\x20-\x7E]/g, ' ').toUpperCase().replace(/[.,']/g, '').replace(/#/g, ' # ').replace(/[;]/g, ' ').replace(/\s+/g, ' ')} `;
  let tokens = s.trim().split(' ').filter(Boolean);
  if (!tokens.length) return { ok: false, reason: NO_NUMBER };
  // The number: a number with an optional letter, a range, or a number followed by 1/2.
  const first = tokens[0];
  let number, numberSuffix = null, rangeEnd = null;
  let m;
  if ((m = /^(\d{1,6})([A-Z])?$/.exec(first))) { number = Number(m[1]); numberSuffix = m[2] ?? null; tokens = tokens.slice(1); if (tokens[0] === '1/2') { numberSuffix = '1/2'; tokens = tokens.slice(1); } }
  else if ((m = /^(\d{1,6})-(\d{1,6})$/.exec(first)) && Number(m[2]) >= Number(m[1])) { number = Number(m[1]); rangeEnd = Number(m[2]); tokens = tokens.slice(1); }
  else return { ok: false, reason: NO_NUMBER };
  // A unit: a marker word and one short token after it (kept apart), anywhere after the number.
  let unit = null;
  for (let i = 0; i < tokens.length; i += 1) {
    if (UNIT_MARKERS.has(tokens[i]) && tokens[i + 1] && /^[A-Z0-9-]{1,6}$/.test(tokens[i + 1])) { unit = tokens[i + 1].replace(/^-/, ''); tokens = tokens.slice(0, i); break; }
  }
  // A bare unit after a suffix ("100 MAIN ST 5B"), unless the number is the road's own ("100 US HIGHWAY 917", "COUNTY ROAD 913"): a number after a highway or numbered-road
  // word is part of the name, never a unit.
  if (unit === null && tokens.length >= 3 && /^\d{1,5}[A-Z]?$/.test(tokens[tokens.length - 1]) && !/^\d+(?:ST|ND|RD|TH)$/.test(tokens[tokens.length - 1]) && SUFFIXES.has(tokens[tokens.length - 2]) && !roadNumber(tokens)) { unit = tokens[tokens.length - 1]; tokens = tokens.slice(0, -1); }
  if (!tokens.length) return { ok: false, reason: 'The street has no name.' };
  // Directions: before the name, and after the suffix.
  let pre = null, post = null;
  if (tokens.length >= 2 && isDir(tokens[0]) && !(tokens.length === 2 && SUFFIXES.has(tokens[1]))) { pre = DIRECTIONS[tokens[0]]; tokens = tokens.slice(1); }
  if (tokens.length >= 3 && isDir(tokens[tokens.length - 1]) && SUFFIXES.has(tokens[tokens.length - 2])) { post = DIRECTIONS[tokens[tokens.length - 1]]; tokens = tokens.slice(0, -1); }
  else if (tokens.length >= 2 && isDir(tokens[tokens.length - 1]) && !SUFFIXES.has(tokens[tokens.length - 1])) { post = DIRECTIONS[tokens[tokens.length - 1]]; tokens = tokens.slice(0, -1); }
  // The suffix: the last token, when more than one token is left.
  let suffix = null;
  if (tokens.length >= 2 && SUFFIXES.has(tokens[tokens.length - 1])) { suffix = SUFFIXES.get(tokens[tokens.length - 1]); tokens = tokens.slice(0, -1); }
  // The name's words: ordinals and number words to digits; SAINT to ST and MOUNT to MT when not last.
  const name = tokens.map((t, i) => {
    const ord = /^(\d+)(?:ST|ND|RD|TH)$/.exec(t);
    if (ord) return String(Number(ord[1]));
    if (/^\d+$/.test(t)) return String(Number(t));
    if (NUMBER_WORDS[t]) return NUMBER_WORDS[t];
    if (i < tokens.length - 1 && t === 'SAINT') return 'ST';
    if (i < tokens.length - 1 && t === 'MOUNT') return 'MT';
    return t;
  });
  const core = name.join(' ');
  if (!core) return { ok: false, reason: 'The street has no name.' };
  return { ok: true, number, numberSuffix, rangeEnd, pre, core, suffix, post, unit };
}

// The shard of a street: a hash of its core (the name's words only), as two digits, so a request for a shard says almost nothing about the street.
export function shardOf(core, shards = 64) {
  const n = createHash('sha256').update(String(core ?? '')).digest().readUInt32BE(0) % shards;
  return String(n).padStart(2, '0');
}
// How two parsed streets stand: 'exact' (number, core, direction and suffix all equal, and nothing doubtful), 'loose' (a direction or a suffix missing on one side, a letter
// or "1/2" on one side only, or a typed range that holds the record's number) or null. Never a nearby number or a similar name. A doubtful match is never 'exact'.
export function compareParsed(a, b) {
  if (!a?.ok || !b?.ok) return null;
  const range = a.rangeEnd !== null;
  const inRange = range ? b.number >= a.number && b.number <= a.rangeEnd : a.number === b.number;
  if (!inRange || a.core !== b.core) return null;
  let loose = range;
  if (!range && a.numberSuffix !== null && b.numberSuffix !== null && a.numberSuffix !== b.numberSuffix) return null;
  if (!range && (a.numberSuffix === null) !== (b.numberSuffix === null)) loose = true;
  for (const k of ['pre', 'post', 'suffix']) {
    if (a[k] && b[k]) { if (a[k] !== b[k]) return null; } else if (a[k] || b[k]) loose = true;
  }
  return loose ? 'loose' : 'exact';
}

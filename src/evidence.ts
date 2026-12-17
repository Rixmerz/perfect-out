import type { DocumentPage, Evidence, EvidenceKind, JsonSchema, VerifyConfig } from './types.js';

export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['date', 'amount', 'percent', 'text'];

type Bbox = [number, number, number, number];

interface PageIndex {
  number: number;
  /** El texto de la página, una línea por renglón. */
  text: string;
  /** Dónde está cada tramo dentro de `text`, en orden. */
  spans: { start: number; end: number; bbox: Bbox }[];
  /** Solo letras y números, sin tildes ni mayúsculas, con la posición de cada uno en `text`. */
  letters: string;
  positions: number[];
}

export interface DocumentIndex {
  pages: PageIndex[];
}

/** Parte de `text`: de `start` a `end`, sin incluir `end`. */
interface Range {
  start: number;
  end: number;
  /** Solo estos tramos, cuando entre `start` y `end` hay otros que no son parte del dato. */
  spans?: number[];
}

const ALPHANUMERIC = /[\p{L}\p{N}]/u;

function fold(text: string): { letters: string; positions: number[] } {
  let letters = '';
  const positions: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    for (const char of text[at]!.normalize('NFKD').toLowerCase()) {
      if (!ALPHANUMERIC.test(char)) continue;
      letters += char;
      for (let unit = 0; unit < char.length; unit += 1) positions.push(at);
    }
  }
  return { letters, positions };
}

export function indexDocument(pages: DocumentPage[]): DocumentIndex {
  return {
    pages: pages.map(({ number, lines }) => {
      let text = '';
      const spans: PageIndex['spans'] = [];
      for (const line of lines) {
        for (const span of line) {
          spans.push({ start: text.length, end: text.length + span.text.length, bbox: span.bbox });
          text += `${span.text}  `;
        }
        text += '\n';
      }
      return { number, text, spans, ...fold(text) };
    }),
  };
}

// --- Rutas -------------------------------------------------------------------------------------

/** `filas[].monto` → `['filas', null, 'monto']`; `null` recorre una lista. */
export function parseFieldPath(path: unknown): (string | null)[] | null {
  if (typeof path !== 'string' || !path) return null;
  const keys: (string | null)[] = [];
  for (const part of path.split('.')) {
    const match = /^([^[\]]*)((?:\[\])*)$/.exec(part);
    // Solo el comienzo puede no tener nombre: la salida misma es una lista.
    if (!match || (!match[1] && (keys.length || !match[2]))) return null;
    if (match[1]) keys.push(match[1]);
    for (let i = 0; i < match[2]!.length; i += 2) keys.push(null);
  }
  return keys;
}

/** Falso solo si el esquema descarta la ruta: con `$ref`, `anyOf` y similares no se puede saber. */
export function describesPath(schema: JsonSchema, keys: (string | null)[]): boolean {
  let current: unknown = schema;
  for (const key of keys) {
    if (!current || typeof current !== 'object') return true;
    const { properties, items } = current as { properties?: JsonSchema; items?: unknown };
    if (key === null) {
      if (properties && !items) return false;
      current = items;
    } else {
      if (items && !properties) return false;
      if (properties && !Object.hasOwn(properties, key)) return false;
      current = properties?.[key];
    }
  }
  return true;
}

function valuesAt(output: unknown, keys: (string | null)[]): { path: string; value: unknown }[] {
  let found = [{ path: '', value: output }];
  for (const key of keys) {
    found = found.flatMap(({ path, value }) => {
      if (key === null) {
        return Array.isArray(value) ? value.map((item, i) => ({ path: `${path}[${i}]`, value: item })) : [];
      }
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return [];
      return [{ path: path ? `${path}.${key}` : key, value: (value as Record<string, unknown>)[key] }];
    });
  }
  return found;
}

// --- Números -----------------------------------------------------------------------------------

// No empieza a mitad de otro número ni de un código (SCL26007), pero sí tras una moneda (USD1200).
// El OCR suele leer el signo $ como una S: S2.272.652.
const NUMBER =
  /(?<![\p{L}\d]|\d[.,])(?:(?:USD|CLP|EUR|UF|US|R|S)\s?\$?\s?)?(\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,'’]\d+)*)(?![\p{L}\d])/giu;
const PERCENT_SIGN = /^\s?(?:%|por\s?ciento\b|percent\b|pct\b)/i;

/** Todo lo que puede significar un número escrito: `1.234` es 1234 y también 1,234. */
export function readNumber(written: string): number[] {
  const clean = written.replace(/[\s\u00a0\u202f'’]/g, '');
  const groups = clean.split(/[.,]/);
  if (groups.length === 1) return [Number(clean)];
  const readings: number[] = [];
  if (groups[0]!.length <= 3 && groups.slice(1).every((group) => group.length === 3)) {
    readings.push(Number(groups.join('')));
  }
  const separators = clean.replace(/\d/g, '');
  const decimals = groups.pop()!;
  // El separador decimal aparece una vez: en 1.063.424 los puntos son de miles.
  const single = separators.indexOf(separators.at(-1)!) === separators.length - 1;
  if (single && groups.slice(1).every((group) => group.length === 3)) {
    readings.push(Number(`${groups.join('')}.${decimals}`));
  }
  return readings;
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a));

/** Los números del modelo son JSON; los que vienen como texto se leen igual que el documento. */
function numberReadings(value: string | number): number[] {
  if (typeof value === 'number') return [Math.abs(value)];
  const match = [...value.matchAll(NUMBER)];
  return match.length === 1 ? readNumber(match[0]![1]!) : [];
}

interface WrittenNumber extends Range {
  readings: number[];
  percent: boolean;
}

function writtenNumbers({ text, spans }: PageIndex, dates: WrittenDate[]): WrittenNumber[] {
  // El 06 de 06/11/2028 no es un monto.
  const inDate = ({ index }: RegExpExecArray) =>
    dates.some(({ year, start, end }) => year !== undefined && index >= start && index < end);
  const written = [...text.matchAll(NUMBER)].filter((match) => !inDate(match));
  const numbers = written.map((match) => {
    const end = match.index + match[0].length;
    const sign = PERCENT_SIGN.exec(text.slice(end, end + 12));
    const range = { start: match.index, end: end + (sign?.[0].length ?? 0) };
    return { ...range, readings: readNumber(match[1]!), percent: Boolean(sign) };
  });
  if (!text.includes('%') || numbers.some(({ percent }) => percent)) return numbers;
  // Hay tablas con el % solo en el encabezado: ahí un número que ocupa su celda puede ser ambas cosas.
  const cells = new Map(spans.map((span) => [span.start, span.end]));
  const inCell = numbers.filter(({ start, end }) => cells.get(start) === end);
  return [...numbers, ...inCell.map((number) => ({ ...number, percent: true }))];
}

function findNumber({ numbers }: PageFacts, value: string | number, percent: boolean): Range[] {
  const wanted = numberReadings(value);
  return numbers.filter(
    (number) =>
      number.percent === percent &&
      number.readings.some((reading) => wanted.some((other) => same(reading, other)))
  );
}

// --- Fechas ------------------------------------------------------------------------------------

const MONTHS = [
  'enero|january|ene|jan',
  'febrero|february|feb',
  'marzo|march|mar',
  'abril|april|abr|apr',
  'mayo|may',
  'junio|june|jun',
  'julio|july|jul',
  'agosto|august|ago|aug',
  'septiembre|setiembre|september|sept|sep|set',
  'octubre|october|oct',
  'noviembre|november|nov',
  'diciembre|december|dic|dec',
];
const MONTH = MONTHS.join('|');
const DAY = '(\\d{1,2})(?:st|nd|rd|th|º|°)?';
const GAP = '[\\s./,-]*';
const YEAR = '((?:19|20)\\d{2}|\\d{2})(?!\\d)';
const NO_DIGIT = '(?<![\\d.,/])';

const YEAR_FIRST = new RegExp(`(?<!\\d)(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})(?!\\d)`, 'g');
const NUMERIC = new RegExp(`${NO_DIGIT}(\\d{1,2})\\s?([-/.])\\s?(\\d{1,2})\\s?\\2\\s?${YEAR}(?!\\2\\d)`, 'g');
// «17MAY28», «6 de noviembre de 2028», «1 al 31 de marzo de 2026».
const DAY_FIRST = new RegExp(
  `${NO_DIGIT}(?:${DAY}\\s*(?:al?|y|to|and|-|–|/)\\s*)?${DAY}${GAP}(?:de\\s+|of\\s+)?(${MONTH})\\.?(?:${GAP}(?:del?\\s+)?${YEAR})?(?!\\p{L})`,
  'giu'
);
const MONTH_FIRST = new RegExp(`(?<!\\p{L})(${MONTH})\\.?\\s*${DAY}(?:${GAP}${YEAR})?(?![\\p{L}\\d])`, 'giu');

interface WrittenDate extends Range {
  /** Falta cuando el documento no lo escribe junto al día. */
  year?: number;
  month: number;
  day: number;
}

const monthNumber = (name: string) =>
  MONTHS.findIndex((names) => names.split('|').includes(name.toLowerCase())) + 1;

const fullYear = (year: string) => Number(year.length === 2 ? `20${year}` : year);

export function readDates(text: string, order: 'dmy' | 'mdy' = 'dmy'): WrittenDate[] {
  const dates: WrittenDate[] = [];
  const add = (match: RegExpMatchArray, day: string, month: number, year?: string) => {
    if (month < 1 || month > 12 || Number(day) < 1 || Number(day) > 31) return;
    const range = { start: match.index!, end: match.index! + match[0].length };
    dates.push({ ...range, day: Number(day), month, ...(year && { year: fullYear(year) }) });
  };
  for (const match of text.matchAll(YEAR_FIRST)) add(match, match[4]!, Number(match[3]), match[1]);
  for (const match of text.matchAll(NUMERIC)) {
    const [, first, , second, year] = match;
    // Con un número mayor que 12 solo hay una lectura posible.
    const dayFirst = Number(first) > 12 || (order === 'dmy' && Number(second) <= 12);
    if (dayFirst) add(match, first!, Number(second), year);
    else add(match, second!, Number(first), year);
  }
  for (const match of text.matchAll(DAY_FIRST)) {
    const [, rangeStart, day, month, year] = match;
    add(match, day!, monthNumber(month!), year);
    if (rangeStart) add(match, rangeStart, monthNumber(month!), year);
  }
  const dayFirst = [...dates];
  for (const match of text.matchAll(MONTH_FIRST)) {
    // En 02FEB28, «FEB28» es el mes y el año de una fecha ya leída, no el 28 de febrero.
    const end = match.index + match[0].length;
    if (dayFirst.some((date) => date.start < end && date.end > match.index)) continue;
    add(match, match[2]!, monthNumber(match[1]!), match[3]);
  }
  return dates;
}

function findDate({ page, dates }: PageFacts, value: string | number, order: 'dmy' | 'mdy'): Range[] {
  const [wanted] = readDates(String(value), order);
  if (!wanted) return [];
  const written = dates.filter(({ day, month }) => day === wanted.day && month === wanted.month);
  const complete = written.filter(({ year }) => year !== undefined && year === wanted.year);
  if (complete.length) return complete;
  // «January 1st until December 31, 2026»: el año está escrito una sola vez.
  const yearWritten = new RegExp(`(?<!\\d)${wanted.year}(?!\\d)`).test(page.text);
  return yearWritten ? written.filter(({ year }) => year === undefined) : [];
}

// --- Texto -------------------------------------------------------------------------------------

/**
 * Una celda angosta parte su texto en renglones, y entre ellos el texto de la página trae las otras
 * celdas: «São Paulo –», el resto de la fila, «Concepción». Une el final de un tramo con el comienzo
 * de los que siguen justo debajo, en la misma columna.
 */
function findWrapped({ text, spans }: PageIndex, wanted: string): Range[] {
  const folded = spans.map((span) => fold(text.slice(span.start, span.end)).letters);
  const below = (upper: Bbox, lower: Bbox) => {
    const height = upper[3] - upper[1];
    return lower[1] >= upper[1] + height * 0.5 && lower[1] <= upper[3] + height * 1.5 && lower[0] < upper[2] && lower[2] > upper[0];
  };
  const ranges: Range[] = [];
  // Hasta tres renglones más.
  const extend = (parts: number[], rest: string) => {
    for (const [index, span] of spans.entries()) {
      if (!below(spans[parts.at(-1)!]!.bbox, span.bbox) || !folded[index]) continue;
      const route = [...parts, index];
      const range = { start: spans[parts[0]!]!.start, end: span.end, spans: route };
      if (folded[index] === rest) ranges.push(range);
      else if (route.length < 4 && rest.startsWith(folded[index]!)) extend(route, rest.slice(folded[index]!.length));
    }
  };
  for (const [index, letters] of folded.entries()) {
    // Desde un comienzo de palabra hasta el final del tramo.
    for (let cut = 1; cut < wanted.length; cut += 1) {
      const head = wanted.slice(0, cut);
      if (letters.endsWith(head) && (letters === head || startsWord(text, spans[index]!, letters.length - cut))) {
        extend([index], wanted.slice(cut));
      }
    }
  }
  return ranges;
}

/** Si la letra número `at` del tramo empieza una palabra. */
function startsWord(text: string, span: { start: number; end: number }, at: number): boolean {
  const { positions } = fold(text.slice(span.start, span.end));
  const position = positions[at]!;
  return !ALPHANUMERIC.test(text[span.start + position - 1] ?? ' ');
}

/** Las palabras seguidas, sin que empiecen ni terminen a mitad de otra. */
function findWords({ page }: PageFacts, value: string | number): Range[] {
  const { letters: wanted } = fold(String(value));
  if (!wanted) return [];
  const { text, letters, positions } = page;
  const ranges: Range[] = [];
  for (let at = letters.indexOf(wanted); at >= 0; at = letters.indexOf(wanted, at + 1)) {
    const start = positions[at]!;
    const last = positions[at + wanted.length - 1]!;
    const splits = (edge: number) => ALPHANUMERIC.test(text[edge] ?? ' ');
    if (!splits(start - 1) && !splits(last + 1)) ranges.push({ start, end: last + 1 });
  }
  return ranges.length ? ranges : findWrapped(page, wanted);
}

// --- Posición ----------------------------------------------------------------------------------

/** Lo escrito en una página, leído una sola vez para todos los datos. */
interface PageFacts {
  page: PageIndex;
  numbers: WrittenNumber[];
  dates: WrittenDate[];
}

interface Place {
  page: number;
  bbox: Bbox;
  text: string;
}

function locate({ number, text, spans }: PageIndex, { start, end, spans: only }: Range): Place {
  const bbox: Bbox = [Infinity, Infinity, -Infinity, -Infinity];
  const parts: string[] = [];
  for (const [index, span] of spans.entries()) {
    if (span.start >= end || span.end <= start || (only && !only.includes(index))) continue;
    parts.push(text.slice(Math.max(start, span.start), Math.min(end, span.end)));
    const [x0, y0, x1, y1] = span.bbox;
    // Dentro del tramo se reparte el ancho por igual entre las letras: es aproximado.
    const at = (position: number) => x0 + ((x1 - x0) * (position - span.start)) / (span.end - span.start);
    bbox[0] = Math.min(bbox[0], at(Math.max(start, span.start)));
    bbox[1] = Math.min(bbox[1], y0);
    bbox[2] = Math.max(bbox[2], at(Math.min(end, span.end)));
    bbox[3] = Math.max(bbox[3], y1);
  }
  return { page: number, bbox, text: parts.join(' ').replace(/\s+/g, ' ').trim() };
}

/** Cuántos renglones separan dos lugares; en otra página, más que cualquiera de la misma. */
function distance(a: Place, b: Place): number {
  const middle = ({ bbox }: Place) => (bbox[1] + bbox[3]) / 2;
  const height = Math.min(a.bbox[3] - a.bbox[1], b.bbox[3] - b.bbox[1]) || 1;
  return Math.abs(a.page - b.page) * 1e6 + Math.floor(Math.abs(middle(a) - middle(b)) / (height * 0.7));
}

/**
 * Un valor puede repetirse en el documento. Los datos de un mismo elemento suelen estar juntos,
 * así que se busca el lugar donde quedan más cerca entre sí.
 */
function chooseTogether(options: Place[][]): (Place | undefined)[] {
  const present = options.filter((places) => places.length);
  if (!present.length) return options.map(() => undefined);
  const nearest = (places: Place[], anchor: Place) => Math.min(...places.map((place) => distance(place, anchor)));
  const rarest = present.reduce((a, b) => (b.length < a.length ? b : a));
  let anchor = rarest[0]!;
  let least = Infinity;
  for (const place of rarest) {
    const cost = present.reduce((sum, places) => sum + nearest(places, place), 0);
    if (cost < least) [anchor, least] = [place, cost];
  }
  // Desde y hasta pueden ser el mismo día: cada uno toma su propia aparición, si la hay.
  const used = new Set<string>();
  return options.map((places) => {
    if (!places.length) return undefined;
    const closest = nearest(places, anchor);
    const row = places.filter((place) => distance(place, anchor) === closest);
    const key = ({ page, bbox }: Place) => `${page}:${bbox}`;
    const chosen = row.find((place) => !used.has(key(place))) ?? row[0]!;
    used.add(key(chosen));
    return chosen;
  });
}

/** Busca en el documento cada dato pedido. Los vacíos (`null`, `''`) no se buscan. */
export function findEvidence(
  output: unknown,
  { fields, dateOrder = 'dmy' }: VerifyConfig,
  { pages }: DocumentIndex
): Evidence[] {
  const facts = pages.map((page) => {
    const dates = readDates(page.text, dateOrder);
    return { page, dates, numbers: writtenNumbers(page, dates) };
  });
  const search = {
    date: (page: PageFacts, value: string | number) => findDate(page, value, dateOrder),
    amount: (page: PageFacts, value: string | number) => findNumber(page, value, false),
    percent: (page: PageFacts, value: string | number) => findNumber(page, value, true),
    text: findWords,
  };
  const data = fields.flatMap(({ path: field, as }) =>
    valuesAt(output, parseFieldPath(field)!).flatMap(({ path, value }) => {
      if (value === null || value === undefined || value === '') return [];
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`verify: "${path}" no es texto ni número`);
      }
      const places = facts.flatMap((page) =>
        search[as](page, value).map((range) => locate(page.page, range))
      );
      return [{ path, as, value, places }];
    })
  );

  // `filas[2].monto` y `filas[2].desde` son del mismo elemento. Los datos sueltos van cada uno por su lado.
  const elements = Map.groupBy(data, ({ path }) => (path.includes('[') ? path.replace(/\.[^.[\]]*$/, '') : path));
  const places = new Map<string, Place | undefined>();
  for (const members of elements.values()) {
    const chosen = chooseTogether(members.map((member) => member.places));
    members.forEach((member, i) => places.set(`${member.as} ${member.path}`, chosen[i]));
  }
  return data.map(({ path, as, value }) => {
    const place = places.get(`${as} ${path}`);
    return { path, as, value, found: Boolean(place), ...place };
  });
}

/**
 * "Make a topical" / "Mock test" — data layer.
 *
 * The index (public/topical-data/<UNIT>.json, built by
 * scripts/build-topical-index.mjs) records, for every indexed past paper, the
 * exact pages each question occupies and the specification topics it was
 * tagged with. This module turns a selection into the list of papers and pages
 * that go into one PDF: either the questions on chosen topics, or whole papers
 * picked by id, optionally capped at a mark total so the result resembles a
 * real exam paper.
 *
 * Everything about the selection is decided here so the browser preview and the
 * server-side PDF build (src/lib/topical-pdf.ts) agree page for page.
 */

/**
 * The one unit of each subject whose question index is finished. Paprivo is
 * building the question-by-topic index (and the mark schemes for it) unit by
 * unit; every other unit is listed as "More will be added soon" rather than
 * building a pack from questions that have not been checked yet.
 */
export const AVAILABLE_UNITS: Record<string, string> = {
  mathematics: "WMA11",
  physics: "WPH11",
  chemistry: "WCH11",
  biology: "WBI11",
};

/** True when this unit's topical pack is built and safe to take questions from. */
export function unitAvailable(subject: string, code: string): boolean {
  return AVAILABLE_UNITS[subject] === code.toUpperCase();
}

/** One cropped region of a question paper page, in PDF points. */
export interface TopicalCrop {
  /** 1-based page in the source question paper. */
  page: number;
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/**
 * An estimated difficulty, tagged by scripts/build-topical-difficulty.mjs from
 * the question's mark tariff and its place in the paper, nudged by its command
 * words. Pearson publishes no such label, so it is a guide rather than an exam
 * board rating.
 */
export type TopicalDifficulty = "Easy" | "Medium" | "Hard";

export interface TopicalQuestion {
  q: number;
  /** 1-based inclusive page range in the source question paper. */
  from: number;
  to: number;
  marks: number;
  topics: string[];
  /** Specification points, written `<topic>/<n>`; at most one per topic. */
  points: string[];
  /**
   * The exact region this question occupies, measured from the ial-workbook
   * crops (scripts/topical-crops.py). When present the pack prints these
   * rectangles instead of copying the whole `from`-`to` pages.
   */
  crop?: TopicalCrop[];
  /**
   * Scans of the question as printed, one per part, from the IAL workbook
   * (scripts/build-topical-question-images.py). They stand in for `crop` on the
   * eight papers whose rectangles were never measured, so a pack prints the
   * question itself instead of copying the page around it.
   */
  images?: string[];
  /** Missing when the workbook carries no text for this question. */
  difficulty?: TopicalDifficulty;
  /**
   * Shortened wording of the question, from the IAL question maps
   * (scripts/build-topical-question-text.mjs). It feeds the word filter; the
   * pack still prints the cropped question itself.
   */
  text?: string;
  /**
   * Specification statements the wording was mapped to, main point first —
   * "5" in Physics, "1.1" in Biology. Empty when the map recorded none.
   */
  spec?: string[];
}

/** One line of a specification section, with the questions that match it. */
export interface TopicalSpecPoint {
  id: string;
  topic: string;
  name: string;
  questions: number;
  papers: number;
}

export interface TopicalPaper {
  id: string;
  session: string;
  year: number;
  variant: string | null;
  pages: number;
  qp: string;
  ms: string | null;
  /** True when several questions share a page (MCQ sections). */
  sharesPages?: boolean;
  questions: TopicalQuestion[];
}

export interface TopicalUnitIndex {
  unit: string;
  name: string;
  subject: string;
  subjectLabel: string;
  generatedAt: string;
  /** Specification points with at least one matching question. */
  points?: TopicalSpecPoint[];
  papers: TopicalPaper[];
}

/** "topics" matches question tags; "papers" takes whole papers by id. */
export type SelectionMode = "topics" | "papers";

/** Chooses the cover wording and the downloaded file name. */
export type BuildKind = "topical" | "mock";

/**
 * The order the questions print inside each paper: as the paper prints them,
 * graded by what each one is worth so the pack reads as a study sequence, or
 * by specification point so the pack follows the syllabus.
 */
export type TopicalSort = "chronological" | "marks-asc" | "marks-desc" | "spec";

export interface TopicalSelection {
  topics: string[];
  /** Specification points; a question on any selected point is included too. */
  points?: string[];
  fromYear: number;
  toYear: number;
  sessions: string[];
  includeMarkSchemes: boolean;
  mode?: SelectionMode;
  /** Paper ids used by "papers" mode. */
  paperIds?: string[];
  /** Stop once the paper holds this many marks ("topics" mode only). */
  markTarget?: number;
  /**
   * Most questions to take from one section or specification point, keyed by
   * its id. Anything missing takes everything it matches.
   */
  quotas?: Record<string, number>;
  /** Stop once the pack holds this many questions ("topics" mode only). */
  questionTarget?: number;
  /** Keep only questions that sit wholly inside the picks (strict mode). */
  strict?: boolean;
  /** Keep only questions tagged with one of these difficulties. */
  difficulty?: TopicalDifficulty[];
  /**
   * Keep only questions worth at least this many marks (0 = no floor), so a
   * pack can hold the 1-3 mark recall questions on their own.
   */
  minMarks?: number;
  /** Keep only questions worth at most this many marks (0 = no ceiling). */
  maxMarks?: number;
  /** How each paper's questions print; the papers themselves stay newest first. */
  sort?: TopicalSort;
  /**
   * Words that must all appear in a question's wording or spec code, e.g.
   * "stokes viscosity" or "1.3". Empty keeps every question.
   */
  search?: string;
  /** Draw the questions at random instead of taking the newest first. */
  randomise?: boolean;
  /** Seed for the random draw, so the preview and the PDF agree. */
  seed?: number;
  kind?: BuildKind;
}

export interface SelectedPaper {
  paper: TopicalPaper;
  questions: TopicalQuestion[];
  /** Unique 1-based pages to copy, ascending. */
  pages: number[];
}

export interface TopicalMatch {
  papers: SelectedPaper[];
  questionCount: number;
  marks: number;
  pageCount: number;
  /** Papers where a selected question shares its page with another question. */
  sharedPagePapers: number;
}

/** One question the selection asks for, with the picks it answers. */
interface Hit {
  paper: TopicalPaper;
  question: TopicalQuestion;
  keys: string[];
}

/** Every question in `index` the selection asks for, in paper order. */
export function matchQuestions(index: TopicalUnitIndex, selection: TopicalSelection): TopicalMatch {
  const mode = selection.mode ?? "topics";
  const papers: SelectedPaper[] = [];

  if (mode === "papers") {
    const paperIds = new Set(selection.paperIds ?? []);
    for (const paper of newestFirst(index.papers)) {
      if (!paperIds.has(paper.id)) continue;
      papers.push({ paper, questions: paper.questions, pages: pagesOf(paper.questions) });
    }
    return summarise(papers);
  }

  const wanted = new Set(selection.topics);
  const wantedPoints = new Set(selection.points ?? []);
  const sessions = new Set(selection.sessions);
  // Sections first, then single points; that order decides who is served first
  // when a mark target cannot be filled exactly.
  const keys = [...selection.topics, ...(selection.points ?? [])];

  const strict = selection.strict === true;
  const levels = new Set(selection.difficulty ?? []);
  const search = searchWords(selection.search ?? "");
  const hits: Hit[] = [];
  for (const paper of newestFirst(index.papers)) {
    if (paper.year < selection.fromYear || paper.year > selection.toYear) continue;
    if (sessions.size > 0 && !sessions.has(paper.session)) continue;
    for (const question of paper.questions) {
      // Sections and single points add up: a student may take three whole
      // sections and one point from a fourth.
      const hitKeys = [
        ...question.topics.filter((t) => wanted.has(t)),
        ...(question.points ?? []).filter((p) => wantedPoints.has(p)),
      ];
      if (hitKeys.length === 0) continue;
      // Choosing all three levels is the maker's "Select all" and filters
      // nothing; one or two levels keep only those tags.
      if (
        levels.size > 0 &&
        levels.size < 3 &&
        (!question.difficulty || !levels.has(question.difficulty))
      ) {
        continue;
      }
      // A question's own mark tariff, filtered before any cap: a 6-mark
      // extended response never slips into a 1-3 mark recall pack.
      const minMarks = selection.minMarks ?? 0;
      const maxMarks = selection.maxMarks ?? 0;
      if (minMarks > 0 && question.marks < minMarks) continue;
      if (maxMarks > 0 && question.marks > maxMarks) continue;
      if (strict && !strictlyPicked(question, wanted, wantedPoints)) continue;
      // The word filter reads each question's own wording and spec codes, so a
      // search narrows the pool before any cap is filled.
      if (search.length > 0 && !matchesSearch(question, search)) continue;
      hits.push({ paper, question, keys: hitKeys });
    }
  }

  let chosen = applyQuotas(hits, keys, selection.quotas ?? {});
  const countTarget = selection.questionTarget ?? 0;
  if (countTarget > 0) {
    chosen = fillToQuestions(
      chosen,
      keys,
      countTarget,
      selection.randomise === true,
      selection.seed ?? 0,
    );
  }
  const target = selection.markTarget ?? 0;
  if (target > 0) chosen = fillToMarks(chosen, keys, target);

  // One entry per paper, questions in the order they are printed.
  const byPaper = new Map<string, SelectedPaper>();
  for (const hit of chosen) {
    let entry = byPaper.get(hit.paper.id);
    if (!entry) {
      entry = { paper: hit.paper, questions: [], pages: [] };
      byPaper.set(hit.paper.id, entry);
      papers.push(entry);
    }
    entry.questions.push(hit.question);
  }
  const order = selection.sort ?? "chronological";
  for (const entry of papers) {
    entry.pages = pagesOf(entry.questions);
    // A sort only grades the questions inside one paper; the papers stay
    // newest first, so the pack climbs from the short questions to the long.
    if (order === "marks-asc") entry.questions.sort(shortestFirst);
    else if (order === "marks-desc") entry.questions.sort(longestFirst);
    else if (order === "spec") entry.questions.sort(specFirst);
  }

  return summarise(papers);
}

/** Newest sitting first, then January → June → October, then variant. */
function newestFirst(papers: TopicalPaper[]): TopicalPaper[] {
  return [...papers].sort(
    (a, b) =>
      b.year - a.year ||
      sessionOrder(a.session) - sessionOrder(b.session) ||
      (b.variant ?? "").localeCompare(a.variant ?? ""),
  );
}

/** Shortest question first, then by printed number so the order is stable. */
function shortestFirst(a: TopicalQuestion, b: TopicalQuestion): number {
  return a.marks - b.marks || a.q - b.q;
}

/** Longest question first, then by printed number so the order is stable. */
function longestFirst(a: TopicalQuestion, b: TopicalQuestion): number {
  return b.marks - a.marks || a.q - b.q;
}

/**
 * Syllabus order: the question's main specification point, lowest first.
 * Questions the maps could not place keep their printed order at the end.
 */
function specFirst(a: TopicalQuestion, b: TopicalQuestion): number {
  const left = a.spec?.[0];
  const right = b.spec?.[0];
  if (!left && !right) return a.q - b.q;
  if (!left) return 1;
  if (!right) return -1;
  return compareSpecCodes(left, right) || a.q - b.q;
}

/** Compares "1.2" with "1.10" as numbers, not as text. */
function compareSpecCodes(a: string, b: string): number {
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const bit = Number(left[i] ?? 0) - Number(right[i] ?? 0);
    if (bit !== 0) return bit;
  }
  return 0;
}

/** Lower-case letters, digits and dots, so "1–3" and "1-3" read alike. */
function searchable(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();
}

/** The words a search is asking for, already normalised. */
function searchWords(query: string): string[] {
  const cleaned = searchable(query);
  return cleaned.length > 0 ? cleaned.split(" ") : [];
}

/**
 * True when every word the student typed appears in the question's wording or
 * in one of its specification codes — "stokes viscosity" is an AND, not an
 * exact phrase, so the pack is not emptied by a word order.
 */
function matchesSearch(question: TopicalQuestion, words: string[]): boolean {
  const haystack = searchable(`${question.text ?? ""} ${(question.spec ?? []).join(" ")}`);
  return words.every((word) => haystack.includes(word));
}

/**
 * Applies the per-section counts. Picks are spread across sittings — newest
 * paper first, then the next paper — so a count of 2 means two different
 * papers rather than two neighbouring questions from one. Anything without a
 * count is taken whole.
 */
function applyQuotas(hits: Hit[], keys: string[], quotas: Record<string, number>): Hit[] {
  const capped = keys.filter((key) => quotas[key] !== undefined);
  if (capped.length === 0) return hits;

  const open = new Set(keys.filter((key) => quotas[key] === undefined));
  const keep = new Set<Hit>();
  for (const hit of hits) {
    if (hit.keys.some((key) => open.has(key))) keep.add(hit);
  }

  for (const key of capped) {
    const quota = Math.max(0, Math.floor(quotas[key]));
    let have = 0;
    for (const hit of keep) if (hit.keys.includes(key)) have += 1;
    if (have >= quota) continue;
    // Unreadable mark boundaries would drag a whole article page in for free.
    const spread = spreadByPaper(
      hits.filter((hit) => hit.keys.includes(key) && !keep.has(hit) && hit.question.marks > 0),
    );
    for (const hit of spread) {
      if (have >= quota) break;
      keep.add(hit);
      have += 1;
    }
  }

  return hits.filter((hit) => keep.has(hit));
}

/** Round-robins questions across papers, newest paper first. */
function spreadByPaper(hits: Hit[]): Hit[] {
  const groups = new Map<string, Hit[]>();
  for (const hit of hits) {
    const list = groups.get(hit.paper.id) ?? [];
    list.push(hit);
    groups.set(hit.paper.id, list);
  }
  const lists = [...groups.values()];
  const out: Hit[] = [];
  for (let i = 0; ; i += 1) {
    let added = false;
    for (const list of lists) {
      if (i < list.length) {
        out.push(list[i]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

/**
 * Strict mode: keeps a question only when every section it was tagged with is
 * picked — whole, or through one of its specification points. Cross-topic
 * questions that lean on a section you did not pick are left out, so the pack
 * stays inside the syllabus you selected (BestGradez calls these
 * "syllabus-locked questions").
 */
function strictlyPicked(
  question: TopicalQuestion,
  topics: Set<string>,
  points: Set<string>,
): boolean {
  const pointList = [...points];
  const sectionPicked = (topic: string) =>
    topics.has(topic) || pointList.some((point) => point.startsWith(`${topic}/`));
  const pointPicked = (point: string) =>
    points.has(point) || topics.has(point.slice(0, point.lastIndexOf("/")));
  return question.topics.every(sectionPicked) && (question.points ?? []).every(pointPicked);
}

/**
 * Caps the pack at `target` questions, spreading them over the picks so no one
 * section fills it: picks take turns, newest paper first. With `randomise`
 * each pick draws from a shuffled pool, so the next build is a different set
 * rather than the same newest questions again.
 */
function fillToQuestions(
  hits: Hit[],
  keys: string[],
  target: number,
  randomise: boolean,
  seed: number,
): Hit[] {
  const pool = new Map<string, Hit[]>();
  for (const key of keys) pool.set(key, []);
  for (const hit of hits) {
    for (const key of hit.keys) pool.get(key)?.push(hit);
  }
  if (randomise) {
    for (const key of keys) {
      pool.set(key, shuffled(pool.get(key) ?? [], seed + hashKey(key)));
    }
  }

  const taken = new Set<Hit>();
  const takenIn = (key: string) =>
    (pool.get(key) ?? []).reduce((n, hit) => (taken.has(hit) ? n + 1 : n), 0);
  let left = target;

  for (;;) {
    if (left <= 0) break;
    const order = [...keys].sort((a, b) => takenIn(a) - takenIn(b));
    let added = false;
    for (const key of order) {
      if (left <= 0) break;
      // A question with unreadable mark boundaries is never dragged in.
      const next = (pool.get(key) ?? []).find(
        (hit) => !taken.has(hit) && hit.question.marks > 0,
      );
      if (!next) continue;
      taken.add(next);
      left -= 1;
      added = true;
    }
    if (!added) break;
  }

  return hits.filter((hit) => taken.has(hit));
}

/** Seeded Fisher-Yates shuffle, so the preview and the server build agree. */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let state = (seed >>> 0) || 0x9e3779b9;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const j = Math.floor(r * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A stable 32-bit seed per pick, so different picks draw different sets. */
function hashKey(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Fills `target` marks evenly across the picks. Each round serves the pick with
 * the fewest marks so far, taking the first question that still fits, so one
 * big section cannot swallow the paper and a question that would overshoot is
 * skipped in favour of a smaller one.
 */
function fillToMarks(hits: Hit[], keys: string[], target: number): Hit[] {
  const pool = new Map<string, Hit[]>();
  for (const key of keys) pool.set(key, []);
  for (const hit of hits) {
    for (const key of hit.keys) pool.get(key)?.push(hit);
  }

  const taken = new Set<Hit>();
  const marksOf = (key: string) =>
    (pool.get(key) ?? []).reduce((n, hit) => (taken.has(hit) ? n + hit.question.marks : n), 0);
  let left = target;

  for (;;) {
    const order = [...keys].sort((a, b) => marksOf(a) - marksOf(b));
    let added = false;
    for (const key of order) {
      if (left <= 0) break;
      const fit = (pool.get(key) ?? []).find(
        (hit) => !taken.has(hit) && hit.question.marks > 0 && hit.question.marks <= left,
      );
      if (!fit) continue;
      taken.add(fit);
      left -= fit.question.marks;
      added = true;
    }
    if (!added || left <= 0) break;
  }

  return hits.filter((hit) => taken.has(hit));
}

function summarise(papers: SelectedPaper[]): TopicalMatch {
  return {
    papers,
    questionCount: papers.reduce((n, p) => n + p.questions.length, 0),
    marks: papers.reduce((n, p) => n + p.questions.reduce((m, q) => m + q.marks, 0), 0),
    // Cropped and scanned questions print one page per region; the rest print
    // whole pages.
    pageCount: papers.reduce((n, p) => n + p.pages.length + croppedPages(p.questions), 0),
    sharedPagePapers: papers.filter((p) => p.questions.some((q) => isShared(p, q))).length,
  };
}

function isShared(selected: SelectedPaper, question: TopicalQuestion): boolean {
  // A cropped or scanned question prints on its own, so it never drags a
  // neighbour in.
  if (question.crop?.length || question.images?.length) return false;
  return selected.paper.questions.some(
    (other) =>
      !other.crop?.length &&
      other.q !== question.q &&
      other.from <= question.to &&
      other.to >= question.from,
  );
}

function croppedPages(questions: TopicalQuestion[]): number {
  return questions.reduce(
    (n, q) => n + (q.crop?.length ?? 0) + (q.images?.length ?? 0),
    0,
  );
}

/**
 * Pages the pack copies for questions it cannot print from a crop or a scan. A
 * cropped or scanned question prints its own regions, so its page range is left
 * out — copying the page would bring the neighbouring questions along with it.
 */
function pagesOf(questions: TopicalQuestion[]): number[] {
  return [
    ...new Set(
      questions
        .filter((q) => !q.crop?.length && !q.images?.length)
        .flatMap((q) => range(q.from, q.to)),
    ),
  ].sort((a, b) => a - b);
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let p = from; p <= to; p++) out.push(p);
  return out;
}

function sessionOrder(session: string): number {
  return session === "January" ? 0 : session === "June" ? 1 : 2;
}

/** Total marks printed on a paper's questions. */
export function paperMarks(paper: TopicalPaper): number {
  return paper.questions.reduce((n, q) => n + q.marks, 0);
}

/** "WMA11 June 2024" / "WMA11 June 2024 (A)" */
export function paperLabel(paper: TopicalPaper): string {
  return `${paper.id.split("|")[0]} ${paper.session} ${paper.year}${
    paper.variant ? ` (${paper.variant})` : ""
  }`;
}

function tidy(value: string): string {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
}

export function topicalPackName(
  index: TopicalUnitIndex,
  topicNames: string[],
): string {
  const topics =
    topicNames.length <= 3 ? topicNames.join(", ") : `${topicNames.slice(0, 3).join(", ")} +${topicNames.length - 3} more`;
  return tidy(`Paprivo - ${index.subjectLabel} - ${index.name} (${index.unit}) - ${topics}`) + ".pdf";
}

/** "Paprivo - Mathematics - Pure Mathematics 1 (WMA11) - Mock test - 60 marks.pdf" */
export function mockTestName(index: TopicalUnitIndex, label: string): string {
  return tidy(`Paprivo - ${index.subjectLabel} - ${index.name} (${index.unit}) - Mock test - ${label}`) + ".pdf";
}

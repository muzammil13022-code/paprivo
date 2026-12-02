/**
 * Attach the `ial-workbook` question crops to Paprivo's topical indexes.
 *
 * `scripts/topical-crops.py` measures, once, the rectangle each workbook
 * question occupies on its question paper; this script copies those rectangles
 * onto the matching question in `public/topical-data/<UNIT>.json` as `crop`.
 * The pack builder then prints that exact region instead of the whole page, so a
 * topical no longer carries its neighbours' question or the paper's blank space.
 *
 * Matching is deliberately conservative: a paper is matched by unit, year and
 * session (base variant only), and a question only takes a crop when the index
 * already has that question number. Marks, topics and specification points stay
 * Paprivo's — the workbook's mark totals occasionally under-parse (Mechanics 1,
 * January 2024 reads 64 of 75), and its section taxonomy is a different
 * granularity from the picker's.
 *
 * Run after `npm run topical-index` (that script rewrites these files) and
 * before committing:
 *   python scripts/topical-crops.py
 *   node scripts/build-topical-question-crops.mjs
 * or both together: npm run topical-crops
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CROPS = new URL("../src/data/topical-crops.json", import.meta.url);
const INDEX_DIR = new URL("../public/topical-data/", import.meta.url);

// The workbook holds the folder → unit-code table (M1 → WME01, biology/U1 →
// WBI11); its own data files are the only place those two names meet.
const BOOK = process.env.IAL_WORKBOOK || path.join(ROOT, "..", "ial-workbook");
const UNITS = path.join(BOOK, "data", "unitmeta.json");
const SCI = path.join(BOOK, "data", "sci_points.json");

/** Workbook session codes → the names the catalogue and indexes use. */
const SESSION = { Jan: "January", June: "June", MayJune: "June", May: "June", Oct: "October" };

const PAPER = /^IAL_([A-Z]+)_(\d{4})_([A-Za-z]+)_/;

function unitCodeOf(mathsUnits, scienceUnits, subject, unit) {
  if (subject === "maths") return mathsUnits[unit]?.code ?? null;
  return scienceUnits[subject]?.[unit]?.code ?? null;
}

async function main() {
  const mathsUnits = JSON.parse(await readFile(UNITS, "utf8"));
  const scienceUnits = JSON.parse(await readFile(SCI, "utf8"));
  const crops = JSON.parse(await readFile(CROPS, "utf8"));

  /** @type {Map<string, Array<{paper: string, year: number, session: string, questions: Record<string, unknown[]>}>>} */
  const byUnit = new Map();
  let unmatched = 0;
  for (const [key, questions] of Object.entries(crops.papers ?? {})) {
    const [subject, unit, paper] = key.split("/");
    const code = unitCodeOf(mathsUnits, scienceUnits, subject, unit);
    const parsed = PAPER.exec(paper);
    const session = parsed ? SESSION[parsed[3]] : null;
    if (!code || !parsed || !session) {
      unmatched += 1;
      continue;
    }
    const list = byUnit.get(code) ?? [];
    list.push({ paper, year: Number(parsed[2]), session, questions });
    byUnit.set(code, list);
  }

  let papers = 0;
  let attached = 0;
  let segments = 0;
  let missing = 0;

  for (const [code, entries] of byUnit) {
    let index;
    try {
      index = JSON.parse(await readFile(new URL(`${code}.json`, INDEX_DIR), "utf8"));
    } catch {
      console.warn(`${code}: no index, skipped`);
      continue;
    }
    // Indexes may already carry crops from an earlier run (the workbook gains
    // papers over time); clear them so what is written is exactly today's set.
    for (const paper of index.papers) {
      for (const question of paper.questions) delete question.crop;
    }

    let unitPapers = 0;
    let unitAttached = 0;
    for (const entry of entries) {
      const paper = index.papers.find(
        (candidate) =>
          candidate.year === entry.year && candidate.session === entry.session && !candidate.variant,
      );
      if (!paper) continue;
      unitPapers += 1;
      const byNumber = new Map(paper.questions.map((question) => [question.q, question]));
      for (const [number, boxes] of Object.entries(entry.questions)) {
        const question = byNumber.get(Number(number));
        if (!question) {
          missing += 1;
          continue;
        }
        if (!Array.isArray(boxes) || boxes.length === 0) continue;
        const usable = boxes.filter(
          (box) =>
            ["page", "left", "bottom", "right", "top"].every((key) => Number.isFinite(box[key])) &&
            box.page >= 1 &&
            box.right > box.left &&
            box.top > box.bottom,
        );
        if (usable.length !== boxes.length) {
          console.warn(`${code} ${entry.paper} Q${number}: dropped ${boxes.length - usable.length} bad box(es)`);
        }
        if (usable.length === 0) continue;
        question.crop = usable;
        unitAttached += 1;
        segments += boxes.length;
      }
    }
    papers += unitPapers;
    attached += unitAttached;
    const total = index.papers.reduce((n, paper) => n + paper.questions.length, 0);
    console.log(
      `${code}: ${unitPapers} papers, ${unitAttached} questions cropped (${total} in the index)`,
    );
    await writeFile(new URL(`${code}.json`, INDEX_DIR), JSON.stringify(index));
  }

  console.log(
    `\n${papers} papers cropped, ${attached} questions / ${segments} question pages attached` +
      (missing ? `, ${missing} workbook questions had no matching question number` : "") +
      (unmatched ? `, ${unmatched} papers could not be mapped to a unit` : ""),
  );
  if (attached === 0) {
    console.warn("Nothing attached — was scripts/topical-crops.py run first?");
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

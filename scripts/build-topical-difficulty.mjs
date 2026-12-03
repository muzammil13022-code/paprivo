/**
 * Tag Paprivo's topical questions with an Easy/Medium/Hard difficulty.
 *
 * Neither Pearson's papers nor `ial-workbook` label questions by difficulty,
 * so this estimates one from what is available: the question's mark tariff,
 * its place in the paper (Edexcel writes each paper from its shortest
 * questions to its longest), and the command words in the workbook's question
 * text where it has that question. A 2-mark part at the front lands in Easy;
 * a 9-mark "show that" at the back in Hard.
 *
 * The tariff and position live in the index itself, so every question gets a
 * tag; the workbook only nudges the band, and a question with no readable
 * mark total stays untagged. The tag is a guide, not an exam board rating.
 *
 * The workbook text is matched with the same conservative rules as the crop
 * merge: by unit, year and session (base variant only). Run after
 * `npm run topical-index`, which rewrites these files without a difficulty:
 *   node scripts/build-topical-difficulty.mjs
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const INDEX_DIR = new URL("../public/topical-data/", import.meta.url);

const BOOK = process.env.IAL_WORKBOOK || path.join(ROOT, "..", "ial-workbook");
const UNITS = path.join(BOOK, "data", "unitmeta.json");
const SCI = path.join(BOOK, "data", "sci_points.json");
const CROPS = path.join(BOOK, "crops");

/** Workbook session codes → the names the catalogue and indexes use. */
const SESSION = { Jan: "January", June: "June", MayJune: "June", May: "June", Oct: "October" };

const PAPER = /^IAL_([A-Z]+)_(\d{4})_([A-Za-z]+)_/;

// Commands that close a question: a paper's hardest parts use these, so the
// whole question is classed with them.
const HARD = /\b(prove|show that|justify|evaluate|critically|assess|discuss|comment on|deduce)\b/i;
// Recall commands. Only the opening of a question is checked, so a later
// "state" part cannot downgrade a long question's first part.
const EASY = /\b(state|write down|give|name|define|identify)\b/i;

const LEVELS = ["Easy", "Medium", "Hard"];

/**
 * Difficulty from the tariff and the question's place in the paper, nudged by
 * its command words. The score runs roughly 1–26, and the bands split it so
 * a paper's short questions are Easy and its longest, last questions Hard.
 */
function levelOf(marks, text, position, count) {
  const place = count > 1 ? position / (count - 1) : 0;
  let score = marks + 6 * place;
  if (text) {
    if (HARD.test(text)) score += 2;
    else if (EASY.test(text.slice(0, 240))) score -= 1.5;
  }
  return score < 6 ? LEVELS[0] : score < 12 ? LEVELS[1] : LEVELS[2];
}

/** Workbook question text, per unit code, per paper and question number. */
async function readQuestionText(mathsUnits, scienceUnits) {
  /** @type {Map<string, Map<string, Map<number, string>>>} */
  const byUnit = new Map();
  let folders = 0;
  let unmatched = 0;

  const walk = async (dir, subject, unit) => {
    let questions;
    try {
      questions = JSON.parse(await readFile(path.join(dir, "questions.json"), "utf8"));
    } catch {
      return;
    }
    folders += 1;
    const code = subject ? scienceUnits[subject]?.[unit]?.code : mathsUnits[unit]?.code;
    if (!code) {
      unmatched += 1;
      return;
    }
    let papers = byUnit.get(code);
    if (!papers) {
      papers = new Map();
      byUnit.set(code, papers);
    }
    for (const question of questions) {
      const parsed = PAPER.exec(question.paper ?? "");
      const session = parsed ? SESSION[parsed[3]] : null;
      if (!parsed || !session) continue;
      if (typeof question.text !== "string") continue;
      const key = `${parsed[2]}|${session}`;
      let texts = papers.get(key);
      if (!texts) {
        texts = new Map();
        papers.set(key, texts);
      }
      if (!texts.has(Number(question.q))) texts.set(Number(question.q), question.text);
    }
  };

  const entries = await readdir(CROPS, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "probe" || entry.name === "test") continue;
    const dir = path.join(CROPS, entry.name);
    // Maths keeps one folder per unit (M1, P2…); sciences keep a subject
    // folder with a unit folder inside it (biology/U1).
    const hasQuestions = await readFile(path.join(dir, "questions.json")).then(
      () => true,
      () => false,
    );
    if (hasQuestions) {
      await walk(dir, null, entry.name);
      continue;
    }
    const units = await readdir(dir, { withFileTypes: true });
    for (const unit of units) {
      if (unit.isDirectory()) await walk(path.join(dir, unit.name), entry.name, unit.name);
    }
  }

  return { byUnit, folders, unmatched };
}

async function main() {
  const mathsUnits = JSON.parse(await readFile(UNITS, "utf8"));
  const scienceUnits = JSON.parse(await readFile(SCI, "utf8"));
  const { byUnit, folders, unmatched } = await readQuestionText(mathsUnits, scienceUnits);

  let papers = 0;
  let tagged = 0;
  let read = 0;
  let noMarks = 0;
  const mix = { Easy: 0, Medium: 0, Hard: 0 };

  const files = (await readdir(INDEX_DIR)).filter((name) => name.endsWith(".json"));
  for (const name of files) {
    const code = name.slice(0, -5);
    let index;
    try {
      index = JSON.parse(await readFile(new URL(name, INDEX_DIR), "utf8"));
    } catch {
      console.warn(`${code}: unreadable index, skipped`);
      continue;
    }
    const texts = byUnit.get(code) ?? new Map();

    let unitTagged = 0;
    for (const paper of index.papers) {
      const paperTexts = texts.get(`${paper.year}|${paper.session}`) ?? new Map();
      papers += 1;
      for (const [position, question] of paper.questions.entries()) {
        // A question with no readable mark total has no tariff to score; the
        // words alone would over- or under-state it, so it stays untagged.
        if (!(question.marks > 0)) {
          noMarks += 1;
          continue;
        }
        const text = paperTexts.get(question.q);
        if (text) read += 1;
        const level = levelOf(question.marks, text, position, paper.questions.length);
        question.difficulty = level;
        mix[level] += 1;
        unitTagged += 1;
      }
    }
    tagged += unitTagged;
    const total = index.papers.reduce((n, paper) => n + paper.questions.length, 0);
    console.log(`${code}: ${unitTagged} of ${total} questions tagged`);
    await writeFile(new URL(name, INDEX_DIR), JSON.stringify(index));
  }

  console.log(
    `\n${papers} papers, ${tagged} questions tagged` +
      (noMarks ? `, ${noMarks} had no readable marks` : "") +
      `\n${read} questions also read command words from ${folders} workbook files` +
      (unmatched ? ` (${unmatched} folders could not be mapped to a unit)` : "") +
      `\nEasy ${mix.Easy} · Medium ${mix.Medium} · Hard ${mix.Hard}`,
  );
  if (tagged === 0) {
    console.warn("Nothing tagged — are the indexes in public/topical-data?");
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

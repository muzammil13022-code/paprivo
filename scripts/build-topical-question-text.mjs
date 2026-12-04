/**
 * Adds two things to each indexed question in public/topical-data/<UNIT>.json:
 *
 *   text  the shortened wording of the question, as printed in the IAL
 *         question maps (Topic A of each map, one row per question part)
 *   spec  the specification statements that wording is mapped to, main point
 *         first, e.g. ["5", "11"] for Physics or ["1.1", "2.6"] for Biology
 *
 * The maps are supplied as the text exported from the .docx files and kept in
 * scripts/sources. Nothing is guessed: a question whose wording or mark total
 * does not line up with the map is an error, so the script stops rather than
 * writing a half-filled index.
 *
 * Usage:
 *   node scripts/build-topical-question-text.mjs
 *   node scripts/build-topical-question-text.mjs --physics <file> --chemistry <file> --biology <file>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "public", "topical-data");
const SOURCE_DIR = path.join(ROOT, "scripts", "sources");

const SUBJECTS = {
  physics: { unit: "WPH11", file: "IAL_Physics_Question_Map.txt" },
  chemistry: { unit: "WCH11", file: "IAL_Chemistry_Question_Map.txt" },
  biology: { unit: "WBI11", file: "IAL_Biology_Question_Map_Unit1_WBI11.txt" },
};

/** Question maps list an answer-book copy as the same questions as its paper. */
const DUPLICATE_VARIANTS = new Set(["WBI11|October|2025|A", "WBI11|January|2026|A"]);

const UNIT_HEADING = /^# Unit \d+ \(([A-Z]{3}\d{2})\)/;
const SPEC_HEADING = /^### (\d+(?:\.\d+)?)\b/;
const PAPER = /^([A-Z]{3}\d{2})\/(\d{2})([A-Z]?)$/;

function args() {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const match = argv[i].match(/^--([a-z]+)=(.+)$/);
    if (match) {
      out[match[1]] = match[2];
      continue;
    }
    const key = argv[i].match(/^--([a-z]+)$/);
    if (key && argv[i + 1]) out[key[1]] = argv[(i += 1)];
  }
  return out;
}

const clean = (value) => value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const stripTrailingEllipsis = (value) => clean(value).replace(/\s*…\s*$/u, "").trim();
/** "01A" prints the second paper of a sitting; the index calls that variant "A". */
const variantOf = (suffix) => (suffix ? suffix.replace(/^0?\d/, "") || "A" : "");

/** Numeric-aware compare so 1(a)(ii) sorts before 1(b) and 2 before 10. */
function compareLabels(a, b) {
  const left = a.match(/\d+|[a-z]+/gi) ?? [];
  const right = b.match(/\d+|[a-z]+/gi) ?? [];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    if (left[i] === undefined) return -1;
    if (right[i] === undefined) return 1;
    const x = Number(left[i]);
    const y = Number(right[i]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (x !== y) return x - y;
    } else if (left[i] !== right[i]) {
      return left[i] < right[i] ? -1 : 1;
    }
  }
  return 0;
}

const compareSpec = (a, b) => compareLabels(a, b);

/**
 * Reads one question map and returns, per paper, the question parts it lists:
 * their wording, mark tariff and specification statements.
 */
function parseMap(file, unit) {
  const papers = new Map();
  let currentUnit = null;
  let inPartA = false;
  let spec = null;
  let rows = 0;

  for (const raw of fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const unitHeading = line.match(UNIT_HEADING);
    if (unitHeading) {
      currentUnit = unitHeading[1];
      inPartA = false;
      spec = null;
      continue;
    }
    // A specification heading also starts with "#", so it is read first: the
    // section switches below would otherwise swallow every one of them.
    if (line.startsWith("### ")) {
      spec = line.match(SPEC_HEADING)?.[1] ?? null;
      continue;
    }
    if (line.startsWith("#")) {
      if (line.includes("Part A")) {
        currentUnit = currentUnit ?? unit;
        inPartA = true;
        spec = null;
      } else if (line.includes("Part B") || line.includes("Part C")) {
        inPartA = false;
        spec = null;
      }
      continue;
    }
    if (!currentUnit || !inPartA) continue;
    if (!line.startsWith("|")) continue;
    if (line.startsWith("| ---") || line.includes("| **Year** |")) continue;

    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 9) continue;
    const [year, series, paper, label, marks, excerpt, role, also] = cells;
    if (!/^\d{4}$/.test(year)) continue;
    const paperMatch = paper.match(PAPER);
    if (!paperMatch || paperMatch[1] !== currentUnit) continue;
    const number = Number(label.match(/^(\d+)/)?.[1]);
    if (!number) continue;

    const key = `${paperMatch[1]}|${series}|${year}|${variantOf(paperMatch[3])}`;
    if (!papers.has(key)) papers.set(key, new Map());
    const perQuestion = papers.get(key);
    if (!perQuestion.has(number)) perQuestion.set(number, new Map());
    const parts = perQuestion.get(number);

    // A part is listed once under its main statement and again wherever it is
    // a secondary point; the label is the same, so it is counted once.
    const part = parts.get(label) ?? { wording: "", marks: 0, main: new Set(), secondary: new Set() };
    part.marks = Number(marks) || 0;
    part.wording = stripTrailingEllipsis(excerpt);
    if (spec) {
      if (/^Main/.test(role)) part.main.add(spec);
      else part.secondary.add(spec);
    }
    for (const code of also.split(",").map((value) => value.trim())) {
      if (/^\d+(?:\.\d+)?$/.test(code)) part.secondary.add(code);
    }
    parts.set(label, part);
    rows += 1;
  }

  return { papers, rows };
}

/** Collapses one question's parts into its searchable wording and codes. */
function foldQuestion(parts) {
  const labels = [...parts.keys()].sort(compareLabels);
  const wording = [];
  const main = new Set();
  const secondary = new Set();
  let marks = 0;
  for (const label of labels) {
    const part = parts.get(label);
    marks += part.marks;
    if (part.wording && !wording.includes(part.wording)) wording.push(part.wording);
    for (const code of part.main) main.add(code);
    for (const code of part.secondary) secondary.add(code);
  }
  const spec = [
    ...[...main].sort(compareSpec),
    ...[...secondary].filter((code) => !main.has(code)).sort(compareSpec),
  ];
  return { text: wording.join(" "), spec, marks };
}

function main() {
  const overrides = args();
  let touched = 0;
  const summary = [];

  for (const [subject, config] of Object.entries(SUBJECTS)) {
    const file = overrides[subject] ?? path.join(SOURCE_DIR, config.file);
    if (!fs.existsSync(file)) {
      throw new Error(`Question map for ${subject} not found: ${file}`);
    }
    const map = parseMap(file, config.unit);
    const indexPath = path.join(DATA_DIR, `${config.unit}.json`);
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));

    const problems = [];
    let filled = 0;

    for (const paper of index.papers) {
      const key = `${config.unit}|${paper.session}|${paper.year}|${paper.variant ?? ""}`;
      const perQuestion = map.papers.get(key);
      if (!perQuestion) {
        if (!DUPLICATE_VARIANTS.has(key)) problems.push(`${key}: no rows in the map`);
        continue;
      }
      for (const question of paper.questions) {
        const parts = perQuestion.get(question.q);
        if (!parts) {
          problems.push(`${key}: Q${question.q} missing from the map`);
          continue;
        }
        const folded = foldQuestion(parts);
        if (!folded.text) {
          problems.push(`${key}: Q${question.q} has no wording`);
          continue;
        }
        // The map's parts add up to the marks the index measured for the same
        // question; a different total means the two are numbering differently.
        if (folded.marks !== question.marks) {
          problems.push(
            `${key}: Q${question.q} is ${question.marks} marks in the index but ${folded.marks} in the map`,
          );
          continue;
        }
        question.text = folded.text;
        question.spec = folded.spec;
        filled += 1;
      }
    }

    // Answer-book copies print the same questions as their sitting's first
    // paper, so they take its wording rather than going without.
    for (const paper of index.papers) {
      const key = `${config.unit}|${paper.session}|${paper.year}|${paper.variant ?? ""}`;
      if (!DUPLICATE_VARIANTS.has(key)) continue;
      const twin = index.papers.find(
        (candidate) =>
          candidate.year === paper.year &&
          candidate.session === paper.session &&
          (candidate.variant ?? "") === "" &&
          candidate.questions.length === paper.questions.length,
      );
      if (!twin) {
        problems.push(`${key}: no first paper to copy the wording from`);
        continue;
      }
      for (const question of paper.questions) {
        const source = twin.questions.find((candidate) => candidate.q === question.q);
        if (!source?.text || source.marks !== question.marks) {
          problems.push(`${key}: Q${question.q} does not match its first-paper twin`);
          continue;
        }
        question.text = source.text;
        question.spec = source.spec;
        filled += 1;
      }
    }

    if (problems.length > 0) {
      throw new Error(`${config.unit}: ${problems.length} problems\n  ${problems.slice(0, 20).join("\n  ")}`);
    }

    const total = index.papers.reduce((sum, paper) => sum + paper.questions.length, 0);
    if (filled !== total) {
      throw new Error(`${config.unit}: filled ${filled} of ${total} questions`);
    }

    fs.writeFileSync(indexPath, `${JSON.stringify(index)}\n`);
    touched += 1;
    summary.push({
      unit: config.unit,
      rows: map.rows,
      papers: index.papers.length,
      questions: total,
      filled,
    });
  }

  for (const line of summary) {
    console.log(
      `${line.unit}: ${line.filled}/${line.questions} questions carry wording and spec codes (${line.rows} map rows, ${line.papers} papers)`,
    );
  }
  console.log(`Updated ${touched} index files.`);
}

main();

/**
 * Server-side assembly of a "Make a topical" pack.
 *
 * Client-side merging froze on one upstream mark scheme inside pdf-lib's
 * browser build, so the pack is built here instead: fetch the selected papers
 * through /api/doc (which already does the throttled parallel range download),
 * copy the exact question pages with pdf-lib, stamp each page with its source,
 * and optionally append the whole mark scheme for every paper used.
 */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  mockTestName,
  paperLabel,
  topicalPackName,
  type TopicalCrop,
  type TopicalMatch,
  type TopicalQuestion,
  type TopicalSelection,
  type TopicalUnitIndex,
} from "@/lib/topical";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const STAMP_SIZE = 6.5;

export interface PackResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  skipped: string[];
}

/** Rejects rather than waiting forever on a stalled document host. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out`)), ms),
    ),
  ]);
}

/**
 * Each question's own rows of every mark scheme, measured once by
 * scripts/topical-ms-crops.py and served from public/. A scheme without
 * measured rows is skipped, never printed whole: the pack shows the scheme
 * for a question, not the 20-33 page document it lives in.
 */
async function loadMsCrops(
  origin: string,
): Promise<Record<string, Record<string, TopicalCrop[]>>> {
  try {
    const res = await withTimeout(
      fetch(new URL("/topical-ms-crops.json", origin), { cache: "no-store" }),
      20_000,
      "mark-scheme index",
    );
    if (!res.ok) return {};
    const data = (await res.json()) as {
      papers?: Record<string, Record<string, TopicalCrop[]>>;
    };
    return data.papers ?? {};
  } catch {
    return {};
  }
}

async function fetchDoc(origin: string, url: string): Promise<Uint8Array> {
  const target = new URL(`/api/doc?u=${encodeURIComponent(url)}`, origin);
  const res = await withTimeout(fetch(target, { cache: "no-store" }), 50_000, "document download");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await withTimeout(res.arrayBuffer(), 50_000, "document body"));
}

/** Load documents with a small amount of concurrency, keeping order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index]);
      }
    }),
  );
  return out;
}

export async function buildPack(
  origin: string,
  index: TopicalUnitIndex,
  selection: TopicalSelection,
  match: TopicalMatch,
  topicNames: string[],
): Promise<PackResult> {
  const ink = rgb(0.11, 0.12, 0.1);
  const graphite = rgb(0.42, 0.41, 0.35);
  const marker = rgb(0.66, 0.14, 0.11);
  const rule = rgb(0.82, 0.79, 0.71);
  const paper = rgb(0.97, 0.95, 0.91);

  const schemeCrops = selection.includeMarkSchemes ? await loadMsCrops(origin) : {};
  let schemePages = 0;
  let schemeMissing = 0;
  for (const entry of match.papers) {
    if (!entry.paper.ms) continue;
    for (const question of entry.questions) {
      const boxes = schemeCrops[entry.paper.ms]?.[String(question.q)];
      if (boxes?.length) schemePages += boxes.length;
      else schemeMissing += 1;
    }
  }
  const pagesInPack = match.pageCount + schemePages;

  const out = await PDFDocument.create();
  const body = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);

  const isMock = selection.kind === "mock";
  out.setTitle(
    `Paprivo ${isMock ? "mock test" : "topical"} - ${index.subjectLabel} ${index.name} (${index.unit})`,
  );
  out.setSubject(isMock ? `Mock test - ${match.marks} marks` : topicNames.join(", "));
  out.setCreator("Paprivo");

  // The blueprint's sequencing step: the pack numbers the questions in the
  // order they print, and each page keeps the past paper and question it came
  // from beside that number.
  const ordinals = new Map<string, number>();
  for (const entry of match.papers) {
    for (const question of entry.questions) {
      const key = `${entry.paper.id}|${question.q}`;
      if (!ordinals.has(key)) ordinals.set(key, ordinals.size + 1);
    }
  }
  const questionTotal = ordinals.size;
  const ordinalOf = (paperId: string, q: number) => ordinals.get(`${paperId}|${q}`) ?? 0;

  const wrap = (text: string, size: number, width: number, font = body): string[] => {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    return lines;
  };

  const cover = out.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  cover.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: paper });
  cover.drawRectangle({
    x: MARGIN,
    y: PAGE_HEIGHT - 92,
    width: PAGE_WIDTH - MARGIN * 2,
    height: 2,
    color: marker,
  });

  let y = PAGE_HEIGHT - 122;
  cover.drawText(isMock ? "PAPRIVO - MOCK TEST" : "PAPRIVO - TOPICAL PRACTICE", {
    x: MARGIN,
    y,
    size: 8.5,
    font: bold,
    color: marker,
  });
  y -= 34;
  for (const line of wrap(index.name, 25, PAGE_WIDTH - MARGIN * 2, bold)) {
    cover.drawText(line, { x: MARGIN, y, size: 25, font: bold, color: ink });
    y -= 31;
  }
  cover.drawText(`${index.subjectLabel} - ${index.unit}`, {
    x: MARGIN,
    y: y - 2,
    size: 11,
    font: body,
    color: graphite,
  });
  if (isMock) {
    cover.drawText(`MOCK TEST - ${match.marks} MARKS`, {
      x: MARGIN,
      y: y - 20,
      size: 9,
      font: bold,
      color: marker,
    });
  }
  y -= isMock ? 58 : 40;

  if (topicNames.length > 0) {
    cover.drawText("TOPICS", { x: MARGIN, y, size: 8.5, font: bold, color: marker });
    y -= 18;
    for (const name of topicNames) {
      for (const line of wrap(name, 11.5, PAGE_WIDTH - MARGIN * 2 - 14)) {
        cover.drawCircle({ x: MARGIN + 2, y: y + 4, size: 1.3, color: marker });
        cover.drawText(line, { x: MARGIN + 12, y, size: 11.5, font: body, color: ink });
        y -= 17;
      }
    }
  }

  if (selection.difficulty?.length) {
    cover.drawText(`DIFFICULTY - ${selection.difficulty.join(" / ")}`, {
      x: MARGIN,
      y,
      size: 9,
      font: bold,
      color: marker,
    });
    y -= 18;
  }

  if (selection.search?.trim()) {
    cover.drawText(`WORD FILTER - ${selection.search.trim().toUpperCase()}`, {
      x: MARGIN,
      y,
      size: 9,
      font: bold,
      color: marker,
    });
    y -= 18;
  }

  y -= 16;
  cover.drawRectangle({ x: MARGIN, y, width: PAGE_WIDTH - MARGIN * 2, height: 0.8, color: rule });
  y -= 30;

  const stats: Array<[string, string]> = [
    [String(match.papers.length), match.papers.length === 1 ? "paper" : "papers"],
    [String(match.questionCount), match.questionCount === 1 ? "question" : "questions"],
    [String(match.marks), "marks"],
    [
      String(pagesInPack + (selection.includeMarkSchemes ? 1 : 0)),
      selection.includeMarkSchemes
        ? pagesInPack + 1 === 1
          ? "page"
          : "pages"
        : pagesInPack === 1
          ? "question page"
          : "question pages",
    ],
  ];
  let x = MARGIN;
  for (const [value, label] of stats) {
    cover.drawText(value, { x, y, size: 20, font: bold, color: ink });
    cover.drawText(label, { x, y: y - 14, size: 8, font: body, color: graphite });
    x += 118;
  }

  y -= 62;
      const parts = [
    isMock
      ? "Part 1 - the questions, numbered in the order they print. Sit them under exam conditions; each page is stamped with the paper and question it came from."
      : "Part 1 - the questions, numbered in the order they print. Each page is stamped with the paper and question it came from.",
    "Questions Paprivo has cropped print as their own region with the marks they carry; papers without a measured crop print from Paprivo's scan of each question, not the page around it.",
  ];
  if (selection.sort === "marks-asc" || selection.sort === "marks-desc") {
    parts.push(
      `Within each paper the questions run ${
        selection.sort === "marks-asc" ? "shortest first" : "longest first"
      }; the papers themselves stay newest first.`,
    );
  } else if (selection.sort === "spec") {
    parts.push(
      "Within each paper the questions run in specification order, so the pack follows the syllabus; the papers themselves stay newest first.",
    );
  }
  if (selection.includeMarkSchemes) {
    parts.push(
      "Part 2 - each question's own rows of the mark scheme, cropped from it so you only see the scheme for that question.",
    );
    if (schemeMissing > 0) {
      parts.push(
        `${schemeMissing} question${schemeMissing === 1 ? "" : "s"} has no measured mark-scheme rows, so ${
          schemeMissing === 1 ? "its scheme is" : "their schemes are"
        } left out.`,
      );
    }
  }
  if (isMock && !selection.includeMarkSchemes) {
    parts.push(
      "No mark scheme is included - build a topical pack on the same topics once you have finished, and mark your answers there.",
    );
  }
  if (match.sharedPagePapers > 0) {
    parts.push(
      `${match.sharedPagePapers} paper${match.sharedPagePapers === 1 ? "" : "s"} print several questions on one page (multiple choice); those pages bring their neighbouring questions with them.`,
    );
  }
  for (const paragraph of parts) {
    for (const line of wrap(paragraph, 9.5, PAGE_WIDTH - MARGIN * 2)) {
      cover.drawText(line, { x: MARGIN, y, size: 9.5, font: body, color: graphite });
      y -= 13;
    }
    y -= 6;
  }

  cover.drawText(
    `Built ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`,
    { x: MARGIN, y: 92, size: 9, font: body, color: graphite },
  );
  const disclaimer =
    "Questions reproduced from Pearson Edexcel International A Level past papers for personal revision. Past papers and mark schemes remain the property of Pearson.";
  wrap(disclaimer, 8, PAGE_WIDTH - MARGIN * 2).forEach((line, i) => {
    cover.drawText(line, { x: MARGIN, y: 76 - i * 10, size: 8, font: body, color: graphite });
  });

  const skipped: string[] = [];

  const questionDocs = await mapLimit(match.papers, 6, async (entry) => {
    try {
      const source = await PDFDocument.load(await fetchDoc(origin, entry.paper.qp), {
        ignoreEncryption: true,
      });
      return { entry, source };
    } catch (error) {
      skipped.push(`${paperLabel(entry.paper)} (${error instanceof Error ? error.message : "failed"})`);
      return null;
    }
  });

  // A question with a measured crop prints only its own region of the paper;
  // everything else is still copied page for page, so one pack can mix both.
  const CROP_MARGIN = 40;
  const CROP_TOP = 46;
  const CROP_FOOT = 44;

  for (const item of questionDocs) {
    if (!item) continue;
    const { entry, source } = item;
    const sourcePages = source.getPageCount();
    const questions = entry.questions;
    const hasCrop = (question: TopicalQuestion) =>
      Boolean(
        question.crop?.length &&
          question.crop.every(
            (box) =>
              box.page >= 1 &&
              box.page <= sourcePages &&
              source.getPage(box.page - 1).getRotation().angle === 0,
          ),
      );

    type Step =
      | { kind: "crop"; question: TopicalQuestion; box: TopicalCrop }
      | { kind: "image"; question: TopicalQuestion; image: string }
      | { kind: "page"; page: number };
    const plan: Step[] = [];
    const indexes: number[] = [];
    const queued = new Set<number>();
    for (const question of questions) {
      if (hasCrop(question)) {
        for (const box of question.crop as TopicalCrop[]) plan.push({ kind: "crop", question, box });
        continue;
      }
      // Eight papers were never measured, so their questions print from the
      // workbook scans (scripts/build-topical-question-images.py) instead of
      // copying pages that carry their neighbours with them.
      if (question.images?.length) {
        for (const image of question.images) plan.push({ kind: "image", question, image });
        continue;
      }
      for (let page = question.from; page <= question.to; page++) {
        if (page < 1 || page > sourcePages || queued.has(page)) continue;
        queued.add(page);
        indexes.push(page - 1);
        plan.push({ kind: "page", page });
      }
    }

    const copied = indexes.length > 0 ? await out.copyPages(source, indexes) : [];
    let nextCopied = 0;
    for (const step of plan) {
      if (step.kind === "page") {
        const page = copied[nextCopied++];
        if (!page) continue;
        const owners = questions.filter(
          (question) => !hasCrop(question) && step.page >= question.from && step.page <= question.to,
        );
        // A whole page can hold several picked questions; number them by the
        // range they occupy, so every page of the booklet is numbered.
        const numbers = [...new Set(owners.map((q) => ordinalOf(entry.paper.id, q.q)))].sort(
          (a, b) => a - b,
        );
        const contiguous = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
        const span =
          numbers.length === 0
            ? ""
            : numbers.length === 1
              ? `Question ${numbers[0]} of ${questionTotal} - `
              : contiguous
                ? `Questions ${numbers[0]}-${numbers[numbers.length - 1]} of ${questionTotal} - `
                : `Questions ${numbers.join(", ")} of ${questionTotal} - `;
        const label = `${span}${entry.paper.id.replace(/\|/g, " ")} - ${owners.map((q) => `Q${q.q}`).join(", ")}`;
        const { width } = page.getSize();
        // The page keeps its own crop box, so a stamp written at (34, 14) can
        // fall outside the visible page and be cut off. Measure from the crop
        // box origin instead, the same shift the embeds below need.
        const origin = page.getCropBox();
        const x = 34 + origin.x;
        const y = 14 + origin.y;
        page.drawText(label, { x, y, size: STAMP_SIZE, font: body, color: graphite, opacity: 0.85 });
        page.drawLine({
          start: { x, y: y + 10 },
          end: {
            x: Math.min(width - 34, x + body.widthOfTextAtSize(label, STAMP_SIZE) + 6),
            y: y + 10,
          },
          thickness: 0.4,
          color: graphite,
          opacity: 0.4,
        });
        out.addPage(page);
        continue;
      }

      if (step.kind === "image") {
        const { question, image } = step;
        const parts = question.images ?? [];
        const part = parts.length > 1 ? ` part ${parts.indexOf(image) + 1} of ${parts.length}` : "";
        const label = `Question ${ordinalOf(entry.paper.id, question.q)} of ${questionTotal} - ${entry.paper.id.replace(/\|/g, " ")} - Q${question.q}${part}${
          question.marks > 0 ? ` - ${question.marks} marks` : ""
        }`;
        try {
          const res = await withTimeout(
            fetch(new URL(image, origin), { cache: "no-store" }),
            20_000,
            "question scan",
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const png = await out.embedPng(new Uint8Array(await res.arrayBuffer()));
          const page = out.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
          // The scan holds the question column and its answer space; fit it to
          // the page width, where the printed question already sits.
          const scale = Math.min(
            (PAGE_WIDTH - CROP_MARGIN * 2) / png.width,
            (PAGE_HEIGHT - CROP_TOP - CROP_FOOT - 34) / png.height,
          );
          const drawWidth = png.width * scale;
          const drawHeight = png.height * scale;
          page.drawImage(png, {
            x: (PAGE_WIDTH - drawWidth) / 2,
            y: PAGE_HEIGHT - CROP_TOP - drawHeight,
            width: drawWidth,
            height: drawHeight,
          });
          page.drawText(label, {
            x: 34,
            y: 14,
            size: STAMP_SIZE,
            font: body,
            color: graphite,
            opacity: 0.85,
          });
          page.drawLine({
            start: { x: 34, y: 24 },
            end: {
              x: Math.min(PAGE_WIDTH - 34, 34 + body.widthOfTextAtSize(label, STAMP_SIZE) + 6),
              y: 24,
            },
            thickness: 0.4,
            color: graphite,
            opacity: 0.4,
          });
        } catch (error) {
          skipped.push(
            `${paperLabel(entry.paper)} Q${question.q} (question scan failed${
              error instanceof Error ? `: ${error.message}` : ""
            })`,
          );
        }
        continue;
      }

      const { question, box } = step;
      const sourcePage = source.getPage(box.page - 1);
      // The measured rectangles are relative to the printed page; a PDF page's
      // user space can start at its crop box origin instead of (0, 0).
      const pageOrigin = sourcePage.getCropBox();
      const embedded = await out.embedPage(sourcePage, {
        left: box.left + pageOrigin.x,
        bottom: box.bottom + pageOrigin.y,
        right: box.right + pageOrigin.x,
        top: box.top + pageOrigin.y,
      });
      const boxWidth = Math.max(1, box.right - box.left);
      const boxHeight = Math.max(1, box.top - box.bottom);
      const page = out.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      const scale = Math.min(
        (PAGE_WIDTH - CROP_MARGIN * 2) / boxWidth,
        (PAGE_HEIGHT - CROP_TOP - CROP_FOOT - 34) / boxHeight,
        1.35,
      );
      const drawWidth = boxWidth * scale;
      const drawHeight = boxHeight * scale;
      const top = PAGE_HEIGHT - CROP_TOP;
      page.drawPage(embedded, {
        x: (PAGE_WIDTH - drawWidth) / 2,
        y: top - drawHeight,
        xScale: scale,
        yScale: scale,
      });

      // The crop stops above the printed marks total, so the label carries it.
      const label = `Question ${ordinalOf(entry.paper.id, question.q)} of ${questionTotal} - ${entry.paper.id.replace(/\|/g, " ")} - Q${question.q}${
        question.marks > 0 ? ` - ${question.marks} marks` : ""
      }`;
      page.drawText(label, { x: 34, y: 14, size: STAMP_SIZE, font: body, color: graphite, opacity: 0.85 });
      page.drawLine({
        start: { x: 34, y: 24 },
        end: {
          x: Math.min(PAGE_WIDTH - 34, 34 + body.widthOfTextAtSize(label, STAMP_SIZE) + 6),
          y: 24,
        },
        thickness: 0.4,
        color: graphite,
        opacity: 0.4,
      });

      // Writing space under the last part of the question — the ruled lines the
      // printed paper has and the crop leaves out.
      const boxes = question.crop ?? [];
      if (boxes[boxes.length - 1] === box) {
        for (let line = top - drawHeight - 26; line > 58; line -= 18) {
          page.drawLine({
            start: { x: CROP_MARGIN + 6, y: line },
            end: { x: PAGE_WIDTH - CROP_MARGIN - 6, y: line },
            thickness: 0.4,
            color: rule,
            opacity: 0.75,
          });
        }
      }
    }
  }

  if (selection.includeMarkSchemes) {
    const schemes = await mapLimit(
      match.papers.filter((entry) => entry.paper.ms),
      6,
      async (entry) => {
        const key = entry.paper.ms as string;
        const crops = schemeCrops[key];
        const wanted = entry.questions.filter((question) => crops?.[String(question.q)]?.length);
        if (!crops || wanted.length === 0) {
          skipped.push(`mark scheme ${paperLabel(entry.paper)} (no measured rows)`);
          return null;
        }
        try {
          const source = await PDFDocument.load(await fetchDoc(origin, key), {
            ignoreEncryption: true,
          });
          return { entry, source, crops, wanted };
        } catch (error) {
          skipped.push(
            `mark scheme ${paperLabel(entry.paper)} (${error instanceof Error ? error.message : "failed"})`,
          );
          return null;
        }
      },
    );

    for (const item of schemes) {
      if (!item) continue;
      const { entry, source, crops, wanted } = item;
      const sourcePages = source.getPageCount();
      for (const question of wanted) {
        let printed = 0;
        for (const box of crops[String(question.q)] ?? []) {
          if (box.page < 1 || box.page > sourcePages) continue;
          const sourcePage = source.getPage(box.page - 1);
          if (sourcePage.getRotation().angle !== 0) continue;
          // The measured rectangles are relative to the printed page, which
          // can start at its crop box origin like a question paper.
          const pageOrigin = sourcePage.getCropBox();
          const embedded = await out.embedPage(sourcePage, {
            left: box.left + pageOrigin.x,
            bottom: box.bottom + pageOrigin.y,
            right: box.right + pageOrigin.x,
            top: box.top + pageOrigin.y,
          });
          const boxWidth = Math.max(1, box.right - box.left);
          const boxHeight = Math.max(1, box.top - box.bottom);
          const page = out.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
          const scale = Math.min(
            (PAGE_WIDTH - CROP_MARGIN * 2) / boxWidth,
            (PAGE_HEIGHT - CROP_TOP - CROP_FOOT - 34) / boxHeight,
            1.35,
          );
          const drawWidth = boxWidth * scale;
          const drawHeight = boxHeight * scale;
          page.drawPage(embedded, {
            x: (PAGE_WIDTH - drawWidth) / 2,
            y: PAGE_HEIGHT - CROP_TOP - drawHeight,
            xScale: scale,
            yScale: scale,
          });
          const label = `Mark scheme - Question ${ordinalOf(entry.paper.id, question.q)} of ${questionTotal} - ${entry.paper.id.replace(/\|/g, " ")} - Q${question.q}`;
          page.drawText(label, {
            x: 34,
            y: 14,
            size: STAMP_SIZE,
            font: body,
            color: graphite,
            opacity: 0.85,
          });
          page.drawLine({
            start: { x: 34, y: 24 },
            end: {
              x: Math.min(PAGE_WIDTH - 34, 34 + body.widthOfTextAtSize(label, STAMP_SIZE) + 6),
              y: 24,
            },
            thickness: 0.4,
            color: graphite,
            opacity: 0.4,
          });
          printed += 1;
        }
        if (printed === 0) {
          skipped.push(`mark scheme ${paperLabel(entry.paper)} Q${question.q} (no printable rows)`);
        }
      }
    }
  }

  const bytes = await out.save();
  return {
    bytes,
    name: isMock ? mockTestName(index, `${match.marks} marks`) : topicalPackName(index, topicNames),
    pages: out.getPageCount(),
    skipped,
  };
}

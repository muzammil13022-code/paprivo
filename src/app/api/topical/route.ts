import type { NextRequest } from "next/server";
import catalog from "@/data/topical-catalog.json";
import {
  matchQuestions,
  mockTestName,
  topicalPackName,
  type TopicalSelection,
  type TopicalSort,
  type TopicalUnitIndex,
} from "@/lib/topical";
import { buildPack } from "@/lib/topical-pdf";

/**
 * GET /api/topical?unit=WMA11&topics=differentiation,integration&from=2023
 *                   &to=2026&sessions=June,October&ms=1
 * GET /api/topical?unit=WMA11&kind=mock&mode=papers&papers=<id>,<id>&ms=0
 * GET /api/topical?unit=WMA11&kind=mock&mode=topics&topics=…&marks=60
 *                   &qty=differentiation:3,integration/2:2
 *
 * `marks` is the paper length to fill; `qty` caps how many questions come from
 * one section or specification point (`<id>:<n>`); `questions` is the number of
 * questions to stop at; `strict=1` keeps only questions wholly inside the picks;
 * `difficulty=Easy,Hard` keeps only questions tagged with those levels;
 * `min`/`max` keep only questions worth that many marks (1-3 for recall, 6+ for
 * extended responses); `text` keeps only the questions whose wording or spec
 * code carries those words; `sort=marks-asc` (or `marks-desc`, `spec`) grades
 * the questions inside each paper; and `random=1` draws a different set per build
 * (`seed` makes the browser preview and this PDF agree).
 *
 * Builds one PDF: either every indexed past-paper question on the chosen
 * topics, or the chosen whole papers, optionally capped at a mark total and
 * optionally followed by each paper's mark scheme. The heavy lifting (fetching
 * through /api/doc, copying pages) happens here rather than in the browser,
 * where one upstream scheme could stall pdf-lib indefinitely.
 */

export const maxDuration = 60;

// Vercel caps buffered responses at 4.5 MB but not streamed ones, so the pack
// is streamed below. The paper cap keeps a build inside the 60 s function
// budget (mark schemes roughly double the downloads).
const MAX_PAPERS = 34;
const MAX_PAPERS_WITH_MS = 26;

function fail(status: number, message: string) {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const unitCode = (params.get("unit") ?? "").toUpperCase();
  const entry = catalog.units[unitCode as keyof typeof catalog.units];
  if (!entry) return fail(400, "Unknown unit");

  const mode = params.get("mode") === "papers" ? "papers" : "topics";
  const kind = params.get("kind") === "mock" ? "mock" : "topical";

  const knownTopics = new Set(entry.topics.map((t) => t.id));
  const topics = (params.get("topics") ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => knownTopics.has(t));
  // Specification points are validated against the index, which is fetched
  // below; a point id reads "<topic>/<n>".
  const wantedPoints = (params.get("points") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const paperIds = (params.get("papers") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (mode === "topics" && topics.length === 0 && wantedPoints.length === 0) {
    return fail(400, "Choose at least one section or specification point");
  }
  if (mode === "papers" && paperIds.length === 0) return fail(400, "Choose at least one paper");

  // Missing years mean the whole range: `Number(null)` would otherwise read
  // as year 0 and filter every paper out.
  const fromValue = params.get("from");
  const toValue = params.get("to");
  const fromYear = fromValue !== null && fromValue !== "" ? Number(fromValue) : 0;
  const toYear = toValue !== null && toValue !== "" ? Number(toValue) : 9999;
  const sessions = (params.get("sessions") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => ["January", "June", "October"].includes(s));
  const includeMarkSchemes = params.get("ms") === "1";
  const markTarget = Number(params.get("marks"));
  const questionTarget = Number(params.get("questions"));
  const strict = params.get("strict") === "1";
  const difficulty = (params.get("difficulty") ?? "")
    .split(",")
    .map((level) => level.trim())
    .filter((level): level is "Easy" | "Medium" | "Hard" =>
      level === "Easy" || level === "Medium" || level === "Hard",
    );
  const randomise = params.get("random") === "1";
  const seed = Number(params.get("seed"));
  const sortParam = params.get("sort");
  const sort: TopicalSort =
    sortParam === "marks-asc" || sortParam === "marks-desc" || sortParam === "spec"
      ? sortParam
      : "chronological";
  // Words to find in a question's wording or specification code; blank = all.
  const search = (params.get("text") ?? "").trim();
  // Per-question mark range; `Number(null)` reads as 0, which means "any".
  const minMarks = Number(params.get("min"));
  const maxMarks = Number(params.get("max"));

  const indexResponse = await fetch(new URL(`/topical-data/${unitCode}.json`, request.nextUrl.origin), {
    cache: "no-store",
  });
  if (!indexResponse.ok) return fail(502, "Could not read the question index");
  const index = (await indexResponse.json()) as TopicalUnitIndex;

  const knownPoints = new Set((index.points ?? []).map((p) => p.id));
  const points = wantedPoints.filter((p) => knownPoints.has(p));

  // Questions wanted from each pick; ids read "<topic>" or "<topic>/<n>".
  const quotas: Record<string, number> = {};
  for (const part of (params.get("qty") ?? "").split(",")) {
    const cut = part.lastIndexOf(":");
    if (cut <= 0) continue;
    const id = part.slice(0, cut).trim();
    const count = Number(part.slice(cut + 1));
    if (!Number.isFinite(count)) continue;
    if (!knownTopics.has(id) && !knownPoints.has(id)) continue;
    quotas[id] = Math.max(0, Math.floor(count));
  }
  if (mode === "topics" && topics.length === 0 && points.length === 0) {
    return fail(400, "Choose at least one section or specification point");
  }

  if (mode === "papers") {
    const known = new Set(index.papers.map((paper) => paper.id));
    if (paperIds.some((id) => !known.has(id))) return fail(400, "Unknown paper in that selection");
  }

  const selection: TopicalSelection = {
    topics,
    points,
    fromYear: Number.isFinite(fromYear) ? fromYear : 0,
    toYear: Number.isFinite(toYear) ? toYear : 9999,
    sessions,
    includeMarkSchemes,
    mode,
    paperIds,
    markTarget: Number.isFinite(markTarget) && markTarget > 0 ? markTarget : undefined,
    questionTarget:
      Number.isFinite(questionTarget) && questionTarget > 0 ? questionTarget : undefined,
    strict,
    difficulty,
    minMarks: Number.isFinite(minMarks) && minMarks > 0 ? minMarks : undefined,
    maxMarks: Number.isFinite(maxMarks) && maxMarks > 0 ? maxMarks : undefined,
    sort,
    search: search.length > 0 ? search : undefined,
    randomise,
    seed: Number.isFinite(seed) && seed > 0 ? seed : 0,
    quotas,
    kind,
  };
  const match = matchQuestions(index, selection);

  if (match.questionCount === 0) return fail(404, "No questions match that selection");
  const limit = includeMarkSchemes ? MAX_PAPERS_WITH_MS : MAX_PAPERS;
  if (match.papers.length > limit) {
    return fail(
      413,
      `That is ${match.papers.length} papers — narrow the selection to ${limit} or fewer${
        includeMarkSchemes ? ", or turn the mark schemes off" : ""
      }`,
    );
  }

  const topicNames = entry.topics.filter((t) => topics.includes(t.id)).map((t) => t.name);
  const pointNames = (index.points ?? []).filter((p) => points.includes(p.id)).map((p) => p.name);
  const name =
    kind === "mock"
      ? mockTestName(index, `${match.marks} marks`)
      : topicalPackName(index, [...topicNames, ...pointNames]);

  try {
    const pack = await buildPack(request.nextUrl.origin, index, selection, match, [...topicNames, ...pointNames]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(pack.bytes);
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/pdf",
        // A mock is meant to be sat, so it opens in the viewer rather than
        // landing in the downloads folder the moment the link is followed.
        "content-disposition": `${kind === "mock" ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"`,
        "cache-control": "no-store",
        "x-skipped": String(pack.skipped.length),
      },
    });
  } catch (error) {
    return fail(500, `The pack could not be built: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

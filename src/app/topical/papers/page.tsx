import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import catalog from "@/data/topical-catalog.json";
import {
  matchQuestions,
  paperLabel,
  type TopicalDifficulty,
  type TopicalQuestion,
  type TopicalSelection,
  type TopicalUnitIndex,
} from "@/lib/topical";
import { pdfHref } from "@/lib/topical-papers";

export const metadata: Metadata = {
  title: "A saved topical",
  description:
    "A topical paper built on Paprivo: every past-paper question on the topics it names, cropped from its own paper and downloadable as one PDF.",
};

const SESSIONS = ["January", "June", "October"];
const LEVELS: TopicalDifficulty[] = ["Easy", "Medium", "Hard"];

type RawParams = Record<string, string | string[] | undefined>;

/** A sentence of text for the paper's settings. */
function limits(selection: TopicalSelection): string[] {
  const parts: string[] = [];
  if (selection.questionTarget) parts.push(`${selection.questionTarget} questions`);
  if (selection.markTarget) parts.push(`${selection.markTarget} marks`);
  if (selection.difficulty?.length) parts.push(selection.difficulty.join(" and "));
  if (selection.strict) parts.push("strict mode");
  if (selection.randomise) parts.push("a random draw");
  return parts;
}

export default async function SavedTopicalPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value !== "") params.set(key, value);
  }

  const unitCode = (params.get("unit") ?? "").toUpperCase();
  const entry = catalog.units[unitCode as keyof typeof catalog.units];

  if (!entry) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-10">
        <h1 className="font-display text-2xl font-semibold tracking-tight">This link is incomplete</h1>
        <p className="text-muted">
          A saved topical link names its unit and the topics it was built from. Build a new one and
          copy its link from the result.
        </p>
        <Link href="/topical/make" className="btn-primary inline-flex h-10 items-center px-4 text-sm">
          Make a topical
        </Link>
      </div>
    );
  }

  const indexResponse = await (async () => {
    try {
      const head = await headers();
      const host = head.get("host");
      if (!host) return null;
      const proto = head.get("x-forwarded-proto") ?? "http";
      const res = await fetch(`${proto}://${host}/topical-data/${unitCode}.json`, {
        cache: "no-store",
      });
      return res.ok ? ((await res.json()) as TopicalUnitIndex) : null;
    } catch {
      return null;
    }
  })();

  const knownTopics = new Set(entry.topics.map((topic) => topic.id));
  const topics = (params.get("topics") ?? "")
    .split(",")
    .map((topic) => topic.trim())
    .filter((topic) => knownTopics.has(topic));
  const knownPoints = new Set((indexResponse?.points ?? []).map((point) => point.id));
  const points = (params.get("points") ?? "")
    .split(",")
    .map((point) => point.trim())
    .filter((point) => knownPoints.has(point));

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

  // A link need not name its years: a missing `to` must not read as year 0.
  const fromValue = params.get("from");
  const toValue = params.get("to");
  const fromYear = fromValue !== null && fromValue !== "" ? Number(fromValue) : 0;
  const toYear = toValue !== null && toValue !== "" ? Number(toValue) : 9999;
  const markTarget = Number(params.get("marks"));
  const questionTarget = Number(params.get("questions"));
  const selection: TopicalSelection = {
    topics,
    points,
    fromYear: Number.isFinite(fromYear) ? fromYear : 0,
    toYear: Number.isFinite(toYear) ? toYear : 9999,
    sessions: (params.get("sessions") ?? "")
      .split(",")
      .map((session) => session.trim())
      .filter((session) => SESSIONS.includes(session)),
    includeMarkSchemes: params.get("ms") === "1",
    markTarget: Number.isFinite(markTarget) && markTarget > 0 ? markTarget : undefined,
    questionTarget:
      Number.isFinite(questionTarget) && questionTarget > 0 ? questionTarget : undefined,
    strict: params.get("strict") === "1",
    randomise: params.get("random") === "1",
    seed: Number(params.get("seed")) || 0,
    difficulty: (params.get("difficulty") ?? "")
      .split(",")
      .map((level) => level.trim())
      .filter((level): level is TopicalDifficulty => LEVELS.includes(level as TopicalDifficulty)),
    quotas,
  };

  const match = indexResponse ? matchQuestions(indexResponse, selection) : null;
  const topicNames = entry.topics.filter((topic) => topics.includes(topic.id)).map((t) => t.name);
  const pointNames = (indexResponse?.points ?? [])
    .filter((point) => points.includes(point.id))
    .map((point) => point.name);
  const names = [...topicNames, ...pointNames];
  const settings = limits(selection);

  if (!indexResponse || !match || match.questionCount === 0) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-10">
        <h1 className="font-display text-2xl font-semibold tracking-tight">This paper is empty</h1>
        <p className="text-muted">
          The selections in this link no longer match its index — the papers or topics may have been
          rebuilt since it was made. Build it again and copy the fresh link.
        </p>
        <Link href="/topical/make" className="btn-primary inline-flex h-10 items-center px-4 text-sm">
          Make a topical
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="space-y-3">
        <p className="text-sm text-muted">
          <Link href="/topical" className="hover:underline">
            Topical practice
          </Link>{" "}
          ·{" "}
          <Link href="/topical/make" className="hover:underline">
            Make a topical
          </Link>{" "}
          · Saved paper
        </p>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.2em] text-marker">
              {indexResponse.subjectLabel} · {indexResponse.unit}
            </p>
            <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              {indexResponse.name}
            </h1>
          </div>
          <a
            href={pdfHref(params.toString())}
            className="btn-primary inline-flex h-11 items-center px-5 text-sm"
          >
            Download the PDF
          </a>
        </div>
        <p className="max-w-2xl text-muted">
          {names.length > 0 ? names.join(" · ") : "The whole unit"}
          {settings.length > 0 ? ` · ${settings.join(" · ")}` : ""}.
        </p>
      </header>

      <section className="grid gap-px border border-card-border bg-card-border sm:grid-cols-4">
        {[
          [match.questionCount, "questions"],
          [match.marks, "marks"],
          [match.papers.length, "papers"],
          [match.pageCount, "question pages"],
        ].map(([value, label]) => (
          <div key={label} className="bg-card px-5 py-4">
            <p className="font-display text-2xl leading-none tracking-tight">{value}</p>
            <p className="mt-1 text-[11px] uppercase tracking-[0.14em] text-muted">{label}</p>
          </div>
        ))}
      </section>

      <section className="bg-card border border-card-border shadow-card-sm">
        <details className="group">
          <summary className="flex cursor-pointer items-center justify-between gap-3 px-5 py-4">
            <span>
              <span className="text-sm font-medium">What&apos;s inside</span>
              <span className="ml-2 text-xs text-muted">
                {match.questionCount} questions from {match.papers.length} papers
              </span>
            </span>
            <span className="text-xs text-muted group-open:hidden">Show</span>
            <span className="hidden text-xs text-muted group-open:inline">Hide</span>
          </summary>
          <ul className="divide-y divide-card-border border-t border-card-border">
            {match.papers.map((paper) => (
              <li key={paper.paper.id} className="px-5 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium">{paperLabel(paper.paper)}</p>
                  <p className="text-[11px] uppercase tracking-[0.12em] text-muted">
                    {paper.questions.length} question{paper.questions.length === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {paper.questions.map((question: TopicalQuestion) => (
                    <span
                      key={question.q}
                      className="border border-card-border px-1.5 py-0.5 font-mono text-[11px]"
                      title={question.difficulty}
                    >
                      Q{question.q}
                      {question.marks > 0 && <span className="ml-1 text-muted">{question.marks}m</span>}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <a
          href={pdfHref(params.toString())}
          className="btn-primary inline-flex h-10 items-center px-4 text-sm"
        >
          Download the PDF
        </a>
        <Link
          href="/topical/make"
          className="inline-flex h-10 items-center border border-card-border px-4 text-sm hover:border-marker hover:text-marker"
        >
          Make your own
        </Link>
      </div>

      <p className="text-xs leading-relaxed text-muted">
        Questions reproduced from Pearson Edexcel International A Level past papers for personal
        revision; past papers and mark schemes remain the property of Pearson. Paprivo crops each
        question from its own paper, so a question page carries only that question.
      </p>
    </div>
  );
}

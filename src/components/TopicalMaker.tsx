"use client";

import { useEffect, useMemo, useState } from "react";
import {
  matchQuestions,
  paperLabel,
  topicalPackName,
  unitAvailable,
  type TopicalDifficulty,
  type TopicalMatch,
  type TopicalSelection,
  type TopicalSpecPoint,
  type TopicalSort,
  type TopicalUnitIndex,
} from "@/lib/topical";
import { docFileName, previewHref } from "@/lib/docs";
import {
  paperHref,
  readSaved,
  removeSaved,
  saveTopical,
  type SavedTopical,
} from "@/lib/topical-papers";

export interface TopicalUnitOption {
  code: string;
  name: string;
  subject: string;
  subjectLabel: string;
  papers: number;
  questions: number;
  topics: Array<{ id: string; name: string; questions: number; papers: number }>;
}

const SESSION_LABEL: Record<string, string> = {
  January: "January",
  June: "June",
  October: "October",
};

const QUESTION_PRESETS = [10, 30, 50, 100, 150, 200];

const DIFFICULTY_LEVELS: TopicalDifficulty[] = ["Easy", "Medium", "Hard"];

/** What a single question is worth; `max: 0` means that many marks and up. */
const MARK_RANGES = [
  { label: "1–3", min: 1, max: 3 },
  { label: "4–5", min: 4, max: 5 },
  { label: "6+", min: 6, max: 0 },
];

const SORT_OPTIONS: Array<{ value: TopicalSort; label: string }> = [
  { value: "chronological", label: "Paper order" },
  { value: "marks-asc", label: "Shortest first" },
  { value: "marks-desc", label: "Longest first" },
  { value: "spec", label: "Specification order" },
];

const EMPTY_MATCH: TopicalMatch = {
  papers: [],
  questionCount: 0,
  marks: 0,
  pageCount: 0,
  sharedPagePapers: 0,
};

/** A fresh draw for the random picker; 0 means "draw a new set on every build". */
function drawSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff) + 1;
}

function Stat({ value, label }: { value: string | number; label: string }) {
  return (
    <div>
      <p className="font-display text-2xl leading-none tracking-tight">{value}</p>
      <p className="mt-1 text-[11px] uppercase tracking-[0.14em] text-muted">{label}</p>
    </div>
  );
}

export function TopicalMaker({ units }: { units: TopicalUnitOption[] }) {
  const subjects = useMemo(() => {
    const seen: Array<{ key: string; label: string }> = [];
    for (const unit of units) {
      if (!seen.some((s) => s.key === unit.subject)) {
        seen.push({ key: unit.subject, label: unit.subjectLabel });
      }
    }
    return seen;
  }, [units]);

  const [subject, setSubject] = useState(subjects[0]?.key ?? "mathematics");
  const subjectUnits = units.filter((u) => u.subject === subject);
  const [unitCode, setUnitCode] = useState(subjectUnits[0]?.code ?? units[0]?.code ?? "");
  const unit = units.find((u) => u.code === unitCode) ?? subjectUnits[0] ?? units[0];

  const [index, setIndex] = useState<TopicalUnitIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [topics, setTopics] = useState<string[]>([]);
  // Single specification lines, on top of whole sections; ids read "<topic>/<n>".
  const [points, setPoints] = useState<string[]>([]);
  // Questions wanted from each picked section/point; absent means all of them.
  const [quotas, setQuotas] = useState<Record<string, number>>({});
  // 0 keeps every matching question; anything else is the paper length to fill.
  const [markTarget, setMarkTarget] = useState(0);
  // 30 questions by default, matching the paper length BestGradez opens with.
  const [questionTarget, setQuestionTarget] = useState(30);
  // Strict mode drops questions that lean on sections you did not pick.
  const [strict, setStrict] = useState(false);
  // A different question set on every build, seeded so preview and PDF agree.
  const [randomise, setRandomise] = useState(false);
  const [seed, setSeed] = useState(1);
  // All three levels is "Select all"; one level narrows the pack to it.
  const [difficulty, setDifficulty] = useState<TopicalDifficulty[]>(DIFFICULTY_LEVELS);
  // 0 on either side means no limit; the pair filters by a question's marks.
  const [minMarks, setMinMarks] = useState(0);
  const [maxMarks, setMaxMarks] = useState(0);
  // Papers stay newest first; this only reorders the questions inside one.
  const [sort, setSort] = useState<TopicalSort>("chronological");
  // Words to find in a question's wording or spec code; blank keeps them all.
  const [textQuery, setTextQuery] = useState("");

  // My papers: this device's saved selections, read after mount so the
  // server-rendered markup matches the first client render.
  const [saved, setSaved] = useState<SavedTopical[]>([]);
  useEffect(() => {
    void (async () => {
      await Promise.resolve();
      setSaved(readSaved());
    })();
  }, []);
  const [openTopics, setOpenTopics] = useState<string[]>([]);
  const [topicQuery, setTopicQuery] = useState("");
  const [fromYear, setFromYear] = useState(0);
  const [toYear, setToYear] = useState(0);
  const [sessions, setSessions] = useState<string[]>([]);
  const [includeMarkSchemes, setIncludeMarkSchemes] = useState(true);
  const [showQuestions, setShowQuestions] = useState(false);

  const [building, setBuilding] = useState(false);
  const [built, setBuilt] = useState<{
    name: string;
    mb: number;
    params: string;
    skipped: number;
  } | null>(null);
  const [buildError, setBuildError] = useState<string | null>(null);

  // Switching subject lands on that subject's unit that is ready.
  function pickSubject(key: string) {
    setSubject(key);
    const inSubject = units.filter((u) => u.subject === key);
    const first = inSubject.find((u) => unitAvailable(u.subject, u.code)) ?? inSubject[0];
    if (first) setUnitCode(first.code);
  }

  useEffect(() => {
    if (!unit) return;
    let cancelled = false;
    setIndex(null);
    setLoadError(null);
    setTopics([]);
    setPoints([]);
    setQuotas({});
    setOpenTopics([]);
    setBuilt(null);
    setBuildError(null);

    // No-store: the index is rebuilt with the papers, and a cached copy would
    // hide newly added specification points from this page.
    fetch(`/topical-data/${unit.code}.json`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<TopicalUnitIndex>;
      })
      .then((data) => {
        if (cancelled) return;
        setIndex(data);
        const years = data.papers.map((p) => p.year);
        const min = Math.min(...years);
        const max = Math.max(...years);
        setFromYear(min);
        setToYear(max);
        setSessions([...new Set(data.papers.map((p) => p.session))]);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not load this unit");
      });

    return () => {
      cancelled = true;
    };
  }, [unit?.code]);

  const years = useMemo(() => {
    if (!index) return [] as number[];
    return [...new Set(index.papers.map((p) => p.year))].sort((a, b) => b - a);
  }, [index]);

  const availableSessions = useMemo(() => {
    if (!index) return [] as string[];
    const order = ["January", "June", "October"];
    return [...new Set(index.papers.map((p) => p.session))].sort(
      (a, b) => order.indexOf(a) - order.indexOf(b),
    );
  }, [index]);

  const selection = useMemo<TopicalSelection>(
    () => ({
      topics,
      search: textQuery.trim() || undefined,
      points,
      fromYear,
      toYear,
      sessions,
      includeMarkSchemes,
      quotas,
      markTarget,
      questionTarget,
      strict,
      difficulty,
      minMarks,
      maxMarks,
      sort,
      randomise,
      seed,
    }),
    [
      topics,
      points,
      fromYear,
      toYear,
      sessions,
      includeMarkSchemes,
      quotas,
      markTarget,
      questionTarget,
      strict,
      difficulty,
      minMarks,
      maxMarks,
      sort,
      randomise,
      seed,
      textQuery,
    ],
  );

  // Only the sciences carry question wording (the maths index has none), so the
  // word filter appears only where it can actually narrow the pack.
  const hasQuestionText = useMemo(
    () => index?.papers.some((paper) => paper.questions.some((q) => q.text)) ?? false,
    [index],
  );

  const match = useMemo(
    () => (index ? matchQuestions(index, selection) : EMPTY_MATCH),
    [index, selection],
  );
  // The same picks without the mark cap, so the copy can tell a mark limit
  // that trimmed the pack from picks that had no more questions to give.
  const uncappedMatch = useMemo(
    () =>
      index && markTarget > 0
        ? matchQuestions(index, { ...selection, markTarget: 0 })
        : match,
    [index, selection, markTarget, match],
  );

  const selectedTopicNames = (unit?.topics ?? [])
    .filter((t) => topics.includes(t.id))
    .map((t) => t.name);
  const selectedPointNames = (index?.points ?? [])
    .filter((p) => points.includes(p.id))
    .map((p) => p.name);

  const pointsByTopic = useMemo(() => {
    const map = new Map<string, TopicalSpecPoint[]>();
    for (const point of index?.points ?? []) {
      const list = map.get(point.topic) ?? [];
      list.push(point);
      map.set(point.topic, list);
    }
    return map;
  }, [index]);
  const pointCount = index?.points?.length ?? 0;

  const filteredTopics = (unit?.topics ?? []).filter((t) =>
    topicQuery.trim() === ""
      ? true
      : `${t.name} ${t.id} ${(pointsByTopic.get(t.id) ?? [])
          .map((point) => point.name)
          .join(" ")}`
          .toLowerCase()
          .includes(topicQuery.trim().toLowerCase()),
  );

  function toggleTopic(topicId: string) {
    const wasOn = topics.includes(topicId);
    setTopics((current) =>
      current.includes(topicId) ? current.filter((t) => t !== topicId) : [...current, topicId],
    );
    // A whole section covers its points, so picking one drops its point picks.
    setPoints((current) => current.filter((p) => !p.startsWith(`${topicId}/`)));
    if (wasOn) return;
    // Turning a section on also opens it, so its lines can be seen and narrowed.
    setOpenTopics((current) => (current.includes(topicId) ? current : [...current, topicId]));
  }

  function togglePoint(topicId: string, pointId: string) {
    setPoints((current) =>
      current.includes(pointId) ? current.filter((p) => p !== pointId) : [...current, pointId],
    );
    // A single point is narrower than its section: the two never both apply.
    setTopics((current) => current.filter((t) => t !== topicId));
  }

  // An empty box means "all"; clearing it drops the cap for that row.
  function setQuota(id: string, raw: string) {
    const count = Number(raw);
    setQuotas((current) => {
      const next = { ...current };
      if (raw.trim() === "" || !Number.isFinite(count) || count <= 0) delete next[id];
      else next[id] = Math.floor(count);
      return next;
    });
  }

  const pickCount = topics.length + points.length;
  const ready = Boolean(index && pickCount > 0 && match.questionCount > 0 && !building);
  const estimatedMb = Math.max(
    1,
    Math.round((match.pageCount * 0.15 + (includeMarkSchemes ? match.papers.length * 0.6 : 0)) * 10) / 10,
  );

  async function handleBuild() {
    if (!index) return;
    setBuilding(true);
    setBuildError(null);
    setBuilt(null);
    try {
      const params = new URLSearchParams({
        unit: index.unit,
        topics: topics.join(","),
        from: String(fromYear),
        to: String(toYear),
        sessions: sessions.join(","),
        ms: includeMarkSchemes ? "1" : "0",
      });
      if (points.length > 0) params.set("points", points.join(","));
      if (markTarget > 0) params.set("marks", String(markTarget));
      if (questionTarget > 0) params.set("questions", String(questionTarget));
      if (strict) params.set("strict", "1");
      if (difficulty.length < 3) params.set("difficulty", difficulty.join(","));
      if (minMarks > 0) params.set("min", String(minMarks));
      if (maxMarks > 0) params.set("max", String(maxMarks));
      if (textQuery.trim().length > 0) params.set("text", textQuery.trim());
      if (sort !== "chronological") params.set("sort", sort);
      if (randomise) {
        params.set("random", "1");
        params.set("seed", String(seed));
      }
      // Only picks that are actually selected carry a count.
      const qty = Object.entries(quotas).filter(
        ([id]) => topics.includes(id) || points.includes(id),
      );
      if (qty.length > 0) params.set("qty", qty.map(([id, n]) => `${id}:${n}`).join(","));
      const res = await fetch(`/api/topical?${params.toString()}`);
      if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
      const skipped = Number(res.headers.get("x-skipped") ?? 0);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const name = topicalPackName(index, [...selectedTopicNames, ...selectedPointNames]);
      const query = params.toString();
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setBuilt({
        name,
        mb: Math.round((blob.size / 1_048_576) * 10) / 10,
        params: query,
        skipped: Number.isFinite(skipped) ? skipped : 0,
      });
      setSaved(
        saveTopical({
          params: query,
          title: name.replace(/\.pdf$/i, ""),
          questions: match.questionCount,
          marks: match.marks,
          papers: match.papers.length,
          unit: index.unit,
          unitName: index.name,
          subjectLabel: index.subjectLabel,
        }),
      );
    } catch (error) {
      setBuildError(error instanceof Error ? error.message : "The pack could not be built");
    } finally {
      setBuilding(false);
    }
  }

  return (
    <div className="space-y-8">
      <section aria-label="Choose a unit" className="space-y-4">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Subject">
          {subjects.map((s) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={subject === s.key}
              onClick={() => pickSubject(s.key)}
              className={`border px-3 py-1.5 text-sm transition-colors ${
                subject === s.key
                  ? "border-marker bg-marker text-paper"
                  : "border-white/15 text-chalk hover:border-white/35"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="grid gap-px border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-3">
          {subjectUnits.map((u) => {
            // The index is finished for one unit per subject; the rest are
            // shown so the plan is visible, but cannot be picked yet.
            const available = unitAvailable(u.subject, u.code);
            const active = unitCode === u.code;
            return (
              <button
                key={u.code}
                type="button"
                onClick={() => setUnitCode(u.code)}
                aria-pressed={active}
                aria-disabled={!available}
                disabled={!available}
                className={`bg-background-soft px-4 py-3 text-left transition-colors ${
                  !available
                    ? "cursor-not-allowed opacity-55"
                    : active
                      ? "text-chalk"
                      : "text-muted hover:text-chalk"
                }`}
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium">{u.name}</span>
                  <span className="font-mono text-[11px] text-muted">{u.code}</span>
                </span>
                <span className="mt-1 flex items-center gap-2 text-[11px] uppercase tracking-[0.12em]">
                  {active && available && <span className="h-0.5 w-4 bg-marker" aria-hidden />}
                  {available
                    ? `${u.papers} papers · ${u.questions} questions`
                    : "More will be added soon"}
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted">
          Unit 1 of every subject is ready. The other units are being indexed — more will be added
          soon.
        </p>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_336px] lg:items-start">
        <div className="space-y-6">
          <section className="bg-card border border-card-border shadow-card-sm">
            <header className="flex flex-wrap items-end justify-between gap-3 border-b border-card-border px-5 py-4">
              <div>
                <p className="text-[11px] uppercase tracking-[0.18em] text-marker">Step 1</p>
                <h2 className="font-display text-xl font-semibold tracking-tight">Pick your topics</h2>
                <p className="mt-1 text-xs text-muted">
                  {(unit?.topics ?? []).length} sections · {pointCount} specification points ·{" "}
                  {pickCount} selected
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  className="underline underline-offset-4 decoration-card-border-strong hover:decoration-marker"
                  onClick={() => {
                    setTopics((unit?.topics ?? []).filter((t) => t.questions > 0).map((t) => t.id));
                    setPoints([]);
                  }}
                >
                  Select all
                </button>
                <span className="text-card-border-strong">/</span>
                <button
                  type="button"
                  className="underline underline-offset-4 decoration-card-border-strong hover:decoration-marker"
                  onClick={() => {
                    setTopics([]);
                    setPoints([]);
                  }}
                >
                  Clear
                </button>
              </div>
            </header>

            <div className="px-5 py-4">
              <p className="mb-3 text-xs text-muted">
                Tick a section to take all of it, or open the <span aria-hidden>▶</span> arrow on a row to
                take one specification line at a time. A picked row takes everything — type a number in its
                <span className="font-mono text-[10px] uppercase tracking-[0.1em]"> want </span>box to take only
                that many questions.
              </p>

              <label className="sr-only" htmlFor="topic-filter">
                Filter topics
              </label>
              <input
                id="topic-filter"
                value={topicQuery}
                onChange={(e) => setTopicQuery(e.target.value)}
                placeholder="Filter topics — differentiation, buffers, immunity…"
                className="mb-4 w-full border border-card-border bg-white/60 px-3 py-2 text-sm outline-none focus:border-marker"
              />

              {loadError && (
                <p className="py-6 text-sm">
                  This unit&apos;s index could not be loaded ({loadError}). Try another unit.
                </p>
              )}

              {!index && !loadError && (
                <div className="grid gap-px bg-card-border sm:grid-cols-2">
                  {[...Array(6)].map((_, i) => (
                    <div key={i} className="h-12 animate-pulse bg-white/50" />
                  ))}
                </div>
              )}

              {index && (
                <ul className="grid gap-px bg-card-border sm:grid-cols-2">
                  {filteredTopics.map((topic) => {
                    const checked = topics.includes(topic.id);
                    const sectionPoints = pointsByTopic.get(topic.id) ?? [];
                    const open = openTopics.includes(topic.id);
                    const picked = sectionPoints.filter((point) => points.includes(point.id)).length;
                    return (
                      <li key={topic.id} className="bg-card">
                        <div className={`flex items-stretch ${checked ? "bg-marker/5" : ""}`}>
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            onClick={() => toggleTopic(topic.id)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-white/60"
                          >
                            <span className="flex items-start gap-2.5">
                              <span
                                aria-hidden
                                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border ${
                                  checked ? "border-marker bg-marker text-paper" : "border-card-border-strong bg-white/70"
                                }`}
                              >
                                {checked && (
                                  <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none" stroke="currentColor" strokeWidth="2">
                                    <path d="m2 6.5 2.5 2.5L10 3" />
                                  </svg>
                                )}
                              </span>
                              <span className="text-sm leading-snug">{topic.name}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-muted">[{topic.questions}]</span>
                          </button>
                          {checked && (
                            <span className="flex w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 border-l border-card-border bg-white/40">
                              <span className="text-[8px] uppercase tracking-[0.1em] text-muted">want</span>
                              <input
                                type="number"
                                min={1}
                                max={topic.questions}
                                value={quotas[topic.id] ?? ""}
                                placeholder="all"
                                aria-label={`How many questions from ${topic.name}`}
                                onChange={(e) => setQuota(topic.id, e.target.value)}
                                className="w-9 border border-card-border bg-white/80 px-1 py-0.5 text-center font-mono text-[11px] outline-none focus:border-marker"
                              />
                            </span>
                          )}
                          {sectionPoints.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setOpenTopics((current) =>
                                  current.includes(topic.id)
                                    ? current.filter((t) => t !== topic.id)
                                    : [...current, topic.id],
                                )
                              }
                              aria-expanded={open}
                              aria-label={`${open ? "Hide" : "Show"} the ${sectionPoints.length} specification points in ${topic.name}`}
                              className="flex w-9 shrink-0 flex-col items-center justify-center gap-1 border-l border-card-border text-[9px] text-muted hover:text-marker"
                            >
                              <span aria-hidden className={`transition-transform ${open ? "rotate-90" : ""}`}>
                                ▶
                              </span>
                              <span className={`font-mono text-[10px] ${picked > 0 ? "text-marker" : ""}`}>
                                {picked > 0 ? picked : sectionPoints.length}
                              </span>
                            </button>
                          )}
                        </div>
                        {open && sectionPoints.length > 0 && (
                          <ul className="border-t border-card-border bg-white/35">
                            {sectionPoints.map((point, pointIndex) => {
                              const on = points.includes(point.id);
                              return (
                                <li key={point.id} className="flex items-stretch">
                                  <button
                                    type="button"
                                    role="checkbox"
                                    aria-checked={on}
                                    onClick={() => togglePoint(topic.id, point.id)}
                                    className={`flex min-w-0 flex-1 items-start justify-between gap-2 py-1.5 pl-3 pr-2 text-left text-[12px] leading-snug transition-colors ${
                                      on ? "bg-marker/10" : "hover:bg-white/70"
                                    }`}
                                  >
                                    <span className="flex items-start gap-2">
                                      <span
                                        aria-hidden
                                        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${
                                          on
                                            ? "border-marker bg-marker text-paper"
                                            : "border-card-border-strong bg-white/70"
                                        }`}
                                      >
                                        {on && (
                                          <svg
                                            viewBox="0 0 12 12"
                                            className="h-2 w-2"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                          >
                                            <path d="m2 6.5 2.5 2.5L10 3" />
                                          </svg>
                                        )}
                                      </span>
                                      <span>
                                        <span className="mr-1.5 font-mono text-[10px] text-muted">
                                          {pointIndex + 1}
                                        </span>
                                        {point.name}
                                      </span>
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] text-muted">
                                      {point.questions} Q
                                    </span>
                                  </button>
                                  {on && (
                                    <span className="flex w-[48px] shrink-0 items-center border-l border-card-border bg-white/40 px-1">
                                      <input
                                        type="number"
                                        min={1}
                                        max={point.questions}
                                        value={quotas[point.id] ?? ""}
                                        placeholder="all"
                                        aria-label={`How many questions from ${point.name}`}
                                        onChange={(e) => setQuota(point.id, e.target.value)}
                                        className="w-full border border-card-border bg-white/80 px-1 py-0.5 text-center font-mono text-[10px] outline-none focus:border-marker"
                                      />
                                    </span>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {index && filteredTopics.length === 0 && (
                <p className="py-6 text-sm text-muted">No topic matches “{topicQuery}”.</p>
              )}
            </div>
          </section>

          <section className="bg-card border border-card-border shadow-card-sm">
            <header className="border-b border-card-border px-5 py-4">
              <p className="text-[11px] uppercase tracking-[0.18em] text-marker">Step 2</p>
              <h2 className="font-display text-xl font-semibold tracking-tight">Paper length</h2>
            </header>
            <div className="space-y-3 border-b border-card-border px-5 py-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label
                    htmlFor="topical-marks"
                    className="mb-2 block text-[11px] uppercase tracking-[0.14em] text-muted"
                  >
                    Target marks
                  </label>
                  <input
                    id="topical-marks"
                    type="number"
                    min={0}
                    max={300}
                    step={5}
                    value={markTarget}
                    onChange={(e) =>
                      setMarkTarget(Math.max(0, Math.min(300, Number(e.target.value) || 0)))
                    }
                    className="w-24 border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {[40, 60, 75, 100].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={markTarget === preset}
                      onClick={() => setMarkTarget(preset)}
                      className={`border px-2.5 py-1 text-xs ${
                        markTarget === preset
                          ? "border-marker bg-marker/10 text-ink"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-pressed={markTarget === 0}
                    onClick={() => setMarkTarget(0)}
                    className={`border px-2.5 py-1 text-xs ${
                      markTarget === 0
                        ? "border-marker bg-marker/10 text-ink"
                        : "border-card-border text-muted"
                    }`}
                  >
                    Everything
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted">
                {markTarget > 0
                  ? `Marks are spread evenly over your picks, newest papers first, so no one section fills the paper — ${match.marks} of ${markTarget} taken${
                      match.marks < markTarget ? "; nothing smaller fits the rest" : ""
                    }.`
                  : "Set a mark total to cut the pack down to exam length. 0 keeps every matching question."}
              </p>
            </div>
            <div className="space-y-3 border-t border-card-border px-5 py-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label
                    htmlFor="topical-count"
                    className="mb-2 block text-[11px] uppercase tracking-[0.14em] text-muted"
                  >
                    Total questions
                  </label>
                  <input
                    id="topical-count"
                    type="number"
                    min={10}
                    max={200}
                    step={10}
                    value={questionTarget}
                    onChange={(e) =>
                      setQuestionTarget(Math.max(10, Math.min(200, Number(e.target.value) || 10)))
                    }
                    className="w-24 border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {QUESTION_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={questionTarget === preset}
                      onClick={() => setQuestionTarget(preset)}
                      className={`border px-2.5 py-1 text-xs ${
                        questionTarget === preset
                          ? "border-marker bg-marker/10 text-ink"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {preset}
                    </button>
                  ))}

                </div>
              </div>
              <p className="text-xs text-muted">
                {questionTarget > 0
                  ? `The pack stops at ${match.questionCount} of ${questionTarget} questions, spread over your picks so no one section fills it.${
                      match.questionCount >= questionTarget
                        ? ""
                        : uncappedMatch.questionCount > match.questionCount
                          ? ` The ${markTarget}-mark limit trimmed it to ${match.marks} marks.`
                          : " That is every question your filters leave."
                    }`
                  : "All matching questions, however many that is. Pick a total to build an exam-length paper."}
              </p>
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={strict}
                  onChange={(e) => setStrict(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--marker)]"
                />
                <span>
                  <span className="text-sm font-medium">Strict mode</span>
                  <span className="mt-0.5 block text-xs text-muted">
                    Only questions entirely on the sections and points you picked — nothing borrowed
                    from a neighbouring topic. Leaves fewer, more relevant questions.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={randomise}
                  onChange={(e) => {
                    setRandomise(e.target.checked);
                    if (e.target.checked) setSeed(drawSeed());
                  }}
                  className="mt-0.5 h-4 w-4 accent-[var(--marker)]"
                />
                <span>
                  <span className="text-sm font-medium">Randomise the questions</span>
                  <span className="mt-0.5 block text-xs text-muted">
                    Draw a different set instead of the newest questions every time, so you cannot
                    learn the answers by their order.
                  </span>
                </span>
              </label>
              {randomise && (
                <button
                  type="button"
                  onClick={() => setSeed(drawSeed())}
                  className="border border-card-border px-2.5 py-1 text-xs text-muted hover:border-marker hover:text-marker"
                >
                  Draw a new set
                </button>
              )}
            </div>
            <div className="space-y-2 border-t border-card-border px-5 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-[11px] uppercase tracking-[0.14em] text-muted">Difficulty</p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    aria-pressed={difficulty.length === 3}
                    onClick={() => setDifficulty(DIFFICULTY_LEVELS)}
                    className={`border px-2.5 py-1 text-xs ${
                      difficulty.length === 3
                        ? "border-marker bg-marker/10 text-ink"
                        : "border-card-border text-muted"
                    }`}
                  >
                    Select all
                  </button>
                  {DIFFICULTY_LEVELS.map((level) => (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={difficulty.length === 1 && difficulty[0] === level}
                      onClick={() => setDifficulty([level])}
                      className={`border px-2.5 py-1 text-xs ${
                        difficulty.length === 1 && difficulty[0] === level
                          ? "border-marker bg-marker/10 text-ink"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {level}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-xs text-muted">
                {difficulty.length < 3
                  ? `Only the ${match.questionCount} questions Paprivo tags as ${difficulty.join(" or ")} on your picks — the tag is read from each question's marks and its place in the paper, nudged by its command words, so treat it as a guide.`
                  : "Every difficulty. Pick one level to build a paper of just those questions — Paprivo reads each question's marks, its place in the paper and its command words, not a Pearson rating."}
              </p>
            </div>
            {hasQuestionText && (
            <div className="space-y-2 border-t border-card-border px-5 py-4">
              <label
                htmlFor="question-text"
                className="block text-[11px] uppercase tracking-[0.14em] text-muted"
              >
                Words in the question
              </label>
              <input
                id="question-text"
                type="search"
                value={textQuery}
                placeholder="e.g. Stokes, terminal velocity, 1.3"
                onChange={(e) => setTextQuery(e.target.value)}
                className="w-full border border-card-border bg-white/70 px-2 py-1.5 text-sm"
              />
              <p className="text-xs text-muted">
                {textQuery.trim().length > 0
                  ? `Only the questions on your picks whose wording or specification code carries "${textQuery.trim()}" — every word you type has to appear, in any order.`
                  : "Searches each question's own wording and specification point, so a pack can follow one idea across the syllabus instead of a whole section. Blank takes them all."}
              </p>
            </div>
            )}
            <div className="space-y-3 border-t border-card-border px-5 py-4">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <p className="mb-2 text-[11px] uppercase tracking-[0.14em] text-muted">
                    Question marks
                  </p>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={25}
                      value={minMarks || ""}
                      placeholder="any"
                      aria-label="Fewest marks a question can be worth"
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setMinMarks(next > 0 ? Math.min(25, Math.floor(next)) : 0);
                      }}
                      className="w-16 border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                    />
                    <span className="text-xs text-muted">to</span>
                    <input
                      type="number"
                      min={1}
                      max={25}
                      value={maxMarks || ""}
                      placeholder="any"
                      aria-label="Most marks a question can be worth"
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setMaxMarks(next > 0 ? Math.min(25, Math.floor(next)) : 0);
                      }}
                      className="w-16 border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {MARK_RANGES.map((range) => {
                    const on = minMarks === range.min && maxMarks === range.max;
                    return (
                      <button
                        key={range.label}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setMinMarks(range.min);
                          setMaxMarks(range.max);
                        }}
                        className={`border px-2.5 py-1 text-xs ${
                          on ? "border-marker bg-marker/10 text-ink" : "border-card-border text-muted"
                        }`}
                      >
                        {range.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={minMarks === 0 && maxMarks === 0}
                    onClick={() => {
                      setMinMarks(0);
                      setMaxMarks(0);
                    }}
                    className={`border px-2.5 py-1 text-xs ${
                      minMarks === 0 && maxMarks === 0
                        ? "border-marker bg-marker/10 text-ink"
                        : "border-card-border text-muted"
                    }`}
                  >
                    Any
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted">
                {minMarks > 0 || maxMarks > 0
                  ? `Only the ${match.questionCount} questions on your picks worth ${
                      minMarks > 0 && maxMarks > 0
                        ? `${minMarks}–${maxMarks}`
                        : minMarks > 0
                          ? `${minMarks} or more`
                          : `up to ${maxMarks}`
                    } marks.`
                  : "Filter by what a question is worth — 1–3 marks for quick recall, 6+ for the extended responses. Any mark is taken by default."}
              </p>
            </div>
            <div className="space-y-2 border-t border-card-border px-5 py-4">
              <p className="text-[11px] uppercase tracking-[0.14em] text-muted">
                Order in the pack
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SORT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={sort === option.value}
                    onClick={() => setSort(option.value)}
                    className={`border px-2.5 py-1 text-xs ${
                      sort === option.value
                        ? "border-marker bg-marker/10 text-ink"
                        : "border-card-border text-muted"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted">
                Papers stay newest first; this only orders the questions inside each one — by what
                they are worth, or by specification point when you revise in syllabus order.
              </p>
            </div>
            <div className="grid gap-5 px-5 py-4 sm:grid-cols-2">
              <div>
                <p className="mb-2 text-[11px] uppercase tracking-[0.14em] text-muted">Years</p>
                <div className="flex items-center gap-2">
                  <label className="sr-only" htmlFor="from-year">
                    From year
                  </label>
                  <select
                    id="from-year"
                    value={fromYear || ""}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      setFromYear(value);
                      if (value > toYear) setToYear(value);
                    }}
                    className="w-full border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                  >
                    {years.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                  <span className="text-muted">to</span>
                  <label className="sr-only" htmlFor="to-year">
                    To year
                  </label>
                  <select
                    id="to-year"
                    value={toYear || ""}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      setToYear(value);
                      if (value < fromYear) setFromYear(value);
                    }}
                    className="w-full border border-card-border bg-white/70 px-2 py-1.5 text-sm"
                  >
                    {years.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <p className="mb-2 text-[11px] uppercase tracking-[0.14em] text-muted">Sessions</p>
                <div className="flex flex-wrap gap-1.5">
                  {availableSessions.map((s) => {
                    const on = sessions.includes(s);
                    return (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setSessions((current) =>
                            current.includes(s) ? current.filter((x) => x !== s) : [...current, s],
                          )
                        }
                        className={`border px-2.5 py-1 text-xs ${
                          on ? "border-marker bg-marker/10 text-ink" : "border-card-border text-muted"
                        }`}
                      >
                        {SESSION_LABEL[s] ?? s}
                      </button>
                    );
                  })}
                  {sessions.length === 0 && <p className="text-xs text-muted">Select at least one session.</p>}
                </div>
              </div>
            </div>

            <label className="flex items-start gap-3 border-t border-card-border px-5 py-4">
              <input
                type="checkbox"
                checked={includeMarkSchemes}
                onChange={(e) => setIncludeMarkSchemes(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--marker)]"
              />
              <span>
                <span className="text-sm font-medium">Add the mark schemes</span>
                <span className="mt-0.5 block text-xs text-muted">
                  Appends the complete mark scheme for every paper in the pack — bigger file, everything
                  checkable.
                </span>
              </span>
            </label>
          </section>

          {match.questionCount > 0 && (
            <section className="bg-card border border-card-border shadow-card-sm">
              <button
                type="button"
                onClick={() => setShowQuestions((v) => !v)}
                aria-expanded={showQuestions}
                className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left"
              >
                <span>
                  <span className="text-sm font-medium">What&apos;s inside</span>
                  <span className="ml-2 text-xs text-muted">
                    {match.questionCount} questions from {match.papers.length} papers
                  </span>
                </span>
                <span className="text-xs text-muted">{showQuestions ? "Hide" : "Show"}</span>
              </button>
              {showQuestions && (
                <ul className="divide-y divide-card-border border-t border-card-border">
                  {match.papers.map((entry) => (
                    <li key={entry.paper.id} className="px-5 py-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-sm font-medium">{paperLabel(entry.paper)}</p>
                        <p className="text-[11px] uppercase tracking-[0.12em] text-muted">
                          {entry.questions.length} question{entry.questions.length === 1 ? "" : "s"}
                        </p>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {entry.questions.map((q) => (
                          <a
                            key={q.q}
                            href={previewHref(entry.paper.qp, {
                              page: q.from,
                              name: docFileName({
                                subjectLabel: unit?.subjectLabel ?? "",
                                unitCode: entry.paper.id.split("|")[0],
                                unitName: unit?.name,
                                session: entry.paper.session,
                                year: entry.paper.year,
                                variant: entry.paper.variant,
                                kind: "qp",
                              }),
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="border border-card-border px-1.5 py-0.5 font-mono text-[11px] hover:border-marker hover:text-marker"
                            title={`Open page ${q.from}`}
                          >
                            Q{q.q}
                            {q.marks > 0 && <span className="ml-1 text-muted">{q.marks}m</span>}
                          </a>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>

        <aside className="bg-card border border-card-border shadow-card-md lg:sticky lg:top-8">
          <div className="border-b-2 border-marker px-5 py-4">
            <p className="text-[11px] uppercase tracking-[0.18em] text-marker">Your topical</p>
            <h2 className="mt-1 font-display text-lg font-semibold leading-tight tracking-tight">
              {unit?.name ?? "Choose a unit"}
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-muted">{unit?.code}</p>
          </div>

          <div className="grid grid-cols-2 gap-4 px-5 py-4">
            <Stat value={match.questionCount} label="questions" />
            <Stat value={match.marks} label="marks" />
            <Stat value={match.papers.length} label="papers" />
            <Stat value={match.pageCount} label="pages" />
          </div>

          <div className="border-t border-card-border px-5 py-4">
            <p className="text-[11px] uppercase tracking-[0.14em] text-muted">
              Selected sections and points
            </p>
            {selectedTopicNames.length + selectedPointNames.length === 0 ? (
              <p className="mt-1.5 text-sm text-muted">None yet — pick at least one.</p>
            ) : (
              <p className="mt-1.5 text-sm leading-snug">
                {[...selectedTopicNames, ...selectedPointNames].join(" · ")}
              </p>
            )}
            <p className="mt-3 text-xs text-muted">
              {[
                questionTarget > 0
                  ? `${match.questionCount} of ${questionTarget} questions`
                  : markTarget === 0
                    ? "every matching question"
                    : null,
                markTarget > 0 ? `${match.marks} of ${markTarget} target marks` : null,
                minMarks > 0 || maxMarks > 0
                  ? `${minMarks > 0 ? minMarks : 1}–${maxMarks > 0 ? maxMarks : "∞"} mark questions`
                  : null,
                textQuery.trim().length > 0 ? `"${textQuery.trim()}" in the question` : null,
                sort === "marks-asc"
                  ? "shortest first"
                  : sort === "marks-desc"
                    ? "longest first"
                    : sort === "spec"
                      ? "specification order"
                      : null,
                difficulty.length < 3 ? `${difficulty.join(" + ")} only` : null,
                strict ? "strict mode" : null,
                randomise ? "random set" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="mt-1 text-xs text-muted">
              {fromYear || "—"}–{toYear || "—"} · {sessions.length ? sessions.join(", ") : "no sessions"} ·{" "}
              {includeMarkSchemes ? "with mark schemes" : "questions only"}
            </p>
          </div>

          <div className="space-y-3 border-t border-card-border px-5 py-4">
            <button
              type="button"
              onClick={handleBuild}
              disabled={!ready}
              className="btn-primary h-11 w-full px-4 text-sm disabled:cursor-not-allowed disabled:opacity-45"
            >
              {building ? "Building…" : "Build the PDF"}
            </button>
            {!building && (
              <p className="text-center text-[11px] text-muted">
                {match.questionCount > 0
                  ? `About ${estimatedMb} MB · PDF built for you`
                  : pickCount > 0
                    ? "No questions match these filters — loosen them to build."
                    : "Pick topics to see the pack size"}
              </p>
            )}

            {building && (
              <div>
                <div className="h-1 w-full overflow-hidden bg-card-border">
                  <div className="h-1 w-1/3 animate-pulse bg-marker" />
                </div>
                <p className="mt-1.5 text-[11px] text-muted">
                  Fetching the papers and stitching the pack — usually a few seconds per paper.
                </p>
              </div>
            )}

            {built && (
              <div className="border border-card-border bg-white/60 px-3 py-2.5">
                <p className="text-xs font-medium">Your PDF ({built.mb} MB)</p>
                <p className="mt-0.5 break-words text-[11px] text-muted">{built.name}</p>
                {built.skipped > 0 && (
                  <p className="mt-1 text-[11px] text-marker">
                    {built.skipped} question{built.skipped === 1 ? "" : "s"} could not be isolated
                    exactly and {built.skipped === 1 ? "was" : "were"} left out.
                  </p>
                )}
                <a
                  href={paperHref(built.params)}
                  className="mt-1.5 inline-block text-[11px] underline underline-offset-4 decoration-card-border-strong hover:decoration-marker"
                >
                  View and share this paper →
                </a>
              </div>
            )}
            {buildError && (
              <p className="border border-marker/40 bg-marker/5 px-3 py-2 text-[11px] text-marker">
                {buildError}
              </p>
            )}
          </div>

          {saved.length > 0 && (
            <div className="border-t border-card-border px-5 py-4">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[11px] uppercase tracking-[0.14em] text-muted">My papers</p>
                <p className="text-[10px] text-muted">saved in this browser</p>
              </div>
              <ul className="mt-2 divide-y divide-card-border">
                {saved.slice(0, 4).map((paper) => (
                  <li key={paper.id} className="py-2">
                    <a
                      href={paperHref(paper.params)}
                      className="text-xs font-medium leading-snug hover:text-marker"
                    >
                      {paper.title}
                    </a>
                    <div className="mt-0.5 flex items-baseline justify-between gap-2">
                      <p className="font-mono text-[10px] text-muted">
                        {paper.questions} Q · {paper.marks} marks · {paper.papers} papers
                      </p>
                      <button
                        type="button"
                        onClick={() => setSaved(removeSaved(paper.id))}
                        className="text-[10px] text-muted underline underline-offset-4 hover:text-marker"
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {saved.length > 4 && (
                <p className="mt-1 text-[10px] text-muted">
                  +{saved.length - 4} older paper{saved.length - 4 === 1 ? "" : "s"}
                </p>
              )}
            </div>
          )}

          <p className="border-t border-card-border px-5 py-3 text-[11px] leading-relaxed text-muted">
            Questions Paprivo has cropped print as their own region with their marks; papers without a
            measured crop print from Paprivo&apos;s scan of each question, not the page around it. Every
            page is stamped with its paper and question. Topic tags come from the wording of each
            question — check the mark scheme before you trust a tag.
          </p>
        </aside>
      </div>
    </div>
  );
}

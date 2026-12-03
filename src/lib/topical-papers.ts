/**
 * "My papers" for the topical builder.
 *
 * BestGradez creates a paper on its server under a login and lists it in My
 * Papers with a share link; Paprivo keeps its user state on this device
 * (progress and bookmarks live in localStorage), so a saved topical is the
 * builder's own query string. The paper is rebuilt from that string by
 * /api/topical whenever the link is opened, so a saved paper and a shared one
 * are the same thing — no account needed to view it.
 */

const KEY = "ial.topicalPapers.v1";
const MAX = 24;

export interface SavedTopical {
  id: string;
  /** The /api/topical query string that rebuilds the paper. */
  params: string;
  title: string;
  createdAt: string;
  questions: number;
  marks: number;
  papers: number;
  unit: string;
  unitName: string;
  subjectLabel: string;
}

export function readSaved(): SavedTopical[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (item): item is SavedTopical =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as SavedTopical).id === "string" &&
        typeof (item as SavedTopical).params === "string" &&
        typeof (item as SavedTopical).title === "string",
    );
  } catch {
    return [];
  }
}

function persist(list: SavedTopical[]): SavedTopical[] {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage blocked or full: the list still works for this page.
  }
  return list;
}

/** Newest first, one entry per selection, capped so the list stays usable. */
export function saveTopical(entry: Omit<SavedTopical, "id" | "createdAt">): SavedTopical[] {
  const list = readSaved().filter((item) => item.params !== entry.params);
  const saved: SavedTopical = {
    ...entry,
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
  };
  return persist([saved, ...list].slice(0, MAX));
}

export function removeSaved(id: string): SavedTopical[] {
  return persist(readSaved().filter((item) => item.id !== id));
}

/** The shareable page for a saved paper's selection. */
export function paperHref(params: string): string {
  return `/topical/papers?${params}`;
}

/** The PDF itself; the link rebuilds it on demand. */
export function pdfHref(params: string): string {
  return `/api/topical?${params}`;
}

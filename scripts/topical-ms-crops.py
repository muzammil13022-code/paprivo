#!/usr/bin/env python3
"""Measure the `ial-workbook` mark schemes as PDF rectangles, one band per question.

A topical pack with mark schemes currently appends the whole mark scheme (20-33
pages) for every paper it uses, so a five-question pack carries five complete
documents. The question papers already print from measured crops
(`scripts/topical-crops.py`); this script measures the mark schemes the same way.

Pearson mark schemes print a table on every answer page:

    maths:    Question | Scheme              | Marks
    sciences: Question | Answer | Additional | Mark
              Number   |        | Guidance   |

The rows carry one question per band: "1.", "2(a)", "8(a)(i)" in the left
column, and "Total for question 3" underneath. A question's band runs from its
own row to just above the next question's row, including its notes; pages that
continue a question (a part label "(b)", or plain notes) run from under the
repeated table header to the last content row. Repeated table headers and page
footers are left out of every band.

The label is the question-number cell: a bold, table-sized line that is the
leftmost thing on its row. That rejects the tiny formula numbers that appear
inside a scheme ("x" then a stray "2"), while it keeps the labels the sciences
print without a full stop ("1", "11") and the maths part labels ("2(a)").

Input:  src/data/papers.json         every mark scheme the site links to
        public/topical-data/<UNIT>.json  the number of questions per paper
Output: public/topical-ms-crops.json
        { "papers": { "<ms url>": { "<q>": [ {page,left,bottom,right,top}, … ] } },
          "failed": { "<ms url>": "why it could not be measured" } }

Coordinates are PDF points with the bottom-left origin pdf-lib expects, straight
from the printed page; the pack builder shifts them by each page's crop box
origin, the same shift question crops need.

Usage:
    python scripts/topical-ms-crops.py                     # every unit
    python scripts/topical-ms-crops.py --units WMA11,WPH11  # just those units
    python scripts/topical-ms-crops.py --only-local         # local files only
    python scripts/topical-ms-crops.py --redo                # ignore saved output

Downloads go to $IAL_MS_CACHE (default: the system temp folder, `ial-ms-cache`),
one file per URL, and are removed once the scheme measured cleanly. A failure is
kept so it can be inspected, and is retried only with --redo or by deleting it
from the output.
"""

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAPERS = os.path.join(ROOT, "src", "data", "papers.json")
OUT = os.path.join(ROOT, "public", "topical-ms-crops.json")
INDEX_DIR = os.path.join(ROOT, "public", "topical-data")
CACHE = os.environ.get("IAL_MS_CACHE") or os.path.join(tempfile.gettempdir(), "ial-ms-cache")

# The number column sits left of the scheme; A4 pages are 595 or 842 wide, so the
# right edge is measured per page. Footer/page-number lines are dropped.
LEFT = 26
RIGHT_MARGIN = 26
TOP_MARGIN = 28

HEADER_WORDS = {
    "question",
    "number",
    "scheme",
    "marks",
    "answer",
    "additional",
    "guidance",
    "additional guidance",
}
# "1.", "1", "2(a)", "2.(a)", "2 .(a)", "3(a) (i)", "4.(i)", "15*",
# and older schemes' "1a" / "7ai" — the dot and space move about, parts
# may be spaced out, a science paper marks a synoptic question with a
# trailing star, and an older layout prints parts as bare letters after the
# question number. Those letters only ever name a part (a-e, i, v, x), so a
# formula fragment that merely starts with a number ("4tan", "2log") is not
# a label, and neither is a number that closes a bracket it never opened
# ("3)").
LABEL_RE = re.compile(
    r"^\*?(?:\((\d{1,2})\)|(\d{1,2}))[\s.]*"
    r"(?:(?:\([a-z]+\)|\([ivx]+\))[\s.]*)*"
    r"(?:[abcdeivx]{1,3})?[\s.]*\*?$",
    re.IGNORECASE,
)
# Some tables run the label and the first answer line together in one cell
# ("9 (a) (i) Stretch parallel to the x-axis"). The label is still the first
# thing in the number column and bold; guidance sentences that start "1. The
# total number …" are regular text, not labels.
LABEL_START_RE = re.compile(
    r"^\*?\(?(\d{1,2})\)?\.?\s*(?:\([a-z]+\)|\([ivx]+\))(?:\s*\([ivx]+\))?\s+\S",
    re.IGNORECASE,
)


def label_number(text):
    match = LABEL_RE.match(text) or LABEL_START_RE.match(text)
    if not match:
        return None
    for group in match.groups():
        if group:
            return int(group)
    return None


def has_part(text):
    """True when a label names part of its question ("5 (a)", "5(b)(i)", "1a")."""
    if re.search(r"\([a-z]+\)|\([ivx]+\)", text, re.IGNORECASE):
        return True
    return bool(re.match(r"^\*?\(?\d{1,2}\)?\.?\s*[a-z]\s*\.?\*?$", text, re.IGNORECASE))
FOOTER_RE = re.compile(
    r"^(mathematics|physics|chemistry|biology|further mathematics)\b"
    r".*\b(january|june|october)\b.*\b20\d{2}\b",
    re.IGNORECASE,
)
# The last page of some schemes is only the publisher's legal boilerplate;
# a question cannot own it.
COPYRIGHT_RE = re.compile(
    r"(Pearson Education Limited|Registered company|registered office|All rights reserved|Copyright)",
    re.IGNORECASE,
)


def tidy(text):
    return re.sub(r"\s+", " ", text).strip()


def lines_of(page):
    """Every printed line, in the page's displayed (rotated) coordinates.

    PyMuPDF extracts text in the unrotated page, but a scheme printed on a
    landscape sheet carries /Rotate, so its table would run sideways there.
    The rotation matrix puts every line where a reader sees it.
    """
    matrix = page.rotation_matrix if page.rotation else None
    lines = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            text = "".join(span["text"] for span in line["spans"]).strip()
            if not text:
                continue
            x0, y0, x1, y1 = line["bbox"]
            if matrix is not None:
                x0, y0, x1, y1 = pymupdf.Rect(x0, y0, x1, y1) * matrix
            spans = line["spans"]
            lines.append(
                {
                    "text": tidy(text),
                    "x0": x0,
                    "y0": y0,
                    "x1": x1,
                    "y1": y1,
                    "size": max(span["size"] for span in spans),
                    "bold": any("Bold" in span["font"] for span in spans),
                }
            )
    return lines


def header_rows(lines):
    """The repeated table header rows, as {top, bottom} in printed order.

    "Question" and "Number" are two lines of one heading, so neighbouring
    header lines join a row; a second table on the same page starts a new one.
    """
    head = sorted(
        (line for line in lines if line["text"].lower() in HEADER_WORDS),
        key=lambda line: line["y0"],
    )
    rows = []
    for line in head:
        if rows and line["y0"] - rows[-1]["bottom"] < 24:
            rows[-1]["bottom"] = max(rows[-1]["bottom"], line["y1"])
            rows[-1]["top"] = min(rows[-1]["top"], line["y0"])
        else:
            rows.append({"top": line["y0"], "bottom": line["y1"]})
    return rows


def is_label(line, lines):
    """True for a question-number cell, not a formula fragment in the scheme.

    The cell holds only the label ("1.", "2(a)", an older "1a"), so a numbered
    sentence in the guidance ("1. The total number of marks …") is not one. It is
    set at table size and sits at the far left of its line: a scheme that prints
    a free-standing "2" from a fraction has something (the "x" or the "9")
    further left on that same line. Edemat's number column is regular weight,
    while the question papers' labels are bold, so weight is not required.
    """
    if not 10 <= line["size"] <= 16:
        return False
    # The Marks column sits at ~500-760pt; only the number column is a label.
    # Some layouts set the number column a little further in, but only bold
    # cells go that far — a regular number there is an answer value.
    if line["x0"] > (120 if line["bold"] else 100):
        return False
    if not (LABEL_RE.match(line["text"]) or LABEL_START_RE.match(line["text"])):
        return False
    for other in lines:
        if other is line or other["text"].lower() in HEADER_WORDS:
            continue
        # Only things on the same printed line; the repeated table heading sits
        # a few points above the first question and must not count.
        if abs(other["y0"] - line["y0"]) < 2 and other["x0"] < line["x0"] - 1:
            return False
    return True


def content_lines(lines, height):
    """Printed lines that are not table headings, footers or page numbers."""
    head = {id(line) for line in lines if line["text"].lower() in HEADER_WORDS}
    page_number = height - 26
    return [
        line
        for line in lines
        if id(line) not in head
        and not FOOTER_RE.match(line["text"])
        and not COPYRIGHT_RE.search(line["text"])
        and not (line["y0"] > page_number and line["text"].isdigit())
    ]


def segments_of_page(lines, height):
    """Content bands between the repeated table headers, top-down."""
    rows = header_rows(lines)
    body = content_lines(lines, height)
    if not body:
        return [], []
    bottom = min(height - 24, max(line["y1"] for line in body) + 4)
    labels = sorted(
        (line for line in body if is_label(line, lines)),
        key=lambda line: line["y0"],
    )

    segments = []
    top = TOP_MARGIN
    for row in rows:
        if row["bottom"] <= top:
            continue
        if row["top"] > top:
            segments.append((top, row["top"]))
        top = max(top, row["bottom"])
    segments.append((top, bottom))
    return [(start, end) for start, end in segments if end - start > 6], labels


def bands_of_document(doc):
    """One band per question across the document, in printed order.

    Returns the bands and every label found, so the bands can be checked against
    the labels on their own pages (a page's text is not in reading order).
    """
    bands = []
    labels = []
    open_question = None
    last_number = None
    # Every answer page repeats the table's heading; the numbered instructions
    # in front of the first such page ("4. All A marks …") can split into
    # lines that look exactly like a question label, so nothing before the
    # first page that has both a heading and a label is measured.
    start = 0
    for index, page in enumerate(doc):
        lines = lines_of(page)
        if header_rows(lines) and any(is_label(line, lines) for line in lines):
            start = index
            break
    for index, page in enumerate(doc):
        if index < start:
            continue
        height = page.rect.height
        lines = lines_of(page)
        segments, page_labels = segments_of_page(lines, height)
        body = content_lines(lines, height)
        for top, bottom in segments:
            inside = [line for line in page_labels if top - 8 <= line["y0"] <= bottom]
            inside_lines = [line for line in body if top - 2 <= line["y0"] <= bottom]
            if not inside_lines:
                continue
            if not inside:
                # A page that continues the last question: every part of it is
                # that question's scheme, including its notes.
                if open_question is not None:
                    bands.append(
                        {"page": index + 1, "top": top, "bottom": bottom, "q": open_question, "label": None}
                    )
                continue

            # Notes and rows above the first label on this page belong to the
            # question that was open when the page started — unless the space is
            # only the gap under the table's heading.
            above = [line for line in inside_lines if line["y0"] < inside[0]["y0"] - 1]
            if above and open_question is not None and inside[0]["y0"] - 1 > top + 12:
                bands.append(
                    {"page": index + 1, "top": top, "bottom": inside[0]["y0"] - 1, "q": open_question, "label": None}
                )

            # A scheme's answer rows can print a lone "6", "78" or "20" in
            # their own column, which looks exactly like a number cell.
            # Questions run 1..N from question 1, so only the first label, the
            # next number, or a repeated number with a part ("5 (b)" under
            # "5 (a)") is a label; an answer value (6 then 11, or 3 after 7)
            # is not. A bare repeated number ("5" again in the notes) is an
            # answer value, not a part label.
            accepted = []
            for label in inside:
                q = label_number(label["text"])
                if q is None or q < 1:
                    continue
                if last_number is None:
                    if q == 1:
                        accepted.append((label, q))
                        last_number = q
                    continue
                if q == last_number + 1 or (q == last_number and has_part(label["text"])):
                    accepted.append((label, q))
                    last_number = q
            inside = [label for label, _q in accepted]
            if not inside:
                continue

            for label in inside:
                q = label_number(label["text"])
                position = inside.index(label)
                labels.append({"page": index + 1, "q": q, "y0": label["y0"], "x0": label["x0"], "text": label["text"]})
                end = inside[position + 1]["y0"] - 1 if position + 1 < len(inside) else bottom
                bands.append(
                    {"page": index + 1, "top": label["y0"] - 1, "bottom": end, "q": q, "label": label["text"]}
                )
                open_question = q
    return bands, labels


def expected_questions(unit_index, ms_url):
    """How many questions the indexed question paper has, when the index has it."""
    for paper in unit_index.get("papers", []):
        if paper.get("ms") == ms_url:
            return len(paper.get("questions", []))
    return None


def rects_for(bands, labels, doc):
    """The rectangles for every question, checked against the printed labels.

    Every label the measurement found must belong to the band it sits in, and a
    question's first band must open at its own label: that catches both a
    missed label (it would be swallowed by the previous question) and a band
    that starts above its label. Block order is not reading order, so the
    page's text is not used here.
    """
    groups = {}
    for band in bands:
        groups.setdefault(band["q"], []).append(band)

    numbers = sorted(groups)
    if numbers != list(range(1, len(numbers) + 1)):
        return None, f"labels are {numbers}, not 1..{len(numbers)}"
    if not numbers:
        return None, "no question labels"

    by_page = {}
    for label in labels:
        by_page.setdefault(label["page"], []).append(label)

    rects = {}
    for q, question_bands in groups.items():
        question_bands.sort(key=lambda band: (band["page"], band["top"]))
        if question_bands[0]["label"] is None:
            return None, f"q{q} has no printed label"
        boxes = []
        for band in question_bands:
            page = doc[band["page"] - 1]
            # get_text clips in top-left coordinates; the saved rectangle is
            # flipped to pdf-lib's bottom-left origin. A rotated sheet is
            # measured as displayed, so the band is turned back into the
            # unrotated page the PDF stores and pdf-lib crops.
            rect = pymupdf.Rect(
                LEFT,
                band["top"],
                page.rect.width - RIGHT_MARGIN,
                band["bottom"],
            )
            if rect.height < 4 or rect.width < 40:
                return None, f"q{q} band on page {band['page']} is too small"
            if page.rotation:
                rect = rect * page.derotation_matrix
            height = page.cropbox.height if page.rotation else page.rect.height

            inside = [
                label
                for label in by_page.get(band["page"], [])
                if band["top"] - 2 <= label["y0"] <= band["bottom"] - 1
            ]
            for label in inside:
                if label["q"] != q:
                    return None, f"q{q} band on page {band['page']} covers q{label['q']}"
            if band["label"] is not None and not any(
                label["q"] == q and label["y0"] <= band["top"] + 2 for label in inside
            ):
                return None, f"q{q} band on page {band['page']} does not start at its label"

            boxes.append(
                {
                    "page": band["page"],
                    "left": round(rect.x0, 2),
                    "bottom": round(height - rect.y1, 2),
                    "right": round(rect.x1, 2),
                    "top": round(height - rect.y0, 2),
                }
            )
        rects[str(q)] = boxes
    return rects, None


def cached_path(url):
    key = hashlib.sha1(url.encode("utf-8")).hexdigest()
    return os.path.join(CACHE, key + ".pdf")


def download(url):
    """Fetch a mark scheme once, with retries, so a flaky host costs a wait."""
    os.makedirs(CACHE, exist_ok=True)
    path = cached_path(url)
    if os.path.exists(path) and os.path.getsize(path) > 10_000:
        return path
    error = None
    for attempt in range(3):
        try:
            # A few saved URLs contain literal spaces; quote them rather than
            # dropping a document that is otherwise reachable.
            target = urllib.parse.quote(url, safe=":/?&=%#+~")
            request = urllib.request.Request(target, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(request, timeout=120) as response:
                body = response.read()
            if len(body) < 10_000:
                raise ValueError(f"short body ({len(body)} bytes)")
            with open(path, "wb") as handle:
                handle.write(body)
            return path
        except Exception as failure:  # a bad host must not stop the run
            error = failure
            time.sleep(2 + attempt * 3)
    raise error


def local_path(url):
    if not url.startswith("/"):
        return None
    path = os.path.join(ROOT, "public", url.lstrip("/"))
    return path if os.path.exists(path) else None


def measure(unit_index, expected, url):
    path = local_path(url) or download(url)
    doc = pymupdf.open(path)
    try:
        bands, labels = bands_of_document(doc)
        rects, problem = rects_for(bands, labels, doc)
        if problem:
            return None, problem
        counted = expected is not None and expected > 0
        if counted and len(rects) != expected:
            return None, f"{len(rects)} labels but {expected} questions in the index"
        return rects, None
    finally:
        doc.close()


def main():
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--units", help="comma-separated unit codes, e.g. WMA11,WPH11")
    parser.add_argument("--only-local", action="store_true", help="only schemes served from public/")
    parser.add_argument("--redo", action="store_true", help="remeasure saved and failed schemes")
    parser.add_argument("--concurrency", type=int, default=6, help="downloads measured at once")
    parser.add_argument("--keep-cache", action="store_true", help="keep downloaded PDFs")
    args = parser.parse_args()

    wanted_units = {unit.strip().upper() for unit in args.units.split(",")} if args.units else None
    payload = json.load(open(PAPERS, encoding="utf-8"))

    pending = []
    for subject in payload["subjects"]:
        for unit in subject["units"]:
            code = unit["code"]
            if wanted_units and code.upper() not in wanted_units:
                continue
            index_file = os.path.join(INDEX_DIR, f"{code}.json")
            unit_index = {}
            if os.path.exists(index_file):
                unit_index = json.load(open(index_file, encoding="utf-8"))
            seen = set()
            for paper in unit["papers"]:
                ms = paper.get("ms")
                if not ms or ms.get("gated"):
                    continue
                url = ms["url"]
                if url in seen or (args.only_local and not url.startswith("/")):
                    continue
                seen.add(url)
                pending.append((unit_index, expected_questions(unit_index, url), url))

    saved = {"papers": {}, "failed": {}}
    if os.path.exists(OUT) and not args.redo:
        saved = json.load(open(OUT, encoding="utf-8"))
    done = dict(saved.get("papers") or {})
    failed = dict(saved.get("failed") or {})
    todo = [(index, expected, url) for index, expected, url in pending if url not in done]

    print(f"{len(pending)} mark schemes, {len(done)} measured, {len(todo)} to measure", flush=True)

    def store():
        # Written beside the target and moved into place, so a run stopped
        # mid-save cannot leave a half-written index behind. Windows refuses
        # the move while another process (a dev server, a file sync client)
        # holds the index open, so it is retried for a few seconds first.
        partial = OUT + ".part"
        with open(partial, "w", encoding="utf-8") as handle:
            json.dump({"papers": done, "failed": failed}, handle, separators=(",", ":"))
        for attempt in range(8):
            try:
                os.replace(partial, OUT)
                return
            except PermissionError:
                if attempt == 7:
                    raise
                time.sleep(0.4 + attempt * 0.6)

    def work(item):
        index, expected, url = item
        try:
            rects, problem = measure(index, expected, url)
            totals = sum(len(boxes) for boxes in (rects or {}).values())
            return url, rects, totals, problem
        except Exception as error:  # one broken document must not hide the rest
            return url, None, 0, str(error)

    measured = 0
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        futures = {pool.submit(work, item): item for item in todo}
        try:
            for future in as_completed(futures):
                url, rects, totals, problem = future.result()
                if problem:
                    failed[url] = problem
                    print(f"  FAIL {url} - {problem}", flush=True)
                else:
                    done[url] = rects
                    failed.pop(url, None)
                    measured += 1
                    print(f"  {len(rects)} questions, {totals} bands - {url}", flush=True)
                store()
        except KeyboardInterrupt:
            print("\nstopped; measured so far are saved", flush=True)
            store()
            raise

    for index, expected, url in pending:
        if args.keep_cache or not done.get(url):
            continue
        path = cached_path(url)
        if url.startswith("/") or not os.path.exists(path):
            continue
        try:
            os.remove(path)
        except OSError:
            pass

    store()
    print(
        f"\n{len(pending)} schemes: {len(done)} measured, {len(failed)} failed -> {OUT} "
        f"({round(os.path.getsize(OUT) / 1024)} KB)",
        flush=True,
    )
    if failed:
        print("Failed schemes are kept under 'failed' and are never printed whole.", flush=True)


if __name__ == "__main__":
    main()

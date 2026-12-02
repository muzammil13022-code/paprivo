"""Measure the `ial-workbook` question crops as PDF rectangles.

Paprivo prints topical questions from the same question papers the workbook cut
its PNGs out of (verified: identical page count, page size and text), so this
script does not need the 519 MB of crop images. It imports the workbook's own
`crop.py` layout helpers and replays its per-question loop without rendering, so
the rectangles are exactly the regions behind `crops/<unit>/<paper>_Qnn.png`.

Input:  $IAL_WORKBOOK (default: ../ial-workbook beside this repo)
        data/unitmeta.json, data/sci_points.json, papers/<subject>/<unit>/*.pdf
Output: src/data/topical-crops.json
        { "<subject>/<unit>/<stem>": { "3": [ {page,left,bottom,right,top}, … ] } }

Coordinates are PDF points with the bottom-left origin pdf-lib expects, in the
order `scripts/build-topical-question-crops.mjs` writes into the unit indexes.

Usage: python scripts/topical-crops.py
"""

import glob
import json
import os
import sys

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOK = os.environ.get("IAL_WORKBOOK") or os.path.join(os.path.dirname(ROOT), "ial-workbook")
if not os.path.isdir(BOOK):
    sys.exit(f"ial-workbook not found at {BOOK} — set IAL_WORKBOOK to its folder")

sys.path.insert(0, BOOK)
import crop  # noqa: E402  (the workbook's own layout rules)

# IAL_CROPS_OUT lets a unit run into its own file, so several units can be
# measured in parallel and combined afterwards.
OUT = os.environ.get("IAL_CROPS_OUT") or os.path.join(ROOT, "src", "data", "topical-crops.json")


def units():
    """(subject folder, unit folder) pairs the workbook has papers for."""
    maths = json.load(open(os.path.join(BOOK, "data", "unitmeta.json"), encoding="utf-8"))
    out = [("maths", unit) for unit in sorted(maths)]
    science = json.load(open(os.path.join(BOOK, "data", "sci_points.json"), encoding="utf-8"))
    for subject in sorted(science):
        for unit in sorted(science[subject]):
            out.append((subject, unit))
    return out


def is_real_segment(lines, top, bottom_limit):
    """Whether the slice holds anything but rulers, footers and totals.

    Mirrors `crop.extract`, so a segment that produced no image is not reported.
    """
    for line in lines:
        if line["y0"] < top - 1 or line["y0"] > bottom_limit:
            continue
        if crop.UNDERSCORES.match(line["text"]) or crop.DOTS.match(line["text"]):
            continue
        if crop.FOOTER.match(line["text"]) or crop.CONTINUED.match(line["text"]):
            continue
        stripped = line["text"].strip()
        if crop.END_MARK.match(stripped) or crop.MARKS_TOTAL.match(stripped):
            continue
        return True
    return False


def rectangles(pdf_path, sciences):
    """{question number: [rectangle per segment]} for one question paper."""
    doc = pymupdf.open(pdf_path)
    try:
        return measure(doc, sciences)
    finally:
        # Papers are big; holding 400 of them open exhausts memory mid-run.
        doc.close()


def measure(doc, sciences):
    right = crop.RIGHT_SCI if sciences else crop.RIGHT
    starts = crop.question_starts(doc, right)
    found = {}
    for index, (number, page_no, y_start) in enumerate(starts):
        if index + 1 < len(starts):
            _next_number, next_page, next_start = starts[index + 1]
        else:
            _next_number, next_page, next_start = None, len(doc) - 1, crop.BOTTOM

        segments = []
        for page_index in range(page_no, next_page + 1):
            page = doc[page_index]
            lines = crop.lines_of(page, right) + crop.drawings_of(page, right)
            lines.sort(key=lambda line: (line["y0"], line["x0"]))
            top = y_start - 6 if page_index == page_no else crop.TOP
            bottom_limit = (next_start - 6) if page_index == next_page else crop.BOTTOM
            bottom = crop.content_bottom(page, top, bottom_limit, lines, right)
            if bottom is None or bottom - top < 8:
                continue
            if not is_real_segment(lines, top, bottom_limit):
                continue
            # `content_bottom` already drops the printed marks total, and the
            # ruled answer lines below the question, which is what the workbook
            # crops show; the pack adds its own writing space.
            y_bottom = min(bottom + 8, crop.BOTTOM)
            height = page.rect.height
            segments.append(
                {
                    "page": page_index + 1,
                    "left": round(crop.LEFT, 2),
                    "bottom": round(height - y_bottom, 2),
                    "right": round(right, 2),
                    "top": round(height - top, 2),
                }
            )
        if segments:
            found[str(number)] = segments
    return found


def save(papers):
    payload = {"source": BOOK, "papers": papers}
    with open(OUT, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, separators=(",", ":"))


def main():
    # Optional unit arguments ("/c/… topics", e.g. `M2` or `biology/U2`) let a
    # single unit be re-run on its own; a run resumes whatever is already saved.
    targets = {arg.strip("/").lower() for arg in sys.argv[1:]}
    papers = {}
    if os.path.exists(OUT):
        try:
            papers = json.load(open(OUT, encoding="utf-8")).get("papers", {})
        except (OSError, ValueError):
            papers = {}

    for subject, unit in units():
        key = f"{subject}/{unit}"
        if targets and key.lower() not in targets and unit.lower() not in targets:
            continue
        sciences = subject != "maths"
        folder = os.path.join(BOOK, "papers", subject, unit)
        pdfs = sorted(glob.glob(os.path.join(folder, "*.pdf")))
        if not pdfs:
            continue
        questions = 0
        for pdf in pdfs:
            stem = os.path.splitext(os.path.basename(pdf))[0]
            name = f"{subject}/{unit}/{stem}"
            if name in papers:
                questions += len(papers[name])
                continue
            try:
                found = rectangles(pdf, sciences)
            except Exception as error:  # one broken paper must not hide the rest
                print(f"  SKIP {name}: {error}", flush=True)
                continue
            if not found:
                print(f"  SKIP {name}: no question boundaries", flush=True)
                continue
            papers[name] = found
            questions += len(found)
            # Saved per paper: a crash costs one paper, not the whole run.
            save(papers)
        print(f"{subject}/{unit}: {len(pdfs)} papers, {questions} questions measured", flush=True)

    save(papers)
    size = os.path.getsize(OUT)
    print(f"\n{len(papers)} papers -> {OUT} ({round(size / 1024)} KB)", flush=True)


if __name__ == "__main__":
    main()

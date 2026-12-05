"""Print the questions whose measured crop the workbook does not carry.

The IAL workbook's chemistry question images (papers/IAL_Chemistry_Question_Images)
are one card per question part: the printed question above a MARK SCHEME heading,
its mark scheme below. The topical index measures a crop rectangle for most
questions, but eight papers have none, so their packs copy whole pages and drag
their neighbours in.

This script reads those cards, cuts each one at its MARK SCHEME heading - the last
short line that starts at the left margin, with the scheme table below it - and
writes only the question part into public/topical-images/<UNIT>/. The index then
records those files on the question, so a pack prints the question as scanned
instead of copying the page around it.

usage: python scripts/build-topical-question-images.py [--unit WCH11] [--dry]
"""
import argparse
import json
import os
import re
import sys

import numpy as np
import pymupdf

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SOURCE = (
    "C:/Users/Muzam/OneDrive/Desktop/ial-workbook/papers/"
    "IAL_Chemistry_Question_Images/chem_question_images"
)
MONTH = {"January": "01", "June": "06", "October": "10"}
DARK = 165          # ink threshold on the scanned greyscale
LABEL_WIDTH = 140   # the heading is a short line, not the question's text
GAP = 4             # rows between two runs of the same line


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def folder_of(paper_id):
    unit, session, year, variant = paper_id.split("|")
    return f"{year}-{MONTH[session]}-{unit}-01{variant or ''}"


def slug_of(paper_id):
    unit, session, year, variant = paper_id.split("|")
    return f"{year}-{MONTH[session]}{'-' + variant if variant else ''}"


def scan(path):
    with pymupdf.open(path) as doc:
        pix = doc[0].get_pixmap(alpha=False, colorspace=pymupdf.csGRAY)
        return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)


def answer_cut(gray):
    """Rows above the MARK SCHEME heading, or None when it cannot be found."""
    height, width = gray.shape
    dark = gray < DARK
    columns = np.where(dark.any(axis=0))[0]
    if columns.size == 0:
        return None
    left, right = int(columns.min()), int(columns.max())
    ink = dark.any(axis=1)
    extent = np.where(dark, np.arange(width), -1).max(axis=1)
    # Rows that carry only a short line at the left margin: the printed heading
    # and the two labels, never the question's own text or the scheme's table.
    short = np.where(ink & (extent >= left) & (extent <= left + LABEL_WIDTH))[0]
    runs = []
    for row in short:
        if runs and row - runs[-1][1] <= GAP:
            runs[-1][1] = int(row)
        else:
            runs.append([int(row), int(row)])
    # The heading under the question is the last such line, and the scheme's
    # rows follow it out to the right. Without anything below the line the card
    # has no heading, and the cut would slice the question - leave it out.
    far = left + 0.6 * (right - left)
    for start, end in reversed(runs):
        if start < 40 or not 5 <= end - start <= 24:
            continue
        if extent[start:].max() >= far:
            return max(start - 3, 0)
    return None


def crop(path, cut, target):
    with pymupdf.open(path) as doc:
        page = doc[0]
        rect = page.rect
        box = pymupdf.Rect(0, 0, rect.width, min(cut, rect.height))
        pix = page.get_pixmap(clip=box, matrix=pymupdf.Matrix(1, 1), alpha=False,
                              colorspace=pymupdf.csGRAY)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        pix.save(target)


def parts(name):
    """'Q19-a-ii.png' -> (19, 'a-ii'), so the parts of a question stay in order."""
    match = re.match(r"Q(\d+)(-.*)?\.png$", name)
    return (int(match.group(1)), match.group(2) or "") if match else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--unit", default="WCH11")
    parser.add_argument("--source", default=SOURCE)
    parser.add_argument("--dry", action="store_true")
    args = parser.parse_args()

    index_path = os.path.join(REPO, "public", "topical-data", f"{args.unit}.json")
    with open(index_path, "r", encoding="utf-8") as f:
        index = json.load(f)

    missing = 0
    cut_failed = []
    written = 0
    for paper in index["papers"]:
        folder = os.path.join(args.source, folder_of(paper["id"]))
        if not os.path.isdir(folder):
            raise SystemExit(f"missing image folder for {paper['id']}: {folder}")
        files = {}
        for name in os.listdir(folder):
            key = parts(name)
            if key is None:
                continue
            files.setdefault(key[0], []).append(name)
        for question in paper["questions"]:
            if question.get("crop"):
                question.pop("images", None)
                continue
            names = sorted(files.get(question["q"], []), key=lambda n: parts(n)[1])
            if not names:
                raise SystemExit(f"no image for {paper['id']} Q{question['q']}")
            missing += 1
            images = []
            for name in names:
                source = os.path.join(folder, name)
                target = os.path.join(
                    REPO, "public", "topical-images", args.unit,
                    slug_of(paper["id"]), name.replace(".png", ".png"),
                )
                cut = answer_cut(scan(source))
                if cut is None:
                    cut_failed.append(f"{paper['id']} {name}")
                    continue
                if not args.dry:
                    crop(source, cut, target)
                images.append(f"/topical-images/{args.unit}/{slug_of(paper['id'])}/{name}")
                written += 1
            if images:
                question["images"] = images
            else:
                question.pop("images", None)

    if cut_failed:
        print("no MARK SCHEME heading found in:", file=sys.stderr)
        for line in cut_failed[:40]:
            print("  " + line, file=sys.stderr)
        raise SystemExit(f"{len(cut_failed)} cards could not be cut")

    if not args.dry:
        with open(index_path, "w", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n")

    print(f"{args.unit}: {missing} questions without a measured crop, "
          f"{written} question images {'planned' if args.dry else 'written'}")
    for paper in index["papers"]:
        count = sum(1 for q in paper["questions"] if q.get("images"))
        if count:
            print(f"  {paper['id']}: {count}/{len(paper['questions'])}")


if __name__ == "__main__":
    main()

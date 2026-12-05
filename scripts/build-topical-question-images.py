"""Print the questions whose measured crop the workbook does not carry.

The IAL workbook's chemistry question images (papers/IAL_Chemistry_Question_Images)
are one card per question part: a printed header, a QUESTION label, the question
as printed, a MARK SCHEME label and the scheme below it. The topical index
measures a crop rectangle for most questions, but eight papers have none, so their
packs copy whole pages and drag their neighbours in.

This script reads those cards, drops the card's own QUESTION and MARK SCHEME
labels, keeps the header and the question between them, and writes each one into
public/topical-images/<UNIT>/. The index then records those files on the
question, so a pack prints the question as scanned instead of copying the page
around it.

usage: python scripts/build-topical-question-images.py [--unit WCH11] [--dry]
"""
import argparse
import json
import os
import re
import struct
import sys
import zlib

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
LABEL_WIDTH = 140   # the labels are short lines, not the question's text
GAP = 2             # rows between two runs of the same line
HEADER_GAP = 12     # white rows left between the card's header and its question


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


def card_cuts(gray):
    """The card's header and the question itself, without its two labels."""
    height, width = gray.shape
    dark = gray < DARK
    columns = np.where(dark.any(axis=0))[0]
    if columns.size == 0:
        return None
    left, right = int(columns.min()), int(columns.max())
    ink = dark.any(axis=1)
    extent = np.where(dark, np.arange(width), -1).max(axis=1)
    # Lines that carry only a short run at the left margin: the card's header
    # (wider than a label) and its two labels, never the question's own text.
    short = np.where(ink & (extent >= left) & (extent <= left + LABEL_WIDTH))[0]
    runs = []
    for row in short:
        if runs and row - runs[-1][1] <= GAP:
            runs[-1][1] = int(row)
        else:
            runs.append([int(row), int(row)])

    # The MARK SCHEME label sits under the question, with the scheme's rows
    # following it out to the right. Without anything below the line the card
    # has no label, and the cut would slice the question - leave it out.
    far = left + 0.6 * (right - left)
    bottom = None
    for start, end in reversed(runs):
        if start < 40 or not 5 <= end - start <= 24:
            continue
        if extent[start:].max() >= far:
            bottom = max(start - 3, 0)
            break
    if bottom is None:
        return None

    # The QUESTION label is the first short line below the header: the header is
    # a wide line of the card and the label follows it directly. With no label
    # the first short line would be question text, so leave the card out.
    wide = np.where(ink & (extent > left + LABEL_WIDTH))[0]
    if wide.size == 0:
        return None
    top = None
    head_end = None
    for start, end in runs:
        if start < 18 or not 4 <= end - start <= 26:
            continue
        if extent[start:end + 1].max() > left + 110:
            continue
        header = wide[wide < start]
        if header.size == 0 or start - int(header.max()) > 30:
            continue
        head_end = int(header.max())
        top = min(end + 3, bottom - 10)
        break
    if top is None or head_end is None or bottom - top < 20:
        return None
    return head_end, top, bottom


def write_png(target, rows):
    """Write one greyscale PNG, the way the workbook's own scans are stored."""
    height, width = rows.shape
    raw = b"".join(bytes([0]) + rows[y].tobytes() for y in range(height))

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = bytes([137, 80, 78, 71, 13, 10, 26, 10])
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "wb") as f:
        f.write(png)


def crop(path, cuts, target):
    """Keep the card's header, skip its QUESTION label, keep the question."""
    head_end, top, bottom = cuts
    with pymupdf.open(path) as doc:
        page = doc[0]
        rect = page.rect
        gray = page.get_pixmap(matrix=pymupdf.Matrix(1, 1), alpha=False,
                              colorspace=pymupdf.csGRAY)
        rows = np.frombuffer(gray.samples, dtype=np.uint8).reshape(gray.height, gray.width)
        gap = np.full((HEADER_GAP, gray.width), 255, dtype=np.uint8)
        cut = np.vstack([rows[:head_end + 1], gap, rows[top:min(bottom, rect.height)]])
        write_png(target, cut)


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
                    slug_of(paper["id"]), name,
                )
                cuts = card_cuts(scan(source))
                if cuts is None:
                    cut_failed.append(f"{paper['id']} {name}")
                    continue
                if not args.dry:
                    crop(source, cuts, target)
                images.append(f"/topical-images/{args.unit}/{slug_of(paper['id'])}/{name}")
                written += 1
            if images:
                question["images"] = images
            else:
                question.pop("images", None)

    if cut_failed:
        print("no question between the card's labels:", file=sys.stderr)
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

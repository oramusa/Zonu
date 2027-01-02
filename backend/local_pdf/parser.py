"""Offline Form 1004 grid extraction. Never computes an appraisal score."""
import re
from io import BytesIO
from math import isfinite
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import pdfplumber
from certification import extract_certification, certification_checks

NUMBER = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?"
COMP = re.compile(r"comparable\s+(?:sale\s*#|(?:sale\s+)?(?:no\.?|number)\s*#?)\s*(\d{1,3})", re.I)
ALIASES = {
    "sale price": "salePrice", "sales price": "salePrice",
    "gross living area": "grossLivingArea", "gross liv. area": "grossLivingArea",
    "net adjustment (total)": "netAdjustment", "net adj. (total)": "netAdjustment",
    "adjusted sale price of comparables": "adjustedValue",
    "adjusted sales price of comparable": "adjustedValue",
}
REQUIRED = set(ALIASES.values())


def clean(s):
    return " ".join(s.split())


def words(page, box):
    # Use word centres to avoid borrowing text from a neighboring cell.
    x0, top, x1, bottom = box
    return [w for w in page if x0 <= (w["x0"] + w["x1"]) / 2 < x1
            and top <= (w["top"] + w["bottom"]) / 2 < bottom]


def read(page, box):
    return " ".join(w["text"] for w in words(page, box))


def numeric(raw, area=False, signed=False):
    s = clean(raw).replace("−", "-")
    if area:
        s = re.sub(r"\s*(?:sq\.?\s*ft\.?|ft²|sf)$", "", s, flags=re.I)
    if s in ("", "$"):
        return "missing", None
    s = re.sub(r"\$\s*", "", s) if s.count("$") <= 1 and re.fullmatch(
        rf"(?:[+-]?\s*\$?\s*{NUMBER}|\$\s*[+-]\s*{NUMBER}|\(\s*\$?\s*{NUMBER}\s*\)|\$\s*\(\s*{NUMBER}\s*\))", s) else s
    s = re.sub(r"^([+-])\s+", r"\1", s)
    if not re.fullmatch(rf"(?:[+-]?{NUMBER}|\(\s*{NUMBER}\s*\))", s):
        return "ambiguous", None
    n = Decimal(s.strip("() ").replace(",", ""))
    if s.startswith("("):
        n = -n
    if not signed and n <= 0:
        return "ambiguous", None
    return "extracted", format(n.normalize(), "f")


def evidence(raw, page, bbox, **options):
    status, value = numeric(raw, **options)
    return dict(raw=raw, value=value, status=status, page=page,
                bbox=[round(v, 3) for v in bbox] if bbox else None)


def matched_word_bbox(tokens, match, group=1):
    """Locate the matched value tokens, not the surrounding row/labels.

    A joined PDF word may include a sign, currency symbol or unit; keep
    that whole physical word rather than guessing character coordinates.
    """
    if match is None:
        return None
    start, end = match.span(group)
    offset = 0
    selected = []
    for word in tokens:
        length = len(word["text"])
        if offset < end and offset + length > start:
            selected.append(word)
        offset += length + 1
    if not selected:
        return None
    return [min(w["x0"] for w in selected), min(w["top"] for w in selected),
            max(w["x1"] for w in selected), max(w["bottom"] for w in selected)]


def grid(table, page_words, page_no):
    rows = [sorted((c for c in row.cells if c), key=lambda c: c[0]) for row in table.rows]
    if not rows:
        return None
    for index, row in enumerate(rows):
        if len(row) < 3 or clean(read(page_words, row[0])).lower() != "feature":
            continue
        subject = row[1]
        if clean(read(page_words, subject)).lower() != "subject":
            continue
        headers = [(c, read(page_words, c), COMP.fullmatch(clean(read(page_words, c)))) for c in row[2:]]
        if not all(m for _, _, m in headers):
            continue
        tagged = {}
        adjustment_header = None
        sale_date_rows = []
        upper_text_rows = {"proximity": [], "dataSource": [], "verificationSource": []}
        upper_labels = {"proximity to subject": "proximity", "data source(s)": "dataSource",
                        "verification source(s)": "verificationSource"}
        for cells in rows[index + 1:]:
            if not cells:
                continue
            label = clean(read(page_words, cells[0])).lower()
            key = ALIASES.get(label)
            if key:
                if key in tagged:
                    return None
                tagged[key] = cells
            if label == "value adjustments":
                adjustment_header = cells
            if label == "date of sale/time":
                sale_date_rows.append(cells)
            if label in upper_labels:
                upper_text_rows[upper_labels[label]].append(cells)
        if REQUIRED <= tagged.keys() and adjustment_header:
            break
    else:
        return None

    def column(cells, span):
        return [c for c in cells[1:] if c[0] >= span[0] - 2 and c[2] <= span[2] + 2]

    def extract(cells, span, page_words, *, area=False, adjustment=False, split_required=False, adjusted_price=False):
        slots = column(cells, span)
        if len(slots) == 2:
            box = slots[1 if adjustment or adjusted_price else 0]
        elif len(slots) == 1 and not split_required:
            box = slots[0]
        else:
            return dict(raw="", value=None, status="ambiguous", page=page_no, bbox=None)
        return evidence(read(page_words, box), page_no, box, area=area, signed=adjustment)

    # Only adjustment columns independently identified by a split header.
    def adjustment_span(span):
        slots = column(adjustment_header, span)
        if len(slots) != 2 or not re.search(r"adjustment", read(page_words, slots[1]), re.I):
            return None
        return slots[1]

    comps = []
    for span, raw, m in headers:
        a = adjustment_span(span)
        vals = {}
        for k, cells in tagged.items():
            vals[k] = extract(cells, span, page_words, area=k == "grossLivingArea",
                              adjustment=k == "netAdjustment", split_required=k == "netAdjustment",
                              adjusted_price=k == "adjustedValue")
        adjustments = []
        if a:
            first = adjustment_header[0][3]
            last = tagged["netAdjustment"][0][1]
            for cells in rows:
                if not cells or not first - 1 <= cells[0][1] < last - 1:
                    continue
                slots = column(cells, span)
                if len(slots) == 2 and abs(slots[1][0] - a[0]) <= 2:
                    e = evidence(read(page_words, slots[1]), page_no, slots[1], signed=True)
                    adjustments.append(dict(label=clean(read(page_words, cells[0])), **e))
                else:
                    adjustments.append(dict(label=clean(read(page_words, cells[0])),
                                            raw="", value=None, status="ambiguous", page=page_no, bbox=None))
        net = vals["netAdjustment"]
        if net["value"] not in (None, "0") and not any(sign in net["raw"] for sign in "+-−("):
            # The legacy form can print sign boxes separately. Without a readable
            # explicit sign this prototype cannot distinguish positive from negative.
            net.update(status="ambiguous", value=None)
        if not a:
            vals["netAdjustment"] = dict(raw="", value=None, status="ambiguous", page=page_no, bbox=None)
        descriptions = {}
        for key, text_rows in upper_text_rows.items():
            if len(text_rows) != 1:
                continue
            cells = text_rows[0]
            slots = column(cells, span)
            if (row[0][3] <= cells[0][1] < adjustment_header[0][1]
                    and len(slots) == 1 and abs(slots[0][0]-span[0]) <= 2
                    and abs(slots[0][2]-span[2]) <= 2):
                box = slots[0]
                reported = clean(read(page_words, box))
                descriptions[key] = dict(raw=reported, value=reported or None,
                    status="extracted" if reported else "missing", page=page_no, bbox=list(box))
        # A single dated row must be below the split header, before totals,
        # with the adjustment boundary independently confirmed.
        if a and len(sale_date_rows) == 1:
            cells = sale_date_rows[0]
            slots = column(cells, span)
            if (adjustment_header[0][3] <= cells[0][1] < tagged["netAdjustment"][0][1]
                    and len(slots) == 2 and abs(slots[1][0] - a[0]) <= 2):
                box = slots[0]
                status_text = clean(read(page_words, box))
                descriptions["saleDate"] = dict(raw=status_text, value=status_text or None,
                    status="extracted" if status_text else "missing", page=page_no, bbox=list(box))
        comps.append(dict(number=int(m[1]), numberEvidence=dict(raw=raw, value=int(m[1]),
                          status="extracted", page=page_no, bbox=list(span)), fields=vals,
                          descriptions=descriptions, adjustments=adjustments))
    return dict(subject=extract(tagged["grossLivingArea"], subject, page_words, area=True), comps=comps)


def legacy_reported_text(key, raw):
    """Preserve bounded legacy descriptions without claiming normalized UAD data."""
    patterns = {
        "site": r"[0-9]+(?:\.[0-9]+)?\s*(?:ACRES?|ACRE\(S\))",
        "actualAge": r"\d{1,3}\s*(?:\+\s*/\s*-|±)\s*YEARS?",
        "quality": r"(?:BRICK|VINYL|ALUM(?:INUM)?|WOOD|STUCCO|STONE|SIDING)(?:\s+SIDING|\s*/\s*(?:BRICK|VINYL|ALUM(?:INUM)?|WOOD|STUCCO|STONE|SIDING))?",
        "condition": r"(?:AVERAGE|GOOD|FAIR|POOR|EXCELLENT|VERY GOOD)",
        "basement": r"(?:FULL|PARTIAL|SLAB|CRAWL(?: SPACE)?|NONE)(?:\s*,\s*(?:PR|PARTIAL|FINISHED|UNFINISHED))?",
        "financing": r"(?:CONVENTIONAL|FHA|VA|CASH|USDA|N/A)",
    }
    return raw if key in patterns and re.fullmatch(patterns[key], raw, re.I) else None


def description_fields(lines, ws, page_no, vertical_edges, chars, centers, ac, adj, net):
    """Read descriptions only from independently bounded physical cells."""
    from pdfplumber.utils import extract_words
    patterns = {
        "site": r"^Site(?:\s|$)", "quality": r"^Quality of Construction\b",
        "actualAge": r"^Actual Age\b", "condition": r"^Condition\b",
        "roomCount": r"^Room Count\b",
        "location": r"^Location\b",
        "leasehold": r"^Leasehold/Fee Simple\b",
        "view": r"^View\b",
        "design": r"^Design\s*\(Style\)",
        "saleDate": r"^Date of Sale/Time\b",
        "financing": r"^Sales? or Financing\b",
        "concessions": r"^Concessions\b",
        "basement": r"^Basement & Finished\b",
        "roomsBelowGrade": r"^Rooms Below Grade\b",
        "functionalUtility": r"^Functional Utility\b",
        "heatingCooling": r"^Heating/Cooling\b",
        "energyEfficientItems": r"^Energy Efficient Items\b",
        "garageCarport": r"^Garage/Carport\b",
        "porchPatioDeck": r"^Porch/Patio/Deck\b",
        "poolSpa": r"^Pool/Spa\b",
    }
    result = [{} for _ in centers]
    # Use the quality row to establish full description widths; room rows
    # contain additional internal dividers that are not column boundaries.
    anchors = [l for l in lines if adj["top"] < l["top"] < net["top"]
               and re.match(r"^Quality of Construction\b", clean(l["text"]), re.I)]
    if len(anchors) != 1:
        return result
    anchor_y = (anchors[0]["top"] + anchors[0]["bottom"]) / 2
    borders = sorted(e["x0"] for e in vertical_edges if e["top"] <= anchor_y <= e["bottom"])
    tasks = []
    for key, pattern in patterns.items():
        matches = [l for l in lines if adj["top"] < l["top"] < net["top"]
                   and re.match(r"^(?:[A-Z]\s+){0,3}" + pattern.removeprefix("^"), clean(l["text"]), re.I)]
        if len(matches) != 1:
            continue
        tasks.append((key, matches[0]))
    amenities = sorted((l for l in lines if adj["top"] < l["top"] < net["top"]
                        and re.match(r"^(?:[A-Z]\s+){0,3}AMENITIES\b", clean(l["text"]), re.I)),
                       key=lambda l: l["top"])
    tasks.extend((f"amenities{i+1}", l) for i, l in enumerate(amenities))
    for key, line in tasks:
        for i, center in enumerate(centers):
            lefts = [x for x in borders if x < center]
            rights = [x for x in borders if x > center]
            if not lefts or not rights:
                continue
            left, right = max(lefts), min(rights)
            if not 40 <= right-left <= 100 or any(left < x < right for x in ac):
                continue
            box = [left, line["top"]-2, right, line["bottom"]+2]
            selected = extract_words(words(chars, box)) if chars else words(ws, box)
            raw = clean(" ".join(w["text"] for w in sorted(selected, key=lambda w:w["x0"])))
            def store(k, value):
                result[i][k] = dict(raw=raw, value=value, status="extracted" if value is not None else ("missing" if not raw else "ambiguous"), page=page_no, bbox=box)
                if value is None:
                    reported = legacy_reported_text(k, raw)
                    if reported is not None:
                        result[i][k]["legacyReportedText"] = reported
            if key == "roomCount":
                m = re.fullmatch(r"(\d+)\s+(\d+)\s+(\d+(?:\.\s*\d+)?)", raw)
                for j, k in enumerate(("totalRooms", "bedrooms", "bathrooms"), 1):
                    store(k, m[j].replace(" ", "") if m else None)
            elif key == "site":
                m = re.fullmatch(r"([\d,]+)\s*(?:sf|sq\.?\s*ft\.?)", raw, re.I)
                store("site", str(int(m[1].replace(",", ""))) if m else None)
            elif key == "actualAge":
                store(key, str(int(raw)) if re.fullmatch(r"\d{1,3}", raw) else None)
            elif key in ("quality", "condition"):
                store(key, raw.upper() if re.fullmatch(("Q" if key == "quality" else "C") + "[1-6]", raw, re.I) else None)
            elif key == "basement":
                m = re.fullmatch(r"(\d[\d,]*sf(?:\d[\d,]*sf(?:in|wo|wu)?)?)(?:\s+\d+rr\d+br\d+(?:\.\d+)?ba\d+o)?", raw, re.I)
                store(key, m[1] if m else None)
            elif key == "financing":
                m = re.fullmatch(r"(ArmLth|NonArm|REO|Short|Estate|Relocation|Listing)(?:\s+([A-Za-z][A-Za-z .-]*;[\d,]+))?", raw, re.I)
                store(key, m[1] if m else None)
                if m and m[2]:
                    store("concessions", m[2])
            elif key == "concessions":
                previous = result[i].get(key)
                if not raw and previous and previous["status"] == "extracted":
                    continue
                if previous and previous["status"] == "extracted" and raw != previous["value"]:
                    store(key, None)
                else:
                    store(key, raw or None)
            else:
                store(key, raw or None)
    return result


COORDINATE_HEADER = re.compile(
    r"FEATURE\s+SUBJECT\s+COMPARABLE SALE (?:#|NO\.)\s*(\d{1,3})\s+COMPARABLE SALE (?:#|NO\.)\s*(\d{1,3})\s+COMPARABLE SALE (?:#|NO\.)\s*(\d{1,3})", re.I)
UNNUMBERED_COORDINATE_HEADER = re.compile(
    r"FEATURE\s+SUBJECT(?:\s+COMPARABLE SALE (?:#|NO\.)){3}", re.I)


def coordinate_headers(lines, ws):
    """Recover explicit header numbers on the same physical row as printed labels."""
    result = []
    for i, line in enumerate(lines):
        raw = clean(line["text"])
        if COORDINATE_HEADER.fullmatch(raw):
            result.append((i, COORDINATE_HEADER.fullmatch(raw), raw,
                           [line[k] for k in ("x0","top","x1","bottom")]))
        elif UNNUMBERED_COORDINATE_HEADER.fullmatch(raw):
            # Some text layers split digits from static labels by font/baseline.
            # Require all words on the actual header row, in horizontal order.
            selected = sorted(words(ws, (line["x0"]-2, line["top"]-1,
                                         line["x1"]+20, line["bottom"]+1)),
                              key=lambda w:w["x0"])
            joined = clean(" ".join(w["text"] for w in selected))
            match = COORDINATE_HEADER.fullmatch(joined)
            if match:
                result.append((i, match, joined,
                    [min(w["x0"] for w in selected), min(w["top"] for w in selected),
                     max(w["x1"] for w in selected), max(w["bottom"] for w in selected)]))
    return result


def coordinate_grid(lines, ws, page_no, edges=(), vertical_edges=(), chars=()):
    """Conservative partial extraction of a three-slot main or continuation grid."""
    headers = coordinate_headers(lines, ws)
    if len(headers) != 1:
        return None
    start, match, header_raw, header_bbox = headers[0]
    numbers = [int(n) for n in match.groups()]
    if numbers[0] < 1 or numbers != list(range(numbers[0], numbers[0]+3)):
        return None
    candidates = lines[start + 1:]
    def unique(pattern):
        matches = [line for line in candidates if re.match(pattern, clean(line["text"]), re.I)]
        return matches[0] if len(matches) == 1 else None
    adj = unique(r"^VALUE ADJUSTMENTS\b")
    gla = unique(r"^Gross Living Area\b")
    sale = unique(r"^Sale Price\s+\$")
    net = unique(r"^(?:N\s+)?Net Adjustment \(Total\)")
    if not all((adj, gla, sale, net)) or not sale["top"] < adj["top"] < gla["top"] < net["top"]:
        return None
    def row_words(line):
        box = (0, line["top"] - 1, 10000, line["bottom"] + 1)
        selected = sorted(words(ws, box), key=lambda w: w["x0"])
        if chars and any(re.search(r"\dGross$|sq\.ft\.\$$", w["text"], re.I) for w in selected):
            from pdfplumber.utils import extract_words
            selected = sorted(extract_words(words(chars, box), x_tolerance=0.5), key=lambda w: w["x0"])
        return selected
    aw = row_words(adj)
    desc = [w for w in aw if w["text"].upper() == "DESCRIPTION"]
    signs = [w for w in aw if w["text"] == "+(-)"]
    if len(desc) != 4 or len(signs) != 3:
        return None
    centers = [(w["x0"] + w["x1"]) / 2 for w in desc]
    ac = [(w["x0"] + w["x1"]) / 2 for w in signs]
    if not all(centers[i+1] < ac[i] for i in range(3)):
        return None
    # Currency markers delimit the four printed sale-price slots.
    sw = row_words(sale)
    starts = [j for j,w in enumerate(sw) if w["text"] == "$"]
    if len(starts) != 4:
        return None
    amounts = []
    for i,j in enumerate(starts):
        group = sw[j+1:starts[i+1] if i < 3 else len(sw)]
        if i == 0 and (not group or clean(" ".join(w["text"] for w in group)).upper() in ("N/A", "NA", "N / A")):
            amounts.append(None)
        elif i > 0 and numbers[0] > 1 and not group:
            amounts.append(None)
        elif len(group) == 1 and re.fullmatch(NUMBER, group[0]["text"]):
            amounts.append(group[0])
        else:
            return None
    def from_word(w):
        if w is None:
            return evidence("", page_no, None)
        return evidence(w["text"], page_no, [w[k] for k in ("x0","top","x1","bottom")])
    gw = row_words(gla)
    areas = []
    for i, center in enumerate(centers):
        # Separate descriptions from the preceding adjustment amount, not
        # merely its sign header (which sits far to the left of the amount).
        if i == 0:
            left = (centers[0] + 85) / 2
        elif i == 1:
            left = (centers[0] + centers[1]) / 2
        else:
            previous = [w for w in aw if signs[i-2]["x0"] <= w["x0"] < desc[i]["x0"]]
            if not previous:
                return None
            left = (max(w["x1"] for w in previous) + desc[i]["x0"]) / 2
        right = (center + (centers[1] if i == 0 else ac[i-1])) / 2
        # Description may extend to the adjustment header's left edge.
        if i:
            right = signs[i-1]["x0"]
        selected = [w for w in gw if left <= (w["x0"]+w["x1"])/2 < right]
        raw = " ".join(w["text"] for w in selected)
        match = re.fullmatch(rf"({NUMBER})\s*sq\.?\s*ft\.?", raw, re.I)
        if not match or not selected:
            if i > 0 and numbers[0] > 1 and amounts[i] is None and re.fullmatch(r"sq\.?\s*ft\.?", raw, re.I):
                areas.append(dict(raw="", value=None, status="missing", page=page_no,
                                  bbox=[left,gla["top"],right,gla["bottom"]]))
                continue
            return None
        box = matched_word_bbox(selected, match)
        areas.append(dict(evidence(match[1], page_no, box, area=True), raw=raw))
    def unknown():
        return dict(raw="", value=None, status="ambiguous", page=page_no, bbox=None)
    # Independently printed totals: use the signed percentage only to
    # establish direction, never derive a missing currency amount.
    pct = unique(r"^(?:A\s+)?Adjusted Sale Price\s+Net Adj\.")
    adjusted = unique(r"^(?:P\s+)?of Comparables\s+Gross Adj\.")
    def region(line, i):
        if line is None:
            return [], None
        left = (centers[0]+centers[1])/2 if i == 0 else (max(w["x1"] for w in aw if signs[i-1]["x0"] <= w["x0"] < desc[i+1]["x0"])+desc[i+1]["x0"])/2
        right = (max(w["x1"] for w in aw if signs[i]["x0"] <= w["x0"] < desc[i+2]["x0"])+desc[i+2]["x0"])/2 if i < 2 else 10000
        selected = [w for w in row_words(line) if left <= (w["x0"]+w["x1"])/2 < right]
        box = [min(w["x0"] for w in selected), min(w["top"] for w in selected),
               max(w["x1"] for w in selected), max(w["bottom"] for w in selected)] if selected else None
        return selected, box
    def totals(i):
        nw, nb = region(net, i)
        pw, pb = region(pct, i)
        vw, vb = region(adjusted, i)
        nt = " ".join(w["text"] for w in nw)
        pt = " ".join(w["text"] for w in pw)
        vt = " ".join(w["text"] for w in vw)
        nm = re.search(rf"\$\s*([+-]?{NUMBER})$", nt)
        vm = re.search(rf"\$\s*({NUMBER})$", vt)
        pm = re.fullmatch(r"Net Adj\.\s*([+-]?\s*[\d. ]+)\s*%", pt, re.I)
        ne = evidence("", page_no, nb, signed=True)
        ve = evidence(vm[1] if vm else "", page_no,
                      matched_word_bbox(vw, vm) if vm else vb)
        if nm:
            ne = dict(raw=nt, value=None, status="ambiguous", page=page_no, bbox=nb)
            if pm:
                try:
                    p = Decimal(pm[1].replace(" ", ""))
                    magnitude = abs(Decimal(nm[1].replace(",", "")))
                    if p != 0 or magnitude == 0:
                        signed = -magnitude if p < 0 else magnitude
                        if nm[1].startswith(("-", "+")):
                            signed = Decimal(nm[1].replace(",", ""))
                        ne = dict(raw=nt, value=format(signed, "f"), status="extracted",
                                  page=page_no, bbox=matched_word_bbox(nw, nm),
                                  signEvidence=dict(raw=pt, page=page_no, bbox=pb))
                except ArithmeticError:
                    pass
        # Checkbox glyph precedes its associated sign in this layout.
        check = re.fullmatch(r"((?:√|X)\s*)?\+\s*((?:√|X)\s*)?-\s*\$\s*"+NUMBER, nt)
        if check and bool(check[1]) != bool(check[2]) and ne["value"] is not None:
            checkbox = "+" if check[1] else "-"
            ne["checkboxSign"] = checkbox
            if Decimal(ne["value"]) != 0 and (Decimal(ne["value"]) < 0) != (checkbox == "-"):
                ne["percentageSignedValue"] = ne["value"]
                ne.update(value=None, status="contradictory")
        if nm and nm[1].startswith(("-", "+")):
            ne = evidence(nm[1], page_no, matched_word_bbox(nw, nm), signed=True)
        gm = re.fullmatch(r"Gross Adj\.\s*([\d. ]+)\s*%\s*\$(?:\s*"+NUMBER+r")?", vt, re.I)
        gross = None
        if gm:
            try:
                p = Decimal(gm[1].replace(" ", ""))
                gross = dict(raw=gm[1], value=format(p, "f"), status="extracted", page=page_no,
                             bbox=matched_word_bbox(vw, gm))
            except ArithmeticError:
                pass
        return ne, ve, gross

    labels = ("Sale or Financing", "Date of Sale/Time", "Location",
              "Leasehold/Fee Simple", "Site", "View", "Design (Style)",
              "Quality of Construction", "Actual Age", "Condition",
              "Above Grade", "Room Count", "Gross Living Area",
              "Basement & Finished", "Rooms Below Grade", "Functional Utility",
              "Heating/Cooling", "Energy Efficient Items", "Garage/Carport",
              "Porch/Patio/Deck", "AMENITIES")
    def individual(i):
        # Use actual horizontal borders spanning the adjustment column.
        x = ac[i]
        ys = sorted(e["top"] for e in edges
                    if e["x0"] <= x <= e["x1"] and e["x1"]-e["x0"] >= 30
                    and adj["top"] < e["top"] < net["top"])
        bounds = []
        for y in ys:
            if not bounds or y-bounds[-1] > 1.0:
                bounds.append(y)
        if len(bounds) < 19 or bounds[0]-adj["top"] > 15 or net["top"]-bounds[-1] > 8:
            return []
        result = []
        for top, bottom in zip(bounds, bounds[1:]):
            if not 7 <= bottom-top <= 26:
                return []
            lw = sorted(words(ws, (25, top, 110, bottom)), key=lambda w:(w["top"],w["x0"]))
            label = clean(" ".join(w["text"] for w in lw))
            if not label:
                label = "Unlabeled adjustment"
            # The same border that defines the row also defines the column.
            spans = [(e["x0"], e["x1"]) for e in edges
                     if e["x0"] <= x <= e["x1"] and e["x1"]-e["x0"] >= 30
                     and abs(e["top"]-top)<1]
            if not spans:
                return []
            left, right = min(spans, key=lambda p:p[1]-p[0])
            wide = right-left > 100
            if wide:
                borders = sorted(e["x0"] for e in vertical_edges
                    if e["top"] <= top + 1 and e["bottom"] >= bottom - 1)
                before = [v for v in borders if v <= x]
                after = [v for v in borders if v > x]
                if not before or not after:
                    return []
                left, right = max(before), min(after)
                if not 30 <= right-left <= 100:
                    return []
            box = [left, top, right, bottom]
            selected = sorted(words(ws, box), key=lambda w:(w["top"],w["x0"]))
            raw = clean(" ".join(w["text"] for w in selected))
            if wide and chars:
                # Re-tokenize inside the physical cell, not across its border.
                cell_chars = words(chars, box)
                if cell_chars:
                    from pdfplumber.utils import extract_words
                    selected = sorted(extract_words(cell_chars), key=lambda w:(w["top"],w["x0"]))
                    raw = clean(" ".join(w["text"] for w in selected))
            ev = evidence(raw, page_no, box, signed=True)
            # A merged cell can contain distinct amounts on different baselines.
            if ev["status"] == "ambiguous" and ("Basement & Finished" in label or "Sale or Financing" in label):
                groups = []
                for w in selected:
                    if not groups or abs(w["top"]-groups[-1][0]["top"]) > 2:
                        groups.append([])
                    groups[-1].append(w)
                parts = [evidence(clean(" ".join(w["text"] for w in sorted(g,key=lambda w:w["x0"]))),
                                  page_no, [min(w["x0"] for w in g), min(w["top"] for w in g),
                                            max(w["x1"] for w in g), max(w["bottom"] for w in g)], signed=True)
                         for g in groups]
                if len(parts)>1 and all(p["status"]=="extracted" for p in parts):
                    for p in parts:
                        result.append(dict(label=label, **p))
                    continue
            result.append(dict(label=label, **ev))
        if any(not any(l.lower() in e["label"].lower().replace("sales or financing", "sale or financing") for e in result)
               for l in labels if l != "AMENITIES"):
            return []
        return result
    # Require four independently printed currency/unit groups in the PPSF row.
    ppsf = unique(r"^Sale Price/Gross Liv\. Area\b")
    printed = [unknown() for _ in range(4)]
    if ppsf and sale["top"] < ppsf["top"] < adj["top"]:
        pw = row_words(ppsf)
        starts = [j for j,w in enumerate(pw) if w["text"] == "$"]
        if len(starts) == 4:
            for j, a in enumerate(starts):
                group = pw[a:starts[j+1] if j < 3 else len(pw)]
                raw = " ".join(w["text"] for w in group)
                m = re.fullmatch(r"\$\s*([\d,. ]+)\s*sq\.?\s*ft\.?", raw, re.I)
                if j == 0 and re.fullmatch(r"\$\s*sq\.?\s*ft\.?", raw, re.I):
                    printed[j] = evidence("", page_no, [min(w["x0"] for w in group), min(w["top"] for w in group), max(w["x1"] for w in group), max(w["bottom"] for w in group)])
                if m:
                    box = [min(w["x0"] for w in group), min(w["top"] for w in group),
                           max(w["x1"] for w in group), max(w["bottom"] for w in group)]
                    printed[j] = dict(evidence(m[1].replace(" ", ""), page_no, box), raw=raw)
    descriptions = description_fields(lines, ws, page_no, vertical_edges, chars, centers, ac, adj, net)
    # Above VALUE ADJUSTMENTS each comparable occupies its full slot,
    # including the space used for adjustments farther down the page.
    from pdfplumber.utils import extract_words
    upper_patterns = (
        ("address", r"^Address\b"),
        ("proximity", r"^Proximity to Subject\b"),
        ("sale", r"^Sale Price\s+\$"),
        ("ppsf", r"^Sale Price/Gross Liv"),
        ("dataSource", r"^Data Source\(s\)"),
        ("verificationSource", r"^Verification Source\(s\)"),
    )
    upper = []
    for key, pattern in upper_patterns:
        matches = [l for l in lines[start+1:] if l["top"] < adj["top"]
                   and re.match(pattern, clean(l["text"]), re.I)]
        if len(matches) == 1:
            upper.append((key, matches[0]))
    upper.sort(key=lambda item: item[1]["top"])
    if len(upper) == len(upper_patterns):
        y = (sale["top"] + sale["bottom"]) / 2
        borders = sorted(e["x0"] for e in vertical_edges if e["top"] <= y <= e["bottom"])
        lefts = [[x for x in borders if x < c] for c in centers]
        rights = [x for x in borders if x > ac[-1]]
        if all(lefts) and rights:
            bounds = [max(xs) for xs in lefts] + [min(rights)]
            if all(40 <= b-a <= 160 for a,b in zip(bounds,bounds[1:])):
                for j, (key, line) in enumerate(upper):
                    if key in ("sale", "ppsf"):
                        continue
                    top = line["top"] - 2
                    bottom = (upper[j+1][1]["top"] if j+1 < len(upper) else adj["top"]) - 2
                    for i in range(4):
                        left = bounds[i]
                        if key == "address" and i == 0:
                            address_labels = [w for w in ws if w["text"].lower() == "address"
                                      and w["x0"] < bounds[0]
                                      and abs(w["top"] - line["top"]) <= 2]
                            if not address_labels:
                                continue
                            left = min(address_labels, key=lambda w:w["x0"])["x1"] + 0.5
                        box = [left, top, bounds[i+1], bottom]
                        selected = extract_words(words(chars, box), x_tolerance=2) if chars else words(ws, box)
                        if key == "address":
                            # ACI prints street addresses on a separate baseline
                            # above the Address label (the city/state/ZIP row).
                            # Recover the street only within this slot's physical
                            # header-to-label band, excluding the header itself.
                            street_left = min(address_labels, key=lambda w:w["x0"])["x0"]-2 if i == 0 else bounds[i]
                            street_box = [street_left, header_bbox[3]+1, bounds[i+1], top]
                            if street_box[3] > street_box[1]:
                                street = extract_words(words(chars, street_box), x_tolerance=2) if chars else words(ws, street_box)
                                if street:
                                    selected = list(street) + list(selected)
                                    box = [min(box[0],street_box[0]),street_box[1],box[2],box[3]]
                        # Cluster by baseline before sorting horizontally.
                        rows = []
                        for w in sorted(selected, key=lambda w:w["top"]):
                            if not rows or abs(w["top"] - rows[-1][0]["top"]) > 3:
                                rows.append([])
                            rows[-1].append(w)
                        raw = clean(" ".join(w["text"] for row in rows for w in sorted(row, key=lambda w:w["x0"])))
                        descriptions[i][key] = dict(raw=raw, value=raw or None,
                            status="extracted" if raw else "missing", page=page_no, bbox=box)

    comps = []
    for i in range(3):
        ne, ve, gross = totals(i)
        if numbers[0] > 1 and amounts[i+1] is None and areas[i+1]["status"] == "missing":
            # Do not fabricate a comparable from a template-only text layer.
            # A blank sale price is not enough: scan the entire printed grid
            # column for content beyond the known template tokens.
            # Currency markers are interior to each slot. Require actual
            # vertical grid borders before excluding any source slot.
            y = (sale["top"]+sale["bottom"])/2
            borders = sorted(e["x0"] for e in vertical_edges if e["top"] <= y <= e["bottom"])
            before = [x for x in borders if x < centers[i+1]]
            after = [x for x in borders if x > ac[i]]
            if not before or not after or adjusted is None:
                return None
            left, right = max(before), min(after)
            if not 100 <= right-left <= 160:
                return None
            slot_words = words(ws, (left, header_bbox[3]+1, right, adjusted["bottom"]+2))
            template_words = {"DESCRIPTION", "+(-)", "$", "Adjustment", "sq.ft.", "sq.", "ft.",
                              "Total", "Bdrms.", "Baths", "+", "-", "Net", "Gross", "Adj.", "%"}
            # ACI can print zero totals and a default plus checkbox even when
            # the entire comparable slot is empty. Accept only the complete
            # observed default pattern in the three independently anchored
            # total rows, never arbitrary zeros or marks elsewhere.
            default_rows = {}
            if pct is not None:
                default_patterns = (
                    (net, r"X \+ - \$ 0", {"X", "0"}),
                    (pct, r"Net Adj\. 0\.0 %", {"0.0"}),
                    (adjusted, r"Gross Adj\. 0\.0 % \$ 0", {"0.0", "0"}),
                )
                if all(re.fullmatch(pattern, " ".join(w["text"] for w in region(line, i)[0]))
                       for line, pattern, _ in default_patterns):
                    default_rows = {word["text"]: [] for line, _, tokens in default_patterns
                                    for word in region(line, i)[0] if word["text"] in tokens}
                    for line, _, tokens in default_patterns:
                        for word in region(line, i)[0]:
                            if word["text"] in tokens:
                                default_rows[word["text"]].append(word)
            def allowed_empty_word(w):
                if w["top"] < adj["top"]-2:
                    return w["text"] in {"$", "sq.ft.", "sq.", "ft."}
                return w["text"] in template_words or w in default_rows.get(w["text"], [])
            if not all(allowed_empty_word(w) for w in slot_words):
                return None
            continue
        comps.append(dict(number=numbers[i], numberEvidence=dict(raw=header_raw, value=numbers[i],
            status="extracted", page=page_no, bbox=header_bbox),
            fields=dict(salePrice=from_word(amounts[i+1]), grossLivingArea=areas[i+1],
                        netAdjustment=ne, adjustedValue=ve, pricePerSqFt=printed[i+1]), descriptions=descriptions[i+1], adjustments=individual(i), grossAdjustmentPercent=gross))
    return dict(subject=areas[0], subjectDescriptions=descriptions[0], comps=comps, partial=True, subjectSalePrice=from_word(amounts[0]), subjectPricePerSqFt=printed[0])


# Explicit labels only; do not substitute the sales comparison indicated value.
SUMMARY = {
    "subject": re.compile(r"^(?:above grade finished area|gross living area)\s*:\s*(.*)$", re.I),
    "value": re.compile(r"^(?:final opinion of market value|appraised value)\s*:\s*(.*)$", re.I),
}

LEGACY_VALUE = re.compile(
    rf"^(?:.*\breport is\s+)?(\$\s*{NUMBER})\s*,?\s+as of\b.*$", re.I)



def first_page_fields(page, page_no):
    """Extract a limited set of anchored first-page fields; never score them."""
    specs = (
        ("taxYear", "Tax Year", "R.E. Taxes", 65, r"\d{4}"),
        ("contractPrice", "Contract Price", "Date of Contract", 90, None),
        ("yearBuilt", "Year Built", "Evidence of Infestation", 65, r"\d{4}"),
        ("effectiveAge", "Effective Age (Yrs)", "Dampness", 45, r"\d{1,3}"),
    )
    def anchors(label):
        if label == "Finished area above grade":
            return page.search(r"Finished area\s*above\s*grade", regex=True) or []
        return page.search(label, regex=False) or []
    if not anchors("Borrower") or not all(len(anchors(label)) == 1 for label in (
            "Property Address", "Contract Price", "Year Built",
            "Finished area above grade")):
        return None
    result = {}
    for key, label, next_label, max_width, pattern in specs:
        matches = anchors(label)
        if len(matches) != 1:
            result[key] = dict(raw="", value=None, status="ambiguous" if matches else "missing", page=page_no, bbox=None)
            continue
        m = matches[0]
        right = min(m["x1"] + max_width, page.width)
        neighbors = [v["x0"] for v in anchors(next_label)
                     if v["x0"] > m["x1"] and abs(v["top"] - m["top"]) <= 3]
        if neighbors:
            right = min(right, min(neighbors))
        chars = sorted((c for c in page.chars
                        if c["x0"] >= m["x1"] - 0.1 and c["x1"] <= right + 0.01
                        and abs(c["top"] - m["top"]) <= 3
                        and c["text"].strip()), key=lambda c: c["x0"])
        raw = ""
        previous = None
        for c in chars:
            if previous is not None and c["x0"] - previous["x1"] > 2:
                raw += " "
            raw += c["text"]
            previous = c
        box = [min(c["x0"] for c in chars), min(c["top"] for c in chars),
               max(c["x1"] for c in chars), max(c["bottom"] for c in chars)] if chars else None
        if pattern is None:
            e = evidence(raw, page_no, box)
        else:
            valid = bool(re.fullmatch(pattern, raw))
            e = dict(raw=raw, value=raw if valid else None,
                     status="extracted" if valid else ("ambiguous" if raw else "missing"),
                     page=page_no, bbox=[round(v, 3) for v in box] if box else None)
        if key == "contractPrice" and re.fullmatch(r"\$?\s*N\s*/\s*A", raw, re.I):
            e.update(value=None, status="missing", reason="explicit_not_applicable")
        result[key] = e
    return result



def first_page_subject_fields(page, page_no):
    """Read subject rows anchored to the first-page property address label."""
    start = page.search("Property Address", regex=False) or []
    if len(start) != 1:
        return {}
    top = start[0]["top"]
    specs = (
        ("propertyAddress", "Property Address", "City", 0),
        ("city", "City", "State", 0),
        ("state", "State", "Zip Code", 0),
        ("zipCode", "Zip Code", None, 0),
        ("county", "County", None, 1),
        ("legalDescription", "Legal Description", None, 2),
        ("parcelNumber", "Parcel", "Tax Year", 3),
        ("realEstateTaxes", "R.E. Taxes", None, 3),
        ("neighborhoodName", "Neighborhood Name", "Map Reference", 4),
        ("mapReference", "Map Reference", "Census Tract", 4),
        ("censusTract", "Census Tract", None, 4),
    )
    def matches(label, row):
        return sorted((m for m in page.search(label, regex=False) or []
                       if abs(m["top"] - (top + row * 12)) <= 3),
                      key=lambda m: m["x0"])
    result = {}
    for key, label, next_label, row in specs:
        candidates = matches(label, row)
        if not candidates:
            result[key] = dict(raw="", value=None, status="missing", page=page_no, bbox=None)
            continue
        m = candidates[0]
        right = page.width - 20
        if next_label:
            neighbors = [v["x0"] for v in matches(next_label, row)
                         if v["x0"] > m["x1"] and abs(v["top"] - m["top"]) <= 3]
            if not neighbors:
                result[key] = dict(raw="", value=None, status="ambiguous", page=page_no, bbox=None)
                continue
            right = min(neighbors)
        chars = sorted((c for c in page.chars
                        if c["x0"] >= m["x1"] - 0.1 and c["x1"] <= right + 0.01
                        and abs(c["top"] - m["top"]) <= 3), key=lambda c: c["x0"])
        raw = ""
        previous = None
        for c in chars:
            if previous and c["x0"] - previous["x1"] > 2:
                raw += " "
            raw += c["text"]
            previous = c
        raw = raw.strip()
        box = [min(c["x0"] for c in chars), min(c["top"] for c in chars),
               max(c["x1"] for c in chars), max(c["bottom"] for c in chars)] if chars else None
        if key == "realEstateTaxes":
            result[key] = evidence(raw, page_no, box, signed=True)
            if result[key]["value"] is not None and Decimal(result[key]["value"]) < 0:
                result[key].update(value=None, status="ambiguous")
            continue
        value = clean(raw)
        if key == "parcelNumber":
            value = value.removeprefix("#").strip()
        valid = bool(value)
        if key == "zipCode":
            valid = bool(re.fullmatch(r"\d{5}(?:-\d{4})?", value))
        elif key == "state":
            valid = bool(re.fullmatch(r"[A-Z]{2}", value))
        elif key == "censusTract":
            valid = bool(re.fullmatch(r"\d{1,6}(?:\.\d{2})?", value))
        result[key] = dict(raw=raw, value=value if valid else None,
                           status="extracted" if valid else ("ambiguous" if raw else "missing"),
                           page=page_no, bbox=[round(v, 3) for v in box] if box else None)
    return result



def first_page_subject_contract_checkboxes(page, page_no):
    """Read printed choices, not inferred assignment/contract facts.

    Require distinct, verified boxes beside every label within its
    anchored first-page row. Unknown or multiple marks abstain; an
    unmarked group does not imply No or not applicable.
    """
    starts = page.search("Property Address", regex=False) or []
    if len(starts) != 1:
        return {}
    top = starts[0]["top"]
    rects = checkbox_rectangles(page, include_rounded=True)
    result = {}

    def row(label, offset):
        matches = [m for m in page.search(label, regex=False) or []
                   if abs(m["top"] - top - offset) <= 5]
        return matches[0] if len(matches) == 1 else None

    def control(anchor, pattern, left, right):
        labels = [m for m in page.search(pattern, regex=True) or []
                  if abs(m["top"] - anchor["top"]) <= 2
                  and left <= m["x0"] <= right]
        if len(labels) != 1:
            return None
        label = labels[0]
        candidates = [r for r in rects
                      if abs(r["top"] - label["top"]) <= (3 if rounded_checkbox_border(r) else 2)
                      and 0 <= label["x0"] - r["x1"] <= 7]
        if len(candidates) != 1:
            return None
        r = candidates[0]
        selected, mark, status = detect_checkbox_mark(page, r)
        return dict(bbox=[r[k] for k in ("x0","top","x1","bottom")],
                    selected=selected, mark=mark, status=status)

    def group(key, anchor, options, left, right):
        if anchor is None:
            return
        boxes = []
        used = set()
        for value, pattern in options:
            item = control(anchor, pattern, left, right)
            if item is None or tuple(item["bbox"]) in used:
                break
            used.add(tuple(item["bbox"]))
            boxes.append(dict(option=value, **item))
        selected = [b for b in boxes if b["selected"] is True]
        complete = len(boxes) == len(options) and all(b["status"] == "extracted" for b in boxes)
        valid = complete and len(selected) == 1
        result[key] = dict(value=selected[0]["option"] if valid else None,
                           raw=selected[0]["mark"] if valid else "",
                           status="extracted" if valid else
                                  ("missing" if complete and not selected else "ambiguous"),
                           page=page_no, bbox=selected[0]["bbox"] if valid else None,
                           options=boxes)

    def literal(*labels):
        return tuple((label, r"\b" + re.escape(label) + r"(?!\w)") for label in labels)

    def after(key, label, offset, options):
        anchor = row(label, offset)
        if anchor is not None:
            group(key, anchor, options, anchor["x1"], page.width)

    occupant = row("Occupant", 57)
    assessments = row("Special Assessments", 57)
    if occupant is not None and assessments is not None:
        group("occupancy", occupant, literal("Owner", "Tenant", "Vacant"),
              occupant["x1"], assessments["x0"])
        pud = control(occupant, r"\bPUD\b", assessments["x1"], page.width)
        if pud:
            result["pud"] = dict(value=pud["selected"], raw=pud["mark"],
                                 status=pud["status"], page=page_no, bbox=pud["bbox"])
        group("hoaFrequency", occupant, literal("per year", "per month"),
              assessments["x1"], page.width)
    after("propertyRights", "Property Rights Appraised", 69,
          (*literal("Fee Simple", "Leasehold"), ("Other", r"\bOther\s*\(describe\)")))
    after("assignmentType", "Assignment Type", 80,
          (*literal("Purchase Transaction", "Refinance Transaction"),
           ("Other", r"\bOther\s*\(describe\)")))
    after("offeredForSale", "Is the subject property currently offered", 103,
          literal("Yes", "No"))
    analyzed = row("did not analyze", 138)
    if analyzed is not None:
        group("contractAnalyzed", analyzed,
              (("Did", r"\bdid\b(?!\s+not)"), ("Did Not", r"\bdid\s+not\b")),
              0, analyzed["x0"] + 1)
    after("sellerOwnerOfRecord", "Is the property seller", 172, literal("Yes", "No"))
    after("financialAssistance", "Is there any financial assistance", 184, literal("Yes", "No"))
    return result


def first_page_above_grade(page, page_no):
    labels = ("Finished area above grade contains:", "Rooms", "Bedrooms", "Bath(s)",
              "Square Feet of Gross Living Area Above Grade")
    start = page.search(r"Finished area\s*above\s*grade contains:", regex=True) or []
    if len(start) != 1:
        return {}
    anchors = [start[0]]
    for label in labels[1:]:
        matches = [m for m in page.search(label, regex=False) or []
                   if abs(m["top"] - start[0]["top"]) <= 3
                   and m["x0"] > anchors[-1]["x1"]]
        if len(matches) != 1:
            return {}
        anchors.append(matches[0])
    result = {}
    for i, key in enumerate(("totalRooms", "bedrooms", "bathrooms", "grossLivingArea")):
        left, right = anchors[i]["x1"], anchors[i+1]["x0"]
        chars = sorted((c for c in page.chars
                        if c["x0"] >= left - 0.1 and c["x1"] <= right + 0.1
                        and abs(c["top"] - start[0]["top"]) <= 3
                        and c["text"].strip()), key=lambda c: c["x0"])
        raw = "".join(c["text"] for c in chars)
        box = [min(c["x0"] for c in chars), min(c["top"] for c in chars),
               max(c["x1"] for c in chars), max(c["bottom"] for c in chars)] if chars else None
        if key == "grossLivingArea":
            result[key] = evidence(raw, page_no, box, area=True)
        else:
            pattern = r"\d+(?:\.\d)?" if key == "bathrooms" else r"\d+"
            valid = bool(re.fullmatch(pattern, raw))
            result[key] = dict(raw=raw, value=raw if valid else None,
                               status="extracted" if valid else ("ambiguous" if raw else "missing"),
                               page=page_no, bbox=[round(v, 3) for v in box] if box else None)
    return result



def cross_page_checks(out):
    """Compare verified subject evidence only within an unambiguous report."""
    checks = []
    def verified(e):
        if not isinstance(e, dict) or e.get("status") != "extracted" or e.get("value") is None:
            return False
        page, box = e.get("page"), e.get("bbox")
        return (type(page) is int and page > 0 and isinstance(box, (list, tuple)) and
                len(box) == 4 and all(type(v) in (int, float) and isfinite(v) for v in box) and
                box[0] >= 0 and box[1] >= 0 and box[2] > box[0] and box[3] > box[1])

    def compare(field, first, grid, normalize=lambda v: v):
        if not verified(first) or not verified(grid) or first["page"] == grid["page"]:
            return
        left, right = normalize(first["value"]), normalize(grid["value"])
        if left is None or right is None:
            return
        status = "match" if left == right else "different"
        checks.append(dict(field=field, status=status, firstPage=first, grid=grid))
        if status == "different":
            out["issues"].append(dict(code="cross_page_discrepancy", field=field,
                                      pages=[first["page"], grid["page"]]))

    def address_key(v):
        return clean(re.sub(r"[,]", " ", v.upper())) if isinstance(v, str) and v.strip() else None

    def rights_key(v):
        # Compare only explicit equivalent categories. "Other", qualified
        # interests and shorthand without a verified mapping must abstain.
        text = clean(str(v)).casefold()
        return text if text in ("fee simple", "leasehold") else None

    def integer_key(v):
        text = str(v)
        return int(text) if re.fullmatch(r"\d{1,9}", text) else None

    def bathroom_key(v):
        # UAD bath counts are full.half, not arbitrary decimal quantities.
        # Do not equate malformed 3.10 with 3.1.
        text = str(v)
        if not re.fullmatch(r"\d{1,3}(?:\.\d)?", text):
            return None
        full, _, half = text.partition(".")
        return int(full), int(half or "0")

    def price_key(v):
        text = str(v)
        return Decimal(text) if re.fullmatch(r"\d{1,12}(?:\.\d{1,2})?", text) else None

    def basement_area_cell(cell):
        if not verified(cell):
            return None
        # Both numbers must be well-formed before trusting the total.
        # Keep the original token; never compare finished area to total.
        quantity = r"(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})"
        m = re.fullmatch(rf"({quantity})sf(?:({quantity})sf(?:in|wo|wu)?)?",
                         str(cell["value"]), re.I)
        if not m:
            return None
        return dict(cell, value=str(int(m[1].replace(",", ""))),
                    sourceValue=cell["value"], normalizedUnit="sqft")

    first_pages = out.get("firstPageEvidence", [])
    if len(first_pages) != 1:
        if len(first_pages) > 1:
            # A combined file may contain separate reports. Never pair every
            # first page with every sales grid as though they describe one home.
            pages = sorted({e["page"] for first in first_pages for e in first.values()
                            if isinstance(e, dict) and type(e.get("page")) is int and e["page"] > 0})
            out["issues"].append(dict(code="cross_page_subject_identity_unverified",
                                      pages=pages, firstPageRecords=len(first_pages)))
        return checks

    first = first_pages[0]
    parts = [first.get(k) for k in ("propertyAddress", "city", "state", "zipCode")]
    address = None
    if (all(verified(e) and isinstance(e["value"], str) and e["value"].strip() for e in parts)
            and len({e["page"] for e in parts}) == 1):
        address = dict(value=" ".join(e["value"] for e in parts), raw=" ".join(str(e.get("raw", "")) for e in parts),
                       status="extracted", page=parts[0]["page"],
                       bbox=[min(e["bbox"][0] for e in parts), min(e["bbox"][1] for e in parts),
                             max(e["bbox"][2] for e in parts), max(e["bbox"][3] for e in parts)],
                       components=parts)
    for grid in out.get("subjectDescriptionEvidence", []):
        compare("propertyAddress", address, grid.get("address"), address_key)
        for key in ("totalRooms", "bedrooms"):
            compare(key, first.get(key), grid.get(key), integer_key)
        compare("bathrooms", first.get("bathrooms"), grid.get("bathrooms"), bathroom_key)
        compare("propertyRights", first.get("propertyRights"), grid.get("leasehold"), rights_key)
        compare("basementArea", first.get("basementArea"), basement_area_cell(grid.get("basement")), integer_key)

    # Subject sale price is a useful contract cross-check for a purchase;
    # a refinance/other assignment or unverified choice is not equivalent.
    assignment = first.get("assignmentType")
    contract = first.get("contractPrice")
    if (verified(assignment) and assignment["value"] == "Purchase Transaction" and
            verified(contract) and assignment["page"] == contract["page"]):
        for grid in out.get("subjectPriceEvidence", []):
            compare("contractPrice", contract, grid.get("salePrice"), price_key)
    return checks



def first_page_neighborhood(page, page_no):
    headers = page.search("Neighborhood Characteristics", regex=False) or []
    if len(headers) != 1:
        return {}
    top = headers[0]["top"]
    specs = (
        ("neighborhoodLocation", "Location", ("Urban", "Suburban", "Rural")),
        ("neighborhoodBuiltUp", "Built-Up", ("Over 75%", "25–75%", "Under 25%")),
        ("neighborhoodGrowth", "Growth", ("Rapid", "Stable", "Slow")),
        ("propertyValues", "Property Values", ("Increasing", "Stable", "Declining")),
        ("demandSupply", "Demand/Supply", ("Shortage", "In Balance", "Over Supply")),
        ("marketingTime", "Marketing Time", ("Under 3 mths", "3–6 mths", "Over 6 mths")),
    )
    def norm(v):
        return v.replace("–", "-")
    result = {}
    for key, label, options in specs:
        rows = [m for m in page.search(label, regex=False) or []
                if top < m["top"] < top+45]
        if len(rows) != 1:
            continue
        row = rows[0]
        boxes = []
        for option in options:
            matches = [m for m in page.search(norm(option).replace("-", "[-–]"), regex=True) or []
                       if abs(m["top"]-row["top"]) <= 2 and m["x0"] > row["x1"]
                       and m["x0"]-row["x1"] < 200]
            if len(matches) != 1:
                break
            m = matches[0]
            rects = [r for r in checkbox_rectangles(page, include_rounded=True) if not r.get("fill")
                     and 5 <= r["width"] <= 12 and 5 <= r["height"] <= 12
                     and abs(r["top"]-m["top"]) <= (3 if rounded_checkbox_border(r) else 2)
                     and 0 <= m["x0"]-r["x1"] <= 6]
            if len(rects) != 1:
                break
            r = rects[0]
            box = [r[k] for k in ("x0","top","x1","bottom")]
            selected, mark, status = detect_checkbox_mark(page, r)

            boxes.append(dict(
                option=option,
                bbox=box,
                selected=selected,
                mark=mark,
                status=status,
            ))

        chosen = [b for b in boxes if b["selected"]]
        uncertain = any(b["status"] != "extracted" for b in boxes)
        valid = len(boxes)==3 and len(chosen)==1 and not uncertain
        result[key] = dict(value=chosen[0]["option"] if valid else None,
                           raw=chosen[0]["mark"] if valid else "",
                           status="extracted" if valid else ("ambiguous" if len(chosen)>1 or len(boxes)!=3 or uncertain else "missing"),
                           page=page_no, bbox=chosen[0]["bbox"] if valid else None, options=boxes)
    return result



def first_page_neighborhood_numbers(page, page_no):
    headers = page.search("Neighborhood Characteristics", regex=False) or []
    if len(headers) != 1:
        return {}
    top = headers[0]["top"]
    def anchor(label, low, high, left=0):
        matches = [m for m in page.search(label, regex=False) or []
                   if top+low <= m["top"] <= top+high and m["x0"] >= left]
        return matches[0] if len(matches)==1 else None
    price = anchor("PRICE", 8, 16, page.width*.65)
    age = anchor("AGE", 8, 16, page.width*.7)
    units = anchor("(000)", 18, 29, page.width*.65)
    land = anchor("Present Land Use", -2, 2, page.width*.75)
    if not all((price, age, units, land)):
        return {}
    # The actual first land-use row is the boundary, not the AGE header.
    # Right-aligned ages can extend beyond the header (e.g. 10).
    land_first = anchor("One-Unit", 8, 16, age["x1"])
    if not land_first:
        return {}
    result = {}
    def read(key, row, left, right, kind):
        chars = sorted((c for c in page.chars
                        if c["x0"] >= left-.1 and c["x1"] <= right+.1
                        and abs(c["top"]-row["top"]) <= 3.5
                        and c["text"].strip()), key=lambda c:c["x0"])
        if key == "landUseOther" and chars:
            # A free-text land-use description can precede the percentage.
            # Only a separately positioned terminal percent token is evidence.
            groups = [[chars[0]]]
            for char in chars[1:]:
                if char["x0"] - groups[-1][-1]["x1"] > 8:
                    groups.append([])
                groups[-1].append(char)
            last = "".join(c["text"] for c in groups[-1])
            if len(groups) > 1 and re.fullmatch(r"(?:\d+|[-—]{1,3})%", last):
                chars = groups[-1]
        raw = "".join(c["text"] for c in chars)
        box = [min(c["x0"] for c in chars), min(c["top"] for c in chars),
               max(c["x1"] for c in chars), max(c["bottom"] for c in chars)] if chars else None
        token = raw.removesuffix("%") if kind=="percent" else raw
        value = None
        if re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)", token):
            n = int(token.replace(",", ""))
            if kind != "percent" or n <= 100:
                value = str(n*1000 if kind=="price" else n)
        result[key] = dict(raw=raw, value=value, page=page_no, bbox=box,
                           status="extracted" if value is not None else
                           ("missing" if token in ("", "-", "--", "---", "—") else "ambiguous"))
    for suffix, label in (("Low","Low"),("High","High"),("Predominant","Pred.")):
        row = anchor(label, 30, 65, price["x1"]-3)
        if row:
            read("housingPrice"+suffix, row, price["x0"]-5, row["x0"], "price")
            read("housingAge"+suffix, row, row["x1"], land_first["x0"], "age")
    for key, label in (("OneUnit","One-Unit"),("TwoToFourUnit","2-4 Unit"),
                       ("Multifamily","Multi-Family"),("Commercial","Commercial"),("Other","Other")):
        row = anchor(label, 8, 65, land_first["x0"]-1)
        if row:
            read("landUse"+key, row, row["x1"], page.width-15, "percent")
    return result

def neighborhood_number_checks(fields):
    checks = []
    for prefix in ("housingPrice", "housingAge"):
        keys = [prefix+s for s in ("Low","Predominant","High")]
        cells = [fields.get(k, {}) for k in keys]
        if all(c.get("status")=="extracted" for c in cells):
            values = [int(c["value"]) for c in cells]
            checks.append(dict(field=prefix, status="match" if values==sorted(values) else "different", evidence=cells))
    keys = ["landUse"+s for s in ("OneUnit","TwoToFourUnit","Multifamily","Commercial","Other")]
    cells = [fields.get(k,{}) for k in keys]
    if any(cells):
        total = sum(int(c["value"]) for c in cells if c.get("status")=="extracted")
        complete = all(c.get("status")=="extracted" for c in cells)
        checks.append(dict(field="landUseTotal", total=total, status=("match" if total==100 else "different") if complete else "incomplete", evidence=cells))
    return checks



def first_page_site(page, page_no):
    anchors = page.search("Dimensions", regex=False) or []
    if len(anchors)!=1:
        return {}
    top = anchors[0]["top"]
    def locate(label, low, high, left=0):
        found = [m for m in page.search(label, regex=False) or []
                 if top+low <= m["top"] <= top+high and m["x0"]>=left]
        return found[0] if len(found)==1 else None
    specs = (
        ("siteDimensions","Dimensions","Area",-1,2,0),
        ("siteArea","Area","Shape",-1,2,100),
        ("siteShape","Shape","View",-1,2,100),
        ("siteView","View",None,-1,2,100),
        ("zoningClassification","Specific Zoning Classification","Zoning Description",9,15,0),
        ("zoningDescription","Zoning Description",None,9,15,100),
        ("femaFloodZone","FEMA Flood Zone","FEMA Map #",89,101,0),
        ("femaMapNumber","FEMA Map #","FEMA Map Date",89,101,0),
        ("femaMapDate","FEMA Map Date",None,89,101,0),
    )
    result = {}
    for key,label,next_label,low,high,left in specs:
        row = locate(label,low,high,left)
        if not row:
            continue
        end = locate(next_label,low,high,row["x1"]) if next_label else None
        if next_label and not end:
            continue
        right = end["x0"] if end else page.width-20
        chars = sorted((c for c in page.chars if c["x0"]>=row["x1"]-.1
                        and c["x1"]<=right+.1 and abs(c["top"]-row["top"])<=3.5),
                       key=lambda c:c["x0"])
        raw = ""
        prev = None
        for c in chars:
            if prev is not None and c["x0"]-prev>2:
                raw += " "
            raw += c["text"]
            prev = c["x1"]
        raw = clean(raw)
        box = [min(c["x0"] for c in chars),min(c["top"] for c in chars),
               max(c["x1"] for c in chars),max(c["bottom"] for c in chars)] if chars else None
        e = dict(raw=raw,value=raw or None,status="extracted" if raw else "missing",page=page_no,bbox=box)
        if key=="siteArea" and raw:
            m = re.fullmatch(r"(\d+(?:,\d{3})*(?:\.\d+)?)\s*(sf|sq\.?\s*ft\.?|ac|acres?|acre\(s\))",raw,re.I)
            if m:
                unit = "acre" if m[2].lower().startswith("ac") else "sqft"
                n = Decimal(m[1].replace(",",""))
                e.update(value=format(n*(43560 if unit=="acre" else 1),"f"), originalUnit=unit, normalizedUnit="sqft")
            else:
                e.update(value=None,status="ambiguous")
        result[key]=e
    return result




def first_page_site_checkboxes(page, page_no):
    anchors = page.search("Dimensions", regex=False) or []
    if len(anchors) != 1:
        return {}
    top = anchors[0]["top"]
    result = {}
    specs = (
        ("Zoning Compliance", 20, 28, (("zoningCompliance", ("Legal", "Legal Nonconforming", "No Zoning", "Illegal")),)),
        ("Is the highest and best use", 31, 40, (("highestAndBestUse", ("Yes", "No")),)),
        ("Electricity", 65, 79, (("electricity", ("Public", "Other")), ("water", ("Public", "Other")), ("streetOwnership", ("Public", "Private")))),
        ("Gas", 76, 92, (("gas", ("Public", "Other")), ("sanitarySewer", ("Public", "Other")), ("alleyOwnership", ("Public", "Private")))),
        ("FEMA Special Flood Hazard Area", 89, 103, (("femaSpecialFloodHazardArea", ("Yes", "No")),)),
        ("Are the utilities and off-site improvements", 100, 116, (("typicalUtilities", ("Yes", "No")),)),
        ("Are there any adverse site conditions", 111, 130, (("adverseSiteConditions", ("Yes", "No")),)),
    )
    for label, low, high, groups in specs:
        rows = [m for m in page.search(label, regex=False) or []
                if top+low <= m["top"] <= top+high]
        if len(rows) != 1:
            continue
        row = rows[0]
        rects = sorted((r for r in checkbox_rectangles(page, include_rounded=True) if not r.get("fill")
                        and 5 <= r["width"] <= 12 and 5 <= r["height"] <= 12
                        and abs(r["top"]-row["top"]) <= (3 if rounded_checkbox_border(r) else 2)
                        and r["x0"] > row["x1"]), key=lambda r:r["x0"])
        expected = sum(len(options) for _, options in groups)
        if len(rects) != expected:
            for key, _ in groups:
                result[key] = dict(value=None, raw="", status="ambiguous", page=page_no, bbox=None, options=[])
            continue
        offset = 0
        for key, options in groups:
            boxes = []
            for option, r in zip(options, rects[offset:offset+len(options)]):
                box = [r[k] for k in ("x0","top","x1","bottom")]
                selected, mark, status = detect_checkbox_mark(page, r)

                boxes.append(dict(
                    option=option,
                    bbox=box,
                    selected=selected,
                    mark=mark,
                    status=status,
                ))

            offset += len(options)
            chosen = [b for b in boxes if b["selected"]]
            uncertain = any(b["status"] != "extracted" for b in boxes)
            valid = len(chosen)==1 and not uncertain
            result[key] = dict(value=chosen[0]["option"] if valid else None,
                               raw=chosen[0]["mark"] if valid else "",
                               status="extracted" if valid else ("ambiguous" if chosen or uncertain else "missing"),
                               page=page_no,bbox=chosen[0]["bbox"] if valid else None,options=boxes)
    return result



def first_page_site_descriptions(page, page_no, fields):
    anchors = page.search("Dimensions", regex=False) or []
    if len(anchors)!=1:
        return {}
    top = anchors[0]["top"]
    result = {}
    for key,label,low,high,ownership in (
        ("streetType","Street",65,79,"streetOwnership"),
        ("alleyType","Alley",76,92,"alleyOwnership"),
        ("sanitarySewerDescription","Sanitary Sewer",76,92,"sanitarySewer"),
    ):
        rows = [m for m in page.search(label,regex=False) or []
                if top+low <= m["top"] <= top+high]
        options = fields.get(ownership,{}).get("options",[])
        if len(rows)!=1 or len(options)!=2:
            continue
        row = rows[0]
        left = row["x1"]
        right = options[0]["bbox"][0]
        if key=="sanitarySewerDescription":
            left = options[1]["bbox"][2]
            streets = page.search("Alley",regex=False) or []
            ends = [m for m in streets if abs(m["top"]-row["top"])<=2 and m["x0"]>left]
            if len(ends)!=1:
                continue
            right = ends[0]["x0"]
        chars = sorted((c for c in page.chars if c["x0"]>=left-.1
                        and c["x1"]<=right+.1 and abs(c["top"]-row["top"])<=3.5
                        and c["text"].strip()),key=lambda c:c["x0"])
        raw = ""
        prev = None
        for c in chars:
            if prev is not None and c["x0"]-prev>2:
                raw += " "
            raw += c["text"]
            prev = c["x1"]
        raw = clean(raw)
        box = [min(c["x0"] for c in chars),min(c["top"] for c in chars),
               max(c["x1"] for c in chars),max(c["bottom"] for c in chars)] if chars else None
        result[key] = dict(raw=raw,value=raw or None,status="extracted" if raw else "missing",page=page_no,bbox=box)
    return result




def first_page_improvement_checkboxes(page, page_no):
    anchors = page.search("General Description", regex=False, case=False) or []
    if len(anchors) != 1:
        return {}

    top = anchors[0]["top"]
    result = {}

    specs = (
        ("unitType", (
            ("One", "One"),
            ("One with Accessory Unit", "One with Accessory Unit"),
        )),
        ("propertyAttachmentType", (
            ("Det.", "Detached"),
            ("Att.", "Attached"),
            ("S-Det./End Unit", "Semi-detached/End Unit"),
        )),
        ("constructionStatus", (
            ("Existing", "Existing"),
            ("Proposed", "Proposed"),
            ("Under Const.", "Under Construction"),
        )),
    )

    for key, options in specs:
        boxes = []
        used = set()

        for label, option in options:
            labels = [
                m for m in page.search(
                    r"(?<![\\w-])" + re.escape(label) + r"(?!\\w)",
                    regex=True
                ) or []
                if top + 5 <= m["top"] <= top + 55
                and 25 <= m["x0"] < 170
                and m["x1"] <= 178
            ]

            if key == "unitType" and label == "One":
                accessory = [
                    m for m in page.search(
                        "One with Accessory Unit",
                        regex=False
                    ) or []
                    if top + 5 <= m["top"] <= top + 25
                    and m["x0"] < 170
                ]

                labels = [
                    m for m in labels
                    if not any(
                        abs(m["x0"] - a["x0"]) < 1
                        and abs(m["top"] - a["top"]) < 1
                        for a in accessory
                    )
                ]

            if len(labels) != 1:
                continue

            m = labels[0]

            rects = [
                r for r in checkbox_rectangles(page, include_rounded=True)
                if not r.get("fill")
                and 5 <= r["width"] <= 12
                and 5 <= r["height"] <= 12
                and 0 <= m["x0"] - r["x1"] <= 7
                and abs(r["top"] - m["top"]) <= 3
                and tuple(
                    r[k] for k in (
                        "x0", "top", "x1", "bottom"
                    )
                ) not in used
            ]

            if len(rects) != 1:
                continue

            r = rects[0]
            bbox = [r[k] for k in (
                "x0", "top", "x1", "bottom"
            )]

            used.add(tuple(bbox))

            selected, mark, status = detect_checkbox_mark(page, r)

            boxes.append(dict(
                option=option,
                bbox=bbox,
                selected=selected,
                mark=mark,
                status=status,
            ))

        chosen = [b for b in boxes if b["selected"]]
        complete = len(boxes) == len(options)
        uncertain = any(b["status"] != "extracted" for b in boxes)
        valid = complete and len(chosen) == 1 and not uncertain

        result[key] = dict(
            value=chosen[0]["option"] if valid else None,
            raw=chosen[0]["mark"] if valid else "",
            status=(
                "extracted" if valid else
                "ambiguous" if not complete or chosen or uncertain
                else "missing"
            ),
            page=page_no,
            bbox=chosen[0]["bbox"] if valid else None,
            options=boxes,
        )

    return result



def first_page_foundation_checkboxes(page, page_no):
    anchors = page.search(
        "General Description", regex=False, case=False
    ) or []

    if len(anchors) != 1:
        return {}

    top = anchors[0]["top"]

    specs = (
        ("foundationSlab", "Concrete Slab"),
        ("foundationCrawlSpace", "Crawl Space"),
        ("foundationFullBasement", "Full Basement"),
        ("foundationPartialBasement", "Partial Basement"),
        ("basementOutsideEntry", "Outside Entry/Exit"),
        ("basementSumpPump", "Sump Pump"),
        ("evidenceOfInfestation", "Infestation"),
        ("evidenceOfDampness", "Dampness"),
        ("evidenceOfSettlement", "Settlement"),
    )

    return extract_independent_checkboxes(
        page, page_no, top,
        [
            (key, label, (165, 310, 5, 90))
            for key, label in specs
        ]
    )



def first_page_attic_hvac_checkboxes(page, page_no):
    anchors = page.search(
        "General Description", regex=False, case=False
    ) or []

    if len(anchors) != 1:
        return {}

    top = anchors[0]["top"]

    specs = (
        ("atticNone", "None", (25, 160, 90, 108)),
        ("atticDropStair", "Drop Stair", (25, 160, 100, 118)),
        ("atticStairs", "Stairs", (25, 160, 100, 118)),
        ("atticFloor", "Floor", (25, 160, 110, 130)),
        ("atticScuttle", "Scuttle", (25, 160, 110, 130)),
        ("atticFinished", "Finished", (25, 160, 123, 141)),
        ("atticHeated", "Heated", (25, 160, 123, 141)),
        ("heatingFWA", "FWA", (165, 310, 90, 108)),
        ("heatingHWBB", "HWBB", (165, 310, 90, 108)),
        ("heatingRadiant", "Radiant", (165, 310, 90, 108)),
        ("heatingOther", "Other", (165, 220, 100, 118)),
        ("coolingCentral", "Central Air Conditioning", (165, 310, 110, 130)),
        ("coolingIndividual", "Individual", (165, 310, 123, 141)),
        ("coolingOther", "Other", (230, 310, 123, 141)),
    )

    return extract_independent_checkboxes(
        page, page_no, top, specs
    )



def first_page_parking_amenity_checkboxes(page, page_no):
    anchors = page.search(
        "General Description", regex=False, case=False
    ) or []

    if len(anchors) != 1:
        return {}

    top = anchors[0]["top"]

    specs = (
        ("parkingNone", "None", (520, 560, 67, 78)),
        ("parkingDriveway", "Driveway", (470, 515, 78, 90)),
        ("parkingGarage", "Garage", (470, 515, 101, 116)),
        ("parkingCarport", "Carport", (470, 520, 112, 128)),
        ("garageAttached", "Att.", (470, 500, 124, 141)),
        ("garageDetached", "Det.", (515, 540, 124, 141)),
        ("garageBuiltIn", "Built-in", (555, 595, 124, 141)),
        ("amenityFireplace", "Fireplace(s)", (320, 375, 101, 116)),
        ("amenityWoodstove", "Woodstove(s)", (395, 455, 90, 103)),
        ("amenityFence", "Fence", (395, 430, 101, 116)),
        ("amenityPatioDeck", "Patio/Deck", (320, 375, 112, 128)),
        ("amenityPorch", "Porch", (395, 430, 112, 128)),
        ("amenityPool", "Pool", (320, 350, 124, 141)),
        ("amenityOther", "Other", (395, 430, 124, 141)),
    )

    pool_labels = [
        m for m in page.search("Pool", regex=False) or []
        if 320 <= m["x0"] <= 350
        and top + 124 <= m["top"] <= top + 141
    ]

    if len(pool_labels) == 1:
        pool_y = pool_labels[0]["top"] - top

        specs = tuple(
            (key, label, (395, 430, pool_y - 2, pool_y + 2))
            if key == "amenityOther"
            else (key, label, bounds)
            for key, label, bounds in specs
        )

    else:
        specs = tuple(
            item for item in specs
            if item[0] != "amenityOther"
        )

    result = extract_independent_checkboxes(
        page, page_no, top, specs
    )

    if len(pool_labels) != 1:
        result["amenityOther"] = dict(
            value=None,
            raw="",
            status="ambiguous" if pool_labels else "missing",
            page=page_no,
            bbox=None,
        )

    return result


def first_page_appliance_checkboxes(page, page_no):
    anchors = page.search(
        "General Description", regex=False, case=False
    ) or []

    if len(anchors) != 1:
        return {}

    top = anchors[0]["top"]

    specs = (
        ("applianceRefrigerator", "Refrigerator", 70, 116),
        ("applianceRangeOven", "Range/Oven", 125, 175),
        ("applianceDishwasher", "Dishwasher", 180, 225),
        ("applianceDisposal", "Disposal", 230, 270),
        ("applianceMicrowave", "Microwave", 275, 322),
        ("applianceWasherDryer", "Washer/Dryer", 320, 385),
        ("applianceOther", "Other", 380, 425),
    )

    row_labels = [
        m for m in page.search(
            "Refrigerator", regex=False
        ) or []
        if 70 <= m["x0"] <= 90
        and top + 135 <= m["top"] <= top + 156
    ]

    if len(row_labels) != 1:
        return {
            key: dict(
                value=None,
                raw="",
                status="ambiguous" if row_labels else "missing",
                page=page_no,
                bbox=None,
            )
            for key, _, _, _ in specs
        }

    row_y = row_labels[0]["top"] - top

    row_specs = tuple(
        (key, label, (xmin, xmax, row_y - 2, row_y + 2))
        for key, label, xmin, xmax in specs
    )

    return extract_independent_checkboxes(
        page, page_no, top, row_specs
    )



def rounded_checkbox_border(obj):
    """Recognize a closed, unfilled rounded-square outline, not a mark.

    ACI uses four straight sides joined by cubic corner curves. Require
    every side on its corresponding bound and all corner controls confined
    to that corner. Other curve shapes remain unsupported.
    """
    if (not obj.get("stroke") or obj.get("fill")
            or not 5 <= obj["width"] <= 12
            or not 5 <= obj["height"] <= 12
            or abs(obj["width"] - obj["height"]) > .65):
        return False
    path = obj.get("path") or []
    if tuple(cmd[0] for cmd in path) != ("m", "c", "l", "c", "l", "c", "l", "c", "h"):
        return False
    x0, y0, x1, y1 = (obj[k] for k in ("x0", "top", "x1", "bottom"))
    margin = min(obj["width"], obj["height"]) * .25
    tol = .12
    def on(value, bound):
        return abs(value - bound) <= tol
    def corner(point, x, y):
        return abs(point[0] - x) <= margin and abs(point[1] - y) <= margin
    corners = ((x1, y0), (x0, y0), (x0, y1), (x1, y1))
    if any(len(path[i]) != (4 if i % 2 else 2) for i in range(8)):
        return False
    # The closing segment supplies the fourth side.
    for i, (x, y) in enumerate(corners):
        start, curve = path[2*i][-1], path[2*i+1][1:]
        if not all(corner(pt, x, y) for pt in (start, *curve)):
            return False
        end = curve[-1]
        if i % 2 == 0:
            if not on(start[0], x) or not on(end[1], y):
                return False
        elif not on(start[1], y) or not on(end[0], x):
            return False
        next_start = path[2*((i+1)%4)][-1]
        if i % 2 == 0:
            if not on(next_start[1], y) or abs(next_start[0] - end[0]) < obj["width"] * .5:
                return False
        elif not on(next_start[0], x) or abs(next_start[1] - end[1]) < obj["height"] * .5:
            return False
    return True


def checkbox_rectangles(page, include_rounded=False):
    """Return native or verified four-line checkbox borders."""
    native = [r for r in page.rects if not r.get("fill")
              and 5 <= r["width"] <= 12 and 5 <= r["height"] <= 12]
    rounded = [r for r in page.curves if rounded_checkbox_border(r)] if include_rounded else []
    if native:
        return native + rounded
    cached = getattr(page, "_verified_checkbox_rectangles", None)
    if cached is not None:
        return cached + rounded
    horizontal, vertical = set(), set()
    for line in page.lines:
        if not line.get("stroke") or line.get("fill"):
            continue
        x0, top, x1, bottom = (round(line[k], 2) for k in ("x0", "top", "x1", "bottom"))
        width, height = x1-x0, bottom-top
        if 5 <= width <= 12 and abs(height) <= 0.05:
            horizontal.add((x0, x1, top))
        elif 5 <= height <= 12 and abs(width) <= 0.05:
            vertical.add((x0, top, bottom))
    def close(a, b):
        return abs(a-b) <= 0.12
    boxes = {}
    for x0, x1, top in sorted(horizontal):
        for vx, vt, bottom in sorted(vertical):
            if not close(vx, x0) or not close(vt, top):
                continue
            height, width = bottom-top, x1-x0
            if not 5 <= height <= 12 or abs(width-height) > 0.6:
                continue
            if not any(close(rx,x1) and close(rt,top) and close(rb,bottom) for rx,rt,rb in vertical):
                continue
            if not any(close(bx0,x0) and close(bx1,x1) and close(by,bottom) for bx0,bx1,by in horizontal):
                continue
            boxes[(x0,top,x1,bottom)] = dict(x0=x0,top=top,x1=x1,bottom=bottom,width=width,height=height,fill=False,stroke=True,object_type="line_checkbox")
    result = list(boxes.values())
    page._verified_checkbox_rectangles = result
    return result + rounded


def detect_checkbox_mark(page, r):
    keys = ("x0", "top", "x1", "bottom")
    supported = ("√", "✓", "✔", "X", "x", "☒", "×")

    chars = [
        c for c in page.chars
        if c["text"].strip()
        and r["x0"] <=
            (c["x0"] + c["x1"]) / 2 <= r["x1"]
        and r["top"] - 1 <=
            (c["top"] + c["bottom"]) / 2
            <= r["bottom"] + 1.5
    ]

    raw = "".join(c["text"] for c in chars)

    if any(c["text"] not in supported for c in chars):
        return None, raw, "ambiguous"

    directions = set()
    unknown = []

    def overlaps_interior(obj):
        return (
            obj["x0"] < r["x1"] - 1
            and obj["x1"] > r["x0"] + 1
            and obj["top"] < r["bottom"] - 1
            and obj["bottom"] > r["top"] + 1
        )

    for line in page.lines:
        if not overlaps_interior(line):
            continue

        pts = line.get("pts", [])

        if (
            line["width"] > 4
            and line["height"] > 4
            and all(abs(line[k] - r[k]) <= .8 for k in keys)
            and len(pts) == 2
        ):
            dx = pts[1][0] - pts[0][0]
            dy = pts[1][1] - pts[0][1]

            if dx and dy:
                directions.add(dx * dy > 0)
                continue

        unknown.append("unsupported_line")

    for obj in page.rects:
        if not overlaps_interior(obj):
            continue

        if not obj.get("fill") and all(
            abs(obj[k] - r[k]) <= .8 for k in keys
        ):
            continue

        # An unfilled enclosing rectangle contributes
        # only its perimeter, not its interior.
        if not obj.get("fill") and obj.get("stroke"):
            margin = float(obj.get("linewidth") or 0) / 2 + 1

            encloses_checkbox = (
                obj["x0"] < r["x0"] - margin
                and obj["x1"] > r["x1"] + margin
                and obj["top"] < r["top"] - margin
                and obj["bottom"] > r["bottom"] + margin
            )

            if encloses_checkbox:
                continue

        unknown.append("unsupported_rectangle")

    for obj in page.curves:
        # Ignore only the exact, verified border; other curves remain unknown.
        if obj is r and rounded_checkbox_border(obj):
            continue
        if overlaps_interior(obj):
            unknown.append("unsupported_curve")

    for obj in page.images:
        if overlaps_interior(obj):
            unknown.append("image_overlap")

    if unknown:
        return None, raw or ",".join(sorted(set(unknown))), "ambiguous"

    if directions and len(directions) != 2:
        return None, raw or "partial_graphical_mark", "ambiguous"

    if raw:
        return True, raw, "extracted"

    if len(directions) == 2:
        return True, "graphical_x", "extracted"

    return False, "", "extracted"


def extract_independent_checkboxes(
    page, page_no, top, specs
):
    result = {}
    used = set()

    for key, label, bounds in specs:
        xmin, xmax, ymin, ymax = bounds
        field = dict(
            value=None,
            raw="",
            status="missing",
            page=page_no,
            bbox=None,
        )

        result[key] = field

        labels = [
            m for m in page.search(
                label, regex=False, case=False
            ) or []
            if top + ymin <= m["top"] <= top + ymax
            and xmin <= m["x0"] <= xmax
            and m["x1"] <= xmax + 5
        ]

        if len(labels) != 1:
            if labels:
                field["status"] = "ambiguous"
            continue

        m = labels[0]

        rects = [
            r for r in checkbox_rectangles(page, include_rounded=True)
            if not r.get("fill")
            and 5 <= r["width"] <= 12
            and 5 <= r["height"] <= 12
            and xmin - 15 <= r["x0"] <= xmax
            and 0 <= m["x0"] - r["x1"] <= 7
            and abs(r["top"] - m["top"]) <= 3
            and tuple(
                r[k] for k in (
                    "x0", "top", "x1", "bottom"
                )
            ) not in used
        ]

        if len(rects) != 1:
            field["status"] = "ambiguous"
            continue

        r = rects[0]

        bbox = [
            r[k] for k in (
                "x0", "top", "x1", "bottom"
            )
        ]

        used.add(tuple(bbox))

        selected, mark, status = detect_checkbox_mark(page, r)

        field.update(
            value=selected,
            raw=mark,
            status=status,
            bbox=bbox,
        )

    return result


def first_page_improvement_materials(page, page_no):
    anchors = page.search("General Description", regex=False, case=False) or []
    if len(anchors)!=1:
        return {}
    top = anchors[0]["top"]
    # ACI uses the same improvement rows with a slightly shifted right
    # column. Resolve its boundary from the printed header when available.
    interiors = [m for m in page.search("INTERIOR", regex=False, case=False) or []
                 if abs(m["top"] - top) <= 2 and 455 <= m["x0"] <= 475]
    interior_left = interiors[0]["x0"] if len(interiors) == 1 else 465
    result = {}
    specs = (
        ("stories","# of Stories",0,170,20,28,None,"number"),
        ("designStyle","Design (Style)",0,170,55,66,None,"text"),
        ("basementArea","Basement Area",170,310,32,40,"sq","integer"),
        ("basementFinishPct","Basement Finish",170,310,44,53,"%","percent"),
        ("foundationWalls","Foundation Walls",310,465,10,15,None,"text"),
        ("exteriorWalls","Exterior Walls",310,465,20,28,None,"text"),
        ("roofSurface","Roof Surface",310,465,32,40,None,"text"),
        ("guttersDownspouts","Gutters & Downspouts",310,465,44,53,None,"text"),
        ("windowType","Window Type",310,465,55,66,None,"text"),
        ("stormSashInsulated","Storm Sash/Insulated",310,465,67,78,None,"text"),
        ("screens","Screens",310,465,79,90,None,"text"),
        ("floors","Floors",465,600,10,15,None,"text"),
        ("interiorWalls","Walls",465,600,20,28,None,"text"),
        ("trimFinish","Trim/Finish",465,600,32,40,None,"text"),
        ("bathFloor","Bath Floor",465,600,44,53,None,"text"),
        ("bathWainscot","Bath Wainscot",465,600,55,66,None,"text"),
        ("drivewayCapacity","# of Cars",515,600,79,90,None,"integer"),
        ("drivewaySurface","Driveway Surface",465,600,90,104,None,"text"),
        ("garageCapacity","# of Cars",515,600,102,116,None,"integer"),
        ("carportCapacity","# of Cars",515,600,114,128,None,"integer"),
        ("heatingFuel","Fuel",240,310,102,116,None,"text"),
        ("fireplaceCount","Fireplace(s) #",310,393,102,116,None,"integer"),
        ("woodstoveCount","Woodstove(s) #",390,465,90,104,None,"integer"),
        ("fenceDescription","Fence",390,465,102,116,None,"text"),
        ("patioDeckDescription","Patio/Deck",310,393,114,128,None,"text"),
    )
    for key,label,xmin,xmax,lo,hi,end,kind in specs:
        if xmin == 465:
            xmin = interior_left - 0.1
        if xmax == 465:
            xmax = interior_left
        rows = [m for m in page.search(label,regex=False,case=False) or []
                if xmin<=m["x0"]<xmax and top+lo<=m["top"]<=top+hi]
        capacity_anchors = {
            "drivewayCapacity": ("Driveway", 78, 90),
            "garageCapacity": ("Garage", 101, 116),
            "carportCapacity": ("Carport", 112, 128),
        }

        if key in capacity_anchors:
            anchor_label, anchor_lo, anchor_hi = (
                capacity_anchors[key]
            )

            parking_rows = [
                m for m in page.search(
                    anchor_label, regex=False
                ) or []
                if interior_left + 5 <= m["x0"] <= 515
                and top + anchor_lo <= m["top"]
                <= top + anchor_hi
            ]

            if len(parking_rows) != 1:
                continue

            parking_row = parking_rows[0]

            rows = [
                m for m in page.search(
                    "# of Cars", regex=False
                ) or []
                if interior_left + 35 <= m["x0"] < xmax
                and m["x0"] >= parking_row["x1"]
                and abs(
                    m["top"] - parking_row["top"]
                ) <= 2
            ]

        if len(rows)!=1:
            continue
        row=rows[0]
        right=xmax
        if end:
            ends=[m for m in page.search(end,regex=False) or []
                  if row["x1"]<m["x0"]<xmax and abs(m["top"]-row["top"])<=2]
            if len(ends)!=1:
                continue
            right=ends[0]["x0"]
        chars=sorted((c for c in page.chars if c["x0"]>=row["x1"]-.1
                      and c["x1"]<=right+.1 and abs(c["top"]-row["top"])<=3.6
                      and c["text"].strip()),key=lambda c:c["x0"])
        raw=""
        prev=None
        for c in chars:
            if prev is not None and c["x0"]-prev>2:
                raw+=" "
            raw+=c["text"]
            prev=c["x1"]
        raw=clean(raw)
        value=raw or None
        status="extracted" if raw else "missing"
        if raw and kind!="text":
            if re.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?",raw) and (kind=="number" or "." not in raw):
                value=raw.replace(",","")
                if kind=="percent" and int(value)>100:
                    value=None
            else:
                value=None
            if value is None:
                status="ambiguous"
        if key in capacity_anchors and raw:
            capacity = re.fullmatch(r"(\d+)\s*CARS?", raw, re.I)
            if capacity:
                value, status = str(int(capacity[1])), "extracted"
            elif raw.upper() == "NONE":
                value, status = "0", "extracted"
        bbox=[min(c["x0"] for c in chars),min(c["top"] for c in chars),
              max(c["x1"] for c in chars),max(c["bottom"] for c in chars)] if chars else None
        result[key]=dict(value=value,raw=raw,status=status,page=page_no,bbox=bbox)
    return result



def improvements_checks(out):
    """Validate internal consistency without changing source evidence."""
    checks = []

    def verified(cell):
        return (
            isinstance(cell, dict)
            and cell.get("status") == "extracted"
            and cell.get("value") is not None
            and cell.get("bbox") is not None
            and cell.get("page") is not None
        )

    def boolean(value):
        if type(value) is bool:
            return value
        raise ValueError("Unverified boolean")

    def number(value):
        if isinstance(value, bool):
            raise ValueError("Invalid numeric value")

        n = Decimal(str(value))

        if not n.is_finite() or n < 0:
            raise ValueError("Invalid numeric value")

        return n

    for fields in out.get("firstPageEvidence", []):

        def compare(rule, field, keys, converters,
                    contradiction, message):

            cells = [fields.get(k) for k in keys]

            if not all(verified(c) for c in cells):
                return

            pages = {c["page"] for c in cells}

            if len(pages) != 1:
                return

            try:
                values = [
                    convert(c["value"])
                    for convert,c in zip(converters,cells)
                ]
            except (ValueError, TypeError, ArithmeticError):
                return

            different = contradiction(*values)

            checks.append(dict(
                ruleId=rule,
                field=field,
                status="different" if different else "match",
                severity="warning" if different else None,
                message=message if different else None,
                page=cells[0]["page"],
                evidence={
                    key:cell
                    for key,cell in zip(keys,cells)
                },
                policyBasis="internal_consistency"
            ))

        for rule,checkbox,capacity in (
            ("IMP-001","parkingDriveway","drivewayCapacity"),
            ("IMP-002","parkingGarage","garageCapacity"),
            ("IMP-003","parkingCarport","carportCapacity"),
        ):
            compare(
                rule,capacity,
                (checkbox,capacity),
                (boolean,number),
                lambda selected,count:
                    selected != (count > 0),
                "Parking selection conflicts with reported capacity."
            )

        for key in (
            "parkingDriveway",
            "parkingGarage",
            "parkingCarport",
        ):
            compare(
                "IMP-004",key,
                ("parkingNone",key),
                (boolean,boolean),
                lambda none,selected: none and selected,
                "No parking conflicts with another parking selection."
            )

        for key in (
            "drivewayCapacity",
            "garageCapacity",
            "carportCapacity",
        ):
            compare(
                "IMP-005",key,
                ("parkingNone",key),
                (boolean,number),
                lambda none,count: none and count > 0,
                "No parking conflicts with positive parking capacity."
            )

        compare(
            "IMP-006","basementFinishPct",
            ("basementArea","basementFinishPct"),
            (number,number),
            lambda area,finish: area == 0 and finish > 0,
            "Positive basement finish percentage with zero basement area."
        )

        compare(
            "IMP-007","basementArea",
            (
                "foundationFullBasement",
                "foundationPartialBasement",
                "basementArea"
            ),
            (boolean,boolean,number),
            lambda full,partial,area:
                (full or partial) != (area > 0),
            "Basement selection conflicts with reported basement area."
        )

        for key in (
            "atticDropStair",
            "atticStairs",
            "atticFloor",
            "atticScuttle",
            "atticFinished",
            "atticHeated",
        ):
            compare(
                "IMP-008",key,
                ("atticNone",key),
                (boolean,boolean),
                lambda none,selected: none and selected,
                "No attic conflicts with another attic feature."
            )

        for rule,checkbox,count in (
            ("IMP-009","amenityFireplace","fireplaceCount"),
            ("IMP-010","amenityWoodstove","woodstoveCount"),
        ):
            compare(
                rule,count,
                (checkbox,count),
                (boolean,number),
                lambda selected,n: selected != (n > 0),
                "Amenity selection conflicts with reported count."
            )

        for key in (
            "garageAttached",
            "garageDetached",
            "garageBuiltIn",
        ):
            compare(
                "IMP-011",key,
                ("parkingGarage",key),
                (boolean,boolean),
                lambda garage,subtype: subtype and not garage,
                "Garage subtype selected without garage selection."
            )

    return checks


def site_area_checks(out):
    checks = []
    def valid(e):
        return isinstance(e,dict) and e.get("status")=="extracted" and e.get("value") is not None and e.get("bbox") is not None
    def compare(kind, area, source, calculated, assumption=None):
        reported = Decimal(area["value"])
        # Allow rounding to the nearest whole square foot.
        status = "match" if abs(reported-calculated)<=Decimal("0.5") else "different"
        checks.append(dict(field=kind,status=status,reportedSqft=str(reported),
                           comparedSqft=str(calculated),reportedEvidence=area,
                           comparisonEvidence=source,assumption=assumption))
    first_pages = out.get("firstPageEvidence", [])
    for first in first_pages:
        area = first.get("siteArea")
        if not valid(area):
            continue
        for grid in out.get("subjectDescriptionEvidence",[]) if len(first_pages) == 1 else []:
            site = grid.get("site")
            if valid(site) and site["page"]!=area["page"]:
                compare("siteAreaCrossPage",area,site,Decimal(site["value"]))
        dims = first.get("siteDimensions")
        shape = first.get("siteShape")
        if not valid(dims):
            continue
        raw = dims["value"].strip()
        m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:ac|acres?)",raw,re.I)
        if m:
            compare("siteAreaDimensions",area,dims,Decimal(m[1])*43560)
        elif valid(shape) and shape["value"].strip().lower() in ("rectangle","rectangular"):
            m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)",raw,re.I)
            if m:
                compare("siteAreaDimensions",area,dims,Decimal(m[1])*Decimal(m[2]),
                        "Rectangular dimensions assumed to be in feet; verify units.")
    return checks


def parse(path):
    out = dict(status="review_required", score=None, subjectGla=None, appraisedValue=None,
               comparables=[], issues=[], ignoredPages=[], providerCalls=0)
    size = path.getbuffer().nbytes if isinstance(path, BytesIO) else Path(path).stat().st_size
    if size > 24 * 1024 * 1024:
        raise ValueError("PDF exceeds local 24 MiB limit")
    subject, final, indicated, grid_count, text_seen = [], [], [], 0, False
    issue = lambda code, **where: out["issues"].append(dict(code=code, **where))
    with pdfplumber.open(path) as doc:
        if len(doc.pages) > 40:
            raise ValueError("PDF exceeds local page limit")
        for n, original_page in enumerate(doc.pages, 1):
            page = original_page
            try:
                page = original_page.dedupe_chars(tolerance=0.5)
                ws = page.extract_words()
                if len(ws) > 12000 or len(page.edges) > 8000:
                    raise ValueError("Page exceeds local layout limits")
                text_seen |= bool(ws)
                first = first_page_fields(page, n) if ws else None
                if first is not None:
                    first.update(first_page_subject_fields(page, n))
                    first.update(first_page_subject_contract_checkboxes(page, n))
                    first.update(first_page_above_grade(page, n))
                    first.update(first_page_neighborhood(page, n))
                    first.update(first_page_neighborhood_numbers(page, n))
                    first.update(first_page_site(page, n))
                    first.update(first_page_site_checkboxes(page, n))
                    first.update(first_page_site_descriptions(page, n, first))
                    first.update(first_page_improvement_materials(page, n))
                    first.update(first_page_improvement_checkboxes(page, n))
                    first.update(first_page_foundation_checkboxes(page, n))
                    first.update(first_page_attic_hvac_checkboxes(page, n))
                    first.update(first_page_parking_amenity_checkboxes(page, n))
                    first.update(first_page_appliance_checkboxes(page, n))
                    out.setdefault("firstPageEvidence", []).append(first)
                certification = extract_certification(page, n) if ws else None
                if certification is not None:
                    out.setdefault('certificationEvidence', []).append(certification)
                lines = page.extract_text_lines()
                # Reconstruct only anchored reconciliation rows from nearby words.
                for line in lines:
                    if re.match(r"^(?:Indicated Value by Sales Comparison Approach\s*\$|\$\s*,?\s*as of\b)", clean(line["text"]), re.I):
                        row = sorted((w for w in ws if abs(w["top"]-line["top"]) <= 2), key=lambda w:w["x0"])
                        if row:
                            line["text"] = " ".join(w["text"] for w in row)
                            line["x0"] = min(w["x0"] for w in row)
                            line["x1"] = max(w["x1"] for w in row)
                            line["bottom"] = max(w["bottom"] for w in row)
                page_text = " ".join(w["text"] for w in ws)
                found = [g for t in page.find_tables() if (g := grid(t, ws, n))] if len(page.edges) <= 3000 else []
                if not found:
                    fallback = coordinate_grid(lines, ws, n, page.horizontal_edges, page.vertical_edges, page.chars)
                    if fallback:
                        found = [fallback]
                        issue("partial_coordinate_grid", page=n)
                if len(found) == 1:
                    g = found[0]
                    grid_count += 1
                    subject.append(g["subject"])
                    if "subjectSalePrice" in g:
                        out.setdefault("subjectPriceEvidence", []).append(dict(
                            salePrice=g["subjectSalePrice"], grossLivingArea=g["subject"],
                            pricePerSqFt=g["subjectPricePerSqFt"]))
                    if "subjectDescriptions" in g:
                        out.setdefault("subjectDescriptionEvidence", []).append(g["subjectDescriptions"])
                    out["comparables"].extend(g["comps"])
                elif found or (
                    any(re.search(r"\bFEATURE\b", line["text"], re.I)
                        and (COMP.search(line["text"]) or UNNUMBERED_COORDINATE_HEADER.fullmatch(clean(line["text"]))) for line in lines)
                    or (COMP.search(page_text)
                        and re.search(r"\bVALUE ADJUSTMENTS\b", page_text, re.I)
                        and re.search(r"\b(?:DESCRIPTION|Net Adjustment)\b", page_text, re.I))
                ):
                    issue("unverified_grid", page=n)
                if not ws:
                    out["ignoredPages"].append(n)
                for line_idx, line in enumerate(lines):
                    current = clean(line["text"])
                    previous = clean(lines[line_idx - 1]["text"]) if line_idx else ""
                    if len(found) == 1 and ("subject of this report is" in current.lower() or
                            previous.lower().endswith("subject of this report is")):
                        match = LEGACY_VALUE.fullmatch(current)
                        if match:
                            final.append(evidence(match[1], n, [line[k] for k in ("x0", "top", "x1", "bottom")]))
                        elif (re.search(r"subject of this report is\s*\$$", current, re.I)
                              and any(re.match(r"^as of\b.*effective date of this appraisal", clean(follow["text"]), re.I)
                                      and 0 < follow["top"] - line["top"] < 20
                                      for follow in lines)):
                            # ACI overlays its amount at a slightly different
                            # baseline. Require the legal reconciliation anchor,
                            # currency marker, and following effective-date row.
                            row = sorted(words(ws, (line["x0"], line["top"] - 3,
                                                     page.width, line["bottom"] + 3)),
                                         key=lambda w: w["x0"])
                            raw = clean(" ".join(w["text"] for w in row))
                            m = re.search(rf"subject of this report is\s*\$\s*({NUMBER})$", raw, re.I)
                            if m:
                                final.append(evidence(m[1], n, matched_word_bbox(row, m)))
                    if len(found) == 1:
                        m = re.fullmatch(rf"Indicated Value by Sales Comparison Approach\s*\$\s*({NUMBER})", current, re.I)
                        if m:
                            indicated.append(evidence(m[1], n, [line[k] for k in ("x0", "top", "x1", "bottom")]))
                    # Do not interpret grid text as an independent summary.
                    for kind, regex in SUMMARY.items():
                        m = regex.fullmatch(clean(line["text"]))
                        if m:
                            e = evidence(m[1], n, [line[k] for k in ("x0", "top", "x1", "bottom")],
                                         area=kind == "subject")
                            (subject if kind == "subject" else final).append(e)
            finally:
                if page is not original_page:
                    page.close()
                original_page.close()
    def consensus(items, field):
        values = {e["value"] for e in items if e["status"] == "extracted"}
        if len(values) > 1:
            issue("contradictory_values", field=field)
            return dict(value=None, status="contradictory", evidence=items)
        if any(e["status"] == "ambiguous" for e in items):
            issue("ambiguous_value", field=field)
            return dict(value=None, status="ambiguous", evidence=items)
        if not values:
            issue("missing_value", field=field)
            return dict(value=None, status="missing", evidence=items)
        return dict(value=next(iter(values)), status="extracted", evidence=items)

    for first in out.get("firstPageEvidence", []):
        gla = first.get("grossLivingArea")
        if gla and gla["status"] == "extracted":
            subject.append(gla)
    out["subjectGla"] = consensus(subject, "subjectGla")
    out["appraisedValue"] = consensus(final, "appraisedValue")
    out["indicatedSalesComparisonValue"] = (consensus(indicated, "indicatedSalesComparisonValue")
        if indicated else dict(value=None, status="missing", evidence=[]))
    if not grid_count:
        issue("no_verified_grid")
    if out["ignoredPages"] and text_seen:
        issue("pages_without_text", pages=out["ignoredPages"])
    def check_ppsf(fields, **where):
        p = fields.get("pricePerSqFt")
        if p is None:
            return
        if where.get("field") == "subject" and fields["salePrice"]["status"] == p["status"] == "missing":
            return
        if any(fields[k]["status"] != "extracted" for k in ("salePrice", "grossLivingArea", "pricePerSqFt")):
            issue("unverified_price_per_sqft", **where)
            return
        sale = Decimal(fields["salePrice"]["value"])
        area = Decimal(fields["grossLivingArea"]["value"])
        if sale <= 0 or area <= 0:
            issue("invalid_price_per_sqft_inputs", **where)
            return
        calculated = (sale / area).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP)
        if calculated != Decimal(p["value"]):
            issue("price_per_sqft_discrepancy", calculated=str(calculated), printed=p["value"],
                  difference=str(Decimal(p["value"]) - calculated), page=p["page"], **where)
    for fields in out.get("subjectPriceEvidence", []):
        check_ppsf(fields, field="subject")
    seen = set()
    for comp in out["comparables"]:
        number = comp["number"]
        if number in seen:
            issue("duplicate_comparable_number", comparable=number)
        seen.add(number)
        fields = comp["fields"]
        check_ppsf(fields, comparable=number)
        for key in ("salePrice", "grossLivingArea", "adjustedValue"):
            cell = fields[key]
            # Unsigned fields normally reject zero/negative amounts. Recognize
            # the exact printed value for a specific diagnostic without
            # promoting ambiguous evidence to an extracted value.
            status, reported = numeric(cell.get("raw", ""), area=key == "grossLivingArea", signed=True)
            if ((cell["value"] is not None and Decimal(cell["value"]) <= 0) or
                    (status == "extracted" and Decimal(reported) <= 0)):
                issue("nonpositive_comparable_value", field=key, comparable=number)
        for k, e in fields.items():
            if e["status"] != "extracted":
                issue(e["status"] + "_value", field=k, comparable=number)
        if fields["netAdjustment"].get("percentageSignedValue") is not None:
            issue("net_sign_conflict", comparable=number)
        if any(e["status"] == "ambiguous" for e in comp["adjustments"]):
            issue("ambiguous_adjustment", comparable=number)
        if not comp["adjustments"]:
            issue("unverified_adjustment_columns", comparable=number)
        if all(fields[k]["value"] is not None for k in ("salePrice", "netAdjustment", "adjustedValue")):
            sale, net, adjusted = (Decimal(fields[k]["value"]) for k in ("salePrice", "netAdjustment", "adjustedValue"))
            if sale + net != adjusted:
                issue("adjusted_price_discrepancy", comparable=number,
                      calculated=str(sale + net), printed=fields["adjustedValue"]["value"],
                      difference=str(adjusted - (sale + net)), page=fields["adjustedValue"]["page"])
        if (reported_net := fields["netAdjustment"].get("percentageSignedValue", fields["netAdjustment"]["value"])) is not None and comp["adjustments"] and all(
                e["status"] in ("extracted", "missing") for e in comp["adjustments"]):
            # Blank cells contribute nothing to the sum, but remain missing in evidence.
            calculated_net = sum(Decimal(e["value"]) for e in comp["adjustments"] if e["value"] is not None)
            if calculated_net != Decimal(reported_net):
                issue("net_adjustment_discrepancy", comparable=number,
                      calculated=str(calculated_net), printed=reported_net,
                      difference=str(Decimal(reported_net) - calculated_net), page=fields["netAdjustment"]["page"])
        gross = comp.get("grossAdjustmentPercent")
        if (gross and gross.get("status") == "extracted" and gross.get("value") is not None and
                fields["salePrice"]["value"] is not None and
                Decimal(fields["salePrice"]["value"]) > 0 and comp["adjustments"] and all(
                (e["status"] == "extracted" and e["value"] is not None) or
                (e["status"] == "missing" and not e["raw"].strip() and e["bbox"] is not None)
                for e in comp["adjustments"])):
            # Verified blank cells contribute nothing without changing their evidence.
            total = sum(abs(Decimal(e["value"])) for e in comp["adjustments"] if e["value"] is not None)
            printed = Decimal(gross["value"])
            calculated = (total / Decimal(fields["salePrice"]["value"]) * 100).quantize(
                Decimal("0.1"), rounding=ROUND_HALF_UP)
            if calculated != printed:
                issue("gross_adjustment_discrepancy", comparable=number,
                      calculated=str(calculated), printed=str(printed),
                      difference=str(printed - calculated), page=gross["page"])
    out["neighborhoodChecks"] = [c for first in out.get("firstPageEvidence", []) for c in neighborhood_number_checks(first)]
    out["siteAreaChecks"] = site_area_checks(out)
    out["improvementsChecks"] = improvements_checks(out)
    out["crossPageChecks"] = cross_page_checks(out)
    if out.get("certificationEvidence"):
        out["certificationChecks"] = certification_checks(out)
    if not text_seen:
        out["status"] = "ocr_needed"
    elif not out["issues"]:
        out["status"] = "extracted_for_review"
    return out

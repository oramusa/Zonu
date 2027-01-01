"""Synthetic coordinate-grid fixtures with a text-layer continuation header."""
from io import BytesIO
from tempfile import TemporaryDirectory
from pathlib import Path
import unittest

import pdfplumber
from reportlab.pdfgen import canvas

from parser import coordinate_grid, coordinate_headers, parse


def fixture(extra_text=None, last_number="6", extra_price=None):
    buffer = BytesIO()
    c = canvas.Canvas(buffer, pagesize=(612, 792))
    c.setFont("Helvetica", 8)

    def text(x, top, value):
        c.drawString(x, 792-top-6, value)

    c.setFont("Helvetica", 7)
    for x, value in [(66,"FEATURE"),(149,"SUBJECT")]:
        text(x,60,value)
    for x in (223,355,486):
        text(x,60,"COMPARABLE")
        text(x+52,60,"SALE")
        text(x+75,60,"#")
    # Different font/baseline, as in a PDF form with overlaid field values.
    c.setFont("Helvetica", 10)
    for x, number in [(310,"4"),(442,"5"),(573,last_number)]:
        text(x,61,number)
    c.setFont("Helvetica", 8)
    for x in (115,196,327,458,590):
        c.line(x,730,x,340)
    for x, value in [(31,"Sale Price"),(131,"$"),(262,"$"),(294,"400,000"),
                     (393,"$"),(425,"450,000"),(524,"$")]:
        text(x,107,value)
    if extra_price:
        text(555,107,extra_price)
    for x,value in [(31,"VALUE ADJUSTMENTS"), (142,"DESCRIPTION"),
                    (207,"DESCRIPTION"),(266,"+(-)"),(282,"$ Adjustment"),
                    (338,"DESCRIPTION"),(397,"+(-)"),(413,"$ Adjustment"),
                    (469,"DESCRIPTION"),(529,"+(-)"),(548,"$ Adjustment")]:
        text(x,152,value)
    for x,value in [(31,"Gross Living Area"),(153,"1,200"),(179,"sq.ft."),
                    (218,"1,100"),(244,"sq.ft."),(349,"1,300"),(375,"sq.ft."),
                    (506,"sq.ft.")]:
        text(x,312,value)
    if extra_text:
        text(470,190,extra_text)
    for x,value in [(31,"Net Adjustment (Total)"),(219,"+"),(249,"-"),
                    (262,"$"),(294,"+20,000"),(350,"+"),(380,"-"),
                    (393,"$"),(425,"-10,000"),(481,"+"),(511,"-"),(524,"$")]:
        text(x,437,value)
    for x,value in [(31,"Adjusted Sale Price"),(196,"Net Adj. 5.0 %"),
                    (327,"Net Adj. -2.2 %"),(458,"Net Adj. %")]:
        text(x,449,value)
    for x,value in [(31,"of Comparables"),(196,"Gross Adj. 5.0 %"),(262,"$"),
                    (294,"420,000"),(327,"Gross Adj. 2.2 %"),(393,"$"),
                    (425,"440,000"),(458,"Gross Adj. %"),(524,"$")]:
        text(x,460,value)
    c.save()
    buffer.seek(0)
    return buffer


class ContinuationLayoutTests(unittest.TestCase):
    def extract(self, **kwargs):
        with pdfplumber.open(fixture(**kwargs)) as pdf:
            page=pdf.pages[0]
            return coordinate_grid(page.extract_text_lines(),page.extract_words(),7,
                                   page.horizontal_edges,page.vertical_edges,page.chars)

    def test_header_overlay_keeps_explicit_numbers(self):
        with pdfplumber.open(fixture()) as pdf:
            page=pdf.pages[0]
            ws=page.extract_words()
            # Reproduce a text-line split even when the PDF library merges the
            # two font runs: reconstruct only the independently present digits.
            selected=[w for w in ws if w["top"]<70 and not w["text"].isdigit()]
            line=dict(text="FEATURE SUBJECT COMPARABLE SALE # COMPARABLE SALE # COMPARABLE SALE #",
                      x0=min(w["x0"] for w in selected), top=min(w["top"] for w in selected),
                      x1=max(w["x1"] for w in selected), bottom=max(w["bottom"] for w in selected))
            headers=coordinate_headers([line],ws)
            self.assertEqual(len(headers),1)
            self.assertEqual(headers[0][1].groups(),("4","5","6"))
            self.assertEqual(coordinate_headers([line],[w for w in ws if w["text"]!="6"]),[])

    def test_populated_continuation_and_empty_slot(self):
        grid=self.extract()
        self.assertIsNotNone(grid)
        self.assertEqual([c["number"] for c in grid["comps"]],[4,5])
        self.assertEqual([c["fields"]["adjustedValue"]["value"] for c in grid["comps"]],
                         ["420000","440000"])
        self.assertEqual([c["fields"]["netAdjustment"]["value"] for c in grid["comps"]],
                         ["20000","-10000"])
        self.assertEqual(grid["comps"][1]["numberEvidence"]["page"],7)

    def test_precise_values_exclude_neighboring_labels_and_other_totals(self):
        with pdfplumber.open(fixture()) as pdf:
            page = pdf.pages[0]
            grid = coordinate_grid(page.extract_text_lines(), page.extract_words(), 7,
                                   page.horizontal_edges, page.vertical_edges, page.chars)
            for comp, values in zip(grid["comps"], (
                ("1,100", "+20,000", "420,000", "5.0"),
                ("1,300", "-10,000", "440,000", "2.2"),
            )):
                cells = [comp["fields"][k] for k in ("grossLivingArea", "netAdjustment", "adjustedValue")]
                cells.append(comp["grossAdjustmentPercent"])
                for cell, value in zip(cells, values):
                    hits = page.search(value, regex=False)
                    if cell is cells[-1]:
                        hits = [hit for hit in hits if hit["top"] > 455]
                    self.assertEqual(len(hits), 1)
                    for actual, expected in zip(cell["bbox"], [hits[0][k] for k in ("x0","top","x1","bottom")]):
                        # PDF text engine rounding can differ by a fraction of a point.
                        self.assertAlmostEqual(actual, expected, delta=1.0)
                self.assertLess(cells[-1]["bbox"][2], cells[-2]["bbox"][0])

    def test_nonempty_slot_is_not_dropped(self):
        self.assertIsNone(self.extract(extra_text="Listed property"))

    def test_populated_price_with_missing_area_abstains(self):
        self.assertIsNone(self.extract(extra_price="500,000"))

    def test_unverified_continuation_is_reported(self):
        with TemporaryDirectory() as directory:
            path=Path(directory)/"unverified.pdf"
            path.write_bytes(fixture(extra_text="Listed property").getvalue())
            result=parse(path)
        self.assertIn({"code":"unverified_grid","page":1},result["issues"])
        self.assertIsNone(result["score"])
        self.assertEqual(result["providerCalls"],0)

    def test_nonconsecutive_header_abstains(self):
        self.assertIsNone(self.extract(last_number="8"))


if __name__=="__main__":
    unittest.main()

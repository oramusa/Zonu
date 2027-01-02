"""Synthetic coordinate-grid fixtures with a text-layer continuation header."""
from io import BytesIO
from tempfile import TemporaryDirectory
from pathlib import Path
import unittest

import pdfplumber
from reportlab.pdfgen import canvas

from parser import coordinate_grid, coordinate_headers, parse


def fixture(extra_text=None, last_number="6", extra_price=None, header_label="#", reconciliation=False, aci_sign=None, subject_conflict=False, duplicate_first_page=False, empty_totals=False, empty_total_value="0", address_overlay=False, legacy_descriptions=False):
    buffer = BytesIO()
    c = canvas.Canvas(buffer, pagesize=(612, 792))
    c.setFont("Helvetica", 8)

    def text(x, top, value):
        c.drawString(x, 792-top-6, value)

    if subject_conflict:
        # A genuine two-page synthetic PDF, not injected parser output.
        # Page 1 says Fee Simple and 1,524 sf. The subject column of
        # the continuation page says Leasehold and 1,500 total sf.
        for extra in ([False, True] if duplicate_first_page else [False]):
            c.setFont("Helvetica", 7)
            for x, top, value in [
                (28,80,"Property Address"), (28,95,"Borrower"),
                (28,149,"Property Rights Appraised"),
                (28,220,"Contract Price $"), (135,220,"Date of Contract"),
                (60,350,"General Description"),
                (170,386,"Basement Area"), (265,386,"1,500" if extra else "1,524"), (292,386,"sq.ft."),
                (30,460,"Year Built"), (95,460,"2002"),
                (30,570,"Finished area above grade"),
            ]:
                c.drawString(x,792-top-8,value)
            for x,label,marked in [(115,"Fee Simple",not extra),(180,"Leasehold",extra),(247,"Other (describe)",False)]:
                y=792-149-9
                c.rect(x,y,8,8)
                if marked:
                    c.line(x,y+8,x+8,y)
                    c.line(x,y,x+8,y+8)
                c.drawString(x+12,792-149-8,label)
            c.showPage()

    c.setFont("Helvetica", 7)
    for x, value in [(66,"FEATURE"),(149,"SUBJECT")]:
        text(x,60,value)
    for x in (223,355,486):
        text(x,60,"COMPARABLE")
        text(x+52,60,"SALE")
        text(x+75,60,header_label)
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
    if address_overlay:
        for x, top, value in [
            (31,76,"12 Example Street"), (198,76,"20 Example Road"),
            (329,76,"30 Example Road"), (31,89,"Address"),
            (118,89,"City FL 12345"), (198,89,"City FL 12345"), (329,89,"City FL 12345"),
            (31,98,"Proximity to Subject"), (200,98,"1 mi"), (330,98,"2 mi"),
            (31,118,"Sale Price/Gross Liv. Area"), (131,118,"$"), (262,118,"$"),
            (393,118,"$"), (524,118,"$"), (31,129,"Data Source(s)"),
            (31,140,"Verification Source(s)"),
            (31,170,"Sale or Financing"), (207,170,"Listing"), (338,170,"ArmLth"),
            (31,220,"Quality of Construction"), (153,220,"BRICK" if legacy_descriptions else "Q3"), (210,220,"VINYL" if legacy_descriptions else "Q3"),
            (341,220,"Q3"),
        ]:
            text(x,top,value)
        if legacy_descriptions:
            for top, label, subject, comp in [
                (193, "Site", "0.5 ACRES", "0.2 ACRES"),
                (235, "Actual Age", "30 +/- YEARS", "20 +/- YEARS"),
                (250, "Condition", "AVERAGE", "GOOD"),
                (330, "Basement & Finished", "FULL, PR", "SLAB"),
            ]:
                text(31,top,label)
                text(118,top,subject)
                text(200,top,comp)
        for x in (266,397,529):
            c.line(x,792-162,x,792-350)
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
    if subject_conflict:
        c.setFont("Helvetica", 6)
        for x,top,value in [(28,205,"Quality of Construction"),(147,205,"Q3"),
                            (28,180,"Leasehold/Fee Simple"),(147,180,"Leasehold"),
                            (28,335,"Basement & Finished"),(125,335,"1500sf579sfwo")]:
            text(x,top,value)
        for x in (266,397,529):
            c.line(x,792-170,x,792-350)
        c.setFont("Helvetica", 8)
    if extra_text:
        text(470,190,extra_text)
    for x,value in [(31,"Net Adjustment (Total)"),(219,"+"),(249,"-"),
                    (262,"$"),(294,"20,000" if aci_sign else "+20,000"),(350,"+"),(380,"-"),
                    (393,"$"),(425,"-10,000"),(481,"+"),(511,"-"),(524,"$")]:
        text(x,437,value)
    if aci_sign:
        text(209 if aci_sign == "+" else 239,437,"X")
    for x,value in [(31,"Adjusted Sale Price"),(215 if aci_sign else 196,"Net Adj. 5.0 %"),
                    (340 if aci_sign else 327,"Net Adj. -2.2 %"),(471 if aci_sign or empty_totals else 458,"Net Adj. 0.0 %" if empty_totals else "Net Adj. %")]:
        text(x,449,value)
    for x,value in [(31,"of Comparables"),(196,"Gross Adj. 5.0 %"),(262,"$"),
                    (294,"420,000"),(327,"Gross Adj. 2.2 %"),(393,"$"),
                    (425,"440,000"),(458,"Gross Adj. 0.0 %" if empty_totals else "Gross Adj. %"),(524,"$")]:
        text(x,460,value)
    if empty_totals:
        c.setFont("Helvetica", 8)
        text(471,437,"X")
        text(555,437,"0")
        text(555,460,empty_total_value)
    if reconciliation:
        c.setFont("Helvetica", 7)
        text(31, 560, "the real property that is the subject of this report is $")
        c.setFont("Helvetica", 10)
        text(490, 558, "452,000")
        c.setFont("Helvetica", 7)
        text(31, 572, "as of 01/01/2027, which is the effective date of this appraisal.")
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

    def test_aci_numbered_header_and_reconciliation_overlay(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "aci-layout-synthetic.pdf"
            path.write_bytes(fixture(header_label="NO.", reconciliation=True).getvalue())
            result = parse(path)
            self.assertEqual([c["number"] for c in result["comparables"]], [4, 5])
            self.assertEqual(result["appraisedValue"]["value"], "452000")
            cell = result["appraisedValue"]["evidence"][0]
            with pdfplumber.open(path) as pdf:
                word = next(w for w in pdf.pages[0].extract_words() if w["text"] == "452,000")
            for actual, expected in zip(cell["bbox"], [word[k] for k in ("x0","top","x1","bottom")]):
                self.assertAlmostEqual(actual, expected, delta=1.0)
            self.assertIsNone(result["score"])

    def test_aci_x_mark_disagreement_is_not_silently_scored(self):
        correct = self.extract(aci_sign="+")["comps"][0]["fields"]["netAdjustment"]
        self.assertEqual(correct["value"], "20000")
        self.assertEqual(correct["checkboxSign"], "+")
        conflict = self.extract(aci_sign="-")["comps"][0]["fields"]["netAdjustment"]
        self.assertIsNone(conflict["value"])
        self.assertEqual(conflict["status"], "contradictory")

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

    def test_aci_default_zero_totals_do_not_create_phantom_comparable(self):
        grid = self.extract(header_label="NO.", empty_totals=True)
        self.assertIsNotNone(grid)
        self.assertEqual([c["number"] for c in grid["comps"]], [4, 5])

    def test_aci_default_totals_do_not_hide_populated_or_conflicting_slot(self):
        self.assertIsNone(self.extract(empty_totals=True, extra_text="0"))
        self.assertIsNone(self.extract(empty_totals=True, extra_text="Listed property"))
        self.assertIsNone(self.extract(empty_totals=True, empty_total_value="1"))

    def test_aci_address_overlay_and_explicit_listing(self):
        grid = self.extract(header_label="NO.", address_overlay=True)
        self.assertIsNotNone(grid)
        self.assertEqual(grid["subjectDescriptions"]["address"]["value"], "12 Example Street City FL 12345")
        self.assertEqual(grid["comps"][0]["descriptions"]["address"]["value"], "20 Example Road City FL 12345")
        self.assertEqual(grid["comps"][0]["descriptions"]["financing"]["value"], "Listing")
        self.assertEqual(grid["comps"][1]["descriptions"]["financing"]["value"], "ArmLth")

    def test_legacy_reported_cells_preserve_unrated_text(self):
        grid = self.extract(address_overlay=True, legacy_descriptions=True)
        self.assertIsNotNone(grid)
        for key, expected in {
            "site": "0.5 ACRES", "actualAge": "30 +/- YEARS",
            "quality": "BRICK", "condition": "AVERAGE", "basement": "FULL, PR",
        }.items():
            e = grid["subjectDescriptions"][key]
            self.assertEqual(e["legacyReportedText"], expected)
            self.assertEqual(e["raw"], expected)
            self.assertIsNone(e["value"])
            self.assertEqual(e["status"], "ambiguous")
            self.assertEqual(e["page"], 7)
            self.assertEqual(len(e["bbox"]), 4)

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

    def test_actual_cross_page_subject_mismatches_keep_source_cells(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "subject-conflict.pdf"
            path.write_bytes(fixture(subject_conflict=True, reconciliation=True).getvalue())
            result = parse(path)
            checks = {c["field"]: c for c in result["crossPageChecks"]}
            for field,left,right in (("propertyRights","Fee Simple","Leasehold"),
                                     ("basementArea","1524","1500")):
                check = checks[field]
                self.assertEqual(check["status"],"different")
                self.assertEqual((check["firstPage"]["value"],check["grid"]["value"]),(left,right))
                self.assertEqual((check["firstPage"]["page"],check["grid"]["page"]),(1,2))
                self.assertTrue(all(len(check[k]["bbox"])==4 for k in ("firstPage","grid")))
            self.assertEqual(checks["basementArea"]["grid"]["sourceValue"],"1500sf579sfwo")
            self.assertEqual([c["number"] for c in result["comparables"]],[4,5])
            self.assertIsNone(result["score"])
            self.assertEqual(result["providerCalls"],0)

    def test_combined_source_pdf_does_not_pair_two_first_pages_with_one_grid(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "combined-report.pdf"
            path.write_bytes(fixture(subject_conflict=True, duplicate_first_page=True,
                                     reconciliation=True).getvalue())
            result = parse(path)
            self.assertEqual(len(result["firstPageEvidence"]),2)
            self.assertEqual(result["crossPageChecks"],[])
            self.assertIn(dict(code="cross_page_subject_identity_unverified",
                               pages=[1,2],firstPageRecords=2),result["issues"])
            self.assertFalse(any(i["code"]=="cross_page_discrepancy" for i in result["issues"]))
            self.assertIsNone(result["score"])
            self.assertEqual(result["providerCalls"],0)

    def test_nonconsecutive_header_abstains(self):
        self.assertIsNone(self.extract(last_number="8"))


if __name__=="__main__":
    unittest.main()

import json
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import ImageReader
from PIL import Image

from cli import benchmark, measured
from parser import parse, evidence


def fixture(path, *, conflict=False, bad_total=False, scan=False, continuation=True, duplicate=False, legacy_value=False, positive=False, bad_net=False, first_gla=None, sale_price="$300,000", comp_gla="1,700 sq. ft.", adjusted_price=None, above_grade_label="Finished area above grade contains:", contiguous=False, indicated_value=None, sale_statuses=None, cert_effective_date=None, proximities=None, sources=None, synthetic_appendix_pages=0):
    c = Canvas(str(path), pagesize=(612, 792), invariant=1)
    if first_gla is not None:
        c.setFont("Helvetica", 8)
        for x, y, value in (
            (30, 750, "Property Address"), (30, 738, "Borrower"),
            (30, 600, "Contract Price $"), (135, 600, "Date of Contract"),
            (30, 300, "Year Built"), (95, 300, "2002"),
            (30, 210, above_grade_label),
            (185, 210, "8"), (196, 210, "Rooms"),
            (260, 210, "4"), (270, 210, "Bedrooms"),
            (320, 210, "3.1"), (340, 210, "Bath(s)"),
            (390, 210, first_gla),
            (420, 210, "Square Feet of Gross Living Area Above Grade"),
        ):
            c.drawString(x, y, value)
        if cert_effective_date:
            for x, value in ((110,"1 A ST"),(315,"City"),(345,"OVIEDO"),(450,"State"),(475,"FL"),(510,"Zip Code"),(555,"32765")):
                c.drawString(x,750,value)
        c.showPage()
    if scan:
        c.drawImage(ImageReader(Image.new("RGB", (75, 75), "gray")), 30, 300)
    else:
        for i, numbers in enumerate([(1, 2), (2 if duplicate else 3 if contiguous else 4,)] if continuation else [(1, 2)]):
            c.setFont("Helvetica", 9)
            c.drawString(30, 740, "Synthetic Form 1004 / " + ("Additional Comparable Sales" if i else "Sales Comparison"))
            x = [30, 220, 305]
            for _ in numbers:
                x.append(x[-1]+130)
            rows = [
                ("Feature", "Subject", [f"Comparable Sale #{n}" for n in numbers], False),
                ("Sale Price", "", [sale_price] * len(numbers), False),
                ("Value Adjustments", "Description", [("Description", "$ Adjustment")] * len(numbers), True),
                ("Gross Living Area", "1,850", [(comp_gla, "+$5,000" if positive else "($4,000)" if bad_net else "($5,000)")] * len(numbers), True),
                ("Site", "4,000", [("4,500", "0" if n == 1 else "") for n in numbers], True),
                ("Net Adjustment (Total)", "", [("", "$+5,000" if positive else "-$5,000")] * len(numbers), True),
                ("Adjusted Sale Price of Comparables", "", [adjusted_price if adjusted_price is not None else "$294,000" if bad_total else "$305,000" if positive else "$295,000"] * len(numbers), False),
            ]
            if sale_statuses is not None:
                rows.insert(3, ("Date of Sale/Time", "", [(sale_statuses.get(n, ""), "0") for n in numbers], True))
            if proximities is not None:
                rows.insert(1, ("Proximity to Subject", "", [proximities.get(n, "") for n in numbers], False))
            if sources is not None:
                rows.insert(3 if proximities is not None else 2, ("Data Source(s)", "", [sources.get(n, ("",""))[0] for n in numbers], False))
                rows.insert(4 if proximities is not None else 3, ("Verification Source(s)", "", [sources.get(n, ("",""))[1] for n in numbers], False))
            height = 20 if sources is not None else 25
            for j, (label, sub, values, split) in enumerate(rows):
                top = 700 - j*height
                c.line(x[0], top, x[-1], top)
                for edge in x:
                    c.line(edge, top, edge, top-height)
                c.drawString(x[0]+3, top-16, label)
                c.drawString(x[1]+3, top-16, sub)
                for k, value in enumerate(values):
                    left = x[k+2]
                    if split:
                        c.line(left+70, top, left+70, top-height)
                        c.drawString(left+3, top-16, value[0])
                        c.drawString(left+72, top-16, value[1])
                    else:
                        c.drawString(left+3, top-16, value)
            c.line(x[0], 700-len(rows)*height, x[-1], 700-len(rows)*height)
            if i == 0:
                c.drawString(30, 460, f"Above Grade Finished Area: {'1,580' if conflict else '1,850'}")
                c.drawString(30, 438, "Indicated Value by Sales Comparison Approach: $299,000" if indicated_value is None else "Indicated Value by Sales Comparison Approach $"+indicated_value)
                if legacy_value:
                    c.drawString(30, 416, "the real property that is the subject of this report is")
                    c.drawString(30, 403, "$305,000, as of 12/10/2026, effective date.")
                else:
                    c.drawString(30, 416, "Final Opinion of Market Value: $305,000")
            if i == 0 and continuation:
                c.showPage()
    if cert_effective_date:
        c.showPage()
        c.setFont("Helvetica", 8)
        for x,y,value in ((30,740,"APPRAISER"),(340,740,"SUPERVISORY APPRAISER"),
                          (30,720,"Effective Date of Appraisal"),(150,720,cert_effective_date),
                          (30,700,"ADDRESS OF PROPERTY APPRAISED"),(190,700,"1 A ST OVIEDO FL 32765")):
            c.drawString(x,y,value)
    # Optional synthetic appendix for the local throughput harness only.
    # Deterministic noise images model bytes and page traversal, not vendor
    # report content, real photographs, or OCR accuracy.
    rng = random.Random(20270101)
    for i in range(synthetic_appendix_pages):
        c.showPage()
        c.setFont("Helvetica", 9)
        c.drawString(30, 740, f"Synthetic appendix page {i+1}")
        for line in range(20):
            c.drawString(30, 720-line*15, "Synthetic supporting documentation; no measured appraisal content.")
        img = Image.frombytes("RGB", (256, 256), rng.randbytes(256*256*3))
        c.drawImage(ImageReader(img), 30, 80, width=220, height=220)
    c.save()


class ParserTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.pdf = Path(self.dir.name) / "synthetic.pdf"


    def test_table_data_and_verification_cells_are_independent(self):
        fixture(self.pdf, first_gla="1,850", contiguous=True, sources={1:("MLS #123","Deed record"),2:("Public Records",""),3:("MLS #456","Agent")})
        result = parse(self.pdf)
        values = [comp["descriptions"] for comp in result["comparables"]]
        self.assertEqual([e["dataSource"]["value"] for e in values],["MLS #123","Public Records","MLS #456"])
        self.assertEqual([e["verificationSource"]["value"] for e in values],["Deed record",None,"Agent"])
        self.assertEqual(values[1]["verificationSource"]["status"],"missing")
        self.assertEqual(values[1]["verificationSource"]["page"],2)
        self.assertTrue(values[1]["verificationSource"]["bbox"])

    def test_table_proximity_source_is_independent(self):
        fixture(self.pdf, first_gla="1,850", contiguous=True,
                proximities={1:"0.35 miles NE",2:"1.12 miles",3:"4.10 miles SW"})
        result = parse(self.pdf)
        values = [comp["descriptions"]["proximity"] for comp in result["comparables"]]
        self.assertEqual([e["value"] for e in values],["0.35 miles NE","1.12 miles","4.10 miles SW"])
        self.assertEqual([e["page"] for e in values],[2,2,3])
        self.assertTrue(all(e["status"] == "extracted" and e["bbox"] for e in values))

    def test_effective_date_fixture_links_subject_certification(self):
        fixture(self.pdf, first_gla="1,850", contiguous=True, cert_effective_date="12/10/2026",
                sale_statuses={1:"s10/25;c09/25",2:"s11/26;Unk",3:"Active"})
        result = parse(self.pdf)
        first, = result["firstPageEvidence"]
        self.assertEqual([first[k]["value"] for k in ("propertyAddress","city","state","zipCode")],
                         ["1 A ST","OVIEDO","FL","32765"])
        cert, = result["certificationEvidence"]
        self.assertEqual(cert["fields"]["subjectAddress"]["value"],"1 A ST OVIEDO FL 32765")
        self.assertEqual(cert["fields"]["effectiveDate"]["value"],"2026-12-10")
        self.assertEqual(cert["fields"]["effectiveDate"]["page"],4)
        self.assertEqual(result["issues"], [])

    def test_table_sale_status_description_source(self):
        fixture(self.pdf, first_gla="1,850", contiguous=True,
                sale_statuses={1:"s10/26;c09/26", 2:"s11/26;Unk", 3:"Active"})
        result = parse(self.pdf)
        dates = [comp["descriptions"]["saleDate"] for comp in result["comparables"]]
        self.assertEqual([e["value"] for e in dates], ["s10/26;c09/26", "s11/26;Unk", "Active"])
        self.assertEqual([e["page"] for e in dates], [2,2,3])
        self.assertTrue(all(e["status"] == "extracted" and e["bbox"] for e in dates))

    def test_aci_joined_above_grade_label(self):
        fixture(self.pdf, first_gla="1,850", above_grade_label="Finished area abovegrade contains:")
        result = parse(self.pdf)
        self.assertEqual(result["firstPageEvidence"][0]["grossLivingArea"]["value"], "1850")
        self.assertEqual(result["subjectGla"]["value"], "1850")

    def test_first_page_numeric_fields_with_offset_and_repeated_borrower(self):
        for price, age, offset in (("495,000", "10", 2.5), ("679,000", "0", 0), ("", "15", 0.6)):
            with self.subTest(price=price, age=age):
                c = Canvas(str(self.pdf), pagesize=(612, 1008), invariant=1)
                c.setFont("Helvetica", 8)
                for x, y, label in (
                    (30, 950, "Property Address"), (30, 930, "Borrower"),
                    (150, 930, "Borrower"), (320, 910, "Tax Year"),
                    (420, 910, "R.E. Taxes"), (30, 800, "Contract Price $"),
                    (135, 800, "Date of Contract"), (30, 300, "Year Built"),
                    (150, 300, "Evidence of Infestation"),
                    (30, 288, "Effective Age (Yrs)"), (150, 288, "Dampness"),
                    (30, 210, "Finished area above grade"),
                ):
                    c.drawString(x, y, label)
                for x, y, value in ((370, 910, "2023"), (100, 800, price),
                                    (95, 300, "2002"), (105, 288, age)):
                    c.drawString(x, y-offset, value)
                c.save()
                with patch("socket.socket", side_effect=AssertionError("Network forbidden")):
                    result = parse(self.pdf)
                fields, = result["firstPageEvidence"]
                for key, expected in (("taxYear", "2023"), ("yearBuilt", "2002"),
                                      ("effectiveAge", age),
                                      ("contractPrice", price.replace(",", "") or None)):
                    e = fields[key]
                    self.assertEqual(e["value"], expected)
                    self.assertEqual(e["status"], "extracted" if expected is not None else "missing")
                    self.assertEqual(e["page"], 1)
                    if expected is not None:
                        self.assertEqual(len(e["bbox"]), 4)
                        self.assertGreater(e["bbox"][2], e["bbox"][0])
                        self.assertGreater(e["bbox"][3], e["bbox"][1])
                self.assertIsNone(result["score"])
                self.assertEqual(result["providerCalls"], 0)


    def test_first_page_subject_identifiers_preserve_leading_zeros(self):
        c = Canvas(str(self.pdf), pagesize=(612, 1008), invariant=1)
        c.setFont("Helvetica", 8)
        for x, y, value in (
            (30, 950, "Property Address"), (110, 950, "12 SAMPLE ST"),
            (315, 950, "City"), (345, 950, "City"),
            (450, 950, "State"), (475, 950, "NJ"),
            (510, 950, "Zip Code"), (555, 950, "07018"),
            (30, 938, "Borrower"), (450, 938, "County"), (490, 938, "County"),
            (30, 926, "Legal Description"), (110, 926, "Legal Description"),
            (30, 914, "Assessor's Parcel #"), (130, 914, "001-002"),
            (315, 914, "Tax Year"), (365, 914, "2023"),
            (450, 914, "R.E. Taxes"), (510, 914, "$ 0"),
            (30, 902, "Neighborhood Name"), (130, 902, "Sample"),
            (315, 902, "Map Reference"), (390, 902, "001"),
            (450, 902, "Census Tract"), (520, 902, "0413.00"),
            (30, 800, "Contract Price $"), (135, 800, "Date of Contract"),
            (30, 300, "Year Built"), (95, 300, "2002"),
            (30, 288, "Effective Age (Yrs)"), (105, 288, "0"),
            (30, 210, "Finished area above grade"),
        ):
            c.drawString(x, y, value)
        c.save()
        result = parse(self.pdf)
        fields, = result["firstPageEvidence"]
        expected = dict(propertyAddress="12 SAMPLE ST", city="City", state="NJ",
                        zipCode="07018", county="County", legalDescription="Legal Description",
                        parcelNumber="001-002", realEstateTaxes="0", neighborhoodName="Sample",
                        mapReference="001", censusTract="0413.00")
        for key, value in expected.items():
            with self.subTest(field=key):
                e = fields[key]
                self.assertEqual(e["value"], value)
                self.assertEqual(e["status"], "extracted")
                self.assertEqual(e["page"], 1)
                self.assertGreater(e["bbox"][2], e["bbox"][0])
        self.assertIsNone(result["score"])
        self.assertEqual(result["providerCalls"], 0)

    def test_first_page_gla_consensus_with_independent_grid(self):
        for gla in ("1,850", "2,475"):
            with self.subTest(gla=gla):
                fixture(self.pdf, continuation=False, first_gla=gla)
                result = parse(self.pdf)
                fields, = result["firstPageEvidence"]
                self.assertEqual(fields["grossLivingArea"]["value"], gla.replace(",", ""))
                self.assertEqual(fields["bathrooms"]["value"], "3.1")
                self.assertEqual(fields["totalRooms"]["value"], "8")
                self.assertEqual(fields["bedrooms"]["value"], "4")
                consensus = result["subjectGla"]
                self.assertEqual({e["page"] for e in consensus["evidence"]}, {1, 2})
                if gla == "1,850":
                    self.assertEqual(consensus["value"], "1850")
                    self.assertEqual(consensus["status"], "extracted")
                else:
                    self.assertIsNone(consensus["value"])
                    self.assertEqual(consensus["status"], "contradictory")
                    self.assertIn(dict(code="contradictory_values", field="subjectGla"), result["issues"])
                self.assertIsNone(result["score"])
                self.assertEqual(result["providerCalls"], 0)


    def test_cross_page_checks_preserve_sources_and_skip_missing(self):
        from parser import cross_page_checks

        def cell(value, page, status="extracted"):
            return dict(value=value, raw=value or "", status=status,
                        page=page, bbox=[10, 20, 40, 30])

        first = {k: cell(v, 1) for k, v in (
            ("propertyAddress", "14 SAMPLE ST"), ("city", "LAKEWOOD"),
            ("state", "NJ"), ("zipCode", "08701"),
            ("totalRooms", "8"), ("bedrooms", "4"), ("bathrooms", "3.1"),
            ("contractPrice", "495000"), ("assignmentType", "Purchase Transaction"))}
        grid = {k: cell(v, 2) for k, v in (
            ("address", "14 Sample St Lakewood, NJ 08701"),
            ("totalRooms", "7"), ("bedrooms", "4"), ("bathrooms", "2.1"))}
        out = dict(firstPageEvidence=[first], subjectDescriptionEvidence=[grid],
                   subjectPriceEvidence=[dict(salePrice=cell("495000", 2))], issues=[])
        checks = cross_page_checks(out)
        self.assertEqual({c["field"]: c["status"] for c in checks},
                         dict(propertyAddress="match", totalRooms="different",
                              bedrooms="match", bathrooms="different", contractPrice="match"))
        self.assertEqual({e["field"] for e in out["issues"]}, {"totalRooms", "bathrooms"})
        self.assertEqual(checks[0]["firstPage"]["components"], [
            first[k] for k in ("propertyAddress", "city", "state", "zipCode")])
        grid["address"] = cell("14 SAMPLE ST LAKEWOOD NJ 08071", 2)
        out["subjectPriceEvidence"] = [dict(salePrice=cell(None, 2, "missing"))]
        out["issues"] = []
        checks = cross_page_checks(out)
        self.assertEqual(len(checks), 4)
        self.assertEqual(checks[0]["status"], "different")
        self.assertEqual(checks[0]["grid"]["page"], 2)
        self.assertEqual(checks[0]["firstPage"]["page"], 1)
        self.assertEqual(first["zipCode"]["value"], "08701")


    def test_neighborhood_checkbox_selection_and_ambiguity(self):
        import pdfplumber
        from parser import first_page_neighborhood
        for mode, expected, value in (
            ("text", "extracted", "Suburban"),
            ("vector", "extracted", "Suburban"),
            ("empty", "missing", None),
            ("single_line", "ambiguous", None),
            ("multiple", "ambiguous", None),
        ):
            with self.subTest(mode=mode):
                c = Canvas(str(self.pdf), pagesize=(612, 792), invariant=1)
                c.setFont("Helvetica", 8)
                c.drawString(60, 700, "Neighborhood Characteristics")
                c.drawString(30, 688, "Location")
                for i, label in enumerate(("Urban", "Suburban", "Rural")):
                    x = 80 + 55*i
                    c.rect(x, 687, 8, 8)
                    c.drawString(x+11, 688, label)
                    if mode == "text" and i == 1:
                        c.drawString(x+1, 688, "X")
                    if (mode in ("vector", "single_line") and i == 1
                            or mode == "multiple" and i in (0, 1)):
                        c.line(x, 687, x+8, 695)
                        if mode != "single_line":
                            c.line(x, 695, x+8, 687)
                c.save()
                with pdfplumber.open(self.pdf) as pdf:
                    result = first_page_neighborhood(pdf.pages[0], 1)
                e = result["neighborhoodLocation"]
                self.assertEqual(e["status"], expected)
                self.assertEqual(e["value"], value)
                self.assertEqual(len(e["options"]), 3)
                self.assertEqual(e["page"], 1)
                if expected == "extracted":
                    self.assertIsNotNone(e["bbox"])
                    self.assertEqual(e["raw"], "X" if mode == "text" else "graphical_x")
                else:
                    self.assertIsNone(e["bbox"])












    def test_checkbox_enclosing_form_border(self):
        import pdfplumber
        from parser import detect_checkbox_mark

        cases = (
            ("empty",False,"extracted"),
            ("text_x",True,"extracted"),
            ("graphical_x",True,"extracted"),
            ("filled_mark",None,"ambiguous"),
            ("partial_mark",None,"ambiguous"),
            ("filled_enclosure",None,"ambiguous"),
            ("crossing_border",None,"ambiguous"),
        )

        for mode,expected,status in cases:
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,1008),
                    invariant=1
                )

                c.setLineWidth(4.4)
                c.rect(
                    20,60,570,873,
                    stroke=1,fill=0
                )

                c.setLineWidth(.4)
                c.setFont("Helvetica",7)

                x,y = 100,600
                c.rect(x,y,8,8)

                if mode == "text_x":
                    c.drawString(x+1,y+1,"X")

                if mode in ("graphical_x","partial_mark"):
                    c.line(x,y,x+8,y+8)

                    if mode == "graphical_x":
                        c.line(x,y+8,x+8,y)

                if mode == "filled_mark":
                    c.rect(
                        x+3,y+3,2,2,
                        stroke=0,fill=1
                    )

                if mode == "filled_enclosure":
                    c.rect(
                        x-5,y-5,18,18,
                        stroke=0,fill=1
                    )

                if mode == "crossing_border":
                    c.rect(
                        x+3,y-5,20,20,
                        stroke=1,fill=0
                    )

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    page = pdf.pages[0]

                    boxes = [
                        r for r in page.rects
                        if not r.get("fill")
                        and abs(r["width"]-8)<.1
                        and abs(r["height"]-8)<.1
                    ]

                    self.assertEqual(len(boxes),1)

                    value,raw,actual = detect_checkbox_mark(
                        page,boxes[0]
                    )

                    self.assertIs(value,expected)
                    self.assertEqual(actual,status)

                    if status == "ambiguous":
                        self.assertTrue(raw)



    def test_improvements_consistency_rules(self):
        from parser import improvements_checks

        cases = (
            ("IMP-001", {
                "parkingDriveway": False,
                "drivewayCapacity": "2"
            }),
            ("IMP-002", {
                "parkingGarage": False,
                "garageCapacity": "3"
            }),
            ("IMP-003", {
                "parkingCarport": True,
                "carportCapacity": "0"
            }),
            ("IMP-004", {
                "parkingNone": True,
                "parkingGarage": True
            }),
            ("IMP-005", {
                "parkingNone": True,
                "garageCapacity": "2"
            }),
            ("IMP-006", {
                "basementArea": "0",
                "basementFinishPct": "50"
            }),
            ("IMP-007", {
                "foundationFullBasement": False,
                "foundationPartialBasement": False,
                "basementArea": "1200"
            }),
            ("IMP-008", {
                "atticNone": True,
                "atticFinished": True
            }),
            ("IMP-009", {
                "amenityFireplace": False,
                "fireplaceCount": "1"
            }),
            ("IMP-010", {
                "amenityWoodstove": True,
                "woodstoveCount": "0"
            }),
            ("IMP-011", {
                "parkingGarage": False,
                "garageAttached": True
            }),
        )

        for rule,values in cases:
            with self.subTest(rule=rule):
                fields = {
                    key:dict(
                        value=value,
                        raw=str(value),
                        status="extracted",
                        page=3,
                        bbox=[10,20,30,40]
                    )
                    for key,value in values.items()
                }

                checks = improvements_checks({
                    "firstPageEvidence":[fields]
                })

                findings = [
                    c for c in checks
                    if c["ruleId"] == rule
                    and c["status"] == "different"
                ]

                self.assertEqual(len(findings),1)

                finding = findings[0]

                self.assertEqual(
                    finding["severity"],"warning"
                )
                self.assertEqual(finding["page"],3)
                self.assertEqual(
                    finding["policyBasis"],
                    "internal_consistency"
                )
                self.assertEqual(
                    finding["evidence"],fields
                )
                self.assertTrue(finding["message"])


    def test_improvements_valid_combinations(self):
        from parser import improvements_checks
        from copy import deepcopy

        values = {
            "parkingNone": False,
            "parkingDriveway": True,
            "drivewayCapacity": "2",
            "parkingGarage": True,
            "garageCapacity": "3",
            "parkingCarport": False,
            "carportCapacity": "0",
            "garageAttached": True,
            "garageDetached": False,
            "garageBuiltIn": False,
            "foundationFullBasement": True,
            "foundationPartialBasement": False,
            "basementArea": "1200",
            "basementFinishPct": "50",
            "atticNone": False,
            "atticDropStair": False,
            "atticStairs": True,
            "atticFloor": True,
            "atticScuttle": False,
            "atticFinished": True,
            "atticHeated": True,
            "amenityFireplace": True,
            "fireplaceCount": "1",
            "amenityWoodstove": False,
            "woodstoveCount": "0",
        }

        fields = {
            key:dict(
                value=value,
                raw=str(value),
                status="extracted",
                page=1,
                bbox=[10,20,30,40]
            )
            for key,value in values.items()
        }

        out = dict(
            firstPageEvidence=[fields],
            issues=[],
            score=None,
            providerCalls=0
        )

        original = deepcopy(out)

        checks = improvements_checks(out)

        self.assertEqual(len(checks),22)

        self.assertEqual(
            {c["ruleId"] for c in checks},
            {f"IMP-{n:03d}" for n in range(1,12)}
        )

        for check in checks:
            self.assertEqual(check["status"],"match")
            self.assertIsNone(check["severity"])
            self.assertIsNone(check["message"])

        self.assertEqual(out,original)


    def test_improvements_skip_unverified_evidence(self):
        from parser import improvements_checks

        cases = (
            ("missing", {"status":"missing","value":None}),
            ("ambiguous", {"status":"ambiguous"}),
            ("contradictory", {"status":"contradictory"}),
            ("no_bbox", {"bbox":None}),
            ("no_page", {"page":None}),
            ("different_page", {"page":2}),
            ("invalid_number", {"value":"unknown"}),
            ("negative_number", {"value":"-2"}),
            ("nan", {"value":"NaN"}),
            ("infinity", {"value":"Infinity"}),
            ("boolean_number", {"value":True}),
        )

        for mode,override in cases:
            with self.subTest(mode=mode):
                fields = {
                    "parkingGarage":dict(
                        value=False,
                        raw="",
                        status="extracted",
                        page=1,
                        bbox=[10,20,30,40]
                    ),
                    "garageCapacity":dict(
                        value="2",
                        raw="2",
                        status="extracted",
                        page=1,
                        bbox=[50,20,70,40]
                    )
                }

                fields["garageCapacity"].update(override)

                checks = improvements_checks({
                    "firstPageEvidence":[fields]
                })

                self.assertEqual(checks,[])

        self.assertEqual(improvements_checks({}),[])

        self.assertEqual(
            improvements_checks({
                "firstPageEvidence":[{
                    "parkingGarage":{
                        "value":False,
                        "status":"extracted",
                        "page":1,
                        "bbox":[10,20,30,40]
                    }
                }]
            }),
            []
        )


    def test_unsupported_checkbox_marks(self):
        import pdfplumber
        from parser import detect_checkbox_mark

        cases = (
            ("empty", False, "extracted"),
            ("text_x", True, "extracted"),
            ("graphical_x", True, "extracted"),
            ("unknown_text", None, "ambiguous"),
            ("partial_line", None, "ambiguous"),
            ("short_line", None, "ambiguous"),
            ("filled_rectangle", None, "ambiguous"),
            ("filled_circle", None, "ambiguous"),
            ("nearby_mark", False, "extracted"),
            ("border_line", False, "extracted"),
            ("mixed_marks", None, "ambiguous"),
        )

        for mode, expected, status in cases:
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,792),
                    invariant=1
                )

                c.setFont("Helvetica",7)
                x, y = 100, 600
                c.rect(x,y,8,8)

                if mode in ("text_x", "mixed_marks"):
                    c.drawString(x+1,y+1,"X")

                if mode == "graphical_x":
                    c.line(x,y,x+8,y+8)
                    c.line(x,y+8,x+8,y)

                if mode == "unknown_text":
                    c.drawString(x+1,y+1,"?")

                if mode == "partial_line":
                    c.line(x,y,x+8,y+8)

                if mode == "short_line":
                    c.line(x+2,y+4,x+6,y+4)

                if mode in ("filled_rectangle", "mixed_marks"):
                    c.rect(
                        x+3,y+3,2,2,
                        stroke=0,fill=1
                    )

                if mode == "filled_circle":
                    c.circle(
                        x+4,y+4,2,
                        stroke=0,fill=1
                    )

                if mode == "nearby_mark":
                    c.drawString(x+12,y+1,"X")

                if mode == "border_line":
                    c.line(x,y,x+8,y)

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    page = pdf.pages[0]

                    boxes = [
                        r for r in page.rects
                        if not r.get("fill")
                        and abs(r["width"]-8)<.1
                        and abs(r["height"]-8)<.1
                    ]

                    self.assertEqual(len(boxes),1)

                    value, raw, actual = detect_checkbox_mark(
                        page, boxes[0]
                    )

                    self.assertIs(value,expected)
                    self.assertEqual(actual,status)

                    if status == "ambiguous":
                        self.assertTrue(raw)

                    if expected is False:
                        self.assertEqual(raw,"")


    def test_grouped_checkbox_unsupported_mark(self):
        import pdfplumber
        from parser import first_page_neighborhood

        for mode in (
            "unknown_only",
            "valid_plus_unknown",
            "valid_plus_partial",
        ):
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,792),
                    invariant=1
                )

                c.setFont("Helvetica",8)
                c.drawString(
                    60,700,"Neighborhood Characteristics"
                )
                c.drawString(30,688,"Location")

                for i,label in enumerate(
                    ("Urban","Suburban","Rural")
                ):
                    x = 80+55*i
                    c.rect(x,687,8,8)
                    c.drawString(x+11,688,label)

                    if i == 0 and mode != "unknown_only":
                        c.drawString(x+1,688,"X")

                    if i == 1:
                        if mode == "valid_plus_partial":
                            c.line(x,687,x+8,695)
                        else:
                            c.drawString(x+1,688,"?")

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_neighborhood(
                        pdf.pages[0],1
                    )

                field = fields["neighborhoodLocation"]

                self.assertIsNone(field["value"])
                self.assertEqual(field["status"],"ambiguous")
                self.assertIsNone(field["bbox"])
                self.assertEqual(field["page"],1)

                option = field["options"][1]

                self.assertIsNone(option["selected"])
                self.assertEqual(option["status"],"ambiguous")
                self.assertIsNotNone(option["bbox"])
                self.assertTrue(option["mark"])



    def test_improvement_group_unsupported_marks(self):
        import pdfplumber
        from parser import first_page_improvement_checkboxes

        for mode in (
            "unknown_only",
            "valid_plus_unknown",
            "valid_plus_partial",
            "valid_plus_filled",
        ):
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,1008),
                    invariant=1
                )

                c.setFont("Helvetica",7)
                c.drawString(60,700,"General Description")

                def box(x,y,label,checked=False):
                    c.rect(x,y-1,8,8)
                    c.drawString(x+11,y,label)

                    if checked:
                        c.drawString(x+1,y,"X")

                box(48,687,"One",True)
                box(79,687,"One with Accessory Unit")

                box(49,663,"Det.",mode!="unknown_only")
                box(78,663,"Att.")
                box(106,663,"S-Det./End Unit")

                if mode == "valid_plus_partial":
                    c.line(78,662,86,670)
                elif mode == "valid_plus_filled":
                    c.circle(82,666,2,stroke=0,fill=1)
                else:
                    c.drawString(79,663,"?")

                box(29,650,"Existing",True)
                box(70,650,"Proposed")
                box(114,650,"Under Const.")

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_improvement_checkboxes(
                        pdf.pages[0],3
                    )

                field = fields["propertyAttachmentType"]

                self.assertIsNone(field["value"])
                self.assertEqual(field["status"],"ambiguous")
                self.assertEqual(field["page"],3)
                self.assertIsNone(field["bbox"])

                option = field["options"][1]

                self.assertIsNone(option["selected"])
                self.assertEqual(option["status"],"ambiguous")
                self.assertIsNotNone(option["bbox"])
                self.assertTrue(option["mark"])

                self.assertEqual(
                    fields["unitType"]["value"],"One"
                )
                self.assertEqual(
                    fields["constructionStatus"]["value"],
                    "Existing"
                )


    def test_site_group_unsupported_marks(self):
        import pdfplumber
        from parser import first_page_site_checkboxes

        for mode in (
            "unknown_only",
            "valid_plus_unknown",
            "valid_plus_partial",
            "valid_plus_filled",
        ):
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,792),
                    invariant=1
                )

                c.setFont("Helvetica",8)
                c.drawString(30,700,"Dimensions")

                y = 627

                for x,label in (
                    (30,"Electricity"),
                    (210,"Water"),
                    (410,"Street"),
                    (440,"Asphalt"),
                ):
                    c.drawString(x,y,label)

                for i,x in enumerate(
                    (78,108,280,310,538,570)
                ):
                    c.rect(x,y-1,8,8)

                    if i in (2,4) or (
                        i == 0 and mode != "unknown_only"
                    ):
                        c.drawString(x+1,y,"X")

                    if i == 1:
                        if mode == "valid_plus_partial":
                            c.line(x,y-1,x+8,y+7)
                        elif mode == "valid_plus_filled":
                            c.rect(
                                x+3,y+2,2,2,
                                stroke=0,fill=1
                            )
                        else:
                            c.drawString(x+1,y,"?")

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_site_checkboxes(
                        pdf.pages[0],1
                    )

                field = fields["electricity"]

                self.assertIsNone(field["value"])
                self.assertEqual(field["status"],"ambiguous")
                self.assertEqual(field["page"],1)
                self.assertIsNone(field["bbox"])

                option = field["options"][1]

                self.assertIsNone(option["selected"])
                self.assertEqual(option["status"],"ambiguous")
                self.assertIsNotNone(option["bbox"])
                self.assertTrue(option["mark"])

                for key in ("water","streetOwnership"):
                    self.assertEqual(
                        fields[key]["value"],"Public"
                    )
                    self.assertEqual(
                        fields[key]["status"],"extracted"
                    )


    def test_appliance_checkbox_fields(self):
        import tempfile
        import pdfplumber
        from reportlab.pdfgen import canvas
        from parser import first_page_appliance_checkboxes

        specs = [
            ("applianceRefrigerator", "Refrigerator"),
            ("applianceRangeOven", "Range/Oven"),
            ("applianceDishwasher", "Dishwasher"),
            ("applianceDisposal", "Disposal"),
            ("applianceMicrowave", "Microwave"),
            ("applianceWasherDryer", "Washer/Dryer"),
            ("applianceOther", "Other"),
        ]

        layouts = [
            (549, [67, 120, 176, 227, 270, 317, 377]),
            (562, [67, 121, 177, 232, 277, 331, 392]),
        ]

        cases = [
            ("text", {0, 1, 2, 4}),
            ("text", {0, 1, 2, 3, 4, 5}),
            ("graphic", {1, 2, 3}),
            ("text", set()),
            ("text", set(range(7))),
            ("duplicate_other", {6}),
            ("duplicate_other", set()),
            ("missing_anchor", {1}),
            ("missing_box", {3}),
            ("partial", {3}),
        ]

        for y, positions in layouts:
            for mode, selected in cases:
                with self.subTest(
                    y=y, mode=mode, selected=selected
                ):
                    with tempfile.TemporaryDirectory() as tmp:
                        path = str(Path(tmp) / "appliances.pdf")

                        c = canvas.Canvas(
                            path, pagesize=(612, 1008)
                        )
                        c.setFont("Helvetica", 7)

                        c.drawString(
                            60, 700, "General Description"
                        )

                        for i, (_, label) in enumerate(specs):
                            x = positions[i]

                            if mode == "missing_anchor" and i == 0:
                                continue

                            c.drawString(x + 11, y, label)

                            if mode == "missing_box" and i == 3:
                                continue

                            c.rect(x, y - 1, 8, 8)

                            if i not in selected:
                                continue

                            if mode in ("graphic", "partial"):
                                c.line(
                                    x, y - 1, x + 8, y + 7
                                )

                                if mode == "graphic":
                                    c.line(
                                        x, y + 7, x + 8, y - 1
                                    )
                            else:
                                c.drawString(x + 1, y, "X")

                        if mode == "duplicate_other":
                            c.rect(394, y + 12, 8, 8)
                            c.drawString(405, y + 13, "Other")

                            if 6 not in selected:
                                c.drawString(
                                    395, y + 13, "X"
                                )

                        c.save()

                        with pdfplumber.open(path) as pdf:
                            result = first_page_appliance_checkboxes(
                                pdf.pages[0], 3
                            )

                        self.assertEqual(len(result), 7)

                        for i, (key, _) in enumerate(specs):
                            field = result[key]

                            self.assertEqual(field["page"], 3)

                            if mode == "missing_anchor":
                                self.assertIsNone(field["value"])
                                self.assertEqual(
                                    field["status"], "missing"
                                )
                                continue

                            if (
                                mode in ("missing_box", "partial")
                                and i == 3
                            ):
                                self.assertIsNone(field["value"])
                                self.assertEqual(
                                    field["status"], "ambiguous"
                                )
                                continue

                            self.assertIs(
                                field["value"], i in selected
                            )

                            self.assertEqual(
                                field["status"], "extracted"
                            )

                            self.assertIsNotNone(field["bbox"])

                            if mode == "graphic" and i in selected:
                                self.assertEqual(
                                    field["raw"], "graphical_x"
                                )

    def test_parking_amenity_checkbox_fields(self):
        import tempfile
        import pdfplumber
        from reportlab.pdfgen import canvas
        from parser import first_page_parking_amenity_checkboxes

        specs = [
            ("parkingNone", "None", 525, 625),
            ("parkingDriveway", "Driveway", 473, 613),
            ("parkingGarage", "Garage", 473, 587),
            ("parkingCarport", "Carport", 473, 575),
            ("garageAttached", "Att.", 473, 563),
            ("garageDetached", "Det.", 514, 563),
            ("garageBuiltIn", "Built-in", 554, 563),
            ("amenityFireplace", "Fireplace(s)", 314, 587),
            ("amenityWoodstove", "Woodstove(s)", 394, 599),
            ("amenityFence", "Fence", 394, 587),
            ("amenityPatioDeck", "Patio/Deck", 314, 575),
            ("amenityPorch", "Porch", 394, 575),
            ("amenityPool", "Pool", 314, 563),
            ("amenityOther", "Other", 394, 563),
        ]

        cases = [
            ("text", {1, 2, 6, 7, 9, 10, 11}),
            ("text", {1, 10, 11}),
            ("graphic", {1, 2, 4, 9, 10, 11}),
            ("text", {0, 3, 5, 8, 12, 13}),
            ("text", set()),
            ("duplicate_other", {13}),
            ("duplicate_other", set()),
            ("missing_pool", {13}),
            ("missing_box", {2}),
            ("partial", {2}),
        ]

        for mode, selected in cases:
            with self.subTest(mode=mode, selected=selected):
                with tempfile.TemporaryDirectory() as tmp:
                    path = str(Path(tmp) / "parking.pdf")

                    c = canvas.Canvas(
                        path, pagesize=(612, 1008)
                    )
                    c.setFont("Helvetica", 7)
                    c.drawString(
                        60, 700, "General Description"
                    )

                    for i, (_, label, x, y) in enumerate(specs):

                        if mode == "missing_pool" and i == 12:
                            continue

                        c.drawString(x + 11, y, label)

                        if mode == "missing_box" and i == 2:
                            continue

                        c.rect(x, y - 1, 8, 8)

                        if i not in selected:
                            continue

                        if mode in ("graphic", "partial"):
                            c.line(x, y - 1, x + 8, y + 7)

                            if mode == "graphic":
                                c.line(x, y + 7, x + 8, y - 1)
                        else:
                            c.drawString(x + 1, y, "X")

                    if mode == "duplicate_other":
                        c.rect(394, 551, 8, 8)
                        c.drawString(405, 552, "Other")

                        if 13 not in selected:
                            c.drawString(395, 552, "X")

                    c.save()

                    with pdfplumber.open(path) as pdf:
                        result = first_page_parking_amenity_checkboxes(
                            pdf.pages[0], 3
                        )

                    self.assertEqual(len(result), 14)

                    for i, (key, _, _, _) in enumerate(specs):
                        field = result[key]

                        self.assertEqual(field["page"], 3)

                        if mode == "missing_pool" and i in (12, 13):
                            self.assertIsNone(field["value"])
                            self.assertEqual(
                                field["status"], "missing"
                            )
                            continue

                        if mode in ("missing_box", "partial") and i == 2:
                            self.assertIsNone(field["value"])
                            self.assertEqual(
                                field["status"], "ambiguous"
                            )
                            continue

                        self.assertIs(
                            field["value"], i in selected
                        )
                        self.assertEqual(
                            field["status"], "extracted"
                        )
                        self.assertIsNotNone(field["bbox"])

                        if mode == "graphic" and i in selected:
                            self.assertEqual(
                                field["raw"], "graphical_x"
                            )

    def test_attic_hvac_checkbox_fields(self):
        import tempfile
        import pdfplumber
        from reportlab.pdfgen import canvas
        from parser import first_page_attic_hvac_checkboxes

        specs = [
            ("atticNone", "None", 100, 599),
            ("atticDropStair", "Drop Stair", 29, 587),
            ("atticStairs", "Stairs", 100, 587),
            ("atticFloor", "Floor", 29, 575),
            ("atticScuttle", "Scuttle", 100, 575),
            ("atticFinished", "Finished", 29, 563),
            ("atticHeated", "Heated", 100, 563),
            ("heatingFWA", "FWA", 200, 599),
            ("heatingHWBB", "HWBB", 233, 599),
            ("heatingRadiant", "Radiant", 271, 599),
            ("heatingOther", "Other", 171, 587),
            ("coolingCentral", "Central Air Conditioning", 203, 575),
            ("coolingIndividual", "Individual", 171, 563),
            ("coolingOther", "Other", 243, 563),
        ]

        cases = [
            ("text", {2, 3, 9, 11}),
            ("text", {2, 3, 7, 11}),
            ("graphic", {4, 7, 11}),
            ("text", {10}),
            ("text", {13}),
            ("text", {10, 13}),
            ("text", set()),
            ("missing", {7}),
            ("partial", {7}),
        ]

        for mode, selected in cases:
            with self.subTest(mode=mode, selected=selected):
                with tempfile.TemporaryDirectory() as tmp:
                    path = str(Path(tmp) / "attic_hvac.pdf")

                    c = canvas.Canvas(
                        path, pagesize=(612, 1008)
                    )
                    c.setFont("Helvetica", 7)

                    c.drawString(
                        60, 700, "General Description"
                    )

                    c.drawString(29, 599, "Attic")
                    c.drawString(171, 599, "Heating")
                    c.drawString(171, 575, "Cooling")

                    for i, (_, label, x, y) in enumerate(specs):

                        c.drawString(x + 11, y, label)

                        if mode == "missing" and i == 7:
                            continue

                        c.rect(x, y - 1, 8, 8)

                        if i not in selected:
                            continue

                        if mode in ("graphic", "partial"):
                            c.line(
                                x, y - 1, x + 8, y + 7
                            )

                            if mode == "graphic":
                                c.line(
                                    x, y + 7, x + 8, y - 1
                                )
                        else:
                            c.drawString(x + 1, y, "X")

                    c.save()

                    with pdfplumber.open(path) as pdf:
                        result = first_page_attic_hvac_checkboxes(
                            pdf.pages[0], 3
                        )

                    self.assertEqual(len(result), 14)

                    for i, (key, _, _, _) in enumerate(specs):
                        field = result[key]

                        self.assertEqual(field["page"], 3)

                        if mode in ("missing", "partial") and i == 7:
                            self.assertIsNone(field["value"])
                            self.assertEqual(
                                field["status"], "ambiguous"
                            )
                            continue

                        self.assertIs(
                            field["value"], i in selected
                        )
                        self.assertEqual(
                            field["status"], "extracted"
                        )
                        self.assertIsNotNone(field["bbox"])

                        if mode == "graphic" and i in selected:
                            self.assertEqual(
                                field["raw"], "graphical_x"
                            )

    def test_foundation_checkbox_fields(self):
        import tempfile
        import pdfplumber
        from reportlab.pdfgen import canvas
        from parser import first_page_foundation_checkboxes

        specs = [
            ("foundationSlab", "Concrete Slab", 171, 687),
            ("foundationCrawlSpace", "Crawl Space", 237, 687),
            ("foundationFullBasement", "Full Basement", 171, 675),
            ("foundationPartialBasement", "Partial Basement", 237, 675),
            ("basementOutsideEntry", "Outside Entry/Exit", 171, 638),
            ("basementSumpPump", "Sump Pump", 249, 638),
            ("evidenceOfInfestation", "Infestation", 216, 625),
            ("evidenceOfDampness", "Dampness", 171, 613),
            ("evidenceOfSettlement", "Settlement", 225, 613),
        ]

        cases = [
            ("text", {2, 4, 5}),
            ("graphic", {0}),
            ("graphic", {1, 3, 6, 7, 8}),
            ("text", set()),
            ("missing", {2}),
            ("partial", {2}),
        ]

        for mode, selected in cases:
            with self.subTest(mode=mode, selected=selected):
                with tempfile.TemporaryDirectory() as tmp:
                    path = str(Path(tmp) / "foundation.pdf")

                    c = canvas.Canvas(
                        path, pagesize=(612, 1008)
                    )
                    c.setFont("Helvetica", 7)
                    c.drawString(
                        60, 700, "General Description"
                    )
                    c.drawString(219, 700, "Foundation")

                    offset = 2 if mode == "graphic" else 0

                    for i, (_, label, x, y) in enumerate(specs):
                        x += offset

                        c.drawString(x + 11, y, label)

                        if mode == "missing" and i == 2:
                            continue

                        c.rect(x, y - 1, 8, 8)

                        if i not in selected:
                            continue

                        if mode in ("graphic", "partial"):
                            c.line(
                                x, y - 1, x + 8, y + 7
                            )

                            if mode == "graphic":
                                c.line(
                                    x, y + 7, x + 8, y - 1
                                )
                        else:
                            c.drawString(x + 1, y, "X")

                    c.save()

                    with pdfplumber.open(path) as pdf:
                        result = first_page_foundation_checkboxes(
                            pdf.pages[0], 3
                        )

                    self.assertEqual(len(result), 9)

                    for i, (key, _, _, _) in enumerate(specs):
                        field = result[key]

                        self.assertEqual(field["page"], 3)

                        if mode in ("missing", "partial") and i == 2:
                            self.assertIsNone(field["value"])
                            self.assertEqual(
                                field["status"], "ambiguous"
                            )
                            continue

                        self.assertIs(
                            field["value"], i in selected
                        )
                        self.assertEqual(
                            field["status"], "extracted"
                        )
                        self.assertIsNotNone(field["bbox"])

                        if mode == "graphic" and i in selected:
                            self.assertEqual(
                                field["raw"], "graphical_x"
                            )

    def test_improvement_checkbox_groups(self):
        import tempfile
        import pdfplumber
        from reportlab.pdfgen import canvas
        from parser import first_page_improvement_checkboxes

        cases = [
            ("text", (0,), "Detached", "extracted"),
            ("graphic", (2,), "Semi-detached/End Unit", "extracted"),
            ("graphic", (1,), "Attached", "extracted"),
            ("text", (0, 2), None, "ambiguous"),
            ("text", (), None, "missing"),
            ("missing", (0,), None, "ambiguous"),
        ]

        for mode, selected, expected, status in cases:
            with self.subTest(mode=mode, selected=selected):
                with tempfile.TemporaryDirectory() as tmp:
                    path = str(Path(tmp) / "checkboxes.pdf")
                    c = canvas.Canvas(path, pagesize=(612, 1008))
                    c.setFont("Helvetica", 7)

                    offset = 3 if mode == "graphic" else 0

                    c.drawString(60, 700, "General Description")

                    def box(x, y, label, checked):
                        x += offset
                        c.rect(x, y - 1, 8, 8)

                        c.drawString(x + 11, y, label)

                        if checked:
                            if mode == "graphic":
                                c.line(x, y - 1, x + 8, y + 7)
                                c.line(x, y + 7, x + 8, y - 1)
                            else:
                                c.drawString(x + 1, y, "X")

                    box(48, 687, "One", True)
                    box(79, 687, "One with Accessory Unit", False)

                    for i, (x, label) in enumerate([
                        (49, "Det."),
                        (78, "Att."),
                        (106, "S-Det./End Unit"),
                    ]):
                        if mode == "missing" and i == 1:
                            continue

                        box(x, 663, label, i in selected)

                    box(29, 650, "Existing", True)
                    box(70, 650, "Proposed", False)
                    box(114, 650, "Under Const.", False)

                    c.save()

                    with pdfplumber.open(path) as pdf:
                        result = first_page_improvement_checkboxes(
                            pdf.pages[0], 3
                        )

                    self.assertEqual(
                        result["unitType"]["value"], "One"
                    )
                    self.assertEqual(
                        result["constructionStatus"]["value"],
                        "Existing"
                    )

                    field = result["propertyAttachmentType"]

                    self.assertEqual(field["value"], expected)
                    self.assertEqual(field["status"], status)
                    self.assertEqual(field["page"], 3)

                    if status == "extracted":
                        self.assertIsNotNone(field["bbox"])
                        self.assertEqual(
                            len(field["options"]), 3
                        )
                        self.assertEqual(
                            sum(o["selected"] for o in field["options"]),
                            1
                        )
                        if mode == "graphic":
                            self.assertEqual(
                                field["raw"], "graphical_x"
                            )
                    else:
                        self.assertIsNone(field["bbox"])

    def test_parking_heating_and_amenities(self):
        import pdfplumber
        from parser import first_page_improvement_materials

        for mode in ("valid", "zero", "blank", "invalid"):
            with self.subTest(mode=mode):
                c = Canvas(str(self.pdf), pagesize=(612,792), invariant=1)
                c.setFont("Helvetica",8)
                c.drawString(60,700,"General Description")

                numbers = {
                    "valid": ("6","3","2","1","4"),
                    "zero": ("0","0","0","0","0"),
                    "blank": ("","","","",""),
                    "invalid": ("ABC","-1","1.5","X","?"),
                }[mode]

                rows = (
                    ("drivewayCapacity",520,616,"# of Cars",575,numbers[0],True),
                    ("drivewaySurface",465,604,"Driveway Surface",550,"PAVERS",False),
                    ("garageCapacity",520,592,"# of Cars",575,numbers[1],True),
                    ("carportCapacity",520,580,"# of Cars",575,numbers[2],True),
                    ("heatingFuel",245,592,"Fuel",280,"GAS",False),
                    ("fireplaceCount",312,592,"Fireplace(s) #",375,numbers[3],True),
                    ("woodstoveCount",392,604,"Woodstove(s) #",455,numbers[4],True),
                    ("fenceDescription",395,592,"Fence",425,"NONE",False),
                    ("patioDeckDescription",312,580,"Patio/Deck",365,"DECK",False),
                )

                c.drawString(478,616,"Driveway")
                c.drawString(478,592,"Garage")
                c.drawString(478,580,"Carport")

                for key,x,y,label,vx,value,numeric in rows:
                    c.drawString(x,y,label)
                    c.drawString(vx,y,value)

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_improvement_materials(
                        pdf.pages[0],1
                    )

                for key,x,y,label,vx,value,numeric in rows:
                    field = fields[key]
                    status = "extracted"
                    expected = value

                    if numeric and mode == "blank":
                        status = "missing"
                        expected = None
                    elif numeric and mode == "invalid":
                        status = "ambiguous"
                        expected = None

                    self.assertEqual(field["value"],expected,key)
                    self.assertEqual(field["status"],status,key)
                    self.assertEqual(field["raw"],value,key)
                    self.assertEqual(field["page"],1,key)

                    if value:
                        self.assertIsNotNone(field["bbox"],key)
                        self.assertAlmostEqual(
                            field["bbox"][0],vx,places=1
                        )
                    else:
                        self.assertIsNone(field["bbox"],key)


    def test_aci_uppercase_improvements_and_shifted_interior(self):
        import pdfplumber
        from parser import first_page_improvement_materials
        c = Canvas(str(self.pdf), pagesize=(612,1008), invariant=1)
        c.setFont("Helvetica", 7)
        for x,y,label in (
            (60,700,"GENERAL DESCRIPTION"), (463,700,"INTERIOR"),
            (313,688,"Foundation Walls"), (381,688,"Brick/Good"),
            (463,688,"Floors"), (513,688,"Tile/Good"),
            (313,676,"Exterior Walls"), (381,676,"Wood/Good"),
            (463,676,"Walls"), (513,676,"Plaster/Good"),
            (474,619,"Driveway"), (510,619,"# of Cars"), (550,619,"4"),
            (463,607,"Driveway Surface"), (520,607,"Gravel"),
            (400,607,"WoodStove(s) #"), (453,607,"0"),
            (474,596,"Garage"), (510,596,"# of Cars"), (550,596,"3"),
            (474,584,"Carport"), (510,584,"# of Cars"), (550,584,"0"),
        ):
            c.drawString(x,y,label)
        c.save()
        with pdfplumber.open(self.pdf) as pdf:
            fields = first_page_improvement_materials(pdf.pages[0], 3)
        expected = {
            "foundationWalls": ("Brick/Good",381),
            "floors": ("Tile/Good",513),
            "exteriorWalls": ("Wood/Good",381),
            "interiorWalls": ("Plaster/Good",513),
            "drivewayCapacity": ("4",550),
            "drivewaySurface": ("Gravel",520),
            "woodstoveCount": ("0",453),
            "garageCapacity": ("3",550),
            "carportCapacity": ("0",550),
        }
        for key,(value,left) in expected.items():
            with self.subTest(field=key):
                self.assertEqual(fields[key]["value"],value)
                self.assertEqual(fields[key]["page"],3)
                self.assertEqual(fields[key]["status"],"extracted")
                self.assertAlmostEqual(fields[key]["bbox"][0],left,places=1)

    def test_compact_parking_capacity_rows(self):
        import pdfplumber
        from parser import first_page_improvement_materials

        for mode in ("valid", "zero", "blank", "invalid"):
            with self.subTest(mode=mode):
                c = Canvas(
                    str(self.pdf),
                    pagesize=(612,792),
                    invariant=1
                )
                c.setFont("Helvetica",7)
                c.drawString(60,700,"General Description")

                values = {
                    "valid": ("2","2","0"),
                    "zero": ("0","0","0"),
                    "blank": ("","",""),
                    "invalid": ("ABC","-1","1.5"),
                }[mode]

                rows = (
                    ("drivewayCapacity","Driveway",619.52),
                    ("garageCapacity","Garage",596.72),
                    ("carportCapacity","Carport",585.32),
                )

                for (key,label,y),value in zip(rows,values):
                    c.drawString(478,y,label)
                    c.drawString(516,y,"# of Cars")
                    c.drawString(566,y-.61,value)

                c.save()

                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_improvement_materials(
                        pdf.pages[0],3
                    )

                for (key,label,y),value in zip(rows,values):
                    field = fields[key]

                    expected = (
                        value if mode in ("valid","zero")
                        else None
                    )

                    status = {
                        "valid": "extracted",
                        "zero": "extracted",
                        "blank": "missing",
                        "invalid": "ambiguous",
                    }[mode]

                    self.assertEqual(field["value"],expected,key)
                    self.assertEqual(field["status"],status,key)
                    self.assertEqual(field["raw"],value,key)
                    self.assertEqual(field["page"],3,key)

                    if value:
                        self.assertIsNotNone(field["bbox"],key)
                        self.assertAlmostEqual(
                            field["bbox"][0],566,places=1
                        )
                    else:
                        self.assertIsNone(field["bbox"],key)

    def test_improvement_materials_and_basement_values(self):
        import pdfplumber
        from parser import first_page_improvement_materials
        for area, percent, status in (("0","0","extracted"),
                                      ("2,475","50","extracted"),
                                      ("1656","101","ambiguous"),
                                      ("","", "missing")):
            with self.subTest(area=area,percent=percent):
                c=Canvas(str(self.pdf),pagesize=(612,792),invariant=1)
                c.setFont("Helvetica",8)
                for x,y,label in (
                    (60,700,"General Description"),
                    (30,676,"# of Stories"),(100,676,"2"),
                    (30,640,"Design (Style)"),(100,640,"Traditional"),
                    (170,664,"Basement Area"),(265,664,area),(292,664,"sq.ft."),
                    (170,652,"Basement Finish"),(285,652,percent),(301,652,"%"),
                    (313,688,"Foundation Walls"),(385,688,"Concrete/Avg"),
                    (465,688,"Floors"),(510,688,"Cpt/Tile/Avg+"),
                    (313,652,"Gutters & Downspouts"),(410,652,"None"),
                    (465,676,"Walls"),(510,676,"Drywall/Avg"),
                ):
                    c.drawString(x,y,label)
                c.save()
                with pdfplumber.open(self.pdf) as pdf:
                    fields=first_page_improvement_materials(pdf.pages[0],1)
                self.assertEqual(fields["basementArea"]["value"],area.replace(",","") or None)
                self.assertEqual(fields["basementFinishPct"]["status"],status)
                self.assertEqual(fields["basementFinishPct"]["value"],percent if status=="extracted" else None)
                for key,value in (("stories","2"),("designStyle","Traditional"),
                                  ("foundationWalls","Concrete/Avg"),("floors","Cpt/Tile/Avg+"),
                                  ("guttersDownspouts","None"),("interiorWalls","Drywall/Avg")):
                    self.assertEqual(fields[key]["value"],value)
                    self.assertEqual(fields[key]["page"],1)
                    self.assertIsNotNone(fields[key]["bbox"])

    def test_site_checkboxes_and_descriptions(self):
        import pdfplumber
        from parser import first_page_site_checkboxes, first_page_site_descriptions
        for mode in ("text", "vector", "multiple", "empty"):
            with self.subTest(mode=mode):
                c = Canvas(str(self.pdf), pagesize=(612,792), invariant=1)
                c.setFont("Helvetica",8)
                c.drawString(30,700,"Dimensions")
                for y, labels in (
                    (627, ((30,"Electricity"),(210,"Water"),(410,"Street"),(440,"Asphalt"))),
                    (615, ((30,"Gas"),(210,"Sanitary Sewer"),(325,"SEPTIC"),(410,"Alley"),(440,"None"))),
                ):
                    for x, label in labels:
                        c.drawString(x,y,label)
                    for i,x in enumerate((78,108,280,310,538,570)):
                        c.rect(x,y-1,8,8)
                        selected = i in ((0,2,4) if y==627 else (0,3))
                        if mode=="multiple" and i==1:
                            selected=True
                        if selected and mode=="text":
                            c.drawString(x+1,y,"X")
                        elif selected and mode in ("vector","multiple"):
                            c.line(x,y-1,x+8,y+7)
                            c.line(x,y+7,x+8,y-1)
                c.save()
                with pdfplumber.open(self.pdf) as pdf:
                    page=pdf.pages[0]
                    fields=first_page_site_checkboxes(page,1)
                    descriptions=first_page_site_descriptions(page,1,fields)
                self.assertEqual(fields["electricity"]["status"],
                                 {"text":"extracted","vector":"extracted","multiple":"ambiguous","empty":"missing"}[mode])
                self.assertEqual(fields["alleyOwnership"]["status"],"missing")
                self.assertIsNone(fields["alleyOwnership"]["value"])
                if mode in ("text","vector"):
                    self.assertEqual(fields["sanitarySewer"]["value"],"Other")
                    self.assertEqual(fields["streetOwnership"]["value"],"Public")
                    self.assertEqual(fields["electricity"]["page"],1)
                    self.assertIsNotNone(fields["electricity"]["bbox"])
                for key,value in (("streetType","Asphalt"),("alleyType","None"),("sanitarySewerDescription","SEPTIC")):
                    self.assertEqual(descriptions[key]["value"],value)
                    self.assertEqual(descriptions[key]["status"],"extracted")
                    self.assertIsNotNone(descriptions[key]["bbox"])

    def test_neighborhood_numbers_and_consistency(self):
        import pdfplumber
        from parser import first_page_neighborhood_numbers, neighborhood_number_checks
        for other, predominant, expected in (
            ("---", "700", "incomplete"),
            ("0", "700", "match"),
            ("5", "1100", "different"),
            ("101", "700", "incomplete"),
        ):
            with self.subTest(other=other, predominant=predominant):
                c = Canvas(str(self.pdf), pagesize=(612, 792), invariant=1)
                c.setFont("Helvetica", 8)
                c.drawString(60, 700, "Neighborhood Characteristics")
                c.drawString(515, 700, "Present Land Use")
                c.drawString(434, 688, "PRICE")
                c.drawString(480, 688, "AGE")
                c.drawString(434, 676, "(000)")
                for i, (label, price, age) in enumerate((
                    ("Low", "500", "0"), ("High", "1,000", "120"),
                    ("Pred.", predominant, "20"),
                )):
                    y = 664 - i*12
                    c.drawString(434, y, price)
                    c.drawString(459, y, label)
                    c.drawString(480, y, age)
                for i, (label, value) in enumerate(zip(
                    ("One-Unit", "2-4 Unit", "Multi-Family", "Commercial", "Other"),
                    ("75", "5", "5", "15", other),
                )):
                    y = 688 - i*12
                    c.drawString(509, y, label)
                    c.drawString(570, y, value + "%")
                c.save()
                with pdfplumber.open(self.pdf) as pdf:
                    fields = first_page_neighborhood_numbers(pdf.pages[0], 1)
                self.assertEqual(len(fields), 11)
                self.assertEqual(fields["housingPriceHigh"]["value"], "1000000")
                self.assertEqual(fields["housingAgeLow"]["value"], "0")
                self.assertEqual(fields["landUseOther"]["status"],
                                 "missing" if other == "---" else "ambiguous" if other == "101" else "extracted")
                self.assertEqual(fields["landUseOther"]["value"],
                                 None if other in ("---", "101") else other)
                checks = {e["field"]: e for e in neighborhood_number_checks(fields)}
                self.assertEqual(checks["landUseTotal"]["status"], expected)
                self.assertEqual(checks["housingPrice"]["status"],
                                 "different" if predominant == "1100" else "match")
                self.assertEqual(checks["housingAge"]["status"], "match")
                self.assertEqual(fields["housingPriceHigh"]["page"], 1)
                self.assertIsNotNone(fields["housingPriceHigh"]["bbox"])


    def test_site_area_checks_preserve_independent_evidence(self):
        from parser import site_area_checks
        def cell(value, page=1, status="extracted"):
            return dict(value=value, raw=value or "", status=status,
                        page=page, bbox=[10, 20, 40, 30])
        for area, grid, dims, shape, expected in (
            ("117612.0", "3886", "38.86 X 100", "RECTANGLE", ["different", "different"]),
            ("5052", "5052", "11 ACRES", "RECTANGULAR", ["match", "different"]),
            ("6219", "6219", "60x103.65", "Rectangular", ["match", "match"]),
            ("6219", "6219", "60x103.65", "Irregular", ["match"]),
            ("6219", "6219.5", "unknown", "Rectangular", ["match"]),
            ("6219", "6220", "unknown", "Rectangular", ["different"]),
        ):
            with self.subTest(area=area, grid=grid, dims=dims, shape=shape):
                first = dict(siteArea=cell(area), siteDimensions=cell(dims),
                             siteShape=cell(shape))
                source = cell(grid, 2)
                out = dict(firstPageEvidence=[first],
                           subjectDescriptionEvidence=[dict(site=source)])
                checks = site_area_checks(out)
                self.assertEqual([c["status"] for c in checks], expected)
                self.assertEqual(checks[0]["reportedEvidence"], first["siteArea"])
                self.assertEqual(checks[0]["comparisonEvidence"], source)
                if len(checks) == 2 and "x" in dims.lower():
                    self.assertIn("assumed", checks[1]["assumption"])
                first["siteArea"] = cell(None, status="missing")
                self.assertEqual(site_area_checks(out), [])
                first["siteArea"] = cell(area)
                first["siteDimensions"] = cell(None, status="missing")
                source["page"] = 1
                self.assertEqual(site_area_checks(out), [])

    def test_first_page_not_inferred_from_comparable_grid(self):
        fixture(self.pdf)
        self.assertNotIn("firstPageEvidence", parse(self.pdf))

    def test_geometry_and_continuation_preserve_order_sign_blank_and_provenance(self):
        fixture(self.pdf)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "extracted_for_review")
        self.assertIsNone(result["score"])
        self.assertEqual(result["subjectGla"]["value"], "1850")
        self.assertEqual(result["appraisedValue"]["value"], "305000")
        comps = result["comparables"]
        self.assertEqual([c["number"] for c in comps], [1, 2, 4])
        self.assertEqual(comps[2]["numberEvidence"]["page"], 2)
        self.assertEqual(comps[0]["fields"]["salePrice"]["value"], "300000")
        self.assertEqual(comps[0]["fields"]["grossLivingArea"]["value"], "1700")
        self.assertEqual(comps[0]["adjustments"][0]["raw"], "($5,000)")
        self.assertEqual(comps[0]["adjustments"][0]["value"], "-5000")
        self.assertEqual(comps[0]["adjustments"][1]["value"], "0")
        self.assertIsNone(comps[1]["adjustments"][1]["value"])
        self.assertEqual(comps[1]["adjustments"][1]["status"], "missing")
        self.assertEqual(comps[0]["adjustments"][0]["bbox"], [375, 167, 435, 192])

    def test_positive_signs_on_main_and_continuation_grids(self):
        fixture(self.pdf, positive=True)
        with patch("socket.socket", side_effect=AssertionError("Network forbidden")):
            result = parse(self.pdf)
        self.assertIsNone(result["score"])
        self.assertEqual(result["issues"], [])
        self.assertEqual([c["number"] for c in result["comparables"]], [1, 2, 4])
        for comp, page, left in zip(result["comparables"], (1, 1, 2), (375, 505, 375)):
            cell = comp["adjustments"][0]
            self.assertEqual((cell["raw"], cell["value"]), ("+$5,000", "5000"))
            self.assertEqual(cell["page"], page)
            self.assertEqual(cell["bbox"], [left, 167, left + 60, 192])
            self.assertEqual(comp["fields"]["netAdjustment"]["value"], "5000")
            self.assertEqual(comp["fields"]["adjustedValue"]["value"], "305000")

    def test_conflicting_gla_and_adjusted_sale_arithmetic(self):
        fixture(self.pdf, conflict=True, bad_total=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "review_required")
        self.assertIsNone(result["subjectGla"]["value"])
        self.assertEqual({e["value"] for e in result["subjectGla"]["evidence"]}, {"1850", "1580"})
        self.assertIn("adjusted_price_discrepancy", {i["code"] for i in result["issues"]})

    def test_one_cent_adjusted_price_discrepancy_reports_both_values_and_page(self):
        fixture(self.pdf, adjusted_price="$295,000.01")
        result = parse(self.pdf)
        findings = [i for i in result["issues"] if i["code"] == "adjusted_price_discrepancy"]
        self.assertEqual([(i["comparable"], i["page"]) for i in findings], [(1,1),(2,1),(4,2)])
        for issue in findings:
            self.assertEqual(issue["calculated"], "295000")
            self.assertEqual(issue["printed"], "295000.01")
            self.assertEqual(issue["difference"], "0.01")
        self.assertIsNone(result["score"])

    def test_net_discrepancy_with_blank_cells(self):
        fixture(self.pdf, bad_net=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "review_required")
        self.assertIsNone(result["score"])
        self.assertEqual({i["comparable"] for i in result["issues"] if i["code"] == "net_adjustment_discrepancy"}, {1, 2, 4})
        self.assertIsNone(result["comparables"][1]["adjustments"][1]["value"])

    def test_nonpositive_comparable_source_is_preserved_and_flagged(self):
        for opts, field in ((dict(sale_price="$0"), "salePrice"),
                            (dict(comp_gla="0 sq. ft."), "grossLivingArea")):
            with self.subTest(field=field):
                fixture(self.pdf, **opts)
                result = parse(self.pdf)
                self.assertEqual(result["status"], "review_required")
                self.assertIsNone(result["score"])
                self.assertEqual(result["providerCalls"], 0)
                for comp in result["comparables"]:
                    cell = comp["fields"][field]
                    self.assertIsNone(cell["value"])
                    self.assertEqual(cell["status"], "ambiguous")
                    self.assertIn("0", cell["raw"])
                    self.assertIsNotNone(cell["bbox"])
                    self.assertIn(("nonpositive_comparable_value", field, comp["number"]),
                                  {(i["code"], i.get("field"), i.get("comparable")) for i in result["issues"]})

    def test_zero_price_or_area_never_divides_by_zero(self):
        fixture(self.pdf, continuation=False)
        def ev(raw, **kw):
            return evidence(raw, 1, [30, 30, 60, 40], **kw)
        for sale, area in (("0", "1500"), ("300000", "0"), ("0", "0")):
            with self.subTest(sale=sale, area=area):
                # Simulate an extracted zero supplied by a future parser path;
                # the final validator is defensive even if that path regresses.
                comp = dict(number=1, fields=dict(salePrice=ev(sale, signed=True),
                    grossLivingArea=ev(area, signed=True), pricePerSqFt=ev("0", signed=True),
                    netAdjustment=ev("0", signed=True), adjustedValue=ev(sale, signed=True)),
                    adjustments=[ev("0", signed=True)], grossAdjustmentPercent=ev("0", signed=True))
                g = dict(subject=ev("1850"), comps=[comp])
                with patch("parser.grid", return_value=g):
                    result = parse(self.pdf)
                self.assertEqual(result["status"], "review_required")
                self.assertIn("invalid_price_per_sqft_inputs", {i["code"] for i in result["issues"]})
                self.assertEqual(comp["fields"]["netAdjustment"]["value"], "0")
                self.assertIsNone(result["score"])

    def test_benchmark_rejects_scored_result(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic", "expected": {}}]))
        for unsafe in ({"score": 1, "providerCalls": 0}, {"score": None, "providerCalls": 1}):
            with patch("cli.parse", return_value=unsafe), self.assertRaises(ValueError):
                benchmark(manifest)

    def test_duplicate_comparable_is_review_required(self):
        fixture(self.pdf, duplicate=True)
        result = parse(self.pdf)
        self.assertIn("duplicate_comparable_number", {i["code"] for i in result["issues"]})
        _, states = measured(result)
        self.assertEqual(states["comparableOrder"], "contradictory")
        self.assertEqual(states["comp.2.salePrice"], "contradictory")

    def test_legacy_reconciliation_does_not_borrow_indicated_value(self):
        fixture(self.pdf, legacy_value=True)
        self.assertEqual(parse(self.pdf)["appraisedValue"]["value"], "305000")

    def test_indicated_value_is_separate_from_blank_final(self):
        fixture(self.pdf, continuation=False)
        # Append a verified grid-page line via a real synthetic PDF fixture.
        c = Canvas(str(self.pdf), pagesize=(612, 792), invariant=1)
        c.drawString(30, 700, "Indicated Value by Sales Comparison Approach $500,000")
        c.drawString(30, 680, "the real property that is the subject of this report is")
        c.drawString(30, 660, "$ , as of , which is the effective date.")
        c.save()
        g = dict(subject=evidence("1850", 1, [30, 30, 60, 40]), comps=[])
        with patch("parser.coordinate_grid", return_value=g):
            result = parse(self.pdf)
        self.assertEqual(result["indicatedSalesComparisonValue"]["value"], "500000")
        self.assertIsNone(result["appraisedValue"]["value"])
        self.assertIsNone(result["score"])

    def test_ppsf_and_gross_validation_with_verified_blank(self):
        fixture(self.pdf, continuation=False)
        def ev(raw, **kw):
            return evidence(raw, 1, [30, 30, 60, 40], **kw)
        comp = dict(number=1, fields=dict(salePrice=ev("300000"),
            grossLivingArea=ev("1500"), pricePerSqFt=ev("201.00"),
            netAdjustment=ev("-5000", signed=True), adjustedValue=ev("295000")),
            adjustments=[ev("-5000", signed=True), ev("", signed=True)],
            grossAdjustmentPercent=ev("1.0"))
        g = dict(subject=ev("1850"), comps=[comp])
        with patch("parser.grid", return_value=g):
            result = parse(self.pdf)
        issues = {i["code"]: i for i in result["issues"]}
        self.assertEqual(issues["price_per_sqft_discrepancy"]["calculated"], "200.00")
        self.assertEqual(issues["gross_adjustment_discrepancy"]["calculated"], "1.7")
        self.assertIsNone(comp["adjustments"][1]["value"])
        comp["adjustments"][1]["bbox"] = None
        with patch("parser.grid", return_value=g):
            result = parse(self.pdf)
        self.assertNotIn("gross_adjustment_discrepancy", {i["code"] for i in result["issues"]})

    def test_narrative_comparable_mentions_do_not_flag_grid(self):
        c = Canvas(str(self.pdf), pagesize=(612, 792), invariant=1)
        c.drawString(30, 700, "The comparable sale was reviewed by the appraiser.")
        c.save()
        result = parse(self.pdf)
        self.assertNotIn("unverified_grid", {i["code"] for i in result["issues"]})
        self.assertIn("no_verified_grid", {i["code"] for i in result["issues"]})

    def test_image_only_needs_ocr(self):
        fixture(self.pdf, scan=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "ocr_needed")
        self.assertIsNone(result["score"])

    def test_benchmark_uses_no_connections_and_no_report_values_in_output(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic",
            "expected": {"subjectGla": "1850", "appraisedValue": "305000",
                         "comparableOrder": [1, 2, 4], "comp.1.adjustment.2": "0",
                         "comp.2.adjustment.2": None, "comp.4.salePrice": "300000"}}]))
        with patch("socket.socket", side_effect=AssertionError("Network forbidden")):
            report = benchmark(manifest)
        self.assertEqual(report["providerCalls"], 0)
        self.assertEqual(report["vendors"]["synthetic"]["fields"]["salePrice"]["exact"], 1)
        self.assertNotIn("305000", json.dumps(report))

    def test_benchmark_counts_silent_missing_fields(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic",
            "expected": {"comp.99.salePrice": "300000"}}]))
        report = benchmark(manifest)["vendors"]["synthetic"]
        self.assertEqual(report["fields"]["salePrice"]["miss"], 1)
        self.assertEqual(report["unflaggedDifferences"]["salePrice"], 1)

    def test_cli_returns_no_score(self):
        fixture(self.pdf)
        raw = subprocess.check_output([sys.executable, str(Path(__file__).with_name("cli.py")), str(self.pdf)])
        self.assertIsNone(json.loads(raw)["score"])

    def test_cli_stdin_matches_file_input(self):
        fixture(self.pdf)
        cli = [sys.executable, str(Path(__file__).with_name("cli.py"))]
        direct = subprocess.check_output(cli + [str(self.pdf)])
        piped = subprocess.check_output(cli + ["--stdin"], input=self.pdf.read_bytes())
        self.assertEqual(json.loads(direct), json.loads(piped))

    def test_cli_stdin_rejects_invalid_and_oversized_input(self):
        cli = [sys.executable, str(Path(__file__).with_name("cli.py")), "--stdin"]
        for payload in (b"not a PDF", b"%PDF-" + b"x" * (15 * 1024 * 1024)):
            with self.subTest(size=len(payload)):
                run = subprocess.run(cli, input=payload, capture_output=True, timeout=20)
                self.assertEqual(run.returncode, 2)
                result = json.loads(run.stdout)
                self.assertIsNone(result["score"])
                self.assertEqual(result["providerCalls"], 0)

    def test_cli_rejects_ambiguous_stdin_and_file(self):
        cli = [sys.executable, str(Path(__file__).with_name("cli.py"))]
        run = subprocess.run(cli + [str(self.pdf), "--stdin"], capture_output=True)
        self.assertEqual(run.returncode, 2)


if __name__ == "__main__":
    unittest.main()

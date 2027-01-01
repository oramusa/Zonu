"""Text-layer regression fixtures for the Form 1004 certification columns."""
from io import BytesIO
import unittest

import pdfplumber
from reportlab.pdfgen import canvas

from certification import extract_certification


def fixture(subject_marks=("", "X", ""), comparable_marks=("", "X"),
            subject_dates=("12/01/2026", "12/03/2026"), comparable_date="12/02/2026",
            repeat_heading=True, second_aligned=False, missing_left=False):
    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=(612, 792))
    c.setFont("Helvetica", 9)

    def text(x, y, value):
        c.drawString(x, y, value)

    def option(y, label, mark):
        c.rect(316, y - 1, 8, 8, stroke=1, fill=0)
        if mark == "graphical":
            c.line(316, y - 1, 324, y + 7)
            c.line(316, y + 7, 324, y - 1)
        elif mark:
            text(317, y, mark)
        text(330, y, label)

    # The physical PDF page differs from the printed form's page number.
    c.showPage()
    c.setFont("Helvetica", 9)
    if not missing_left:
        text(36, 740, "APPRAISER")
    text(316, 740, "SUPERVISORY APPRAISER (ONLY IF REQUIRED)")
    text(36, 720, "Name:")
    text(90, 720, "Example Appraiser")
    if second_aligned:
        text(36, 610, "APPRAISER")
    if repeat_heading:
        text(316, 610, "SUPERVISORY APPRAISER")
    text(316, 590, "SUBJECT PROPERTY")
    option(575, "Did not inspect subject property", subject_marks[0])
    option(560, "Did inspect exterior of subject property from street", subject_marks[1])
    text(330, 545, "Date of Inspection:")
    text(430, 545, subject_dates[0])
    option(530, "Did inspect interior and exterior of subject property", subject_marks[2])
    text(330, 515, "Date of Inspection:")
    text(430, 515, subject_dates[1])
    text(316, 480, "COMPARABLE SALES")
    option(465, "Did not inspect exterior of comparable sales from street", comparable_marks[0])
    option(450, "Did inspect exterior of comparable sales from street", comparable_marks[1])
    text(330, 435, "Date of Inspection:")
    text(430, 435, comparable_date)
    c.save()
    buf.seek(0)
    return buf


class CertificationLayoutTests(unittest.TestCase):
    def extract(self, **kwargs):
        with pdfplumber.open(fixture(**kwargs)) as pdf:
            return extract_certification(pdf.pages[1], 2)

    def test_duplicate_supervisory_heading_selects_main_columns(self):
        r = self.extract()
        self.assertEqual(r["fields"]["name"]["value"], "Example Appraiser")
        self.assertEqual(r["page"], 2)
        self.assertEqual(r["signatureVerification"], "not_performed")
        self.assertEqual(r["licenseVerification"], "not_performed")

    def test_two_aligned_headings_are_ambiguous(self):
        self.assertIsNone(self.extract(second_aligned=True))

    def test_missing_main_left_heading(self):
        self.assertIsNone(self.extract(missing_left=True))

    def test_selected_exterior_row_even_when_both_dates_populated(self):
        r = self.extract()["inspectionFields"]
        date = r["subjectInspectionDate"]
        self.assertEqual(date["value"], "2026-12-01")
        self.assertEqual(date["page"], 2)
        self.assertEqual(date["selectionEvidence"]["page"], 2)
        self.assertEqual(date["selectionEvidence"]["raw"], "X")
        self.assertTrue(date["selectionEvidence"]["value"])
        with pdfplumber.open(fixture()) as pdf:
            source = pdf.pages[1].search("12/01/2026", regex=False)[0]
            for actual, key in zip(date["bbox"], ("x0", "top", "x1", "bottom")):
                self.assertAlmostEqual(actual, source[key], places=2)
        self.assertEqual(r["comparablesInspectionDate"]["value"], "2026-12-02")
        self.assertEqual(r["subjectInspectionType"]["value"], "Exterior from street")
        self.assertEqual(r["subjectInspectionType"]["selectionEvidence"],date["selectionEvidence"])
        self.assertEqual(r["comparablesInspectionType"]["value"], "Exterior from street")

    def test_selected_interior_row_with_graphical_x(self):
        r = self.extract(subject_marks=("", "", "graphical"))
        self.assertEqual(r["inspectionFields"]["subjectInspectionDate"]["value"], "2026-12-03")
        self.assertEqual(r["inspectionFields"]["subjectInspectionType"]["value"],"Interior and exterior")
        self.assertEqual(r["inspectionFields"]["subjectInspectionType"]["selectionEvidence"]["raw"],"graphical_x")

    def test_no_inspection_does_not_extract_a_date(self):
        r = self.extract(subject_marks=("X", "", ""), comparable_marks=("X", ""))
        fields=r["inspectionFields"]
        self.assertEqual(fields["subjectInspectionType"]["value"],"No inspection")
        self.assertEqual(fields["comparablesInspectionType"]["value"],"No exterior inspection from street")
        self.assertNotIn("subjectInspectionDate",fields)
        self.assertNotIn("comparablesInspectionDate",fields)

    def test_no_mark_does_not_choose_filled_row(self):
        r = self.extract(subject_marks=("", "", ""), subject_dates=("", "12/03/2026"))
        self.assertNotIn("subjectInspectionDate", r["inspectionFields"])
        self.assertNotIn("subjectInspectionType", r["inspectionFields"])
        self.assertIn("comparablesInspectionDate", r["inspectionFields"])

    def test_multiple_marks_do_not_choose_date(self):
        r = self.extract(subject_marks=("", "X", "X"))
        self.assertNotIn("subjectInspectionDate", r["inspectionFields"])
        self.assertNotIn("subjectInspectionType", r["inspectionFields"])

    def test_unknown_mark_blocks_selection(self):
        r = self.extract(subject_marks=("?", "X", ""))
        self.assertNotIn("subjectInspectionDate", r["inspectionFields"])
        self.assertNotIn("subjectInspectionType", r["inspectionFields"])

    def test_blank_selected_row_never_borrows_other_date(self):
        r = self.extract(subject_dates=("", "12/03/2026"))
        self.assertNotIn("subjectInspectionDate", r["inspectionFields"])
        self.assertEqual(r["inspectionFields"]["subjectInspectionType"]["value"],"Exterior from street")

    def test_invalid_selected_date_remains_ambiguous(self):
        r = self.extract(subject_dates=("13/01/2026", "12/03/2026"))
        date = r["inspectionFields"]["subjectInspectionDate"]
        self.assertEqual(date["status"], "ambiguous")
        self.assertIsNone(date["value"])


if __name__ == "__main__":
    unittest.main()

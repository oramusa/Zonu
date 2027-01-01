"""Synthetic subject/contract choice fixtures, with no source property data."""
import unittest

import pdfplumber

from parser import first_page_subject_contract_checkboxes
from test_rounded_checkboxes import draw_box, page_data


class SubjectContractCheckboxTests(unittest.TestCase):
    def fixture(self, kind, purchase_mark="", refinance_mark="", other_mark=""):
        def draw(c):
            def label(x, top, text):
                c.setFont("Helvetica", 7)
                c.drawString(x, 1008-top-8, text)

            def checkbox(x, top, text, mark=""):
                if kind == "rounded":
                    draw_box(c, x, top, mark)
                else:
                    c.rect(x, 1008-top-9, 8, 8)
                    if mark == "X":
                        c.line(x, 1008-top-1, x+8, 1008-top-9)
                        c.line(x, 1008-top-9, x+8, 1008-top-1)
                    elif mark:
                        label(x+1, top-1, mark)
                label(x+12, top, text)

            label(28, 80, "Property Address")
            label(28, 137, "Occupant")
            checkbox(65, 137, "Owner", "X")
            checkbox(114, 137, "Tenant")
            checkbox(165, 137, "Vacant")
            label(222, 137, "Special Assessments")
            checkbox(395, 137, "PUD")
            checkbox(493, 137, "per year")
            checkbox(548, 137, "per month")
            label(28, 149, "Property Rights Appraised")
            checkbox(115, 149, "Fee Simple", "X")
            checkbox(180, 149, "Leasehold")
            checkbox(247, 149, "Other (describe)")
            label(28, 160, "Assignment Type")
            checkbox(90, 160, "Purchase Transaction", purchase_mark)
            checkbox(188, 160, "Refinance Transaction", refinance_mark)
            checkbox(290, 160, "Other (describe)", other_mark)
            label(28, 183, "Is the subject property currently offered for sale?")
            checkbox(445, 183, "Yes")
            checkbox(480, 183, "No", "X")
            label(28, 218, "I")
            checkbox(38, 218, "did")
            checkbox(65, 218, "did not analyze", "X")
            label(252, 252, "Is the property seller the owner of public record?")
            checkbox(410, 252, "Yes")
            checkbox(450, 252, "No")
            label(28, 264, "Is there any financial assistance?")
            checkbox(480, 264, "Yes")
            checkbox(525, 264, "No")
        return page_data(draw)

    def extract(self, *args):
        with pdfplumber.open(self.fixture(*args)) as doc:
            return first_page_subject_contract_checkboxes(doc.pages[0], 1)

    def test_rounded_purchase_and_negative_mark_evidence(self):
        f = self.extract("rounded", "X")
        for key, value in (("occupancy", "Owner"), ("propertyRights", "Fee Simple"),
                           ("assignmentType", "Purchase Transaction"),
                           ("offeredForSale", "No"), ("contractAnalyzed", "Did Not"),
                           ("pud", False)):
            self.assertEqual(f[key]["value"], value, key)
            self.assertEqual(f[key]["status"], "extracted", key)
            self.assertEqual(f[key]["page"], 1)
            self.assertIsNotNone(f[key]["bbox"])
        self.assertEqual(f["assignmentType"]["bbox"], [90, 160, 100, 170])

    def test_native_vector_refinance_and_unmarked_groups(self):
        f = self.extract("native", "", "X")
        self.assertEqual(f["assignmentType"]["value"], "Refinance Transaction")
        self.assertEqual(f["assignmentType"]["raw"], "graphical_x")
        for key in ("sellerOwnerOfRecord", "financialAssistance", "hoaFrequency"):
            self.assertIsNone(f[key]["value"])
            self.assertEqual(f[key]["status"], "missing")
            self.assertIsNone(f[key]["bbox"])
            self.assertTrue(all(o["selected"] is False for o in f[key]["options"]))

    def test_multiple_or_unsupported_marks_do_not_choose_assignment(self):
        for marks in (("X", "X", ""), ("X", "?", ""), ("", "", "?")):
            with self.subTest(marks=marks):
                e = self.extract("rounded", *marks)["assignmentType"]
                self.assertEqual(e["status"], "ambiguous")
                self.assertIsNone(e["value"])
                self.assertIsNone(e["bbox"])
                self.assertEqual(len(e["options"]), 3)

    def test_no_mark_does_not_infer_assignment_from_contract(self):
        f = self.extract("rounded")
        self.assertIsNone(f["assignmentType"]["value"])
        self.assertEqual(f["assignmentType"]["status"], "missing")
        self.assertEqual(f["contractAnalyzed"]["value"], "Did Not")


if __name__ == "__main__":
    unittest.main()

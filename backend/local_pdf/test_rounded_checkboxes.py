"""Synthetic rounded-border fixtures; no appraisal/customer data."""
import io
import unittest

import pdfplumber
from reportlab.pdfgen import canvas

from parser import (checkbox_rectangles, detect_checkbox_mark,
                    first_page_foundation_checkboxes,
                    first_page_improvement_checkboxes,
                    first_page_neighborhood, first_page_site_checkboxes,
                    first_page_neighborhood_numbers, neighborhood_number_checks)


def draw_box(c, x, top, mark="", *, broken=False, extra=False):
    """Draw an ACI-style outline using a closed, four-corner PDF path."""
    def pt(dx, dy):
        return x + dx, 1008 - top - dy
    path = c.beginPath()
    path.moveTo(*pt(10, 1))
    path.curveTo(*pt(10, .5), *pt(9.5, 0), *pt(9, 0))
    path.lineTo(*pt(1, 0))
    path.curveTo(*pt(.5, 0), *pt(0, .5), *pt(0, 1))
    path.lineTo(*pt(0, 9))
    path.curveTo(*pt(0, 9.5), *pt(.5, 10), *pt(1, 10))
    path.lineTo(*pt(9, 10))
    path.curveTo(*pt(9.5, 10), *pt(10, 9.5), *pt(10, 9))
    if not broken:
        path.close()
    c.drawPath(path)
    if mark:
        c.setFont("Helvetica", 8)
        c.drawString(*pt(2, 8), mark)
    if extra:
        c.circle(*pt(5, 5), 2)


def page_data(draw):
    data = io.BytesIO()
    c = canvas.Canvas(data, pagesize=(612, 1008))
    draw(c)
    c.save()
    data.seek(0)
    return data


class RoundedCheckboxTests(unittest.TestCase):
    def test_verified_border_and_checked_unchecked(self):
        data = page_data(lambda c: (draw_box(c, 50, 100, "X"),
                                    draw_box(c, 70, 100)))
        with pdfplumber.open(data) as doc:
            page = doc.pages[0]
            self.assertEqual(checkbox_rectangles(page), [])
            boxes = checkbox_rectangles(page, include_rounded=True)
            self.assertEqual(len(boxes), 2)
            self.assertEqual(detect_checkbox_mark(page, boxes[0]), (True, "X", "extracted"))
            self.assertEqual(detect_checkbox_mark(page, boxes[1]), (False, "", "extracted"))

    def test_open_curve_not_checkbox(self):
        with pdfplumber.open(page_data(lambda c: draw_box(c, 50, 100, broken=True))) as doc:
            self.assertEqual(checkbox_rectangles(doc.pages[0], include_rounded=True), [])

    def test_unknown_glyph_and_interior_curve_abstain(self):
        data = page_data(lambda c: (draw_box(c, 50, 100, "?"),
                                    draw_box(c, 70, 100, "X", extra=True)))
        with pdfplumber.open(data) as doc:
            page = doc.pages[0]
            boxes = checkbox_rectangles(page, include_rounded=True)
            self.assertEqual(len(boxes), 2)
            for box in boxes:
                value, _, status = detect_checkbox_mark(page, box)
                self.assertIsNone(value)
                self.assertEqual(status, "ambiguous")

    def test_uppercase_header_and_multiple_selections(self):
        def draw(c):
            c.setFont("Helvetica", 8)
            c.drawString(67, 1008 - 627, "GENERAL DESCRIPTION")
            for x, label in ((54, "One"), (88, "One with Accessory Unit")):
                draw_box(c, x, 630, "X")
                c.setFont("Helvetica", 7)
                c.drawString(x+12, 1008-638, label)
            # One unambiguous, independently checked foundation control.
            draw_box(c, 180, 630, "X")
            c.setFont("Helvetica", 7)
            c.drawString(192, 1008-638, "Concrete Slab")
        with pdfplumber.open(page_data(draw)) as doc:
            page = doc.pages[0]
            unit = first_page_improvement_checkboxes(page, 1)["unitType"]
            self.assertEqual(len(unit["options"]), 2)
            self.assertIsNone(unit["value"])
            self.assertEqual(unit["status"], "ambiguous")
            slab = first_page_foundation_checkboxes(page, 1)["foundationSlab"]
            self.assertIs(slab["value"], True)
            self.assertEqual(slab["bbox"], [180, 630, 190, 640])

    def test_neighborhood_rounded_selected_and_unknown(self):
        for second_mark, expected in (("", "extracted"), ("?", "ambiguous")):
            def draw(c):
                c.setFont("Helvetica", 7)
                c.drawString(65, 1008 - 320, "Neighborhood Characteristics")
                c.drawString(30, 1008 - 332, "Location")
                for x, label, mark in ((57, "Urban", ""), (103, "Suburban", "X"),
                                       (149, "Rural", second_mark)):
                    draw_box(c, x, 324, mark)
                    c.setFont("Helvetica", 7)
                    c.drawString(x+12, 1008 - 332, label)
            with self.subTest(mark=second_mark), pdfplumber.open(page_data(draw)) as doc:
                field = first_page_neighborhood(doc.pages[0], 1)["neighborhoodLocation"]
                self.assertEqual(field["status"], expected)
                self.assertEqual(field["value"], "Suburban" if expected == "extracted" else None)
                self.assertEqual(len(field["options"]), 3)

    def test_site_rounded_controls_and_blank_alley(self):
        def draw(c):
            c.setFont("Helvetica", 7)
            c.drawString(28, 1008 - 460, "Dimensions")
            for top, title, marks in ((521, "Electricity", ("X", "", "X", "", "X", "")),
                                     (533, "Gas", ("X", "", "X", "", "", ""))):
                c.setFont("Helvetica", 7)
                c.drawString(28, 1008 - (top+8), title)
                for x, mark in zip((78, 110, 280, 312, 529, 562), marks):
                    draw_box(c, x, top, mark)
        with pdfplumber.open(page_data(draw)) as doc:
            fields = first_page_site_checkboxes(doc.pages[0], 1)
            for key in ("electricity", "water", "streetOwnership", "gas", "sanitarySewer"):
                self.assertEqual(fields[key]["value"], "Public")
            self.assertEqual(fields["alleyOwnership"]["status"], "missing")
            self.assertIsNone(fields["alleyOwnership"]["value"])

    def test_right_aligned_neighborhood_ages_and_described_land_use(self):
        def draw(c):
            c.setFont("Helvetica", 7)
            c.drawString(65, 1008 - 320, "Neighborhood Characteristics")
            c.drawString(505, 1008 - 320, "Present Land Use")
            c.drawString(417, 1008 - 332, "PRICE")
            c.drawString(463, 1008 - 332, "AGE")
            c.drawString(417, 1008 - 344, "(000)")
            for i, (label, price, age) in enumerate((
                ("Low", "150", "0"), ("High", "350", "10"), ("Pred.", "200", "5"),
            )):
                y = 1008 - 356 - i*12
                c.drawString(425, y, price)
                c.drawString(443, y, label)
                c.drawRightString(486, y, age)
            for i, (label, value) in enumerate((
                ("One-Unit", "60"), ("2-4 Unit", "10"), ("Multi-Family", "0"),
                ("Commercial", "0"), ("Other", "30"),
            )):
                y = 1008 - 332 - i*12
                c.drawString(492, y, label)
                if label == "Other":
                    c.drawString(512, y, "Vacant")
                c.drawRightString(578, y, value + "%")
        with pdfplumber.open(page_data(draw)) as doc:
            fields = first_page_neighborhood_numbers(doc.pages[0], 1)
            self.assertEqual(fields["housingAgeLow"]["value"], "0")
            self.assertEqual(fields["housingAgeHigh"]["value"], "10")
            self.assertEqual(fields["housingAgePredominant"]["value"], "5")
            self.assertEqual(fields["landUseOther"]["value"], "30")
            self.assertGreater(fields["landUseOther"]["bbox"][0], 550)
            checks = {item["field"]: item["status"] for item in neighborhood_number_checks(fields)}
            self.assertEqual(checks["housingAge"], "match")
            self.assertEqual(checks["landUseTotal"], "match")

if __name__ == "__main__":
    unittest.main()

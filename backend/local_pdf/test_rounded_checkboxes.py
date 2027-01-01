"""Synthetic rounded-border fixtures; no appraisal/customer data."""
import io
import unittest

import pdfplumber
from reportlab.pdfgen import canvas

from parser import (checkbox_rectangles, detect_checkbox_mark,
                    first_page_foundation_checkboxes,
                    first_page_improvement_checkboxes)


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

if __name__ == "__main__":
    unittest.main()

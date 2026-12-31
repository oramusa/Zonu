import unittest
from types import SimpleNamespace
from parser import checkbox_rectangles, detect_checkbox_mark

def line(x0,y0,x1,y1):
    return dict(x0=min(x0,x1),x1=max(x0,x1),top=min(y0,y1),
                bottom=max(y0,y1),width=abs(x1-x0),height=abs(y1-y0),
                pts=[(x0,y0),(x1,y1)],stroke=True,fill=False,linewidth=.24)

def borders():
    return [line(10,20,18.64,20),line(18.64,20,18.64,28.64),
            line(10,28.64,18.64,28.64),line(10,20,10,28.64)]

def page(lines):
    return SimpleNamespace(lines=lines,rects=[],chars=[],curves=[],images=[])

class LineCheckboxTests(unittest.TestCase):
    def test_complete_border(self):
        self.assertEqual(len(checkbox_rectangles(page(borders()))),1)

    def test_duplicate_borders(self):
        self.assertEqual(len(checkbox_rectangles(page(borders()*2))),1)

    def test_incomplete_border(self):
        self.assertEqual(checkbox_rectangles(page(borders()[:3])),[])

    def test_unchecked(self):
        p=page(borders())
        self.assertEqual(detect_checkbox_mark(p,checkbox_rectangles(p)[0]),(False,"","extracted"))

    def test_checked(self):
        p=page(borders()+[line(10.24,20.24,18.4,28.4),line(18.4,20.24,10.24,28.4)])
        self.assertEqual(detect_checkbox_mark(p,checkbox_rectangles(p)[0]),(True,"graphical_x","extracted"))

    def test_partial_mark(self):
        p=page(borders()+[line(10.24,20.24,18.4,28.4)])
        value,raw,status=detect_checkbox_mark(p,checkbox_rectangles(p)[0])
        self.assertIsNone(value)
        self.assertEqual(status,"ambiguous")

    def test_unsupported_mark(self):
        p=page(borders()+[line(12,24,16,24)])
        value,raw,status=detect_checkbox_mark(p,checkbox_rectangles(p)[0])
        self.assertIsNone(value)
        self.assertEqual(status,"ambiguous")

    def test_native_rectangle(self):
        p=page([])
        native=dict(x0=10,x1=18,top=20,bottom=28,width=8,height=8,fill=False,stroke=True)
        p.rects=[native]
        self.assertEqual(checkbox_rectangles(p),[native])

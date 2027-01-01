"""Deterministic subject cross-page checks, no source report data."""
import unittest
from parser import cross_page_checks


def cell(value, page, status="extracted"):
    return dict(value=value, raw=value or "", page=page, status=status, bbox=[10,20,70,30])


class SubjectCrossPageTests(unittest.TestCase):
    def compare(self, rights, grid_rights, basement, grid_basement, **kwargs):
        first = dict(propertyRights=cell(rights,1), basementArea=cell(basement,1))
        grid = dict(leasehold=cell(grid_rights,2), basement=cell(grid_basement,2))
        if kwargs.get("same_page"):
            grid["leasehold"]["page"] = grid["basement"]["page"] = 1
        if kwargs.get("ambiguous_grid"):
            grid["leasehold"]["status"] = grid["basement"]["status"] = "ambiguous"
        out = dict(firstPageEvidence=[first,first] if kwargs.get("duplicate_first") else [first],
                   subjectDescriptionEvidence=[grid], issues=[])
        return cross_page_checks(out),out["issues"]

    def test_both_match_and_finished_area_not_confused_with_total(self):
        checks,issues = self.compare("Fee Simple","fee  simple","1524","1,524sf579sfwo")
        self.assertEqual({c["field"]:c["status"] for c in checks},
                         {"propertyRights":"match","basementArea":"match"})
        self.assertEqual(issues,[])
        self.assertEqual(checks[1]["grid"]["value"],"1524")
        self.assertEqual(checks[1]["grid"]["sourceValue"],"1,524sf579sfwo")
        self.assertEqual(checks[1]["grid"]["page"],2)

    def test_mismatches_keep_both_pages_and_values(self):
        checks,issues = self.compare("Fee Simple","Leasehold","1524","1500sf579sfwo")
        self.assertEqual({c["field"]:c["status"] for c in checks},
                         {"propertyRights":"different","basementArea":"different"})
        self.assertEqual([i["pages"] for i in issues],[[1,2],[1,2]])
        self.assertEqual(checks[1]["firstPage"]["value"],"1524")
        self.assertEqual(checks[1]["grid"]["value"],"1500")

    def test_unknown_qualified_duplicate_and_same_page_abstain(self):
        for args,kw in [
            (("Other","Fee Simple","1524","finished space"),{}),
            (("Fee Simple","Fee Simple subject to lease","1524","15,24sf"),{}),
            (("Fee Simple","Leasehold","1524","1500sf"),{"same_page":True}),
            (("Fee Simple","Leasehold","1524","1500sf"),{"ambiguous_grid":True}),
            (("Fee Simple","Leasehold","1524","1500sf"),{"duplicate_first":True}),
        ]:
            with self.subTest(args=args,kw=kw):
                self.assertEqual(self.compare(*args,**kw),([],[]))

    def test_explicit_zero_is_not_missing(self):
        checks,issues=self.compare("Leasehold","Leasehold","0","0sf")
        self.assertEqual(checks[1]["status"],"match")
        self.assertEqual(checks[1]["grid"]["value"],"0")
        self.assertEqual(issues,[])

if __name__=="__main__":
    unittest.main()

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
            (("Other","Leasehold","1524","1500sf15,24sfwo"),{}),
        ]:
            with self.subTest(args=args,kw=kw):
                self.assertEqual(self.compare(*args,**kw),([],[]))

    def test_combined_reports_abstain_for_all_cross_page_checks(self):
        from parser import site_area_checks
        first = dict(propertyRights=cell("Fee Simple",1), basementArea=cell("1524",1),
                     totalRooms=cell("8",1), bedrooms=cell("4",1), bathrooms=cell("3.1",1),
                     contractPrice=cell("495000",1), assignmentType=cell("Purchase Transaction",1),
                     siteArea=cell("6219",1))
        second = {k:dict(v,page=3) for k,v in first.items()}
        grid = dict(leasehold=cell("Leasehold",2),basement=cell("1500sf",2),
                    totalRooms=cell("7",2),bedrooms=cell("3",2),bathrooms=cell("2.1",2),
                    site=cell("9000",2))
        out = dict(firstPageEvidence=[first,second],subjectDescriptionEvidence=[grid],
                   subjectPriceEvidence=[dict(salePrice=cell("480000",2))],issues=[])
        self.assertEqual(cross_page_checks(out),[])
        self.assertEqual(out["issues"],[dict(code="cross_page_subject_identity_unverified",pages=[1,3],firstPageRecords=2)])
        self.assertEqual(site_area_checks(out),[])
        first["siteDimensions"]=cell("1 acre",1)
        self.assertEqual([c["field"] for c in site_area_checks(out)],["siteAreaDimensions"])

    def test_contract_comparison_requires_explicit_purchase_on_same_page(self):
        for assignment,status,page,expected in [
            ("Purchase Transaction","extracted",1,["different"]),
            ("Refinance Transaction","extracted",1,[]),
            ("Other","extracted",1,[]),
            (None,"missing",1,[]),
            ("Purchase Transaction","ambiguous",1,[]),
            ("Purchase Transaction","extracted",3,[]),
        ]:
            with self.subTest(assignment=assignment,status=status,page=page):
                out=dict(firstPageEvidence=[dict(assignmentType=cell(assignment,page,status),contractPrice=cell("495000",1))],
                         subjectPriceEvidence=[dict(salePrice=cell("480000",2))],issues=[])
                self.assertEqual([c["status"] for c in cross_page_checks(out)],expected)
                self.assertEqual(len(out["issues"]),len(expected))

    def test_invalid_metadata_and_malformed_bathrooms_abstain(self):
        first=dict(totalRooms=cell("8",1),bedrooms=cell("4",1),bathrooms=cell("3.1",1))
        for broken in [dict(page=0),dict(bbox=[10,20,10,30]),dict(bbox=[10,20,float("nan"),30])]:
            grid=dict(totalRooms=dict(cell("7",2),**broken),bedrooms=cell("unknown",2),
                      bathrooms=cell("3.10",2))
            out=dict(firstPageEvidence=[first],subjectDescriptionEvidence=[grid],issues=[])
            self.assertEqual(cross_page_checks(out),[])
            self.assertEqual(out["issues"],[])

    def test_explicit_zero_is_not_missing(self):
        checks,issues=self.compare("Leasehold","Leasehold","0","0sf")
        self.assertEqual(checks[1]["status"],"match")
        self.assertEqual(checks[1]["grid"]["value"],"0")
        self.assertEqual(issues,[])

if __name__=="__main__":
    unittest.main()

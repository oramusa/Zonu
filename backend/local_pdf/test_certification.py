import unittest
from certification import extract_certification

def box(text,x,y,width):
    return dict(text=text,x0=x,x1=x+width,top=y,bottom=y+8)

class Page:
    def __init__(self, date="08/11/2009", right=True):
        self.date=date
        self.right=right
    def search(self, pattern, regex=False):
        if pattern == r"\bAPPRAISER\b":
            return [box("APPRAISER",20,100,60)]
        if pattern == "SUPERVISORY APPRAISER":
            return [box(pattern,310,100,120)] if self.right else []
        if pattern == "Effective Date of Appraisal":
            return [box(pattern,20,140,125)]
        if pattern == "Name":
            return [box("Name",20,120,30),box("Name",60,130,30)]
        return []
    def extract_words(self):
        return [box("Example",55,120,40),box("Appraiser",100,120,45),
                box(self.date,150,140,60),box("Other",330,120,40)]

class CertificationTests(unittest.TestCase):
    def test_physical_page_and_column(self):
        r=extract_certification(Page(),12)
        self.assertEqual(r["fields"]["name"]["value"],"Example Appraiser")
        self.assertEqual(r["fields"]["name"]["page"],12)
        self.assertEqual(r["fields"]["effectiveDate"]["value"],"2009-08-11")
        self.assertEqual(r["signatureVerification"],"not_performed")
    def test_invalid_date(self):
        r=extract_certification(Page("99/99/2009"),6)
        self.assertEqual(r["fields"]["effectiveDate"]["status"],"ambiguous")
        self.assertIsNone(r["fields"]["effectiveDate"]["value"])
    def test_missing_heading(self):
        self.assertIsNone(extract_certification(Page(right=False),6))

    def test_value_comparison(self):
        from certification import certification_checks
        def cell(value,page,status="extracted"):
            return dict(value=value,page=page,status=status,bbox=[10,20,30,40])
        out=dict(certificationEvidence=[dict(fields=dict(appraisedValue=cell("185000",6)))],
                 appraisedValue=dict(evidence=[cell("185000.00",2),cell("190000",3),
                                              cell("200000",4,"ambiguous"),cell("185000",6)]))
        self.assertEqual([c["status"] for c in certification_checks(out)],["match","different"])

    def test_section_isolation(self):
        from certification import extract_section_fields
        class SectionPage:
            def search(self, pattern, regex=False):
                return [box("Name:",20,220,30),box("Name:",310,220,30)]
        words=[box("Lender",55,220,40),box("Supervisor",345,220,60)]
        left=extract_section_fields(SectionPage(),words,box("LENDER/CLIENT",20,200,100),310,{"name":"Name"},6)
        right=extract_section_fields(SectionPage(),words,box("SUPERVISORY APPRAISER",310,200,120),612,{"name":"Name"},6)
        self.assertEqual(left["name"]["value"],"Lender")
        self.assertEqual(right["name"]["value"],"Supervisor")

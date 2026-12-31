"""Preliminary certification extraction; never verifies signatures or licenses."""
import re
from decimal import Decimal
from datetime import datetime

LABELS = {
    "name": "Name", "companyName": "Company Name",
    "companyAddress": "Company Address", "telephone": "Telephone Number",
    "email": "Email Address", "signatureDate": "Date of Signature and Report",
    "effectiveDate": "Effective Date of Appraisal",
    "stateCertification": "State Certification #",
    "stateLicense": "or State License #", "state": "State",
    "expirationDate": "Expiration Date of Certification or License",
    "subjectAddress": "ADDRESS OF PROPERTY APPRAISED",
    "appraisedValue": "APPRAISED VALUE OF SUBJECT PROPERTY",
}
def extract_certification(page, page_no):
    # Require distinct column headings, not a fixed physical page number.
    left = page.search(r"\bAPPRAISER\b", regex=True) or []
    right = page.search(r"SUPERVISORY APPRAISER", regex=True) or []
    if len(right) != 1:
        return None
    b = right[0]
    left = [m for m in left if abs(m["top"]-b["top"]) <= 8 and m["x1"] < b["x0"]]
    if len(left) != 1:
        return None
    a = left[0]
    if abs(a["top"]-b["top"]) > 8 or b["x0"] <= a["x0"]:
        return None
    words = page.extract_words()
    boundary = b["x0"]
    result = {}
    lender = [m for m in page.search("LENDER/CLIENT", regex=False) or [] if m["x0"] < boundary and m["top"] > a["bottom"]]
    end = min((m["top"] for m in lender), default=page.height if hasattr(page, "height") else float("inf"))
    for key,label in LABELS.items():
        matches = [m for m in page.search(label,regex=False) or []
                   if a["bottom"] < m["top"] < end and m["x1"] < boundary and abs(m["x0"]-a["x0"]) <= 12]
        # Exclude State within longer labels by requiring a colon immediately after it.
        if key == "state":
            matches = [m for m in page.search(r"\bState:",regex=True) or []
                       if a["bottom"] < m["top"] < end and m["x1"] < boundary and abs(m["x0"]-a["x0"]) <= 12]
        if len(matches) != 1:
            continue
        m=matches[0]
        row=sorted((w for w in words if w["x0"] >= m["x1"]-0.2
                    and w["x1"] < boundary and abs(w["top"]-m["top"])<=2),
                   key=lambda w:w["x0"])
        raw=" ".join(w["text"] for w in row).strip(" :")
        if not raw:
            continue
        value=raw
        status="extracted"
        if key == "appraisedValue":
            if re.fullmatch(r"\$?\s*\d+(?:,\d{3})*(?:\.\d{2})?",raw):
                value=str(Decimal(raw.replace("$","").replace(",","").strip()))
            else:
                value,status=None,"ambiguous"
        if key.endswith("Date"):
            try:
                value=datetime.strptime(raw,"%m/%d/%Y").date().isoformat()
            except ValueError:
                value,status=None,"ambiguous"
        result[key]=dict(raw=raw,value=value,status=status,page=page_no,
                         bbox=[min(w["x0"] for w in row),min(w["top"] for w in row),
                               max(w["x1"] for w in row),max(w["bottom"] for w in row)])
    lender_fields = {}
    if len(lender) == 1:
        lender_fields = extract_section_fields(page, words, lender[0], boundary,
            {"name":"Name","companyName":"Company Name","companyAddress":"Company Address","email":"Email Address"}, page_no)
    supervisor_fields = extract_section_fields(page, words, b, getattr(page,"width",612),
        {k:v for k,v in LABELS.items() if k not in ("subjectAddress","appraisedValue","effectiveDate")}, page_no)
    return dict(page=page_no,fields=result,lenderFields=lender_fields,
                supervisoryFields=supervisor_fields,signatureVerification="not_performed",
                licenseVerification="not_performed",status="preliminary")

def certification_checks(out):
    """Compare independently extracted values without resolving conflicts."""
    checks = []
    def valid(e):
        return (isinstance(e, dict) and e.get("status") == "extracted"
                and e.get("value") is not None and e.get("bbox") is not None
                and isinstance(e.get("page"), int))
    for cert in out.get("certificationEvidence", []):
        cell = cert.get("fields", {}).get("appraisedValue")
        if not valid(cell):
            continue
        for other in (out.get("appraisedValue") or {}).get("evidence", []):
            if not valid(other) or other["page"] == cell["page"]:
                continue
            try:
                a,b = Decimal(cell["value"]),Decimal(other["value"])
                if not a.is_finite() or not b.is_finite():
                    continue
            except (ArithmeticError, TypeError, ValueError):
                continue
            checks.append(dict(field="appraisedValue", status="match" if a == b else "different",
                               certification=cell, comparison=other,
                               policyBasis="internal_consistency"))
    return checks

def extract_section_fields(page, words, heading, boundary, labels, page_no):
    """Capture only unique, same-row, column-local labels and values."""
    result = {}
    for key,label in labels.items():
        pattern = r"(?<!\w)" + re.escape(label) + r"\s*:"
        matches = [m for m in page.search(pattern,regex=True) or []
                   if m["top"] > heading["bottom"] and m["x1"] < boundary
                   and abs(m["x0"]-heading["x0"]) <= 12]
        if len(matches) != 1:
            continue
        m = matches[0]
        row = sorted((w for w in words if w["x0"] >= m["x1"]-.2
                      and w["x1"] < boundary and abs(w["top"]-m["top"]) <= 2),
                     key=lambda w:w["x0"])
        raw = " ".join(w["text"] for w in row).strip(" :")
        if not raw:
            continue
        value,status=raw,"extracted"
        if key.endswith("Date"):
            try:
                value=datetime.strptime(raw,"%m/%d/%Y").date().isoformat()
            except ValueError:
                value,status=None,"ambiguous"
        result[key]=dict(raw=raw,value=value,status=status,page=page_no,
                         bbox=[min(w["x0"] for w in row),min(w["top"] for w in row),
                               max(w["x1"] for w in row),max(w["bottom"] for w in row)])
    return result

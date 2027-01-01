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
    # Form 1004 repeats the supervisory heading above the inspection block.
    # Select the unique aligned two-column header, not the unique text match.
    aligned = [(a,b) for a in left for b in right
               if abs(a["top"]-b["top"]) <= 8 and a["x1"] < b["x0"]]
    if len(aligned) != 1:
        return None
    a,b = aligned[0]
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
    inspection = extract_inspection(page, words, b, getattr(page,"width",612), page_no)
    return dict(page=page_no,fields=result,lenderFields=lender_fields,inspectionFields=inspection,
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
        fields = cert.get("fields", {})
        address = fields.get("subjectAddress")
        # Compare only complete, explicitly captured address components.
        for first in out.get("firstPageEvidence", []):
            parts = [first.get(k) for k in ("propertyAddress","city","state","zipCode")]
            if not valid(address) or not all(valid(p) for p in parts):
                continue
            if len({p["page"] for p in parts}) != 1 or parts[0]["page"] == address["page"]:
                continue
            combined = " ".join(str(p["value"]) for p in parts)
            normalize = lambda v: " ".join(re.sub(r"[,]", " ", str(v).upper()).split())
            # Exact normalized agreement is useful; differing abbreviations or
            # incomplete addresses are not automatically contradictions.
            if normalize(address["value"]) == normalize(combined):
                checks.append(dict(field="subjectAddress",status="match",
                    certification=address,comparison=parts[0],components=parts,
                    policyBasis="internal_consistency"))
        # Chronology is a review indicator, not a license validity determination.
        for field, earlier, later in (
            ("signatureBeforeEffectiveDate", fields.get("signatureDate"), fields.get("effectiveDate")),
            ("licenseExpirationBeforeSignature", fields.get("expirationDate"), fields.get("signatureDate")),
        ):
            if not valid(earlier) or not valid(later):
                continue
            try:
                a = datetime.strptime(earlier["value"], "%Y-%m-%d").date()
                b = datetime.strptime(later["value"], "%Y-%m-%d").date()
            except (ValueError, TypeError):
                continue
            checks.append(dict(field=field,status="different" if a < b else "match",
                certification=earlier,comparison=later,policyBasis="internal_consistency"))
        cell = fields.get("appraisedValue")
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

INSPECTION_OPTIONS = {
    "subject": (
        ("Did not inspect subject property", "No inspection", False),
        ("Did inspect exterior of subject property from street", "Exterior from street", True),
        ("Did inspect interior and exterior of subject property", "Interior and exterior", True),
    ),
    "comparables": (
        ("Did not inspect exterior of comparable sales from street", "No exterior inspection from street", False),
        ("Did inspect exterior of comparable sales from street", "Exterior from street", True),
    ),
}


def extract_inspection(page, words, heading, boundary, page_no):
    """Capture explicit inspection choices and safely associated dates.

    The standard form repeats the subject date label for two alternatives.
    Only a uniquely marked option may supply an inspection type or date.
    """
    result = {}
    sections = []
    for key,label in (("subject","SUBJECT PROPERTY"),("comparables","COMPARABLE SALES")):
        matches = [m for m in page.search(label,regex=False) or []
                   if m["top"] > heading["bottom"] and m["x0"] >= heading["x0"]
                   and m["x1"] < boundary and abs(m["x0"]-heading["x0"]) <= 12]
        sections.extend((m["top"],key,m,len(matches)==1) for m in matches)
    sections.sort(key=lambda x:x[0])
    for i,(_,key,h,unique) in enumerate(sections):
        if not unique:
            continue
        end=sections[i+1][0] if i+1<len(sections) else getattr(page,"height",1008)

        def local_matches(label):
            return [m for m in page.search(label,regex=False) or []
                    if h["bottom"] < m["top"] < end and m["x0"] >= heading["x0"]
                    and m["x1"] < boundary]

        matches=local_matches("Date of Inspection")
        selection_evidence=None
        opts=[(local_matches(label),label,kind,dated) for label,kind,dated in INSPECTION_OPTIONS[key]]
        if any(rows for rows,_,_,_ in opts):
            # Do not interpret partially recognized, missing, or ambiguous options.
            if any(len(rows)!=1 for rows,_,_,_ in opts):
                continue
            # Imported lazily to reuse the parser's existing conservative checkbox
            # implementation without creating an import cycle at module import.
            from parser import checkbox_rectangles, detect_checkbox_mark
            ordered=sorted(((rows[0],label,kind,dated) for rows,label,kind,dated in opts),
                           key=lambda pair:pair[0]["top"])
            selected=[]
            seen=set()
            complete=True
            for j,(option,label,kind,dated) in enumerate(ordered):
                boxes=[r for r in checkbox_rectangles(page)
                       if heading["x0"]-1 <= r["x0"] and 0 <= option["x0"]-r["x1"] <= 7
                       and abs(r["top"]-option["top"]) <= 3]
                if len(boxes)!=1:
                    complete=False
                    break
                box=boxes[0]
                bbox=tuple(box[k] for k in ("x0","top","x1","bottom"))
                if bbox in seen:
                    complete=False
                    break
                seen.add(bbox)
                checked,raw,status=detect_checkbox_mark(page,box)
                if status!="extracted" or checked is None:
                    complete=False
                    break
                if checked:
                    next_top=ordered[j+1][0]["top"] if j+1<len(ordered) else end
                    selection=dict(raw=raw,value=True,status="extracted",page=page_no,
                                   bbox=list(bbox))
                    type_evidence=dict(raw=label,value=kind,status="extracted",page=page_no,
                        bbox=[min(bbox[0],option["x0"]),min(bbox[1],option["top"]),
                              max(bbox[2],option["x1"]),max(bbox[3],option["bottom"])],
                        selectionEvidence=selection)
                    selected.append((dated,[m for m in matches if option["bottom"] < m["top"] < next_top],
                                     selection,type_evidence))
            if not complete or len(selected)!=1:
                continue
            dated,matches,selection_evidence,type_evidence=selected[0]
            result[key+"InspectionType"]=type_evidence
            if not dated:
                continue
        # Preserve the legacy single-label layout when there are no recognized
        # options, but never resolve multiple date rows by non-empty text alone.
        if len(matches)!=1:
            continue
        m=matches[0]
        row=[w for w in words if w["x0"] >= m["x1"]-.2 and w["x1"] < boundary
             and abs(w["top"]-m["top"])<=2]
        raw=" ".join(w["text"] for w in sorted(row,key=lambda w:w["x0"])).strip(" :")
        if not raw:
            continue
        try:
            value=datetime.strptime(raw,"%m/%d/%Y").date().isoformat()
            status="extracted"
        except ValueError:
            value,status=None,"ambiguous"
        field=dict(value=value,raw=raw,status=status,page=page_no,
                   bbox=[min(w["x0"] for w in row),min(w["top"] for w in row),
                         max(w["x1"] for w in row),max(w["bottom"] for w in row)])
        if selection_evidence is not None:
            field["selectionEvidence"]=selection_evidence
        result[key+"InspectionDate"]=field
    return result

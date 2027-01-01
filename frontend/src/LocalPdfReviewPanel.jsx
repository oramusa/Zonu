import { isLocalPdf } from "./reportHelpers";
import { discrepancyLabels, formatDiscrepancyValue } from "./localPdfDiscrepancies";

const consistencyFieldLabels = {propertyRights:"Property rights",basementArea:"Basement area (sq ft)"};

const certificationLabels = {
  subjectInspectionType: "Subject inspection type",
  subjectInspectionDate: "Subject inspection date",
  comparablesInspectionType: "Comparable sales inspection type",
  comparablesInspectionDate: "Comparable sales inspection date",
};

const subjectContractLabels = {
  occupancy: ["Occupancy", 3],
  propertyRights: ["Property rights", 3],
  assignmentType: ["Assignment type", 3],
  offeredForSale: ["Offered for sale (12 mo.)", 2],
  contractAnalyzed: ["Contract analysis", 2],
  sellerOwnerOfRecord: ["Seller is record owner", 2],
  financialAssistance: ["Financial assistance", 2],
  pud: ["PUD", 0],
  hoaFrequency: ["HOA frequency", 2],
};

function validBounds(bounds) {
  return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
    bounds[0] >= 0 && bounds[1] >= 0 && bounds[2] > bounds[0] && bounds[3] > bounds[1];
}

function subjectContractRows(fields) {
  return Object.entries(subjectContractLabels).map(([key,[label,count]])=>{
    const cell = fields[key];
    const page = Number.isInteger(cell?.page) && cell.page > 0 ? cell.page : null;
    const verified = cell?.status === "extracted" && cell.value != null && page != null && validBounds(cell.bbox);
    const blank = cell?.status === "missing" && count > 0 && page != null &&
      Array.isArray(cell.options) && cell.options.length === count &&
      cell.options.every(option=>option.status==="extracted" && option.selected===false && validBounds(option.bbox));
    let value = verified ? (key==="pud" && typeof cell.value==="boolean" ?
      (cell.value ? "Checked" : "Unchecked") : String(cell.value)) :
      blank ? "Not marked" : cell?.status==="ambiguous" ? "Ambiguous" : "Not verified";
    if (verified && key==="contractAnalyzed") {
      if (cell.value==="Did") value="Analyzed";
      if (cell.value==="Did Not") value="Not analyzed";
    }
    return {key,label,cell,page,verified,blank,value};
  });
}

function SubjectContractEvidence({ evidence, printMode }) {
  const pages = (Array.isArray(evidence?.firstPageEvidence) ? evidence.firstPageEvidence : [])
    .filter(fields => fields && Object.keys(subjectContractLabels).some(key => Object.hasOwn(fields, key)));
  if (!pages.length) return null;
  const header = {padding:"8px 8px",background:"#F1F5F9",textAlign:"left",fontSize:11,color:"#526176",fontWeight:700,letterSpacing:".02em"};
  const td = {padding:"7px 8px",borderTop:"1px solid #E7EBF0",verticalAlign:"middle",lineHeight:1.25,overflowWrap:"anywhere"};
  return <details open={printMode || undefined} data-subject-contract-review style={{marginTop:12,minWidth:0,border:"1px solid #D8DEE7",borderRadius:8,background:"#fff"}}>
    <summary style={{cursor:"pointer",fontWeight:700,padding:"12px 12px",fontSize:14,color:"#0F1B2E"}}>Subject and contract source review</summary>
    <div style={{padding:"0 10px 10px"}}>
      <p style={{margin:"0 0 10px",fontSize:11,lineHeight:1.4,color:"#526176"}}>Printed selections only. Not marked ≠ No. Not a compliance determination.</p>
      {pages.length > 1 && <p style={{fontSize:12,color:"#92400e"}}>Multiple first-page source records: verify each independently.</p>}
      {pages.map((fields,i)=>{
        const rows=subjectContractRows(fields);
        return <div key={i} style={{marginBottom:i<pages.length-1?12:0}}>
          <div style={{border:"1px solid #D8DEE7",borderRadius:6,overflow:"hidden"}}>
            <table aria-label="Subject and contract source selections" style={{tableLayout:"fixed",width:"100%",borderCollapse:"collapse",fontSize:12}}>
              <colgroup><col style={{width:"45%"}}/><col style={{width:"40%"}}/><col style={{width:"15%"}}/></colgroup>
              <thead><tr><th scope="col" style={header}>Field</th><th scope="col" style={header}>Reported value</th><th scope="col" style={{...header,textAlign:"center",padding:"8px 2px"}}>Page</th></tr></thead>
              <tbody>{rows.map(({key,label,page,verified,value})=><tr key={key} data-subject-field={key} style={{breakInside:"avoid"}}>
                <th scope="row" style={{...td,textAlign:"left",fontWeight:500,color:"#45566B"}}>{label}</th>
                <td style={{...td,fontWeight:600,color:verified?"#0F1B2E":"#92400e"}}>{value}</td>
                <td style={{...td,padding:"7px 2px",textAlign:"center",color:"#64748b",fontVariantNumeric:"tabular-nums"}}>{page ?? "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <details open={printMode || undefined} data-subject-source-details style={{marginTop:8}}>
            <summary style={{cursor:"pointer",fontWeight:600,fontSize:12,color:"#475569",padding:"4px 2px"}}>Source details</summary>
            <div style={{padding:"4px 2px 0",fontSize:11,lineHeight:1.45,color:"#526176"}}>
              {rows.map(({key,label,cell,page,verified,blank})=><div key={key} style={{margin:"0 0 6px",breakInside:"avoid"}}>
                <strong>{label}{page!=null?" · Page "+page:""}</strong>
                {verified ? <div>Bounds: {cell.bbox.map(n=>n.toFixed(2)).join(", ")}</div> : blank ? <div>No selection marked; all options recorded as unmarked.</div> : <div>No verified selection bounds available.</div>}
              </div>)}
            </div>
          </details>
        </div>;
      })}
    </div>
  </details>;
}

function ExtractionWarning({issue}) {
  const location = issue.comparable != null ? "Comp #" + issue.comparable : issue.field === "subject" ? "Subject" : null;
  const page = issue.page != null ? " (page " + issue.page + ")" : "";
  const discrepancy = Object.hasOwn(discrepancyLabels,issue.code);
  const percent = issue.code === "gross_adjustment_discrepancy";
  const combined = issue.code === "cross_page_subject_identity_unverified";
  const label = discrepancy ? discrepancyLabels[issue.code] : combined ?
    "Multiple first-page records — cross-page subject checks not assessed" :
    issue.code === "partial_coordinate_grid" ? "Partial grid extraction — verify source fields" : String(issue.code || "Unspecified extraction issue").replaceAll("_", " ");
  return <li style={{breakInside:"avoid",marginBottom:discrepancy ? 8 : undefined}}>
    <strong>{location ? location + " · " : ""}{label}{page}</strong>
    {discrepancy && <div style={{fontSize:13}}>
      <div>Expected (calculated): {formatDiscrepancyValue(issue.calculated,percent)}</div>
      <div>Reported in PDF: {formatDiscrepancyValue(issue.printed,percent)}</div>
      <div>Difference (reported − expected): {formatDiscrepancyValue(issue.difference,percent,true)}</div>
      <div style={{color:"#92400e"}}>Verify the source values before making a risk determination.</div>
    </div>}
    {combined && <div style={{fontSize:12}}>Verify each report separately{Array.isArray(issue.pages) && issue.pages.length ? " (first-page records: " + issue.pages.join(", ") + ")" : ""}.</div>}
    {!discrepancy && issue.field != null && issue.field !== "subject" ? <div style={{fontSize:12}}>Field: {String(issue.field)}</div> : null}
  </li>;
}

const coverageLabel = field => ({
  propertyAddress:"Property address",zipCode:"ZIP code",grossLivingArea:"Gross living area",
  appraisedValue:"Appraised value",comparableIdentity:"Comparable identity",
  salePrice:"Sale price",netAdjustment:"Net adjustment",adjustedValue:"Adjusted sale price"
}[field] || String(field).replace(/([a-z])([A-Z])/g,"$1 $2"));

function SourceCoverage({coverage,printMode}) {
  const core=coverage?.core,other=coverage?.otherFirstPageFields;
  const valid=c=>Number.isInteger(c?.supported)&&Number.isInteger(c?.total)&&c.supported>=0&&c.total>=c.supported&&c.notVerified===c.total-c.supported;
  if(coverage?.version!=="local-pdf-source-coverage-v1"||!valid(core)||!Array.isArray(core.groups))return <p style={{fontSize:12,color:"#526176"}}>Field-level extraction coverage unavailable for this report.</p>;
  const complete=coverage.eligibility?.outcome==="usable";
  return <section aria-label="Extraction coverage" style={{border:"1px solid #D8DEE7",borderRadius:8,padding:10,marginTop:12}}>
    <h4 style={{margin:"0 0 6px"}}>Extraction coverage</h4>
    <div data-core-source-coverage><strong>{core.supported} / {core.total}</strong> core fields source-supported · {core.notVerified} not verified</div>
    {valid(other)&&<div data-other-source-coverage><strong>{other.supported} / {other.total}</strong> additional first-page fields source-supported · {other.notVerified} not verified</div>}
    <p style={{fontSize:12,color:complete?"#475569":"#92400e",margin:"6px 0"}}>{complete?"Core review available":"Core review eligibility not established"}. Counts cover named fields only, not the entire PDF or appraisal compliance. Missing fields may be blank or inapplicable.</p>
    <details open={printMode||undefined}>
      <summary style={{cursor:"pointer",fontWeight:600}}>Fields not verified</summary>
      {core.groups.map((group,i)=>{
        const fields=Array.isArray(group.fields)?group.fields.filter(f=>f.status!=="source_supported"):[];
        return fields.length?<div key={i} style={{fontSize:12,marginTop:4}}><strong>{group.section==="subject"?"Subject": "Comp #"+group.number}:</strong> {fields.map(f=>coverageLabel(f.field)).join(", ")}</div>:null;
      })}
      {valid(other)&&Array.isArray(other.fields)&&other.notVerified>0?<div style={{fontSize:12,marginTop:4}}><strong>Additional first-page fields:</strong> {other.fields.filter(f=>f.status!=="source_supported").map(f=>coverageLabel(f.field)).join(", ")}</div>:null}
      {core.notVerified===0&&(!valid(other)||other.notVerified===0)&&<p style={{fontSize:12}}>No unverified fields in these measured groups. Other report areas may remain unassessed.</p>}
    </details>
  </section>;
}

export default function LocalPdfReviewPanel({ result, printMode = false }) {
  if (!isLocalPdf(result)) return null;
  const audit = result.extractionAudit || result.analysisAudit?.extraction || {};
  const evidence = audit.evidence;
  const consistency = audit.consistencyReview;
  const findings = Array.isArray(consistency?.findings) ? consistency.findings : null;
  const comps = Array.isArray(evidence?.comparables) ? evidence.comparables : null;
  const issues = Array.isArray(evidence?.issues) ? evidence.issues : null;
  const cells = comps?.reduce((sum, comp) => sum + (Array.isArray(comp.adjustments) ? comp.adjustments.length : 0), 0);
  // Match named rows by label and occurrence, never by another comp's row index.
  // Unlabeled rows stay separate to avoid implying equivalent features.
  const rows = new Map();
  comps?.forEach((comp,i) => {
    const counts = new Map();
    (Array.isArray(comp.adjustments) ? comp.adjustments : []).forEach((cell,j) => {
      const label = String(cell.label || "").trim();
      const normalized = label.toLowerCase();
      const occurrence = (counts.get(normalized) || 0) + 1;
      counts.set(normalized,occurrence);
      const key = !label || normalized.startsWith("unlabeled") ? "unlabeled:"+i+":"+j : normalized+":"+occurrence;
      if (!rows.has(key)) rows.set(key,{label:label || "Unlabeled row "+(j+1),cells:new Map()});
      rows.get(key).cells.set(i,cell);
    });
  });
  return (
    <section style={{ border: "1px solid #D8DEE7", borderRadius: 8, padding: 16, marginBottom: 18, color: "#0F1B2E", background: "#fff" }}>
      <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>Form 1004 — Local extraction review</h3>
      <p style={{ color: "#92400e" }}>Source verification required. Extraction is preliminary; no risk score has been produced.</p>
      {result?._scoreDetail?.abstentionReason === "multiple_first_page_records" ?
        <p role="status">Comparable risk checks not assessed — multiple first-page records. Review each report separately.</p> : null}
      <div>Method: Local PDF (pdfplumber)</div>
      <div>Hosted AI calls: {audit.providerCalls ?? "Unavailable"}</div>
      <div>Comparables extracted: {comps?.length ?? "Unavailable"}</div>
      <div>Adjustment cells captured: {cells ?? "Unavailable"}</div>
      <div>Extraction warnings: {issues?.length ?? "Unavailable"}</div>
      <SourceCoverage coverage={audit.sourceCoverage} printMode={printMode} />
      {issues?.length > 0 ? <ul>{issues.map((issue, i) => <ExtractionWarning key={i} issue={issue} />)}</ul> : null}
      <details open={printMode || undefined} style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Internal consistency review — {findings?.length ?? "Unavailable"} findings</summary>
        <p>Preliminary internal checks only. Not agency compliance findings or a risk score.</p>
        {findings === null ? <p>Consistency review was not available for this report.</p> : findings.length === 0 ? <p>No verified discrepancies flagged by the available checks. This does not establish completeness.</p> :
          <ul>{findings.map((finding,i) => <li key={i} style={{breakInside:"avoid",marginBottom:8}}>
            <strong>{finding.ruleId} — {consistencyFieldLabels[finding.field] || finding.field}</strong>
            <div>{finding.explanation}</div>
            {(Array.isArray(finding.evidence) ? finding.evidence : []).map((cell,j) => <div key={j} style={{fontSize:12}}>
              {cell.sourceRole ? cell.sourceRole + " · " : ""}Page {cell.page}: {String(cell.value ?? "Unavailable")}
              {Array.isArray(cell.bbox) ? " · Bounds: " + cell.bbox.map(n=>Number(n).toFixed(2)).join(", ") : ""}
            </div>)}
          </li>)}</ul>}
      </details>
      <details open={printMode || undefined} style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Source adjustments — compare all comparables</summary>
        <div style={{ overflowX: printMode ? "visible" : "auto" }}>
          {rows.size > 0 ? <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr><th style={{ textAlign: "left", padding: 6 }}>Field</th>{comps.map((comp,i) => <th key={i} style={{padding:6}}>Comp #{comp.number ?? "Unknown"}</th>)}</tr></thead>
            <tbody>{Array.from(rows.entries()).map(([key,row]) => <tr key={key} style={{breakInside:"avoid"}}>
              <td style={{padding:6,borderBottom:"1px solid #EEF2F7"}}>{row.label}</td>
              {comps.map((comp,i) => {
                const cell = row.cells.get(i);
                const extracted = cell?.status === "extracted" && cell.value != null;
                const status = !cell ? "Not captured" : cell.status === "missing" && cell.raw === "" && cell.bbox ? "Blank source cell" : cell.status || "Unknown";
                const n = extracted ? Number(cell.value) : NaN;
                const amount = extracted && Number.isFinite(n) ? n.toLocaleString("en-US",{style:"currency",currency:"USD",minimumFractionDigits:0,maximumFractionDigits:2,signDisplay:"exceptZero"}) : extracted ? cell.value : "—";
                return <td key={i} title={cell ? String(cell.raw ?? "") : undefined} style={{padding:6,textAlign:"center",borderBottom:"1px solid #EEF2F7",fontVariantNumeric:"tabular-nums"}}>
                  <div>{amount}</div><div style={{fontSize:10,color:"#64748b"}}>{status}{cell?.page != null ? " · Page " + cell.page : ""}</div>
                </td>;
              })}
            </tr>)}</tbody>
          </table> : <p>No verified adjustment cells available.</p>}
        </div>
      </details>
      <SubjectContractEvidence evidence={evidence} printMode={printMode} />
      <details open={printMode || undefined} style={{ marginTop: 12 }}>
        <summary style={{cursor:"pointer",fontWeight:600}}>Certification source review</summary>
        <p>Preliminary extraction. Signature authenticity and license validity have not been verified. Inspection choices are recorded from the source, not independently verified.</p>
        {Array.isArray(evidence?.certificationEvidence) && evidence.certificationEvidence.length ? evidence.certificationEvidence.map((cert,i)=><div key={i}>
          <h4>Source page {cert.page}</h4>
          {[["Appraiser",cert.fields],["Lender / Client",cert.lenderFields],["Supervisory Appraiser",cert.supervisoryFields],["Inspection",cert.inspectionFields]].map(([label,fields])=><div key={label}>
            <strong>{label}</strong>
            {Object.keys(fields || {}).length ? <dl>{Object.entries(fields).map(([key,cell])=><div key={key} style={{breakInside:"avoid"}}>
              <dt>{certificationLabels[key] || key}</dt><dd>
                {cell.status==="extracted" ? String(cell.value) : "Not verified"} · Page {cell.page}
                {cell.selectionEvidence?.status==="extracted" && Array.isArray(cell.selectionEvidence.bbox) ?
                  <div style={{fontSize:12,color:"#64748b"}}>Selected checkbox · Page {cell.selectionEvidence.page} · Bounds: {cell.selectionEvidence.bbox.map(n=>Number(n).toFixed(2)).join(", ")}</div> : null}
              </dd>
            </div>)}</dl> : <p>No verified fields captured.</p>}
          </div>)}
        </div>) : <p>Certification evidence unavailable.</p>}
      </details>
      <p style={{ fontSize: 12, color: "#64748b", marginBottom: 0 }}>Extraction warnings are not appraisal risk findings. Captured cells may include blanks.</p>
    </section>
  );
}

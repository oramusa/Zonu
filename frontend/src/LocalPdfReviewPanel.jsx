import { isLocalPdf } from "./reportHelpers";

const certificationLabels = {
  subjectInspectionType: "Subject inspection type",
  subjectInspectionDate: "Subject inspection date",
  comparablesInspectionType: "Comparable sales inspection type",
  comparablesInspectionDate: "Comparable sales inspection date",
};

const discrepancyLabels = {
  adjusted_price_discrepancy: "Adjusted sale price mismatch",
  net_adjustment_discrepancy: "Net adjustment mismatch",
  gross_adjustment_discrepancy: "Gross adjustment percentage mismatch",
  price_per_sqft_discrepancy: "Price per square foot mismatch",
};

// Format exact saved decimal strings without converting money to a floating
// point value or rounding away the discrepancy that the reviewer needs to see.
function formatDiscrepancyValue(value, percent, difference = false) {
  if (value == null) return "Unavailable";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!m) return "Unavailable";
  const sign = m[1] || (difference && /[1-9]/.test(m[2]+(m[3] || "")) ? "+" : "");
  const digits = m[2].replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const frac = (m[3] || "").padEnd(percent ? 1 : 2, "0");
  const amount = digits + "." + frac;
  return percent ? sign + amount + (difference ? " pp" : "%") : sign + "$" + amount;
}

function ExtractionWarning({issue}) {
  const location = issue.comparable != null ? "Comp #" + issue.comparable : issue.field === "subject" ? "Subject" : null;
  const page = issue.page != null ? " (page " + issue.page + ")" : "";
  const discrepancy = Object.hasOwn(discrepancyLabels,issue.code);
  const percent = issue.code === "gross_adjustment_discrepancy";
  const label = discrepancy ? discrepancyLabels[issue.code] : issue.code === "partial_coordinate_grid" ? "Partial grid extraction — verify source fields" : String(issue.code || "Unspecified extraction issue").replaceAll("_", " ");
  return <li style={{breakInside:"avoid",marginBottom:discrepancy ? 8 : undefined}}>
    <strong>{location ? location + " · " : ""}{label}{page}</strong>
    {discrepancy && <div style={{fontSize:13}}>
      <div>Expected (calculated): {formatDiscrepancyValue(issue.calculated,percent)}</div>
      <div>Reported in PDF: {formatDiscrepancyValue(issue.printed,percent)}</div>
      <div>Difference (reported − expected): {formatDiscrepancyValue(issue.difference,percent,true)}</div>
      <div style={{color:"#92400e"}}>Verify the source values before making a risk determination.</div>
    </div>}
    {!discrepancy && issue.field != null && issue.field !== "subject" ? <div style={{fontSize:12}}>Field: {String(issue.field)}</div> : null}
  </li>;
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
      <div>Method: Local PDF (pdfplumber)</div>
      <div>Hosted AI calls: {audit.providerCalls ?? "Unavailable"}</div>
      <div>Comparables extracted: {comps?.length ?? "Unavailable"}</div>
      <div>Adjustment cells captured: {cells ?? "Unavailable"}</div>
      <div>Extraction warnings: {issues?.length ?? "Unavailable"}</div>
      {issues?.length > 0 ? <ul>{issues.map((issue, i) => <ExtractionWarning key={i} issue={issue} />)}</ul> : null}
      <details open={printMode || undefined} style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Internal consistency review — {findings?.length ?? "Unavailable"} findings</summary>
        <p>Preliminary internal checks only. Not agency compliance findings or a risk score.</p>
        {findings === null ? <p>Consistency review was not available for this report.</p> : findings.length === 0 ? <p>No verified discrepancies flagged by the available checks. This does not establish completeness.</p> :
          <ul>{findings.map((finding,i) => <li key={i} style={{breakInside:"avoid",marginBottom:8}}>
            <strong>{finding.ruleId} — {finding.field}</strong>
            <div>{finding.explanation}</div>
            {(Array.isArray(finding.evidence) ? finding.evidence : []).map((cell,j) => <div key={j} style={{fontSize:12}}>
              Page {cell.page}: {String(cell.value ?? "Unavailable")}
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

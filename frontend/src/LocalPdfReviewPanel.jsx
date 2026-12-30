import { isLocalPdf } from "./reportHelpers";

export default function LocalPdfReviewPanel({ result, printMode = false }) {
  if (!isLocalPdf(result)) return null;
  const audit = result.extractionAudit || result.analysisAudit?.extraction || {};
  const evidence = audit.evidence;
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
      {issues?.length > 0 ? <ul>{issues.map((issue, i) => <li key={i}>{issue.code === "partial_coordinate_grid" ? "Partial grid extraction — verify source fields" : String(issue.code || "Unspecified extraction issue").replaceAll("_", " ")}{issue.page != null ? " (page " + issue.page + ")" : ""}</li>)}</ul> : null}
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
      <p style={{ fontSize: 12, color: "#64748b", marginBottom: 0 }}>Extraction warnings are not appraisal risk findings. Captured cells may include blanks.</p>
    </section>
  );
}

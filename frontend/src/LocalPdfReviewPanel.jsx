import { isLocalPdf } from "./reportHelpers";

export default function LocalPdfReviewPanel({ result }) {
  if (!isLocalPdf(result)) return null;
  const audit = result.extractionAudit || result.analysisAudit?.extraction || {};
  const evidence = audit.evidence;
  const comps = Array.isArray(evidence?.comparables) ? evidence.comparables : null;
  const issues = Array.isArray(evidence?.issues) ? evidence.issues : null;
  const cells = comps?.reduce((sum, comp) => sum + (Array.isArray(comp.adjustments) ? comp.adjustments.length : 0), 0);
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
      {comps?.map((comp, i) => (
        <div key={i} style={{ marginTop: 16 }}>
          <h4 style={{ margin: "0 0 8px" }}>Comp #{comp.number ?? "Unknown"} — source adjustments</h4>
          {Array.isArray(comp.adjustments) && comp.adjustments.length > 0 ? (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
              <thead><tr>{["Field", "Amount ($)", "Source status", "Page"].map(label => <th key={label} style={{ textAlign: "left", padding: 6, borderBottom: "1px solid #D8DEE7" }}>{label}</th>)}</tr></thead>
              <tbody>{comp.adjustments.map((cell, j) => (
                <tr key={j} style={{ breakInside: "avoid" }}>
                  <td style={{ padding: 6, borderBottom: "1px solid #EEF2F7" }}>{cell.label || "Unlabeled row " + (j + 1)}</td>
                  <td style={{ padding: 6, borderBottom: "1px solid #EEF2F7", fontVariantNumeric: "tabular-nums" }}>{cell.status === "extracted" && cell.value != null ? cell.value : "—"}</td>
                  <td style={{ padding: 6, borderBottom: "1px solid #EEF2F7" }}>{cell.status === "missing" && cell.raw === "" && cell.bbox ? "Blank source cell" : cell.status || "Unknown"}</td>
                  <td style={{ padding: 6, borderBottom: "1px solid #EEF2F7" }}>{cell.page ?? "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          ) : <p>No verified adjustment cells available.</p>}
        </div>
      ))}
      <p style={{ fontSize: 12, color: "#64748b", marginBottom: 0 }}>Extraction warnings are not appraisal risk findings. Captured cells may include blanks.</p>
    </section>
  );
}

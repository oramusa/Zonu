// frontend/src/BatchResultsPanel.jsx
//
// Shared results-table + detail-nav view for any {id,name,status,result,error}
// entry list, where each entry is independently processed (its own poll/
// resolve, not a single tracked job). Lifted out of App.jsx once it had
// three consumers: PDF Batch Mode, multiple UAD 3.6 ZIPs dropped at once
// (Single Upload), and a ZIP containing multiple UAD 3.6 sub-ZIPs (Bulk
// Upload) — a fourth inline copy of this table/detail-view JSX was not
// worth it.
//
// Deliberately NOT the same thing as BulkUploadTab's job-tracking UI
// (bulk_jobs row + GET /bulk/:id polling) — that model is for genuinely
// slow, async work (the PDF Batch API can take up to an hour). Every
// consumer of this component instead already has its own per-entry
// promise resolving in real time; this component just renders the
// accumulating results.

import React from "react";

function recFromScore(score) {
  if (score === null || score === undefined) return null;
  if (score > 50) return "reject";
  if (score > 15) return "review";
  return "approve";
}

export default function BatchResultsPanel(props) {
  var entries = props.entries, setEntries = props.setEntries;
  var selectedId = props.selectedId, setSelectedId = props.setSelectedId;
  var deleteKind = props.deleteKind, resultsLabel = props.resultsLabel, backLabel = props.backLabel;
  var setConfirmDelete = props.setConfirmDelete;
  var activeTab = props.activeTab, setActiveTab = props.setActiveTab, tabs = props.tabs, apiFetch = props.apiFetch;
  var ResultView = props.ResultView;
  var colors = props.colors, radius = props.radius;
  var headingMono = props.headingMono, btnPrimary = props.btnPrimary, btnGhost = props.btnGhost;
  var scoreColor = props.scoreColor, recBadge = props.recBadge;

  var selected = entries.find(function (e) { return e.id === selectedId; });

  if (selected) {
    var doneList = entries.filter(function (e) { return e.status === "done"; });
    var idx = doneList.findIndex(function (e) { return e.id === selectedId; });
    var hasPrev = idx > 0;
    var hasNext = idx >= 0 && idx < doneList.length - 1;
    function navBtn(disabled) {
      return { padding: "8px 16px", borderRadius: 6, border: "1px solid #D8DEE7", background: disabled ? "#EEF2F7" : "#fff", color: disabled ? "#D8DEE7" : "#5b6b80", fontWeight: 600, fontSize: 13, cursor: disabled ? "default" : "pointer" };
    }
    return (
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
          <button onClick={function () { setSelectedId(null); }} style={{ background: "#fff", border: "1px solid #D8DEE7", borderRadius: 6, padding: "8px 16px", fontWeight: 600, color: "#5b6b80", fontSize: 13, cursor: "pointer" }}>← Back to {backLabel}</button>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {idx >= 0 ? <span style={{ fontSize: 12.5, color: "#94a3b8" }}>{idx + 1} of {doneList.length}</span> : null}
            <button onClick={function () { if (hasPrev) setSelectedId(doneList[idx - 1].id); }} disabled={!hasPrev} style={navBtn(!hasPrev)}>‹ Previous</button>
            <button onClick={function () { if (hasNext) setSelectedId(doneList[idx + 1].id); }} disabled={!hasNext} style={navBtn(!hasNext)}>Next ›</button>
          </div>
        </div>
        <ResultView result={selected.result} activeTab={activeTab} setActiveTab={setActiveTab} tabs={tabs} apiFetch={apiFetch} analysisId={selected.id} />
      </div>
    );
  }

  if (entries.length === 0) return null;

  return (
    <div>
      <div style={headingMono({ fontSize: 14, marginBottom: 10 })}>{resultsLabel} ({entries.filter(function (e) { return e.status === "done"; }).length}/{entries.length} complete)</div>
      <div style={{ overflowX: "auto", marginBottom: 16 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, background: colors.white, borderRadius: radius, overflow: "hidden", border: "1px solid " + colors.line }}>
          <thead><tr style={{ background: colors.ink }}>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "left" }}>File</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "left" }}>Address</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "center" }}>Appraised Value</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "center" }}>Score</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "center" }}>Recommendation</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "center" }}>Flags</th>
            <th style={{ color: "#fff", padding: "10px 14px", textAlign: "center" }}></th>
          </tr></thead>
          <tbody>
            {entries.map(function (e, i) {
              var recBg = null, recFg = null, recLabel = null;
              if (e.status === "done") {
                var liveRec = recFromScore(e.result.qualityScore);
                var parts = recBadge(liveRec);
                recBg = parts[0]; recFg = parts[1]; recLabel = parts[2];
              }
              return (
                <tr key={e.id} style={{ background: i % 2 === 0 ? colors.paper2 : colors.white, borderBottom: "1px solid " + colors.line }}>
                  <td style={{ padding: "10px 14px", fontWeight: 600, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>{e.name}</td>
                  <td style={{ padding: "10px 14px", color: colors.inkMuted }}>{e.result && e.result.subject ? e.result.subject.address : (e.status === "error" ? "—" : "...")}</td>
                  <td style={{ padding: "10px 14px", textAlign: "center", fontWeight: 700 }}>{e.result && e.result.salesComparison ? e.result.salesComparison.appraisedValue : "—"}</td>
                  <td style={{ padding: "10px 14px", textAlign: "center", fontWeight: 800, color: e.result ? scoreColor(e.result.qualityScore) : colors.inkFaint }}>
                    {e.status === "done" ? e.result.qualityScore : e.status === "error" ? "—" : <span style={{ fontSize: 11 }}>analyzing…</span>}
                  </td>
                  <td style={{ padding: "10px 14px", textAlign: "center" }}>
                    {e.status === "done" ? <span style={{ background: recBg, color: recFg, padding: "4px 11px", borderRadius: radius, fontWeight: 700, fontSize: 11 }}>{recLabel}</span> : null}
                    {e.status === "error" ? <span style={{ color: colors.stampRed, fontWeight: 600, fontSize: 12 }}>Error</span> : null}
                    {(e.status === "pending" || e.status === "analyzing") ? <span style={{ color: colors.inkFaint, fontSize: 12 }}>—</span> : null}
                  </td>
                  <td style={{ padding: "10px 14px", textAlign: "center" }}>{e.status === "done" ? (e.result.flags || []).length : "—"}</td>
                  <td style={{ padding: "10px 14px", textAlign: "center" }}>
                    {e.status === "done" ? (
                      <div style={{ display: "flex", gap: 6, justifyContent: "center" }}>
                        <button onClick={function () { setSelectedId(e.id); }} style={btnPrimary({ padding: "5px 12px", fontSize: 12 })}>View</button>
                        <button onClick={function () { setConfirmDelete({ kind: deleteKind, id: e.id, name: e.name }); }} title="Delete" style={{ background: colors.white, color: colors.stampRed, border: "1px solid #fecaca", borderRadius: radius, padding: "5px 9px", fontSize: 13, cursor: "pointer" }}>🗑</button>
                      </div>
                    ) : null}
                    {e.status === "error" ? <span title={e.error} style={{ fontSize: 11, color: colors.stampRed }}>⚠️</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button onClick={function () { setEntries([]); }} style={btnGhost({ width: "100%", padding: 10 })}>Clear {resultsLabel}</button>
    </div>
  );
}

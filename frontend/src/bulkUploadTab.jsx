// frontend/src/BulkUploadTab.jsx
//
// Lets a user upload a .zip of PDFs for bulk analysis via the Anthropic
// Batch API, and tracks the resulting job's progress. Distinct from
// Single Upload and Batch Mode, which only accept individual PDFs and
// process them in real time.
//
// Usage in App.jsx:
//   import BulkUploadTab from "./BulkUploadTab";
//   <button onClick={() => setMode("bulk")}>Bulk Upload</button>
//   {mode === "bulk" ? <BulkUploadTab apiFetch={apiFetch} /> : null}

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

export default function BulkUploadTab(props) {
  var apiFetch = props.apiFetch;

  var fileState = useState(null); var file = fileState[0], setFile = fileState[1];
  var uploadingState = useState(false); var uploading = uploadingState[0], setUploading = uploadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];
  var dragOverState = useState(false); var dragOver = dragOverState[0], setDragOver = dragOverState[1];

  var jobsState = useState([]); var jobs = jobsState[0], setJobs = jobsState[1];
  var jobsLoadingState = useState(true); var jobsLoading = jobsLoadingState[0], setJobsLoading = jobsLoadingState[1];
  var selectedJobIdState = useState(null); var selectedJobId = selectedJobIdState[0], setSelectedJobId = selectedJobIdState[1];
  var selectedJobState = useState(null); var selectedJob = selectedJobState[0], setSelectedJob = selectedJobState[1];

  var loadJobs = useCallback(function () {
    return (async function () {
      try {
        var resp = await apiFetch("/bulk");
        var data = await resp.json();
        if (resp.ok) setJobs(data);
      } catch (e) { /* silent — list refresh failure isn't critical */ }
      finally { setJobsLoading(false); }
    })();
  }, [apiFetch]);

  useEffect(function () { loadJobs(); }, [loadJobs]);

  // While a job is selected and still processing, poll it every 5 seconds.
  useEffect(function () {
    if (!selectedJobId) return;
    var cancelled = false;

    function poll() {
      apiFetch("/bulk/" + selectedJobId).then(function (resp) {
        return resp.json();
      }).then(function (data) {
        if (cancelled) return;
        setSelectedJob(data);
      }).catch(function () {});
    }

    poll();
    var interval = setInterval(function () {
      if (selectedJob && selectedJob.job && selectedJob.job.status === "completed") {
        clearInterval(interval);
        return;
      }
      poll();
    }, 5000);

    return function () { cancelled = true; clearInterval(interval); };
  }, [selectedJobId, apiFetch, selectedJob && selectedJob.job && selectedJob.job.status]);

  function handleFile(f) {
    setError(null);
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".zip")) {
      setError("Please select a .zip file containing PDF forms.");
      return;
    }
    setFile(f);
  }

  function startUpload() {
    if (!file) return;
    setUploading(true);
    setError(null);
    (async function () {
      try {
        var formData = new FormData();
        formData.append("file", file);
        var resp = await apiFetch("/bulk", { method: "POST", body: formData });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Bulk upload failed.");
        setFile(null);
        setSelectedJobId(data.id);
        setSelectedJob(null);
        loadJobs();
      } catch (e) {
        setError(e.message || "Bulk upload failed.");
      } finally {
        setUploading(false);
      }
    })();
  }

  function openJob(id) {
    setSelectedJobId(id);
    setSelectedJob(null);
  }

  var card = { background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7", padding: 20, marginBottom: 18 };
  var sectionTitle = { fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 12 };
  var rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid #EEF2F7" };

  function statusBadge(status) {
    if (status === "completed") return { bg: "#f0fdf4", fg: "#166534", label: "Completed" };
    if (status === "processing") return { bg: "#fffbeb", fg: "#92400e", label: "Processing" };
    return { bg: "#EEF2F7", fg: "#5b6b80", label: status };
  }

  function itemStatusBadge(status) {
    if (status === "done") return { bg: "#f0fdf4", fg: "#166534" };
    if (status === "error") return { bg: "#fef2f2", fg: "#DC2626" };
    return { bg: "#fffbeb", fg: "#92400e" };
  }

  return (
    <div>
      <div style={{ background: "rgba(13,148,136,0.08)", border: "1px solid #99E6DD", borderRadius: radius, padding: 14, marginBottom: 18, fontSize: 13, color: "#0D9488" }}>
        For large batches of forms (dozens to thousands). Upload a single <strong>.zip</strong> file containing your PDFs — processing happens in the background via batch analysis and can take up to about an hour to complete, even for small batches.
      </div>

      {!selectedJobId ? (
        <div>
          <div
            onDragOver={function (e) { e.preventDefault(); setDragOver(true); }}
            onDragLeave={function () { setDragOver(false); }}
            onDrop={function (e) { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
            onClick={function () { document.getElementById("bulkZipInput").click(); }}
            style={{ border: "1.5px dashed " + (dragOver ? "#0D9488" : "#D8DEE7"), borderRadius: radius, background: dragOver ? "rgba(13,148,136,0.08)" : "#fff", minHeight: 180, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", marginBottom: 18, boxSizing: "border-box" }}
          >
            <div style={{ width: 44, height: 44, borderRadius: radius, background: "#eef2f7", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px", fontSize: 18 }}>🗀</div>
            {file ? (
              <div style={{ fontWeight: 600, fontSize: 14, color: "#0F1B2E" }}>{file.name}</div>
            ) : (
              <div>
                <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 4, color: "#0F1B2E" }}>Drop a .zip file here</div>
                <div style={{ color: "#64748b", fontSize: 12.5 }}>or click to select</div>
              </div>
            )}
            <input id="bulkZipInput" type="file" accept=".zip" style={{ display: "none" }} onChange={function (e) { handleFile(e.target.files[0]); }} />
          </div>

          {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}

          <button onClick={startUpload} disabled={!file || uploading} style={{ width: "100%", padding: 12, background: (!file || uploading) ? "#D8DEE7" : "#0F1B2E", color: "#fff", border: "none", borderRadius: radius, cursor: (!file || uploading) ? "default" : "pointer", fontWeight: 700, fontSize: 14, marginBottom: 28 }}>
            {uploading ? "Uploading…" : "Start Bulk Analysis"}
          </button>

          <div style={sectionTitle}>Previous Bulk Jobs</div>
          {jobsLoading ? (
            <div style={{ color: "#94a3b8", fontSize: 13 }}>Loading…</div>
          ) : jobs.length === 0 ? (
            <div style={{ color: "#94a3b8", fontSize: 13, background: "#fff", border: "1px solid #D8DEE7", borderRadius: radius, padding: 24, textAlign: "center" }}>No bulk jobs yet.</div>
          ) : (
            <div style={card}>
              {jobs.map(function (j) {
                var badge = statusBadge(j.status);
                return (
                  <div key={j.id} style={rowStyle}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>Job #{j.id} · {j.total_files} files</div>
                      <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{j.created_at ? new Date(j.created_at).toLocaleString() : ""}</div>
                    </div>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <span style={{ background: badge.bg, color: badge.fg, padding: "4px 11px", borderRadius: radius, fontWeight: 700, fontSize: 11.5 }}>{badge.label}</span>
                      <button onClick={function () { openJob(j.id); }} style={{ background: "#0F1B2E", color: "#fff", border: "none", borderRadius: radius, padding: "6px 14px", fontWeight: 600, fontSize: 12, cursor: "pointer" }}>View</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div>
          <button onClick={function () { setSelectedJobId(null); setSelectedJob(null); loadJobs(); }} style={{ background: "#fff", border: "1px solid #D8DEE7", borderRadius: radius, padding: "8px 16px", fontWeight: 600, color: "#5b6b80", fontSize: 13, cursor: "pointer", marginBottom: 18 }}>← Back to Bulk Uploads</button>

          {!selectedJob ? (
            <div style={{ textAlign: "center", padding: 40, color: "#94a3b8" }}>Loading job status…</div>
          ) : (
            <div>
              <div style={card}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <div style={sectionTitle}>Job #{selectedJob.job.id}</div>
                  <span style={(function () { var b = statusBadge(selectedJob.job.status); return { background: b.bg, color: b.fg, padding: "5px 13px", borderRadius: radius, fontWeight: 700, fontSize: 12 }; })()}>
                    {statusBadge(selectedJob.job.status).label}
                  </span>
                </div>
                <div style={{ fontSize: 13.5, color: "#5b6b80" }}>
                  {selectedJob.job.completed_files} done · {selectedJob.job.failed_files} failed · {selectedJob.job.total_files} total
                </div>
                {selectedJob.job.status !== "completed" ? (
                  <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 8 }}>Checking for updates every few seconds. This can take up to an hour — feel free to navigate away and come back.</div>
                ) : null}
              </div>

              <div style={card}>
                <div style={sectionTitle}>Files</div>
                {selectedJob.items.map(function (item) {
                  var ib = itemStatusBadge(item.status);
                  return (
                    <div key={item.id} style={rowStyle}>
                      <div style={{ fontWeight: 600, fontSize: 13, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.file_name}</div>
                      <span style={{ background: ib.bg, color: ib.fg, padding: "3px 10px", borderRadius: radius, fontWeight: 700, fontSize: 11 }}>{item.status}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
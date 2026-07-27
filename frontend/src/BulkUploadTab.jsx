// frontend/src/BulkUploadTab.jsx
//
// Lets a user upload either multiple raw PDFs or a single .zip of PDFs for
// bulk analysis via the Anthropic Batch API, and tracks the resulting job's
// progress. Two explicit, separately-labeled cards (mutually exclusive —
// picking one clears the other), mirroring Single Upload's PDF/UAD-ZIP
// layout. Distinct from Single Upload and Batch Mode, which only accept
// one PDF at a time / process individually in real time, respectively.
//
// Usage in App.jsx:
//   import BulkUploadTab from "./BulkUploadTab";
//   <button onClick={() => setMode("bulk")}>Bulk Upload</button>
//   {mode === "bulk" ? <BulkUploadTab apiFetch={apiFetch} /> : null}

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

export default function BulkUploadTab(props) {
  var apiFetch = props.apiFetch;

  // "file" holds the ZIP selection; "pdfFiles" holds the raw-multi-PDF
  // selection — mutually exclusive (picking one clears the other) since
  // a single bulk job is either a ZIP or a set of raw PDFs, not both.
  var fileState = useState(null); var file = fileState[0], setFile = fileState[1];
  var pdfFilesState = useState([]); var pdfFiles = pdfFilesState[0], setPdfFiles = pdfFilesState[1];
  var uploadingState = useState(false); var uploading = uploadingState[0], setUploading = uploadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];
  // Distinct from `error` above — carries the backend's 402
  // insufficient_upload_capacity response ({message, creditPackUrl}), same
  // reasoning/pattern as App.jsx's runUpload/capacityError.
  var capacityErrorState = useState(null); var capacityError = capacityErrorState[0], setCapacityError = capacityErrorState[1];
  var buyingCreditsState = useState(false); var buyingCredits = buyingCreditsState[0], setBuyingCredits = buyingCreditsState[1];
  var buyCreditsErrorState = useState(null); var buyCreditsError = buyCreditsErrorState[0], setBuyCreditsError = buyCreditsErrorState[1];
  var dragOverState = useState(false); var dragOver = dragOverState[0], setDragOver = dragOverState[1];
  var pdfDragOverState = useState(false); var pdfDragOver = pdfDragOverState[0], setPdfDragOver = pdfDragOverState[1];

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
    setCapacityError(null);
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".zip")) {
      setError("Please select a .zip file containing PDF forms.");
      return;
    }
    setPdfFiles([]); // mutually exclusive with the raw-PDFs card
    setFile(f);
  }

  function handlePdfFiles(fileList) {
    setError(null);
    setCapacityError(null);
    var arr = Array.from(fileList || []).filter(function (f) { return f.type === "application/pdf"; });
    if (arr.length === 0) {
      setError("Please select one or more PDF files.");
      return;
    }
    setFile(null); // mutually exclusive with the ZIP card
    setPdfFiles(arr);
  }

  function startUpload() {
    if (!file && pdfFiles.length === 0) return;
    setUploading(true);
    setError(null);
    setCapacityError(null);
    setBuyCreditsError(null);
    (async function () {
      try {
        var formData = new FormData();
        if (file) {
          formData.append("file", file);
        } else {
          pdfFiles.forEach(function (f) { formData.append("files", f); });
        }
        var resp = await apiFetch("/bulk", { method: "POST", body: formData });
        var data = await resp.json();
        if (!resp.ok) {
          if (data.error === "insufficient_upload_capacity") {
            setCapacityError({ message: data.message || "Bulk upload failed.", creditPackUrl: data.creditPackUrl });
            return;
          }
          throw new Error(data.error || "Bulk upload failed.");
        }
        setFile(null);
        setPdfFiles([]);
        if (data.mode === "uad-subzips") {
          // Synchronous path (ZIP of UAD 3.6 sub-ZIPs, no BullMQ/AI call) —
          // nothing to poll, results are already computed. Hand off to
          // App.jsx to fetch+enrich each result the same way every other
          // ingestion path does, then render via the shared batch panel
          // (uadSubZipPanelNode) instead of the async job-tracking view.
          await props.onUadSubZipResults(data.results);
        } else {
          setSelectedJobId(data.id);
          setSelectedJob(null);
          loadJobs();
        }
      } catch (e) {
        setError(e.message || "Bulk upload failed.");
      } finally {
        setUploading(false);
      }
    })();
  }

  // Fixed default amount, not a custom-amount prompt — this button appears
  // mid-upload-flow after being blocked by insufficient_upload_capacity, a
  // "recover and retry" context rather than deliberately shopping for
  // credits (that flow, with preset/custom amounts, lives in AccountTab.jsx).
  var DEFAULT_CREDIT_PACK_AMOUNT_CENTS = 2500; // $25

  function buyCreditPack() {
    setBuyCreditsError(null);
    setBuyingCredits(true);
    (async function () {
      try {
        var resp = await apiFetch("/billing/checkout/credit-pack", {
          method: "POST",
          body: JSON.stringify({ amountCents: DEFAULT_CREDIT_PACK_AMOUNT_CENTS })
        });
        var data = await resp.json();
        if (!resp.ok) {
          if (data.error === "amount_exceeds_self_serve_maximum") {
            throw new Error("Need more? Contact us about volume pricing.");
          }
          throw new Error(data.error || "Could not start checkout.");
        }
        window.location.href = data.url;
      } catch (e) {
        setBuyCreditsError(e.message || "Could not start checkout.");
        setBuyingCredits(false);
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

  var hasUadSubZipResults = props.uadSubZipEntries && props.uadSubZipEntries.length > 0;

  return (
    <div>
      <div style={{ background: "rgba(13,148,136,0.08)", border: "1px solid #99E6DD", borderRadius: radius, padding: 14, marginBottom: 18, fontSize: 13, color: "#0D9488" }}>
        For large batches of forms (dozens to thousands). Upload multiple PDFs directly, or a single <strong>.zip</strong> file containing your PDFs — either way, processing happens in the background via batch analysis and can take up to about an hour to complete, even for small batches. A ZIP containing multiple UAD 3.6 ZIP exports is also supported and processes immediately (no waiting), since UAD mapping needs no AI call.
      </div>

      {hasUadSubZipResults ? (
        <div>{props.uadSubZipPanelNode}</div>
      ) : !selectedJobId ? (
        <div>
          <div style={{ display: "flex", gap: 20, marginBottom: 18, flexWrap: "wrap" }}>
            <div
              onDragOver={function (e) { e.preventDefault(); setPdfDragOver(true); }}
              onDragLeave={function () { setPdfDragOver(false); }}
              onDrop={function (e) { e.preventDefault(); setPdfDragOver(false); handlePdfFiles(e.dataTransfer.files); }}
              onClick={function () { document.getElementById("bulkPdfInput").click(); }}
              style={{ flex: "1 1 300px", border: "1.5px dashed " + (pdfDragOver ? colors.brass : colors.line), borderRadius: radius, background: pdfDragOver ? colors.brassSoft : colors.white, minHeight: 220, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", boxSizing: "border-box" }}
            >
              <div style={{ width: 44, height: 44, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px", fontSize: 18 }}>📄</div>
              {pdfFiles.length > 0 ? (
                <div style={{ fontWeight: 600, fontSize: 14, color: colors.ink }}>{pdfFiles.length} PDF{pdfFiles.length === 1 ? "" : "s"} selected</div>
              ) : (
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6, color: colors.ink, fontFamily: fonts.mono }}>Upload PDFs</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 4, color: colors.ink }}>Drop multiple PDF appraisals here</div>
                  <div style={{ color: colors.inkMuted, fontSize: 12.5 }}>or click to select — no zipping required</div>
                </div>
              )}
              <input id="bulkPdfInput" type="file" accept="application/pdf" multiple style={{ display: "none" }} onChange={function (e) { handlePdfFiles(e.target.files); }} />
            </div>

            <div
              onDragOver={function (e) { e.preventDefault(); setDragOver(true); }}
              onDragLeave={function () { setDragOver(false); }}
              onDrop={function (e) { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
              onClick={function () { document.getElementById("bulkZipInput").click(); }}
              style={{ flex: "1 1 300px", border: "1.5px dashed " + (dragOver ? colors.brass : colors.line), borderRadius: radius, background: dragOver ? colors.brassSoft : colors.white, minHeight: 220, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", cursor: "pointer", boxSizing: "border-box" }}
            >
              <div style={{ width: 44, height: 44, borderRadius: radius, background: colors.paper2, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px", fontSize: 18 }}>🗀</div>
              {file ? (
                <div style={{ fontWeight: 600, fontSize: 14, color: colors.ink }}>{file.name}</div>
              ) : (
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6, color: colors.ink, fontFamily: fonts.mono }}>Upload ZIP</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 4, color: colors.ink }}>Drop a .zip file here</div>
                  <div style={{ color: colors.inkMuted, fontSize: 12.5 }}>or click to select</div>
                </div>
              )}
              <input id="bulkZipInput" type="file" accept=".zip" style={{ display: "none" }} onChange={function (e) { handleFile(e.target.files[0]); }} />
            </div>
          </div>

          {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}
          {capacityError ? (
            <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, marginBottom: 16 }}>
              <div style={{ color: "#DC2626", fontSize: 13, marginBottom: 10 }}>{capacityError.message}</div>
              <button onClick={buyCreditPack} disabled={buyingCredits} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: buyingCredits ? "default" : "pointer", opacity: buyingCredits ? 0.6 : 1 }}>
                {buyingCredits ? "Redirecting…" : "Buy Credit Pack"}
              </button>
              {buyCreditsError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{buyCreditsError}</div> : null}
            </div>
          ) : null}

          <button onClick={startUpload} disabled={(!file && pdfFiles.length === 0) || uploading} style={{ width: "100%", padding: 12, background: ((!file && pdfFiles.length === 0) || uploading) ? "#D8DEE7" : "#0F1B2E", color: "#fff", border: "none", borderRadius: radius, cursor: ((!file && pdfFiles.length === 0) || uploading) ? "default" : "pointer", fontWeight: 700, fontSize: 14, marginBottom: 28 }}>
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18, flexWrap: "wrap", gap: 10 }}>
            <button onClick={function () { setSelectedJobId(null); setSelectedJob(null); loadJobs(); }} style={{ background: "#fff", border: "1px solid #D8DEE7", borderRadius: radius, padding: "8px 16px", fontWeight: 600, color: "#5b6b80", fontSize: 13, cursor: "pointer" }}>← Back to Bulk Uploads</button>
            {/* Persistent, more prominent than the back link above — the job-detail
                view otherwise has no upload option visible at all, so someone who
                clicks "View" on a job has no obvious way back to the upload zone
                besides noticing that small link. Same setSelectedJobId(null) action,
                framed as its own clear affordance. */}
            <button onClick={function () { setSelectedJobId(null); setSelectedJob(null); loadJobs(); }} style={{ background: "#0F1B2E", color: "#fff", border: "none", borderRadius: radius, padding: "8px 16px", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>Upload Another File</button>
          </div>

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
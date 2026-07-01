// frontend/src/AccountTab.jsx
//
// Shows the current user's billing account: plan, seat usage, and members.
// Account owners can upgrade Individual -> Team and manage seats (add/remove
// members by email). This is a billing/seat concept, separate from the
// Teams feature (which stays an internal organizational tool).
//
// Usage in App.jsx:
//   import AccountTab from "./AccountTab";
//   <button onClick={() => setMode("account")}>Account</button>
//   {mode === "account" ? <AccountTab apiFetch={apiFetch} /> : null}

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

export default function AccountTab(props) {
  var apiFetch = props.apiFetch;

  var accountState = useState(null); var account = accountState[0], setAccount = accountState[1];
  var loadingState = useState(true); var loading = loadingState[0], setLoading = loadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];

  var upgradeSeatsState = useState(5); var upgradeSeats = upgradeSeatsState[0], setUpgradeSeats = upgradeSeatsState[1];
  var upgradeErrorState = useState(null); var upgradeError = upgradeErrorState[0], setUpgradeError = upgradeErrorState[1];
  var upgradingState = useState(false); var upgrading = upgradingState[0], setUpgrading = upgradingState[1];

  var addEmailState = useState(""); var addEmail = addEmailState[0], setAddEmail = addEmailState[1];
  var addErrorState = useState(null); var addError = addErrorState[0], setAddError = addErrorState[1];

  var loadAccount = useCallback(function () {
    return (async function () {
      setLoading(true);
      setError(null);
      try {
        var resp = await apiFetch("/account");
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not load account.");
        setAccount(data);
      } catch (e) {
        setError(e.message || "Could not load account.");
      } finally {
        setLoading(false);
      }
    })();
  }, [apiFetch]);

  useEffect(function () { loadAccount(); }, [loadAccount]);

  function upgradeToTeam() {
    setUpgradeError(null);
    setUpgrading(true);
    (async function () {
      try {
        var resp = await apiFetch("/account/upgrade", {
          method: "POST",
          body: JSON.stringify({ seatLimit: Number(upgradeSeats) || 5 })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not upgrade account.");
        loadAccount();
      } catch (e) {
        setUpgradeError(e.message || "Could not upgrade account.");
      } finally {
        setUpgrading(false);
      }
    })();
  }

  function addMember() {
    setAddError(null);
    if (!addEmail.trim()) return;
    (async function () {
      try {
        var resp = await apiFetch("/account/members", {
          method: "POST",
          body: JSON.stringify({ email: addEmail.trim() })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not add member.");
        setAddEmail("");
        loadAccount();
      } catch (e) {
        setAddError(e.message || "Could not add member.");
      }
    })();
  }

  function removeMember(userId) {
    (async function () {
      try {
        var resp = await apiFetch("/account/members/" + userId, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not remove member."); }
        loadAccount();
      } catch (e) { setError(e.message || "Could not remove member."); }
    })();
  }

  var card = { background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7", padding: 20, marginBottom: 18 };
  var sectionTitle = { fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 12 };
  var rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0", borderBottom: "1px solid #EEF2F7" };

  function smallBtn(bg, fg, border) {
    return { background: bg, color: fg, border: "1px solid " + border, borderRadius: radius, padding: "5px 12px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
  }

  function planLabel(plan) {
    if (plan === "individual") return "Individual";
    if (plan === "team") return "Team / Professional";
    if (plan === "enterprise") return "Enterprise";
    return plan;
  }

  function planBadgeColor(plan) {
    if (plan === "individual") return ["rgba(13,148,136,0.08)", "#0D9488", "#99E6DD"];
    if (plan === "team") return ["#f0fdf4", "#166534", "#bbf7d0"];
    return ["#fef3c7", "#92400e", "#fde68a"];
  }

  if (loading) {
    return <div style={{ textAlign: "center", padding: 40, color: "#94a3b8" }}>Loading your account…</div>;
  }

  if (error && !account) {
    return <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", fontSize: 13 }}>{error}</div>;
  }

  if (!account) return null;

  var isOwner = account.my_role === "owner";
  var isInvoiced = account.billing_type === "invoiced";
  var memberCount = account.members.length;
  var seatLimit = account.seat_limit;
  var overSeatLimit = memberCount > seatLimit;
  var badgeParts = planBadgeColor(account.plan);

  function formatCents(cents) {
    if (cents == null) return null;
    return "$" + (cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  return (
    <div>
      {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}

      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
          <div>
            <div style={sectionTitle}>Your Plan</div>
            <div style={{ display: "inline-block", background: badgeParts[0], color: badgeParts[1], border: "1px solid " + badgeParts[2], padding: "6px 14px", borderRadius: radius, fontWeight: 700, fontSize: 14 }}>
              {planLabel(account.plan)}
            </div>
            <div style={{ marginTop: 10, fontSize: 13, color: "#5b6b80" }}>
              {memberCount} of {seatLimit} included seat{seatLimit === 1 ? "" : "s"} used
              {overSeatLimit && !isInvoiced ? <span style={{ color: "#92400e", fontWeight: 600 }}> · over included seats, additional seats may incur a per-seat charge</span> : null}
              {overSeatLimit && isInvoiced ? <span style={{ color: "#92400e", fontWeight: 600 }}> · over your contracted seat count, contact your account manager to adjust</span> : null}
            </div>
            <div style={{ marginTop: 4, fontSize: 12, color: "#94a3b8" }}>Your role: {isOwner ? "Owner" : account.my_role}</div>
          </div>
        </div>
      </div>

      {isInvoiced ? (
        <div style={card}>
          <div style={sectionTitle}>Prepaid Credits Balance</div>
          <div style={{ fontFamily: "monospace", fontSize: 28, fontWeight: 700, color: account.credits_balance_cents > 0 ? "#166534" : "#DC2626" }}>
            {formatCents(account.credits_balance_cents || 0)}
          </div>
          <div style={{ fontSize: 12.5, color: "#94a3b8", marginTop: 6 }}>
            Bulk uploads draw down from this balance automatically. Contact your account manager to add credits.
          </div>
        </div>
      ) : null}

      {isInvoiced ? (
        <div style={card}>
          <div style={sectionTitle}>Contract Details</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {account.custom_price_cents != null ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract Price</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{formatCents(account.custom_price_cents)}</div>
              </div>
            ) : null}
            {account.payment_terms ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Payment Terms</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{account.payment_terms}</div>
              </div>
            ) : null}
            {account.contract_start_date ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract Start</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{new Date(account.contract_start_date).toLocaleDateString()}</div>
              </div>
            ) : null}
            {account.contract_end_date ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Contract End</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{new Date(account.contract_end_date).toLocaleDateString()}</div>
              </div>
            ) : null}
            {account.billing_contact_email ? (
              <div style={{ background: "#EEF2F7", borderRadius: radius, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>Billing Contact</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{account.billing_contact_email}</div>
              </div>
            ) : null}
          </div>
          {account.contract_notes ? (
            <div style={{ marginTop: 12, padding: "10px 14px", background: "#EEF2F7", borderRadius: radius, fontSize: 13, color: "#5b6b80", lineHeight: 1.6 }}>
              {account.contract_notes}
            </div>
          ) : null}
          <div style={{ marginTop: 12, fontSize: 12, color: "#94a3b8" }}>
            This account is billed by invoice under a negotiated contract, not by card on file. Contact your account manager for any changes.
          </div>
        </div>
      ) : null}

      {isOwner && account.plan === "individual" ? (
        <div style={card}>
          <div style={sectionTitle}>Upgrade to Team</div>
          <p style={{ color: "#64748b", fontSize: 12.5, lineHeight: 1.5, margin: "0 0 14px" }}>
            Team plans support multiple seats, so you can add teammates to your account and manage them together.
          </p>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <label style={{ fontSize: 12.5, color: "#5b6b80", fontWeight: 600 }}>Included seats:</label>
            <input
              type="number"
              min="2"
              value={upgradeSeats}
              onChange={function (e) { setUpgradeSeats(e.target.value); }}
              style={{ width: 80, padding: "8px 10px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
            />
            <button onClick={upgradeToTeam} disabled={upgrading} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: upgrading ? "default" : "pointer", opacity: upgrading ? 0.6 : 1 }}>
              {upgrading ? "Upgrading…" : "Upgrade"}
            </button>
          </div>
          {upgradeError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{upgradeError}</div> : null}
        </div>
      ) : null}

      {isOwner && account.plan !== "individual" ? (
        <div style={card}>
          <div style={sectionTitle}>Add a Seat</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={addEmail}
              onChange={function (e) { setAddEmail(e.target.value); }}
              onKeyDown={function (e) { if (e.key === "Enter") addMember(); }}
              placeholder="teammate@company.com"
              style={{ flex: 1, padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
            />
            <button onClick={addMember} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
              Add Seat
            </button>
          </div>
          {addError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{addError}</div> : null}
          <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 8 }}>They must already have an account with that email. Adding them moves them out of any account they currently belong to.</div>
        </div>
      ) : null}

      <div style={card}>
        <div style={sectionTitle}>Members ({memberCount})</div>
        {account.members.map(function (m) {
          return (
            <div key={m.id} style={rowStyle}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>{m.email}</div>
                <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{m.role === "owner" ? "Owner" : "Member"}{m.org_name ? " · " + m.org_name : ""}</div>
              </div>
              {isOwner && m.role !== "owner" ? (
                <button onClick={function () { removeMember(m.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>Remove</button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
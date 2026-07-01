// frontend/src/ConnectionsTab.jsx
//
// A self-contained "My Network" view: shows team (same org, automatic),
// accepted external contacts, and pending incoming/outgoing requests.
//
// Usage in App.jsx:
//   import ConnectionsTab from "./ConnectionsTab";
//   ...
//   <button onClick={() => setMode("connections")}>Network</button>
//   ...
//   {mode === "connections" ? <ConnectionsTab apiFetch={apiFetch} /> : null}
//
// It expects an `apiFetch(path, options)` helper to be passed in — the
// same one already defined in App.jsx, which attaches the JWT and
// API_BASE automatically.

import React, { useState, useCallback, useEffect } from "react";
import { colors, fonts, radius } from "./theme";

export default function ConnectionsTab(props) {
  var apiFetch = props.apiFetch;

  var teamState = useState([]); var team = teamState[0], setTeam = teamState[1];
  var orgNameState = useState(""); var orgName = orgNameState[0], setOrgName = orgNameState[1];
  var orgInputState = useState(""); var orgInput = orgInputState[0], setOrgInput = orgInputState[1];
  var orgErrorState = useState(null); var orgError = orgErrorState[0], setOrgError = orgErrorState[1];
  var orgSavedState = useState(false); var orgSaved = orgSavedState[0], setOrgSaved = orgSavedState[1];
  var contactsState = useState([]); var contacts = contactsState[0], setContacts = contactsState[1];
  var incomingState = useState([]); var incoming = incomingState[0], setIncoming = incomingState[1];
  var outgoingState = useState([]); var outgoing = outgoingState[0], setOutgoing = outgoingState[1];
  var loadingState = useState(true); var loading = loadingState[0], setLoading = loadingState[1];
  var errorState = useState(null); var error = errorState[0], setError = errorState[1];
  var inviteEmailState = useState(""); var inviteEmail = inviteEmailState[0], setInviteEmail = inviteEmailState[1];
  var inviteErrorState = useState(null); var inviteError = inviteErrorState[0], setInviteError = inviteErrorState[1];
  var inviteSentState = useState(false); var inviteSent = inviteSentState[0], setInviteSent = inviteSentState[1];

  var loadAll = useCallback(function () {
    return (async function () {
      setLoading(true);
      setError(null);
      try {
        var connResp = await apiFetch("/connections");
        var connData = await connResp.json();
        if (!connResp.ok) throw new Error(connData.error || "Could not load connections.");
        setTeam(connData.team || []);
        setContacts(connData.contacts || []);
        setOrgName(connData.orgName || "");
        setOrgInput(connData.orgName || "");

        var pendResp = await apiFetch("/connections/pending");
        var pendData = await pendResp.json();
        if (!pendResp.ok) throw new Error(pendData.error || "Could not load pending requests.");
        setIncoming(pendData.incoming || []);
        setOutgoing(pendData.outgoing || []);
      } catch (e) {
        setError(e.message || "Could not load your network.");
      } finally {
        setLoading(false);
      }
    })();
  }, [apiFetch]);

  useEffect(function () {
    loadAll();
  }, [loadAll]);

  function saveOrg(valueOverride) {
    var valueToSave = valueOverride !== undefined ? valueOverride : orgInput;
    setOrgError(null);
    setOrgSaved(false);
    (async function () {
      try {
        var resp = await apiFetch("/connections/org", {
          method: "PATCH",
          body: JSON.stringify({ orgName: valueToSave })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not update organization.");
        setOrgName(data.orgName || "");
        setOrgInput(data.orgName || "");
        setOrgSaved(true);
        loadAll();
      } catch (e) {
        setOrgError(e.message || "Could not update organization.");
      }
    })();
  }

  function sendInvite() {
    setInviteError(null);
    setInviteSent(false);
    if (!inviteEmail) return;
    (async function () {
      try {
        var resp = await apiFetch("/connections/invite", {
          method: "POST",
          body: JSON.stringify({ email: inviteEmail })
        });
        var data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Could not send request.");
        setInviteEmail("");
        setInviteSent(true);
        loadAll();
      } catch (e) {
        setInviteError(e.message || "Could not send request.");
      }
    })();
  }

  function acceptRequest(id) {
    (async function () {
      try {
        var resp = await apiFetch("/connections/" + id + "/accept", { method: "POST" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not accept."); }
        loadAll();
      } catch (e) { setError(e.message || "Could not accept request."); }
    })();
  }

  function declineRequest(id) {
    (async function () {
      try {
        var resp = await apiFetch("/connections/" + id + "/decline", { method: "POST" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not decline."); }
        loadAll();
      } catch (e) { setError(e.message || "Could not decline request."); }
    })();
  }

  function removeContact(id) {
    (async function () {
      try {
        var resp = await apiFetch("/connections/" + id, { method: "DELETE" });
        if (!resp.ok) { var d = await resp.json(); throw new Error(d.error || "Could not remove."); }
        loadAll();
      } catch (e) { setError(e.message || "Could not remove connection."); }
    })();
  }

  var card = { background: "#fff", borderRadius: radius, border: "1px solid #D8DEE7", padding: 20, marginBottom: 18 };
  var sectionTitle = { fontWeight: 700, fontSize: 14, color: "#0F1B2E", marginBottom: 12 };
  var rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 0", borderBottom: "1px solid #EEF2F7" };
  var emptyStyle = { color: "#94a3b8", fontSize: 13, padding: "8px 0" };

  function smallBtn(bg, fg, border) {
    return { background: bg, color: fg, border: "1px solid " + border, borderRadius: radius, padding: "5px 12px", fontWeight: 600, fontSize: 12, cursor: "pointer" };
  }

  if (loading) {
    return <div style={{ textAlign: "center", padding: 40, color: "#94a3b8" }}>Loading your network…</div>;
  }

  return (
    <div>
      {error ? <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: radius, padding: 14, color: "#DC2626", marginBottom: 16, fontSize: 13 }}>{error}</div> : null}

      <div style={card}>
        <div style={sectionTitle}>Add a Connection</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={inviteEmail}
            onChange={function (e) { setInviteEmail(e.target.value); }}
            onKeyDown={function (e) { if (e.key === "Enter") sendInvite(); }}
            placeholder="name@otherbank.com"
            style={{ flex: 1, padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
          />
          <button onClick={sendInvite} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
            Send Request
          </button>
        </div>
        {inviteError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{inviteError}</div> : null}
        {inviteSent ? <div style={{ color: "#166534", fontSize: 12, marginTop: 8 }}>Request sent.</div> : null}
        <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 8 }}>They'll need an existing account with that email to connect.</div>
      </div>

      {(incoming.length > 0 || outgoing.length > 0) ? (
        <div style={card}>
          <div style={sectionTitle}>Pending</div>
          {incoming.map(function (r) {
            return (
              <div key={"in-" + r.id} style={rowStyle}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{r.requester_email}</div>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{r.requester_org || "wants to connect"}</div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button onClick={function () { acceptRequest(r.id); }} style={smallBtn("#f0fdf4", "#166534", "#bbf7d0")}>Accept</button>
                  <button onClick={function () { declineRequest(r.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>Decline</button>
                </div>
              </div>
            );
          })}
          {outgoing.map(function (r) {
            return (
              <div key={"out-" + r.id} style={rowStyle}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{r.contact_email}</div>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>Invite sent · awaiting response</div>
                </div>
                <button onClick={function () { declineRequest(r.id); }} style={smallBtn("#fff", "#5b6b80", "#D8DEE7")}>Cancel</button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div style={card}>
        <div style={sectionTitle}>My Organization</div>
        <div style={{ color: "#94a3b8", fontSize: 12, marginBottom: 10 }}>
          People with the same organization name automatically show up as your team — no invite needed.
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={orgInput}
            onChange={function (e) { setOrgInput(e.target.value); }}
            onKeyDown={function (e) { if (e.key === "Enter") saveOrg(); }}
            placeholder="e.g. Acme Lending"
            style={{ flex: 1, padding: "9px 12px", borderRadius: radius, border: "1px solid #D8DEE7", fontSize: 13.5, color: "#0F1B2E", background: "#fff", boxSizing: "border-box" }}
          />
          <button onClick={function () { saveOrg(); }} style={{ padding: "9px 16px", borderRadius: radius, border: "none", background: "#0F1B2E", color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
            Save
          </button>
          {orgName ? (
            <button onClick={function () { setOrgInput(""); saveOrg(""); }} style={{ padding: "9px 16px", borderRadius: radius, border: "1px solid #fecaca", background: "#fff", color: "#DC2626", fontWeight: 600, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}>
              Leave Org
            </button>
          ) : null}
        </div>
        {orgError ? <div style={{ color: "#DC2626", fontSize: 12, marginTop: 8 }}>{orgError}</div> : null}
        {orgSaved ? <div style={{ color: "#166534", fontSize: 12, marginTop: 8 }}>Organization updated.</div> : null}
        {orgName ? <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 8 }}>Current: <strong style={{ color: "#5b6b80" }}>{orgName}</strong></div> : null}
      </div>

      <div style={card}>
        <div style={sectionTitle}>My Team ({team.length})</div>
        {team.length === 0 ? (
          <div style={emptyStyle}>No other teammates in your organization yet.</div>
        ) : (
          team.map(function (u) {
            return (
              <div key={u.id} style={rowStyle}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{u.email}</div>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{u.org_name}</div>
                </div>
                <span style={{ fontSize: 11, color: "#94a3b8" }}>Same organization</span>
              </div>
            );
          })
        )}
      </div>

      <div style={card}>
        <div style={sectionTitle}>My Contacts ({contacts.length})</div>
        {contacts.length === 0 ? (
          <div style={emptyStyle}>No external contacts yet. Send a request above to get started.</div>
        ) : (
          contacts.map(function (c) {
            return (
              <div key={c.id} style={rowStyle}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{c.contact_email}</div>
                  <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{c.contact_org || "External contact"}</div>
                </div>
                <button onClick={function () { removeContact(c.id); }} style={smallBtn("#fff", "#DC2626", "#fecaca")}>Remove</button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
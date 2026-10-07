import FieldLabel from "./FieldLabel";

export function kv(k, v) {
  if (!v) return null;
  return (
    <div key={k} style={{ background: "#EEF2F7", borderRadius: 6, padding: "10px 14px" }}>
      <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>{k.replace(/([A-Z])/g, " $1")}</div>
      <div style={{ fontWeight: 600, marginTop: 2 }}>{v}</div>
    </div>
  );
}

export function kvTip(label, value, tooltip) {
  if (!value) return null;
  return (
    <div key={label} style={{ background: "#EEF2F7", borderRadius: 6, padding: "10px 14px" }}>
      <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 600, textTransform: "uppercase" }}>
        <FieldLabel label={label} tooltip={tooltip} />
      </div>
      <div style={{ fontWeight: 600, marginTop: 2 }}>{value}</div>
    </div>
  );
}


import React, { useState } from "react";

export default function FieldLabel(props) {
  var label = props.label;
  var tooltip = props.tooltip;
  var [open, setOpen] = useState(false);
  var [flipDown, setFlipDown] = useState(false);
  var btnRef = React.useRef(null);

  if (!tooltip) {
    return <span>{label}</span>;
  }

  function handleOpen() {
    if (btnRef.current) {
      var rect = btnRef.current.getBoundingClientRect();
      setFlipDown(rect.top < 220);
    }
    setOpen(true);
  }

  return (
    <span style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 4 }}>
      <span>{label}</span>
      <span
        ref={btnRef}
        onMouseEnter={handleOpen}
        onMouseLeave={function () { setOpen(false); }}
        onClick={function (e) {
          e.stopPropagation();
          if (open) { setOpen(false); } else { handleOpen(); }
        }}
        style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 14, height: 14, borderRadius: "50%", background: "#D8DEE7", color: "#64748b", fontSize: 9.5, fontWeight: 700, cursor: "help", flexShrink: 0, position: "relative", zIndex: open ? 9999 : 1 }}
      >
        ?
        {open ? (
          <span style={{
            position: "absolute",
            left: 0,
            zIndex: 9999,
            top: flipDown ? "calc(100% + 6px)" : "auto",
            bottom: flipDown ? "auto" : "calc(100% + 6px)",
            background: "#0F1B2E",
            color: "#fff",
            padding: "8px 10px",
            borderRadius: 6,
            fontSize: 11.5,
            fontWeight: 400,
            lineHeight: 1.4,
            width: 200,
            maxWidth: "calc(100vw - 40px)",
            whiteSpace: "normal",
            boxShadow: "0 6px 20px rgba(0,0,0,0.35)",
            pointerEvents: "none"
          }}>
            {tooltip}
          </span>
        ) : null}
      </span>
    </span>
  );
}


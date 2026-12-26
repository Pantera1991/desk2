import React from "react";

export default function HelpModal({ onClose }) {
  return (
    <div role="dialog" aria-modal="true" className="modal-backdrop">
      <div className="modal-card">
        <h2>Centrum pomocy</h2>
        <p>Masz pytanie? Sprawdź instrukcję.</p>
        {/* Intentional bug: broken image */}
        <img src="/missing-help-diagram.png" alt="Schemat pomocy" width="220" height="100" />
        <div style={{ marginTop: 12 }}>
          <button type="button" onClick={onClose}>Zamknij pomoc</button>
        </div>
      </div>
    </div>
  );
}

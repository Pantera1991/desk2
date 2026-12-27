"use client";

import { useState } from "react";

export function QuickView({ products }) {
  const [selected, setSelected] = useState(null);

  return (
    <div>
      {products.map((p) => (
        <div key={p.id} className="card">
          <span>{p.name} — {p.price} zł</span>
          <button type="button" onClick={() => setSelected(p)}>Podgląd</button>
        </div>
      ))}
      {selected && (
        <div role="dialog" aria-modal="true" className="modal">
          <div className="modal-box">
            <h2>{selected.name}</h2>
            <p>Cena katalogowa: {selected.price} zł</p>
            <button type="button" onClick={() => setSelected(null)}>Zamknij</button>
          </div>
        </div>
      )}
    </div>
  );
}

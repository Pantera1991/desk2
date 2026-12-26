import React, { useEffect, useState } from "react";

export default function CatalogView({ onAdd }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState(null);
  const [onlyCheap, setOnlyCheap] = useState(false);

  useEffect(() => {
    fetch("/api/products")
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => setItems(d.items || []))
      .catch((e) => setError(e.message));
  }, []);

  const visible = onlyCheap ? items.filter((i) => i.price < 400) : items;

  return (
    <section>
      <h1>Katalog produktów</h1>
      <button type="button" onClick={() => setOnlyCheap((v) => !v)}>
        {onlyCheap ? "Pokaż wszystkie" : "Tylko tanie"}
      </button>
      {error && <p role="alert">Błąd pobierania: {error}</p>}
      {!error && visible.length === 0 && <p>Brak produktów do wyświetlenia.</p>}
      <ul className="grid" style={{ listStyle: "none", padding: 0 }}>
        {visible.map((item) => (
          <li key={item.id} className="row">
            <span>{item.name} — {item.price} zł</span>
            <button type="button" onClick={() => onAdd(item)}>Dodaj do koszyka</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

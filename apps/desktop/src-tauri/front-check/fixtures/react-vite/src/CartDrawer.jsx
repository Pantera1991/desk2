import React from "react";

export default function CartDrawer({ items, paid, onPay, onClose }) {
  return (
    <aside role="dialog" aria-modal="true" className="drawer">
      <h2>Koszyk</h2>
      {paid ? (
        <p data-testid="paid-confirmation">Płatność zatwierdzona (tryb makietowy)!</p>
      ) : (
        <>
          <p>Liczba pozycji: {items.length}</p>
          <button type="button" onClick={onPay}>Zapłać teraz</button>
        </>
      )}
      <div style={{ marginTop: 12 }}>
        <button type="button" onClick={onClose}>Zamknij koszyk</button>
      </div>
    </aside>
  );
}

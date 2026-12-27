import React, { useState, lazy, Suspense } from "react";
import { HomeView } from "./HomeView.jsx";

const CatalogView = lazy(() => import("./CatalogView.jsx"));
const SettingsView = lazy(() => import("./SettingsView.jsx"));
const CartDrawer = lazy(() => import("./CartDrawer.jsx"));
const HelpModal = lazy(() => import("./HelpModal.jsx"));

export function App() {
  const [tab, setTab] = useState("home");
  const [cartOpen, setCartOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [cartItems, setCartItems] = useState([]);
  const [paid, setPaid] = useState(false);

  const addToCart = (item) => {
    setCartItems((prev) => [...prev, item]);
    setPaid(false);
  };

  return (
    <div>
      <header className="nav" role="tablist">
        <button role="tab" aria-selected={tab === "home"} onClick={() => setTab("home")}>Start</button>
        <button role="tab" aria-selected={tab === "catalog"} onClick={() => setTab("catalog")}>Katalog</button>
        <button role="tab" aria-selected={tab === "settings"} onClick={() => setTab("settings")}>Ustawienia</button>
        <button type="button" onClick={() => setCartOpen(true)}>Koszyk ({cartItems.length})</button>
        <button type="button" onClick={() => setHelpOpen(true)}>Pomoc</button>
      </header>

      <main className="page">
        <Suspense fallback={<p>Ładowanie...</p>}>
          {tab === "home" && <HomeView />}
          {tab === "catalog" && <CatalogView onAdd={addToCart} />}
          {tab === "settings" && <SettingsView />}
        </Suspense>
      </main>

      <Suspense fallback={null}>
        {cartOpen && (
          <CartDrawer
            items={cartItems}
            paid={paid}
            onPay={async () => {
              const res = await fetch("https://pay.example.invalid/charge", { method: "POST" });
              if (res.ok) setPaid(true);
            }}
            onClose={() => setCartOpen(false)}
          />
        )}
        {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}
      </Suspense>
    </div>
  );
}

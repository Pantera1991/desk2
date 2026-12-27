import React from "react";

export function HomeView() {
  return (
    <section>
      <h1>Sklep React + Vite</h1>
      <p>Próbny projekt z 7 stanami, podziałem na moduły i celowymi usterkami.</p>
      <div className="grid">
        <div className="row"><span>Szybka wysyłka</span><span>24h</span></div>
        <div className="row"><span>Zwroty</span><span>30 dni</span></div>
      </div>
    </section>
  );
}

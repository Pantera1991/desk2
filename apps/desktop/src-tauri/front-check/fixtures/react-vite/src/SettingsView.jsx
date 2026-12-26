import React, { useState } from "react";

export default function SettingsView() {
  const [showAdvanced, setShowAdvanced] = useState(false);

  return (
    <section>
      <h1>Ustawienia konta</h1>
      {/* Intentional bug: clipped text without ellipsis */}
      <div className="clipped-badge">Bardzo długa etykieta statusu subskrypcji</div>
      <p>Motyw oraz język aplikacji zmieniają się przez warianty silnika.</p>
      <button type="button" onClick={() => setShowAdvanced((v) => !v)}>
        Zaawansowane
      </button>
      {showAdvanced && (
        <div className="wide-table-bug">
          {/* Intentional bug: horizontal overflow on desktop & phone */}
          Tabela zaawansowanej konfiguracji rozciągnięta celowo na 1450px
        </div>
      )}
    </section>
  );
}

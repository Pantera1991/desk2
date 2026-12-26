export default function PricingPage() {
  return (
    <section>
      <h1>Cennik SSR</h1>
      <p>Porównanie pakietów dla zespołów.</p>
      {/* Intentional bug: horizontal overflow */}
      <div className="wide-bug">Rozciągnięty blok porównania 1500px</div>
    </section>
  );
}

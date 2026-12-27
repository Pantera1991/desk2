export const dynamic = "force-dynamic";

export default function HomePage() {
  const highlights = [
    { id: 1, title: "Renderowanie na serwerze (SSR)" },
    { id: 2, title: "Statyczne rozpoznanie tras app/" },
  ];
  return (
    <section>
      <h1>Sklep Next.js SSR</h1>
      <p>Strona główna wyrenderowana po stronie serwera.</p>
      {highlights.map((h) => (
        <div key={h.id} className="card">
          <span>{h.title}</span>
          <span>SSR</span>
        </div>
      ))}
    </section>
  );
}

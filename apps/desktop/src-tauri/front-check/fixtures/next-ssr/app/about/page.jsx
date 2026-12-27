export default function AboutPage() {
  return (
    <section>
      <h1>O nas (SSR)</h1>
      <p>Strona informacyjna z celowym uszkodzonym obrazkiem.</p>
      {/* Intentional bug: broken image */}
      <img src="/missing-ssr-banner.png" alt="Baner zespołu" width={240} height={110} />
    </section>
  );
}

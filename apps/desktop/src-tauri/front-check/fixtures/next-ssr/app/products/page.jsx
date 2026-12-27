import { QuickView } from "./QuickView";

export const dynamic = "force-dynamic";

export default function ProductsPage() {
  const products = [
    { id: 1, name: "Lampka biurkowa LED", price: 149 },
    { id: 2, name: "Podstawka pod laptopa", price: 199 },
    { id: 3, name: "Mata na biurko", price: 89 },
  ];
  return (
    <section>
      <h1>Produkty (SSR)</h1>
      <QuickView products={products} />
    </section>
  );
}

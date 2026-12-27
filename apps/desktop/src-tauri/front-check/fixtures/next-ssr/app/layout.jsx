import "./globals.css";
import Link from "next/link";

export const metadata = {
  title: "Next SSR Demo",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <nav>
            <Link href="/">Start</Link>
            <Link href="/products">Produkty</Link>
            <Link href="/pricing">Cennik</Link>
            <Link href="/about">O nas</Link>
            <Link href="/admin">Admin</Link>
          </nav>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}

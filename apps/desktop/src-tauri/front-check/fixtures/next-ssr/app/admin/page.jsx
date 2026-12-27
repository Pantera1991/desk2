export default function AdminLoginPage() {
  return (
    <section>
      <h1>Logowanie administratora</h1>
      <form>
        <label>
          Hasło:
          <input type="password" placeholder="Hasło" />
        </label>
        <button type="submit">Zaloguj</button>
      </form>
    </section>
  );
}

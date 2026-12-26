const modal = document.getElementById("delete-modal");
const openBtn = document.getElementById("open-delete");
const closeBtn = document.getElementById("close-modal");
const confirmBtn = document.getElementById("confirm-delete");
const statusLine = document.getElementById("status-line");

// Probe external request isolation (must be blocked by CDP Fetch without breaking page).
fetch("https://external.example.invalid/ping").catch(() => {});

if (openBtn && modal) {
  openBtn.addEventListener("click", () => {
    modal.hidden = false;
  });
}
if (closeBtn && modal) {
  closeBtn.addEventListener("click", () => {
    modal.hidden = true;
  });
}
if (confirmBtn && modal) {
  confirmBtn.addEventListener("click", async () => {
    try {
      const res = await fetch("/api/item/1", { method: "DELETE" });
      if (statusLine) statusLine.textContent = res.ok ? "Usunięto w trybie makietowym" : "Błąd usuwania";
    } catch {
      if (statusLine) statusLine.textContent = "Żądanie zablokowane";
    }
    modal.hidden = true;
  });
}

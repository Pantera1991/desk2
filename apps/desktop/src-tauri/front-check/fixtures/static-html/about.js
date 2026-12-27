const btn = document.getElementById("toggle-details");
const panel = document.getElementById("extra-details");
if (btn && panel) {
  btn.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
  });
}

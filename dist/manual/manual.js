function updateTheme() {
  try {
    document.documentElement.dataset.theme =
      localStorage.getItem("coopt.darkMode") === "true" ? "dark" : "light";
  } catch {}
}
updateTheme();
window.addEventListener("storage", updateTheme);
function linkToSection() {
  const link = document.querySelector("[data-language-link]");
  if (link) link.hash = location.hash;
}
linkToSection();
window.addEventListener("hashchange", linkToSection);
const filter = document.querySelector("#filter");
if (filter) {
  filter.parentElement.hidden = false;
  filter.addEventListener("input", () => {
    const value = filter.value.trim().toLocaleLowerCase();
    let matches = 0;
    for (const group of document.querySelectorAll(".catalog section")) {
      const groupMatches = group
        .querySelector("h2")
        .textContent.toLocaleLowerCase()
        .includes(value);
      for (const row of group.querySelectorAll("li")) {
        row.hidden = !(
          groupMatches || row.textContent.toLocaleLowerCase().includes(value)
        );
        if (!row.hidden) matches++;
      }
      group.hidden = !group.querySelector("li:not([hidden])");
    }
    document.querySelector("#no-match").hidden = matches > 0;
  });
}

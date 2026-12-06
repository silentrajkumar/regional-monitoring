(() => {
  if (location.pathname !== "/mock-search.html") return;
  const fixture = document.querySelector('[data-mock-search-fixture="true"]');
  if (!fixture) return;

  const buttons = [...fixture.querySelectorAll("[data-result]")];
  const status = fixture.querySelector("#selection-status");
  const queryInput = fixture.querySelector("#mock-query");
  const queryStatus = fixture.querySelector("#mock-query-status");
  if (!status || buttons.length !== 3) return;

  const selectResult = (number) => {
    buttons.forEach((button) => {
      const selected = Number(button.dataset.result) === number;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    status.textContent = `Local simulation: result ${number} selected. No page was opened.`;
  };

  buttons.forEach((button) => {
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => selectResult(Number(button.dataset.result)));
  });

  fixture.querySelector("#select-third")?.addEventListener("click", () => {
    const thirdResult = fixture.querySelector('[data-result="3"]');
    if (thirdResult) thirdResult.click();
  });

  fixture.querySelector("#reset-selection")?.addEventListener("click", () => {
    buttons.forEach((button) => {
      button.classList.remove("selected");
      button.setAttribute("aria-pressed", "false");
    });
    status.textContent = "No result selected.";
  });

  fixture.querySelector("#mock-search-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = queryInput?.value.trim();
    if (queryStatus) queryStatus.textContent = query ? `Showing 3 local sample results for “${query}”` : "Showing 3 local sample results";
    buttons.forEach((button) => {
      button.classList.remove("selected");
      button.setAttribute("aria-pressed", "false");
    });
    status.textContent = "No result selected.";
  });
})();

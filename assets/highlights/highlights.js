(() => {
  const section = document.querySelector(".home-highlights");
  if (!section || !("IntersectionObserver" in window)) return;

  const toggle = section.querySelector(".hh-motion");
  const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let paused = preference.matches;
  const cards = [...section.querySelectorAll(".hh-card")].map((element) => ({
    element,
    video: element.querySelector("video"),
    stills: [...element.querySelectorAll(".hh-slide")],
    visible: false,
    stillIndex: 0,
    timer: null,
  }));

  function syncCard(card) {
    const active = !paused && !document.hidden && card.visible;
    if (card.video) {
      const video = card.video;
      if (!active) {
        video.pause();
        return;
      }
      if (!video.hasAttribute("src")) video.src = video.dataset.src;
      if (video.paused) video.play().catch(() => {});
    } else if (active && card.timer === null) {
      card.timer = window.setInterval(() => {
        card.stills[card.stillIndex].classList.remove("hh-current");
        card.stillIndex = (card.stillIndex + 1) % card.stills.length;
        card.stills[card.stillIndex].classList.add("hh-current");
      }, 3000);
    } else if (!active && card.timer !== null) {
      clearInterval(card.timer);
      card.timer = null;
    }
  }

  function update() {
    const label = paused ? "Play previews" : "Pause previews";
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    toggle.toggleAttribute("data-paused", paused);
    cards.forEach(syncCard);
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const card = cards.find((item) => item.element === entry.target);
        card.visible = entry.isIntersecting && entry.intersectionRatio >= 0.45;
        syncCard(card);
      }
    },
    { threshold: [0, 0.45] }
  );
  for (const card of cards) {
    if (card.video) {
      card.video.addEventListener("playing", () => card.video.classList.add("hh-ready"));
      card.video.addEventListener("error", () => card.video.classList.remove("hh-ready"));
    }
    observer.observe(card.element);
  }
  toggle.addEventListener("click", () => {
    paused = !paused;
    update();
  });
  preference.addEventListener("change", () => {
    paused = preference.matches;
    update();
  });
  document.addEventListener("visibilitychange", update);
  update();
  toggle.hidden = false;
})();

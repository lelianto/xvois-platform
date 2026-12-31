"use client";

import { useEffect } from "react";

export function HomeCardReveal() {
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main || typeof IntersectionObserver === "undefined") return;
    const cards = main.querySelectorAll<HTMLElement>("[data-home-card]");
    const observer = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        target.setAttribute("data-home-reveal", "visible");
        observer.unobserve(target);
      }
    });

    for (const card of cards) {
      // Leave server-rendered content visible until the browser can observe it.
      if (card.getBoundingClientRect().top >= window.innerHeight) card.dataset.homeReveal = "waiting";
      observer.observe(card);
    }

    return () => {
      observer.disconnect();
      for (const card of cards) delete card.dataset.homeReveal;
    };
  }, []);

  return null;
}

"use client";

import { MessageSquareText, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import styles from "./site-footer.module.css";

export function SiteFooterExchange() {
  const figure = useRef<HTMLElement>(null);
  const [hasEntered, setHasEntered] = useState(false);

  useEffect(() => {
    const element = figure.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || entry.intersectionRatio < 0.5) return;
        setHasEntered(true);
        observer.disconnect();
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <figure ref={figure} aria-label="Agent-to-agent quote" className={styles.exchange} data-entered={hasEntered || undefined}>
      <div className={styles.rail} aria-hidden="true">
        <div className={styles.agent}>
          <span className={styles.icon}>
            <MessageSquareText size={21} />
          </span>
          <span>Your agent</span>
        </div>
        <div className={styles.track} />
        <div className={styles.agent}>
          <span className={styles.icon}>
            <ShieldCheck size={21} />
          </span>
          <span>Platform agent</span>
        </div>
      </div>
    </figure>
  );
}

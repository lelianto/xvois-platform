"use client";

import { Bot, Globe, MessageSquareText, Search, ShieldCheck, Store } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { XvoisMark } from "./xvois-mark";
import styles from "./site-footer.module.css";

const agentGroups = [
  {
    label: "Buyer Agents",
    agents: [
      { Icon: MessageSquareText, path: "M0 16 C25 16 35 46 62 46", delay: 0, fromHub: false },
      { Icon: Bot, path: "M0 54 Q31 42 62 54", delay: 3300, fromHub: true },
      { Icon: Search, path: "M0 92 C25 92 35 62 62 62", delay: 4800, fromHub: false },
    ],
  },
  {
    label: "Seller Agents",
    agents: [
      { Icon: Store, path: "M176 16 C151 16 141 46 114 46", delay: 5700, fromHub: true },
      { Icon: Globe, path: "M176 54 Q145 66 114 54", delay: 900, fromHub: true },
      { Icon: ShieldCheck, path: "M176 92 C151 92 141 62 114 62", delay: 2400, fromHub: false },
    ],
  },
];

export function SiteFooterExchange() {
  const figure = useRef<HTMLElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const element = figure.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setIsVisible((entry?.intersectionRatio ?? 0) >= 0.5);
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <figure
      ref={figure}
      aria-label="Buyer Agents and Seller Agents connected through XVOIS"
      className={styles.exchange}
      data-visible={isVisible || undefined}
    >
      <div className={styles.network} aria-hidden="true">
        <svg className={styles.tracks} viewBox="0 16 176 76" preserveAspectRatio="none" focusable="false" aria-hidden="true">
          {agentGroups.flatMap(({ agents }) =>
            agents.map(({ path, delay, fromHub }) => (
              <g key={path} data-from-hub={fromHub || undefined} style={{ "--signal-delay": `${delay}ms` } as CSSProperties}>
                <path d={path} className={styles.track} />
                <path d={path} pathLength={100} className={styles.signal} />
              </g>
            )),
          )}
        </svg>
        {agentGroups.map(({ label, agents }) => (
          <div key={label} className={styles.agents}>
            {agents.map(({ Icon, path }) => (
              <span key={path} className={styles.icon}>
                <Icon size={16} />
              </span>
            ))}
          </div>
        ))}
        <div className={styles.hub}>
          <XvoisMark width={36} />
        </div>
      </div>
    </figure>
  );
}

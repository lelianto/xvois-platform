import Link from "next/link";
import { PageContainer } from "@/components/page-container";
import { XvoisLogo } from "@/components/xvois-mark";
import { FOOTER_NAV, visibleNav } from "@/lib/site-nav";
import { SiteFooterExchange } from "./site-footer-exchange";
import styles from "./site-footer.module.css";

export function SiteFooter({ hidden = [] }: { hidden?: readonly string[] }) {
  return (
    <footer className={styles.footer}>
      <PageContainer>
        <div className={styles.navigation}>
          <div className={styles.intro}>
            <Link href="/" aria-label="XVOIS home">
              <XvoisLogo />
            </Link>
          </div>
          {FOOTER_NAV.map(({ title, items }) => (
            <nav key={title} aria-label={title}>
              <h2>{title}</h2>
              <ul>
                {visibleNav(items, hidden).map((item) => {
                  const Anchor = item.fullLoad ? "a" : Link;
                  return (
                    <li key={item.href}>
                      <Anchor href={item.href} className={styles.link}>
                        {item.label}
                      </Anchor>
                    </li>
                  );
                })}
              </ul>
            </nav>
          ))}
        </div>
        <div className={styles.legal}>
          <span>© {new Date().getUTCFullYear()} XVOIS</span>
        </div>
        <div className={styles.signoff}>
          <div className={styles.wordmarkFrame}>
            <p className={styles.wordmark} aria-hidden="true" data-testid="footer-wordmark">
              <span>x</span>vois
            </p>
          </div>
          <SiteFooterExchange />
        </div>
      </PageContainer>
    </footer>
  );
}

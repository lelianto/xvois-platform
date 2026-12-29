"use client";

import type { SiteDetails } from "@xvois/onboarding/contract";
import type { DomainVerificationMethod } from "@xvois/trust";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CallProblem, Problem } from "@/components/sites/parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { CopyField } from "@/components/ui/copy-field";
import { Fold } from "@/components/ui/fold";
import { Notice } from "@/components/ui/notice";
import { SitesError, sitePath } from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";

interface Help {
  title: string;
  todo: (site: SiteDetails) => ReactNode;
}

/** One entry for each problem code of `domain-proof.ts` and `site-claims.ts`: what was found, and what to do now. */
export const PROOF_HELP: Record<string, Help> = {
  TAG_NOT_FOUND: {
    title: "The line is not on your home page yet",
    todo: ({ claim }) =>
      `Check that you saved and published your website, and that the line is on the home page, ${claim.tag.page}. If your website keeps a copy of its pages, empty that cache. A tag manager does not work here.`,
  },
  TAG_WRONG_VALUE: {
    title: "The line has a different value",
    todo: () => "Your home page has a line like this one, but not the same. Copy the line below again and add it.",
  },
  TAG_OUTSIDE_HEAD: {
    title: "The line is in the wrong place",
    todo: () =>
      "It is on your home page, but not in the head. Put it right after <head>. The part that visitors see does not count, because other people can sometimes write there.",
  },
  PAGE_REDIRECTED: {
    title: "Your home page sends visitors to another website",
    todo: ({ claim }) => `The line must be on ${claim.tag.page} itself. If you cannot change that, use a DNS record.`,
  },
  DNS_NOT_FOUND: {
    title: "The record is not visible yet",
    todo: ({ claim }) =>
      `A DNS change often shows within minutes, but it can take some hours. Check that you saved a TXT record named ${claim.dns.shortName}. If you did, wait and check again. You can close this page meanwhile.`,
  },
  DNS_WRONG_NAME: {
    title: "The record has the wrong name",
    todo: ({ claim }) =>
      `The value is right, but the record is in another place. Most DNS panels add your domain by themselves, so type only ${claim.dns.shortName} as the name. The full name must be ${claim.dns.name}.`,
  },
  DNS_WRONG_VALUE: {
    title: "The record has a different value",
    todo: () => "There is a record with the right name. Copy the value below again and replace the whole old value with it.",
  },
  DNS_NOT_EVERYWHERE: {
    title: "The record is on its way",
    todo: () => "One DNS service sees it and another does not yet. You have nothing to change. Check again in a few minutes.",
  },
  DNS_UNAVAILABLE: {
    title: "The DNS of your domain gave no clear answer",
    todo: () =>
      "This is often a short outage. Check again in a few minutes. If it stays, ask your domain provider whether DNSSEC is set up correctly.",
  },
  FILE_NOT_FOUND: {
    title: "There is no file at that address",
    todo: ({ claim }) =>
      `Open ${claim.file.url} in your browser. You should see one line of text. Check the folder .well-known and the file name.`,
  },
  FILE_REDIRECTED: {
    title: "The address sends visitors somewhere else",
    todo: ({ claim }) =>
      `The file must open at exactly ${claim.file.url}, without moving to another address. If you cannot change that, use a DNS record.`,
  },
  FILE_WRONG_CONTENT: {
    title: "The file has a different text",
    todo: () =>
      "Copy the text below again and put it on a line of its own. If you see a normal page of your website at that address, the file is not there yet.",
  },
  SITE_UNAVAILABLE: {
    title: "Your website gave no usable answer",
    todo: ({ claim }) => `Check that ${claim.host} opens with https:// and without a warning. Then check again, or use a DNS record.`,
  },
  NOT_VERIFIED: {
    title: "The proof of your domain is missing",
    todo: () => "Put it back as shown below. XVOIS finds it by itself.",
  },
  TOKEN_EXPIRED: {
    title: "The old value ran out",
    todo: () => "Below is a new value. Replace the old one with it, then check again.",
  },
};

export function ProofProblem({ error, site }: { error: unknown; site: SiteDetails }) {
  const help = error instanceof SitesError && error.problem ? PROOF_HELP[error.problem] : undefined;
  if (help) return <Problem title={help.title}>{help.todo(site)}</Problem>;
  return <CallProblem error={error} next={sitePath(site.domain)} title="The domain is not proven yet" />;
}

/** Seconds between two looks: often at first, then less, for about half an hour in which the page is really open. */
const WAITS = [2, ...Array(8).fill(15), ...Array(16).fill(30), ...Array(20).fill(60)].map((seconds: number) => seconds * 1_000);
const MIN_WAIT = 5_000;

export type LookResult = { problem?: string } | "stop";

/** Looks for the proof while the page is open and visible, and at once when the person comes back to it. */
function useLooking(method: DomainVerificationMethod, look: (method: DomainVerificationMethod) => Promise<LookResult>) {
  const latest = useRef(look);
  latest.current = look;
  const [state, setState] = useState<{ looking: boolean; problem?: string }>({ looking: true });

  useEffect(() => {
    let timer: number | undefined;
    let tries = 0;
    let last = 0;
    let running = false;
    let over = false;
    setState({ looking: true });

    const plan = () => {
      window.clearTimeout(timer);
      if (over || running || document.hidden) return;
      const wait = WAITS[tries];
      if (wait === undefined) setState((now) => ({ ...now, looking: false }));
      else timer = window.setTimeout(go, wait);
    };
    const go = async () => {
      running = true;
      tries += 1;
      last = Date.now();
      const result = await latest.current(method);
      running = false;
      if (over) return;
      if (result === "stop") {
        over = true;
        setState({ looking: false });
        return;
      }
      setState({ looking: true, ...(result.problem ? { problem: result.problem } : {}) });
      plan();
    };
    const onVisible = () => {
      window.clearTimeout(timer);
      if (over || running || document.hidden) return;
      // Somebody who comes back has often just put it in place.
      if (tries < WAITS.length && Date.now() - last >= MIN_WAIT) void go();
      else plan();
    };
    plan();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      over = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [method]);
  return state;
}

/** Nothing is wrong when these are found: the owner is still busy, or the change is on its way. */
const JUST_WAIT = new Set(["TAG_NOT_FOUND", "DNS_NOT_FOUND", "DNS_NOT_EVERYWHERE", "FILE_NOT_FOUND"]);

const METHODS = [
  { value: "html-meta", label: "One line on the website" },
  { value: "dns-txt", label: "DNS record" },
  { value: "well-known", label: "File on the website" },
] as const;

const NOUN: Record<DomainVerificationMethod, string> = { "html-meta": "line", "dns-txt": "record", "well-known": "file" };

/** Shows what to put where, and looks for it by itself. Used for the first proof and when a proof is gone. */
export function ProofStep({
  site,
  busy,
  error,
  onCheck,
  onLook,
}: {
  site: SiteDetails;
  busy: boolean;
  error: unknown;
  onCheck: (method: DomainVerificationMethod) => void;
  /** A quiet check. It never rejects. */
  onLook: (method: DomainVerificationMethod) => Promise<LookResult>;
}) {
  const [method, setMethod] = useState<DomainVerificationMethod>(site.ownership?.method ?? "html-meta");
  const { looking, problem } = useLooking(method, onLook);
  const hint = !error && problem && !JUST_WAIT.has(problem) ? PROOF_HELP[problem] : undefined;
  const { dns, file, tag, expiresAt, host } = site.claim;

  return (
    <div className="space-y-6">
      {error ? <ProofProblem error={error} site={site} /> : null}
      <Choices
        legend="How do you want to prove it?"
        name="proof-method"
        value={method}
        options={METHODS}
        disabled={busy}
        onChange={setMethod}
      />

      {method === "html-meta" ? (
        <>
          <ol className="list-decimal space-y-1 pl-6">
            <li>Copy the line.</li>
            <li>
              Paste it into the head of your home page, <span className="break-all">{tag.page}</span>, right after{" "}
              <code className="font-mono text-note">&lt;head&gt;</code>.
            </li>
            <li>Publish your website and come back here.</li>
          </ol>
          <CopyField
            label="Your line"
            value={tag.line}
            help="It is plain text, not a script. It changes nothing on your website and holds no secret."
          />
          <Fold summary="Where is the head of my website?">
            <ul className="mt-1 list-disc space-y-1 pl-12 text-muted">
              <li>WordPress: a plugin that adds code to the header.</li>
              <li>Shopify: Edit code, then theme.liquid.</li>
              <li>Squarespace: Code injection, then Header.</li>
              <li>Webflow: Site settings, Custom code, then Head code.</li>
              <li>Somebody else built it: send them the line. It is safe to share.</li>
            </ul>
          </Fold>
        </>
      ) : method === "dns-txt" ? (
        <>
          <p className="text-muted">
            Open the DNS settings where you bought or manage your domain. Add a new record of the type <span className="text-ink">TXT</span>{" "}
            with this name and value. It does not change your website or your email.
          </p>
          <CopyField label="Name" value={dns.shortName} help="Most DNS panels add your domain to it by themselves." />
          <CopyField label="Full name" value={dns.name} help="Only if your panel asks for the complete name." />
          <CopyField label="Value" value={dns.value} />
        </>
      ) : (
        <>
          <p className="text-muted">
            Put a small text file on your website, at exactly this address. It proves <span className="break-all text-ink">{host}</span>{" "}
            only.
          </p>
          <CopyField label="Address of the file" value={file.url} />
          <CopyField label="Text in the file" value={file.content} help="One line, nothing else." />
          <a
            href={`data:text/plain;charset=utf-8,${encodeURIComponent(`${file.content}\n`)}`}
            download={file.url.split("/").pop()}
            className={buttonVariants({ variant: "secondary" })}
          >
            Download the file
          </a>
        </>
      )}

      <div>
        <div role="status" className="mb-4">
          {hint ? (
            <Notice tone="attention">
              <p className="font-medium">{hint.title}</p>
              <p>{hint.todo(site)}</p>
            </Notice>
          ) : (
            <p>
              {looking
                ? `XVOIS looks for your ${NOUN[method]} by itself while this page is open.`
                : "XVOIS stopped looking by itself. Press “Check now” when it is in place."}
            </p>
          )}
        </div>
        <Button aria-disabled={busy} onClick={busy ? undefined : () => onCheck(method)}>
          {busy ? "Checking" : "Check now"}
        </Button>
        <p className="mt-3 text-note text-muted">
          {method === "dns-txt" ? "DNS can take time. You can close this page and come back later. " : ""}
          {expiresAt ? `This value works until ${formatDate(expiresAt)}. ` : ""}
          Leave the {NOUN[method]} in place afterwards. XVOIS checks it every day, and without it your agent stops.
        </p>
        <p className="mt-1 text-note text-muted">
          Use only what this page shows you. With a value from somebody else, your website would belong to their account here.
        </p>
      </div>
    </div>
  );
}

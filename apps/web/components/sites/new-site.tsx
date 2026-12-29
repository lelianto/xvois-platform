"use client";

import type { Preview, PreviewPriceEvidence } from "@xvois/onboarding/contract";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { FlowPage } from "@/components/flow-page";
import { Section, Stage } from "@/components/page-container";
import { AskBox } from "@/components/sites/ask-box";
import { TAX_TEXT } from "@/components/sites/content";
import { messageOf, Problem, SourceLink } from "@/components/sites/parts";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { previewPath, rememberPending, takePending } from "@/lib/pending-site";
import { formatMoney } from "@/lib/quote-check";
import {
  askPreview,
  createPreview,
  createSite,
  getPreview,
  plainText,
  readAddress,
  signInPath,
  sitePath,
  SitesError,
} from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";

const READ_ERRORS: Record<string, string> = {
  INVALID_URL: "This is not an address that XVOIS can read. Use the public address of a website, for example yourshop.com.",
  BLOCKED_URL: "This address is not public, so XVOIS cannot read it. Use the address that visitors use.",
  BLOCKED_BY_ROBOTS: "This website asks programs not to read it (in its robots.txt file). Allow XVOIS there, then try again.",
  BLOCKED_BY_WEBSITE:
    "This website refuses programs that read it. Ask whoever runs it to let the program “XVOIS-Compiler” in, then try again.",
  FETCH_FAILED: "The website could not be opened. Check the address, and check that the website works in your browser.",
  FETCH_TIMEOUT: "The website took too long to answer. Try again in a few minutes.",
  TOO_MANY_REDIRECTS: "The website keeps sending visitors to another address. Try the address you end up at.",
};

export const readProblem = (error: unknown) => (error instanceof SitesError && READ_ERRORS[error.code]) || messageOf(error);

const CAN_START_MANUALLY = new Set(["BLOCKED_BY_ROBOTS", "BLOCKED_BY_WEBSITE", "FETCH_FAILED", "FETCH_TIMEOUT"]);

/** Says only what is known: which website is read and for how long. The server does not report single pages. */
function Progress({ host, onCancel }: { host: string; onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.round((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <Stage className="mx-auto mt-8 max-w-bar">
      <div className="rounded-panel bg-surface p-4 shadow-panel sm:p-6">
        <h2 ref={heading} tabIndex={-1} className="text-heading break-words outline-none">
          Reading {host}
        </h2>
        <p className="mt-2 text-muted">
          XVOIS opens the public pages one after another and looks for prices. This can take up to a minute.
        </p>
        <p aria-hidden="true" className="mt-4 text-muted tabular-nums">
          {seconds} {seconds === 1 ? "second" : "seconds"} so far
        </p>
        <p role="status" className={seconds >= 60 ? "mt-2" : "sr-only"}>
          {seconds >= 60 ? "This takes longer than usual. You can keep waiting or stop." : seconds >= 20 ? "Still reading." : ""}
        </p>
        <Button variant="secondary" className="mt-6" onClick={onCancel}>
          Stop
        </Button>
      </div>
    </Stage>
  );
}

export function NewSite({ previewId }: { previewId?: string }) {
  const router = useRouter();
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  const [reading, setReading] = useState<{ host: string; manual?: true } | null>(null);
  const [loading, setLoading] = useState(Boolean(previewId));
  const [problem, setProblem] = useState<string | null>(null);
  const [canStartManually, setCanStartManually] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const found = useRef<HTMLHeadingElement>(null);
  const [focusResult, setFocusResult] = useState(0);

  const create = useCallback(
    async (id: string, afterSignIn = false) => {
      setCreating(true);
      setCreateError(null);
      try {
        const site = await createSite(id);
        router.push(sitePath(site.domain));
      } catch (error) {
        if (error instanceof SitesError && error.code === "UNAUTHENTICATED" && !afterSignIn) {
          rememberPending(id);
          router.push(signInPath(previewPath(id)));
          return;
        }
        setCreateError(messageOf(error));
        setCreating(false);
      }
    },
    [router],
  );

  useEffect(() => {
    if (!previewId) return;
    const controller = new AbortController();
    getPreview(previewId, controller.signal).then(
      (saved) => {
        setPreview(saved);
        setLoading(false);
        if (takePending(previewId)) void create(previewId, true);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setProblem(
          error instanceof SitesError && error.code === "NOT_FOUND"
            ? "This preview is not kept any more. Enter the address to read the website again."
            : messageOf(error),
        );
      },
    );
    return () => controller.abort();
  }, [previewId, create]);

  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => {
    if (focusResult > 0) found.current?.focus();
  }, [focusResult]);

  async function startPreview(manual?: true) {
    const result = readAddress(address);
    if ("error" in result) {
      setAddressError(result.error);
      field.current?.focus();
      return;
    }
    const controller = new AbortController();
    stop.current = controller;
    setProblem(null);
    setReading({ host: new URL(result.url).hostname, ...(manual ? { manual } : {}) });
    try {
      const next = await createPreview(result.url, controller.signal, manual);
      setCanStartManually(false);
      setPreview(next);
      // The address keeps the preview, so a reload or signing in does not read the website again.
      window.history.replaceState(null, "", previewPath(next.id));
      setFocusResult((count) => count + 1);
    } catch (error) {
      if (!controller.signal.aborted) {
        setProblem(readProblem(error));
        setCanStartManually(error instanceof SitesError && CAN_START_MANUALLY.has(error.code));
      }
    }
    setReading(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void startPreview();
  }

  function restart() {
    setPreview(null);
    setCreateError(null);
    setAddress("");
    window.history.replaceState(null, "", "/sites/new");
    window.requestAnimationFrame(() => field.current?.focus());
  }

  if (preview) {
    return (
      <PreviewView
        preview={preview}
        heading={found}
        creating={creating}
        createError={createError}
        onCreate={() => void create(preview.id)}
        onRestart={restart}
      />
    );
  }

  return (
    <FlowPage
      step={loading ? 1 : 0}
      title="Make an agent from your website"
      lead="Enter your address and see the agent first. You do not need an account to look."
    >
      {loading ? (
        <p role="status" className="mt-8 text-center text-muted">
          Loading your preview...
        </p>
      ) : reading?.manual ? (
        <p role="status" className="mt-8 text-center text-muted">
          Starting your draft...
        </p>
      ) : reading ? (
        <Progress host={reading.host} onCancel={() => stop.current?.abort()} />
      ) : (
        <form noValidate onSubmit={submit} className="mx-auto mt-8 max-w-measure space-y-4">
          {problem ? <Problem>{problem}</Problem> : null}
          <Field
            ref={field}
            id="website-address"
            label="Website address"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="yourshop.com"
            value={address}
            error={addressError}
            help="XVOIS reads public pages only. Nothing goes live until you say so."
            onChange={(event) => {
              setAddress(event.target.value);
              setAddressError(null);
              setProblem(null);
              setCanStartManually(false);
            }}
            action={<Button type="submit">Show my agent</Button>}
          />
          {canStartManually && (
            <Button variant="secondary" onClick={() => void startPreview(true)}>
              Start without reading
            </Button>
          )}
        </form>
      )}
    </FlowPage>
  );
}

function PreviewView(props: {
  preview: Preview;
  heading: RefObject<HTMLHeadingElement | null>;
  creating: boolean;
  createError: string | null;
  onCreate: () => void;
  onRestart: () => void;
}) {
  const { preview, creating } = props;
  const { pages, offers, skipped, pricingEvidence = [] } = preview;
  const empty = pages.length + offers.length === 0;
  const count = (amount: number, one: string, many: string) => `${amount} ${amount === 1 ? one : many}`;
  const first = offers[0]?.title;

  return (
    <FlowPage
      step={1}
      title="Your agent, before it is live"
      lead={
        <>
          This is a preview for <span className="break-words">{preview.domain}</span>. It is not public, and it is kept until{" "}
          {formatDate(preview.expiresAt)}.
        </>
      }
    >
      <Stage className="mx-auto mt-8 max-w-bar sm:mt-12">
        <div className="rounded-panel bg-surface p-4 shadow-panel sm:p-6">
          <h2 ref={props.heading} tabIndex={-1} className="text-heading break-words outline-none">
            {plainText(preview.name)}
          </h2>
          {empty ? (
            <p className="mt-2">
              {preview.manual
                ? "This preview has no pages or prices from your website."
                : "XVOIS found no text on this website that an agent could use. This happens when pages only fill in with scripts, or when they need a sign-in."}{" "}
              You can still go on and write facts and prices yourself.
            </p>
          ) : (
            <>
              <p className="mt-2 text-muted">
                Found {count(pages.length, "page", "pages")} and {count(offers.length, "price", "prices")}. Ask something your customers
                ask.
              </p>
              <div className="mt-6">
                <AskBox
                  variant="secondary"
                  ask={(question) => askPreview(preview.id, question)}
                  examples={[first ? `How much is ${plainText(first)}?` : "What do you offer?"]}
                />
              </div>
            </>
          )}
        </div>
      </Stage>

      <div className="mx-auto mt-8 max-w-bar">
        {props.createError ? (
          <div className="mb-4">
            <Problem title="The agent was not saved">
              {props.createError}{" "}
              <Link href="/sites" className="underline underline-offset-4">
                See your agents
              </Link>
            </Problem>
          </div>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button aria-disabled={creating} onClick={creating ? undefined : props.onCreate}>
            {creating ? "Saving your agent" : "Make this agent yours"}
          </Button>
          <Button variant="secondary" onClick={props.onRestart}>
            Try another website
          </Button>
        </div>
        <p className="mt-3 text-note text-muted">
          Next you sign in, prove that the domain is yours, and choose what the agent may say. It is not live before that.
        </p>
      </div>

      {offers.length > 0 || pages.length > 0 ? (
        <Section
          id="prices-title"
          title="Prices it found"
          description="Each price comes with the text it was read from. You check them later, one by one."
        >
          {offers.length > 0 ? (
            <ul className="divide-y border-y">
              {offers.map((offer) => (
                <li key={offer.id} className="py-4">
                  <p className="flex flex-wrap justify-between gap-x-4 font-medium">
                    <span className="min-w-0 break-words">{plainText(offer.title)}</span>
                    <span>{offer.price}</span>
                  </p>
                  <p className="mt-1 text-note text-muted">{TAX_TEXT[offer.tax]}</p>
                  <blockquote className="mt-2 break-words text-muted">&ldquo;{plainText(offer.quote)}&rdquo;</blockquote>
                  <p className="mt-1 text-note text-muted">
                    <SourceLink url={offer.sourceUrl} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">
              XVOIS found no price that it could read clearly. You can add your prices yourself in the next steps.
            </p>
          )}
        </Section>
      ) : null}

      {pricingEvidence.length > 0 && (
        <Section
          id="pricing-evidence-title"
          title="Pricing evidence"
          description="These public observations show the conditions attached to a price. Check them before adding a price to your agent."
        >
          <ul className="divide-y border-y">
            {pricingEvidence.map((item) => (
              <PricingEvidenceRow key={JSON.stringify(item)} item={item} />
            ))}
          </ul>
        </Section>
      )}

      {pages.length > 0 ? (
        <Section id="pages-title" title="Pages it read" description="The agent answers from these texts and names the page.">
          <ul className="divide-y border-y">
            {pages.map((page) => (
              <li key={page.url} className="py-4">
                <p className="font-medium break-words">{plainText(page.title) || page.url}</p>
                <p className="mt-1 break-words text-muted">{plainText(page.excerpt)}</p>
                <p className="mt-1 text-note text-muted">
                  <SourceLink url={page.url} />
                </p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {skipped.length > 0 ? (
        <Section id="skipped-title" title="What it could not read" description="The agent knows nothing about these pages.">
          <ul className="divide-y border-y">
            {skipped.map((page) => (
              <li key={page.url} className="py-4">
                <p className="break-words">{plainText(page.reason)}</p>
                <p className="mt-1 text-note text-muted">
                  <SourceLink url={page.url} />
                </p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </FlowPage>
  );
}

const PRICE_REVIEW_TEXT = {
  annual_billing: "The page indicates annual billing. Confirm the total charge and commitment before using this price.",
  price_unavailable: "XVOIS could not confirm a price on the public pricing page.",
  browser_unconfirmed: "XVOIS could not confirm an updated price for this volume in the browser.",
  page_unavailable: "XVOIS could not read the public pricing page.",
} as const;

function PricingEvidenceRow({ item }: { item: PreviewPriceEvidence }) {
  return (
    <li className="space-y-1 py-4">
      {item.plan && <p className="font-medium break-words">{plainText(item.plan)}</p>}
      {item.quantityLabel ? (
        <p>{plainText(item.quantityLabel)}</p>
      ) : item.quantity !== undefined ? (
        <p>{item.quantity.toLocaleString("en-US")} contacts</p>
      ) : null}
      {item.status === "observed" ? (
        <>
          <p className="font-medium">{formatMoney(item.price)} per month</p>
          {item.terms && <p className="break-words text-muted">{plainText(item.terms)}</p>}
        </>
      ) : (
        <p>{PRICE_REVIEW_TEXT[item.reason]}</p>
      )}
      {item.evidence && <blockquote className="break-words text-muted">{plainText(item.evidence)}</blockquote>}
      <p className="text-note text-muted">
        <SourceLink url={item.sourceUrl} /> <span aria-hidden="true">·</span>{" "}
        <time dateTime={item.observedAt}>{formatDate(item.observedAt)}</time>
      </p>
    </li>
  );
}

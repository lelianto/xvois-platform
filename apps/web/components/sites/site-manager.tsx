"use client";

import type { ContentPart, SiteDetails, SiteState } from "@xvois/onboarding/contract";
import type { DomainVerificationMethod } from "@xvois/trust";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AppShell, Block } from "@/components/app-shell";
import { FlowPage } from "@/components/flow-page";
import { AskBox } from "@/components/sites/ask-box";
import { compareParts, type ContentChanges, hasChanges, itemsToCheck, joinChanges, NO_CHANGES } from "@/components/sites/content";
import { ContentForm } from "@/components/sites/content-form";
import { Dashboard, type Tab, TabLink, useTab } from "@/components/sites/dashboard";
import { LinkPreview } from "@/components/sites/link-preview";
import { CallProblem, messageOf, Problem, StateBadge } from "@/components/sites/parts";
import { type LookResult, PROOF_HELP, ProofProblem, ProofStep } from "@/components/sites/proof-step";
import { SiteDeals, useDeals, waitingDeals } from "@/components/sites/site-deals";
import { hasTask, Overview, Waiting } from "@/components/sites/site-overview";
import { SiteResults, useResults } from "@/components/sites/site-results";
import { SiteUpdates } from "@/components/sites/site-updates";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import {
  approveContent,
  checkAgentCard,
  askSite,
  getSite,
  lastState,
  lookForProof,
  pauseSite,
  publishSite,
  refreshSite,
  removeSite,
  setAutomaticUpdates,
  signInPath,
  sitePath,
  SitesError,
  verifySite,
} from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";

export type StepUp = <T>(action: () => Promise<T>) => Promise<{ done: true; value: T } | { done: false }>;

type Job = "verify" | "golive" | "save" | "publish" | "pause" | "refresh" | "updates" | "remove";
type Place = "proof" | "content" | ContentPart | "main" | "updates" | "remove";

const UNCHANGED: Record<ContentPart, ContentChanges> = { prices: NO_CHANGES, pages: NO_CHANGES };
const PART_NAME: Record<ContentPart, string> = { prices: "Prices", pages: "Pages & facts" };

/** The first menu says how the agent is doing instead, see `steps`. */
const PAGE_OF: Record<Exclude<Tab, "overview">, { title: string; text: string }> = {
  deals: { title: "Deals", text: "What buyers asked for, and what your agent may give without asking you." },
  prices: { title: "Prices", text: "The prices that your agent may quote, with tax and where people buy." },
  pages: { title: "Pages & facts", text: "The agent speaks only from what you tick or add here. The rest of your website stays out." },
  results: { title: "Results", text: "What your agent did in the last 30 days." },
  share: { title: "Share", text: "Where people and other agents find your agent." },
  settings: { title: "Settings", text: "The proof of your domain, and whether your agent answers." },
};

const isCode = (error: unknown, code: string) => error instanceof SitesError && error.code === code;
/** Statements stay in the list after their approval ended, so only the date says whether something is approved now. */
const isApproved = (site: SiteDetails) => site.approvedUntil !== undefined;
const isProofGone = ({ ownership }: SiteDetails) => ownership !== undefined && ownership.status !== "verified";

/** One owner's site: always the one next step, or the menu of the running agent. */
export function SiteManager({
  domain,
  deals: dealsOn = false,
  stepUp,
}: {
  domain: string;
  /** True when buyers can ask for deals on this server. */
  deals?: boolean;
  /**
   * Runs an action, and when the server answers `STEP_UP_REQUIRED`, asks who the person is and runs it again. This is `run`
   * of `useStepUp()`. Without it, the page asks the person to sign in again.
   */
  stepUp?: StepUp;
}) {
  const router = useRouter();
  const [site, setSite] = useState<SiteDetails | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [failure, setFailure] = useState<{ place: Place; error: unknown } | null>(null);
  const [status, setStatus] = useState("");
  const [changes, setChanges] = useState(UNCHANGED);
  const [conflict, setConflict] = useState<Place | null>(null);
  const [editing, setEditing] = useState(false);
  /** The owner came from the notice, so the form shows where to look and what to press. */
  const [guided, setGuided] = useState<{ part: ContentPart; times: number } | null>(null);
  /** A new number gives a form that starts from what is saved. */
  const [formOf, setFormOf] = useState<Record<ContentPart, number>>({ prices: 0, pages: 0 });
  const [asked, goTo] = useTab(domain);
  const tab = asked === "deals" && !dealsOn ? "overview" : asked;
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<string | null>(null);
  const here = sitePath(domain);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoadError(null);
      try {
        setSite(await getSite(domain, signal));
      } catch (error) {
        if (signal?.aborted) return;
        if (isCode(error, "UNAUTHENTICATED")) router.replace(signInPath(here));
        else setLoadError(error);
      }
    },
    [domain, here, router],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const view = !site
    ? null
    : site.state === "unverified" || (isProofGone(site) && (site.state === "held" || site.state === "draft"))
      ? "proof"
      : editing || (site.state === "draft" && !isApproved(site))
        ? "content"
        : site.state === "draft"
          ? "try"
          : site.state;

  const isSetup = (state?: SiteState) => state === "unverified" || state === "draft";
  const settingUp = isSetup(site?.state);
  /** The menu is there from the first time that the agent went live. Before that, there is always one next step. */
  const running = site !== null && !settingUp;
  const results = useResults(domain, running);
  const deals = useDeals(domain, running && dealsOn);

  const toItem =
    site !== null &&
    guided !== null &&
    (view === "content" || (running && tab === guided.part)) &&
    itemsToCheck(site, guided.part).size > 0;
  // A new step takes the focus. The first one does not, because the person has just opened the page. The form itself goes to
  // what waits.
  useEffect(() => {
    const now = view && (running ? `${view} ${tab}` : view);
    if (now && shown.current && shown.current !== now && !toItem) heading.current?.focus();
    if (now) shown.current = now;
  }, [view, running, tab, toItem]);

  /** Runs one action at a time. The old message goes away first, so a new one is noticed. */
  async function run(name: Job, place: Place, work: () => Promise<string>) {
    if (job) return;
    setJob(name);
    setFailure(null);
    setConflict(null);
    setStatus("");
    try {
      setStatus(await work());
    } catch (error) {
      setFailure({ place, error });
    } finally {
      setJob(null);
    }
  }

  const verify = (method: DomainVerificationMethod) =>
    run("verify", "proof", async () => {
      try {
        setSite(await verifySite(domain, method));
      } catch (error) {
        // The old value is useless now, so the new one must be on the page together with the message.
        if (error instanceof SitesError && error.problem === "TOKEN_EXPIRED") setSite(await getSite(domain));
        throw error;
      }
      return "Your domain is proven.";
    });

  /** The same check, made by the open page. It speaks up only when there is something that the owner must know. */
  async function look(method: DomainVerificationMethod): Promise<LookResult> {
    if (job) return {};
    try {
      const found = await lookForProof(domain, method);
      if ("problem" in found) return { problem: found.problem };
      setFailure(null);
      setSite(found.site);
      setStatus("Your domain is proven.");
      return "stop";
    } catch (error) {
      // The next look can work again.
      if (isCode(error, "UNREACHABLE")) return {};
      if (!isCode(error, "RATE_LIMITED")) setFailure({ place: "proof", error });
      if (error instanceof SitesError && error.problem === "TOKEN_EXPIRED") await load();
      return "stop";
    }
  }

  /** The form of one part starts again from what is saved. */
  function startAgain(part: ContentPart) {
    setFormOf((all) => ({ ...all, [part]: all[part] + 1 }));
    setGuided((now) => (now?.part === part ? null : now));
  }

  /** Two calls: what is approved stays saved when going live is refused, and nothing is live that was not approved. */
  const save = (input: Parameters<typeof approveContent>[1], goLive: boolean) =>
    run(goLive ? "golive" : "save", input.part ?? "content", async () => {
      if (!site) return "";
      try {
        setSite(await approveContent(domain, input));
      } catch (error) {
        if (isCode(error, "DOMAIN_VERIFICATION_FAILED")) setSite(await getSite(domain));
        if (!isCode(error, "CONFLICT")) throw error;
        const now = await getSite(domain);
        const difference = compareParts(site, now);
        setSite(now);
        setChanges(difference);
        if (!hasChanges(input.part ? difference[input.part] : joinChanges(difference))) throw error;
        setConflict(input.part ?? "content");
        return "";
      }
      const { part } = input;
      if (part) {
        setChanges((all) => ({ ...all, [part]: NO_CHANGES }));
        startAgain(part);
        heading.current?.focus();
        return "Your choices are saved.";
      }
      setChanges(UNCHANGED);
      setEditing(false);
      setGuided(null);
      if (!goLive) return "Your choices are saved.";
      try {
        setSite(await publishSite(domain));
        return "";
      } catch (error) {
        if (isCode(error, "DOMAIN_VERIFICATION_FAILED")) setSite(await getSite(domain));
        setFailure({ place: "main", error });
        return "Your choices are saved, but your agent is not live yet.";
      }
    });

  const publish = () =>
    run("publish", "main", async () => {
      try {
        setSite(await publishSite(domain));
      } catch (error) {
        // The check before going live can find that the proof is gone.
        if (isCode(error, "DOMAIN_VERIFICATION_FAILED")) setSite(await getSite(domain));
        throw error;
      }
      return running && tab !== "overview" ? "Your agent is live again." : "";
    });

  const pause = () =>
    run("pause", "main", async () => {
      setSite(await pauseSite(domain));
      return tab === "overview" ? "" : "Your agent is paused. It answers nobody.";
    });

  const refresh = () =>
    run("refresh", view === "content" ? "content" : tab === "prices" || tab === "pages" ? tab : "updates", async () => {
      if (!site) return "";
      const now = await refreshSite(domain);
      const difference = compareParts(site, now);
      setSite(now);
      if (!hasChanges(joinChanges(difference))) return "XVOIS read your website again. Nothing changed.";
      setChanges(difference);
      if (running) {
        const parts = (["prices", "pages"] as const).filter((part) => hasChanges(difference[part]));
        const first = parts.find((part) => part === tab) ?? parts[0];
        if (first) goTo(first);
        return `XVOIS read your website again. Some content changed. Check the marked items in ${parts.map((part) => PART_NAME[part]).join(" and ")}.`;
      }
      setEditing(true);
      return "XVOIS read your website again. Some content changed. Check the marked items.";
    });

  const switchUpdates = (on: boolean) =>
    run("updates", "updates", async () => {
      const now = await setAutomaticUpdates(domain, on);
      setSite(now);
      return `Automatic updates are ${now.automaticUpdates ? "on" : "off"}.`;
    });

  const remove = () =>
    run("remove", "remove", async () => {
      setNeedsSignIn(false);
      try {
        const action = () => removeSite(domain);
        // Saying no is not an error. The question stays open.
        if (stepUp && !(await stepUp(action)).done) return "";
        if (!stepUp) await action();
      } catch (error) {
        if (!isCode(error, "STEP_UP_REQUIRED")) throw error;
        setNeedsSignIn(true);
        return "";
      }
      router.push("/sites");
      return "";
    });

  if (!site) {
    const loading = (
      <p role="status" className="text-muted">
        Loading your agent...
      </p>
    );
    if (isCode(loadError, "NOT_FOUND")) {
      return (
        <AppShell place="Your Seller Agents" title="No agent here" lead={domain}>
          <p className="max-w-measure">Your account has no website with this name. It may belong to another account of yours.</p>
          <Link href="/sites" className={buttonVariants({ className: "mt-6" })}>
            See your agents
          </Link>
        </AppShell>
      );
    }
    const before = lastState(domain);
    if (isSetup(before) && !loadError) {
      return (
        <FlowPage step={before === "unverified" ? 2 : 3} title="Your agent" lead={<span className="break-words">{domain}</span>}>
          <div className="mt-8 text-center">{loading}</div>
        </FlowPage>
      );
    }
    const now = tab === "overview" ? { title: "Your agent", text: "How your agent is doing, and what it needs from you." } : PAGE_OF[tab];
    return (
      <Dashboard domain={domain} tab={tab} onTab={goTo} deals={dealsOn} heading={heading} title={now.title} lead={now.text}>
        {loadError ? (
          <div className="max-w-measure space-y-4">
            <Problem title="Your agent could not be loaded">{messageOf(loadError)}</Problem>
            <Button onClick={() => void load()}>Try again</Button>
          </div>
        ) : (
          loading
        )}
      </Dashboard>
    );
  }

  const failed = (place: Place) => (failure?.place === place ? failure.error : null);
  const problemAt = (place: Place): ReactNode => {
    const error = failed(place);
    if (!error) return null;
    if (error instanceof SitesError && error.problem && PROOF_HELP[error.problem]) return <ProofProblem error={error} site={site} />;
    return <CallProblem error={error} next={here} />;
  };
  /** What failed in an earlier view, for example going live, is explained next to the record that is missing. */
  const proofStep = (
    <ProofStep
      site={site}
      busy={job === "verify"}
      error={failure?.place !== "remove" && failure?.error}
      onCheck={(method) => void verify(method)}
      onLook={look}
    />
  );
  const stopped = view === "proof" && isProofGone(site);
  /** Nothing was approved before, so everything on the page is new to the owner. */
  const firstTime = settingUp && !site.approvedBefore;

  const steps = {
    proof: {
      title: stopped ? "Prove your domain again" : "Prove that the domain is yours",
      text: stopped
        ? "The proof of your domain is gone, so your agent does not answer. Put it back as shown below."
        : "Only the person who controls a website can do this. That way nobody else can make an agent in your name.",
    },
    content: {
      title: settingUp ? "Check what your agent will say" : "Change what your agent may say",
      text: firstTime
        ? "This is what XVOIS found. Untick what is wrong or should stay out. Nothing is live until you press the button at the end."
        : "It speaks only from what you tick here. Everything else on your website stays out.",
    },
    try: { title: "Try it, then put it live", text: "Ask what your customers ask. The answers are the same ones they will get." },
    live: { title: "Your agent is live", text: "People and other agents can ask it now." },
    paused: { title: "Your agent is paused", text: "It answers nobody. Your choices are kept." },
    held: { title: "XVOIS stopped this agent", text: "It answers nobody while XVOIS is checking it." },
  };
  const current = steps[view ?? "held"];
  const conflictOr = (place: Place) =>
    conflict === place ? (
      <Problem title="Your website changed in the meantime">
        Nothing is saved yet. The marked items are different now, so check them again. Your other choices are still here.
      </Problem>
    ) : (
      problemAt(place)
    );
  const message = (
    <p role="status" className={status ? "mb-6 rounded-control bg-canvas px-4 py-3" : "sr-only"}>
      {status || (job === "refresh" ? "XVOIS is reading your website. This can take a minute." : "")}
    </p>
  );
  const refreshLabel = job === "refresh" ? "Updating" : "Update now";

  const removeBlock = (
    <>
      <p className="mt-2 mb-4 max-w-measure text-muted">Deletes this agent and what you chose for it. Your website stays as it is.</p>
      <Button variant="secondary" onClick={() => setRemoving(true)}>
        Remove this website
      </Button>
    </>
  );
  const removeQuestion = removing ? (
    <Modal
      title={`Remove ${site.domain}?`}
      onClose={() => {
        setRemoving(false);
        setNeedsSignIn(false);
        setFailure(null);
      }}
      actions={
        <>
          <Button
            variant="secondary"
            onClick={() => {
              setRemoving(false);
              setNeedsSignIn(false);
              setFailure(null);
            }}
          >
            Keep it
          </Button>
          {needsSignIn ? (
            <a href={signInPath(here)} className={buttonVariants()}>
              Sign in again
            </a>
          ) : (
            <Button aria-disabled={job !== null} onClick={() => void remove()}>
              {job === "remove" ? "Removing" : "Remove"}
            </Button>
          )}
        </>
      }
    >
      {needsSignIn ? (
        <p role="alert">
          Removing needs a fresh sign-in, so that nobody else can do it on your device. Sign in again, then come back here.
        </p>
      ) : (
        <p>The agent stops at once, and its addresses stop working. This cannot be undone. You can set the website up again later.</p>
      )}
      {problemAt("remove")}
    </Modal>
  ) : null;

  if (running) {
    const readLine = (
      <p className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-note text-muted">
        {site.manual ? "The website has not been read yet." : `Website read on ${formatDate(site.readAt)}.`}
        <Button variant="secondary" size="sm" aria-disabled={job !== null} onClick={() => void refresh()}>
          {refreshLabel}
        </Button>
      </p>
    );
    const updates = (
      <SiteUpdates
        site={site}
        busy={job !== null}
        reading={job === "refresh"}
        problem={problemAt("updates")}
        onUpdate={() => void refresh()}
        onAutomatic={(on) => void switchUpdates(on)}
      />
    );
    const goLive = (variant: "default" | "secondary" = "default") => (
      <Button variant={variant} aria-disabled={job !== null} onClick={() => void publish()}>
        {job === "publish" ? "Checking your domain" : "Put it live again"}
      </Button>
    );
    const page = tab === "overview" ? current : PAGE_OF[tab];
    const proofGone = isProofGone(site);
    const waiting = waitingDeals(deals);
    const openTab = (next: Tab) => {
      setStatus("");
      goTo(next);
    };
    /** What waits for the owner has its own button in the page, so then this one is not there or steps back. */
    const action =
      tab !== "overview" || proofGone ? null : view === "paused" ? (
        goLive(hasTask(site, waiting) ? "secondary" : "default")
      ) : view === "live" && !hasTask(site, waiting) ? (
        <a href={site.links.page} className={buttonVariants()}>
          Open the agent&apos;s page
        </a>
      ) : null;
    /** Always on the page, so what was typed is still there after a look at another menu. */
    const formFor = (part: ContentPart) => (
      <div hidden={tab !== part}>
        {readLine}
        <ContentForm
          key={formOf[part]}
          part={part}
          site={site}
          changes={changes[part]}
          busy={job === "save"}
          settingUp={false}
          preselect={false}
          guided={guided?.part === part ? guided.times : 0}
          problem={conflictOr(part)}
          onSave={(input) => void save(input, false)}
          onCancel={() => {
            startAgain(part);
            setFailure(null);
            setConflict(null);
            setStatus("Your changes are undone.");
            heading.current?.focus();
          }}
        />
      </div>
    );
    return (
      <>
        <Dashboard
          domain={site.domain}
          state={site.state}
          page={site.state === "live" ? site.links.page : undefined}
          tab={tab}
          onTab={openTab}
          deals={dealsOn}
          toCheck={{ ...site.toCheck, deals: waiting }}
          action={action}
          heading={heading}
          title={page.title}
          lead={page.text}
        >
          {message}
          <div>
            {tab === "overview" ? (
              <>
                <Waiting
                  site={site}
                  deals={waiting}
                  onTab={openTab}
                  onCheck={(part) => {
                    setGuided((now) => ({ part, times: (now?.times ?? 0) + 1 }));
                    openTab(part);
                  }}
                />
                {view === "proof" ? (
                  proofStep
                ) : (
                  <>
                    {proofGone ? (
                      <Block title="The proof of your domain is gone">
                        <p className="mb-6 max-w-measure text-muted">
                          XVOIS could not find your line, record or file any more.{" "}
                          {view === "live"
                            ? "Without it the agent signs no prices and stops within three days."
                            : "Your agent needs it to go live again."}
                        </p>
                        {proofStep}
                      </Block>
                    ) : (
                      problemAt("main")
                    )}
                    {view === "paused" && proofGone ? (
                      <p className="mt-6">Prove your domain above first. Then you can put it live again.</p>
                    ) : null}
                    {view === "held" ? (
                      <p className="mb-8 max-w-measure">
                        {site.notice ? "" : "XVOIS checks some names by hand, for example when a name looks like another one. "}
                        You do not have to do anything on this page. Your choices are kept.
                      </p>
                    ) : null}
                  </>
                )}
                <Overview site={site} results={results} deals={dealsOn ? deals : undefined} updates={updates} onTab={openTab} />
              </>
            ) : null}
            {tab === "deals" ? <SiteDeals domain={site.domain} loaded={deals} live={site.state === "live"} /> : null}
            {tab === "results" ? (
              <SiteResults
                results={results}
                share={
                  <TabLink domain={site.domain} tab="share" onTab={openTab} className={buttonVariants()}>
                    Share your agent
                  </TabLink>
                }
              />
            ) : null}
            {tab === "share" ? <Addresses site={site} /> : null}
            {tab === "settings" ? (
              <>
                <Block title="Your domain">
                  {isProofGone(site) ? (
                    proofStep
                  ) : (
                    <p className="max-w-measure">
                      You proved {site.domain}
                      {site.ownership ? ` on ${formatDate(site.ownership.verifiedAt)}` : ""}. Leave the line, record or file where it is,
                      because XVOIS looks for it every day.
                    </p>
                  )}
                </Block>
                {updates}
                {view === "live" ? (
                  <Block title="Pause">
                    <p className="mb-4 max-w-measure text-muted">The agent stops at once. You can put it live again at any time.</p>
                    {problemAt("main")}
                    <Button variant="secondary" aria-disabled={job !== null} onClick={() => void pause()}>
                      {job === "pause" ? "Pausing" : "Pause the agent"}
                    </Button>
                  </Block>
                ) : view === "paused" && !isProofGone(site) ? (
                  <Block title="Paused">
                    <p className="mb-4 max-w-measure text-muted">Your agent answers nobody. Your choices are kept.</p>
                    {problemAt("main")}
                    {goLive()}
                  </Block>
                ) : null}
                <Block title="Remove">{removeBlock}</Block>
              </>
            ) : null}
          </div>
          {formFor("prices")}
          {formFor("pages")}
        </Dashboard>
        {removeQuestion}
      </>
    );
  }

  return (
    <FlowPage
      step={view === "proof" ? 2 : 3}
      back={{ label: "Your Seller Agents", href: "/sites" }}
      about={
        <>
          <span className="min-w-0 font-medium break-words">{site.domain}</span>
          <StateBadge state={site.state} />
        </>
      }
      heading={heading}
      title={current.title}
      lead={current.text}
    >
      <div className="mx-auto mt-8 max-w-bar sm:mt-12">
        {message}
        {site.notice ? (
          <Notice tone="attention" className="mb-6">
            <p>{site.notice}</p>
            {site.noticeAction && view === "try" ? (
              <Button
                className="mt-3"
                onClick={() => {
                  setStatus("");
                  setGuided({ part: site.noticeAction ?? "prices", times: 1 });
                  setEditing(true);
                }}
              >
                Check and approve
              </Button>
            ) : null}
          </Notice>
        ) : null}

        <div>
          {view === "proof" ? (
            proofStep
          ) : view === "content" ? (
            <>
              <p className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-note text-muted">
                {site.manual ? "The website has not been read yet." : `Website read on ${formatDate(site.readAt)}.`}
                <Button variant="secondary" size="sm" aria-disabled={job !== null} onClick={() => void refresh()}>
                  {refreshLabel}
                </Button>
              </p>
              <ContentForm
                site={site}
                changes={joinChanges(changes)}
                busy={job === "save" || job === "golive"}
                settingUp={settingUp}
                preselect={firstTime}
                guided={guided?.times}
                problem={conflictOr("content")}
                onSave={(input, goLive) => void save(input, goLive)}
                onCancel={
                  isApproved(site)
                    ? () => {
                        setEditing(false);
                        setGuided(null);
                        setChanges(UNCHANGED);
                        setFailure(null);
                        setConflict(null);
                        setStatus("");
                      }
                    : undefined
                }
              />
            </>
          ) : view === "try" ? (
            <div className="space-y-8">
              <AskBox
                ask={(question) => askSite(domain, question)}
                onAnswer={() => setTried(true)}
                variant={tried ? "secondary" : "default"}
                examples={["What do you offer?", "How much does it cost?"]}
              />
              <div className="border-t pt-6">
                {problemAt("main")}
                <p className="mb-4 max-w-measure text-muted">
                  {tried
                    ? "Are the answers right? Then put it live. You can pause it at any time."
                    : "You can put it live after a question, or right away."}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button variant={tried ? "default" : "secondary"} aria-disabled={job !== null} onClick={() => void publish()}>
                    {job === "publish" ? "Checking your domain" : "Put it live"}
                  </Button>
                  <Button variant="ghost" onClick={() => setEditing(true)}>
                    Change what it may say
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="mx-auto mt-16 max-w-bar border-t pt-8">
        <h2 className="text-heading">Remove</h2>
        {removeBlock}
      </div>
      {removeQuestion}
    </FlowPage>
  );
}

function Addresses({ site }: { site: SiteDetails }) {
  const { links, state } = site;
  const [cardStatus, setCardStatus] = useState<"checking" | "ready" | "missing" | "error">();
  async function verifyCard() {
    setCardStatus("checking");
    try {
      setCardStatus((await checkAgentCard(site.domain)).ready ? "ready" : "missing");
    } catch {
      setCardStatus("error");
    }
  }
  return (
    <>
      {state === "live" ? null : (
        <Notice tone="neutral" className="mb-6">
          These addresses work only while your agent is live.
        </Notice>
      )}
      <Block title="For people">
        <CopyField variant="default" label="Address for people" value={links.page} help="Share it, or link to it from your website." />
      </Block>
      {state === "live" ? (
        <Block title="How your link looks" description="Chats and social sites show this picture, with a price that you approved.">
          <LinkPreview page={links.page} name={site.name} />
        </Block>
      ) : null}
      <Block title="For other agents">
        <div className="space-y-4">
          <CopyField label="Agent card" value={links.card} help="Other agents start here. It says what your agent can do and where." />
          <CopyField
            label="Agent card on your website"
            value={new URL("/.well-known/agent-card.json", "https://" + site.host).href}
            help="Download the card and publish it at this address, so buying agents can start with your domain."
          />
          <div className="flex flex-col gap-2 sm:flex-row">
            <a href={links.card} download="agent-card.json" className={buttonVariants({ variant: "secondary" })}>
              Download the Agent Card
            </a>
            <Button variant="secondary" disabled={cardStatus === "checking"} onClick={() => void verifyCard()}>
              Check published Agent Card
            </Button>
          </div>
          <p role="status" className="text-note text-muted">
            {cardStatus === "checking" && "Checking your website…"}
            {cardStatus === "ready" && "Buying agents can find this card on your website."}
            {cardStatus === "missing" && "No current Agent Card was found at that address."}
            {cardStatus === "error" && "The check failed. Try again."}
          </p>
          <CopyField label="A2A address" value={links.a2a} />
          <CopyField
            label="Key file"
            value={links.keys}
            help={
              site.hostedQuoteKey
                ? "XVOIS publishes this key with your permission."
                : "Publish this file on your website so buyers can verify quotes."
            }
          />
        </div>
      </Block>
    </>
  );
}

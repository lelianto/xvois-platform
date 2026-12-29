"use client";

import { AlertTriangle, Check, CheckCircle2, ChevronDown, ExternalLink } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useState } from "react";
import { Section, Stage } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, buttonVariants, TEXT_LINK } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Toast, type ToastMessage } from "@/components/ui/toast";
import { PROVIDER_STEPS, capabilityKindLabel, friendlyCompileError, riskLevelLabel, validateServiceUrl } from "@/lib/plain-language";
import { cn } from "@/lib/utils";

interface CapabilitySummary {
  id: string;
  name: string;
  description: string;
  kind: string;
  status: string;
  riskLevel: string;
  source: string;
  permissions: string[];
  parameters: string[];
  queryParameters: string[];
  execution: string;
  verification: string;
  gateReasons?: string[];
}

interface CompileResult {
  bundleId: string;
  bundleDir: string;
  runtimeUrl: string;
  site: { url: string; title: string };
  stats: {
    pagesCrawled: number;
    pagesSkipped: number;
    discovered: number;
    published: number;
    heldBack: number;
    artifactsWritten: number;
    artifactCheck: { ok: boolean; issues?: string[] };
  };
  published: CapabilitySummary[];
  heldBack: CapabilitySummary[];
  adapters: Array<{ adapter: string; url: string; status: string; detail: string; findings: number }>;
}

const EXAMPLE_URLS = ["https://example.com"];

type StageState = "idle" | "current" | "done";

function adapterTone(status: string): Tone {
  if (status === "ok") return "success";
  return status === "failed" ? "attention" : "neutral";
}

const count = (value: number, one: string, many: string): string => `${value} ${value === 1 ? one : many}`;

/** Services as rows. `note` says what kind of service it is, or why it waits. */
function ServiceList({ items, empty, note }: { items: CapabilitySummary[]; empty: string; note: (item: CapabilitySummary) => ReactNode }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul className="divide-y">
      {items.map((item) => (
        <li key={item.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-4 first:pt-0 last:pb-0">
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="font-medium">{item.name}</h3>
            <p className="mt-1 max-w-measure text-muted">{item.description}</p>
          </div>
          <div className="text-note text-muted">{note(item)}</div>
        </li>
      ))}
    </ul>
  );
}

function TechnicalService({ item, children }: { item: CapabilitySummary; children?: ReactNode }) {
  const facts = [
    ["ID", item.id],
    ["Kind", item.kind],
    ["Status", item.status],
    ["Risk", item.riskLevel],
    ["Source", item.source],
    ["Input", item.parameters.join(", ")],
    ["Query", item.kind === "api_read" ? item.queryParameters.join(", ") : ""],
    ["Permissions", item.permissions.join(", ")],
    ["Execution", item.execution],
    ["Verification", item.verification],
  ].filter(([, value]) => value);
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <h4 className="font-medium">{item.name}</h4>
      <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-note">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-2">
            <dt className="text-muted">{label}</dt>
            <dd className="font-mono break-all">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </li>
  );
}

function TechnicalDetails({ result }: { result: CompileResult }) {
  const artifactCheck = result.stats.artifactCheck;
  return (
    <div id="technical-details" className="mt-8 space-y-8">
      <div>
        <h3 className="font-medium">Result</h3>
        <dl className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-[8rem_minmax(0,1fr)]">
          <dt className="text-muted">Result ID</dt>
          <dd className="font-mono break-all">{result.bundleId}</dd>
          <dt className="text-muted">File location</dt>
          <dd className="font-mono break-all">{result.bundleDir}</dd>
          <dt className="text-muted">File status</dt>
          <dd className="break-words">
            {artifactCheck.ok ? "Valid" : `Needs attention: ${artifactCheck.issues?.join(" ") ?? "there are technical notes."}`}
          </dd>
        </dl>
      </div>

      <div>
        <h3 className="font-medium">Active services</h3>
        {result.published.length === 0 ? (
          <p className="mt-3 text-muted">No active services.</p>
        ) : (
          <ul className="mt-3 divide-y">
            {result.published.map((item) => (
              <TechnicalService key={item.id} item={item} />
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className="font-medium">Reasons services were held</h3>
        {result.heldBack.length === 0 ? (
          <p className="mt-3 text-muted">No services were held.</p>
        ) : (
          <ul className="mt-3 divide-y">
            {result.heldBack.map((item) => (
              <TechnicalService key={item.id} item={item}>
                {item.gateReasons && item.gateReasons.length > 0 ? (
                  <p className="mt-2 max-w-measure text-copper">Held for review: {item.gateReasons.join(" ")}</p>
                ) : null}
              </TechnicalService>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className="font-medium">Where we looked</h3>
        {result.adapters.length === 0 ? (
          <p className="mt-3 text-muted">No extra checks ran.</p>
        ) : (
          <ul className="mt-3 divide-y">
            {result.adapters.map((adapter) => (
              <li
                key={`${adapter.adapter}-${adapter.url}`}
                className="grid gap-x-6 gap-y-1 py-3 first:pt-0 sm:grid-cols-[8rem_6rem_minmax(0,1fr)] sm:items-baseline"
              >
                <span className="font-mono text-note">{adapter.adapter}</span>
                <Badge variant={adapterTone(adapter.status)}>{adapter.status}</Badge>
                <p className="text-muted">
                  {adapter.detail}
                  {adapter.findings > 0 ? ` Found ${adapter.findings}.` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CheckResult({ result }: { result: CompileResult }) {
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const { stats } = result;
  const ready = stats.artifactCheck.ok;
  return (
    <>
      <section aria-labelledby="inspection-title" className="mt-12">
        <Stage>
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <h2 id="inspection-title" className="display min-w-0 text-title break-words">
              {result.site.title || result.site.url}
            </h2>
            <Badge variant={ready ? "success" : "attention"} className={ready ? undefined : "bg-surface"}>
              {ready ? <CheckCircle2 className="size-4" aria-hidden="true" /> : <AlertTriangle className="size-4" aria-hidden="true" />}
              {ready ? "Ready to use" : "Needs attention"}
            </Badge>
          </div>
          <a href={result.site.url} target="_blank" rel="noreferrer noopener" className={cn(TEXT_LINK, "mt-1 inline-block break-all")}>
            {result.site.url}
          </a>
          <p className="mt-6 max-w-measure text-lead">
            We read {count(stats.pagesCrawled, "page", "pages")} and found {count(stats.discovered, "service", "services")}.{" "}
            {stats.published} {stats.published === 1 ? "is" : "are"} ready to use, and {stats.heldBack}{" "}
            {stats.heldBack === 1 ? "needs" : "need"} your approval.
          </p>
          {ready ? null : (
            <p className="mt-3 max-w-measure text-copper">
              Review the technical notes at the bottom of this page before you use this result.
            </p>
          )}
          <a href={result.runtimeUrl} target="_blank" rel="noreferrer noopener" className={buttonVariants({ className: "mt-6" })}>
            Try the conversation
            <ExternalLink className="size-4" aria-hidden="true" />
          </a>
          <p className="mt-2 text-note text-muted">Opens in a new tab, and may ask for your AI assistant key there.</p>
        </Stage>
      </section>

      <Section
        id="held-title"
        title="Needs your approval"
        description="These can change data or need a review, so they stay off until you decide."
      >
        <ServiceList
          items={result.heldBack}
          empty="No services need your approval in this check."
          note={() => <Badge variant="attention">Needs your approval</Badge>}
        />
      </Section>

      <Section id="ready-title" title="Ready to use" description="Customers can ask about these through an AI assistant.">
        <ServiceList
          items={result.published}
          empty="No services from this site are ready to use yet."
          note={(item) => (
            <>
              {capabilityKindLabel(item.kind)}, {riskLevelLabel(item.riskLevel).toLowerCase()}
            </>
          )}
        />
      </Section>

      <Section
        id="technical-title"
        title="Technical details for developers"
        description="Result ID, raw service list, hold reasons, and where we looked."
      >
        <Button
          variant="secondary"
          onClick={() => setTechnicalOpen((open) => !open)}
          aria-expanded={technicalOpen}
          aria-controls="technical-details"
        >
          <ChevronDown className={cn("size-4 transition-transform", technicalOpen && "rotate-180")} aria-hidden="true" />
          {technicalOpen ? "Hide technical details" : "See technical details"}
        </Button>
        {technicalOpen ? <TechnicalDetails result={result} /> : null}
      </Section>
    </>
  );
}

/** What will happen, and where the check is now. */
function Steps({ stateOf }: { stateOf: (index: number) => StageState }) {
  return (
    <Stage className="mt-12">
      <ol className="grid gap-6 sm:grid-cols-3 sm:gap-8">
        {PROVIDER_STEPS.map((step, index) => {
          const state = stateOf(index);
          return (
            <li key={step.title} aria-current={state === "current" ? "step" : undefined}>
              <p className={cn("flex items-baseline gap-2 font-medium", state === "idle" && "text-muted")}>
                <span className="text-muted tabular-nums">{index + 1}</span>
                {step.title}
                {state === "done" ? <Check className="size-4 self-center text-teal" aria-label="Done" /> : null}
              </p>
              <p className="mt-1 text-muted">{step.detail}</p>
            </li>
          );
        })}
      </ol>
    </Stage>
  );
}

export function XvoisStudio() {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [result, setResult] = useState<CompileResult | null>(null);
  const [activeUrl, setActiveUrl] = useState("");

  useEffect(() => {
    if (!toast || toast.tone !== "success") return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const trimmed = url.trim();
    const validation = validateServiceUrl(trimmed);
    if (validation) {
      setUrlError(validation);
      return;
    }
    setUrlError(null);
    setPending(true);
    setToast(null);
    setActiveUrl(trimmed);
    try {
      const response = await fetch("/api/xvois/compile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: trimmed, ...(token.trim() ? { token: token.trim() } : {}) }),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("UNEXPECTED_RESPONSE");
      }
      if (!response.ok) {
        const failure = payload as { error?: string; message?: string };
        setToast({
          id: Date.now(),
          tone: "error",
          title: "Check failed",
          description: friendlyCompileError(failure.error, failure.message),
        });
        return;
      }
      const compiled = payload as CompileResult;
      setResult(compiled);
      setToast({
        id: Date.now(),
        tone: "success",
        title: "Check complete",
        description: `${compiled.site.title || compiled.site.url} has been checked. See the result on this page.`,
      });
    } catch {
      setToast({
        id: Date.now(),
        tone: "error",
        title: "Check failed",
        description: friendlyCompileError(undefined),
      });
    } finally {
      setPending(false);
    }
  }

  const stepState = (index: number): StageState => {
    if (pending) return index < 1 ? "done" : index === 1 ? "current" : "idle";
    return index === 0 ? "current" : "idle";
  };

  return (
    <>
      <ToolPage
        title="Set up a site"
        lead="Enter your website address. We show which services AI agents can use now, and which ones need your approval first."
      >
        <form onSubmit={handleSubmit} noValidate className="mx-auto mt-8 max-w-measure space-y-4">
          <Field
            id="website-url"
            label="Website address"
            name="url"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://example.com"
            value={url}
            disabled={pending}
            error={urlError}
            onChange={(event) => {
              setUrl(event.target.value);
              if (urlError) setUrlError(null);
            }}
            help="Start with http:// or https://. We only read public pages, from your own computer. Nothing on your site is changed."
            action={
              <Button type="submit" disabled={pending} aria-busy={pending}>
                {pending ? "Checking" : result ? "Check again" : "Check this site"}
              </Button>
            }
          />

          {result || pending ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-note text-muted">Try an example:</span>
              {EXAMPLE_URLS.map((example) => (
                <Button
                  key={example}
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setUrl(example);
                    if (urlError) setUrlError(null);
                  }}
                >
                  {new URL(example).host}
                </Button>
              ))}
            </div>
          )}

          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 px-2"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedOpen}
            aria-controls="advanced-settings"
          >
            <ChevronDown className={cn("size-4 transition-transform", advancedOpen && "rotate-180")} aria-hidden="true" />
            Advanced settings
          </Button>

          {advancedOpen ? (
            <div id="advanced-settings">
              <Field
                id="studio-token"
                label="Checker access token (optional)"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                disabled={pending}
                onChange={(event) => setToken(event.target.value)}
                help="Only fill this in if the checker was started with an access code."
              />
            </div>
          ) : null}

          <p className="sr-only" role="status" aria-live="polite">
            {pending ? "Check in progress." : result ? "Check complete." : ""}
          </p>
        </form>

        {pending || !result ? <Steps stateOf={stepState} /> : null}
        {pending ? (
          <p className="mt-4 text-center break-words text-muted" aria-hidden="true">
            Checking {activeUrl}. The result appears here when it is ready.
          </p>
        ) : null}
        {result && !pending ? <CheckResult key={result.bundleId} result={result} /> : null}
      </ToolPage>
      {toast ? <Toast toast={toast} onDismiss={() => setToast(null)} /> : null}
    </>
  );
}

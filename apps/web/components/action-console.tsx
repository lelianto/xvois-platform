"use client";

import { RefreshCw } from "lucide-react";
import { useCallback, useState } from "react";
import { Section } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { CodeBlock } from "@/components/ui/code-block";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { SelectRow } from "@/components/ui/select-row";
import { Toast, type ToastMessage } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

interface ActionItem {
  capabilityId: string;
  name: string;
  description: string;
  riskLevel: string;
  ownerApproved: boolean;
  policy: { requiresApproval: boolean; consentTtlSeconds: number; maxAttempts: number };
  handler?: { id: string; method: string; url: string; active: boolean };
}

interface ConsentItem {
  id: string;
  taskId: string;
  stepIndex: number;
  capabilityId: string;
  capabilityName: string;
  status: string;
  expiresAt: string;
  args: unknown;
  summary: {
    capabilityName: string;
    riskLevel: string;
    arguments: unknown;
    handler?: { id: string; method: string; url: string };
    requestedBy?: string;
  };
}

interface TaskItem {
  id: string;
  status: string;
  steps: Array<{ index: number; capabilityId: string; status: string; error?: { code: string; message: string } }>;
  receipts: Array<{ id: string; stepIndex: number; httpStatus: number; contentType: string; bodyPreview: string }>;
  pendingConsent?: ConsentItem;
  error?: { code: string; message: string };
}

interface AuditItem {
  id: string;
  at: string;
  action: string;
  actor: string;
  detail?: string;
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const STATUS_TONES: Record<string, Tone> = {
  completed: "success",
  succeeded: "success",
  awaiting_consent: "attention",
  outcome_unknown: "attention",
  failed: "danger",
};

const STATUS_LABELS: Record<string, string> = {
  awaiting_consent: "Waiting for approval",
  outcome_unknown: "Outcome unknown",
};

function statusLabel(status: string): string {
  const text = STATUS_LABELS[status] ?? status.replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function StatusBadge({ status }: { status: string }) {
  return <Badge variant={STATUS_TONES[status] ?? "neutral"}>{statusLabel(status)}</Badge>;
}

function formatTime(value: string): string {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" });
}

function describeAction(action: ActionItem): string {
  const approval = action.policy.requiresApproval ? "Asks you before each run" : "Runs without asking";
  return `${approval}. ${action.riskLevel.charAt(0).toUpperCase()}${action.riskLevel.slice(1)} risk.`;
}

export function ActionConsole() {
  const [token, setToken] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [consents, setConsents] = useState<ConsentItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [audit, setAudit] = useState<AuditItem[]>([]);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [selectedActionId, setSelectedActionId] = useState("");
  const [argsText, setArgsText] = useState("{}");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [handlerUrl, setHandlerUrl] = useState("");
  const [handlerOwner, setHandlerOwner] = useState("");
  const [handlerMethod, setHandlerMethod] = useState<"POST" | "GET">("POST");
  const [approver, setApprover] = useState("");
  const [activeConsent, setActiveConsent] = useState<ConsentItem | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const notify = useCallback((tone: ToastMessage["tone"], title: string, description?: string) => {
    setToast({ id: Date.now(), tone, title, ...(description ? { description } : {}) });
  }, []);

  const call = useCallback(
    async (path: string, init?: { method?: string; body?: unknown }): Promise<unknown> => {
      const headers: Record<string, string> = { "x-xvois-workspace-token": token.trim() };
      if (init?.body !== undefined) headers["content-type"] = "application/json";
      const response = await fetch(`/api/xvois/control-plane/${path}`, {
        method: init?.method ?? "GET",
        headers,
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error(`Unexpected response from the control plane proxy (HTTP ${response.status}).`);
      }
      if (!response.ok) {
        const failure = payload as { error?: string; message?: string };
        throw new Error(`${failure.error ?? "REQUEST_FAILED"}: ${failure.message ?? `Request failed with HTTP ${response.status}.`}`);
      }
      return payload;
    },
    [token],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [actionsPayload, consentsPayload, tasksPayload, auditPayload] = await Promise.all([
        call("actions"),
        call("consents?status=pending"),
        call("tasks"),
        call("audit?limit=30"),
      ]);
      const actionList = (actionsPayload as { actions?: ActionItem[] }).actions ?? [];
      setActions(actionList);
      setSelectedActionId((current) => current || actionList[0]?.capabilityId || "");
      setConsents((consentsPayload as { consents?: ConsentItem[] }).consents ?? []);
      setTasks((tasksPayload as { tasks?: TaskItem[] }).tasks ?? []);
      setAudit((auditPayload as { audit?: AuditItem[] }).audit ?? []);
      setLoaded(true);
    } catch (caught) {
      notify("error", "Could not load workspace", caught instanceof Error ? caught.message : "Control plane request failed.");
    } finally {
      setLoading(false);
    }
  }, [call, notify]);

  async function handleRegisterHandler() {
    const selected = actions.find((item) => item.capabilityId === selectedActionId);
    if (!selected) {
      notify("error", "Select an action first", "Choose an action from the list.");
      return;
    }
    if (!handlerUrl.trim() || !handlerOwner.trim()) {
      notify("error", "Handler details missing", "Enter the handler URL and the owner name.");
      return;
    }
    setSubmitting(true);
    try {
      await call("handlers", {
        method: "POST",
        body: {
          capabilityId: selected.capabilityId,
          url: handlerUrl.trim(),
          method: handlerMethod,
          owner: handlerOwner.trim(),
        },
      });
      notify("success", "Handler registered", `${selected.capabilityId} now has an owner-approved handler.`);
      await refresh();
    } catch (caught) {
      notify("error", "Handler registration failed", caught instanceof Error ? caught.message : "Registration failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStartTask() {
    const selected = actions.find((item) => item.capabilityId === selectedActionId);
    if (!selected) {
      notify("error", "Select an action first", "Choose an action to request.");
      return;
    }
    let args: unknown;
    try {
      args = JSON.parse(argsText.trim() || "{}") as unknown;
    } catch {
      notify("error", "Arguments are not valid JSON", "Provide a JSON object for the action arguments.");
      return;
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      notify("error", "Arguments must be an object", "Provide a JSON object for the action arguments.");
      return;
    }
    setSubmitting(true);
    try {
      const payload = await call("tasks", {
        method: "POST",
        body: {
          steps: [{ capabilityId: selected.capabilityId, args }],
          requestedBy: "console",
          ...(idempotencyKey.trim() ? { idempotencyKey: idempotencyKey.trim() } : {}),
        },
      });
      const task = payload as TaskItem;
      if (task.pendingConsent) {
        setActiveConsent(task.pendingConsent);
        notify("success", "Approval requested", "Review the action summary before it runs.");
      } else {
        notify("success", `Task ${task.status}`, `Task ${task.id} finished without a consent prompt.`);
      }
      setIdempotencyKey("");
      await refresh();
    } catch (caught) {
      notify("error", "Action request failed", caught instanceof Error ? caught.message : "Task request failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecision(consent: ConsentItem, decision: "approve" | "deny") {
    setSubmitting(true);
    try {
      const payload = await call(`consents/${consent.id}/${decision}`, {
        method: "POST",
        body: { actor: approver.trim() || "owner" },
      });
      const task = payload as TaskItem;
      setActiveConsent(null);
      notify(
        "success",
        decision === "approve" ? `Approved. ${statusLabel(task.status)}` : "Denied",
        decision === "approve"
          ? `Task ${task.id} is ${task.status}. Receipts: ${task.receipts.length}.`
          : `Task ${task.id} was canceled and no handler was called.`,
      );
      await refresh();
    } catch (caught) {
      notify("error", "Consent decision failed", caught instanceof Error ? caught.message : "Decision failed.");
    } finally {
      setSubmitting(false);
    }
  }

  const selected = actions.find((item) => item.capabilityId === selectedActionId);

  return (
    <>
      <ToolPage
        title="Approvals"
        lead="When an agent wants to change something on your site, such as making a booking, it waits here until you approve or deny it."
      >
        {loaded ? (
          <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
            <p className="mr-2 text-muted">Connected to your workspace.</p>
            <Button variant="secondary" size="sm" disabled={loading} aria-busy={loading} onClick={() => void refresh()}>
              <RefreshCw className={cn("size-4", loading && "motion-safe:animate-spin")} aria-hidden="true" />
              {loading ? "Refreshing" : "Refresh"}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setLoaded(false)}>
              Change token
            </Button>
          </div>
        ) : (
          <form
            noValidate
            className="mx-auto mt-8 max-w-measure"
            onSubmit={(event) => {
              event.preventDefault();
              if (loading) return;
              void refresh();
            }}
          >
            <Field
              id="workspace-token"
              label="Workspace token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="xvois_owner_..."
              value={token}
              onChange={(event) => setToken(event.target.value)}
              disabled={loading}
              action={
                <Button type="submit" disabled={loading || !token.trim()} aria-busy={loading}>
                  {loading ? "Connecting" : "Connect"}
                </Button>
              }
              help={
                <>
                  Run <code className="font-mono text-ink">npm run xvois -- control-plane</code> on your computer. It prints an owner token
                  and an agent token the first time. Only the owner token can approve. It stays in this tab.
                </>
              }
            />
          </form>
        )}

        {loaded ? (
          <>
            <Section
              id="waiting-title"
              title="Waiting for you"
              description="Each approval covers one request with exactly the details shown, and it expires."
            >
              {consents.length === 0 ? (
                <p className="text-muted">Nothing is waiting for your approval.</p>
              ) : (
                <ul className="space-y-2">
                  {consents.map((consent) => (
                    <li key={consent.id} className="flex flex-wrap items-center justify-between gap-4 rounded-panel bg-stage p-4 sm:px-6">
                      <div className="min-w-0">
                        <p className="font-medium">{consent.summary.capabilityName}</p>
                        <p className="text-note text-muted">Expires {formatTime(consent.expiresAt)}</p>
                      </div>
                      <Button onClick={() => setActiveConsent(consent)}>Review</Button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section
              id="actions-title"
              title="Actions"
              description="What agents can ask your site to do. Select one to connect it or to test it."
            >
              {actions.length === 0 ? (
                <p className="text-muted">No actions are installed yet. Install a site&apos;s result over the API first.</p>
              ) : (
                <ul className="space-y-2">
                  {actions.map((action) => (
                    <li key={action.capabilityId}>
                      <SelectRow
                        selected={action.capabilityId === selectedActionId}
                        onSelect={() => setSelectedActionId(action.capabilityId)}
                        title={action.name}
                        value={
                          <Badge variant={action.ownerApproved ? "success" : "neutral"}>
                            {action.ownerApproved ? "Connected" : "Not connected"}
                          </Badge>
                        }
                        detail={`${action.description} ${describeAction(action)}`}
                      />
                    </li>
                  ))}
                </ul>
              )}

              {selected ? (
                <div className="mt-8 grid gap-x-12 gap-y-8 sm:grid-cols-2">
                  <form
                    noValidate
                    className="space-y-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (submitting) return;
                      void handleRegisterHandler();
                    }}
                  >
                    <div>
                      <h3 className="font-medium">Connect &ldquo;{selected.name}&rdquo;</h3>
                      <p className="mt-1 text-note break-words text-muted">
                        {selected.handler ? (
                          <>
                            Now sent to{" "}
                            <span className="font-mono break-all">
                              {selected.handler.method} {selected.handler.url}
                            </span>
                          </>
                        ) : (
                          "Say which address on your server carries it out."
                        )}
                      </p>
                    </div>
                    <Field
                      id="handler-url"
                      label="Server address"
                      inputMode="url"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="https://api.example.com/book"
                      value={handlerUrl}
                      onChange={(event) => setHandlerUrl(event.target.value)}
                      disabled={submitting}
                      help="Its domain must be verified for this workspace. Secrets stay on your server."
                    />
                    <Field
                      id="handler-owner"
                      label="Owner name"
                      value={handlerOwner}
                      onChange={(event) => setHandlerOwner(event.target.value)}
                      disabled={submitting}
                    />
                    <Choices
                      legend="HTTP method"
                      name="handler-method"
                      value={handlerMethod}
                      options={[
                        { value: "POST", label: "POST" },
                        { value: "GET", label: "GET" },
                      ]}
                      disabled={submitting}
                      onChange={setHandlerMethod}
                    />
                    <Button type="submit" variant="secondary" disabled={submitting} aria-busy={submitting}>
                      Connect action
                    </Button>
                  </form>

                  <form
                    noValidate
                    className="space-y-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (submitting) return;
                      void handleStartTask();
                    }}
                  >
                    <div>
                      <h3 className="font-medium">Test &ldquo;{selected.name}&rdquo;</h3>
                      <p className="mt-1 text-note text-muted">
                        Sends a real request, the way an agent would. It pauses if it needs approval.
                      </p>
                    </div>
                    <div>
                      <Label htmlFor="task-args">Details (JSON)</Label>
                      <Textarea
                        id="task-args"
                        rows={4}
                        spellCheck={false}
                        value={argsText}
                        onChange={(event) => setArgsText(event.target.value)}
                        disabled={submitting}
                        className="mt-2 font-mono"
                      />
                    </div>
                    <Field
                      id="task-idempotency"
                      label="Idempotency key (optional)"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="booking-request-123"
                      value={idempotencyKey}
                      onChange={(event) => setIdempotencyKey(event.target.value)}
                      disabled={submitting}
                      help="Sending the same key twice runs the action once."
                    />
                    <Button type="submit" variant="secondary" disabled={submitting} aria-busy={submitting}>
                      Send request
                    </Button>
                  </form>
                </div>
              ) : null}
            </Section>

            <Section id="tasks-title" title="Requests" description="The newest requests and what your server answered.">
              {tasks.length === 0 ? (
                <p className="text-muted">No requests yet.</p>
              ) : (
                <ul className="divide-y">
                  {tasks.slice(0, 8).map((task) => (
                    <li key={task.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium">
                            {task.steps
                              .map((step) => actions.find((item) => item.capabilityId === step.capabilityId)?.name ?? step.capabilityId)
                              .join(", then ")}
                          </p>
                          <p className="font-mono text-note break-all text-muted">{task.id}</p>
                        </div>
                        <StatusBadge status={task.status} />
                      </div>
                      {task.steps.length > 1 ? (
                        <ol className="space-y-1 text-note text-muted">
                          {task.steps.map((step) => (
                            <li key={step.index}>
                              Step {step.index + 1}: {statusLabel(step.status)}
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      {task.error ? (
                        <p className="break-words text-danger">
                          {task.error.message} <span className="font-mono text-note">{task.error.code}</span>
                        </p>
                      ) : null}
                      {task.receipts.map((receipt) => (
                        <div key={receipt.id}>
                          <p className="mb-2 text-note text-muted">
                            Step {receipt.stepIndex + 1} answered with HTTP {receipt.httpStatus}, {receipt.contentType || "unknown type"}
                          </p>
                          <CodeBlock>{receipt.bodyPreview}</CodeBlock>
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section id="audit-title" title="History" description="Everything that happened in this workspace, newest first.">
              {audit.length === 0 ? (
                <p className="text-muted">Nothing has happened yet.</p>
              ) : (
                <ul className="divide-y">
                  {audit.slice(0, 12).map((entry) => (
                    <li key={entry.id} className="grid gap-x-6 py-3 first:pt-0 last:pb-0 sm:grid-cols-[12rem_minmax(0,1fr)]">
                      <span className="text-note text-muted tabular-nums">{formatTime(entry.at)}</span>
                      <span className="min-w-0 break-words">
                        <span className="font-mono text-note">{entry.action}</span>
                        {entry.detail ? <span className="block text-note text-muted">{entry.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        ) : null}
      </ToolPage>

      {activeConsent ? (
        <Modal
          title={`${activeConsent.summary.capabilityName}?`}
          onClose={() => setActiveConsent(null)}
          actions={
            <>
              <Button variant="secondary" disabled={submitting} onClick={() => void handleDecision(activeConsent, "deny")}>
                Deny and cancel
              </Button>
              <Button disabled={submitting} aria-busy={submitting} onClick={() => void handleDecision(activeConsent, "approve")}>
                Approve and run
              </Button>
            </>
          }
        >
          <p>Approving runs this now, once, with exactly these details. Denying cancels it.</p>
          <CodeBlock>{formatJson(activeConsent.summary.arguments ?? activeConsent.args)}</CodeBlock>
          <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-note">
            {activeConsent.summary.handler ? (
              <>
                <dt>Sent to</dt>
                <dd className="font-mono break-all text-ink">
                  {activeConsent.summary.handler.method} {activeConsent.summary.handler.url}
                </dd>
              </>
            ) : null}
            <dt>Risk</dt>
            <dd className="text-ink">{activeConsent.summary.riskLevel}</dd>
            <dt>Request</dt>
            <dd className="font-mono break-all text-ink">
              {activeConsent.taskId}, step {activeConsent.stepIndex + 1}
            </dd>
            <dt>Expires</dt>
            <dd className="text-ink">{formatTime(activeConsent.expiresAt)}</dd>
          </dl>
          <Field
            id="approver-name"
            label="Your name, for the record"
            placeholder="owner"
            value={approver}
            onChange={(event) => setApprover(event.target.value)}
          />
        </Modal>
      ) : null}

      {toast ? <Toast toast={toast} onDismiss={() => setToast(null)} /> : null}
    </>
  );
}

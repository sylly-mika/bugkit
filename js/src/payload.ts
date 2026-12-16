import type { TimelineEntry } from "./timeline.js";

export const BUG_IMPACTS = ["blocks", "workaround", "cosmetic"] as const;

export type BugImpact = (typeof BUG_IMPACTS)[number];

export const BUG_KINDS = ["bug", "feature"] as const;

export type BugKind = (typeof BUG_KINDS)[number];

export const SUMMARY_LIMIT = 200;

/** What the app's getContext returns: the page, the build and, when it has one, the request id. */
export type BugReportContext = { area: string; version: string; requestId?: string };

/** The 201 body of the intake route (I1), with the intake's follow link in follow_url when it sends one. */
export type BugReportResult = { id: string; number: number; follow_url?: string };

export type BugReportSubmit = (form: FormData) => Promise<BugReportResult>;

/** The follow link as an href: an absolute http or https address, or null. */
export function followHref(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}

/** One report in the intake's list, with the intake's follow link in follow_url when it sends one, and the reader's state in reader_state when the app named the reader. */
export type ReportedIssue = {
  number: number;
  title: string;
  status: string;
  status_category: string;
  reporter_name: string | null;
  reported_at: string;
  updated_at: string;
  follow_url?: string;
  reader_state?: "following" | "can_join" | "waiting" | "no_access";
};

export type JoinState = "following" | "can_join" | "waiting" | "no_access" | "closed" | "unknown";

export type ReportedIssuesPage = {
  data: ReportedIssue[];
  meta: { page: number; per_page: number; total: number; total_pages: number };
  join_state?: JoinState;
};

export type ReportedIssuesList = (page: number) => Promise<ReportedIssuesPage>;

export type ReportedIssuesJoin = () => Promise<void>;

/** What the browser knows, read here so the caller never has to. */
export type BugReportEnvironment = {
  user_agent: string;
  viewport: string;
  at: string;
};

/** How the screenshot was taken, and why it is missing or a redraw. */
export type CaptureRecord = {
  method: "browser" | "redraw" | "none" | "chosen";
  reason?: string;
  error?: string;
  error_message?: string;
  reduced?: boolean;
  elements?: number;
  browser_error?: string;
};

export type BugReportPayload = {
  kind: BugKind;
  summary: string;
  description: string;
  impact: BugImpact;
  context: BugReportContext;
  environment: BugReportEnvironment;
  diagnostics: unknown;
  screenshot: Blob | null;
  capture?: CaptureRecord;
};

/** The intake route's cap on the diagnostics part (I1): 32 KiB of UTF-8. */
export const DIAGNOSTICS_LIMIT_BYTES = 32_768;

export function readEnvironment(): BugReportEnvironment {
  return {
    user_agent: window.navigator.userAgent,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    at: new Date().toISOString(),
  };
}

/** The request id the app has, or undefined when it is missing or blank. The value is returned as given. */
function requestIdOf(context: BugReportContext): string | undefined {
  const id = context.requestId;
  return typeof id === "string" && id.trim() !== "" ? id : undefined;
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * The diagnostics part: the environment and the entries, always valid JSON and
 * at most DIAGNOSTICS_LIMIT_BYTES of UTF-8. Over the limit, the oldest entries
 * go first, so an over-large buffer never costs the reporter the whole report.
 */
function diagnosticsPart(
  environment: BugReportEnvironment,
  diagnostics: unknown,
  capture?: CaptureRecord,
): string {
  const wrap = (entries: unknown) => JSON.stringify({ environment, capture, entries });
  const entries = diagnostics === undefined ? null : diagnostics;

  let json: string;
  try {
    json = wrap(entries);
  } catch {
    return nullEntriesPart(environment, capture);
  }
  if (utf8Bytes(json) <= DIAGNOSTICS_LIMIT_BYTES) return json;

  if (Array.isArray(entries)) {
    for (let dropped = 1; dropped <= entries.length; dropped++) {
      const candidate = wrap(entries.slice(dropped));
      if (utf8Bytes(candidate) <= DIAGNOSTICS_LIMIT_BYTES) return candidate;
    }
  }
  return nullEntriesPart(environment, capture);
}

/**
 * The environment with null entries. When even that is over the limit, the user
 * agent is cut, by whole code points, to the longest prefix that fits.
 */
function nullEntriesPart(environment: BugReportEnvironment, capture?: CaptureRecord): string {
  const wrap = (userAgent: string) =>
    JSON.stringify({
      environment: { ...environment, user_agent: userAgent },
      capture,
      entries: null,
    });
  const chars = Array.from(environment.user_agent);
  const fits = (count: number) =>
    utf8Bytes(wrap(chars.slice(0, count).join(""))) <= DIAGNOSTICS_LIMIT_BYTES;

  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return wrap(chars.slice(0, lo).join(""));
}

export function buildBugReportForm(payload: BugReportPayload): FormData {
  const form = new FormData();

  form.append("kind", payload.kind);
  form.append("summary", payload.summary);
  form.append("description", payload.description);
  form.append("impact", payload.impact);
  form.append("area", payload.context.area);
  // Always sent, even "dev": the intake route reads it as its own part.
  form.append("version", payload.context.version);
  form.append("viewport", payload.environment.viewport);
  const requestId = requestIdOf(payload.context);
  if (requestId !== undefined) form.append("request_id", requestId);
  form.append(
    "diagnostics",
    diagnosticsPart(payload.environment, payload.diagnostics, payload.capture),
  );

  if (payload.screenshot !== null) {
    form.append("screenshot", payload.screenshot, "screenshot.png");
  }

  return form;
}

const TIMELINE_TYPES: ReadonlySet<unknown> = new Set<unknown>(["api", "error", "console", "route", "click"]);

function isTimelineEntry(entry: unknown): entry is TimelineEntry {
  return typeof entry === "object" && entry !== null && TIMELINE_TYPES.has((entry as { type?: unknown }).type);
}

function timelineLines(e: TimelineEntry): string[] {
  switch (e.type) {
    case "api": {
      const id = typeof e.request_id === "string" && e.request_id !== "" ? ` ${e.request_id}` : "";
      return [`  ${e.at} ${e.method} ${e.path} ${e.status} ${e.duration_ms} ms${id}`];
    }
    case "error": {
      const stack = typeof e.stack === "string" ? e.stack.split("\n") : [];
      const lines = stack.map((line) => line.trim()).filter((line) => line !== "");
      return [`  ${e.at} ${e.message} (${e.source})`, ...lines.map((line) => `    ${line}`)];
    }
    case "console":
      return [`  ${e.at} console.${e.level} ${e.message}`];
    case "route":
      return [`  ${e.at} route ${e.path}`];
    case "click":
      return [`  ${e.at} click ${e.selector} "${e.label}"`];
  }
}

function diagnosticLines(entry: unknown): string[] | null {
  if (isTimelineEntry(entry)) return timelineLines(entry);
  if (typeof entry === "object" && entry !== null && "status" in entry) {
    const e = entry as Record<string, unknown>;
    return [`  ${e.at} ${e.method} ${e.path} ${e.status} ${e.request_id}`];
  }
  if (typeof entry === "object" && entry !== null && "message" in entry) {
    const e = entry as Record<string, unknown>;
    return [`  ${e.at} ${e.message} (${e.source})`];
  }
  const json = jsonLine(entry);
  return json === null ? null : [json];
}

function jsonLine(value: unknown): string | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : `  ${json}`;
  } catch {
    return null;
  }
}

/**
 * The failure path's payload. A network blip must never silently eat somebody's
 * report, so everything they typed and everything the buffer holds has to be
 * copyable as one block of text they can paste into chat.
 */
export function reportAsText(payload: BugReportPayload): string {
  const { context, environment } = payload;
  const requestId = requestIdOf(context);
  const summary = payload.summary.trim();
  const lines = [
    ...(summary === "" ? [] : [summary, ""]),
    payload.description,
    "",
    `Kind: ${payload.kind}`,
    `Impact: ${payload.impact}`,
    `Page: ${context.area}`,
    `Version: ${context.version}`,
  ];
  if (requestId !== undefined) lines.push(`Request id: ${requestId}`);
  lines.push(
    `Browser: ${environment.user_agent}`,
    `Viewport: ${environment.viewport}`,
    `At: ${environment.at}`,
  );

  const diagnostics = payload.diagnostics;
  if (Array.isArray(diagnostics)) {
    if (diagnostics.length > 0) {
      lines.push("", "Diagnostics:");
      for (const entry of diagnostics) {
        const entryLines = diagnosticLines(entry);
        if (entryLines === null) lines.push("  [entry could not be written as JSON]");
        else lines.push(...entryLines);
      }
    }
  } else if (diagnostics !== null && diagnostics !== undefined) {
    const line = jsonLine(diagnostics);
    if (line !== null) lines.push("", "Diagnostics:", line);
  }

  return lines.join("\n");
}

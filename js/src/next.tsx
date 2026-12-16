"use client";

import type { ReactElement } from "react";
import { BugReportButton, type BugReportButtonProps } from "./BugReportButton.js";
import type {
  BugReportContext,
  BugReportResult,
  ReportedIssuesJoin,
  ReportedIssuesList,
  ReportedIssuesPage,
} from "./payload.js";

export type { BugReportClassNames } from "./theme.js";

const REPORTS_TIMEOUT_MS = 30_000;
const FILING_FAILED = "The report could not be filed. Copy it and try again.";

export type BugReportProps = Omit<BugReportButtonProps, "submit" | "getContext"> & {
  endpoint?: string;
  init?: RequestInit | (() => RequestInit | Promise<RequestInit>);
  version?: string;
  getContext?: () => BugReportContext;
  reportsEndpoint?: string;
  joinEndpoint?: string;
};

/**
 * BugReport is the launcher and dialog wired to a server route. It posts the
 * report to `endpoint` (default `/api/bug-report`) with `init` merged into the
 * request, and shows the number the server files it under or the server's
 * sentence when it refuses.
 */
export function BugReport({
  endpoint = "/api/bug-report",
  init,
  version,
  getContext,
  reportsEndpoint,
  joinEndpoint,
  ...rest
}: BugReportProps): ReactElement {
  const submit = async (form: FormData): Promise<BugReportResult> => {
    const resolvedInit = typeof init === "function" ? await init() : (init ?? {});
    const response = await fetch(endpoint, { ...resolvedInit, method: "POST", body: form });
    const body = (await response.json().catch(() => null)) as
      | { id?: string; number?: number; follow_url?: unknown; detail?: unknown }
      | null;
    if (response.ok && body) {
      const result: BugReportResult = { id: body.id as string, number: body.number as number };
      if (typeof body.follow_url === "string" && body.follow_url !== "") {
        result.follow_url = body.follow_url;
      }
      return result;
    }
    const detail = body?.detail;
    throw new Error(typeof detail === "string" && detail !== "" ? detail : FILING_FAILED);
  };

  const timedFetch = async <T,>(
    url: string,
    method: "GET" | "POST",
    read: (response: Response) => Promise<T>,
  ): Promise<T> => {
    const resolvedInit = typeof init === "function" ? await init() : (init ?? {});
    const hostSignal = resolvedInit.signal ?? undefined;
    const controller = new AbortController();
    // WHY: a host that never answers would leave "Loading reports…" on screen forever.
    const timer = setTimeout(() => controller.abort(), REPORTS_TIMEOUT_MS);
    let signal = controller.signal;
    let detach = () => {};
    if (hostSignal !== undefined && typeof AbortSignal.any === "function") {
      signal = AbortSignal.any([hostSignal, controller.signal]);
    } else if (hostSignal !== undefined) {
      const onHostAbort = () => controller.abort(hostSignal.reason);
      if (hostSignal.aborted) onHostAbort();
      else hostSignal.addEventListener("abort", onHostAbort, { once: true });
      detach = () => hostSignal.removeEventListener("abort", onHostAbort);
    }
    try {
      return await read(await fetch(url, { ...resolvedInit, method, signal }));
    } finally {
      clearTimeout(timer);
      detach();
    }
  };

  const listReports: ReportedIssuesList = async (page) =>
    timedFetch(`${reportsEndpoint}?page=${page}`, "GET", async (response) => {
      if (!response.ok) throw new Error(`bugkit: reports answered ${response.status}`);
      return (await response.json()) as ReportedIssuesPage;
    });

  const requestJoin: ReportedIssuesJoin = async () =>
    timedFetch(`${joinEndpoint}`, "POST", async (response) => {
      if (!response.ok) throw new Error(`bugkit: join answered ${response.status}`);
    });

  return (
    <BugReportButton
      {...rest}
      submit={submit}
      getContext={getContext ?? (() => ({ area: window.location.pathname, version: version ?? "" }))}
      {...(reportsEndpoint !== undefined ? { listReports } : {})}
      {...(joinEndpoint !== undefined ? { requestJoin } : {})}
    />
  );
}

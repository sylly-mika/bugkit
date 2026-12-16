import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatPage, reportedStatusText, type ReportedStatusLabels, type ResolvedBugReportLabels } from "./labels.js";
import {
  followHref,
  type JoinState,
  type ReportedIssue,
  type ReportedIssuesJoin,
  type ReportedIssuesList,
} from "./payload.js";
import { VISUALLY_HIDDEN, partProps, type BugReportClassNames } from "./theme.js";

const TITLE_ID = "bug-report-title";

type View = {
  state: "loading" | "failed" | "ready";
  page: number;
  pages: number;
  data: ReportedIssue[];
  joinState?: JoinState;
};

type JoinPhase = "idle" | "sending" | "sent" | "failed";

export type RowAction = { href: string; label: string } | { text: string } | null;

export function rowAction(
  issue: ReportedIssue,
  labels: Pick<ResolvedBugReportLabels, "reportsOpen" | "reportsFollow" | "reportsWaiting" | "reportsNoAccess">,
): RowAction {
  switch (issue.reader_state) {
    case "following": {
      const href = followHref(issue.follow_url);
      return href !== null ? { href, label: labels.reportsOpen } : null;
    }
    case "can_join": {
      const href = followHref(issue.follow_url);
      return href !== null ? { href, label: labels.reportsFollow } : null;
    }
    case "waiting":
      return { text: labels.reportsWaiting };
    case "no_access":
      return { text: labels.reportsNoAccess };
    default: {
      const href = followHref(issue.follow_url);
      return href !== null ? { href, label: labels.reportsOpen } : null;
    }
  }
}

export function ReportedIssuesPanel(props: {
  listReports: ReportedIssuesList;
  labels: ResolvedBugReportLabels;
  statusLabels?: ReportedStatusLabels;
  classNames?: BugReportClassNames;
  requestJoin?: ReportedIssuesJoin;
  onClose: () => void;
}) {
  const { listReports, labels, statusLabels, classNames, requestJoin, onClose } = props;
  const [view, setView] = useState<View>({ state: "loading", page: 1, pages: 1, data: [] });
  const [joinPhase, setJoinPhase] = useState<JoinPhase>("idle");
  const requests = useRef(0);
  const alive = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const joinLine = useRef<HTMLParagraphElement>(null);

  function load(page: number) {
    const ticket = ++requests.current;
    setView((previous) => ({ ...previous, state: "loading", page }));
    listReports(page).then(
      (answer) => {
        // WHY: an answer for a page no longer wanted would show the wrong page under the pager.
        if (!alive.current || ticket !== requests.current) return;
        setView({ state: "ready", page, pages: answer.meta.total_pages, data: answer.data, joinState: answer.join_state });
      },
      () => {
        if (!alive.current || ticket !== requests.current) return;
        setView((previous) => ({ ...previous, state: "failed", page }));
      },
    );
  }

  function sendJoin(join: ReportedIssuesJoin) {
    setJoinPhase("sending");
    join().then(
      () => {
        if (alive.current) setJoinPhase("sent");
      },
      () => {
        if (alive.current) setJoinPhase("failed");
      },
    );
  }

  useEffect(() => {
    alive.current = true;
    load(1);
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (joinPhase === "sent" || joinPhase === "failed") joinLine.current?.focus({ preventScroll: true });
  }, [joinPhase]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // WHY: the host's own Escape handler listens on the document and must not close with the panel.
      event.stopImmediatePropagation();
      onClose();
    };
    // WHY: capture phase, so it runs before the page's window listeners; bubble-phase stopping comes too late.
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  const dialog = (
    <div {...partProps(classNames, "overlay")} role="dialog" aria-modal="true" aria-labelledby={TITLE_ID}>
      <div {...partProps(classNames, "panel")}>
        <header {...partProps(classNames, "header")}>
          <h2 id={TITLE_ID} {...partProps(classNames, "title")}>
            {labels.reportedIssues}
          </h2>
          <button
            ref={closeButton}
            type="button"
            {...partProps(classNames, "secondary-button")}
            onClick={onClose}
          >
            {labels.close}
          </button>
        </header>
        {view.joinState === "can_join" && requestJoin ? (
          joinPhase === "sent" ? (
            <p ref={joinLine} role="status" tabIndex={-1} {...partProps(classNames, "muted")}>
              {labels.reportsJoinSent}
            </p>
          ) : (
            <>
              <button
                type="button"
                {...partProps(classNames, "secondary-button")}
                disabled={joinPhase === "sending"}
                onClick={() => sendJoin(requestJoin)}
              >
                {labels.reportsJoin}
              </button>
              {joinPhase === "failed" ? (
                <p ref={joinLine} role="alert" tabIndex={-1} {...partProps(classNames, "error")}>
                  {labels.reportsJoinFailed}
                </p>
              ) : null}
            </>
          )
        ) : view.joinState === "following" ? (
          <p {...partProps(classNames, "muted")}>{labels.reportsJoinFollowing}</p>
        ) : view.joinState === "waiting" ? (
          <p {...partProps(classNames, "muted")}>{labels.reportsJoinWaiting}</p>
        ) : view.joinState === "no_access" ? (
          <p {...partProps(classNames, "muted")}>{labels.reportsJoinNoAccess}</p>
        ) : null}
        {view.state === "loading" ? (
          <p role="status" {...partProps(classNames, "muted")}>
            {labels.reportsLoading}
          </p>
        ) : view.state === "failed" ? (
          <>
            <p role="alert" {...partProps(classNames, "error")}>
              {labels.reportsFailed}
            </p>
            <button
              type="button"
              {...partProps(classNames, "secondary-button")}
              onClick={() => load(view.page)}
            >
              {labels.reportsRetry}
            </button>
          </>
        ) : view.data.length === 0 ? (
          <p {...partProps(classNames, "muted")}>{labels.reportsEmpty}</p>
        ) : (
          <table {...partProps(classNames, "reports-table")}>
            <thead>
              <tr>
                <th scope="col">{labels.reportsColumnTitle}</th>
                <th scope="col">{labels.reportsColumnStatus}</th>
                <th scope="col">{labels.reportsColumnReporter}</th>
                <th scope="col">{labels.reportsColumnReported}</th>
                <th scope="col">{labels.reportsColumnChanged}</th>
              </tr>
            </thead>
            <tbody>
              {view.data.map((issue) => {
                const action = rowAction(issue, labels);
                return (
                  <tr key={issue.number}>
                    <td>
                      {`#${issue.number} ${issue.title}`}
                      {action !== null && "href" in action ? (
                        <>
                          {" "}
                          <a href={action.href} target="_blank" rel="noopener noreferrer" {...partProps(classNames, "link")}>
                            {action.label}
                            {" "}
                            <span style={VISUALLY_HIDDEN}>{labels.followReportNote}</span>
                          </a>
                        </>
                      ) : action !== null && "text" in action ? (
                        <>
                          {" "}
                          <span {...partProps(classNames, "muted")}>{action.text}</span>
                        </>
                      ) : null}
                    </td>
                    <td>
                      <span
                        {...partProps(classNames, "reports-status")}
                        data-category={issue.status_category}
                      >
                        {reportedStatusText(issue, statusLabels)}
                      </span>
                    </td>
                    <td>{issue.reporter_name ?? labels.reportsUnknownReporter}</td>
                    <td>
                      <time dateTime={issue.reported_at}>{formatDate(issue.reported_at)}</time>
                    </td>
                    <td>
                      <time dateTime={issue.updated_at}>{formatDate(issue.updated_at)}</time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {view.pages > 1 ? (
          <div {...partProps(classNames, "reports-pager")}>
            <button
              type="button"
              {...partProps(classNames, "secondary-button")}
              disabled={view.page <= 1}
              onClick={() => load(view.page - 1)}
            >
              {labels.reportsPrevious}
            </button>
            <span>{formatPage(labels.reportsPage, view.page, view.pages)}</span>
            <button
              type="button"
              {...partProps(classNames, "secondary-button")}
              disabled={view.page >= view.pages}
              onClick={() => load(view.page + 1)}
            >
              {labels.reportsNext}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
  return createPortal(dialog, document.body);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  // WHY: Intl throws a RangeError on an invalid date, so the raw string is shown instead.
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

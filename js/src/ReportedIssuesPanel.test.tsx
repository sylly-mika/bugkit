import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BugReportButtonProps } from "./BugReportButton.js";
import { BugReportButton } from "./BugReportButton.js";
import { defaultLabels } from "./labels.js";
import type { JoinState, ReportedIssue, ReportedIssuesPage } from "./payload.js";

const getContext = () => ({ area: "/projects/7/board", version: "3862535" });
const launcherName = `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}`;

const login: ReportedIssue = {
  number: 12,
  title: "Login fails",
  status: "Done",
  status_category: "done",
  reporter_name: "Ana",
  reported_at: "2026-10-01T09:00:00Z",
  updated_at: "2026-10-02T09:00:00Z",
};

const old: ReportedIssue = {
  number: 11,
  title: "Old",
  status: "Received",
  status_category: "triage",
  reporter_name: null,
  reported_at: "2026-09-01T09:00:00Z",
  updated_at: "2026-09-03T09:00:00Z",
};

const TASK_URL = "https://tasks.example.test/w/demo/tasks/WEB-12";
const linked: ReportedIssue = { ...login, follow_url: TASK_URL };
const openName = `${defaultLabels.reportsOpen} ${defaultLabels.followReportNote}`;
const FOLLOW_URL = "https://tasks.example.test/follow-report/demo/WEB-12";
const followName = `${defaultLabels.reportsFollow} ${defaultLabels.followReportNote}`;

const three: ReportedIssue = { ...login, number: 3, title: "Three", reporter_name: "Ben" };
const two: ReportedIssue = { ...login, number: 2, title: "Two", reporter_name: "Cy" };

const answer = (data: ReportedIssue[], meta: ReportedIssuesPage["meta"]): ReportedIssuesPage => ({ data, meta });

const joinPage = (joinState?: JoinState) =>
  vi.fn(async (_page: number): Promise<ReportedIssuesPage> => ({
    ...answer([login], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    join_state: joinState,
  }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderButton(props: Partial<BugReportButtonProps> = {}) {
  render(<BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} {...props} />);
}

async function openReports(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: launcherName }));
  await user.click(await screen.findByRole("menuitem", { name: "Reported issues" }));
  return screen.findByRole("dialog", { name: "Reported issues" });
}

afterEach(() => {
  cleanup();
});

describe("ReportedIssuesPanel", () => {
  it("shows the reports, newest first as given", async () => {
    const user = userEvent.setup();
    const pending = deferred<ReportedIssuesPage>();
    const listReports = vi.fn((_page: number) => pending.promise);
    renderButton({ listReports });

    const dialog = await openReports(user);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Loading reports…");

    await act(async () => pending.resolve(answer([login, old], { page: 1, per_page: 20, total: 2, total_pages: 1 })));

    const rows = within(within(dialog).getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const [first, second] = rows.map((row) => within(row).getAllByRole("cell"));

    expect(first[0].textContent).toBe("#12 Login fails");
    const status = first[1].querySelector('[data-bugkit="reports-status"]');
    expect(status?.textContent).toBe("Done");
    expect(status).toHaveAttribute("data-category", "done");
    expect(first[2].textContent).toBe("Ana");
    expect(first[3].querySelector("time")).toHaveAttribute("datetime", login.reported_at);
    expect(first[4].querySelector("time")).toHaveAttribute("datetime", login.updated_at);

    expect(second[0].textContent).toBe("#11 Old");
    expect(second[2].textContent).toBe("Unknown");

    expect(within(dialog).queryByRole("button", { name: "Previous" })).toBeNull();
    expect(listReports.mock.calls).toEqual([[1]]);
  });

  it("links a row with a web follow_url to its report page in a new window", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([linked, old], { page: 1, per_page: 20, total: 2, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    const table = await within(dialog).findByRole("table");
    const [first, second] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell"));

    const link = within(first[0]).getByRole("link", { name: openName });
    expect(link).toHaveAttribute("href", TASK_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(first[0].textContent).toBe(`#12 Login fails ${openName}`);
    expect(first).toHaveLength(5);
    expect(within(second[0]).queryByRole("link")).toBeNull();
    expect(second[0].textContent).toBe("#11 Old");
    expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  });

  it.each([
    { name: "a script address", value: "javascript:alert(1)" },
    { name: "another protocol", value: "ftp://tasks.example.test/w/demo/tasks/WEB-12" },
    { name: "a path without a host", value: "/w/demo/tasks/WEB-12" },
    { name: "empty", value: "" },
    { name: "not a string", value: 42 as unknown as string },
  ])("shows no link for a follow_url that is $name", async ({ value }) => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([{ ...login, follow_url: value }], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    expect(within(dialog).queryByRole("link")).toBeNull();
    const row = within(within(dialog).getByRole("table")).getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")[0].textContent).toBe("#12 Login fails");
  });

  it("gives the link the host's label and class", async () => {
    const user = userEvent.setup();
    const labels = { reportsOpen: "Open in Ino Tasks" };
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([linked], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports, labels, classNames: { link: "app-link" } });

    const dialog = await openReports(user);
    const link = await within(dialog).findByRole("link", {
      name: `${labels.reportsOpen} ${defaultLabels.followReportNote}`,
    });
    expect(link).toHaveClass("app-link");
    expect(link).toHaveAttribute("data-bugkit", "link");
    expect(link).toHaveAttribute("href", TASK_URL);
    expect(within(dialog).queryByRole("link", { name: openName })).toBeNull();
  });

  it("tells screen readers the host's new-window note on the link", async () => {
    const user = userEvent.setup();
    const labels = { reportsOpen: "Atvērt ziņojumu", followReportNote: "Atveras jaunā logā." };
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([linked], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports, labels });

    const dialog = await openReports(user);
    const link = await within(dialog).findByRole("link", {
      name: `${labels.reportsOpen} ${labels.followReportNote}`,
    });
    expect(link).toHaveAttribute("href", TASK_URL);
    expect(within(dialog).queryByText(defaultLabels.followReportNote)).toBeNull();
  });

  it("tells screen readers the link opens a new window, with no visible note on the row", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([linked], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    const link = await within(dialog).findByRole("link", { name: openName });
    const hidden = link.querySelector("span");
    expect(hidden?.textContent).toBe(defaultLabels.followReportNote);
    expect(hidden).toHaveStyle({ position: "absolute", width: "1px", height: "1px", overflow: "hidden" });
    expect(within(dialog).getAllByText(defaultLabels.followReportNote)).toEqual([hidden]);
  });

  it.each([
    {
      state: "following",
      shows: "an open link",
      issue: { ...login, reader_state: "following" as const, follow_url: TASK_URL },
      link: { name: openName, href: TASK_URL },
      cell: `#12 Login fails ${openName}`,
    },
    {
      state: "can_join",
      shows: "a follow link",
      issue: { ...login, reader_state: "can_join" as const, follow_url: FOLLOW_URL },
      link: { name: followName, href: FOLLOW_URL },
      cell: `#12 Login fails ${followName}`,
    },
    {
      state: "waiting",
      shows: "the waiting text",
      issue: { ...login, reader_state: "waiting" as const, follow_url: TASK_URL },
      link: null,
      cell: "#12 Login fails Waiting for approval",
    },
    {
      state: "no_access",
      shows: "the no-access text",
      issue: { ...login, reader_state: "no_access" as const, follow_url: TASK_URL },
      link: null,
      cell: "#12 Login fails No access",
    },
  ])("shows a $state row as $shows", async ({ issue, link, cell }) => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([issue], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    const table = await within(dialog).findByRole("table");
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")[0].textContent).toBe(cell);
    if (link === null) {
      expect(within(dialog).queryByRole("link")).toBeNull();
      return;
    }
    const anchor = within(dialog).getByRole("link", { name: link.name });
    expect(anchor).toHaveAttribute("href", link.href);
    expect(anchor).toHaveAttribute("target", "_blank");
    expect(anchor).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  });

  it.each([
    {
      state: "following",
      name: "a script address",
      issue: { ...login, reader_state: "following" as const, follow_url: "javascript:alert(1)" },
    },
    {
      state: "can_join",
      name: "a script address",
      issue: { ...login, reader_state: "can_join" as const, follow_url: "javascript:alert(1)" },
    },
    { state: "can_join", name: "absent", issue: { ...login, reader_state: "can_join" as const } },
  ])("shows nothing for a $state row whose follow_url is $name", async ({ issue }) => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([issue], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    expect(within(dialog).queryByRole("link")).toBeNull();
    const row = within(within(dialog).getByRole("table")).getAllByRole("row")[1];
    expect(within(row).getAllByRole("cell")[0].textContent).toBe("#12 Login fails");
  });

  it("shows today's link for a row whose reader_state it does not know", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer(
        [
          { ...linked, reader_state: "pending" as unknown as ReportedIssue["reader_state"] },
          { ...old, reader_state: "pending" as unknown as ReportedIssue["reader_state"] },
        ],
        { page: 1, per_page: 20, total: 2, total_pages: 1 },
      ),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    const table = await within(dialog).findByRole("table");
    const [first, second] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell"));
    const link = within(first[0]).getByRole("link", { name: openName });
    expect(link).toHaveAttribute("href", TASK_URL);
    expect(second[0].textContent).toBe("#11 Old");
    expect(within(dialog).getAllByRole("link")).toHaveLength(1);
  });

  it("shows the host's labels for the follow, waiting and no-access rows", async () => {
    const user = userEvent.setup();
    const labels = {
      reportsFollow: "Sekot ziņojumam",
      reportsWaiting: "Gaida apstiprinājumu",
      reportsNoAccess: "Nav piekļuves",
    };
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer(
        [
          { ...three, reader_state: "can_join", follow_url: FOLLOW_URL },
          { ...two, reader_state: "waiting" },
          { ...login, reader_state: "no_access" },
        ],
        { page: 1, per_page: 20, total: 3, total_pages: 1 },
      ),
    );
    renderButton({ listReports, labels });

    const dialog = await openReports(user);
    const table = await within(dialog).findByRole("table");
    const [, second, third] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell"));
    const link = within(dialog).getByRole("link", { name: `Sekot ziņojumam ${defaultLabels.followReportNote}` });
    expect(link).toHaveAttribute("href", FOLLOW_URL);
    expect(second[0].textContent).toBe("#2 Two Gaida apstiprinājumu");
    expect(third[0].textContent).toBe("#12 Login fails Nav piekļuves");
    expect(within(dialog).queryByText("Waiting for approval")).toBeNull();
    expect(within(dialog).queryByText("No access")).toBeNull();
    expect(within(dialog).queryByRole("link", { name: followName })).toBeNull();
  });

  it("marks a state text with the muted part and the host's class", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer(
        [
          { ...two, reader_state: "waiting" },
          { ...login, reader_state: "can_join", follow_url: FOLLOW_URL },
        ],
        { page: 1, per_page: 20, total: 2, total_pages: 1 },
      ),
    );
    renderButton({ listReports, classNames: { muted: "app-muted", link: "app-link" } });

    const dialog = await openReports(user);
    const text = await within(dialog).findByText("Waiting for approval");
    expect(text).toHaveAttribute("data-bugkit", "muted");
    expect(text).toHaveClass("app-muted");
    const link = within(dialog).getByRole("link", { name: followName });
    expect(link).toHaveAttribute("data-bugkit", "link");
    expect(link).toHaveClass("app-link");
  });

  it("pages through the reports", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (page: number): Promise<ReportedIssuesPage> =>
      page === 1
        ? answer([three], { page: 1, per_page: 1, total: 2, total_pages: 2 })
        : answer([two], { page: 2, per_page: 1, total: 2, total_pages: 2 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#3 Three");
    expect(within(dialog).getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(within(dialog).getByText("Page 1 of 2")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    await within(dialog).findByText("#2 Two");
    expect(within(dialog).getByText("Page 2 of 2")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Next" })).toBeDisabled();
    expect(listReports.mock.calls).toEqual([[1], [2]]);
  });

  it("drops an answer for a page no longer wanted", async () => {
    const user = userEvent.setup();
    const pageTwo = deferred<ReportedIssuesPage>();
    const listReports = vi.fn((page: number) =>
      page === 2 ? pageTwo.promise : Promise.resolve(answer([three], { page: 1, per_page: 1, total: 2, total_pages: 2 })),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#3 Three");

    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    await user.click(within(dialog).getByRole("button", { name: "Previous" }));
    await within(dialog).findByText("#3 Three");

    await act(async () => pageTwo.resolve(answer([two], { page: 2, per_page: 1, total: 2, total_pages: 2 })));

    expect(within(dialog).getByText("#3 Three")).toBeInTheDocument();
    expect(within(dialog).queryByText("#2 Two")).toBeNull();
    expect(within(dialog).getByText("Page 1 of 2")).toBeInTheDocument();
  });

  it("shows a failure without the error's own text", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> => {
      throw new Error("secret detail");
    });
    renderButton({ listReports });

    const dialog = await openReports(user);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The reports could not be loaded.");
    expect(dialog.textContent).not.toContain("secret detail");
  });

  it("retries a first load that failed, and loads the list on Try again", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> => {
      calls += 1;
      if (calls === 1) throw new Error("secret detail");
      return answer([login], { page: 1, per_page: 20, total: 1, total_pages: 1 });
    });
    renderButton({ listReports });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: "Try again" }));

    expect(await within(dialog).findByText("#12 Login fails")).toBeInTheDocument();
    expect(listReports.mock.calls).toEqual([[1], [1]]);
  });

  it("retries the page that failed, not the first page", async () => {
    const user = userEvent.setup();
    let pageTwoCalls = 0;
    const listReports = vi.fn(async (page: number): Promise<ReportedIssuesPage> => {
      if (page === 1) return answer([three], { page: 1, per_page: 1, total: 2, total_pages: 2 });
      pageTwoCalls += 1;
      if (pageTwoCalls === 1) throw new Error("secret detail");
      return answer([two], { page: 2, per_page: 1, total: 2, total_pages: 2 });
    });
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#3 Three");
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    await user.click(await within(dialog).findByRole("button", { name: "Try again" }));

    expect(await within(dialog).findByText("#2 Two")).toBeInTheDocument();
    expect(listReports.mock.calls).toEqual([[1], [2], [2]]);
  });

  it("shows an empty list", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([], { page: 1, per_page: 20, total: 0, total_pages: 0 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    expect(await within(dialog).findByText("No reports yet. Reports you send show here with their status.")).toBeInTheDocument();
  });

  it("closes on Close and on Escape, returning focus to the launcher, and Escape does not reach the host", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([], { page: 1, per_page: 20, total: 0, total_pages: 0 }),
    );
    renderButton({ listReports });
    const launcher = screen.getByRole("button", { name: launcherName });

    const dialog = await openReports(user);
    await within(dialog).findByText("No reports yet. Reports you send show here with their status.");
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(launcher).toHaveFocus();

    const hostKeys = vi.fn();
    document.addEventListener("keydown", hostKeys);
    try {
      await openReports(user);
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(launcher).toHaveFocus();
      expect(hostKeys.mock.calls.some(([event]) => event.key === "Escape")).toBe(false);
    } finally {
      document.removeEventListener("keydown", hostKeys);
    }
  });

  it("shows the host's status label over the default, and the status name for an unknown category", async () => {
    const user = userEvent.setup();
    const waiting: ReportedIssue = { ...old, number: 10, title: "Other", status: "Waiting", status_category: "awaiting" };
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([login, waiting], { page: 1, per_page: 20, total: 2, total_pages: 1 }),
    );
    renderButton({ listReports, statusLabels: { done: "Shipped" } });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    const statuses = dialog.querySelectorAll<HTMLElement>('[data-bugkit="reports-status"]');
    expect(statuses[0].textContent).toBe("Shipped");
    expect(statuses[0]).toHaveAttribute("data-category", "done");
    expect(statuses[1].textContent).toBe("Waiting");
  });

  it("shows the default text of each status category", async () => {
    const user = userEvent.setup();
    const statuses: ReportedIssue[] = [
      { ...old, number: 1, title: "A", status: "Triage", status_category: "triage" },
      { ...old, number: 2, title: "B", status: "Todo", status_category: "todo" },
      { ...old, number: 3, title: "C", status: "Doing", status_category: "in_progress" },
      { ...old, number: 4, title: "D", status: "Done", status_category: "done" },
      { ...old, number: 5, title: "E", status: "Cancelled", status_category: "cancelled" },
    ];
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer(statuses, { page: 1, per_page: 20, total: 5, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#1 A");
    const texts = Array.from(dialog.querySelectorAll<HTMLElement>('[data-bugkit="reports-status"]'), (el) => el.textContent);
    expect(texts).toEqual(["Received", "Planned", "In progress", "Done", "Closed"]);
  });

  it("moves focus to Close when it opens", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([], { page: 1, per_page: 20, total: 0, total_pages: 0 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("shows each date formatted for the reader, with the ISO time as its datetime", async () => {
    const user = userEvent.setup();
    const listReports = vi.fn(async (_page: number): Promise<ReportedIssuesPage> =>
      answer([login], { page: 1, per_page: 20, total: 1, total_pages: 1 }),
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    const formatted = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));
    const times = dialog.querySelectorAll("time");
    expect(times[0].textContent).toBe(formatted(login.reported_at));
    expect(times[1].textContent).toBe(formatted(login.updated_at));
    expect(times[0]).toHaveAttribute("datetime", login.reported_at);
  });

  it("offers no Reported issues item without listReports", async () => {
    const user = userEvent.setup();
    renderButton();

    await user.click(screen.getByRole("button", { name: launcherName }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Reported issues" })).toBeNull();
  });

  it.each<[JoinState | undefined, string | null]>([
    ["following", defaultLabels.reportsJoinFollowing],
    ["waiting", defaultLabels.reportsJoinWaiting],
    ["no_access", defaultLabels.reportsJoinNoAccess],
    ["closed", null],
    ["unknown", null],
    [undefined, null],
  ])("shows the reader's join line for join_state %s", async (joinState, line) => {
    const user = userEvent.setup();
    renderButton({ listReports: joinPage(joinState), requestJoin: vi.fn(async () => undefined) });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    expect(within(dialog).queryByRole("button", { name: defaultLabels.reportsJoin })).toBeNull();
    for (const text of [defaultLabels.reportsJoinFollowing, defaultLabels.reportsJoinWaiting, defaultLabels.reportsJoinNoAccess]) {
      expect(within(dialog).queryByText(text) !== null).toBe(text === line);
    }
  });

  it("offers no join button without requestJoin", async () => {
    const user = userEvent.setup();
    renderButton({ listReports: joinPage("can_join") });

    const dialog = await openReports(user);
    await within(dialog).findByText("#12 Login fails");
    expect(within(dialog).queryByRole("button", { name: defaultLabels.reportsJoin })).toBeNull();
  });

  it("sends the join request once and shows the sent line", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const requestJoin = vi.fn((): Promise<void> => pending.promise);
    renderButton({ listReports: joinPage("can_join"), requestJoin });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: defaultLabels.reportsJoin }));
    expect(requestJoin).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: defaultLabels.reportsJoin })).toBeDisabled();

    await act(async () => pending.resolve());
    expect(within(dialog).getByRole("status")).toHaveTextContent(defaultLabels.reportsJoinSent);
    expect(within(dialog).queryByRole("button", { name: defaultLabels.reportsJoin })).toBeNull();
  });

  it("moves focus to the sent line after a press", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const requestJoin = vi.fn((): Promise<void> => pending.promise);
    renderButton({ listReports: joinPage("can_join"), requestJoin });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: defaultLabels.reportsJoin }));
    await act(async () => pending.resolve());
    expect(within(dialog).getByRole("status")).toHaveFocus();
  });

  it("shows a join failure and lets the reader press again", async () => {
    const user = userEvent.setup();
    const requestJoin = vi.fn(async (): Promise<void> => {
      throw new Error("bugkit: join answered 502");
    });
    renderButton({ listReports: joinPage("can_join"), requestJoin });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: defaultLabels.reportsJoin }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(defaultLabels.reportsJoinFailed);
    expect(within(dialog).getByRole("button", { name: defaultLabels.reportsJoin })).toBeEnabled();

    await user.click(within(dialog).getByRole("button", { name: defaultLabels.reportsJoin }));
    expect(requestJoin).toHaveBeenCalledTimes(2);
  });

  it("shows the host's join labels", async () => {
    const user = userEvent.setup();
    renderButton({
      listReports: joinPage("can_join"),
      requestJoin: vi.fn(async () => undefined),
      labels: { reportsJoin: "Join here", reportsJoinSent: "Mail sent." },
    });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: "Join here" }));
    expect(await within(dialog).findByRole("status")).toHaveTextContent("Mail sent.");
  });

  it("keeps the join line while a later page loads", async () => {
    const user = userEvent.setup();
    const pending = deferred<ReportedIssuesPage>();
    const listReports = vi.fn((page: number): Promise<ReportedIssuesPage> =>
      page === 1
        ? Promise.resolve({ ...answer([three], { page: 1, per_page: 1, total: 2, total_pages: 2 }), join_state: "following" })
        : pending.promise,
    );
    renderButton({ listReports });

    const dialog = await openReports(user);
    await within(dialog).findByText("#3 Three");
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Loading reports…");
    expect(within(dialog).getByText(defaultLabels.reportsJoinFollowing)).toBeInTheDocument();
  });

  it("starts the join afresh after the panel closes mid-request", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const requestJoin = vi.fn((): Promise<void> => pending.promise);
    renderButton({ listReports: joinPage("can_join"), requestJoin });

    const dialog = await openReports(user);
    await user.click(await within(dialog).findByRole("button", { name: defaultLabels.reportsJoin }));
    await user.click(within(dialog).getByRole("button", { name: defaultLabels.close }));
    await act(async () => pending.resolve());

    const reopened = await openReports(user);
    expect(await within(reopened).findByRole("button", { name: defaultLabels.reportsJoin })).toBeEnabled();
    expect(within(reopened).queryByText(defaultLabels.reportsJoinSent)).toBeNull();
    expect(requestJoin).toHaveBeenCalledTimes(1);
  });
});

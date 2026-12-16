import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { toPng } from "html-to-image";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BugReport } from "./next.js";
import { defaultLabels } from "./labels.js";

vi.mock("html-to-image", () => ({ toPng: vi.fn() }));

const toPngMock = vi.mocked(toPng);

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function fileAReport(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
  await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));
  await user.type(await screen.findByLabelText(defaultLabels.summaryLabel), "Summary");
  await user.type(await screen.findByLabelText(defaultLabels.bug.descriptionLabel), "Broken save");
  await user.click(screen.getByRole("button", { name: defaultLabels.bug.send }));
}

beforeEach(() => {
  toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BugReport", () => {
  it("C1: posts to its endpoint with init and shows the filed number", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer(201, { id: "a", number: 7 }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BugReport
        endpoint="/x"
        init={{ credentials: "include", headers: { Authorization: "Bearer t" } }}
        version="v9"
      />,
    );
    await fileAReport(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/x");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      headers: { Authorization: "Bearer t" },
    });
    const form = init?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("area")).toBe(window.location.pathname);
    expect(form.get("version")).toBe("v9");
    expect(
      await screen.findByText("Report sent. Its number is #7. The team will look at it next.", { selector: '[data-bugkit="notice-text"]' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("C2: shows the server's sentence when the answer is refused", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      answer(422, { detail: "An area is required." }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const init = vi.fn(async () => ({ headers: { Authorization: "Bearer t2" } }));

    render(<BugReport init={init} />);
    await fileAReport(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, requestInit] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/bug-report");
    expect(requestInit).toMatchObject({ headers: { Authorization: "Bearer t2" } });
    expect(init).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("An area is required.")).toBeInTheDocument();
  });

  it("C3: shows the plain sentence under the failure title when the refusal has no detail", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, _init?: RequestInit) => answer(500, { title: "Internal Server Error" })),
    );

    render(<BugReport />);
    await fileAReport(user);

    const line = await screen.findByText("The report could not be filed. Copy it and try again.");
    expect(line.closest('[role="alert"]')).toHaveTextContent(defaultLabels.failureTitle);
    expect(screen.queryByText(/HTTP \d/)).toBeNull();
  });

  it("keeps the sent view with the follow link the route answers with", async () => {
    const user = userEvent.setup();
    const follow = `https://tasks.example.com/follow/rf_${"b".repeat(43)}`;
    vi.stubGlobal("fetch", vi.fn(async () => answer(201, { id: "a", number: 7, follow_url: follow })));

    render(<BugReport />);
    await fileAReport(user);

    const link = await screen.findByRole("link", { name: "Follow this report" });
    expect(link.getAttribute("href") === follow, "the link's href is not the follow link (<redacted>)").toBe(true);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(screen.getByText("The report number is #7. The team will look at it next.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.queryByText("Report sent. Its number is #7. The team will look at it next.", { selector: '[data-bugkit="notice-text"]' }),
    ).toBeNull();
  });

  it("lists the reports through reportsEndpoint with init, and shows a failed list", async () => {
    const user = userEvent.setup();
    const report = {
      number: 5,
      title: "Old bug",
      status: "Done",
      status_category: "done",
      reporter_name: null,
      reported_at: "2026-01-02T10:00:00Z",
      updated_at: "2026-01-03T10:00:00Z",
    };
    const meta = { page: 1, per_page: 20, total: 1, total_pages: 1 };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer(200, { data: [report], meta }));
    vi.stubGlobal("fetch", fetchMock);

    render(<BugReport reportsEndpoint="/api/v1/bug-reports" init={{ headers: { "X-CSRF": "t" } }} />);
    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));

    expect(await screen.findByText("#5 Old bug")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, requestInit] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/v1/bug-reports?page=1");
    expect(requestInit).toMatchObject({ method: "GET", headers: { "X-CSRF": "t" } });

    cleanup();
    vi.stubGlobal("fetch", vi.fn(async (_url: string, _init?: RequestInit) => answer(500, { detail: "boom" })));
    render(<BugReport reportsEndpoint="/api/v1/bug-reports" />);
    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));
    expect(await screen.findByRole("alert")).toHaveTextContent(defaultLabels.reportsFailed);
  });

  it("links a listed report to its page when the server's row carries follow_url", async () => {
    const user = userEvent.setup();
    const report = {
      number: 5,
      title: "Old bug",
      status: "Done",
      status_category: "done",
      reporter_name: null,
      reported_at: "2026-01-02T10:00:00Z",
      updated_at: "2026-01-03T10:00:00Z",
      follow_url: "https://tasks.example.test/w/demo/tasks/WEB-5",
    };
    const meta = { page: 1, per_page: 20, total: 1, total_pages: 1 };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, _init?: RequestInit) => answer(200, { data: [report], meta })));

    render(<BugReport reportsEndpoint="/api/v1/bug-reports" />);
    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));

    const link = await screen.findByRole("link", {
      name: `${defaultLabels.reportsOpen} ${defaultLabels.followReportNote}`,
    });
    expect(link).toHaveAttribute("href", "https://tasks.example.test/w/demo/tasks/WEB-5");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("offers no Reported issues item without reportsEndpoint", async () => {
    const user = userEvent.setup();
    render(<BugReport />);

    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    expect(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: defaultLabels.reportedIssues })).toBeNull();
  });

  it.each([
    [202, "status", defaultLabels.reportsJoinSent],
    [502, "alert", defaultLabels.reportsJoinFailed],
  ])("posts the join through joinEndpoint with init (answer %i)", async (joinStatus, role, text) => {
    const user = userEvent.setup();
    const report = {
      number: 5,
      title: "Old bug",
      status: "Done",
      status_category: "done",
      reporter_name: null,
      reported_at: "2026-01-02T10:00:00Z",
      updated_at: "2026-01-03T10:00:00Z",
    };
    const meta = { page: 1, per_page: 20, total: 1, total_pages: 1 };
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith("/join")
        ? new Response(null, { status: joinStatus })
        : answer(200, { data: [report], meta, join_state: "can_join" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BugReport
        reportsEndpoint="/api/v1/bug-reports"
        joinEndpoint="/api/v1/bug-reports/join"
        init={{ headers: { "X-CSRF": "t" } }}
      />,
    );
    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));
    await user.click(await screen.findByRole("button", { name: defaultLabels.reportsJoin }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, requestInit] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/v1/bug-reports/join");
    expect(requestInit).toMatchObject({ method: "POST", headers: { "X-CSRF": "t" } });
    expect(await within(screen.getByRole("dialog")).findByRole(role)).toHaveTextContent(text);
  });

  it("offers no join button without joinEndpoint", async () => {
    const user = userEvent.setup();
    const report = {
      number: 5,
      title: "Old bug",
      status: "Done",
      status_category: "done",
      reporter_name: null,
      reported_at: "2026-01-02T10:00:00Z",
      updated_at: "2026-01-03T10:00:00Z",
    };
    const meta = { page: 1, per_page: 20, total: 1, total_pages: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, _init?: RequestInit) => answer(200, { data: [report], meta, join_state: "can_join" })),
    );

    render(<BugReport reportsEndpoint="/api/v1/bug-reports" />);
    await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));

    expect(await screen.findByText("#5 Old bug")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: defaultLabels.reportsJoin })).toBeNull();
  });

  it("gives up on a list request that never answers after 30 seconds", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      render(<BugReport reportsEndpoint="/api/v1/bug-reports" />);
      fireEvent.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
      fireEvent.click(screen.getByRole("menuitem", { name: defaultLabels.reportedIssues }));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(screen.getByText(defaultLabels.reportsLoading)).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.getByRole("alert")).toHaveTextContent(defaultLabels.reportsFailed);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cuts off a list body that never ends after 30 seconds", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        async (_url: string, init?: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      );
      vi.stubGlobal("fetch", fetchMock);

      render(<BugReport reportsEndpoint="/api/v1/bug-reports" />);
      fireEvent.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
      fireEvent.click(screen.getByRole("menuitem", { name: defaultLabels.reportedIssues }));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(screen.getByText(defaultLabels.reportsLoading)).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.getByRole("alert")).toHaveTextContent(defaultLabels.reportsFailed);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a list request when the host's own signal aborts", async () => {
    await hostAbortCancelsTheListRequest();
  });

  it("aborts a list request when the host's signal aborts where AbortSignal.any is missing", async () => {
    const native = AbortSignal.any;
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true, writable: true });
    try {
      await hostAbortCancelsTheListRequest();
    } finally {
      Object.defineProperty(AbortSignal, "any", { value: native, configurable: true, writable: true });
    }
  });

  it("still gives up after 30 seconds when the host also passes a signal", async () => {
    vi.useFakeTimers();
    try {
      const host = new AbortController();
      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      render(<BugReport reportsEndpoint="/api/v1/bug-reports" init={{ signal: host.signal }} />);
      fireEvent.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
      fireEvent.click(screen.getByRole("menuitem", { name: defaultLabels.reportedIssues }));
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(29_000));
      expect(screen.getByText(defaultLabels.reportsLoading)).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(screen.getByRole("alert")).toHaveTextContent(defaultLabels.reportsFailed);
      expect(host.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

async function hostAbortCancelsTheListRequest() {
  const user = userEvent.setup();
  const host = new AbortController();
  const fetchMock = vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  );
  vi.stubGlobal("fetch", fetchMock);

  render(<BugReport reportsEndpoint="/api/v1/bug-reports" init={{ signal: host.signal }} />);
  await user.click(screen.getByRole("button", { name: `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}` }));
  await user.click(await screen.findByRole("menuitem", { name: defaultLabels.reportedIssues }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

  host.abort();
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(await screen.findByRole("alert")).toHaveTextContent(defaultLabels.reportsFailed);
}

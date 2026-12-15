import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { getFontEmbedCSS, toPng } from "html-to-image";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BugReportButton } from "./BugReportButton.js";
import { clearPageFonts } from "./capture.js";
import { defaultLabels, type BugReportLabelOverrides } from "./labels.js";
import { BUGKIT_CSS } from "./theme.js";

vi.mock("html-to-image", () => ({ toPng: vi.fn(), getFontEmbedCSS: vi.fn() }));

const toPngMock = vi.mocked(toPng);
const getFontEmbedCSSMock = vi.mocked(getFontEmbedCSS);

const getContext = () => ({ area: "/projects/7/board", version: "3862535" });
// WHY: the capture hint and the sent-notice live region both have role="status"; the hint is the one inside its part.
const captureHintText = () =>
  document.querySelector('[data-bugkit="capture-hint"] [role="status"]')?.textContent;

function renderButton(children?: ReactNode) {
  const submit = vi.fn().mockResolvedValue({ id: "0190d1c2-0000-7000-8000-000000000141", number: 141 });

  render(
    <BugReportButton submit={submit} getContext={getContext} diagnostics={() => []}>
      {children}
    </BugReportButton>,
  );

  return { submit };
}

const launcherName = `${defaultLabels.buttonLabel}, ${defaultLabels.buttonMenuHint}`;
const FOLLOW = `https://tasks.example.com/follow/rf_${"a".repeat(43)}`;

// The launcher opens the menu; "Screenshot now" is the item that takes the shot at once.
async function shootNow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: launcherName }));
  await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));
}

describe("BugReportButton", () => {
  // A braced body, deliberately: mockReset() returns the mock, and vitest takes
  // a function returned from beforeEach as the teardown hook — so the concise
  // form calls toPng() after every test, and the rejecting one then rejects
  // with nobody listening.
  beforeEach(() => {
    toPngMock.mockReset();
    getFontEmbedCSSMock.mockReset();
    getFontEmbedCSSMock.mockResolvedValue("");
    clearPageFonts();
  });

  // The host passes only the words it changes; the rest come from the English
  // defaults, so a partial set never leaves a control unnamed.
  it("uses the default labels and lets a host override some", async () => {
    const user = userEvent.setup();
    render(
      <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} />,
    );
    expect(screen.getByRole("button", { name: launcherName })).toBeInTheDocument();

    cleanup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
    render(
      <BugReportButton
        submit={vi.fn()}
        getContext={getContext}
        labels={{ buttonLabel: "Report a bug" }}
        diagnostics={() => []}
      />,
    );
    await user.click(screen.getByRole("button", { name: `Report a bug, ${defaultLabels.buttonMenuHint}` }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));

    expect(await screen.findByRole("button", { name: defaultLabels.bug.send })).toBeInTheDocument();
  });

  it.each<[string, BugReportLabelOverrides | undefined, string, string]>([
    ["the defaults", undefined, "Your text is saved in this tab.", "All changes saved"],
    ["a host's own saved label", { saved: "All changes saved" }, "All changes saved", "Your text is saved in this tab."],
  ])("shows the saved line from %s", async (_from, labels, shown, absent) => {
    sessionStorage.clear();
    const user = userEvent.setup();
    render(<BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} labels={labels} />);

    await user.click(screen.getByRole("button", { name: launcherName }));
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.sendWithoutScreenshot }));
    await user.type(await screen.findByLabelText(defaultLabels.summaryLabel), "Export");

    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(absent)).toBeNull();
  });

  it("shows the default text of the menu items when the host's label set predates them", async () => {
    const user = userEvent.setup();
    const {
      buttonMenuHint: _buttonMenuHint,
      screenshotNow: _screenshotNow,
      screenshotInThreeSeconds: _screenshotInThreeSeconds,
      screenshotOnKeyPress: _screenshotOnKeyPress,
      sendWithoutScreenshot: _sendWithoutScreenshot,
      ...v010Labels
    } = defaultLabels;
    render(
      <BugReportButton
        submit={vi.fn()}
        getContext={getContext}
        labels={v010Labels}
        diagnostics={() => []}
      />,
    );

    await user.click(screen.getByRole("button", { name: launcherName }));

    const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      defaultLabels.screenshotNow,
      defaultLabels.screenshotInThreeSeconds,
      defaultLabels.screenshotOnKeyPress,
      defaultLabels.sendWithoutScreenshot,
    ]);
  });

  // The session is read when the launcher is pressed, not when the host renders:
  // what the report says is what the page said at the moment of the press.
  it("reads the host's context and diagnostics when pressed and sends them", async () => {
    const user = userEvent.setup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
    const submit = vi.fn().mockResolvedValue({ id: "t-1", number: 141 });
    let area = "/before";

    render(
      <BugReportButton
        submit={submit}
        getContext={() => ({ area, version: "abc123", requestId: "req-9" })}
        diagnostics={() => [{ marker: "d-7" }]}
      />,
    );
    area = "/after";

    await shootNow(user);
    await user.type(await screen.findByLabelText(defaultLabels.summaryLabel), "Summary");
    await user.type(await screen.findByLabelText(defaultLabels.bug.descriptionLabel), "Broken save");
    await user.click(screen.getByRole("button", { name: defaultLabels.bug.send }));

    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const form = submit.mock.calls[0][0];
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("area")).toBe("/after");
    expect(form.get("version")).toBe("abc123");
    expect(form.get("request_id")).toBe("req-9");
    expect(form.get("description")).toBe("Broken save");
    expect(String(form.get("diagnostics"))).toContain("d-7");
  });

  // The diagnostics callback is optional: a host without one still gets a valid
  // JSON part, because the server refuses a report without it.
  it("opens and sends without a diagnostics callback", async () => {
    const user = userEvent.setup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
    const submit = vi.fn().mockResolvedValue({ id: "t-2", number: 142 });

    render(<BugReportButton submit={submit} getContext={getContext} />);

    await shootNow(user);
    await user.type(await screen.findByLabelText(defaultLabels.summaryLabel), "Summary");
    await user.type(await screen.findByLabelText(defaultLabels.bug.descriptionLabel), "No diagnostics");
    await user.click(screen.getByRole("button", { name: defaultLabels.bug.send }));

    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const form = submit.mock.calls[0][0];
    expect(form).toBeInstanceOf(FormData);
    expect(() => JSON.parse(String(form.get("diagnostics")))).not.toThrow();
  });

  // Images from the host's own origins are worth inlining; anything else is
  // left out of the capture by the filter the capture hands to toPng.
  it("lets the capture keep images from the host's own origins", async () => {
    const user = userEvent.setup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

    render(
      <BugReportButton
        submit={vi.fn()}
        getContext={getContext}
        diagnostics={() => []}
        allowedImageOrigins={["https://api.example.test"]}
      />,
    );
    await shootNow(user);
    await screen.findByRole("dialog");

    const { filter } = toPngMock.mock.calls[0][1]!;
    const own = document.createElement("img");
    own.src = "https://api.example.test/a.png";
    const other = document.createElement("img");
    other.src = "https://cdn.other.test/a.png";
    expect(filter!(own)).toBe(true);
    expect(filter!(other)).toBe(false);
  });

  it("embeds the page's web fonts in the screenshot unless captureFonts is off", async () => {
    const user = userEvent.setup();
    const fonts = "@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}";
    getFontEmbedCSSMock.mockResolvedValue(fonts);
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

    const { unmount } = render(
      <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} />,
    );
    await shootNow(user);
    await screen.findByRole("dialog");
    expect(toPngMock.mock.calls[0][1]).toMatchObject({ fontEmbedCSS: fonts });
    unmount();

    clearPageFonts();
    toPngMock.mockClear();
    render(
      <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} captureFonts={false} />,
    );
    await shootNow(user);
    await screen.findByRole("dialog");
    expect(toPngMock.mock.calls[0][1]).toMatchObject({ skipFonts: true });
  });

  // Two presses in one tick both read the render's `busy` as false; only a
  // ref stops the second from starting another full-page clone.
  it("captures once for two presses that land before it re-renders", async () => {
    let release!: (value: string) => void;
    toPngMock.mockReturnValue(new Promise<string>((resolve) => (release = resolve)));
    const onOpenChange = vi.fn();
    render(
      <BugReportButton
        submit={vi.fn()}
        getContext={() => ({ area: "/", version: "v" })}
        diagnostics={() => []}
        onOpenChange={onOpenChange}
        screenshotModes={false}
      />,
    );
    const launcher = screen.getByRole("button", { name: defaultLabels.buttonLabel });

    await act(async () => {
      launcher.click();
      launcher.click();
    });
    expect(toPngMock).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => {
      release("data:image/png;base64,AAECAw==");
    });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    await userEvent.setup().click(screen.getByRole("button", { name: defaultLabels.back }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  // The ordering is the feature: what gets annotated is the page as it was,
  // open modal and all, not the page with our dialog sitting on top of it.
  it("captures before the dialog opens", async () => {
    const user = userEvent.setup();
    let dialogVisibleAtCapture: boolean | null = null;
    toPngMock.mockImplementation(async () => {
      dialogVisibleAtCapture = screen.queryByRole("dialog") !== null;
      return "data:image/png;base64,AAECAw==";
    });
    renderButton();
    await shootNow(user);

    await screen.findByRole("dialog");
    expect(dialogVisibleAtCapture).toBe(false);
    expect(screen.getByLabelText(defaultLabels.screenshotTitle)).toBeInTheDocument();
  });

  it("still opens the dialog in placeholder mode when capture fails", async () => {
    const user = userEvent.setup();
    toPngMock.mockRejectedValue(new Error("tainted"));

    renderButton();
    await shootNow(user);

    await screen.findByRole("dialog");
    expect(screen.getByText(defaultLabels.captureFallbackHint)).toBeInTheDocument();
  });

  it("passes the host's choice to leave out the technical details", async () => {
    const user = userEvent.setup();
    toPngMock.mockRejectedValue(new Error("tainted"));

    render(<BugReportButton submit={vi.fn()} getContext={getContext} technicalDetails={false} />);
    await shootNow(user);

    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: defaultLabels.technicalTitle })).toBeNull();
  });

  it("closes on cancel and captures afresh on the next open", async () => {
    const user = userEvent.setup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

    renderButton();
    await shootNow(user);
    await user.click(await screen.findByRole("button", { name: defaultLabels.back }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await shootNow(user);
    await screen.findByRole("dialog");
    expect(toPngMock).toHaveBeenCalledTimes(2);
  });

  // The panel renders this as one icon in the header (admin #492), so the only
  // name it has is the one it declares — and a reader who cannot see the icon,
  // and a pointer user hovering it, have to be told the same thing.
  it("names itself for a host that renders no words in it", async () => {
    const user = userEvent.setup();
    let finishCapture: ((dataUrl: string) => void) | undefined;
    toPngMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finishCapture = resolve;
        }),
    );

    renderButton(<svg data-testid="icon" />);
    const launcher = screen.getByRole("button", { name: launcherName });

    expect(launcher.textContent).toBe("");
    expect(launcher).toHaveAttribute("title", launcherName);
    expect(screen.getByTestId("icon")).toBeInTheDocument();

    // Nothing visible changes while the page is being photographed, so the name
    // is the only thing left to carry the wait — and it has to come back, or the
    // next report is filed by a control still called "Taking a screenshot…".
    await user.click(launcher);
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));
    await waitFor(() =>
      expect(launcher).toHaveAttribute("aria-label", defaultLabels.capturePending),
    );
    expect(launcher).toHaveAttribute("title", defaultLabels.capturePending);

    await act(async () => finishCapture!("data:image/png;base64,AAECAw=="));
    await screen.findByRole("dialog");
    expect(launcher).toHaveAttribute("aria-label", launcherName);
    expect(launcher).toHaveAttribute("title", launcherName);
  });

  // A keyboard reporter who cancels must land back where they were, not at the
  // top of the document.
  it("returns focus to the launcher when the dialog closes", async () => {
    const user = userEvent.setup();
    toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

    renderButton();
    const launcher = screen.getByRole("button", { name: launcherName });

    await user.click(launcher);
    await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));
    await user.click(await screen.findByRole("button", { name: defaultLabels.back }));

    await waitFor(() => expect(launcher).toHaveFocus());
  });

  describe("the notice region's place", () => {
    it("is not in the launcher's row before any dialog has opened", () => {
      render(
        <div style={{ display: "flex" }}>
          <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} />
        </div>,
      );
      const launcher = screen.getByRole("button", { name: launcherName });
      const bugkitInRow = launcher.parentElement!.querySelectorAll("[data-bugkit]");

      expect(bugkitInRow).toHaveLength(1);
      expect(bugkitInRow[0]).toBe(launcher);
    });

    it("floats in the body at a fixed position", () => {
      renderButton();

      const region = document.querySelector<HTMLElement>('[data-bugkit="notice-region"]');
      expect(region?.parentElement).toBe(document.body);
      expect(region?.style.position).toBe("fixed");
    });
  });

  describe("a sent report", () => {
    const noticeText = "Report sent. Its number is #141. The team will look at it next.";
    const noticeSelector = '[data-bugkit="notice-text"]';

    beforeEach(() => {
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function sendReport(user: ReturnType<typeof userEvent.setup>) {
      await shootNow(user);
      await user.type(await screen.findByLabelText(defaultLabels.summaryLabel), "Summary");
      await user.click(screen.getByRole("button", { name: defaultLabels.bug.send }));
    }

    it("closes the dialog, returns focus to the launcher, and shows the notice with the number", async () => {
      const user = userEvent.setup();
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });

      await sendReport(user);

      expect(await screen.findByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent(noticeText);
      await waitFor(() => expect(launcher).toHaveFocus());
    });

    it("fills a polite live region that was already there, so the sentence is announced once", async () => {
      const user = userEvent.setup();
      renderButton();

      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
      expect(screen.getByRole("status")).toHaveAttribute("aria-atomic", "true");

      await sendReport(user);

      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(noticeText));
      const live = Array.from(document.querySelectorAll('[aria-live], [role="status"]')).filter((element) =>
        element.textContent?.includes(noticeText),
      );
      expect(live).toHaveLength(1);
    });

    it("puts the notice in the region, which keeps its live-region attributes", async () => {
      const user = userEvent.setup();
      renderButton();

      await sendReport(user);
      await screen.findByText(noticeText, { selector: noticeSelector });

      const region = document.querySelector<HTMLElement>('[data-bugkit="notice-region"]')!;
      expect(within(region).getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();
      expect(within(region).getByRole("status")).toHaveAttribute("aria-live", "polite");
      expect(within(region).getByRole("status")).toHaveAttribute("aria-atomic", "true");
    });

    it("leaves after about five seconds, not before", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderButton();

      await sendReport(user);
      expect(await screen.findByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(4_000));
      expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(2_000));
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("stays while the pointer is over it", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderButton();

      await sendReport(user);
      const notice = await screen.findByText(noticeText, { selector: noticeSelector });

      await user.hover(notice);
      act(() => vi.advanceTimersByTime(10_000));
      expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

      await user.unhover(notice);
      act(() => vi.advanceTimersByTime(6_000));
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("stays while it has focus, even after the pointer has left", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderButton();

      await sendReport(user);
      const notice = await screen.findByText(noticeText, { selector: noticeSelector });
      const close = screen.getByRole("button", { name: defaultLabels.close });

      act(() => close.focus());
      await user.hover(notice);
      await user.unhover(notice);
      act(() => vi.advanceTimersByTime(10_000));
      expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

      act(() => close.blur());
      act(() => vi.advanceTimersByTime(6_000));
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("drops the notice at once with reduced motion", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const original = window.matchMedia;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("reduce"),
      })) as unknown as typeof window.matchMedia;

      try {
        renderButton();
        await sendReport(user);
        expect(await screen.findByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(5_100));
        expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
      } finally {
        window.matchMedia = original;
      }
    });

    it("gives a second notice of the same number its full time", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderButton();

      await sendReport(user);
      expect(await screen.findByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(3_000));

      await sendReport(user);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(2_500));
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("goes at once when its close button is pressed", async () => {
      const user = userEvent.setup();
      renderButton();

      await sendReport(user);
      await user.click(await screen.findByRole("button", { name: defaultLabels.close }));

      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
      expect(screen.queryByRole("button", { name: defaultLabels.close })).toBeNull();
    });

    it("never marks the notice as leaving with reduced motion", async () => {
      // WHY: fake timers without shouldAdvanceTime, and fireEvent instead of user-event: the clock
      // must not move on its own, or the notice's 5 s timer drifts past the exact 4 999 ms check.
      vi.useFakeTimers();
      const settle = async (found: () => unknown) => {
        for (let i = 0; i < 50 && !found(); i++) await act(async () => {});
      };
      const original = window.matchMedia;
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("reduce"),
      })) as unknown as typeof window.matchMedia;

      const leaving: Element[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) leaving.push(record.target as Element);
      });
      observer.observe(document.body, { attributes: true, attributeFilter: ["data-leaving"], subtree: true });

      try {
        renderButton();
        fireEvent.click(screen.getByRole("button", { name: launcherName }));
        fireEvent.click(screen.getByRole("menuitem", { name: defaultLabels.screenshotNow }));
        await act(() => vi.advanceTimersByTimeAsync(20));
        await settle(() => screen.queryByLabelText(defaultLabels.summaryLabel));
        fireEvent.change(screen.getByLabelText(defaultLabels.summaryLabel), { target: { value: "Summary" } });
        fireEvent.click(screen.getByRole("button", { name: defaultLabels.bug.send }));
        await settle(() => screen.queryByText(noticeText, { selector: noticeSelector }));
        expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(4_999));
        expect(screen.getByText(noticeText, { selector: noticeSelector })).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(1));
        expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();

        await act(async () => {});
        expect(leaving).toEqual([]);
      } finally {
        observer.disconnect();
        window.matchMedia = original;
      }
    });

    it("hands the number to onSent and shows no notice of its own", async () => {
      const user = userEvent.setup();
      const onSent = vi.fn();
      const submit = vi
        .fn()
        .mockResolvedValue({ id: "0190d1c2-0000-7000-8000-000000000141", number: 141 });
      render(
        <BugReportButton
          submit={submit}
          getContext={getContext}
          diagnostics={() => []}
          onSent={onSent}
        />,
      );

      await sendReport(user);

      await waitFor(() => expect(onSent).toHaveBeenCalledWith({ number: 141 }));
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("keeps the sent view behind confirmation=\"dialog\"", async () => {
      const user = userEvent.setup();
      const submit = vi
        .fn()
        .mockResolvedValue({ id: "0190d1c2-0000-7000-8000-000000000141", number: 141 });
      render(
        <BugReportButton
          submit={submit}
          getContext={getContext}
          diagnostics={() => []}
          confirmation="dialog"
        />,
      );

      await sendReport(user);

      expect(await screen.findByText(defaultLabels.successTitle)).toBeInTheDocument();
      expect(screen.getByText("The report number is #141. The team will look at it next.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: defaultLabels.close })).toBeInTheDocument();
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("keeps the sent view with its follow link under the default notice, and adds no notice", async () => {
      const user = userEvent.setup();
      render(
        <BugReportButton
          submit={vi.fn().mockResolvedValue({ id: "0190d1c2-0000-7000-8000-000000000141", number: 141, follow_url: FOLLOW })}
          getContext={getContext}
          diagnostics={() => []}
        />,
      );

      await sendReport(user);

      const link = await screen.findByRole("link", { name: "Follow this report" });
      expect(link.getAttribute("href") === FOLLOW, "the link's href is not the follow link (<redacted>)").toBe(true);
      expect(link).toHaveAccessibleDescription("Opens in a new window.");
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText("The report number is #141. The team will look at it next.")).toBeInTheDocument();
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();

      await user.click(screen.getByRole("button", { name: defaultLabels.close }));

      expect(screen.queryByRole("dialog") === null, "the dialog is still open").toBe(true);
      expect(screen.queryByText(noticeText, { selector: noticeSelector })).toBeNull();
    });

    it("hands onSent the number and the follow link, and keeps the sent view", async () => {
      const user = userEvent.setup();
      const onSent = vi.fn();
      render(
        <BugReportButton
          submit={vi.fn().mockResolvedValue({ id: "0190d1c2-0000-7000-8000-000000000141", number: 141, follow_url: FOLLOW })}
          getContext={getContext}
          diagnostics={() => []}
          onSent={onSent}
        />,
      );

      await sendReport(user);

      await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
      const sentWith = onSent.mock.calls[0][0];
      expect(Object.keys(sentWith)).toEqual(["number", "follow_url"]);
      expect(sentWith.number).toBe(141);
      expect(sentWith.follow_url === FOLLOW, "onSent got another follow link (<redacted>)").toBe(true);
      expect(
        (await screen.findByRole("link", { name: "Follow this report" })).getAttribute("href") === FOLLOW,
        "the link's href is not the follow link (<redacted>)",
      ).toBe(true);
    });
  });

  describe("the screenshot menu", () => {
    beforeEach(() => {
      window.sessionStorage.clear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("opens a menu on press, takes no screenshot, and focuses the first item", async () => {
      const user = userEvent.setup();
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });

      await user.click(launcher);

      const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        defaultLabels.screenshotNow,
        defaultLabels.screenshotInThreeSeconds,
        defaultLabels.screenshotOnKeyPress,
        defaultLabels.sendWithoutScreenshot,
      ]);
      expect(launcher).toHaveAttribute("aria-haspopup", "menu");
      expect(launcher).toHaveAttribute("aria-expanded", "true");
      expect(items[0]).toHaveFocus();
      expect(toPngMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("moves between the items with the arrow keys, Home and End, and wraps", async () => {
      const user = userEvent.setup();
      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");

      await user.keyboard("{ArrowDown}");
      expect(items[1]).toHaveFocus();
      await user.keyboard("{ArrowUp}{ArrowUp}");
      expect(items[3]).toHaveFocus();
      await user.keyboard("{ArrowDown}");
      expect(items[0]).toHaveFocus();
      await user.keyboard("{End}");
      expect(items[3]).toHaveFocus();
      await user.keyboard("{Home}");
      expect(items[0]).toHaveFocus();
      expect(toPngMock).not.toHaveBeenCalled();
    });

    it("closes on Escape and returns focus to the launcher, taking no screenshot", async () => {
      const user = userEvent.setup();
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });
      await user.click(launcher);
      await screen.findByRole("menu");

      await user.keyboard("{Escape}");

      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(launcher).toHaveFocus();
      expect(launcher).toHaveAttribute("aria-expanded", "false");
      expect(toPngMock).not.toHaveBeenCalled();
    });

    it("Escape on a menu item closes only the menu: the page does not see it, and focus returns to the launcher", async () => {
      const user = userEvent.setup();
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });
      await user.click(launcher);
      await screen.findByRole("menu");
      const pageKeys = vi.fn();
      const seen: KeyboardEvent[] = [];
      const recordKey = (event: KeyboardEvent) => seen.push(event);
      document.addEventListener("keydown", pageKeys);
      document.addEventListener("keydown", recordKey, { capture: true });

      try {
        await user.keyboard("{Escape}");

        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
        expect(pageKeys.mock.calls.some(([event]) => event.key === "Escape")).toBe(false);
        expect(seen.find((event) => event.key === "Escape")?.defaultPrevented).toBe(true);
        expect(launcher).toHaveFocus();
      } finally {
        document.removeEventListener("keydown", pageKeys);
        document.removeEventListener("keydown", recordKey, { capture: true });
      }
    });

    it("leaves ArrowDown in the open menu to the page", async () => {
      const user = userEvent.setup();
      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
      const pageKeys = vi.fn();
      document.addEventListener("keydown", pageKeys);

      try {
        await user.keyboard("{ArrowDown}");

        expect(items[1]).toHaveFocus();
        expect(pageKeys.mock.calls.some(([event]) => event.key === "ArrowDown")).toBe(true);
      } finally {
        document.removeEventListener("keydown", pageKeys);
      }
    });

    it("closes when the reporter clicks elsewhere", async () => {
      const user = userEvent.setup();
      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      await screen.findByRole("menu");

      await user.click(document.body);

      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(toPngMock).not.toHaveBeenCalled();
    });

    it("closes on Tab and returns focus to the launcher, taking no screenshot", async () => {
      const user = userEvent.setup();
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });
      await user.click(launcher);
      await screen.findByRole("menu");

      await user.keyboard("{Tab}");

      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(launcher).toHaveFocus();
      expect(launcher).toHaveAttribute("aria-expanded", "false");
      expect(toPngMock).not.toHaveBeenCalled();
    });

    it("closes the open menu when the launcher is pressed again", async () => {
      const user = userEvent.setup();
      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });
      await user.click(launcher);
      await screen.findByRole("menu");

      await user.click(launcher);

      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(launcher).toHaveAttribute("aria-expanded", "false");
      expect(toPngMock).not.toHaveBeenCalled();
    });

    it.each([
      ["Enter", "{Enter}"],
      ["Space", " "],
    ])("%s on a focused item chooses it", async (_key, key) => {
      const user = userEvent.setup();
      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
      await user.keyboard("{End}");
      expect(items[3]).toHaveFocus();

      await user.keyboard(key);

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(toPngMock).not.toHaveBeenCalled();
      expect(screen.getByText(defaultLabels.screenshotRemoved)).toBeInTheDocument();
    });

    it("Screenshot now closes the menu before the page is photographed", async () => {
      const user = userEvent.setup();
      const menuDuringCapture: boolean[] = [];
      toPngMock.mockImplementation(async () => {
        menuDuringCapture.push(document.querySelector('[data-bugkit="screenshot-modes"]') !== null);
        return "data:image/png;base64,AAECAw==";
      });
      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotNow }));

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(menuDuringCapture).toEqual([false]);
    });

    it("Screenshot in 3 seconds counts down, then takes the screenshot and opens the dialog", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const hintDuringCapture: boolean[] = [];
      toPngMock.mockImplementation(async () => {
        hintDuringCapture.push(document.querySelector('[data-bugkit="capture-hint"]') !== null);
        return "data:image/png;base64,AAECAw==";
      });

      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(
        await screen.findByRole("menuitem", { name: defaultLabels.screenshotInThreeSeconds }),
      );

      expect(screen.queryByRole("menu")).toBeNull();
      expect(captureHintText()).toBe(defaultLabels.captureCountdown(3));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(captureHintText()).toBe(defaultLabels.captureCountdown(2));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(captureHintText()).toBe(defaultLabels.captureCountdown(1));
      expect(toPngMock).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(toPngMock).toHaveBeenCalledTimes(1);
      expect(hintDuringCapture).toEqual([false]);
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("Screenshot on key press takes the screenshot on S, not while typing in a field", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

      render(
        <>
          <input aria-label="Page search" />
          <BugReportButton
            submit={vi.fn()}
            getContext={getContext}
            diagnostics={() => []}
            classNames={{ "capture-hint": "app-hint" }}
          />
        </>,
      );
      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotOnKeyPress }));

      expect(captureHintText()).toBe(defaultLabels.captureKeyHint);
      const bar = document.querySelector<HTMLElement>('[data-bugkit="capture-hint"]');
      expect(bar).toHaveClass("app-hint");

      await user.type(screen.getByLabelText("Page search"), "s");
      expect(toPngMock).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Page search")).toHaveValue("s");

      (document.activeElement as HTMLElement).blur();
      await user.keyboard("s");
      await waitFor(() => expect(toPngMock).toHaveBeenCalledTimes(1));
      expect(document.querySelector('[data-bugkit="capture-hint"]')).toBeNull();
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    });

    it("Screenshot on key press ignores S with Ctrl, Meta or Alt", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

      renderButton();
      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotOnKeyPress }));
      (document.activeElement as HTMLElement).blur();

      await user.keyboard("{Control>}s{/Control}");
      await user.keyboard("{Meta>}s{/Meta}");
      await user.keyboard("{Alt>}s{/Alt}");
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(toPngMock).not.toHaveBeenCalled();

      await user.keyboard("s");
      await waitFor(() => expect(toPngMock).toHaveBeenCalledTimes(1));
    });

    it("Send without screenshot opens the dialog with no screenshot", async () => {
      const user = userEvent.setup();
      renderButton();

      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.sendWithoutScreenshot }));

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(toPngMock).not.toHaveBeenCalled();
      expect(screen.getByText(defaultLabels.screenshotRemoved)).toBeInTheDocument();
    });

    it.each([
      [defaultLabels.screenshotInThreeSeconds, "Escape"],
      [defaultLabels.screenshotInThreeSeconds, defaultLabels.captureCancel],
      [defaultLabels.screenshotOnKeyPress, "Escape"],
      [defaultLabels.screenshotOnKeyPress, defaultLabels.captureCancel],
    ])("cancels a wait from %s with %s, takes no screenshot, and returns focus to the launcher", async (item, how) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
      const pageKeys = vi.fn();
      window.addEventListener("keydown", pageKeys);

      try {
        renderButton();
        const launcher = screen.getByRole("button", { name: launcherName });
        await user.click(launcher);
        await user.click(await screen.findByRole("menuitem", { name: item }));
        if (how === "Escape") {
          await user.keyboard("{Escape}");
        } else {
          await user.click(screen.getByRole("button", { name: defaultLabels.captureCancel }));
        }

        expect(captureHintText()).toBeUndefined();
        expect(launcher).toHaveFocus();
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(toPngMock).not.toHaveBeenCalled();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(pageKeys.mock.calls.some(([event]) => event.key === "Escape")).toBe(false);
      } finally {
        window.removeEventListener("keydown", pageKeys);
      }
    });

    it("ignores the launcher while the screenshot waits", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");

      renderButton();
      const launcher = screen.getByRole("button", { name: launcherName });
      await user.click(launcher);
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotOnKeyPress }));

      await user.click(launcher);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(toPngMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("takes the screenshot at once when screenshotModes is off", async () => {
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
      render(
        <BugReportButton
          submit={vi.fn()}
          getContext={getContext}
          diagnostics={() => []}
          screenshotModes={false}
        />,
      );

      await userEvent.setup().click(screen.getByRole("button", { name: defaultLabels.buttonLabel }));

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(toPngMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("menu")).toBeNull();
    });

    describe("its place on the page", () => {
      const MENU_SIZE = { width: 220, height: 180 };
      const VIEWPORT = { width: 1280, height: 800 };
      let launcherBox: DOMRect;
      let rectSpy: { mockRestore: () => void } | undefined;

      const rectAt = (left: number, top: number, width: number, height: number) =>
        ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

      function stubLayout() {
        rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
          if (this.getAttribute("role") === "menu") return rectAt(0, 0, MENU_SIZE.width, MENU_SIZE.height);
          if (this.getAttribute("aria-haspopup") === "menu") return launcherBox;
          return rectAt(0, 0, 0, 0);
        });
      }

      beforeEach(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: VIEWPORT.width });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: VIEWPORT.height });
        launcherBox = rectAt(1200, 20, 120, 36);
        stubLayout();
      });

      afterEach(() => {
        rectSpy?.mockRestore();
        vi.restoreAllMocks();
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
      });

      it("portals the menu into the body, so it is not a sibling of the launcher", async () => {
        const user = userEvent.setup();
        render(
          <div style={{ display: "flex" }}>
            <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} />
          </div>,
        );
        const launcher = screen.getByRole("button", { name: launcherName });
        const row = launcher.parentElement!;
        const childrenBefore = row.children.length;

        await user.click(launcher);

        const menu = await screen.findByRole("menu");
        expect(menu.parentElement).toBe(document.body);
        expect(row.children).toHaveLength(childrenBefore);
      });

      it("fixes the menu below the launcher, inside the viewport", async () => {
        const user = userEvent.setup();
        renderButton();

        await user.click(screen.getByRole("button", { name: launcherName }));

        const menu = await screen.findByRole("menu");
        const top = parseFloat(menu.style.top);
        const left = parseFloat(menu.style.left);
        expect(menu.style.position).toBe("fixed");
        expect(top).toBe(launcherBox.bottom + 4);
        expect(top).toBeGreaterThanOrEqual(0);
        expect(top + MENU_SIZE.height).toBeLessThanOrEqual(VIEWPORT.height);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left + MENU_SIZE.width).toBeLessThanOrEqual(VIEWPORT.width);
      });

      it("keeps the menu fixed when the host's class sets position: relative on it", async () => {
        const user = userEvent.setup();
        render(
          <BugReportButton
            submit={vi.fn()}
            getContext={getContext}
            diagnostics={() => []}
            classNames={{ "screenshot-modes": "ink-box" }}
          />,
        );

        await user.click(screen.getByRole("button", { name: launcherName }));

        const menu = await screen.findByRole("menu");
        expect(menu).toHaveClass("ink-box");
        expect(menu.style.position).toBe("fixed");
      });

      it("focuses the first item without scrolling the page", async () => {
        const user = userEvent.setup();
        const realFocus = HTMLElement.prototype.focus;
        const focusCalls: Array<{ el: HTMLElement; options: unknown }> = [];
        vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
          focusCalls.push({ el: this, options });
          realFocus.call(this, options);
        });
        renderButton();

        await user.click(screen.getByRole("button", { name: launcherName }));
        await screen.findByRole("menu");

        expect(
          focusCalls
            .filter((call) => call.el.getAttribute("role") === "menuitem")
            .map((call) => [call.el.textContent, call.options]),
        ).toEqual([[defaultLabels.screenshotNow, { preventScroll: true }]]);
      });

      it("places a reopened menu from the launcher's rect before its first item takes focus", async () => {
        const user = userEvent.setup();
        const realFocus = HTMLElement.prototype.focus;
        const topWhenFocused: string[] = [];
        vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
          const menu = this.closest<HTMLElement>('[role="menu"]');
          if (menu && this.getAttribute("role") === "menuitem") topWhenFocused.push(menu.style.top);
          realFocus.call(this, options);
        });
        renderButton();
        const launcher = screen.getByRole("button", { name: launcherName });
        await user.click(launcher);
        await screen.findByRole("menu");
        await user.keyboard("{Escape}");
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

        launcherBox = rectAt(300, 400, 120, 36);
        await user.click(launcher);

        const menu = await screen.findByRole("menu");
        expect(topWhenFocused.at(-1)).toBe(`${launcherBox.bottom + 4}px`);
        expect(menu.style.top).toBe(`${launcherBox.bottom + 4}px`);
        expect(menu.style.left).toBe(`${launcherBox.left}px`);
      });

      it("opens above the launcher when there is no room below it", async () => {
        const user = userEvent.setup();
        launcherBox = rectAt(1200, 760, 120, 36);
        renderButton();

        await user.click(screen.getByRole("button", { name: launcherName }));

        const menu = await screen.findByRole("menu");
        expect(parseFloat(menu.style.top) + MENU_SIZE.height).toBeLessThanOrEqual(launcherBox.top);
        expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(0);
      });

      it("moves with its launcher when the page scrolls, and stays open", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));
        await screen.findByRole("menu");

        launcherBox = rectAt(600, 220, 120, 36);
        fireEvent.scroll(document);

        const menu = screen.getByRole("menu");
        expect(parseFloat(menu.style.top)).toBe(launcherBox.bottom + 4);
        expect(menu.style.left).toBe(`${launcherBox.left}px`);
      });

      it("moves with its launcher when the window is resized, and stays open", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));
        await screen.findByRole("menu");

        launcherBox = rectAt(600, 120, 120, 36);
        fireEvent.resize(window);

        const menu = screen.getByRole("menu");
        expect(parseFloat(menu.style.top)).toBe(launcherBox.bottom + 4);
        expect(menu.style.left).toBe(`${launcherBox.left}px`);
      });

      it("stays inside the window when its launcher scrolls out of view, and stays open", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));
        await screen.findByRole("menu");

        launcherBox = rectAt(1200, -1200, 120, 36);
        fireEvent.scroll(document);

        const menu = screen.getByRole("menu");
        expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(0);
        expect(parseFloat(menu.style.top) + MENU_SIZE.height).toBeLessThanOrEqual(VIEWPORT.height);
      });

      it("leaves the menu where it is when a box that does not hold the launcher scrolls", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));
        const top = screen.getByRole("menu").style.top;

        launcherBox = rectAt(1200, 300, 120, 36);
        const box = document.createElement("div");
        document.body.append(box);
        fireEvent.scroll(box);

        expect(screen.getByRole("menu").style.top).toBe(top);
        box.remove();
      });

      it("stays open when the pointer goes down on one of its items", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));
        const menu = await screen.findByRole("menu");

        fireEvent.mouseDown(within(menu).getAllByRole("menuitem")[1]);

        expect(screen.getByRole("menu")).toBe(menu);
      });

      it("keeps the menu out of the screenshot, by its launcher attribute", async () => {
        const user = userEvent.setup();
        renderButton();
        await user.click(screen.getByRole("button", { name: launcherName }));

        expect(await screen.findByRole("menu")).toHaveAttribute("data-bugreport-launcher");
      });
    });
  });

  describe("its styles", () => {
    beforeEach(() => {
      document.head.querySelectorAll("style[data-bugkit-styles]").forEach((style) => style.remove());
    });

    it("puts bugkit's styles in the head before the screenshot menu first opens", async () => {
      const user = userEvent.setup();
      renderButton();

      expect(document.querySelector("style[data-bugkit-styles]")?.textContent).toBe(BUGKIT_CSS);

      await user.click(screen.getByRole("button", { name: launcherName }));

      expect(await screen.findByRole("menu")).toBeInTheDocument();
      const styles = document.querySelectorAll("style[data-bugkit-styles]");
      expect(styles).toHaveLength(1);
      expect(styles[0].textContent).toBe(BUGKIT_CSS);
    });

    it("gives that style the host's nonce", () => {
      render(<BugReportButton submit={vi.fn()} getContext={getContext} nonce="n2" />);

      expect(document.querySelector("style[data-bugkit-styles]")?.getAttribute("nonce")).toBe("n2");
    });
  });

  describe("the browser's screen capture", () => {
    const track = { stop: vi.fn(), readyState: "live", getSettings: () => ({ displaySurface: "browser" }) };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    const getDisplayMedia = vi.fn();

    beforeEach(() => {
      getDisplayMedia.mockReset().mockResolvedValue(stream);
      track.stop.mockClear();
      Object.defineProperty(navigator, "mediaDevices", { value: { getDisplayMedia }, configurable: true });
      vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
      vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(100);
      vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(50);
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage: vi.fn(),
      } as unknown as CanvasRenderingContext2D);
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AAECAw==");
    });

    afterEach(() => {
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it.each([
      ["Screenshot now", defaultLabels.screenshotNow],
      ["Screenshot in 3 seconds", defaultLabels.screenshotInThreeSeconds],
      ["Screenshot on key press", defaultLabels.screenshotOnKeyPress],
      ["the launcher with no menu", null],
    ])("asks the browser at the click that chose %s, and asks once", async (_, item) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <BugReportButton
          submit={vi.fn()}
          getContext={getContext}
          diagnostics={() => []}
          browserCapture
          screenshotModes={item !== null}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: item === null ? defaultLabels.buttonLabel : launcherName }));
      expect(getDisplayMedia).toHaveBeenCalledTimes(item === null ? 1 : 0);
      if (item !== null) {
        const option = await screen.findByRole("menuitem", { name: item });
        await act(async () => {
          fireEvent.click(option);
        });
        expect(getDisplayMedia).toHaveBeenCalledTimes(1);
      }

      expect(getDisplayMedia).toHaveBeenCalledTimes(1);
      expect(getDisplayMedia).toHaveBeenCalledWith(
        expect.objectContaining({
          preferCurrentTab: true,
          video: expect.objectContaining({ displaySurface: "browser" }),
        }),
      );
      if (item === defaultLabels.screenshotInThreeSeconds) {
        for (let second = 0; second < 3; second++) await act(() => vi.advanceTimersByTimeAsync(1000));
      }
      if (item === defaultLabels.screenshotOnKeyPress) await user.keyboard("s");
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    });

    it.each([["Escape"], ["Cancel"], ["unmount"]])("stops the browser's share when the wait is ended by %s", async (how) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const { unmount } = render(
        <BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} browserCapture />,
      );
      await user.click(screen.getByRole("button", { name: launcherName }));
      await user.click(await screen.findByRole("menuitem", { name: defaultLabels.screenshotInThreeSeconds }));
      await waitFor(() => expect(captureHintText()).toBe(defaultLabels.captureCountdown(3)));

      if (how === "Escape") await user.keyboard("{Escape}");
      else if (how === "Cancel") await user.click(screen.getByRole("button", { name: defaultLabels.captureCancel }));
      else unmount();

      await waitFor(() => expect(track.stop).toHaveBeenCalled());
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("stops a share that arrives after the button unmounted, and opens no report", async () => {
      let answer: (granted: typeof stream) => void = () => {};
      getDisplayMedia.mockReturnValueOnce(new Promise<typeof stream>((resolve) => (answer = resolve)));
      const onOpenChange = vi.fn();
      const { unmount } = render(
        <BugReportButton
          submit={vi.fn()}
          getContext={getContext}
          diagnostics={() => []}
          browserCapture
          screenshotModes={false}
          onOpenChange={onOpenChange}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: defaultLabels.buttonLabel }));
      expect(getDisplayMedia).toHaveBeenCalledTimes(1);

      unmount();
      answer(stream);

      await waitFor(() => expect(track.stop).toHaveBeenCalled());
      expect(onOpenChange).not.toHaveBeenCalledWith(true);
    });

    it("takes no browser capture unless browserCapture is on", async () => {
      const user = userEvent.setup();
      toPngMock.mockResolvedValue("data:image/png;base64,AAECAw==");
      renderButton();

      await shootNow(user);

      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(getDisplayMedia).not.toHaveBeenCalled();
    });

    it.each([[true], [false]])("shows the share-tab note in the menu only with browserCapture (%s)", async (on) => {
      const user = userEvent.setup();
      render(<BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} browserCapture={on} />);

      await user.click(screen.getByRole("button", { name: launcherName }));
      const menu = await screen.findByRole("menu");

      expect(within(menu).getAllByRole("menuitem")).toHaveLength(4);
      if (on) {
        expect(menu).toHaveAccessibleDescription(defaultLabels.shareTabNote);
        expect(within(menu).getByText(defaultLabels.shareTabNote)).toBeVisible();
        expect(getDisplayMedia).not.toHaveBeenCalled();
      } else {
        expect(menu).not.toHaveAttribute("aria-describedby");
        expect(menu).not.toHaveAccessibleDescription();
        expect(screen.queryByText(defaultLabels.shareTabNote)).toBeNull();
      }
    });

    it.each([
      ["has getDisplayMedia", { getDisplayMedia }, true],
      ["has no getDisplayMedia", {}, false],
    ])(
      "with browserCapture, shows the share-tab note only when the browser can share a tab (%s)",
      async (_, mediaDevices, shown) => {
        Object.defineProperty(navigator, "mediaDevices", { value: mediaDevices, configurable: true });
        const user = userEvent.setup();
        render(<BugReportButton submit={vi.fn()} getContext={getContext} diagnostics={() => []} browserCapture />);

        await user.click(screen.getByRole("button", { name: launcherName }));
        const menu = await screen.findByRole("menu");

        expect(within(menu).getAllByRole("menuitem")).toHaveLength(4);
        if (shown) {
          expect(menu).toHaveAccessibleDescription(defaultLabels.shareTabNote);
          expect(within(menu).getByText(defaultLabels.shareTabNote)).toBeVisible();
        } else {
          expect(menu).not.toHaveAttribute("aria-describedby");
          expect(menu).not.toHaveAccessibleDescription();
          expect(screen.queryByText(defaultLabels.shareTabNote)).toBeNull();
        }
      },
    );
  });
});

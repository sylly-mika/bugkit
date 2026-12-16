import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { BugReportDialog, type BugReportConfirmation } from "./BugReportDialog.js";
import type { CaptureResult } from "./capture.js";
import {
  readEnvironment,
  type BugReportContext,
  type BugReportEnvironment,
  type BugReportSubmit,
  type ReportedIssuesJoin,
  type ReportedIssuesList,
} from "./payload.js";
import {
  formatFiled,
  mergeLabels,
  type BugReportLabelOverrides,
  type ReportedStatusLabels,
  type ResolvedBugReportLabels,
} from "./labels.js";
import { ReportedIssuesPanel } from "./ReportedIssuesPanel.js";
import { requestShare, stopShare, takeScreenshot, type Share } from "./screenshot.js";
import { VISUALLY_HIDDEN, partProps, useBugkitStyles, type BugReportClassNames } from "./theme.js";

const SCREENSHOT_DELAY_SECONDS = 3;
const SCREENSHOT_KEY = "s";
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const NOTICE_MS = 5_000;
const NOTICE_FADE_MS = 300;
const MENU_GAP = 4;
const MENU_MARGIN = 8;
const MENU_Z_INDEX = 60;
// WHY: a host's position: relative on the region's classNames part would otherwise take it out of the viewport's corner.
const NOTICE_REGION_STYLE: CSSProperties = { position: "fixed" };

export type BugReportButtonProps = {
  submit: BugReportSubmit;
  getContext: () => BugReportContext;
  labels?: BugReportLabelOverrides;
  diagnostics?: () => unknown;
  /** See capture.ts — which image origins are worth trying to inline. */
  allowedImageOrigins?: string[];
  /** Embeds the page's web fonts in the screenshot so its labels wrap as they do on the page (default true); false skips that for a host where it is slow. */
  captureFonts?: boolean;
  /** Takes the screenshot with the browser's own screen capture, which asks the reporter to share this tab; the page redraw is the fallback (default false). */
  browserCapture?: boolean;
  /**
   * The host dresses the launcher. This folder owns what the button DOES —
   * capture before the dialog, keep focus, stay out of its own screenshot — and
   * nothing about where it sits or what it looks like: in this panel it is one
   * icon in the header cluster, in the next host it may be a corner badge.
   */
  className?: string;
  /**
   * What the launcher shows. Defaults to the label; an icon-only host passes
   * its icon, and the name below is then the only name the control has.
   */
  children?: ReactNode;
  /** The dialog opened (true) or closed (false); a host that must outlive the launcher listens. */
  onOpenChange?: (open: boolean) => void;
  /** Classes per part, added to bugkit's default look; any class beats the default. */
  classNames?: BugReportClassNames;
  /** CSP nonce for the one `<style>` element bugkit adds to `<head>`. */
  nonce?: string;
  /** Shows the Technical details disclosure in the dialog (default true); the details are sent either way. */
  technicalDetails?: boolean;
  /** Pressing the button opens a menu of the ways to take the screenshot: now, after 3 seconds, on a key press, or none (default true). false takes the screenshot at once. */
  screenshotModes?: boolean;
  /** Called with the number, and the follow link when there is one, after a report is sent; with it set, bugkit shows no notice of its own. */
  onSent?: (result: { number: number; follow_url?: string }) => void;
  /** After a send: "notice" (default) closes the dialog and shows a notice for a few seconds; "dialog" keeps the sent view in the dialog. A result with a follow link always keeps the sent view, with its "Follow this report" link. */
  confirmation?: BugReportConfirmation;
  /** Lists the site's reports: with it set and the menu on, the menu gets a "Reported issues" item that opens a read-only, paged list. */
  listReports?: ReportedIssuesList;
  /** Asks the host to mail the signed-in reader a link to join; with it set, the reported issues list shows a "Get a link to join" button when the list's join_state is can_join. */
  requestJoin?: ReportedIssuesJoin;
  /** The host's text per status category on the reports list; a category left out keeps its English default. */
  statusLabels?: ReportedStatusLabels;
};

type Session = {
  capture: CaptureResult;
  context: BugReportContext;
  environment: BugReportEnvironment;
  diagnostics: unknown;
};

type Pending = { mode: "delay"; secondsLeft: number } | { mode: "key" };

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

type ScreenshotChoice = "now" | "delay" | "key" | "send";

const MENU_CHOICES: ScreenshotChoice[] = ["now", "delay", "key", "send"];
const SHARE_NOTE_ID = "bug-report-share-note";

function choiceLabel(labels: ResolvedBugReportLabels, choice: ScreenshotChoice): string {
  switch (choice) {
    case "now":
      return labels.screenshotNow;
    case "delay":
      return labels.screenshotInThreeSeconds;
    case "key":
      return labels.screenshotOnKeyPress;
    case "send":
      return labels.sendWithoutScreenshot;
  }
}

function isScreenshotKey(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== SCREENSHOT_KEY || event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  return !(event.target instanceof Element && event.target.closest(EDITABLE_SELECTOR));
}

export function BugReportButton(props: BugReportButtonProps) {
  const {
    submit,
    getContext,
    diagnostics,
    allowedImageOrigins,
    captureFonts,
    browserCapture,
    className,
    children,
    onOpenChange,
    classNames,
    nonce,
    technicalDetails,
    screenshotModes,
    onSent,
    confirmation = "notice",
    listReports,
    requestJoin,
    statusLabels,
  } = props;
  const labels: ResolvedBugReportLabels = mergeLabels(props.labels);
  useBugkitStyles(nonce);
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState<{ id: number; number: number } | null>(null);
  const noticeIds = useRef(0);
  // WHY: the region is portalled, so it waits for the mount; a server render has no body to portal into, and its live region is in place before any notice.
  const [noticeMounted, setNoticeMounted] = useState(false);
  useEffect(() => {
    setNoticeMounted(true);
  }, []);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  // The guard the state cannot be: two presses in one tick both read the
  // render's `busy` as false, and each starts a full-page clone.
  const capturing = useRef(false);
  const shareRef = useRef<Share | null>(null);
  // WHY: cancel and unmount bump it, so a continuation that finds another number stops its share and does nothing else.
  const flow = useRef(0);
  const launcher = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPlace, setMenuPlace] = useState<{ top: number; left: number } | null>(null);
  const [reportsOpen, setReportsOpen] = useState(false);
  const menuMode = screenshotModes !== false;

  function sessionFor(capture: CaptureResult): Session {
    return {
      capture,
      context: getContext(),
      environment: readEnvironment(),
      diagnostics: diagnostics ? diagnostics() : [],
    };
  }

  function showDialog(next: Session) {
    setSession(next);
    onOpenChange?.(true);
  }

  // WHY: the browser only lets the share request through inside the click that chose the mode, so it is made here and read later.
  function startCapture() {
    capturing.current = true;
    shareRef.current = browserCapture ? requestShare() : null;
  }

  function takeShare(): Share | null {
    const share = shareRef.current;
    shareRef.current = null;
    return share;
  }

  function dropShare() {
    const share = takeShare();
    if (share) stopShare(share);
  }

  async function open(held = false, flowId = flow.current) {
    if (!held && capturing.current) return;
    setBusy(true);
    try {
      // Capture first, dialog second — the page has to be photographed before
      // our own UI is in the frame. Everything else is read at the same instant
      // so the context and the image describe the same moment.
      const capture = await takeScreenshot({ share: takeShare(), allowedImageOrigins, captureFonts });
      if (flowId !== flow.current) return;
      showDialog(sessionFor(capture));
    } finally {
      capturing.current = false;
      setBusy(false);
    }
  }

  function press() {
    if (capturing.current) return;
    if (!menuMode) {
      startCapture();
      void open(true);
    } else if (menuOpen) closeMenu();
    else setMenuOpen(true);
  }

  function closeMenu() {
    setMenuOpen(false);
    setMenuPlace(null);
    // WHY: a close that scrolls the launcher into view would move the page under a reporter who scrolled it away.
    launcher.current?.focus({ preventScroll: true });
  }

  function chooseReports() {
    closeMenu();
    setReportsOpen(true);
  }

  function closeReports() {
    setReportsOpen(false);
    launcher.current?.focus({ preventScroll: true });
  }

  function choose(choice: ScreenshotChoice) {
    closeMenu();
    if (choice === "now") {
      startCapture();
      const id = flow.current;
      requestAnimationFrame(() => void open(true, id));
    } else if (choice === "send") {
      showDialog(sessionFor({ ok: false, reason: "skipped", record: { method: "none", reason: "skipped" } }));
    } else {
      // WHY: the ref stays set through the wait, so the launcher cannot start a second capture while the dialog is away.
      startCapture();
      const id = flow.current;
      const share = shareRef.current;
      const begin = () => {
        if (id !== flow.current) return;
        setPending(choice === "delay" ? { mode: "delay", secondsLeft: SCREENSHOT_DELAY_SECONDS } : { mode: "key" });
      };
      // WHY: the countdown starts once the browser has answered, so the reporter is not counting down to a prompt.
      if (share) void share.then(begin);
      else begin();
    }
  }

  function onMenuKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const at = items.indexOf(document.activeElement as HTMLElement);
    const last = items.length - 1;
    switch (event.key) {
      case "ArrowDown":
        items[at >= last ? 0 : at + 1].focus();
        break;
      case "ArrowUp":
        items[at <= 0 ? last : at - 1].focus();
        break;
      case "Home":
        items[0].focus();
        break;
      case "End":
        items[last].focus();
        break;
      case "Escape":
        // WHY: the host's own Escape handler (a drawer or dialog) listens on the document and must not close with the menu.
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        break;
      case "Tab":
        closeMenu();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function close() {
    setSession(null);
    onOpenChange?.(false);
  }

  function sent(result: { number: number; follow_url?: string }) {
    if (onSent) {
      onSent(result);
      return;
    }
    // WHY: with a follow link the dialog keeps its sent view open; a notice as well would confirm the send twice.
    if (confirmation === "notice" && result.follow_url === undefined) {
      setNotice({ id: ++noticeIds.current, number: result.number });
    }
  }

  function cancelWait() {
    flow.current += 1;
    dropShare();
    capturing.current = false;
    setPending(null);
    launcher.current?.focus();
  }

  async function captureAfterWait() {
    const id = flow.current;
    setPending(null);
    const share = takeShare();
    await nextFrame();
    if (id !== flow.current) {
      if (share) stopShare(share);
      return;
    }
    try {
      const next = sessionFor(await takeScreenshot({ share, allowedImageOrigins, captureFonts }));
      launcher.current?.focus();
      showDialog(next);
    } finally {
      capturing.current = false;
    }
  }

  // WHY: an unmounted button has no one to show a share to, so its request and any tracks it gets are stopped here.
  useEffect(() => {
    return () => {
      flow.current += 1;
      dropShare();
    };
  }, []);

  useEffect(() => {
    if (pending === null) return;
    let active = true;

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && !(pending.mode === "key" && isScreenshotKey(event))) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.key === "Escape") cancelWait();
      else void captureAfterWait();
    };
    window.addEventListener("keydown", onKey, { capture: true });

    const timer =
      pending.mode === "delay"
        ? window.setTimeout(() => {
            if (!active) return;
            if (pending.secondsLeft > 1) {
              setPending({ mode: "delay", secondsLeft: pending.secondsLeft - 1 });
            } else {
              void captureAfterWait();
            }
          }, 1000)
        : undefined;

    return () => {
      active = false;
      window.removeEventListener("keydown", onKey, { capture: true });
      window.clearTimeout(timer);
    };
  }, [pending]);

  // WHY: a later place, from a scroll, must not take focus from the item the reporter has reached, so focus follows the first place only.
  const placed = menuPlace !== null;

  // The menu renders hidden until it has a place, so it is measured and placed before the first item takes focus.
  useLayoutEffect(() => {
    if (!menuOpen || !menu.current || !launcher.current) return;
    if (!placed) {
      setMenuPlace(
        placeMenu(launcher.current.getBoundingClientRect(), menu.current.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
      return;
    }
    menu.current.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menuOpen, placed]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menu.current?.contains(target) || launcher.current?.contains(target)) return;
      closeMenu();
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [menuOpen]);

  // WHY: the place is in viewport coordinates, so an open menu is placed again when the window or the page under it moves, and stays open.
  useEffect(() => {
    if (!menuOpen) return;
    const placeAgain = () => {
      if (!menu.current || !launcher.current) return;
      setMenuPlace(
        placeMenu(launcher.current.getBoundingClientRect(), menu.current.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    };
    // WHY: a scroll inside a box that does not hold the launcher leaves the launcher where it was, so the menu stays where it is.
    const onScroll = (event: Event) => {
      if (!(event.target as Node).contains(launcher.current)) return;
      placeAgain();
    };
    window.addEventListener("resize", placeAgain);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", placeAgain);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menuOpen]);

  const buttonName = menuMode ? `${labels.buttonLabel}, ${labels.buttonMenuHint}` : labels.buttonLabel;
  const name = busy ? labels.capturePending : buttonName;
  const hint = pending?.mode === "delay" ? labels.captureCountdown(pending.secondsLeft) : labels.captureKeyHint;
  // WHY: a browser with no getDisplayMedia never asks to share; the menu only opens in a browser, so a server render never reads navigator.
  const shareNote = browserCapture && menuOpen && typeof navigator.mediaDevices?.getDisplayMedia === "function";

  return (
    <>
      {/*
       * Three things about this one element.
       *
       * `aria-busy` and a re-entrancy guard rather than `disabled`: a browser
       * blurs an element the moment it is disabled, so disabling the launcher
       * for the length of the capture would throw focus to <body> — and the
       * dialog restores focus to whatever was focused when it opened, which has
       * to be this button for a keyboard reporter to get back where they were.
       *
       * The data attribute keeps the button out of the picture it takes:
       * capture.ts drops any node carrying it, so the shot is of the page and
       * not of the control the reporter pressed to photograph it.
       *
       * The name is an attribute, not the content: an icon-only host renders no
       * words here, and `title` gives a pointer user the same name the screen
       * reader is given. It carries the busy state as well, because with no
       * visible label there is nothing else left to say it.
       */}
      <button
        ref={launcher}
        type="button"
        data-bugreport-launcher
        {...partProps(classNames, "launcher", className)}
        onClick={press}
        aria-busy={busy}
        aria-haspopup={menuMode ? "menu" : undefined}
        aria-expanded={menuMode ? menuOpen : undefined}
        aria-label={name}
        title={name}
      >
        {children ?? (busy ? labels.capturePending : labels.buttonLabel)}
      </button>

      {menuMode && menuOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label={labels.buttonLabel}
              aria-describedby={shareNote ? SHARE_NOTE_ID : undefined}
              data-bugreport-launcher
              {...partProps(classNames, "screenshot-modes")}
              style={{
                position: "fixed",
                top: menuPlace?.top ?? 0,
                left: menuPlace?.left ?? 0,
                zIndex: MENU_Z_INDEX,
                visibility: menuPlace ? undefined : "hidden",
              }}
              onKeyDown={onMenuKey}
            >
              {MENU_CHOICES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="menuitem"
                  {...partProps(classNames, "screenshot-mode")}
                  onClick={() => choose(choice)}
                >
                  {choiceLabel(labels, choice)}
                </button>
              ))}
              {listReports ? (
                <button
                  type="button"
                  role="menuitem"
                  {...partProps(classNames, "screenshot-mode")}
                  onClick={chooseReports}
                >
                  {labels.reportedIssues}
                </button>
              ) : null}
              {/* WHY: a menu may hold only menu items, so the note is hidden from the accessibility tree and read as the menu's description. */}
              {shareNote ? (
                <p id={SHARE_NOTE_ID} aria-hidden="true" {...partProps(classNames, "muted")}>
                  {labels.shareTabNote}
                </p>
              ) : null}
            </div>,
            document.body,
          )
        : null}

      {pending ? (
        <div data-bugreport-launcher {...partProps(classNames, "capture-hint")}>
          <p role="status">{hint}</p>
          <button type="button" {...partProps(classNames, "capture-cancel")} onClick={cancelWait}>
            {labels.captureCancel}
          </button>
        </div>
      ) : null}

      {session && !pending ? (
        <BugReportDialog
          capture={session.capture}
          labels={labels}
          context={session.context}
          environment={session.environment}
          diagnostics={session.diagnostics}
          submit={submit}
          onClose={close}
          classNames={classNames}
          nonce={nonce}
          technicalDetails={technicalDetails}
          onSent={sent}
          confirmation={confirmation}
        />
      ) : null}

      {reportsOpen && listReports ? (
        <ReportedIssuesPanel
          listReports={listReports}
          requestJoin={requestJoin}
          labels={labels}
          statusLabels={statusLabels}
          classNames={classNames}
          onClose={closeReports}
        />
      ) : null}

      {noticeMounted && typeof document !== "undefined"
        ? createPortal(
            <div {...partProps(classNames, "notice-region")} style={NOTICE_REGION_STYLE}>
              {/* WHY: the live region must exist before any send and hold the sentence once, so the visible notice is not drawn twice. */}
              <div role="status" aria-live="polite" aria-atomic="true" style={VISUALLY_HIDDEN}>
                {notice ? formatFiled(labels.sentNotice, notice.number) : null}
              </div>
              {notice ? (
                <SentNotice
                  key={notice.id}
                  text={formatFiled(labels.sentNotice, notice.number)}
                  closeLabel={labels.close}
                  classNames={classNames}
                  onDone={() => setNotice(null)}
                />
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// WHY: the menu is fixed to the viewport, so its place is in viewport coordinates; inline position wins over a host class's position: relative.
function placeMenu(
  anchor: Pick<DOMRect, "top" | "bottom" | "left">,
  size: Pick<DOMRect, "width" | "height">,
  view: { width: number; height: number },
): { top: number; left: number } {
  const below = anchor.bottom + MENU_GAP;
  const fitsBelow = below + size.height + MENU_MARGIN <= view.height;
  const wanted = fitsBelow ? below : anchor.top - MENU_GAP - size.height;
  return {
    top: Math.max(MENU_MARGIN, Math.min(wanted, view.height - size.height - MENU_MARGIN)),
    left: Math.max(MENU_MARGIN, Math.min(anchor.left, view.width - size.width - MENU_MARGIN)),
  };
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

type SentNoticeProps = {
  text: string;
  closeLabel: string;
  classNames?: BugReportClassNames;
  onDone: () => void;
};

// WHY: the notice stays while the pointer is over it or it has focus, so a reporter can read or reach its close button.
function SentNotice({ text, closeLabel, classNames, onDone }: SentNoticeProps) {
  const [fading, setFading] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;

  useEffect(() => {
    if (held) return;
    const reduced = prefersReducedMotion();
    // WHY: both timers are set together; a fade timer chained off the fade state would wait for a second render, which a fake clock does not run.
    const fade = reduced ? undefined : window.setTimeout(() => setFading(true), NOTICE_MS);
    const done = window.setTimeout(onDone, reduced ? NOTICE_MS : NOTICE_MS + NOTICE_FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(done);
    };
  }, [held]);

  return (
    <div
      {...partProps(classNames, "notice")}
      data-leaving={fading ? "" : undefined}
      onPointerEnter={() => {
        setFading(false);
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => {
        setFading(false);
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <p {...partProps(classNames, "notice-text")}>{text}</p>
      <button type="button" {...partProps(classNames, "notice-close")} onClick={onDone}>
        {closeLabel}
      </button>
    </div>
  );
}

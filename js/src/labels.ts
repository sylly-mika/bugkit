/**
 * Every string the button and dialog can render. The app passes its own
 * translated strings in (or nothing, for English), which is how bugkit stays
 * ignorant of i18n libraries. `filed` holds `{number}`, replaced with the
 * request number the server answers.
 */
export type BugReportKindLabels = {
  title: string;
  subtitle: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  descriptionRequired: string;
  impactLabel: string;
  impactBlocks: string;
  impactBlocksHint: string;
  impactWorkaround: string;
  impactWorkaroundHint: string;
  impactCosmetic: string;
  impactCosmeticHint: string;
  send: string;
};

export type BugReportLabels = {
  bug: BugReportKindLabels;
  feature: BugReportKindLabels;
  buttonLabel: string;
  back: string;
  kindLabel: string;
  kindBug: string;
  kindFeature: string;
  summaryLabel: string;
  summaryPlaceholder: string;
  summaryRequired: string;
  // WHY: optional so a v0.9.0 label literal still compiles; mergeLabels fills it from defaultLabels.
  summaryOrDescriptionRequired?: string;
  /** Live character count against the backend's cap, e.g. "120 / 5000". */
  characterCount: (used: number, limit: number) => string;
  saved: string;
  technicalTitle: string;
  technicalHint: string;
  contextRoute: string;
  contextVersion: string;
  contextRequestId: string;
  contextBrowser: string;
  contextViewport: string;
  contextTimestamp: string;
  sharedTitle: string;
  sharedHint: string;
  sharedBody: string;
  sensitiveTitle: string;
  sensitiveBody: string;
  screenshotTitle: string;
  capturePending: string;
  captureFailed: string;
  captureFallbackHint: string;
  // WHY: optional so a host's v0.8.0 label literal still compiles; mergeLabels fills them from defaultLabels.
  screenshotModes?: string;
  retakeDelayed?: string;
  retakeOnKey?: string;
  removeScreenshot?: string;
  screenshotRemoved?: string;
  captureReasonTooLarge?: string;
  captureReasonTimedOut?: string;
  captureReasonFailed?: string;
  captureCountdown?: (seconds: number) => string;
  captureKeyHint?: string;
  captureCancel?: string;
  buttonMenuHint?: string;
  screenshotNow?: string;
  screenshotInThreeSeconds?: string;
  screenshotOnKeyPress?: string;
  sendWithoutScreenshot?: string;
  uploadLabel: string;
  uploadRejected: string;
  /** Shown after Send when the annotated PNG was over the backend's cap and was dropped. */
  screenshotTooLarge: string;
  toolbarLabel: string;
  toolArrow: string;
  toolRect: string;
  toolFreehand: string;
  toolText: string;
  toolRedact: string;
  textInputLabel: string;
  undo: string;
  redo: string;
  zoomOut: string;
  zoomIn: string;
  zoomLevel: (percent: number) => string;
  fit: string;
  crop: string;
  replace: string;
  enterFullscreen: string;
  exitFullscreen: string;
  discardTitle: string;
  discardBody: string;
  discard: string;
  keepEditing: string;
  sending: string;
  close: string;
  successTitle: string;
  filed: string;
  // WHY: optional so a v0.9.0 label literal still compiles; mergeLabels fills it from defaultLabels.
  sentNotice?: string;
  failureTitle: string;
  copyToClipboard: string;
  copied: string;
  /** Shown when the clipboard is unavailable and the text has to be copied by hand. */
  copyManually: string;
  // WHY: optional so a v0.11.2 label literal still compiles; mergeLabels fills them from defaultLabels.
  reportedIssues?: string;
  reportsColumnTitle?: string;
  reportsColumnStatus?: string;
  reportsColumnReporter?: string;
  reportsColumnReported?: string;
  reportsColumnChanged?: string;
  reportsLoading?: string;
  reportsFailed?: string;
  reportsRetry?: string;
  reportsEmpty?: string;
  reportsUnknownReporter?: string;
  reportsPrevious?: string;
  reportsNext?: string;
  /** `{page}` and `{pages}` are replaced, e.g. "Page 2 of 5". */
  reportsPage?: string;
  // WHY: optional so a v0.13.2 label literal still compiles; mergeLabels fills them from defaultLabels.
  followReport?: string;
  followReportNote?: string;
  reportsOpen?: string;
  networkFailed?: string;
  shareTabNote?: string;
  // WHY: optional so a v0.14.0 label literal still compiles; mergeLabels fills them from defaultLabels.
  reportsFollow?: string;
  reportsWaiting?: string;
  reportsNoAccess?: string;
  // WHY: optional so a v0.15.0 label literal still compiles; mergeLabels fills them from defaultLabels.
  reportsJoin?: string;
  reportsJoinSent?: string;
  reportsJoinFailed?: string;
  reportsJoinFollowing?: string;
  reportsJoinWaiting?: string;
  reportsJoinNoAccess?: string;
};

/** `BugReportLabels` with every key present, as the components read them. */
export type ResolvedBugReportLabels = Required<BugReportLabels>;

/** The app's strings for the editor; `bug` and `feature` merge key by key. */
export type BugReportLabelOverrides = Partial<Omit<BugReportLabels, "bug" | "feature">> & {
  bug?: Partial<BugReportKindLabels>;
  feature?: Partial<BugReportKindLabels>;
};

export const defaultLabels: ResolvedBugReportLabels = {
  bug: {
    title: "Report a bug",
    subtitle: "Tell us what happened. You can draw on the screenshot to show where.",
    descriptionLabel: "What happened?",
    descriptionPlaceholder: "What were you doing, what went wrong, and what did you expect?",
    descriptionRequired: "Describe what happened.",
    impactLabel: "How much does it get in the way?",
    impactBlocks: "Blocks my work",
    impactBlocksHint: "I can't complete my work.",
    impactWorkaround: "I can work around it",
    impactWorkaroundHint: "I can keep working using a workaround.",
    impactCosmetic: "Small issue",
    impactCosmeticHint: "Minor issue, doesn't affect my work.",
    send: "Send report",
  },
  feature: {
    title: "Request a feature",
    subtitle: "Tell us what would help you. You can draw on the screenshot to show where.",
    descriptionLabel: "What would you like?",
    descriptionPlaceholder: "Describe what you need and why it would help.",
    descriptionRequired: "Describe what you would like.",
    impactLabel: "How much would it help?",
    impactBlocks: "I need it for my work",
    impactBlocksHint: "Part of my work can't be done without it.",
    impactWorkaround: "It would save me time",
    impactWorkaroundHint: "I can manage without it, but it takes longer.",
    impactCosmetic: "Nice to have",
    impactCosmeticHint: "A small improvement.",
    send: "Send request",
  },
  buttonLabel: "Report a bug",
  back: "Back",
  kindLabel: "What are you sending?",
  kindBug: "Bug",
  kindFeature: "Feature request",
  summaryLabel: "Summary",
  summaryPlaceholder: "One line that sums it up",
  summaryRequired: "Add a summary.",
  summaryOrDescriptionRequired: "Add a summary or describe what happened.",
  characterCount: (used, limit) => `${used} / ${limit}`,
  saved: "Your text is saved in this tab.",
  technicalTitle: "Technical details",
  technicalHint: "Your browser, this page and the window size",
  contextRoute: "Page",
  contextVersion: "Version",
  contextRequestId: "Support reference",
  contextBrowser: "Browser",
  contextViewport: "Window size",
  contextTimestamp: "Time",
  sharedTitle: "What will be shared",
  sharedHint: "The screenshot and these details go to the team.",
  sharedBody:
    "The marked-up screenshot, your summary, description and answers, the technical details, and recent error messages from this page.",
  sensitiveTitle: "Leave out private information",
  sensitiveBody:
    "Review your screenshot and remove any personal, confidential, or customer data before sending.",
  screenshotTitle: "Screenshot",
  capturePending: "Taking a screenshot…",
  captureFailed: "The screenshot could not be taken.",
  captureFallbackHint: "Paste a screenshot or upload one instead.",
  screenshotModes: "Screenshot options",
  retakeDelayed: "Retake in 3 seconds",
  retakeOnKey: "Retake on key press",
  removeScreenshot: "Send without screenshot",
  screenshotRemoved: "No screenshot will be sent.",
  captureReasonTooLarge: "This page has too much on screen to draw.",
  captureReasonTimedOut: "Drawing the page took too long.",
  captureReasonFailed: "The browser could not draw the page.",
  captureCountdown: (seconds) => `Screenshot in ${seconds}… Press Esc to cancel.`,
  captureKeyHint: "Arrange the page, then press S to take the screenshot. Press Esc to cancel.",
  captureCancel: "Cancel screenshot",
  buttonMenuHint: "choose how to take the screenshot",
  screenshotNow: "Screenshot now",
  screenshotInThreeSeconds: "Screenshot in 3 seconds",
  screenshotOnKeyPress: "Screenshot when I press S",
  sendWithoutScreenshot: "Send without screenshot",
  shareTabNote: "Your browser will ask to share this tab. Allow it to take the screenshot.",
  uploadLabel: "Upload an image",
  uploadRejected: "Choose a PNG image no larger than 5 MB.",
  screenshotTooLarge: "The screenshot was over 5 MB, so the report was sent without it.",
  toolbarLabel: "Screenshot tools",
  toolArrow: "Arrow",
  toolRect: "Box",
  toolFreehand: "Draw",
  toolText: "Text",
  toolRedact: "Hide",
  textInputLabel: "Text on the screenshot",
  undo: "Undo",
  redo: "Redo",
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  zoomLevel: (percent) => `${percent} %`,
  fit: "Fit",
  crop: "Crop",
  replace: "Replace",
  enterFullscreen: "Full screen",
  exitFullscreen: "Exit full screen",
  discardTitle: "Discard this report?",
  discardBody: "What you wrote and drew will be lost.",
  discard: "Discard",
  keepEditing: "Keep editing",
  sending: "Sending…",
  close: "Close",
  successTitle: "Thank you. Your report was sent.",
  filed: "The report number is #{number}. The team will look at it next.",
  sentNotice: "Report sent. Its number is #{number}. The team will look at it next.",
  failureTitle: "The report could not be sent. Your text is still here: send it again, or copy it.",
  networkFailed: "The report couldn't get through. Check your internet connection, then send it again.",
  copyToClipboard: "Copy the report",
  copied: "Copied",
  copyManually:
    "Copying is blocked in this browser. Select the text below and copy it.",
  reportedIssues: "Reported issues",
  reportsColumnTitle: "Title",
  reportsColumnStatus: "Status",
  reportsColumnReporter: "Reported by",
  reportsColumnReported: "Reported",
  reportsColumnChanged: "Last changed",
  reportsLoading: "Loading reports…",
  reportsFailed: "The reports could not be loaded.",
  reportsRetry: "Try again",
  reportsEmpty: "No reports yet. Reports you send show here with their status.",
  reportsUnknownReporter: "Unknown",
  reportsPrevious: "Previous",
  reportsNext: "Next",
  reportsPage: "Page {page} of {pages}",
  followReport: "Follow this report",
  followReportNote: "Opens in a new window.",
  reportsOpen: "Open report",
  reportsFollow: "Follow your report",
  reportsWaiting: "Waiting for approval",
  reportsNoAccess: "No access",
  reportsJoin: "Get a link to join",
  reportsJoinSent: "Check your email for a link to join.",
  reportsJoinFailed: "The link could not be sent. Try again.",
  reportsJoinFollowing: "You already follow these reports.",
  reportsJoinWaiting: "Your request to join is waiting for approval.",
  reportsJoinNoAccess: "Your email address can't join from here.",
};

/** The app's strings over the English defaults. An explicit `undefined` keeps the default. */
export function mergeLabels(overrides?: BugReportLabelOverrides): ResolvedBugReportLabels {
  const { bug, feature, ...rest } = overrides ?? {};
  return {
    ...defaultLabels,
    ...definedOnly(rest),
    bug: { ...defaultLabels.bug, ...definedOnly(bug) },
    feature: { ...defaultLabels.feature, ...definedOnly(feature) },
  };
}

function definedOnly<T extends object>(part: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(part ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Replaces every `{number}` in a label template with the request number. */
export function formatFiled(template: string, number: number): string {
  return template.split("{number}").join(String(number));
}

/** Replaces every `{page}` and `{pages}` in a label template. */
export function formatPage(template: string, page: number, pages: number): string {
  return template.split("{page}").join(String(page)).split("{pages}").join(String(pages));
}

export type ReportedStatusCategory = "triage" | "todo" | "in_progress" | "done" | "cancelled";

/** The host's text per status category; a category left out keeps its default. */
export type ReportedStatusLabels = Partial<Record<ReportedStatusCategory, string>>;

export const defaultStatusLabels: Record<ReportedStatusCategory, string> = {
  triage: "Received",
  todo: "Planned",
  in_progress: "In progress",
  done: "Done",
  cancelled: "Closed",
};

/** The text for a report's status; an unknown category shows the status name the backend sent. */
export function reportedStatusText(
  issue: { status: string; status_category: string },
  overrides?: ReportedStatusLabels,
): string {
  if (!Object.prototype.hasOwnProperty.call(defaultStatusLabels, issue.status_category)) return issue.status;
  const category = issue.status_category as ReportedStatusCategory;
  return overrides?.[category] ?? defaultStatusLabels[category];
}

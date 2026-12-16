import type { BugReportDialogProps } from "./BugReportDialog.js";
import { defaultLabels, defaultStatusLabels, formatFiled, mergeLabels, type BugReportKindLabels, type BugReportLabels } from "./labels.js";

const v080Kind: BugReportKindLabels = {
  title: "t",
  subtitle: "t",
  descriptionLabel: "t",
  descriptionPlaceholder: "t",
  descriptionRequired: "t",
  impactLabel: "t",
  impactBlocks: "t",
  impactBlocksHint: "t",
  impactWorkaround: "t",
  impactWorkaroundHint: "t",
  impactCosmetic: "t",
  impactCosmeticHint: "t",
  send: "t",
};

// WHY: a full label literal from before the optional keys must still compile.
const v080Labels: BugReportLabels = {
  bug: v080Kind,
  feature: v080Kind,
  buttonLabel: "t",
  back: "t",
  kindLabel: "t",
  kindBug: "t",
  kindFeature: "t",
  summaryLabel: "t",
  summaryPlaceholder: "t",
  summaryRequired: "t",
  characterCount: (used, limit) => `${used} / ${limit}`,
  saved: "t",
  technicalTitle: "t",
  technicalHint: "t",
  contextRoute: "t",
  contextVersion: "t",
  contextRequestId: "t",
  contextBrowser: "t",
  contextViewport: "t",
  contextTimestamp: "t",
  sharedTitle: "t",
  sharedHint: "t",
  sharedBody: "t",
  sensitiveTitle: "t",
  sensitiveBody: "t",
  screenshotTitle: "t",
  capturePending: "t",
  captureFailed: "t",
  captureFallbackHint: "t",
  uploadLabel: "t",
  uploadRejected: "t",
  screenshotTooLarge: "t",
  toolbarLabel: "t",
  toolArrow: "t",
  toolRect: "t",
  toolFreehand: "t",
  toolText: "t",
  toolRedact: "t",
  textInputLabel: "t",
  undo: "t",
  redo: "t",
  zoomOut: "t",
  zoomIn: "t",
  zoomLevel: (percent) => `${percent} %`,
  fit: "t",
  crop: "t",
  replace: "t",
  enterFullscreen: "t",
  exitFullscreen: "t",
  discardTitle: "t",
  discardBody: "t",
  discard: "t",
  keepEditing: "t",
  sending: "t",
  close: "t",
  successTitle: "t",
  filed: "t",
  failureTitle: "t",
  copyToClipboard: "t",
  copied: "t",
  copyManually: "t",
};

test("merges the app's labels over the English defaults", () => {
  const merged = mergeLabels({ bug: { send: "Sūtīt" }, back: undefined });
  expect(merged.bug.send).toBe("Sūtīt");
  expect(merged.feature.send).toBe("Send request");
  expect(merged.back).toBe("Back");
  expect(merged.buttonLabel).toBe("Report a bug");
  expect(defaultLabels.bug.send).toBe("Send report");
  expect(mergeLabels()).toEqual(defaultLabels);
});

test("merges an app's kind labels over the defaults key by key", () => {
  const merged = mergeLabels({ feature: { title: "Ideja" }, back: undefined });
  expect(merged.feature.title).toBe("Ideja");
  expect(merged.feature.send).toBe("Send request");
  expect(merged.bug.title).toBe("Report a bug");
  expect(merged.back).toBe("Back");
});

test("the screenshot menu's English defaults read as they do", () => {
  expect(defaultLabels.screenshotNow).toBe("Screenshot now");
  expect(defaultLabels.screenshotInThreeSeconds).toBe("Screenshot in 3 seconds");
  expect(defaultLabels.screenshotOnKeyPress).toBe("Screenshot when I press S");
  expect(defaultLabels.sendWithoutScreenshot).toBe("Send without screenshot");
  expect(defaultLabels.buttonMenuHint).toBe("choose how to take the screenshot");
});

test("puts the request number into the filed line", () => {
  expect(formatFiled(defaultLabels.filed, 42)).toBe("The report number is #42. The team will look at it next.");
  expect(formatFiled("{number} and {number}", 7)).toBe("7 and 7");
});

test.each<[string, string, string]>([
  ["bug.subtitle", defaultLabels.bug.subtitle, "Tell us what happened. You can draw on the screenshot to show where."],
  ["bug.descriptionPlaceholder", defaultLabels.bug.descriptionPlaceholder, "What were you doing, what went wrong, and what did you expect?"],
  ["bug.descriptionRequired", defaultLabels.bug.descriptionRequired, "Describe what happened."],
  ["bug.impactWorkaround", defaultLabels.bug.impactWorkaround, "I can work around it"],
  ["bug.impactCosmetic", defaultLabels.bug.impactCosmetic, "Small issue"],
  ["feature.subtitle", defaultLabels.feature.subtitle, "Tell us what would help you. You can draw on the screenshot to show where."],
  ["feature.descriptionRequired", defaultLabels.feature.descriptionRequired, "Describe what you would like."],
  ["summaryRequired", defaultLabels.summaryRequired, "Add a summary."],
  ["saved", defaultLabels.saved, "Your text is saved in this tab."],
  ["technicalHint", defaultLabels.technicalHint, "Your browser, this page and the window size"],
  ["contextRequestId", defaultLabels.contextRequestId, "Support reference"],
  ["contextViewport", defaultLabels.contextViewport, "Window size"],
  ["sharedHint", defaultLabels.sharedHint, "The screenshot and these details go to the team."],
  ["sharedBody", defaultLabels.sharedBody, "The marked-up screenshot, your summary, description and answers, the technical details, and recent error messages from this page."],
  ["sensitiveTitle", defaultLabels.sensitiveTitle, "Leave out private information"],
  ["captureFallbackHint", defaultLabels.captureFallbackHint, "Paste a screenshot or upload one instead."],
  ["toolRedact", defaultLabels.toolRedact, "Hide"],
  ["sentNotice", formatFiled(defaultLabels.sentNotice, 42), "Report sent. Its number is #42. The team will look at it next."],
  ["copyManually", defaultLabels.copyManually, "Copying is blocked in this browser. Select the text below and copy it."],
  ["reportsEmpty", defaultLabels.reportsEmpty, "No reports yet. Reports you send show here with their status."],
  ["failureTitle", defaultLabels.failureTitle, "The report could not be sent. Your text is still here: send it again, or copy it."],
  ["networkFailed", defaultLabels.networkFailed, "The report couldn't get through. Check your internet connection, then send it again."],
  ["shareTabNote", defaultLabels.shareTabNote, "Your browser will ask to share this tab. Allow it to take the screenshot."],
  ["reportsFollow", defaultLabels.reportsFollow, "Follow your report"],
  ["reportsWaiting", defaultLabels.reportsWaiting, "Waiting for approval"],
  ["reportsNoAccess", defaultLabels.reportsNoAccess, "No access"],
  ["reportsJoin", defaultLabels.reportsJoin, "Get a link to join"],
  ["reportsJoinSent", defaultLabels.reportsJoinSent, "Check your email for a link to join."],
  ["reportsJoinFailed", defaultLabels.reportsJoinFailed, "The link could not be sent. Try again."],
  ["reportsJoinFollowing", defaultLabels.reportsJoinFollowing, "You already follow these reports."],
  ["reportsJoinWaiting", defaultLabels.reportsJoinWaiting, "Your request to join is waiting for approval."],
  ["reportsJoinNoAccess", defaultLabels.reportsJoinNoAccess, "Your email address can't join from here."],
])("the default %s reads plainly", (_key, actual, expected) => {
  expect(actual).toBe(expected);
});

const defaultTexts: string[] = [
  ...Object.values(defaultLabels).filter((value): value is string => typeof value === "string"),
  ...Object.values(defaultLabels.bug),
  ...Object.values(defaultLabels.feature),
  defaultLabels.characterCount(12, 5000),
  defaultLabels.captureCountdown(3),
  defaultLabels.zoomLevel(100),
  ...Object.values(defaultStatusLabels),
];

test.each<[string, RegExp]>([
  ["please", /\bplease\b/i],
  ["Ctrl", /ctrl/i],
  ["valid", /\b(in)?valid\b/i],
])("no English default says %s", (_word, pattern) => {
  expect(defaultTexts.filter((text) => pattern.test(text))).toEqual([]);
});

test("a v0.8.0 label literal still merges, with the v0.9.0 strings from the defaults", () => {
  const merged = mergeLabels(v080Labels);
  expect(merged.buttonLabel).toBe("t");
  expect(merged.retakeDelayed).toBe(defaultLabels.retakeDelayed);
  expect(merged.captureCancel).toBe(defaultLabels.captureCancel);
  expect(merged.captureCountdown(3)).toBe("Screenshot in 3… Press Esc to cancel.");
});

test("a v0.8.0 label literal is accepted by the dialog's labels prop", () => {
  const dialogLabels: BugReportDialogProps["labels"] = v080Labels;
  expect(dialogLabels).toBe(v080Labels);
});

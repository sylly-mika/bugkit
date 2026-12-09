import { capturePage } from "./capture.js";
import type { CaptureResult, CaptureTrace } from "./capture.js";
import type { CaptureRecord } from "./payload.js";
import { imageAllowed, LAUNCHER_ATTRIBUTE } from "./pictureRules.js";

export const SHARE_TIMEOUT_MS = 60_000;

const FRAME_TIMEOUT_MS = 5_000;
const FRAME_SETTLE_MS = 300;
const PICTURE_BYTES = 4 * 1024 * 1024;
const PICTURE_LIMIT_BYTES = 5 * 1024 * 1024;
const SHRINK_STEP = 0.75;
const SHRINK_PASSES = 4;

const SHARE_OPTIONS = {
  video: { displaySurface: "browser" },
  audio: false,
  preferCurrentTab: true,
  selfBrowserSurface: "include",
  surfaceSwitching: "exclude",
  monitorTypeSurfaces: "exclude",
} as DisplayMediaStreamOptions;

type ShareResult = { stream: MediaStream } | { error: string };

export type Share = Promise<ShareResult>;

type Frame = { dataUrl: string } | { error: string };

/** Asks the browser for a tab to share. Never rejects; calls getDisplayMedia before it returns. */
export function requestShare(): Share {
  const media = navigator.mediaDevices;
  if (!media?.getDisplayMedia) return Promise.resolve({ error: "unsupported" });

  let request: Promise<MediaStream>;
  try {
    request = media.getDisplayMedia(SHARE_OPTIONS);
  } catch (error) {
    return Promise.resolve({ error: errorName(error) });
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<ShareResult>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve({ error: "PromptTimeout" });
    }, SHARE_TIMEOUT_MS);
  });
  // WHY: a stream that arrives after the timeout has no one to show it to, so its tracks stop at once.
  const granted = request.then<ShareResult, ShareResult>(
    (stream) => {
      if (timedOut) stopTracks(stream);
      return { stream };
    },
    (error: unknown) => ({ error: errorName(error) }),
  );
  return Promise.race([granted, timeout]).finally(() => clearTimeout(timer));
}

/** Stops every track of the share once it settles, whatever the flow that asked for it did. */
export function stopShare(share: Share): void {
  void share.then((result) => {
    if ("stream" in result) stopTracks(result.stream);
  });
}

/** The browser's frame when it can be had, else the page redraw. Never rejects. */
export async function takeScreenshot(options: {
  share: Share | null;
  allowedImageOrigins?: string[];
  captureFonts?: boolean;
}): Promise<CaptureResult> {
  let browserError: string | undefined;
  if (options.share) {
    const frame = await grabShared(options.share, [
      window.location.origin,
      ...(options.allowedImageOrigins ?? []),
    ]);
    if ("dataUrl" in frame) {
      return { ok: true, dataUrl: frame.dataUrl, record: { method: "browser" } };
    }
    browserError = frame.error;
  }

  const trace: CaptureTrace = {};
  let result: CaptureResult;
  try {
    result = await capturePage({
      allowedImageOrigins: options.allowedImageOrigins,
      captureFonts: options.captureFonts,
      trace,
    });
  } catch (error) {
    trace.error = errorName(error);
    result = { ok: false, reason: "failed" };
  }

  if (result.ok) {
    return {
      ...result,
      record: record({
        method: "redraw",
        error: trace.error,
        error_message: trace.errorMessage,
        reduced: trace.reduced,
        elements: trace.elements,
        browser_error: browserError,
      }),
    };
  }
  return {
    ...result,
    record: record({
      method: "none",
      reason: result.reason,
      error: trace.error,
      error_message: trace.errorMessage,
      elements: trace.elements,
      browser_error: browserError,
    }),
  };
}

async function grabShared(share: Share, origins: string[]): Promise<Frame> {
  const result = await share;
  if (!("stream" in result)) return { error: result.error };
  try {
    return await grabFrame(result.stream, origins);
  } catch (error) {
    return { error: errorName(error) };
  } finally {
    stopTracks(result.stream);
  }
}

async function grabFrame(stream: MediaStream, origins: string[]): Promise<Frame> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState === "ended") return { error: "StreamEnded" };
  const surface = track.getSettings().displaySurface;
  if (surface !== undefined && surface !== "browser") return { error: "WrongSurface" };

  const restore = hideUnwanted(origins);
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  try {
    if (!(await playWithin(video, FRAME_TIMEOUT_MS))) return { error: "FrameTimeout" };
    // WHY: Chrome's sharing bar reflows the tab when the share starts; the frame is taken after it settles.
    await new Promise<void>((resolve) => setTimeout(resolve, FRAME_SETTLE_MS));
    if (video.videoWidth === 0) return { error: "NoFrame" };
    return drawFrame(video);
  } finally {
    restore();
  }
}

/** Hides what must not appear in the frame, and returns the function that puts back what it hid. */
function hideUnwanted(origins: string[]): () => void {
  const targets: HTMLElement[] = [
    ...Array.from(document.querySelectorAll<HTMLElement>(`[${LAUNCHER_ATTRIBUTE}]`)),
    ...Array.from(document.querySelectorAll<HTMLImageElement>("img")).filter(
      (img) => !imageAllowed(img, origins),
    ),
    ...Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe")).filter(foreignFrame),
  ];
  const saved = targets.map((el) => ({
    el,
    value: el.style.getPropertyValue("visibility"),
    priority: el.style.getPropertyPriority("visibility"),
  }));
  for (const el of targets) el.style.setProperty("visibility", "hidden", "important");
  return () => {
    for (const { el, value, priority } of saved) el.style.setProperty("visibility", value, priority);
  };
}

function foreignFrame(frame: HTMLIFrameElement): boolean {
  try {
    return new URL(frame.src, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

async function playWithin(video: HTMLVideoElement, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([video.play().then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function drawFrame(video: HTMLVideoElement): Frame {
  let scale = Math.min(1, window.innerWidth / video.videoWidth);
  let dataUrl = drawAt(video, scale);
  for (
    let pass = 0;
    pass < SHRINK_PASSES && dataUrl !== null && decodedBytes(dataUrl) > PICTURE_BYTES;
    pass++
  ) {
    scale *= SHRINK_STEP;
    dataUrl = drawAt(video, scale);
  }
  if (dataUrl === null) return { error: "NoCanvas" };
  if (decodedBytes(dataUrl) > PICTURE_LIMIT_BYTES) return { error: "TooLarge" };
  return { dataUrl };
}

function drawAt(video: HTMLVideoElement, scale: number): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

function decodedBytes(dataUrl: string): number {
  return (dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75;
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function record(fields: CaptureRecord): CaptureRecord {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as CaptureRecord;
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (error instanceof Event) return error.type;
  return "unknown";
}

import { getFontEmbedCSS, toPng } from "html-to-image";
import type { CaptureRecord } from "./payload.js";
import { imageAllowed, LAUNCHER_ATTRIBUTE } from "./pictureRules.js";
import { scrubText } from "./scrub.js";

export const CAPTURE_TIMEOUT_MS = 15_000;
export const CAPTURE_NODE_CAP = 3_000;
export const CAPTURE_NODE_LIMIT = 20_000;

export type CaptureResult = (
  | { ok: true; dataUrl: string }
  | { ok: false; reason: "too-many-nodes" | "timed-out" | "failed" | "skipped" }
) & { record?: CaptureRecord };

export type CaptureTrace = { elements?: number; error?: string; errorMessage?: string; reduced?: boolean };

export type CaptureOptions = {
  root?: HTMLElement;
  nodeCap?: number;
  softCap?: number;
  timeoutMs?: number;
  allowedImageOrigins?: string[];
  captureFonts?: boolean;
  trace?: CaptureTrace;
};

/**
 * What survives into the clone. Two exclusions, both about the picture being of
 * the page rather than of us.
 *
 * The launcher goes first: it is our control and not the page's, and it is the
 * one element mid-interaction at the instant of the shot. A report should show
 * the screen being described, without the button pressed to describe it.
 *
 * Then the images. One uncontrolled <img> can cost the whole screenshot, so
 * anything outside the allow-list is dropped from the clone rather than fetched.
 *
 * The caller's list is additive, never a replacement: the page's own origin is
 * always allowed, because an image the panel serves itself can never be the
 * uncontrolled one this guard exists for, and a caller that named a bucket
 * origin did not mean to blank its own logo.
 *
 * It is a parameter at all because the two images that matter here pull in
 * opposite directions: the OSM tiles on a site's map are third-party and must go,
 * while the plan pin map is served from our own uploads bucket on an origin
 * that differs between dev (MinIO on its own port) and prod (a Spaces host).
 * The caller knows which origins those are; this module does not.
 */
function captureFilter(allowedOrigins: string[], dropped: Set<Element>, images: boolean) {
  return (node: HTMLElement): boolean => {
    if (node instanceof Element && (node.hasAttribute(LAUNCHER_ATTRIBUTE) || dropped.has(node))) {
      return false;
    }

    if (!(node instanceof HTMLImageElement)) {
      return true;
    }

    if (!images) {
      return false;
    }

    // WHY: html-to-image fetches img.src, and an img without a src attribute (a ProseMirror separator, say) resolves to the page URL; the fetch returns HTML that the browser cannot decode, which rejects the whole redraw.
    if (!node.getAttribute("src")) {
      return false;
    }

    return imageAllowed(node, allowedOrigins);
  };
}

/**
 * WHY: html-to-image clones every element it is given, so what is off screen is
 * planned here before the clone. A box that is off screen and holds nothing on
 * screen is kept as an empty box, so the layout around it stays put; past the
 * soft cap the bare pass drops those boxes instead.
 */
function planClone(root: HTMLElement, framed: boolean, bare: boolean) {
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  const hidden = new Set<Element>();
  const off = new Set<Element>();
  const flat = new Set<Element>();
  const dropped = new Set<Element>();
  let count = 0;
  let boxes = 0;
  const measure = (el: Element): void => {
    const display = window.getComputedStyle(el).display;
    if (display === "none" && el.tagName !== "STYLE") {
      hidden.add(el);
      return;
    }
    if (display === "inline" || display === "contents") flat.add(el);
    const svg = el.tagName.toLowerCase() === "svg";
    const children = svg ? [] : Array.from(el.children);
    children.forEach(measure);
    if (!framed || (svg && el.querySelector("defs, symbol"))) return;
    const shown = children.filter((child) => !hidden.has(child));
    if (!shown.every((child) => off.has(child))) return;
    const box = el.getBoundingClientRect();
    const sized = box.width > 0 || box.height > 0;
    const outside = box.right <= 0 || box.bottom <= 0 || box.left >= width || box.top >= height;
    if (sized ? outside : shown.length > 0) off.add(el);
  };
  const walk = (parent: Element): void => {
    for (const child of Array.from(parent.children)) {
      const empty = off.has(child) && !flat.has(child);
      if (hidden.has(child) || (empty && bare)) {
        dropped.add(child);
        continue;
      }
      count += 1;
      if (child.tagName.toLowerCase() === "svg") continue;
      if (empty) {
        boxes += 1;
        Array.from(child.children).forEach((inner) => dropped.add(inner));
        continue;
      }
      walk(child);
    }
  };
  Array.from(root.children).forEach(measure);
  walk(root);
  return { dropped, count, boxes };
}

/**
 * What the reporter sees, not the whole document. html-to-image sizes the
 * picture from the node and lays the clone out inside an SVG of that size,
 * where `position: fixed` resolves against the picture — so a full-document
 * shot spread a modal's backdrop over every screen of a long page and left the
 * modal at the top of it, and never showed what the reporter had scrolled to.
 * A viewport-sized picture, with the document-sized clone pulled up by the
 * scroll offset, shows the screen as it was and the fixed overlays where they
 * were. Sticky chrome is the exception: with no scrollport in the picture it
 * sits at its flow position, so a scrolled page loses its header — the route
 * in the report's context table is what names the page. A margin, not a
 * transform: a transformed root becomes the containing block of every fixed
 * descendant and would drag the overlays up with the page. The viewport is
 * measured on the document element, which excludes the scrollbars that
 * window.innerWidth counts; the fallback is for a runtime that reports 0.
 */
function viewportFraming(root: HTMLElement) {
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
  return {
    width: viewportWidth,
    height: viewportHeight,
    style: {
      width: `${Math.max(root.scrollWidth, viewportWidth)}px`,
      height: `${Math.max(root.scrollHeight, viewportHeight)}px`,
      marginTop: `${-window.scrollY}px`,
      marginLeft: `${-window.scrollX}px`,
    },
  };
}

const SCROLL_ATTRIBUTE = "data-bugkit-scroll";

/**
 * WHY: html-to-image has no onCloneNode hook, so the scrolled elements carry
 * their marker attribute on the live page only while a capture runs: the clone
 * copies attributes, and fontEmbedCSS reaches the clone alone. The marks are
 * removed when the capture ends, whatever its outcome.
 */
function markScrolled(root: HTMLElement): { css: string; unmark: () => void } {
  const rules: string[] = [];
  const marked: Element[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (el.scrollTop === 0 && el.scrollLeft === 0) {
      continue;
    }
    const n = String(marked.length);
    el.setAttribute(SCROLL_ATTRIBUTE, n);
    marked.push(el);
    rules.push(
      `[${SCROLL_ATTRIBUTE}="${n}"] > * { translate: ${-el.scrollLeft}px ${-el.scrollTop}px !important; }`,
    );
  }
  return {
    css: rules.join("\n"),
    unmark: () => {
      for (const el of marked) {
        el.removeAttribute(SCROLL_ATTRIBUTE);
      }
    },
  };
}

const LAYER_ATTRIBUTE = "data-bugkit-layer";
const LAYER_PSEUDOS = ["", "::before", "::after"];

function borderImageURL(el: Element, pseudo: string): string | null {
  const source = window.getComputedStyle(el, pseudo || null).getPropertyValue("border-image-source");
  const match = /url\(\s*["']?([^"')]+?)["']?\s*\)/.exec(source);
  try {
    return match ? new URL(match[1], document.baseURI).href : null;
  } catch {
    return null;
  }
}

function borderImageLonghands(el: Element, pseudo: string): string {
  const style = window.getComputedStyle(el, pseudo || null);
  return ["slice", "width", "outset", "repeat"]
    .map((name) => {
      const value = style.getPropertyValue(`border-image-${name}`);
      return value ? `border-image-${name}: ${value} !important;` : "";
    })
    .join(" ");
}

async function toDataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`seal responded ${response.status}`);
  }
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * WHY: html-to-image inlines only background images into the clone, so a
 * border-image seal such as `.ink-seal::before` reaches the picture as a
 * relative URL that the SVG cannot load, and the layer paints nothing. The
 * seal is read from the live page and set on the clone as a data URL. A seal
 * that cannot be read is left out rather than failing the capture. As with the
 * scroll marks, the layer marker is on the live element only while a capture
 * runs, and it is removed when the capture ends.
 */
function markBorderImages(
  root: HTMLElement,
  allowedOrigins: string[],
): { css: Promise<string>; unmark: () => void } {
  const marked: Element[] = [];
  const pending: Promise<string>[] = [];
  try {
    for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
      const layers = LAYER_PSEUDOS.flatMap((pseudo) => {
        const url = borderImageURL(el, pseudo);
        return url && allowedOrigins.includes(new URL(url).origin)
          ? [{ pseudo, url, longhands: borderImageLonghands(el, pseudo) }]
          : [];
      });
      if (layers.length === 0) {
        continue;
      }
      const n = String(marked.length);
      el.setAttribute(LAYER_ATTRIBUTE, n);
      marked.push(el);
      for (const { pseudo, url, longhands } of layers) {
        pending.push(
          cachedRead(`seal:${url}`, () => toDataUrl(url)).then((dataUrl) =>
            dataUrl
              ? `[${LAYER_ATTRIBUTE}="${n}"]${pseudo} { border-image-source: url("${dataUrl}") !important; ${longhands} }`
              : "",
          ),
        );
      }
    }
  } catch (error) {
    for (const el of marked) {
      el.removeAttribute(LAYER_ATTRIBUTE);
    }
    throw error;
  }
  return {
    css: Promise.all(pending).then((rules) => rules.filter(Boolean).join("\n")),
    unmark: () => {
      for (const el of marked) {
        el.removeAttribute(LAYER_ATTRIBUTE);
      }
    },
  };
}

const READ_BOUND_MS = 1_500;

function within<T>(pending: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), READ_BOUND_MS);
  });
  return Promise.race([pending.catch(() => fallback), bound]).finally(() => clearTimeout(timer));
}

/**
 * WHY: the page's fonts and seals do not change between reports, and
 * html-to-image would otherwise walk every stylesheet and fetch every font again
 * on each capture. A read that fails is dropped, so the next capture reads it
 * again; so is a font list that still holds a font's url, which html-to-image
 * leaves there when it cannot fetch the font (a 404 is not a rejected read). A
 * read that is still pending after READ_BOUND_MS is left out of this
 * capture, and the read itself is kept, so a slow font serves the captures
 * after it.
 */
const reads = new Map<string, Promise<string>>();

export function clearPageFonts(): void {
  reads.clear();
}

function cachedRead(key: string, read: () => Promise<string>): Promise<string | null> {
  let pending = reads.get(key);
  if (!pending) {
    const fresh = Promise.resolve().then(read);
    fresh.catch(() => reads.delete(key));
    reads.set(key, fresh);
    pending = fresh;
  }
  return within(pending, null);
}

/**
 * WHY: with woff2 preferred, html-to-image leaves a face declared in another
 * format as a bare `@font-face` with no `src`, so that face is read again in
 * whatever format the page declares.
 */
const FACE_WITHOUT_SOURCE = /@font-face\s*\{(?![^}]*\bsrc\s*:)/;

function pageFontCSS(): Promise<string | null> {
  return cachedRead("fonts", () =>
    getFontEmbedCSS(document.body, { preferredFontFormat: "woff2" })
      .then((css) => (FACE_WITHOUT_SOURCE.test(css) ? getFontEmbedCSS(document.body) : css))
      .then((css) => {
        if (/src:[^}]*?\burl\((?!["']?data:)/.test(css)) {
          reads.delete("fonts");
        }
        return css;
      }),
  );
}

/**
 * WHY: marking can throw after the scroll marks are set, and the finally in
 * capturePage only runs once marking has returned, so the scroll marks are
 * taken off here before the error leaves.
 */
function markPage(root: HTMLElement, allowedOrigins: string[]) {
  const scrolled = markScrolled(root);
  try {
    return { scrolled, borders: markBorderImages(root, allowedOrigins) };
  } catch (error) {
    scrolled.unmark();
    throw error;
  }
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (error instanceof Event) return error.type;
  return "unknown";
}

/** WHY: the first error is the one that made the picture need a reduced attempt; later ones are its echoes. */
function noteError(trace: CaptureTrace | undefined, error: unknown): void {
  if (!trace || trace.error !== undefined) return;
  trace.error = errorName(error);
  if (error instanceof Error && error.message) {
    trace.errorMessage = scrubText(error.message.replace(/\?\S*/g, ""), { limit: 200 });
  }
}

type RedrawAttempt = { fonts: boolean; images: boolean };

/**
 * WHY: html-to-image does not say which element threw, so a retry cannot leave
 * out just that one. The last attempt drops every image instead, which still
 * yields the page's text and boxes rather than no picture at all.
 */
function redrawAttempts(hasFonts: boolean): RedrawAttempt[] {
  const attempts: RedrawAttempt[] = [{ fonts: hasFonts, images: true }];
  if (hasFonts) attempts.push({ fonts: false, images: true });
  attempts.push({ fonts: false, images: false });
  return attempts;
}

export async function capturePage(options: CaptureOptions = {}): Promise<CaptureResult> {
  const root = options.root ?? document.body;
  const nodeCap = options.nodeCap ?? CAPTURE_NODE_LIMIT;
  const softCap = options.softCap ?? CAPTURE_NODE_CAP;
  const timeoutMs = options.timeoutMs ?? CAPTURE_TIMEOUT_MS;
  const captureFonts = options.captureFonts ?? true;
  const allowedOrigins = [window.location.origin, ...(options.allowedImageOrigins ?? [])];
  const framed = root === document.body;

  const { scrolled, borders } = markPage(root, allowedOrigins);
  let plan: ReturnType<typeof planClone>;
  let bare = false;
  try {
    plan = planClone(root, framed, false);
    if (framed && plan.boxes > softCap) {
      plan = planClone(root, framed, true);
      bare = true;
    }
  } catch (error) {
    scrolled.unmark();
    borders.unmark();
    throw error;
  }
  if (options.trace) options.trace.elements = plan.count;

  // Counted first, never raced. toPng walks and clones the tree synchronously,
  // so a 5,000-row table freezes the tab for as long as that takes and the
  // timeout below would never get a turn to fire.
  if (plan.count > nodeCap) {
    scrolled.unmark();
    borders.unmark();
    return { ok: false, reason: "too-many-nodes" };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abandoned = false;

  const timeout = new Promise<CaptureResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: "timed-out" }), timeoutMs);
  });

  const capture: Promise<CaptureResult> = Promise.all([
    captureFonts ? pageFontCSS() : Promise.resolve(null),
    borders.css,
  ])
    .then(async ([fonts, borderCSS]) => {
      const framing = framed ? viewportFraming(root) : null;
      if (framing && bare) {
        framing.style.marginTop = "0px";
        framing.style.marginLeft = "0px";
      }
      const draw = (attempt: RedrawAttempt): Promise<string> => {
        const fontEmbedCSS = [attempt.fonts ? fonts : null, scrolled.css, attempt.images ? borderCSS : null]
          .filter(Boolean)
          .join("\n");
        return toPng(root, {
          // Deliberately off. html-to-image appends `?<timestamp>` to EVERY resource
          // URL when it is on, blob: included — and a blob URL with a query string
          // does not resolve, so every image the panel serves through
          // URL.createObjectURL comes back ERR_FILE_NOT_FOUND and lands on the
          // placeholder below. That is the floor plan and every station pin icon on
          // the plan editor: the one page whose whole content is an image.
          cacheBust: false,
          // Left to itself html-to-image renders at devicePixelRatio, so a long page
          // on a 2x display rasterises to four times the pixels and sails past the
          // backend's 5 MB PNG cap. A bug report needs legible, not retina.
          pixelRatio: 1,
          // WHY: a label set in the page's web font wraps differently in the browser's
          // fallback face; the pass inlines the @font-face rules the page uses.
          skipFonts: !attempt.fonts,
          filter: captureFilter(allowedOrigins, plan.dropped, attempt.images),
          // A single image that cannot be inlined leaves a transparent hole rather
          // than rejecting the export, so a page with one broken asset still yields
          // a usable screenshot.
          imagePlaceholder:
            "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
          // A caller's own root is photographed whole; the page is framed.
          ...(framing ?? {}),
          ...(fontEmbedCSS ? { fontEmbedCSS } : {}),
        });
      };

      let failure: unknown;
      const attempts = redrawAttempts(Boolean(fonts));
      for (const [index, attempt] of attempts.entries()) {
        if (abandoned) break;
        try {
          const dataUrl = await draw(attempt);
          if (index > 0 && options.trace) options.trace.reduced = true;
          return dataUrl;
        } catch (error) {
          failure ??= error;
          noteError(options.trace, error);
        }
      }
      throw failure;
    })
    .then((dataUrl): CaptureResult => ({ ok: true, dataUrl }))
    .catch((error): CaptureResult => {
      noteError(options.trace, error);
      return { ok: false, reason: "failed" };
    });

  try {
    return await Promise.race([capture, timeout]);
  } finally {
    abandoned = true;
    clearTimeout(timer);
    scrolled.unmark();
    borders.unmark();
  }
}

import { getFontEmbedCSS, toPng } from "html-to-image";
import { capturePage, clearPageFonts, type CaptureTrace } from "./capture.js";

vi.mock("html-to-image", () => ({ toPng: vi.fn(), getFontEmbedCSS: vi.fn() }));

const toPngMock = vi.mocked(toPng);
const getFontEmbedCSSMock = vi.mocked(getFontEmbedCSS);

function pageWithSealLayer(
  url = "http://localhost:3000/ink/brush-seal.webp",
  pseudo = "::before",
): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "ink-seal";
  document.body.append(button);
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element, state?: string | null) =>
      ({
        getPropertyValue: (prop: string) =>
          el === button && (state || "") === pseudo && prop === "border-image-source"
            ? `url("${url}")`
            : "",
      }) as unknown as CSSStyleDeclaration,
  );
  return button;
}

const MARKS = "[data-bugkit-scroll], [data-bugkit-layer]";

const BOXES = {
  on: { top: 10, bottom: 30, left: 0, right: 100, width: 100, height: 20 },
  off: { top: 5000, bottom: 5020, left: 0, right: 100, width: 100, height: 20 },
  unmarked: { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 },
};

function spyBoxes(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = BOXES[(this.getAttribute("data-box") ?? "unmarked") as keyof typeof BOXES];
    return { ...box, x: box.left, y: box.top, toJSON: () => box } as DOMRect;
  });
}

function boxed(kind: "on" | "off" | null, children: Element[] = []): HTMLDivElement {
  const el = document.createElement("div");
  if (kind) el.setAttribute("data-box", kind);
  el.append(...children);
  return el;
}

function pageWithMarkedElements(): void {
  const panel = document.createElement("div");
  document.body.append(panel);
  Object.defineProperty(panel, "scrollTop", { value: 120, configurable: true });
  pageWithSealLayer();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
}

describe("capturePage", () => {
  beforeEach(() => {
    toPngMock.mockReset();
    getFontEmbedCSSMock.mockReset();
    getFontEmbedCSSMock.mockResolvedValue("");
    clearPageFonts();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns the data URL when html-to-image resolves", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await expect(capturePage()).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
  });

  // The cap is checked before starting, never raced: toPng clones the tree
  // synchronously, so on a huge table the timeout below never gets a turn.
  it("skips capture entirely when the node count is over the cap", async () => {
    document.body.innerHTML = "<div><span></span><span></span><span></span></div>";

    await expect(capturePage({ nodeCap: 2 })).resolves.toEqual({
      ok: false,
      reason: "too-many-nodes",
    });
    expect(toPngMock).not.toHaveBeenCalled();
  });

  it("abandons a capture that never resolves", async () => {
    vi.useFakeTimers();
    toPngMock.mockReturnValue(new Promise(() => {}));

    const pending = capturePage({ timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: false, reason: "timed-out" });
    vi.useRealTimers();
  });

  it("reports a rejected capture as a failure rather than throwing", async () => {
    toPngMock.mockRejectedValue(new Error("tainted canvas"));

    await expect(capturePage()).resolves.toEqual({ ok: false, reason: "failed" });
  });

  // WHY: jsdom keeps scrollTop at 0, so the offsets are set on the elements.
  it("shows a scrolled inner panel scrolled", async () => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    const c = document.createElement("div");
    document.body.append(a, b, c);
    Object.defineProperty(a, "scrollTop", { value: 120, configurable: true });
    Object.defineProperty(c, "scrollLeft", { value: 40, configurable: true });

    let markedDuringCapture: (string | null)[] = [];
    toPngMock.mockImplementation(() => {
      markedDuringCapture = [a, b, c].map((el) => el.getAttribute("data-bugkit-scroll"));
      return Promise.resolve("data:image/png;base64,AAAA");
    });

    await capturePage();

    expect(markedDuringCapture).toEqual(["0", null, "1"]);
    expect(toPngMock.mock.calls[0][1]?.fontEmbedCSS).toBe(
      '[data-bugkit-scroll="0"] > * { translate: 0px -120px !important; }\n' +
        '[data-bugkit-scroll="1"] > * { translate: -40px 0px !important; }',
    );
    expect(document.querySelector("[data-bugkit-scroll]")).toBeNull();
  });

  it("shows a page scrolled inside the body", async () => {
    Object.defineProperty(document.body, "scrollTop", { value: 120, configurable: true });
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    try {
      await capturePage();
    } finally {
      Reflect.deleteProperty(document.body, "scrollTop");
    }

    expect(toPngMock.mock.calls[0][1]?.fontEmbedCSS).toBe(
      '[data-bugkit-scroll="0"] > * { translate: 0px -120px !important; }',
    );
    expect(document.body.hasAttribute("data-bugkit-scroll")).toBe(false);
  });

  it("unmarks the page when the capture fails", async () => {
    const a = document.createElement("div");
    document.body.append(a);
    Object.defineProperty(a, "scrollTop", { value: 120, configurable: true });

    let markedDuringCapture: string | null = null;
    toPngMock.mockImplementation(() => {
      markedDuringCapture = a.getAttribute("data-bugkit-scroll");
      return Promise.reject(new Error("tainted canvas"));
    });

    await expect(capturePage()).resolves.toEqual({ ok: false, reason: "failed" });
    expect(markedDuringCapture).toBe("0");
    expect(document.querySelector("[data-bugkit-scroll]")).toBeNull();
  });

  it("takes its marks off the page when the capture resolves", async () => {
    pageWithMarkedElements();
    let markedDuringCapture = 0;
    toPngMock.mockImplementation(() => {
      markedDuringCapture = document.querySelectorAll(MARKS).length;
      return Promise.resolve("data:image/png;base64,AAAA");
    });

    await expect(capturePage()).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(markedDuringCapture).toBe(2);
    expect(document.querySelector(MARKS)).toBeNull();
  });

  it("takes its marks off the page when the capture rejects", async () => {
    pageWithMarkedElements();
    let markedDuringCapture = 0;
    toPngMock.mockImplementation(() => {
      markedDuringCapture = document.querySelectorAll(MARKS).length;
      return Promise.reject(new Error("tainted canvas"));
    });

    await expect(capturePage()).resolves.toEqual({ ok: false, reason: "failed" });
    expect(markedDuringCapture).toBe(2);
    expect(document.querySelector(MARKS)).toBeNull();
  });

  it("takes its marks off the page when the capture never settles", async () => {
    vi.useFakeTimers();
    pageWithMarkedElements();
    let markedDuringCapture = 0;
    toPngMock.mockImplementation(() => {
      markedDuringCapture = document.querySelectorAll(MARKS).length;
      return new Promise(() => {});
    });

    const pending = capturePage({ timeoutMs: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: false, reason: "timed-out" });
    expect(markedDuringCapture).toBe(2);
    expect(document.querySelector(MARKS)).toBeNull();
  });

  it("takes every mark off the page when a later element throws while marking", async () => {
    pageWithMarkedElements();
    const button = document.querySelector("button") as HTMLButtonElement;
    const late = document.createElement("span");
    document.body.append(late);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element, state?: string | null) => {
        if (el === late) {
          throw new Error("detached");
        }
        return {
          getPropertyValue: (prop: string) =>
            el === button && (state || "") === "::before" && prop === "border-image-source"
              ? 'url("http://localhost:3000/ink/brush-seal.webp")'
              : "",
        } as unknown as CSSStyleDeclaration;
      },
    );

    await capturePage().catch(() => undefined);

    expect(toPngMock).not.toHaveBeenCalled();
    expect(document.querySelector(MARKS)).toBeNull();
  });

  it("leaves an unscrolled page's capture as it was", async () => {
    document.body.append(document.createElement("div"));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect("fontEmbedCSS" in toPngMock.mock.calls[0][1]!).toBe(false);
  });

  it("renders at 1x, skips the font pass and leaves cache-busting off", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    await capturePage();

    // cacheBust would append `?<timestamp>` to blob: URLs too, and a blob URL
    // with a query string does not resolve — see capture.ts.
    expect(toPngMock.mock.calls[0][1]).toMatchObject({
      pixelRatio: 1,
      skipFonts: true,
      cacheBust: false,
    });
  });

  it("embeds the page's web fonts in the capture by default", async () => {
    const fonts = "@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}";
    getFontEmbedCSSMock.mockResolvedValue(fonts);
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect(toPngMock.mock.calls[0][1]).toMatchObject({ fontEmbedCSS: fonts });
    expect(toPngMock.mock.calls[0][1]?.skipFonts).toBeFalsy();
  });

  it("reads the page's font CSS once and reuses it for later captures", async () => {
    getFontEmbedCSSMock.mockResolvedValue("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}");
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(1);
    expect(toPngMock.mock.calls[1][1]?.fontEmbedCSS).toBe("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}");
  });

  it("skips the font pass when captureFonts is off", async () => {
    getFontEmbedCSSMock.mockResolvedValue("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}");
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage({ captureFonts: false });

    expect(toPngMock.mock.calls[0][1]).toMatchObject({ skipFonts: true });
    expect(toPngMock.mock.calls[0][1]?.fontEmbedCSS).toBeUndefined();
  });

  it("still produces a screenshot when the page's fonts cannot be read", async () => {
    getFontEmbedCSSMock.mockRejectedValue(new Error("font 404"));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await expect(capturePage()).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(toPngMock.mock.calls[0][1]).toMatchObject({ skipFonts: true });
  });

  it("inlines a border-image seal on a pseudo-element layer into the capture", async () => {
    const button = document.createElement("button");
    button.className = "ink-seal";
    document.body.append(button);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element, pseudo?: string | null) => {
        const source =
          el === button && pseudo === "::before" ? 'url("http://localhost:3000/ink/brush-seal.webp")' : "none";
        return { getPropertyValue: (prop: string) => (prop === "border-image-source" ? source : "") } as unknown as CSSStyleDeclaration;
      },
    );
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["seal"], { type: "image/webp" }) })));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    const css = String(toPngMock.mock.calls[0][1]?.fontEmbedCSS);
    expect(css).toContain("::before");
    expect(css).toContain("data:image/webp;base64,c2VhbA==");
    expect(button.getAttribute("data-bugkit-layer")).toBeNull();
  });

  it("sets the seal layer's border-image slice, width, outset and repeat, not only its source", async () => {
    const button = document.createElement("button");
    button.className = "ink-seal";
    document.body.append(button);
    const layer: Record<string, string> = {
      "border-image-source": 'url("http://localhost:3000/ink/brush-seal.webp")',
      "border-image-slice": "10",
      "border-image-width": "10px",
      "border-image-outset": "0px",
      "border-image-repeat": "stretch",
    };
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (el: Element, pseudo?: string | null) =>
        ({
          getPropertyValue: (prop: string) => (el === button && pseudo === "::before" ? (layer[prop] ?? "") : ""),
        }) as unknown as CSSStyleDeclaration,
    );
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["seal"], { type: "image/webp" }) })));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    const css = String(toPngMock.mock.calls[0][1]?.fontEmbedCSS);
    expect(css).toMatch(/border-image-source:\s*url\("data:image\/webp;base64,c2VhbA=="\)\s*!important/);
    expect(css).toMatch(/border-image-slice:\s*10\s*!important/);
    expect(css).toMatch(/border-image-width:\s*10px\s*!important/);
    expect(css).toMatch(/border-image-outset:\s*0px\s*!important/);
    expect(css).toMatch(/border-image-repeat:\s*stretch\s*!important/);
  });

  it("leaves out a font that never settles and still captures", async () => {
    vi.useFakeTimers();
    getFontEmbedCSSMock.mockReturnValue(new Promise(() => {}));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    const pending = capturePage();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(toPngMock.mock.calls[0][1]).toMatchObject({ skipFonts: true });
  });

  it("leaves out a font slower than the bound and still captures", async () => {
    vi.useFakeTimers();
    getFontEmbedCSSMock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}"), 3_000)),
    );
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    const pending = capturePage();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(toPngMock.mock.calls[0][1]).toMatchObject({ skipFonts: true });

    await vi.advanceTimersByTimeAsync(2_000);
    await capturePage();

    expect(toPngMock.mock.calls[1][1]?.fontEmbedCSS).toBe(
      "@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}",
    );
  });

  it("leaves out a seal that never settles and still captures", async () => {
    vi.useFakeTimers();
    pageWithSealLayer();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    const pending = capturePage();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(String(toPngMock.mock.calls[0][1]?.fontEmbedCSS)).not.toContain("border-image-source");
  });

  it("reads the page's fonts again after a failed read", async () => {
    getFontEmbedCSSMock.mockRejectedValueOnce(new Error("font 404"));
    getFontEmbedCSSMock.mockResolvedValue("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}");
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(2);
    expect(toPngMock.mock.calls[1][1]?.fontEmbedCSS).toBe("@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA)}");
  });

  it("reads the page's fonts again when a font was left with its url", async () => {
    getFontEmbedCSSMock.mockResolvedValue("@font-face{font-family:Mincho;src:url(/font-missing.ttf)}");
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(2);
    expect(toPngMock.mock.calls[0][1]?.fontEmbedCSS).toContain("src:url(/font-missing.ttf)");
  });

  it("reads the page's fonts again when a face's unembedded url follows a local source", async () => {
    getFontEmbedCSSMock.mockResolvedValue('@font-face{font-family:Mincho;src:local("Mincho"),url(/font-missing.woff2) format("woff2")}');
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(2);
  });

  it("reads the page's fonts again when a face's unembedded url follows a data url", async () => {
    getFontEmbedCSSMock.mockResolvedValue('@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA) format("woff2"),url(/font-missing.ttf)}');
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the page's fonts cached when every url in a face is a data url", async () => {
    getFontEmbedCSSMock.mockResolvedValue('@font-face{font-family:Mincho;src:url(data:font/woff2;base64,AAAA) format("woff2"),url(data:font/ttf;base64,BBBB) format("truetype")}');
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(getFontEmbedCSSMock).toHaveBeenCalledTimes(1);
  });

  it("fetches a seal once across captures", async () => {
    pageWithSealLayer();
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(["seal"], { type: "image/webp" }) }));
    vi.stubGlobal("fetch", fetchMock);
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();
    await capturePage();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(toPngMock.mock.calls[1][1]?.fontEmbedCSS)).toContain("data:image/webp;base64,c2VhbA==");
  });

  it("does not inline a seal whose response is not ok", async () => {
    pageWithSealLayer();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        blob: async () => new Blob(["<html>not found</html>"], { type: "text/html" }),
      })),
    );
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect(String(toPngMock.mock.calls[0][1]?.fontEmbedCSS)).not.toContain("border-image-source");
  });

  it("does not fetch a seal from an origin that is not allowed", async () => {
    pageWithSealLayer("https://other.test/s.webp");
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(["seal"], { type: "image/webp" }) }));
    vi.stubGlobal("fetch", fetchMock);
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(String(toPngMock.mock.calls[0][1]?.fontEmbedCSS)).not.toContain("border-image-source");
  });

  it("still captures when a seal cannot be fetched", async () => {
    pageWithSealLayer();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await expect(capturePage()).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
  });

  it("inlines a border-image seal on the element itself, not only on a pseudo-element", async () => {
    pageWithSealLayer("http://localhost:3000/ink/brush-seal.webp", "");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["seal"], { type: "image/webp" }) })));
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect(String(toPngMock.mock.calls[0][1]?.fontEmbedCSS)).toMatch(
      /\[data-bugkit-layer="0"\] \{ border-image-source: url\("data:image\/webp;base64,c2VhbA=="\) !important;/,
    );
  });

  it("embeds a font in another format when the woff2 read finds no source for it", async () => {
    getFontEmbedCSSMock.mockImplementation(async (_node, options) =>
      options?.preferredFontFormat
        ? "@font-face { font-family: Probe; }"
        : '@font-face { font-family: Probe; src: url("data:font/ttf;base64,AAAA") format("truetype"); }',
    );
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");

    await capturePage();

    expect(toPngMock.mock.calls[0][1]?.fontEmbedCSS).toContain('format("truetype")');
  });

  // See viewportFraming in capture.ts: a viewport-sized picture of a
  // document-sized clone pulled up by the scroll offset, through margins.
  it("frames the page as the viewport the reporter was looking at", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    const scroll = { x: 40, y: 1200 };
    const viewport = { width: 1280, height: 720 };
    const originals = {
      scrollX: Object.getOwnPropertyDescriptor(window, "scrollX"),
      scrollY: Object.getOwnPropertyDescriptor(window, "scrollY"),
    };
    Object.defineProperty(window, "scrollX", { value: scroll.x, configurable: true });
    Object.defineProperty(window, "scrollY", { value: scroll.y, configurable: true });
    Object.defineProperty(document.body, "scrollHeight", { value: 5000, configurable: true });
    Object.defineProperty(document.body, "scrollWidth", { value: 300, configurable: true });
    // The document element's client box, not window.innerWidth: the latter
    // counts the scrollbars, which the page the reporter saw did not have.
    Object.defineProperty(document.documentElement, "clientWidth", { value: viewport.width, configurable: true });
    Object.defineProperty(document.documentElement, "clientHeight", { value: viewport.height, configurable: true });
    try {
      await capturePage();
      expect(toPngMock.mock.calls[0][1]).toMatchObject({
        width: viewport.width,
        height: viewport.height,
        style: {
          width: `${viewport.width}px`,
          height: "5000px",
          marginTop: "-1200px",
          marginLeft: "-40px",
        },
      });
      expect(toPngMock.mock.calls[0][1]?.style?.transform).toBeUndefined();
    } finally {
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(window, key, descriptor);
        else delete (window as unknown as Record<string, unknown>)[key];
      }
      for (const key of ["scrollHeight", "scrollWidth"]) {
        delete (document.body as unknown as Record<string, unknown>)[key];
      }
      for (const key of ["clientWidth", "clientHeight"]) {
        delete (document.documentElement as unknown as Record<string, unknown>)[key];
      }
    }
  });

  it("photographs a caller's own root whole, unframed", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    const root = document.createElement("section");
    document.body.appendChild(root);
    try {
      await capturePage({ root });
      const options = toPngMock.mock.calls[0][1]!;
      expect(options.width).toBeUndefined();
      expect(options.height).toBeUndefined();
      expect(options.style).toBeUndefined();
    } finally {
      root.remove();
    }
  });

  it("filters out images from an origin that is not allowed", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    await capturePage({ allowedImageOrigins: ["https://uploads.example"] });

    const filter = toPngMock.mock.calls[0][1]?.filter;
    expect(filter).toBeDefined();

    const sameOrigin = document.createElement("img");
    sameOrigin.src = `${window.location.origin}/logo.png`;
    const allowed = document.createElement("img");
    allowed.src = "https://uploads.example/plan.png";
    const tile = document.createElement("img");
    tile.src = "https://tile.openstreetmap.org/1/2/3.png";
    const notAnImage = document.createElement("div");

    expect(filter!(sameOrigin)).toBe(true);
    expect(filter!(allowed)).toBe(true);
    expect(filter!(tile)).toBe(false);
    expect(filter!(notAnImage)).toBe(true);
  });

  // It is fixed over the page and says "Taking a screenshot…" while the capture
  // runs, so left in it lands in the middle of every report.
  it("drops the launcher from its own screenshot", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    await capturePage();

    const filter = toPngMock.mock.calls[0][1]?.filter;
    const launcher = document.createElement("button");
    launcher.setAttribute("data-bugreport-launcher", "");

    expect(filter!(launcher)).toBe(false);
  });

  it("draws what is on screen and empties what is not", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    spyBoxes();
    const onScreen = boxed("on");
    const offScreenChild = boxed("off");
    const offScreen = boxed("off", [offScreenChild]);
    const onScreenChild = boxed("on");
    const wrapperWithOn = boxed(null, [onScreenChild]);
    const offWrapperChild = boxed("off");
    const wrapperWithOff = boxed(null, [offWrapperChild]);
    document.body.append(onScreen, offScreen, wrapperWithOn, wrapperWithOff);
    await capturePage();

    const filter = toPngMock.mock.calls[0][1]!.filter!;
    expect(filter(onScreen)).toBe(true);
    expect(filter(offScreen)).toBe(true);
    expect(filter(wrapperWithOn)).toBe(true);
    expect(filter(wrapperWithOff)).toBe(true);
    expect(filter(onScreenChild)).toBe(true);
    expect(filter(offScreenChild)).toBe(false);
    expect(filter(offWrapperChild)).toBe(false);
  });

  it("counts only what is cloned against the limit", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    spyBoxes();
    const hidden = boxed(null, Array.from({ length: 20 }, () => boxed("on")));
    hidden.style.display = "none";
    document.body.append(boxed("off", Array.from({ length: 20 }, () => boxed("off"))), hidden);
    const trace: CaptureTrace = {};

    await expect(capturePage({ nodeCap: 5, trace })).resolves.toEqual({
      ok: true,
      dataUrl: "data:image/png;base64,AAAA",
    });
    expect(trace.elements).toBe(1);
  });

  it("drops empty boxes past the soft cap and stops offsetting", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    spyBoxes();
    const originalScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    Object.defineProperty(window, "scrollY", { value: 400, configurable: true });
    const offBoxes = [boxed("off"), boxed("off"), boxed("off")];
    const onScreen = boxed("on");
    try {
      document.body.append(...offBoxes, onScreen);
      await capturePage({ softCap: 2 });

      const options = toPngMock.mock.calls[0][1]!;
      expect(offBoxes.map((el) => options.filter!(el))).toEqual([false, false, false]);
      expect(options.filter!(onScreen)).toBe(true);
      expect(options.style).toMatchObject({ marginTop: "0px", marginLeft: "0px" });
    } finally {
      if (originalScrollY) Object.defineProperty(window, "scrollY", originalScrollY);
      else delete (window as unknown as Record<string, unknown>).scrollY;
    }
  });

  it("waits for a slow redraw", async () => {
    vi.useFakeTimers();
    toPngMock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve("data:image/png;base64,AAAA"), 8_000)),
    );

    const pending = capturePage();
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    vi.useRealTimers();
  });

  it("leaves out an image with no src rather than letting html-to-image fetch the page for it", async () => {
    toPngMock.mockResolvedValue("data:image/png;base64,AAAA");
    await capturePage();

    const filter = toPngMock.mock.calls[0][1]?.filter;
    const separator = document.createElement("img");

    expect(filter!(separator)).toBe(false);
  });

  it("redraws without images when the first redraw throws, and marks the capture reduced", async () => {
    toPngMock
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("data:image/png;base64,AAAA");
    const trace: CaptureTrace = {};

    await expect(capturePage({ trace })).resolves.toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });

    expect(toPngMock).toHaveBeenCalledTimes(2);
    expect(trace).toEqual(expect.objectContaining({ error: "Error", errorMessage: "boom", reduced: true }));
    const filter = toPngMock.mock.calls[1][1]?.filter;
    expect(filter!(document.createElement("img"))).toBe(false);
  });
});

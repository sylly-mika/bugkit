import { toPng } from "html-to-image";
import { clearPageFonts } from "./capture.js";
import { requestShare, takeScreenshot } from "./screenshot.js";

vi.mock("html-to-image", () => ({ toPng: vi.fn(), getFontEmbedCSS: vi.fn() }));

const toPngMock = vi.mocked(toPng);
const REDRAW = "data:image/png;base64,REDRAW";
const FRAME = "data:image/png;base64,FRAME";

type FakeTrack = {
  stop: ReturnType<typeof vi.fn>;
  readyState: string;
  getSettings: () => { displaySurface?: string };
};

let track: FakeTrack;
let stream: MediaStream;
let drawImage: ReturnType<typeof vi.fn>;

function named(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

function stubShare(request: () => Promise<unknown>): void {
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getDisplayMedia: vi.fn(request) },
    configurable: true,
  });
}

function stubFrame(videoWidth = 1280, videoHeight = 720): void {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(videoWidth);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(videoHeight);
  drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(FRAME);
}

beforeEach(() => {
  track = { stop: vi.fn(), readyState: "live", getSettings: () => ({ displaySurface: "browser" }) };
  stream = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  stubShare(() => Promise.resolve(stream));
  stubFrame();
  toPngMock.mockResolvedValue(REDRAW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "mediaDevices");
  document.body.innerHTML = "";
  clearPageFonts();
});

describe("takeScreenshot with the browser's frame", () => {
  it("takes the browser's frame with our UI and refused images hidden", async () => {
    document.body.innerHTML = `
      <div data-bugreport-launcher style="visibility: visible"></div>
      <img src="https://tiles.example/a.png" />
      <img src="https://files.example/b.png" />
      <iframe src="https://other.example/"></iframe>`;
    const launcher = document.querySelector("[data-bugreport-launcher]") as HTMLElement;
    const tiles = document.querySelector('img[src^="https://tiles"]') as HTMLElement;
    const files = document.querySelector('img[src^="https://files"]') as HTMLElement;
    const frame = document.querySelector("iframe") as HTMLElement;
    let atDraw: string[] = [];
    drawImage.mockImplementation(() => {
      atDraw = [launcher, tiles, files, frame].map((el) => el.style.visibility);
    });

    const result = await takeScreenshot({
      share: requestShare(),
      allowedImageOrigins: ["https://files.example"],
      captureFonts: false,
    });

    expect(atDraw).toEqual(["hidden", "hidden", "", "hidden"]);
    expect(launcher.style.visibility).toBe("visible");
    expect(files.style.visibility).toBe("");
    expect(track.stop).toHaveBeenCalled();
    expect(toPngMock).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, dataUrl: FRAME, record: { method: "browser" } });
  });

  it.each([
    {
      error: "unsupported",
      arrange: () => Reflect.deleteProperty(navigator, "mediaDevices"),
      stopped: false,
    },
    {
      error: "NotAllowedError",
      arrange: () => stubShare(() => Promise.reject(named("NotAllowedError"))),
      stopped: false,
    },
    {
      error: "WrongSurface",
      arrange: () => {
        track.getSettings = () => ({ displaySurface: "monitor" });
      },
      stopped: true,
    },
    {
      error: "StreamEnded",
      arrange: () => {
        track.readyState = "ended";
      },
      stopped: true,
    },
    {
      error: "NoFrame",
      arrange: () => {
        vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(0);
      },
      stopped: true,
    },
    {
      error: "FrameTimeout",
      arrange: () => {
        vi.spyOn(HTMLMediaElement.prototype, "play").mockReturnValue(new Promise(() => {}));
      },
      stopped: true,
    },
    {
      error: "NoCanvas",
      arrange: () => {
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
      },
      stopped: true,
    },
    {
      error: "TooLarge",
      arrange: () => {
        vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
          "data:image/png;base64," + "A".repeat(7_000_000),
        );
      },
      stopped: true,
    },
  ])("falls back to the redraw and says why: $error", async ({ error, arrange, stopped }) => {
    vi.useFakeTimers();
    arrange();

    const pending = takeScreenshot({ share: requestShare(), captureFonts: false });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result).toEqual({
      ok: true,
      dataUrl: REDRAW,
      record: { method: "redraw", elements: expect.any(Number), browser_error: error },
    });
    expect(track.stop).toHaveBeenCalledTimes(stopped ? 1 : 0);
  });

  it("gives up on a prompt nobody answers, and stops the stream that arrives after that", async () => {
    vi.useFakeTimers();
    let answer: (granted: MediaStream) => void = () => {};
    stubShare(() => new Promise<MediaStream>((resolve) => (answer = resolve)));

    const pending = takeScreenshot({ share: requestShare(), captureFonts: false });
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result).toEqual({
      ok: true,
      dataUrl: REDRAW,
      record: { method: "redraw", elements: expect.any(Number), browser_error: "PromptTimeout" },
    });

    answer(stream);
    await vi.runAllTimersAsync();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it("gives no picture and records both errors when the redraw fails too", async () => {
    stubShare(() => Promise.reject(named("NotAllowedError")));
    toPngMock.mockRejectedValue(named("SecurityError"));

    const result = await takeScreenshot({ share: requestShare(), captureFonts: false });

    expect(result).toMatchObject({
      ok: false,
      reason: "failed",
      record: {
        method: "none",
        reason: "failed",
        error: "SecurityError",
        browser_error: "NotAllowedError",
      },
    });
  });

  it("keeps a large frame under the server's limit", async () => {
    vi.stubGlobal("innerWidth", 2053);
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(4106);
    const widths: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      widths.push(this.width);
      return this.width > 1600
        ? `data:image/png;base64,${"A".repeat(6_000_000)}`
        : "data:image/png;base64,SHORT";
    });

    const result = await takeScreenshot({ share: requestShare(), captureFonts: false });

    expect(widths[0]).toBe(2053);
    expect(result).toEqual({
      ok: true,
      dataUrl: "data:image/png;base64,SHORT",
      record: { method: "browser" },
    });
  });
});

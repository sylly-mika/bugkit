import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BugReportButtonProps } from "./BugReportButton.js";
import type { BugReportResult } from "./payload.js";
import { BugReport } from "./next.js";

// WHY: the dialog renders only what it uses of the result, so the whole result is read from the submit BugReport hands its button.
const button = vi.hoisted(() => ({ props: null as BugReportButtonProps | null }));

vi.mock("./BugReportButton.js", () => ({
  BugReportButton: (props: BugReportButtonProps) => {
    button.props = props;
    return null;
  },
}));

const FOLLOW_URL = `https://tasks.test/follow/rf_${Math.random().toString(36).slice(2)}`;

async function submitWith(response: Response): Promise<BugReportResult> {
  vi.stubGlobal("fetch", vi.fn(async () => response));
  render(<BugReport endpoint="/x" />);
  if (button.props === null) throw new Error("BugReport rendered no button");
  return button.props.submit(new FormData());
}

async function submitAnswer(answer: unknown): Promise<BugReportResult> {
  return submitWith(new Response(JSON.stringify(answer), { status: 201, headers: { "content-type": "application/json" } }));
}

afterEach(() => {
  cleanup();
  button.props = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BugReport submit", () => {
  it("passes the server's follow_url on with the id and number", async () => {
    const result = await submitAnswer({ id: "a", number: 7, follow_url: FOLLOW_URL, title: "Crash" });

    expect(Object.keys(result)).toEqual(["id", "number", "follow_url"]);
    expect([result.id, result.number]).toEqual(["a", 7]);
    expect(result.follow_url === FOLLOW_URL, "submit's follow_url is not the server's link (<redacted>)").toBe(true);
  });

  it.each([
    { name: "none", answer: { id: "a", number: 7 } },
    { name: "an empty one", answer: { id: "a", number: 7, follow_url: "" } },
    { name: "a number", answer: { id: "a", number: 7, follow_url: 5 } },
    { name: "null", answer: { id: "a", number: 7, follow_url: null } },
  ])("leaves follow_url out when the answer has $name", async ({ answer }) => {
    expect(await submitAnswer(answer)).toStrictEqual({ id: "a", number: 7 });
  });

  it.each([
    { name: "no detail", status: 500, body: JSON.stringify({ title: "Internal Server Error" }) },
    { name: "a body that is not JSON", status: 502, body: "Bad Gateway" },
    { name: "an empty detail", status: 422, body: JSON.stringify({ detail: "" }) },
    { name: "a detail that is not a string", status: 400, body: JSON.stringify({ detail: 5 }) },
  ])("throws the plain sentence for a refusal with $name", async ({ status, body }) => {
    await expect(submitWith(new Response(body, { status }))).rejects.toThrow(
      new Error("The report could not be filed. Copy it and try again."),
    );
  });
});

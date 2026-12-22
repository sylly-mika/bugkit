# bugkit

bugkit adds a bug report button to a React app and checks the reports on the
app's own server before filing them with an ino-tasks project. It has two
halves that you install separately:

- **npm** `@sylly-mika/bugkit`: the React button and dialog. The dialog takes
  a screenshot of the page (with `html-to-image`), lets the reporter mark it
  up, and collects a summary, a description, an impact and diagnostics. It
  posts the report as `multipart/form-data` to a route on **your** server.
- **Go** `github.com/sylly-mika/bugkit`: `bugkit.Handler`, the `http.Handler`
  for that route. It identifies the reporter with your app's session, applies
  a per-reporter rate limit, checks the form and passes the report to a
  `bugkit.Sink`. The package `bugkit/intake` is the sink that files the report
  on an ino-tasks project's intake route with a Bearer key.

For a Next.js app without a Go server, `@sylly-mika/bugkit/server` gives a
route that does the same checks in TypeScript.

`@sylly-mika/bugkit/diagnostics` records what happened before a report
(failed API calls, errors with their stack, console errors and warnings,
routes and clicks), scrubbed, for the dialog's `diagnostics` prop.

```
browser       BugReportButton -> POST multipart form -> your route
your server   bugkit.Handler: Who -> Sink set? -> rate limit -> form checks -> Sink
intake        intake.Client -> POST <intake URL>, Authorization: Bearer <key>
```

The browser talks only to your server; the intake key stays there.

What bugkit does not do: it does not authenticate users (you supply `Who` or
`reporter`) and stores nothing on the server. The only server state is the Go
rate limiter, in memory. It reads no environment variables and needs no
database. The Next.js route has no built-in rate limiter. In the browser, the
dialog keeps an unsent draft in the tab's `sessionStorage` (key
`bugkit:draft:v1`) until the report is sent or discarded. A diagnostics timeline
created with `persist` is kept there too (see [Record diagnostics](#record-diagnostics)).

Status: pre-1.0. The API may change between minor versions.

## Install

Go 1.26 or later. The module uses the standard library only.

```sh
go get github.com/sylly-mika/bugkit@v0.16.1
```

npm: from v0.5.0 on, the release workflow attaches the packed `.tgz` to each
GitHub release, and that is the install source. The package is ESM, with
types in `dist/`.

```sh
npm install https://github.com/sylly-mika/bugkit/releases/download/v0.16.1/sylly-mika-bugkit-0.16.1.tgz html-to-image@^1.11.13
```

Tags up to v0.4.0 install from git instead: `github:sylly-mika/bugkit#v0.4.0`.

Peer dependencies: `react` and `react-dom` `^19.2.7`, `html-to-image`
`^1.11.13`. The package ships the built `dist/` and has no install scripts.

## Minimal example

Go server. `currentUser` stands for your app's own session lookup; the
environment variable names are your choice, since bugkit reads none.

```go
package main

import (
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/sylly-mika/bugkit"
	"github.com/sylly-mika/bugkit/intake"
)

func bugReportHandler(log *slog.Logger) http.Handler {
	var sink bugkit.Sink // left nil, a signed-in reporter gets 503
	if url, key := os.Getenv("BUGKIT_INTAKE_URL"), os.Getenv("BUGKIT_INTAKE_KEY"); url != "" && key != "" {
		sink = intake.New(url, key)
	}
	return bugkit.Handler(bugkit.Config{
		Sink: sink,
		Who: func(r *http.Request) (bugkit.Reporter, bool) {
			u, ok := currentUser(r) // your app's session
			if !ok {
				return bugkit.Reporter{}, false
			}
			return bugkit.Reporter{ID: u.ID, Name: u.Name, Email: u.Email}, true
		},
		Limiter: bugkit.NewRateLimiter(10, time.Hour),
		Limits:  bugkit.DefaultLimits(),
		Logger:  log,
	})
}
```

Mount it on a `POST` route behind your session middleware (and your CSRF
check, if you have one), for example `POST /api/v1/bug-reports`.
`bugkit.Handler` does not check the method itself. The body can be up to
6 MiB, so raise any smaller body limit on this route.

React client:

```tsx
import { BugReportButton, type BugReportSubmit } from "@sylly-mika/bugkit";

const submit: BugReportSubmit = async (form) => {
  const res = await fetch("/api/v1/bug-reports", {
    method: "POST",
    body: form,
    credentials: "include",
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.detail ?? "The report could not be filed. Copy it and try again.");
  return body; // { id, number, follow_url? }
};

export function BugButton() {
  return (
    <BugReportButton
      submit={submit}
      getContext={() => ({ area: window.location.pathname, version: "1.4.2" })}
    />
  );
}
```

`version` is your build id. On success the server answers 201 with
`{"id": "<task uuid>", "number": <task number>}`, plus `"follow_url"` when the
intake sends one, which is the `BugReportResult` that `submit` returns.

## Intake keys

An intake key lets your server file reports into one ino-tasks project.

- A workspace owner or admin, or the project's lead, creates a key in the
  ino-tasks admin: open the project, then **Settings**, then **Intake keys**.
  Name it after the app.
- The key is `itk_` followed by 43 characters. ino-tasks returns it once, in
  the create response. It stores only a SHA-256 hash and a 12-character
  prefix, so a lost key cannot be shown again. Create a new one.
- The key is a server credential. Keep it in your app server's secret store.
  Never put it in a browser bundle, a committed file, a log line or an error
  message.
- Use one key per app and project. Every report filed with a key lands in
  that key's project.
- A key may file 60 reports per hour. Each API process counts them in memory.
  A report over the cap gets 429 with `Retry-After`.
- If a key leaks, revoke it in the same **Intake keys** card. The intake
  refuses it at once, and bugkit's handler then answers 503. Create a new key
  and redeploy the app with it.

Pass the full intake route URL, `<ino-tasks API>/api/intake/v1/bug-reports`,
to `intake.New` (Go) or `intakeUrl` (Next.js route), with the key.

## Add bugkit to a Next.js app

Two entry points serve Next.js. `@sylly-mika/bugkit/server` exports
`createBugReportRoute`, which returns a Fetch API handler
`(request: Request) => Promise<Response>`. It checks a report the way the Go
handler does and relays it to the intake with the key kept on the server. The
server entry imports no React.

`app/api/bug-report/route.ts` (`getSession` is your app's session lookup):

```ts
import { createBugReportRoute } from "@sylly-mika/bugkit/server";
import { getSession } from "@/lib/session";

export const POST = createBugReportRoute({
  intakeUrl: process.env.BUGKIT_INTAKE_URL ?? "",
  intakeKey: process.env.BUGKIT_INTAKE_KEY ?? "",
  reporter: async () => {
    const session = await getSession();
    return session ? { name: session.name, email: session.email } : null;
  },
});
```

`reporter` returns the signed-in user as `{ name, email }`, or `null`, which
answers 401. An empty `intakeUrl` or `intakeKey` answers 503. Keep the key
out of any browser bundle.

`@sylly-mika/bugkit/next` exports the client component `BugReport`: the
button and dialog wired to that route. Mount it once, for example in
`app/layout.tsx`:

```tsx
import { BugReport } from "@sylly-mika/bugkit/next";

<BugReport version={process.env.NEXT_PUBLIC_BUILD_SHA} />
```

`BugReport` posts to `/api/bug-report` by default. It takes every
`BugReportButton` prop except `submit`, and `getContext` is optional.

bugkit supports Next.js 15.5 or later and 16.4.3 or later (App Router), with React 19.2 or later. A runnable app is in [`examples/next`](examples/next).

For a static export, or when `bugkit.Handler` serves the route, pass the URL
as `endpoint` and send the session with `init`. `init` is a `RequestInit`, or a
function that returns one (or a promise of one), merged into the request.

```tsx
<BugReport
  endpoint="https://api.example.test/api/v1/bug-reports"
  init={{ credentials: "include" }}
/>
```

## Handle a failed submit

When `submit` throws, the dialog keeps the report, offers to copy it, and
shows the `Error`'s message under its header. A `TypeError`, which `fetch`
throws when the request cannot reach the server, shows the `networkFailed`
label instead of its message. Every refusal from bugkit's servers is a JSON
body whose `detail` is a sentence written for the reporter, with no secret in
it, so throw `new Error(body.detail)` as in the minimal example. `BugReport`
from `/next` already does this, and when the body has no `detail` it throws
"The report could not be filed. Copy it and try again." instead.

## Limit reports per reporter

Go: `bugkit.NewRateLimiter(max, window)` allows `max` reports per reporter in
each `window`. Over the budget, the handler answers 429 with `Retry-After`.
Every report that reaches the limiter counts, including one the form checks
refuse. A report over the budget is not recorded and does not extend the wait.
A nil limiter, or `max <= 0`, allows everything. The limiter is in memory per
process, and it never deletes a reporter's entry, so it grows by one small
entry per distinct reporter.

Next.js: there is no built-in limiter, because serverless instances would not
share one. Pass `limit(request, reporter)`, which returns the seconds to wait
(answered as 429 with `Retry-After`) or `null` to allow the report:

```ts
  // added to the createBugReportRoute options; myBudget is your own store
  limit: async (_request, reporter) => (await myBudget.allow(reporter.email)) ? null : 60,
```

## Configure the button

`getContext` is read when the button is pressed; `area` is the current route
path. All props are in the [reference](#npm-bugreportbutton-props).

`labels` overrides the English `defaultLabels`. The `bug` and `feature`
groups merge key by key. `filed` is the success sentence; `{number}` in it
becomes the filed task's number.

Two labels are new in v0.10.0. `summaryOrDescriptionRequired` is shown under
"What happened?" when both Summary and the description are empty. `sentNotice`
is the notice after a send; `{number}` in it becomes the number. A label set
from v0.9.0 or earlier still works: a missing key takes the default.

Five labels are new in v0.14.0. `followReport` is the text of the sent view's
"Follow this report" link, `followReportNote` tells the reporter that the link
opens in a new window, and `reportsOpen` is the text of the "Open report" link
of the reported issues list. `networkFailed` is shown under `failureTitle` when
a send fails with a `TypeError`, and `shareTabNote` is the line under the
screenshot menu's items when `browserCapture` is on and the browser can share
a tab. A label set from v0.13.2
or earlier still works.

In v0.14.0 some English defaults read plainer; the keys stay the same.
`saved` says what the tab keeps, `sentNotice` and `filed` say what happens
next, and the technical details, the bug impact choices and the screenshot
tools use everyday words (`toolRedact` reads "Hide"). A label you pass
keeps your text.

**The follow link.** When the intake's key lets reporters join and the report
names the reporter's email address, the answer carries `follow_url`, the page
where the reporter can follow the report in Ino Tasks. The dialog then stays
open on its sent view with a "Follow this report" link that opens in a new
window, whatever `confirmation` says and also with `onSent` set; `onSent` gets
the link as `follow_url`. Without `follow_url`, or when it is not an http or
https link, nothing changes.

```tsx
<BugReportButton
  submit={submit}
  getContext={() => ({ area: window.location.pathname, version: "1.4.2" })}
  diagnostics={() => ({ featureFlags: ["new-editor"] })}
  allowedImageOrigins={["https://cdn.example.test"]}
/>
```

**The screenshot dropdown.** Pressing the report button opens a menu of the
ways to take the screenshot; the screenshot is not taken until one is chosen:

- **Screenshot now** takes the screenshot at once, then opens the dialog.
- **Screenshot in 3 seconds** counts down, then takes the screenshot.
- **Screenshot when I press S** takes the screenshot when S is pressed once the
  page is arranged (S is ignored while typing in a field).
- **Send without screenshot** opens the dialog with no screenshot.

Escape, Tab or a click outside closes the menu; a scroll or resize moves it with
its button. Arrow keys, Home and End move between its items. A host that closes its own layer on Escape at the `document`
should skip events whose `defaultPrevented` is true. Escape or Cancel screenshot
stops a countdown or a key-press wait. The menu and the hint bar are left out of the screenshot, and an inner
element that is scrolled is captured scrolled. Text placed directly inside a
scrolled element (a bare `<pre>` log, a text-only box, or a textarea) is
captured from its top, while a scrolled element whose content is elements
shows as scrolled. The dialog shows the screenshot and its markup tools only.

`screenshotModes={false}` removes the menu: the button takes the screenshot at
once and opens the dialog. The item and menu texts are the label keys
`screenshotNow`, `screenshotInThreeSeconds`, `screenshotOnKeyPress`,
`sendWithoutScreenshot` and `buttonMenuHint`; the countdown and hint texts are
`captureCountdown`, `captureKeyHint` and `captureCancel`. The parts are
`screenshot-modes` (the menu), `screenshot-mode` (each item), `capture-hint`
and `capture-cancel`.

`browserCapture` (default `false`) asks the reporter, at the click that chose
the mode, to share this tab, and takes the screenshot from that share. The
launcher, images from other origins and foreign iframes are hidden for that
frame. If the browser refuses, does not answer within a minute, or gives a
frame that cannot be used, the page redraw is taken instead; the report's
`capture` record names the method and the browser's error. The page redraw
draws what is on screen: it waits up to 15 seconds, and past 3000 elements
it drops off-screen boxes, past 20000 it gives no picture. When a redraw
attempt throws, it is tried again without web fonts, then without images and
border images; the `capture` record then carries the first error's `error`
name and `error_message`, and `reduced: true` when a reduced attempt made the
picture.

## Style the dialog

The dialog reads the page's `--color-*`, `--font-*` and `--radius-*` CSS
variables, with a built-in fallback for each. `classNames` adds classes to
named parts; the part names are in `BUG_REPORT_PARTS`, and any class you add
beats the default look. `className` sets the launcher's class. The `link` part
styles the "Follow this report" link and the "Open report" links of the
reported issues list.

```tsx
<BugReport
  classNames={{ panel: "bg-card rounded-xl", "primary-button": "bg-primary text-primary-foreground" }}
/>
```

bugkit adds its stylesheet as one `<style>` element in `<head>`. Under a
Content Security Policy, pass the `nonce` prop.

## File reports somewhere other than ino-tasks

`bugkit.Sink` is an interface. Pass your own to file reports elsewhere:

```go
type logSink struct{ log *slog.Logger }

func (s logSink) Submit(ctx context.Context, who bugkit.Reporter, r bugkit.Report) (bugkit.Result, error) {
	s.log.Info("bug report", "reporter", who.ID, "kind", r.Kind, "summary", r.Summary)
	return bugkit.Result{ID: "local-1", Number: 1}, nil
}
```

`bugkit.Report` carries `Kind`, `Summary`, `Description`, `Impact`, `Area`,
`Diagnostics` (`json.RawMessage`), `Version`, `Viewport`, `RequestID`,
`UserAgent` and `Screenshot` (`[]byte`, PNG). To refuse with a status, return
a `*bugkit.SinkError` with `Status` and `RetryAfter` set; the handler maps it
as shown under [Errors](#errors-and-refusals). Any other error answers 502.

`bugkit.Result` is `{ID, Number, FollowURL}`. `FollowURL` is optional: set it
only to an http or https page where the reporter can follow the report; the
dialog shows it as "Follow this report". Left empty, it is not sent.

## Edit a screenshot on its own

`ScreenshotEditor` is the dialog's screenshot editor as a standalone
component: markup toolbar, zoom, crop, undo and redo, full screen. It never
uploads. Give it a `data:` or `blob:` URL as `image`; a cross-origin image
taints the canvas, and `toBlob()` then resolves `null`.

```tsx
import { useRef } from "react";
import { ScreenshotEditor, type ScreenshotEditorHandle } from "@sylly-mika/bugkit";

export function Annotate({ image, onSave }: { image: string; onSave: (png: Blob) => void }) {
  const ref = useRef<ScreenshotEditorHandle>(null);
  const save = async () => {
    const png = await ref.current?.toBlob();
    if (png) onSave(png);
  };
  return (
    <>
      <ScreenshotEditor ref={ref} image={image} />
      <button type="button" onClick={save}>Save</button>
    </>
  );
}
```

Other props: `labels`, `classNames`, `nonce`, and
`onMarkupChange(marked: boolean)`.

## Record diagnostics

`@sylly-mika/bugkit/diagnostics` keeps a short, scrubbed timeline of what
happened in the tab, for the report's `diagnostics` part. It holds no React
code and has no dependency. In a module of your app:

```ts
import { createDiagnostics, withDiagnostics } from "@sylly-mika/bugkit/diagnostics";

export const diagnostics = createDiagnostics();
export const apiFetch = withDiagnostics(fetch, diagnostics);
```

In your root client component:

```tsx
import { installDiagnostics } from "@sylly-mika/bugkit/diagnostics";

useEffect(() => installDiagnostics(diagnostics), []);

<BugReport version={process.env.NEXT_PUBLIC_BUILD_SHA} diagnostics={() => diagnostics.snapshot()} />
```

`createDiagnostics()` touches no browser API other than `sessionStorage` (only
with `persist`, and only when there is one), so a module may create it at
import time, also during a server render. Call `installDiagnostics` in the
browser only; it returns the function that removes what it installed.
`installDiagnostics(d, { errors: false })` leaves a part out (`errors`,
`console`, `breadcrumbs`); each part also has its own installer.

What it records:

- API calls made through `withDiagnostics` (or passed to `recordApiCall`):
  method, path (no origin, query or fragment), status (`0` for a network
  failure), duration and the `x-request-id` response header. Never a body or
  any other header.
- Uncaught errors and unhandled rejections, with the first 15 stack lines.
- `console.error` and `console.warn` calls.
- Route changes (`pushState`, `replaceState`, `popstate`) and clicks: the
  element's selector and its `aria-label`, `title` or text, cut to 60
  characters. Inputs, selects, textareas, editable elements and anything
  inside `data-diagnostics-private` record no label. Clicks inside the report
  button (`data-bugreport-launcher`) are not recorded. No value is read.

It keeps the newest 20 failed calls (status `0` or 400 and up) and errors, the
newest 20 console calls, and the newest 50 other calls, routes and clicks.
`snapshot()` merges them, oldest first.

A full page load (a reload, or a login that leaves for another site and comes
back) runs the page's modules again, and a new timeline starts empty. With
`createDiagnostics({ persist: {} })`, every entry is also written to the tab's
`sessionStorage` (key `bugkit:diagnostics:v1`, or `persist.key`), and a new
timeline in the same tab starts with the stored entries younger than
`persist.maxAgeMs` (default 30 minutes). A new tab starts empty; a duplicated
tab starts with a copy. The stored copy outlives a logout in that tab, so
whoever reports from it next within `maxAgeMs` sends it too. `clear()` also
removes it. When the storage is full or blocked, the stored copy is lost and
recording goes on.

Before anything is stored, the current value of every `input` and `textarea`
on the page becomes `[input]`; `Bearer` credentials become `Bearer [redacted]`;
tokens with an `rvl_`, `rvs_` or `itk_` prefix, JWTs and runs of 32 or more
characters mixing letters and digits become `[token]`; e-mail addresses become
`[email]`; the
value of a query or form pair whose name holds `token`, `key`, `secret`,
`password`, `code` or `session` becomes `[redacted]`. Messages are cut to 500
characters, stacks to 1500.

## Read a minified stack trace

A stack trace from a production build points into minified chunks. The Go
package `github.com/sylly-mika/bugkit/sourcemap` maps each frame back to its
source file, line and column, offline, from the source maps of the same
build. It reads source map v3 files, including index maps with `sections`;
a section that points to a `url` is refused. It uses the standard library
only.

Keep the maps off the public site, and rebuild the reported version when you
need them. Put each map at its script's URL path plus `.map`: the script
`https://shop.example/_next/static/chunks/app.js` needs
`sourcemaps/_next/static/chunks/app.js.map`.

```sh
go install github.com/sylly-mika/bugkit/cmd/bugkit-symbolicate@v0.6.0
bugkit-symbolicate -maps sourcemaps stack.txt
bugkit-symbolicate -maps sourcemaps < stack.txt
```

It reads V8 frames (`at f (URL:line:column)`, as Chrome and Edge print them)
and Firefox and Safari frames (`f@URL:line:column`). In each line it takes
the last `URL:line:column`, ignores the URL's query, and appends the source
position with the function name when the map has one. Every other line is
printed unchanged, as is a line whose column was cut short (ending in `…`).

```
    at greet (https://shop.example/_next/static/chunks/app.js?v=3:1:15)    => src/a.ts:3:5 greet
main@https://shop.example/_next/static/chunks/app.js:3:20    => src/a.ts:5:3
```

The command exits 2 on a usage error and 1 when it cannot read `FILE`.

From Go, `Symbolicate` takes any `Loader`, for example one that reads maps
from your own store. It loads each script once per call.

```go
out := sourcemap.Symbolicate(stack, sourcemap.DirLoader("sourcemaps"))
```

`DirLoader(dir)` reads `dir/<URL path>.map` and refuses a path holding `..`.
For a single position, use `sourcemap.Parse` and `(*Map).Lookup(line,
column)`; both take and return 1-based lines and columns.

## Show the reported issues

With `listReports` set on `BugReportButton`, or `reportsEndpoint` set on
`BugReport`, the screenshot menu gets a "Reported issues" item. It opens a
read-only panel of the site's reports, newest first, 20 to a page, with each
report's number, title, status, reporter and dates. Without either prop the
menu is as before.

```tsx
<BugReport reportsEndpoint="/api/v1/bug-reports" init={{ credentials: "include" }} />
```

Go: `intake.Client.List(ctx, page)` asks the intake for one page of its
reports, with the key sent only in the `Authorization` header.
`bugkit.ListHandler(bugkit.ListConfig{Who, Lister, Logger})` serves that list
as `GET /api/v1/bug-reports?page=<n>` (the page defaults to 1), with the key
kept on the server. `Who` is the callback from `bugkit.Config`; `Lister` is
your `intake.Client`. `ListHandler` answers 401
`You are signed out. Sign in, then send the report again.` for no signed-in
reporter, 503
`Reports can't be sent from here at the moment. Copy the report and try again later.` when
`Lister` is nil or the intake refuses the key, and 502 `The reports could not
be loaded.` for any other failure. A 200 answer is the intake's JSON page.
`Who` must admit only the people who may read the list; a `Who` that admits any signed-in reporter shows them every report of the project.

When the intake sends a `follow_url` for a report (its key lets reporters
join), the row links to the report's page in Ino Tasks with "Open report". The
link carries no code: Ino Tasks shows the report only to a signed-in member
who may see it.

From v0.15.0 a row can also say what the signed-in reader can do with the
report. When `Who` gives the reader an `Email`, `ListHandler` asks the intake
for the rows as that reader sees them, and the intake answers each row with a
`reader_state`:

| `reader_state` | The row shows |
|---|---|
| `following` | "Open report" (`reportsOpen`), a link to the report's page |
| `can_join` | "Follow your report" (`reportsFollow`) when an older intake sends a link; a newer intake sends none and the Join button replaces it |
| `waiting` | "Waiting for approval" (`reportsWaiting`), no link |
| `no_access` | "No access" (`reportsNoAccess`), no link |

A row without `reader_state`, or with a value bugkit does not know, shows the
"Open report" link when it has a `follow_url`, as before. The address goes
from your server to the intake only, in the `reporter_email` query: no row
and no link carries it, and the browser never sees it. An intake that does
not know `reporter_email` ignores it and sends no `reader_state`.

Go: `intake.Client` also has `ListFor(ctx, page, reader)`, which sends
`reader.Email` to the intake as `reporter_email`. `ListHandler` calls it when
your `Lister` also implements `bugkit.ReaderLister` and the reporter from
`Who` has an `Email`; otherwise it calls `List` as before. A `Lister` of your
own keeps working unchanged; to pass the reader on, add
`ListFor(ctx context.Context, page int, reader bugkit.Reporter) (bugkit.ReportPage, error)`
to it. `bugkit.ReportSummary` carries the state in `ReaderState`
(`reader_state`, left out when empty); `intake.Client` keeps only
`following`, `can_join`, `waiting` and `no_access`, and any other value
becomes empty.

The list can carry a Join button. The intake's list page says in `join_state`
what the signed-in reader may do: `can_join`, `following`, `waiting`,
`no_access`, `closed` or `unknown`. `intake.Client` keeps those six and turns
any other value into an empty state, and `ListHandler` passes `join_state` on,
left out when empty. With `can_join` and a `joinEndpoint`, the panel shows a
"Get a link to join" button (`reportsJoin`) above the list. Pressing it posts
to `joinEndpoint`; the button is disabled while the request runs, then the
panel shows "Check your email for a link to join." (`reportsJoinSent`), or,
when the request fails, "The link could not be sent. Try again."
(`reportsJoinFailed`) and the button is enabled again. With `following`,
`waiting` or `no_access` the panel shows one plain line instead
(`reportsJoinFollowing`, `reportsJoinWaiting`, `reportsJoinNoAccess`). A
`can_join` list without `joinEndpoint`, and `closed`, `unknown` or no value,
show nothing. The signed-in reader asks; the intake key's join setting decides
whether they may join, and nobody needs to have sent a report. The address goes
from your server to the intake only: the browser never sees it.

```tsx
<BugReport reportsEndpoint="/api/v1/bug-reports" joinEndpoint="/api/v1/bug-reports/join" init={{ credentials: "include" }} />
```

Go: `intake.Client.Join(ctx, reader)` asks the intake to mail the reader a link
to join. `bugkit.JoinHandler(bugkit.JoinConfig{Who, Joiner, Logger})` serves
it as `POST /api/v1/bug-reports/join`; the host mounts it, with `Who` the
callback from `bugkit.Config` and `Joiner` your `intake.Client`:

```go
mux.Handle("POST /api/v1/bug-reports/join", bugkit.JoinHandler(bugkit.JoinConfig{Who: who, Joiner: client}))
```

`JoinHandler` reads no body and checks no method, like `ListHandler`. It
answers 202 with no body when the intake takes the request; 401
`You are signed out. Sign in, then send the report again.` for no signed-in
reporter; 503
`Reports can't be sent from here at the moment. Copy the report and try again later.`
when `Joiner` is nil, the reader has no `Email`, or the intake refuses the key;
429 `Too many join requests. Try again in <n> seconds.` with `Retry-After` in
whole seconds when the intake is busy; and 502 `The link could not be sent.`
for any other failure, including an intake too old to have the join route.
The address is never logged or sent back.

The panel's text comes from 25 optional labels in `labels`: `reportedIssues`,
`reportsColumnTitle`, `reportsColumnStatus`, `reportsColumnReporter`,
`reportsColumnReported`, `reportsColumnChanged`, `reportsLoading`,
`reportsFailed`, `reportsRetry`, `reportsEmpty`, `reportsUnknownReporter`,
`reportsPrevious`, `reportsNext`, `reportsOpen`, `reportsFollow`,
`reportsWaiting`, `reportsNoAccess`, `reportsJoin`, `reportsJoinSent`,
`reportsJoinFailed`, `reportsJoinFollowing`, `reportsJoinWaiting`,
`reportsJoinNoAccess`, `followReportNote` (the screen-reader
note of a row's report link, whichever label it carries: "Open report" or
"Follow your report"), and `reportsPage`, where `{page}` and
`{pages}` are replaced. Its Close button reads the dialog's `close` label.
The status names default to English: `triage` is "Received", `todo` is
"Planned", `in_progress` is "In progress", `done` is "Done" and `cancelled` is
"Closed". `statusLabels` overrides any of them.

The state labels default to English. A host page in Latvian can pass its own:

```tsx
<BugReport
  reportsEndpoint="/api/v1/bug-reports"
  init={{ credentials: "include" }}
  labels={{
    reportsOpen: "Atvērt ziņojumu",
    reportsFollow: "Sekot ziņojumam",
    reportsWaiting: "Gaida apstiprinājumu",
    reportsNoAccess: "Nav piekļuves",
    reportsJoin: "Saņemt saiti pievienošanai",
    reportsJoinSent: "Pārbaudiet e-pastu: tur ir saite pievienošanai.",
  }}
/>
```

## Configuration reference

### Go: `bugkit.Config`

| Field | Type | If left zero | Meaning |
|---|---|---|---|
| `Who` | `func(*http.Request) (bugkit.Reporter, bool)` | set it | Your identity callback. Return `false` for 401. Checked first. |
| `Sink` | `bugkit.Sink` | nil: a signed-in reporter gets 503 | Where reports are filed. `intake.New(url, key)` returns one. |
| `Limiter` | `*bugkit.RateLimiter` | nil: no limit | Per-reporter budget from `bugkit.NewRateLimiter(max, window)`. |
| `Limits` | `bugkit.Limits` | zero: default caps | Caps per form part. |
| `Logger` | `*slog.Logger` | nil: `slog.Default()` | Where failed filings are logged. |

`bugkit.Reporter` is `{ID, Name, Email string}`, filled from your session,
never from the form. The Sink receives `Name` and `Email` in `who`;
`intake.Client` sends them as `reporter_name` and `reporter_email`. The
handler sets the report's `UserAgent` from the request.

`bugkit.DefaultLimits()` (text in characters, the last two in bytes):

| `Summary` | `Description` | `Area` | `Version` | `Viewport` | `RequestID` | `UserAgent` | `Diagnostics` | `Screenshot` |
|---|---|---|---|---|---|---|---|---|
| 200 | 5000 | 512 | 128 | 64 | 128 | 256 | 32768 | 5242880 (5 MiB) |

The request body may be the screenshot cap plus 1 MiB, so 6 MiB with the
defaults. A filing that takes longer than 30 seconds fails with 502.

`intake.New(url, key)` takes the full intake route URL and the key. The key is
written only to the `Authorization` header, and the client's `%v` and `%#v`
output shows it as `<redacted>`. The client never follows a redirect.

### npm: `BugReportButton` props

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `submit` | `(form: FormData) => Promise<BugReportResult>` | required | Sends the form to your route; resolves with `{ id, number }`, plus `follow_url` when the answer carries one; throws on refusal. |
| `getContext` | `() => BugReportContext` | required | `{ area, version, requestId? }`, read when the button is pressed. |
| `labels` | `BugReportLabelOverrides` | `defaultLabels` (English) | Text overrides. |
| `diagnostics` | `() => unknown` | none | Extra context, sent inside the `diagnostics` JSON part. |
| `allowedImageOrigins` | `string[]` | none | Image origins, besides the page's own, the screenshot may include. |
| `captureFonts` | `boolean` | `true` | Embeds the page's web fonts in the screenshot so its labels wrap as they do on the page; `false` skips that for a host where it is slow. A font that cannot be read leaves the browser's own face in its place. |
| `browserCapture` | `boolean` | `false` | Takes the screenshot with the browser's screen capture, which asks the reporter to share this tab; the page redraw is the fallback, and the report records how the picture was taken. `false` never asks the browser. |
| `className` | `string` | none | Class of the launcher button. |
| `children` | `ReactNode` | the label | Launcher content. |
| `onOpenChange` | `(open: boolean) => void` | none | Called when the dialog opens or closes. |
| `classNames` | `BugReportClassNames` | none | Classes per part from `BUG_REPORT_PARTS`. |
| `nonce` | `string` | none | CSP nonce for bugkit's `<style>` element. |
| `technicalDetails` | `boolean` | `true` | Shows the Technical details disclosure; the details are sent either way. |
| `screenshotModes` | `boolean` | `true` | Pressing the button opens a menu: screenshot now, in 3 seconds, on the S key, or send without a screenshot. `false` takes the screenshot at once, with no menu. |
| `onSent` | `(result: { number: number; follow_url?: string }) => void` | none | Called after a send with the filed number, plus `follow_url` when the answer carries an http or https follow link. With it set, bugkit shows no notice, so the host can show its own; an answer with that link still keeps the dialog open on its sent view. |
| `confirmation` | `"notice" \| "dialog"` | `"notice"` | After a send, `"notice"` closes the dialog and shows a notice for about 5 seconds; `"dialog"` keeps the v0.9.0 sent view in the dialog. A result with an http or https `follow_url` always shows the sent view, with its "Follow this report" link. |
| `listReports` | `(page: number) => Promise<ReportedIssuesPage>` | none | With it set and the menu on, the menu gets a "Reported issues" item that opens a read-only, paged list of the site's reports. See [Show the reported issues](#show-the-reported-issues). |
| `requestJoin` | `() => Promise<void>` | none | Asks the host to mail the signed-in reader a link to join. With it set and the list's `join_state` `can_join`, the list shows a "Get a link to join" button that calls it. See [Show the reported issues](#show-the-reported-issues). |
| `statusLabels` | `Partial<Record<"triage" \| "todo" \| "in_progress" \| "done" \| "cancelled", string>>` | the English names | Text per status category on the reports list; a category left out keeps its English default, and an unknown category shows the status name. |

### npm: `BugReport` (`@sylly-mika/bugkit/next`)

All `BugReportButton` props except `submit`, plus:

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `endpoint` | `string` | `/api/bug-report` | URL the report is posted to. |
| `init` | `RequestInit` or `() => RequestInit \| Promise<RequestInit>` | none | Merged into the request, for example `{ credentials: "include" }`. |
| `version` | `string` | none | Your build id, sent in the report's context. |
| `getContext` | `() => BugReportContext` | optional here | Overrides the context. |
| `reportsEndpoint` | `string` | none | URL of the reports list, for example `/api/v1/bug-reports`. With it set, the menu gets "Reported issues"; bugkit requests `?page=<n>` on it with `init` merged in. |
| `joinEndpoint` | `string` | none | URL the join request is posted to, for example `/api/v1/bug-reports/join`. With it set, a `can_join` list shows a "Get a link to join" button; bugkit posts to it with `init` merged in. |

### npm: `createBugReportRoute` options (`@sylly-mika/bugkit/server`)

| Option | Type | Meaning |
|---|---|---|
| `intakeUrl` | `string` | Full intake route URL. Empty answers 503. |
| `intakeKey` | `string` | Intake key. Empty answers 503. |
| `reporter` | `(request) => BugReporter \| null`, or a promise of it | Signed-in user `{ name, email }`, or `null` for 401. |
| `limit` | `(request, reporter) => number \| null`, or a promise of it | Optional. Seconds to wait (429), or `null` to allow. |
| `allowedOrigins` | `readonly string[]` | Optional. When set, a request whose `Origin` header is absent or not exactly one entry gets 403 `This origin may not file bug reports.` before `reporter` runs. Unset: no check. |

### npm: `@sylly-mika/bugkit/diagnostics`

| Name | Meaning |
|---|---|
| `createDiagnostics(options?: { now?: () => Date; persist?: PersistOptions })` | A new `Diagnostics`: empty, or with `persist`, holding the tab's stored entries younger than `maxAgeMs`. |
| `PersistOptions` | `{ key?, maxAgeMs? }`: the `sessionStorage` key (default `bugkit:diagnostics:v1`) and the age in ms past which a stored entry is not restored (default 1800000, 30 minutes). |
| `Diagnostics` | `recordApiCall(call)`, `recordError(error, source?)`, `recordConsole(level, args)`, `recordRoute(url)`, `recordClick(element)`, `snapshot()`, `clear()`. |
| `ApiCallInput` | `{ method, url, status, durationMs, requestId? }`, the argument of `recordApiCall`. |
| `TimelineEntry` | `ApiCallEntry`, `ErrorEntry`, `ConsoleEntry`, `RouteEntry` or `ClickEntry`; each has a `type` and an ISO 8601 `at`. |
| `installDiagnostics(d, options?)` | Installs the three captures below; returns the uninstaller. |
| `installErrorCapture(d)`, `installConsoleCapture(d)`, `installBreadcrumbs(d)` | One capture each; each returns its uninstaller. |
| `withDiagnostics(fetcher, d)` | A `fetch` that records each call in `d`. |
| `scrubText(text, options?)`, `scrubPath(url)`, `cutStack(stack)` | The scrubbing of [Record diagnostics](#record-diagnostics), for your own text. |
| `PROBLEMS_CAPACITY`, `CONSOLE_CAPACITY`, `TRAIL_CAPACITY`, `TEXT_LIMIT`, `LABEL_LIMIT`, `STACK_LIMIT_LINES`, `STACK_LIMIT_CHARS` | 20, 20, 50, 500, 60, 15, 1500. |

### Form parts

The dialog sends `kind` (`bug` or `feature`; absent is `bug`), `summary`,
`description`, `impact` (`blocks`, `workaround` or `cosmetic`), `area`,
`diagnostics` (JSON), `version`, `viewport`, `request_id`, and the file part
`screenshot` (PNG). `buildBugReportForm(payload)` builds this `FormData` if
you write your own client.

### The intake route

For an app that writes its own client instead of using `bugkit/intake`.

- Method and path: `POST /api/intake/v1/bug-reports` on the ino-tasks API.
- Auth: `Authorization: Bearer <intake key>`. No cookie and no CSRF token.
- Body: `multipart/form-data`, at most 6 MiB.
- Text parts must be UTF-8 with no NUL byte. They are read up to 64 KiB, and
  a longer one fails its cap. Values are trimmed, except `diagnostics`. An
  absent optional part counts as empty. Unknown parts are ignored. A part
  sent twice is refused.

| part | required | cap |
|---|---|---|
| `kind` | no | `bug` or `feature`; empty means `bug` |
| `summary` | no | 200 characters |
| `description` | yes, unless `summary` is set | 5000 characters |
| `impact` | yes | `blocks`, `workaround` or `cosmetic` |
| `area` | yes | 512 characters, starts with `/` |
| `diagnostics` | yes | JSON, 32 KiB (32768 bytes) |
| `version` | no | 128 characters |
| `viewport` | no | 64 characters |
| `user_agent` | no | 256 characters |
| `request_id` | no | 128 characters |
| `reporter_name` | no | 200 characters |
| `reporter_email` | no | 320 characters |
| `screenshot` | no | file part, PNG, 5 MiB (5242880 bytes) |

Responses, in the order the route checks them:

| status | when |
|---|---|
| 401 | the key is missing, malformed, unknown or revoked. One body for all four. |
| 429, `Retry-After` | more than 60 attempts in an hour with this key. Counted before the form is read. |
| 400 | the body is not a readable multipart form, a part is sent twice, or a text part is not UTF-8 or has a NUL byte |
| 413 | the body is over 6 MiB, or the screenshot is over 5 MiB. Checked while the parts are read. |
| 422 | a field fails its check, or the screenshot is not PNG. Field checks run after all parts are read, in the table's order. |
| 404 | the key's project no longer exists |
| 409 | the key's project is archived (`project_archived`) |
| 201 | `{"id": "<task uuid>", "number": <task number>}`, plus `"follow_url"` when the intake sends one |

What a report becomes in ino-tasks:

- An internal task in the key's project, in the project's `triage` column,
  with priority `none`. Clients cannot see an internal task.
- Its request kind is `bug`, or `change` when `kind` is `feature`.
- Its title is the summary as sent. With no summary, the title is
  `[<key name>] <first line of the description>`, cut to 80 characters and
  an ellipsis.
- Its description starts with `App: <key name>`, then a `Reporter:` line when
  the key stores reporter emails (the default) or a name was sent, then
  `Page:`, `Impact:`, any version, viewport, user agent and request id lines
  that were sent, the description, and a `Diagnostics:` code block.
- The screenshot is saved as `screenshot.png` on that task. Clients see task
  files only when the task is not internal, so it stays private.
- Nothing else goes back to the app than the 201 body: the task's id and number, and a follow link when the key lets reporters join.

## Errors and refusals

Both servers, `bugkit.Handler` and `createBugReportRoute`, answer with these
statuses. Every refusal is a JSON body whose `detail` is the sentence shown.
The Go handler checks in this order: identity, the sink, the rate limit, then
the body.

| Case | Status | `detail` |
|---|---|---|
| `Who` returns false / `reporter` returns `null` | 401 | `You are signed out. Sign in, then send the report again.` |
| No sink (Go), or empty `intakeUrl` or `intakeKey` (Next.js) | 503 | `Reports can't be sent from here at the moment. Copy the report and try again later.` |
| Reporter over the limit | 429, `Retry-After` | `Too many bug reports. Try again in <n> seconds.` |
| Body is not a readable multipart form | 400 | `The report body is not a readable multipart form.` |
| Body or screenshot too large | 413 | `The report is larger than …` / `The screenshot is larger than …` |
| A part is missing or invalid | 422 | One sentence naming the part, for example `A summary or a description is required.` |
| Intake answered 429 | 429, intake's `Retry-After` (60 s if none usable) | `Too many bug reports. Try again in <n> seconds.` |
| Intake answered 401, 403 or 409 (bad or revoked key, archived project) | 503 | `Reports can't be sent from here at the moment. Copy the report and try again later.` |
| Intake failed otherwise, or no answer within 30 s | 502 | `The report could not be filed. Copy it and try again.` |
| Filed | 201 | body `{"id": "<task uuid>", "number": <task number>}`, plus `"follow_url"` when the intake sends one |

Logging (Go): when the sink returns a `*bugkit.SinkError`, the handler logs
its status only, never a response body. Any other error is logged with its
error text and the reporter's `ID`.

## Upgrading

See `CHANGELOG.md` for every change.

- **To v0.16.1:** no code change needed to keep your setup. The join call
  sends the reader's name as `reporter_name` when your `Who` callback returns
  a `Reporter` with a `Name`, so a join page can fill it in; let `Who` return
  the name. Change your install URL as in [Install](#install).
- **To v0.16.0:** no code change needed to keep your setup. The reported
  issues list can show a "Get a link to join" button: pass `joinEndpoint` to
  `BugReport`, or `requestJoin` to `BugReportButton`, both optional; the
  button shows when the list's `join_state` is `can_join`. In Go, mount
  `bugkit.JoinHandler(bugkit.JoinConfig{Who, Joiner, Logger})` on a `POST`
  route behind your session middleware (and your CSRF check, if you have
  one), for example `POST /api/v1/bug-reports/join`, with `Who` the callback
  from `bugkit.Config` and `Joiner` your `intake.Client`; `JoinHandler` checks
  no method itself. An older intake sends no `join_state`, so its list shows
  no button, and `JoinHandler` answers 502 against an intake too old to have
  the join route. Change your install URL as in [Install](#install).

- **To v0.15.0:** no code change needed. A reported issues row gains an
  optional `reader_state` (Go: `ReaderState`), and three labels are new and
  optional: `reportsFollow`, `reportsWaiting` and `reportsNoAccess`; a label
  set without them takes the defaults. `ListHandler` with `intake.Client`
  now sends the address `Who` gives to the intake as `reporter_email`. An
  intake that does not know it ignores it and sends no `reader_state`, and
  the rows stay as in v0.14.0. A `Lister` of your own keeps working; see
  [Show the reported issues](#show-the-reported-issues) to pass the reader on.
  Change your install URL as in [Install](#install).

- **To v0.14.0:** no code change needed, unless your code or tests match the
  old words of a default label or a server sentence. Five labels are new and
  optional: `followReport`, `followReportNote`, `reportsOpen`, `networkFailed`
  and `shareTabNote`; a label set without them takes the defaults. Some
  English default texts changed: a label you pass keeps your text, and a test
  that finds a default text by its words needs the new words. A result and a
  reported issues row gain an optional follow link, `follow_url` (Go:
  `FollowURL`). Old intakes send none, and nothing changes. With an intake
  that sends one, the dialog stays open on its sent view with the link, also
  when your `onSent` shows its own notice, and the row links to the report.
  The servers' 401 and 503 `detail` sentences changed (see
  [Errors and refusals](#errors-and-refusals)); `createBugReportRoute` takes
  a summary without a description and refuses a report with neither with
  `A summary or a description is required.`; and `BugReport` from `/next`
  throws `The report could not be filed. Copy it and try again.` for a
  refusal with no `detail`. A test or code that matches the old sentences
  needs the new ones. Change your install URL as in [Install](#install).
- **To v0.6.0:** no change needed. The new code is in the `./diagnostics`
  subpath and `allowedOrigins` is optional. Change your install URL as in
  [Install](#install).
- **To v0.5.0:** no API change in either package. The npm package now
  installs from the `.tgz` attached to the GitHub release, not from the git
  tag, because `dist/` is no longer committed. Change your install URL as in
  [Install](#install). The Go import path and tags are unchanged.
- **To v0.2.0 (from v0.1.x):** `BugReportLabels` is reshaped: `dialogTitle`,
  `toolBlackout`, and the description and impact labels move under `bug` and
  `feature`. Move your label overrides to match. Reports without `kind` or
  `summary` are still accepted as bugs.

## Development

Go, from the repository root (tests live in `tests/`, an external package):

```sh
test -z "$(gofmt -l .)"
go vet ./...
go test -race -count=1 ./...
```

npm, in `js/` (CI uses Node 22):

```sh
cd js && npm ci
npm run typecheck
npm run test
npm run build        # tsc -p tsconfig.build.json into js/dist/
npm run check:pack   # packs the package and uses it from a temp app
npm run pack         # writes sylly-mika-bugkit-X.Y.Z.tgz into js/
```

`dist/` is built, not committed. Pushing a `vX.Y.Z` tag runs the release
workflow, which attaches the packed `.tgz` to the release.

## License

MIT. See `LICENSE`.

package intake_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sylly-mika/bugkit"
	"github.com/sylly-mika/bugkit/intake"
)

// browserForm builds the multipart form a browser posts to the handler.
func browserForm(t *testing.T) (*bytes.Buffer, string) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	fields := map[string]string{
		"description": "Save fails",
		"impact":      "workaround",
		"area":        "/tasks/1",
		"diagnostics": `{"b":2}`,
		"version":     "v9",
		"viewport":    "800x600",
		"request_id":  "req-1",
	}
	for _, k := range []string{"description", "impact", "area", "diagnostics", "version", "viewport", "request_id"} {
		if err := w.WriteField(k, fields[k]); err != nil {
			t.Fatalf("write field %s: %v", k, err)
		}
	}
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", `form-data; name="screenshot"; filename="shot.png"`)
	h.Set("Content-Type", "image/png")
	part, err := w.CreatePart(h)
	if err != nil {
		t.Fatalf("create screenshot part: %v", err)
	}
	if _, err := part.Write([]byte("\x89PNG\r\n\x1a\npixels")); err != nil {
		t.Fatalf("write screenshot: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("close writer: %v", err)
	}
	return &buf, w.FormDataContentType()
}

// relayHandler is bugkit.Handler with the intake client as its Sink, logging
// into buf.
func relayHandler(url string, buf *bytes.Buffer) http.Handler {
	return bugkit.Handler(bugkit.Config{
		Sink: intake.New(url, testKey()),
		Who: func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7", Name: "Ann Lee", Email: "ann@example.test"}, true
		},
		Limiter: bugkit.NewRateLimiter(10, time.Hour),
		Limits:  bugkit.DefaultLimits(),
		Logger:  slog.New(slog.NewTextHandler(buf, nil)),
	})
}

// postBrowserForm posts the browser form through the relay and returns the
// response.
func postBrowserForm(t *testing.T, url string, buf *bytes.Buffer) *httptest.ResponseRecorder {
	t.Helper()
	body, contentType := browserForm(t)
	req := httptest.NewRequest("POST", "/bug-reports", body)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("User-Agent", "TestBrowser/1.0")
	rec := httptest.NewRecorder()
	relayHandler(url, buf).ServeHTTP(rec, req)
	return rec
}

func detailOf(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var p struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatalf("response body is not a problem: %v", err)
	}
	return p.Detail
}

func testFollowURL() string { return "https://tasks.example.test/follow/rf_" + strings.Repeat("f", 43) }

var followBody = `{"id":"0192f0c4-0000-7000-8000-000000000001","number":7,"follow_url":"` + testFollowURL() + `"}`

const taskLink = "https://tasks.example.test/w/demo/tasks/APP-12"

func TestRelayFilesTheReport(t *testing.T) {
	f, url := newFakeIntake(t)
	var logBuf bytes.Buffer
	rec := postBrowserForm(t, url, &logBuf)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201; body %s", rec.Code, rec.Body.String())
	}
	var res bugkit.Result
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("body is not a result: %v", err)
	}
	if res != (bugkit.Result{ID: "0192f0c4-0000-7000-8000-000000000001", Number: 7}) {
		t.Fatalf("result = %+v", res)
	}

	g := onlyRequest(t, f)
	want := []string{"kind", "description", "impact", "area", "diagnostics", "version", "viewport",
		"user_agent", "request_id", "reporter_name", "reporter_email", "screenshot"}
	if got := partNames(g.Parts); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("parts = %v, want %v", got, want)
	}
	if p, _ := findPart(g.Parts, "user_agent"); string(p.Value) != "TestBrowser/1.0" {
		t.Fatalf("user_agent = %q", p.Value)
	}
	if p, _ := findPart(g.Parts, "reporter_name"); string(p.Value) != "Ann Lee" {
		t.Fatalf("reporter_name = %q", p.Value)
	}
	if p, _ := findPart(g.Parts, "reporter_email"); string(p.Value) != "ann@example.test" {
		t.Fatalf("reporter_email = %q", p.Value)
	}
	if p, _ := findPart(g.Parts, "screenshot"); string(p.Value) != "\x89PNG\r\n\x1a\npixels" {
		t.Fatalf("screenshot bytes differ from the browser's")
	}
}

func TestRelayIntake429ReachesTheBrowser(t *testing.T) {
	f, url := newFakeIntake(t)
	f.respond = func(w http.ResponseWriter, _ *http.Request, _ gotRequest) {
		w.Header().Set("Retry-After", "90")
		w.WriteHeader(http.StatusTooManyRequests)
	}
	var logBuf bytes.Buffer
	rec := postBrowserForm(t, url, &logBuf)

	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want 429", rec.Code)
	}
	if got := rec.Header().Get("Retry-After"); got != "90" {
		t.Fatalf("Retry-After = %q, want 90", got)
	}
	want := "Too many bug reports. Try again in 90 seconds."
	if got := detailOf(t, rec); got != want {
		t.Fatalf("detail = %q, want %q", got, want)
	}
}

func TestRelayRefusedKeyIs503(t *testing.T) {
	f, url := newFakeIntake(t)
	f.respond = func(w http.ResponseWriter, _ *http.Request, _ gotRequest) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"status":401,"detail":"A valid intake key is required"}`)
	}
	var logBuf bytes.Buffer
	rec := postBrowserForm(t, url, &logBuf)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	const want = "Reports can't be sent from here at the moment. Copy the report and try again later."
	if got := detailOf(t, rec); got != want {
		t.Fatalf("detail = %q, want %q", got, want)
	}
	body := rec.Body.String()
	if strings.Contains(body, "intake key") || strings.Contains(body, testKey()) {
		t.Fatalf("the browser's body names the intake key or holds it: <redacted>")
	}
	logText := logBuf.String()
	if !strings.Contains(logText, "status=401") {
		t.Fatalf("log does not contain status=401: %s", logText)
	}
	if strings.Contains(logText, testKey()) {
		t.Fatalf("the log holds the key: <redacted>")
	}
}

func TestRelayPassesTheFollowURLOnlyWhenSent(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{name: "a follow link", body: followBody},
		{name: "an old intake", body: defaultBody},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, url := newFakeIntake(t)
			f.respond = func(w http.ResponseWriter, _ *http.Request, _ gotRequest) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_, _ = io.WriteString(w, tc.body)
			}
			var logBuf bytes.Buffer
			rec := postBrowserForm(t, url, &logBuf)

			if rec.Code != http.StatusCreated {
				t.Fatalf("%s: status = %d, want 201", tc.name, rec.Code)
			}
			if rec.Body.String() != tc.body+"\n" {
				t.Fatalf("%s: the browser body differs from the intake's result (<redacted>)", tc.name)
			}
		})
	}
}

func TestRelayNeverLogsTheFollowURL(t *testing.T) {
	cases := []struct {
		name       string
		body       string
		status     int
		wantDetail string
		wantLog    string
	}{
		{name: "filed", body: followBody, status: http.StatusCreated},
		{
			name:       "unreadable",
			body:       `{"number":7,"follow_url":"` + testFollowURL() + `"}`,
			status:     http.StatusBadGateway,
			wantDetail: "The report could not be filed. Copy it and try again.",
			wantLog:    "bugkit: submission failed",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, url := newFakeIntake(t)
			f.respond = func(w http.ResponseWriter, _ *http.Request, _ gotRequest) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusCreated)
				_, _ = io.WriteString(w, tc.body)
			}
			var logBuf bytes.Buffer
			rec := postBrowserForm(t, url, &logBuf)

			if rec.Code != tc.status {
				t.Fatalf("%s: status = %d, want %d", tc.name, rec.Code, tc.status)
			}
			if tc.wantDetail != "" {
				if got := detailOf(t, rec); got != tc.wantDetail {
					t.Fatalf("%s: detail = %q, want %q", tc.name, got, tc.wantDetail)
				}
			}
			logText := logBuf.String()
			if tc.wantLog != "" && !strings.Contains(logText, tc.wantLog) {
				t.Fatalf("%s: the log does not contain %q", tc.name, tc.wantLog)
			}
			if strings.Contains(logText, "rf_") || strings.Contains(logText, "/follow/") {
				t.Fatalf("%s: the log holds the follow link (<redacted>)", tc.name)
			}
		})
	}
}

func TestRelayListPassesTheFollowURLOnlyWhenSent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":[{"number":12,"title":"Login fails","status":"Done","status_category":"done","reporter_name":null,"reported_at":"2026-10-20T10:00:00Z","updated_at":"2026-10-21T10:00:00Z","follow_url":"`+taskLink+`"},{"number":11,"title":"Export is slow","status":"Triage","status_category":"triage","reporter_name":"Ann Lee","reported_at":"2026-10-19T10:00:00Z","updated_at":"2026-10-19T11:00:00Z"}],"meta":{"page":1,"per_page":20,"total":2,"total_pages":1}}`)
	}))
	defer srv.Close()

	h := bugkit.ListHandler(bugkit.ListConfig{
		Lister: intake.New(srv.URL+intakePath, testKey()),
		Who: func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7"}, true
		},
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/?page=1", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body %s", rec.Code, rec.Body.String())
	}
	var page struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("body is not a report page: %v", err)
	}
	if len(page.Data) != 2 {
		t.Fatalf("rows = %d, want 2", len(page.Data))
	}
	if got := string(page.Data[0]["follow_url"]); got != `"`+taskLink+`"` {
		t.Fatalf("first row follow_url = %s, want %q", got, taskLink)
	}
	if got, ok := page.Data[1]["follow_url"]; ok {
		t.Fatalf("second row follow_url = %s, want no key", got)
	}
}

func TestRelayDropsANonStringFollowURL(t *testing.T) {
	f, url := newFakeIntake(t)
	f.respond = func(w http.ResponseWriter, _ *http.Request, _ gotRequest) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{"id":"0192f0c4-0000-7000-8000-000000000001","number":7,"follow_url":42}`)
	}
	var logBuf bytes.Buffer
	rec := postBrowserForm(t, url, &logBuf)

	if rec.Code != http.StatusCreated {
		t.Fatalf("submit status = %d, want 201; body %s", rec.Code, rec.Body.String())
	}
	if rec.Body.String() != defaultBody+"\n" {
		t.Fatalf("submit body = %s, want %s", rec.Body.String(), defaultBody)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":[{"number":12,"title":"Login fails","status":"Done","status_category":"done","reporter_name":null,"reported_at":"2026-10-20T10:00:00Z","updated_at":"2026-10-21T10:00:00Z","follow_url":{"href":"x"}}],"meta":{"page":1,"per_page":20,"total":1,"total_pages":1}}`)
	}))
	defer srv.Close()

	h := bugkit.ListHandler(bugkit.ListConfig{
		Lister: intake.New(srv.URL+intakePath, testKey()),
		Who: func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7"}, true
		},
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/?page=1", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200; body %s", rec.Code, rec.Body.String())
	}
	var page struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("body is not a report page: %v", err)
	}
	if len(page.Data) != 1 {
		t.Fatalf("rows = %d, want 1", len(page.Data))
	}
	if got := string(page.Data[0]["title"]); got != `"Login fails"` {
		t.Fatalf("row title = %s, want %q", got, "Login fails")
	}
	if got, ok := page.Data[0]["follow_url"]; ok {
		t.Fatalf("row follow_url = %s, want no key", got)
	}
}

func TestRelayListSendsTheReaderAndPassesItsState(t *testing.T) {
	var mu sync.Mutex
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		query = r.URL.RawQuery
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":[{"number":12,"title":"Login fails","status":"Done","status_category":"done","reporter_name":null,"reported_at":"2026-10-20T10:00:00Z","updated_at":"2026-10-21T10:00:00Z","follow_url":"`+taskLink+`","reader_state":"following"},{"number":11,"title":"Export is slow","status":"Triage","status_category":"triage","reporter_name":"Ann Lee","reported_at":"2026-10-19T10:00:00Z","updated_at":"2026-10-19T11:00:00Z","reader_state":"waiting"}],"meta":{"page":1,"per_page":20,"total":2,"total_pages":1}}`)
	}))
	defer srv.Close()

	h := bugkit.ListHandler(bugkit.ListConfig{
		Lister: intake.New(srv.URL+intakePath, testKey()),
		Who: func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7", Email: "ann@example.com"}, true
		},
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/?page=1", nil))

	mu.Lock()
	got := query
	mu.Unlock()
	if want := "page=1&per_page=20&reporter_email=ann%40example.com"; got != want {
		t.Fatalf("intake query = %q, want %q", got, want)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200; body %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "ann@example.com") {
		t.Fatalf("list body holds the reader's address: %s", rec.Body.String())
	}
	var page struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("body is not a report page: %v", err)
	}
	if len(page.Data) != 2 {
		t.Fatalf("rows = %d, want 2", len(page.Data))
	}
	if got := string(page.Data[0]["reader_state"]); got != `"following"` {
		t.Fatalf("row 12 reader_state = %s, want %q", got, "following")
	}
	if got := string(page.Data[0]["follow_url"]); got != `"`+taskLink+`"` {
		t.Fatalf("row 12 follow_url = %s, want %q", got, taskLink)
	}
	if got := string(page.Data[1]["reader_state"]); got != `"waiting"` {
		t.Fatalf("row 11 reader_state = %s, want %q", got, "waiting")
	}
	if got, ok := page.Data[1]["follow_url"]; ok {
		t.Fatalf("row 11 follow_url = %s, want no key", got)
	}
}

func TestRelayListWithoutAnEmailIsUnchanged(t *testing.T) {
	var mu sync.Mutex
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		query = r.URL.RawQuery
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"data":[{"number":12,"title":"Login fails","status":"Done","status_category":"done","reporter_name":null,"reported_at":"2026-10-20T10:00:00Z","updated_at":"2026-10-21T10:00:00Z"}],"meta":{"page":1,"per_page":20,"total":1,"total_pages":1}}`)
	}))
	defer srv.Close()

	h := bugkit.ListHandler(bugkit.ListConfig{
		Lister: intake.New(srv.URL+intakePath, testKey()),
		Who: func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7"}, true
		},
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/?page=1", nil))

	mu.Lock()
	got := query
	mu.Unlock()
	if want := "page=1&per_page=20"; got != want {
		t.Fatalf("intake query = %q, want %q", got, want)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200; body %s", rec.Code, rec.Body.String())
	}
	var page struct {
		Data []map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("body is not a report page: %v", err)
	}
	if len(page.Data) != 1 {
		t.Fatalf("rows = %d, want 1", len(page.Data))
	}
	if got, ok := page.Data[0]["reader_state"]; ok {
		t.Fatalf("row reader_state = %s, want no key", got)
	}
}

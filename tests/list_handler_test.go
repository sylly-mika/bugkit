package tests

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sylly-mika/bugkit"
)

// fakeLister records the pages it is asked for and answers with page and err.
type fakeLister struct {
	pages []int
	page  bugkit.ReportPage
	err   error
}

func (l *fakeLister) List(_ context.Context, page int) (bugkit.ReportPage, error) {
	l.pages = append(l.pages, page)
	return l.page, l.err
}

func whoReader(*http.Request) (bugkit.Reporter, bool) {
	return bugkit.Reporter{ID: "u-7", Name: "Ann Lee", Email: "ann@example.com"}, true
}

// fakeReaderLister is a fakeLister that is also a ReaderLister: ListFor records
// the page and the reader and answers with forPage and forErr.
type fakeReaderLister struct {
	fakeLister
	readers  []bugkit.Reporter
	forPages []int
	forPage  bugkit.ReportPage
	forErr   error
}

func (l *fakeReaderLister) ListFor(_ context.Context, page int, reader bugkit.Reporter) (bugkit.ReportPage, error) {
	l.forPages = append(l.forPages, page)
	l.readers = append(l.readers, reader)
	return l.forPage, l.forErr
}

func TestListHandlerAsksAReaderListerForTheReader(t *testing.T) {
	want := bugkit.Reporter{ID: "u-7", Name: "Ann Lee", Email: "ann@example.com"}
	cases := []struct {
		name    string
		fake    *fakeReaderLister
		status  int
		detail  string
		wantLog []string
	}{
		{"a page", &fakeReaderLister{forPage: bugkit.ReportPage{Data: []bugkit.ReportSummary{{
			Number: 12, Title: "Login fails", FollowURL: "https://tasks.example.test/follow-report/demo/APP-12", ReaderState: "can_join",
		}}}}, http.StatusOK, "", nil},
		{"intake forbids the key", &fakeReaderLister{forErr: &bugkit.SinkError{Status: 403}}, 503,
			"Reports can't be sent from here at the moment. Copy the report and try again later.", nil},
		{"intake fails", &fakeReaderLister{forErr: &bugkit.SinkError{Status: 500}}, 502,
			"The reports could not be loaded.", []string{"bugkit: listing failed", "status=500"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := bugkit.ListConfig{Lister: tc.fake, Who: whoReader, Logger: slog.New(slog.NewTextHandler(&buf, nil))}
			rec := httptest.NewRecorder()
			bugkit.ListHandler(cfg).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?page=3", nil))
			if tc.status == http.StatusOK {
				if rec.Code != http.StatusOK {
					t.Fatalf("status = %d, want 200\n%s", rec.Code, rec.Body.String())
				}
				if !strings.Contains(rec.Body.String(), `"reader_state":"can_join"`) {
					t.Errorf("body lacks the reader_state: %s", rec.Body.String())
				}
			} else {
				assertProblem(t, rec, tc.status, tc.detail)
			}
			if len(tc.fake.forPages) != 1 || tc.fake.forPages[0] != 3 {
				t.Errorf("ListFor asked for %v, want [3]", tc.fake.forPages)
			}
			if len(tc.fake.readers) != 1 || tc.fake.readers[0] != want {
				t.Errorf("ListFor got readers %+v, want [%+v]", tc.fake.readers, want)
			}
			if len(tc.fake.pages) != 0 {
				t.Errorf("List was called for %v, want no call", tc.fake.pages)
			}
			for _, line := range tc.wantLog {
				if !strings.Contains(buf.String(), line) {
					t.Errorf("log lacks %q:\n%s", line, buf.String())
				}
			}
		})
	}
}

func TestListHandlerPassesTheJoinState(t *testing.T) {
	noEmail := func(*http.Request) (bugkit.Reporter, bool) { return bugkit.Reporter{ID: "u-7"}, true }

	fake := &fakeReaderLister{forPage: bugkit.ReportPage{JoinState: "can_join"}}
	rec := httptest.NewRecorder()
	bugkit.ListHandler(bugkit.ListConfig{Lister: fake, Who: whoReader}).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200\n%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"join_state":"can_join"`) {
		t.Errorf("body lacks the join_state: %s", rec.Body.String())
	}

	bare := &fakeLister{}
	rec = httptest.NewRecorder()
	bugkit.ListHandler(bugkit.ListConfig{Lister: bare, Who: noEmail}).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200\n%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "join_state") {
		t.Errorf("body holds a join_state with none set: %s", rec.Body.String())
	}
}

func TestListHandlerListsWithoutAReader(t *testing.T) {
	t.Run("a ReaderLister and no email", func(t *testing.T) {
		noEmail := func(*http.Request) (bugkit.Reporter, bool) {
			return bugkit.Reporter{ID: "u-7", Name: "Ann Lee"}, true
		}
		fake := &fakeReaderLister{}
		rec := httptest.NewRecorder()
		bugkit.ListHandler(bugkit.ListConfig{Lister: fake, Who: noEmail}).
			ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?page=2", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if len(fake.pages) != 1 || fake.pages[0] != 2 {
			t.Errorf("List asked for %v, want [2]", fake.pages)
		}
		if len(fake.forPages) != 0 || len(fake.readers) != 0 {
			t.Errorf("ListFor was called for %v, want no call", fake.forPages)
		}
	})
	t.Run("a custom Lister", func(t *testing.T) {
		fake := &fakeLister{}
		rec := httptest.NewRecorder()
		bugkit.ListHandler(bugkit.ListConfig{Lister: fake, Who: whoReader}).
			ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?page=2", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if len(fake.pages) != 1 || fake.pages[0] != 2 {
			t.Errorf("List asked for %v, want [2]", fake.pages)
		}
	})
}

func TestListHandlerForwardsThePage(t *testing.T) {
	cases := []struct {
		name, target string
		want         int
	}{
		{"page 3", "/?page=3", 3},
		{"page 0", "/?page=0", 1},
		{"page x", "/?page=x", 1},
		{"page -2", "/?page=-2", 1},
		{"no page", "/", 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			lister := &fakeLister{page: bugkit.ReportPage{Meta: bugkit.PageMeta{Page: 1, PerPage: 20}}}
			rec := httptest.NewRecorder()
			bugkit.ListHandler(bugkit.ListConfig{Lister: lister, Who: whoReporter}).
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.target, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=UTF-8" {
				t.Errorf("Content-Type = %q", ct)
			}
			if !strings.Contains(rec.Body.String(), `"data":[]`) {
				t.Errorf("body lacks an empty data array: %s", rec.Body.String())
			}
			if len(lister.pages) != 1 || lister.pages[0] != tc.want {
				t.Errorf("Lister asked for %v, want [%d]", lister.pages, tc.want)
			}
		})
	}
}

func TestListHandlerRefuses(t *testing.T) {
	noWho := func(*http.Request) (bugkit.Reporter, bool) { return bugkit.Reporter{}, false }
	cases := []struct {
		name    string
		who     func(*http.Request) (bugkit.Reporter, bool)
		fake    *fakeLister
		status  int
		detail  string
		wantLog []string
	}{
		{"no Who", nil, &fakeLister{}, 401, "You are signed out. Sign in, then send the report again.", nil},
		{"Who refuses", noWho, &fakeLister{}, 401, "You are signed out. Sign in, then send the report again.", nil},
		{"no Lister", whoReporter, nil, 503, "Reports can't be sent from here at the moment. Copy the report and try again later.", nil},
		{"intake refuses the key", whoReporter, &fakeLister{err: &bugkit.SinkError{Status: 401}}, 503,
			"Reports can't be sent from here at the moment. Copy the report and try again later.", nil},
		{"intake forbids the key", whoReporter, &fakeLister{err: &bugkit.SinkError{Status: 403}}, 503,
			"Reports can't be sent from here at the moment. Copy the report and try again later.", nil},
		{"intake answers a conflict", whoReporter, &fakeLister{err: &bugkit.SinkError{Status: 409}}, 502,
			"The reports could not be loaded.", []string{"bugkit: listing failed", "status=409"}},
		{"intake fails", whoReporter, &fakeLister{err: &bugkit.SinkError{Status: 500}}, 502,
			"The reports could not be loaded.", []string{"bugkit: listing failed", "status=500"}},
		{"transport failure", whoReporter, &fakeLister{err: errors.New("dial")}, 502,
			"The reports could not be loaded.", []string{"bugkit: listing failed"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := bugkit.ListConfig{Who: tc.who, Logger: slog.New(slog.NewTextHandler(&buf, nil))}
			if tc.fake != nil {
				cfg.Lister = tc.fake
			}
			rec := httptest.NewRecorder()
			bugkit.ListHandler(cfg).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?page=1", nil))
			assertProblem(t, rec, tc.status, tc.detail)
			if tc.fake != nil && tc.status == 401 && len(tc.fake.pages) != 0 {
				t.Errorf("Lister was called %d times, want 0", len(tc.fake.pages))
			}
			for _, want := range tc.wantLog {
				if !strings.Contains(buf.String(), want) {
					t.Errorf("log lacks %q:\n%s", want, buf.String())
				}
			}
		})
	}
}

type deadlineLister struct {
	bounded bool
	left    time.Duration
}

func (l *deadlineLister) List(ctx context.Context, _ int) (bugkit.ReportPage, error) {
	deadline, ok := ctx.Deadline()
	l.bounded, l.left = ok, time.Until(deadline)
	return bugkit.ReportPage{}, nil
}

func TestListHandlerBoundsTheListing(t *testing.T) {
	lister := &deadlineLister{}
	cfg := bugkit.ListConfig{Who: whoReporter, Lister: lister, Logger: slog.New(slog.NewTextHandler(new(bytes.Buffer), nil))}
	rec := httptest.NewRecorder()
	bugkit.ListHandler(cfg).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/?page=1", nil))
	if !lister.bounded {
		t.Fatal("the Lister's context has no deadline")
	}
	if lister.left <= 25*time.Second || lister.left > 30*time.Second {
		t.Errorf("the Lister's deadline is %v away, want about 30s", lister.left)
	}
}

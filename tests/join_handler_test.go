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

// fakeJoiner records the readers it is asked to join and answers with err.
type fakeJoiner struct {
	readers []bugkit.Reporter
	err     error
}

func (j *fakeJoiner) Join(_ context.Context, reader bugkit.Reporter) error {
	j.readers = append(j.readers, reader)
	return j.err
}

func TestJoinHandlerAsksTheJoinerForTheReader(t *testing.T) {
	joiner := &fakeJoiner{}
	req := httptest.NewRequest(http.MethodPost, "/", nil)
	rec := httptest.NewRecorder()
	bugkit.JoinHandler(bugkit.JoinConfig{Joiner: joiner, Who: whoReader}).ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status = %d, want 202\n%s", rec.Code, rec.Body.String())
	}
	if rec.Body.Len() != 0 || rec.Header().Get("Content-Type") != "" {
		t.Errorf("body = %q, content type = %q; want neither", rec.Body.String(), rec.Header().Get("Content-Type"))
	}
	want, _ := whoReader(req)
	if len(joiner.readers) != 1 || joiner.readers[0] != want {
		t.Errorf("Join got readers %+v, want [%+v]", joiner.readers, want)
	}
}

func TestJoinHandlerRefuses(t *testing.T) {
	noWho := func(*http.Request) (bugkit.Reporter, bool) { return bugkit.Reporter{}, false }
	noEmail := func(*http.Request) (bugkit.Reporter, bool) { return bugkit.Reporter{ID: "u-7", Name: "Ann Lee"}, true }
	const signedOut = "You are signed out. Sign in, then send the report again."
	const unavailable = "Reports can't be sent from here at the moment. Copy the report and try again later."
	const failed = "The link could not be sent."
	cases := []struct {
		name       string
		who        func(*http.Request) (bugkit.Reporter, bool)
		fake       *fakeJoiner
		status     int
		detail     string
		retryAfter string
		joined     bool
		logged     bool
	}{
		{"no identity", nil, &fakeJoiner{}, http.StatusUnauthorized, signedOut, "", false, false},
		{"identity answers no", noWho, &fakeJoiner{}, http.StatusUnauthorized, signedOut, "", false, false},
		{"no joiner", whoReader, nil, http.StatusServiceUnavailable, unavailable, "", false, false},
		{"reader without an email", noEmail, &fakeJoiner{}, http.StatusServiceUnavailable, unavailable, "", false, false},
		{"intake answers 401", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 401}}, http.StatusServiceUnavailable, unavailable, "", true, true},
		{"intake answers 403", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 403}}, http.StatusServiceUnavailable, unavailable, "", true, true},
		{"intake rate limits with a wait", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 429, RetryAfter: 30 * time.Second}}, http.StatusTooManyRequests, "Too many join requests. Try again in 30 seconds.", "30", true, true},
		{"intake rate limits without a wait", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 429}}, http.StatusTooManyRequests, "Too many join requests. Try again in 60 seconds.", "60", true, true},
		{"intake refuses the request", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 422}}, http.StatusBadGateway, failed, "", true, true},
		{"intake has no join route", whoReader, &fakeJoiner{err: &bugkit.SinkError{Status: 404}}, http.StatusBadGateway, failed, "", true, true},
		{"the intake cannot be reached", whoReader, &fakeJoiner{err: errors.New("dial")}, http.StatusBadGateway, failed, "", true, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			cfg := bugkit.JoinConfig{Who: tc.who, Logger: slog.New(slog.NewTextHandler(&buf, nil))}
			if tc.fake != nil {
				cfg.Joiner = tc.fake
			}
			rec := httptest.NewRecorder()
			bugkit.JoinHandler(cfg).ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/", nil))
			assertProblem(t, rec, tc.status, tc.detail)
			if got := rec.Header().Get("Retry-After"); got != tc.retryAfter {
				t.Errorf("Retry-After = %q, want %q", got, tc.retryAfter)
			}
			if tc.fake != nil {
				want := 0
				if tc.joined {
					want = 1
				}
				if len(tc.fake.readers) != want {
					t.Errorf("Join was called %d times, want %d", len(tc.fake.readers), want)
				}
			}
			if tc.logged && !strings.Contains(buf.String(), "bugkit: join request failed") {
				t.Errorf("log lacks the join failure:\n%s", buf.String())
			}
			if strings.Contains(rec.Body.String()+buf.String(), "ann@example.com") {
				t.Errorf("the address reached the answer or the log:\n%s\n%s", rec.Body.String(), buf.String())
			}
			if strings.Contains(rec.Body.String()+buf.String(), "Ann Lee") {
				t.Errorf("the name reached the answer or the log:\n%s\n%s", rec.Body.String(), buf.String())
			}
		})
	}
}

// Package intake is a bugkit.Sink that files reports on an ino-tasks intake
// route (POST /api/intake/v1/bug-reports) with the app's intake key.
package intake

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/sylly-mika/bugkit"
)

// Client files reports on the intake route at URL with Key. Its methods are
// safe for concurrent use. Key is written only to the Authorization header.
type Client struct {
	URL, Key string
	HTTP     *http.Client
}

var _ bugkit.Sink = (*Client)(nil)

// New returns a Client for the intake route url, with the app's intake key.
// It never follows a redirect: a 3xx is answered as a SinkError, so the key
// is never sent to a second URL.
func New(url, key string) *Client {
	return &Client{URL: url, Key: key, HTTP: newHTTPClient()}
}

// newHTTPClient is the client New builds, and the one a Client with no HTTP
// client uses: a 30-second timeout and no redirect followed.
func newHTTPClient() *http.Client {
	return &http.Client{
		Timeout:       30 * time.Second,
		CheckRedirect: noRedirect,
	}
}

// Submit files one report. A 201 answer is the report's result. Every other
// answer is a *bugkit.SinkError, and a transport failure is any other error.
func (c *Client) Submit(ctx context.Context, who bugkit.Reporter, r bugkit.Report) (bugkit.Result, error) {
	body, contentType, err := form(who, r)
	if err != nil {
		return bugkit.Result{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL, body)
	if err != nil {
		return bugkit.Result{}, fmt.Errorf("bugkit: intake request failed: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Accept", "application/json")

	client := c.HTTP
	if client == nil {
		client = newHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return bugkit.Result{}, fmt.Errorf("bugkit: intake request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusCreated {
		var res struct {
			bugkit.Result
			FollowURL followURL `json:"follow_url"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&res); err != nil || res.ID == "" {
			return bugkit.Result{}, errors.New("bugkit: intake answered 201 with an unreadable body")
		}
		out := res.Result
		out.FollowURL = string(res.FollowURL)
		return out, nil
	}

	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	se := &bugkit.SinkError{Status: resp.StatusCode}
	if resp.StatusCode == http.StatusTooManyRequests {
		se.RetryAfter = retryAfter(resp.Header.Get("Retry-After"))
	}
	return bugkit.Result{}, se
}

// String and GoString print the URL and never the key, so a Client printed by
// any verb, or logged, shows no key.
func (c Client) String() string {
	return fmt.Sprintf("intake.Client{URL: %s, Key: <redacted>}", c.URL)
}

func (c Client) GoString() string {
	return fmt.Sprintf("intake.Client{URL: %s, Key: <redacted>}", c.URL)
}

func noRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

type followURL string

// WHY: a follow_url that is not a JSON string is dropped, so the report or row still arrives.
func (f *followURL) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*f = followURL(s)
	}
	return nil
}

type readerState string

// WHY: only the four states the intake documents are kept; any other value becomes "", so the row still arrives and shows as before.
func (s *readerState) UnmarshalJSON(b []byte) error {
	var v string
	if json.Unmarshal(b, &v) == nil {
		switch v {
		case "following", "can_join", "waiting", "no_access":
			*s = readerState(v)
		}
	}
	return nil
}

type joinState string

// WHY: only the six states the intake documents are kept; any other value, or one that is not a string, becomes "", so the page still arrives.
func (s *joinState) UnmarshalJSON(b []byte) error {
	var v string
	if json.Unmarshal(b, &v) == nil {
		switch v {
		case "following", "can_join", "waiting", "no_access", "closed", "unknown":
			*s = joinState(v)
		}
	}
	return nil
}

// WHY: a *url.Error prints the request URL, which holds the reader's address.
func withoutURL(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return ue.Err
	}
	return err
}

// form builds the intake's multipart body in memory. Empty optional parts are
// left out; the screenshot is sent as image/png.
func form(who bugkit.Reporter, r bugkit.Report) (body *bytes.Buffer, contentType string, err error) {
	body = new(bytes.Buffer)
	w := multipart.NewWriter(body)

	fields := []struct {
		name, value string
		always      bool
	}{
		{"kind", r.Kind, true},
		{"summary", r.Summary, false},
		{"description", r.Description, true},
		{"impact", r.Impact, true},
		{"area", r.Area, true},
		{"diagnostics", string(r.Diagnostics), true},
		{"version", r.Version, false},
		{"viewport", r.Viewport, false},
		{"user_agent", r.UserAgent, false},
		{"request_id", r.RequestID, false},
		{"reporter_name", who.Name, false},
		{"reporter_email", who.Email, false},
	}
	for _, f := range fields {
		if !f.always && f.value == "" {
			continue
		}
		if err := w.WriteField(f.name, f.value); err != nil {
			return nil, "", fmt.Errorf("bugkit: intake form: %w", err)
		}
	}
	if len(r.Screenshot) > 0 {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", `form-data; name="screenshot"; filename="screenshot.png"`)
		h.Set("Content-Type", "image/png")
		part, err := w.CreatePart(h)
		if err != nil {
			return nil, "", fmt.Errorf("bugkit: intake form: %w", err)
		}
		if _, err := part.Write(r.Screenshot); err != nil {
			return nil, "", fmt.Errorf("bugkit: intake form: %w", err)
		}
	}
	if err := w.Close(); err != nil {
		return nil, "", fmt.Errorf("bugkit: intake form: %w", err)
	}
	return body, w.FormDataContentType(), nil
}

// retryAfter reads the intake's Retry-After as whole seconds. Anything else
// (absent, not a number, zero, negative, an HTTP date) is no wait at all.
func retryAfter(h string) time.Duration {
	n, err := strconv.Atoi(strings.TrimSpace(h))
	if err != nil || n <= 0 {
		return 0
	}
	return time.Duration(n) * time.Second
}

var (
	_ bugkit.Lister       = (*Client)(nil)
	_ bugkit.ReaderLister = (*Client)(nil)
	_ bugkit.Joiner       = (*Client)(nil)
)

type joinBody struct {
	ReporterEmail string `json:"reporter_email"`
	ReporterName  string `json:"reporter_name,omitempty"`
}

// Join asks the intake to mail reader a link to join. A 202 is nil. Every other
// answer is a *bugkit.SinkError; the address and the name (left out when empty)
// are sent only in the request body.
func (c *Client) Join(ctx context.Context, reader bugkit.Reporter) error {
	body, err := json.Marshal(joinBody{ReporterEmail: reader.Email, ReporterName: reader.Name})
	if err != nil {
		return fmt.Errorf("bugkit: intake request failed: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(c.URL, "/")+"/joins", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("bugkit: intake request failed: %w", withoutURL(err))
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")

	client := c.HTTP
	if client == nil {
		client = newHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("bugkit: intake request failed: %w", withoutURL(err))
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusAccepted {
		return nil
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	return &bugkit.SinkError{Status: resp.StatusCode, RetryAfter: retryAfter(resp.Header.Get("Retry-After"))}
}

// List answers one page of the intake's reports. A 200 is the page. Every other
// answer is a *bugkit.SinkError; the key is sent only in the Authorization header.
func (c *Client) List(ctx context.Context, page int) (bugkit.ReportPage, error) {
	return c.list(ctx, page, "")
}

// ListFor answers one page as List does, and names the reader to the intake as
// reporter_email, so each row can carry the reader's ReaderState. A reader with
// no email gets List's request. Only the email is sent.
func (c *Client) ListFor(ctx context.Context, page int, reader bugkit.Reporter) (bugkit.ReportPage, error) {
	return c.list(ctx, page, reader.Email)
}

func (c *Client) list(ctx context.Context, page int, email string) (bugkit.ReportPage, error) {
	q := url.Values{"page": {strconv.Itoa(page)}, "per_page": {strconv.Itoa(bugkit.ListPageSize)}}
	if email != "" {
		q.Set("reporter_email", email)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.URL+"?"+q.Encode(), nil)
	if err != nil {
		return bugkit.ReportPage{}, fmt.Errorf("bugkit: intake request failed: %w", withoutURL(err))
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Accept", "application/json")

	client := c.HTTP
	if client == nil {
		client = newHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return bugkit.ReportPage{}, fmt.Errorf("bugkit: intake request failed: %w", withoutURL(err))
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return bugkit.ReportPage{}, &bugkit.SinkError{Status: resp.StatusCode}
	}
	var wire struct {
		bugkit.ReportPage
		JoinState joinState `json:"join_state"`
		Data      []struct {
			bugkit.ReportSummary
			FollowURL   followURL   `json:"follow_url"`
			ReaderState readerState `json:"reader_state"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&wire); err != nil {
		return bugkit.ReportPage{}, errors.New("bugkit: intake answered 200 with an unreadable body")
	}
	out := wire.ReportPage
	out.JoinState = string(wire.JoinState)
	if wire.Data != nil {
		out.Data = make([]bugkit.ReportSummary, len(wire.Data))
	}
	for i, row := range wire.Data {
		out.Data[i] = row.ReportSummary
		out.Data[i].FollowURL = string(row.FollowURL)
		out.Data[i].ReaderState = string(row.ReaderState)
	}
	return out, nil
}

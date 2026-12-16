// Package bugkit serves a bug-report endpoint for a web app: it reads the
// browser's multipart report, applies the field caps and a per-reporter rate
// limit, and hands the report to a Sink, which files it somewhere else.
package bugkit

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

// Reporter is who filed the report. The app's Who callback fills it from its
// own session; the form never does.
type Reporter struct {
	ID, Name, Email string
}

// BugKinds lists the values a report's kind may take. A report without a kind
// is a bug.
var BugKinds = []string{"bug", "feature"}

type Report struct {
	Kind, Summary, Description, Impact, Area string
	Diagnostics                              json.RawMessage
	Version, Viewport, RequestID, UserAgent  string
	Screenshot                               []byte
}

type Result struct {
	ID        string `json:"id"`
	Number    int    `json:"number"`
	FollowURL string `json:"follow_url,omitempty"`
}

type Sink interface {
	Submit(ctx context.Context, who Reporter, r Report) (Result, error)
}

// SinkError is a sink's refusal by status. It never carries a response body
// or a credential.
type SinkError struct {
	Status     int
	RetryAfter time.Duration
}

func (e *SinkError) Error() string { return fmt.Sprintf("bugkit: intake answered %d", e.Status) }

type Limits struct {
	Summary, Description, Area, Version, Viewport, RequestID, UserAgent int
	Diagnostics, Screenshot                                             int64
}

// DefaultLimits returns the caps for a report: the text fields in characters
// (runes), diagnostics and the screenshot in bytes.
func DefaultLimits() Limits {
	return Limits{
		Summary:     200,
		Description: 5000,
		Area:        512,
		Version:     128,
		Viewport:    64,
		RequestID:   128,
		UserAgent:   256,
		Diagnostics: 32768,
		Screenshot:  5242880,
	}
}

type Config struct {
	Sink    Sink
	Who     func(*http.Request) (Reporter, bool)
	Limiter *RateLimiter
	Limits  Limits
	Logger  *slog.Logger
}

// ListPageSize is the page size the intake client asks for.
const ListPageSize = 20

// ReportSummary is one report in the intake's list.
type ReportSummary struct {
	Number         int       `json:"number"`
	Title          string    `json:"title"`
	Status         string    `json:"status"`
	StatusCategory string    `json:"status_category"`
	ReporterName   *string   `json:"reporter_name"`
	ReportedAt     time.Time `json:"reported_at"`
	UpdatedAt      time.Time `json:"updated_at"`
	FollowURL      string    `json:"follow_url,omitempty"`
	// ReaderState is where the reader named to ListFor stands on the report: "following", "can_join", "waiting" or "no_access". Empty when no reader was named.
	ReaderState string `json:"reader_state,omitempty"`
}

// PageMeta describes where a page sits in the list.
type PageMeta struct {
	Page       int `json:"page"`
	PerPage    int `json:"per_page"`
	Total      int `json:"total"`
	TotalPages int `json:"total_pages"`
}

// ReportPage is one page of the intake's list.
type ReportPage struct {
	Data      []ReportSummary `json:"data"`
	Meta      PageMeta        `json:"meta"`
	JoinState string          `json:"join_state,omitempty"`
}

// Lister lists the reports filed through the intake, one page at a time.
type Lister interface {
	List(ctx context.Context, page int) (ReportPage, error)
}

// ReaderLister lists the reports as Lister does, for one reader: each row may
// carry that reader's ReaderState. The reader comes from ListConfig.Who.
type ReaderLister interface {
	ListFor(ctx context.Context, page int, reader Reporter) (ReportPage, error)
}

// ListConfig configures ListHandler. A nil Who answers 401 to every request,
// and a nil Lister answers 503. Logger defaults to slog.Default().
// A Lister that is also a ReaderLister is asked for the signed-in reader.
type ListConfig struct {
	Lister Lister
	Who    func(*http.Request) (Reporter, bool)
	Logger *slog.Logger
}

// Joiner asks the intake to mail the reader a link to join. A nil error means
// the intake took the request.
type Joiner interface {
	Join(ctx context.Context, reader Reporter) error
}

// JoinConfig configures JoinHandler. A nil Who answers 401 to every request,
// and a nil Joiner answers 503. Logger defaults to slog.Default().
type JoinConfig struct {
	Joiner Joiner
	Who    func(*http.Request) (Reporter, bool)
	Logger *slog.Logger
}

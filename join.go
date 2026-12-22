package bugkit

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
)

// JoinHandler serves the signed-in reader's request for a link to join: POST
// answers 202 when the intake took it. The checks run in this order: identity,
// the Joiner and the reader's address, then the intake. The Joiner gets the
// whole Reporter, name included. The address and the name are never logged and
// never sent back.
func JoinHandler(cfg JoinConfig) http.Handler {
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	log := cfg.Logger

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cfg.Who == nil {
			writeProblem(w, r, log, http.StatusUnauthorized, signedOutDetail)
			return
		}
		reporter, ok := cfg.Who(r)
		if !ok {
			writeProblem(w, r, log, http.StatusUnauthorized, signedOutDetail)
			return
		}
		if cfg.Joiner == nil || reporter.Email == "" {
			writeProblem(w, r, log, http.StatusServiceUnavailable, unavailableDetail)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), submitTimeout)
		defer cancel()

		err := cfg.Joiner.Join(ctx, reporter)
		if err == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		var se *SinkError
		if errors.As(err, &se) {
			log.Error("bugkit: join request failed", "error", se.Error(), "status", se.Status)
			switch se.Status {
			case http.StatusTooManyRequests:
				n := sinkRetrySeconds(se.RetryAfter)
				w.Header().Set("Retry-After", strconv.Itoa(n))
				writeProblem(w, r, log, http.StatusTooManyRequests,
					fmt.Sprintf("Too many join requests. Try again in %d seconds.", n))
				return
			case http.StatusUnauthorized, http.StatusForbidden:
				writeProblem(w, r, log, http.StatusServiceUnavailable, unavailableDetail)
				return
			}
		} else {
			log.Error("bugkit: join request failed", "error", err.Error())
		}
		writeProblem(w, r, log, http.StatusBadGateway, "The link could not be sent.")
	})
}

package weather

import (
	"context"
	"net/http"
	"testing"
	"time"
)

// panicProvider stands for a parser bug reached by some upstream answer.
type panicProvider struct{}

func (panicProvider) gather(context.Context, time.Time) Inputs { panic("parser bug") }

// A build that panics must not take the process down: the endpoint answers
// "unavailable" within the budget and keeps answering.
func TestFaultBuildPanicIsRecovered(t *testing.T) {
	s := newService(panicProvider{}, "live")
	r := router(s)
	for i := 0; i < 3; i++ {
		start := time.Now()
		w := get(r)
		if took := time.Since(start); took > answerBudget+500*time.Millisecond {
			t.Fatalf("answer %d took %v", i, took)
		}
		if w.Code != http.StatusOK {
			t.Fatalf("answer %d: status %d", i, w.Code)
		}
		if snap := decodeSnap(t, w); snap.Status != "unavailable" {
			t.Fatalf("answer %d: status %q", i, snap.Status)
		}
	}
}

package weather

import (
	"context"
	"testing"
	"time"
)

// After a quiet spell (no visitors, so no rebuild) the first request gets the
// rebuild it starts, not the hour-old snapshot (blog-dev, Dec 31: 19:46 data
// served at 21:01, then kept by the page for its five-minute refresh).
func TestIdleSnapshotWaitsForTheRebuild(t *testing.T) {
	s, gp, clk := newGateService(t)
	r := router(s)
	get(r)
	waitIdle(t, s)
	clk.add(75 * time.Minute)
	gp.hold()
	defer gp.release()
	go func() {
		time.Sleep(30 * time.Millisecond)
		gp.release()
	}()
	snap := decodeSnap(t, get(r))
	if !snap.Now.Equal(clk.now()) {
		t.Fatalf("first request after a quiet spell got the snapshot of %s, want the rebuild at %s", snap.Now, clk.now())
	}
	if c := gp.calls.Load(); c != 2 {
		t.Fatalf("builds = %d, want 2", c)
	}
}

// Upstream hanging after a quiet spell: the old snapshot after idleBudget,
// never longer; the rebuild carries on for the next request.
func TestIdleHangingProviderAnswersOldSnapshotAfterBudget(t *testing.T) {
	s, gp, clk := newGateService(t)
	s.idle = 80 * time.Millisecond
	r := router(s)
	first := get(r)
	waitIdle(t, s)
	clk.add(idleAge)
	gp.hold()
	defer gp.release()
	start := time.Now()
	one := get(r)
	took := time.Since(start)
	if one.Body.String() != first.Body.String() {
		t.Fatal("did not get the old snapshot while the rebuild hangs")
	}
	if took < s.idle || took > s.idle+time.Second {
		t.Fatalf("answered after %s, want about %s", took, s.idle)
	}
	// a client that leaves while waiting gets nothing (the handler answers 503)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if b, _, _ := s.snapshot(ctx); b != nil {
		t.Fatal("a cancelled request got a body")
	}
	gp.release()
	waitIdle(t, s)
	if snap := decodeSnap(t, get(r)); !snap.Now.Equal(clk.now()) {
		t.Fatalf("after the rebuild the snapshot time is %s, want %s", snap.Now, clk.now())
	}
}

// Just under idleAge the answer stays immediate (stale-while-revalidate).
func TestIdleYoungerSnapshotAnswersAtOnce(t *testing.T) {
	s, gp, clk := newGateService(t)
	r := router(s)
	first := get(r)
	waitIdle(t, s)
	clk.add(idleAge - time.Second)
	gp.hold()
	defer gp.release()
	start := time.Now()
	if get(r).Body.String() != first.Body.String() {
		t.Fatal("did not get the snapshot in memory")
	}
	if d := time.Since(start); d > 50*time.Millisecond {
		t.Fatalf("took %s with a snapshot younger than idleAge", d)
	}
}

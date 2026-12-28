package main

import (
	"io"
	"net/http"
	"testing"
	"time"
)

type offline struct{}

func (offline) RoundTrip(*http.Request) (*http.Response, error) { return nil, io.ErrUnexpectedEOF }

func TestRun(t *testing.T) {
	c := &http.Client{Transport: offline{}}
	for _, tc := range []struct {
		args []string
		want int
	}{
		{[]string{"-nope"}, 2},
		{nil, 2},
		{[]string{"-fetch", t.TempDir()}, 1},
		{[]string{"-src", t.TempDir()}, 1},
	} {
		if got := run(tc.args, io.Discard, io.Discard, c, time.Unix(0, 0)); got != tc.want {
			t.Errorf("run(%q) = %d, want %d", tc.args, got, tc.want)
		}
	}
}

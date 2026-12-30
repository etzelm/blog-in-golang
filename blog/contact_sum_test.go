package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/etzelm/blog-in-golang/src/handlers"
	"github.com/etzelm/blog-in-golang/src/view"
	"github.com/gin-gonic/gin"
)

// A visitor may have the form open while its sum changes. The answer to the
// sum on their page still counts, until the sum changes once more. The name is
// refused later than the sum, so nothing here reaches the database.
func TestContactSumThatChangedWhileThePageWasOpen(t *testing.T) {
	one, two := RandomOne, RandomTwo
	defer func() { RandomOne, RandomTwo = one, two; handlers.PreviousSum.Store(0) }()
	handlers.PreviousSum.Store(0)
	r := gin.New()
	r.SetFuncMap(view.Funcs())
	r.LoadHTMLGlob("templates/*")
	r.POST("/contact", handlers.ContactResponse(&RandomOne, &RandomTwo))
	accepted := func(answer int) bool {
		t.Helper()
		form := url.Values{"name": {"<refused>"}, "email": {"a@example.com"}, "message": {"m"}, "robot": {"1"}, "number": {strconv.Itoa(answer)}}
		req := httptest.NewRequest(http.MethodPost, "/contact", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		robot, name := strings.Contains(w.Body.String(), "be a robot please"), strings.Contains(w.Body.String(), "Name can have")
		if robot == name {
			t.Fatalf("answer %d: %d %s", answer, w.Code, w.Body.String())
		}
		return name
	}

	// sums run from 2 to 18: 40 can't come up again by chance
	RandomOne, RandomTwo = 20, 20
	if !accepted(40) || accepted(39) || accepted(0) {
		t.Fatal("before the first change only the sum itself counts")
	}
	changeRobotCheck()
	if !accepted(RandomOne+RandomTwo) || !accepted(40) {
		t.Error("after a change the new sum and the one before must count")
	}
	if accepted(39) || accepted(0) {
		t.Error("a wrong answer was taken")
	}
	changeRobotCheck()
	if accepted(40) {
		t.Error("a sum two changes old still counts")
	}
}

package main

import (
	"io"
	"net/http"
	"time"
)

func pull(*http.Client, string, time.Duration, io.Writer, io.Writer) {}

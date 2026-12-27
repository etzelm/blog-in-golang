// Command terrain-demo serves the terrain renderer on a bare page for style
// studies. Dev only; it is not part of the blog binary or image.
//
//	go run ./dev/cmd/terrain-demo -addr 127.0.0.1:8140
//	open http://127.0.0.1:8140/?style=ridge&theme=dark
package main

import (
	"flag"
	"fmt"
	"net/http"
	"os"
)

func handler(public, page string) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/public/", http.StripPrefix("/public/", http.FileServer(http.Dir(public))))
	mux.Handle("/", http.FileServer(http.Dir(page)))
	return mux
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8140", "listen address")
	public := flag.String("public", "public", "blog/public directory")
	page := flag.String("page", "dev/terrain-demo", "demo page directory")
	flag.Parse()
	fmt.Println("terrain demo on http://" + *addr)
	if err := http.ListenAndServe(*addr, handler(*public, *page)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

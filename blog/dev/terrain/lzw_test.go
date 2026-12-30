package terrain

import (
	"bytes"
	"strings"
	"testing"
)

func xorshiftBytes(n int, seed uint32, mask byte) []byte {
	out := make([]byte, n)
	for i := range out {
		seed ^= seed << 13
		seed ^= seed >> 17
		seed ^= seed << 5
		out[i] = byte(seed) & mask
	}
	return out
}

func TestLZWRoundTrip(t *testing.T) {
	cases := map[string][]byte{
		"single":     {7},
		"repeat":     bytes.Repeat([]byte("ab"), 50),
		"zeros":      make([]byte, 20000),           // exercises the code == next case
		"random":     xorshiftBytes(40000, 1, 0xff), // grows past 511, 1023, 2047 and refills after clear
		"lowEntropy": xorshiftBytes(60000, 7, 0x03),
	}
	for name, in := range cases {
		t.Run(name, func(t *testing.T) {
			got, err := lzwDecode(lzwEncode(in), len(in))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got, in) {
				t.Fatalf("round trip mismatch (got %d bytes, want %d)", len(got), len(in))
			}
		})
	}
}

func TestLZWWidthGrowth(t *testing.T) {
	// Random data creates one table entry per two input bytes or so, so this
	// input must pass the 9 to 10, 10 to 11 and 11 to 12 bit switches.
	in := xorshiftBytes(12000, 99, 0xff)
	enc := lzwEncode(in)
	got, err := lzwDecode(enc, len(in))
	if err != nil || !bytes.Equal(got, in) {
		t.Fatalf("decode failed: %v", err)
	}
	if len(enc) <= len(in) { // 12 bit codes on random data expand it
		t.Fatalf("expected expansion, encoded %d for %d", len(enc), len(in))
	}
}

func TestLZWErrors(t *testing.T) {
	mk := func(codes ...[2]int) []byte {
		var w bitWriter
		for _, c := range codes {
			w.put(c[0], uint(c[1]))
		}
		return w.flush()
	}
	good := lzwEncode(xorshiftBytes(500, 3, 0xff))
	tests := []struct {
		name string
		in   []byte
		want string
	}{
		{"truncated", good[:len(good)/2], "truncated"},
		{"badFirst", mk([2]int{256, 9}, [2]int{300, 9}), "bad first code"},
		{"beyondTable", mk([2]int{256, 9}, [2]int{65, 9}, [2]int{400, 9}), "beyond table"},
		{"empty", nil, "truncated"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := lzwDecode(tc.in, 500)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want error containing %q", err, tc.want)
			}
		})
	}
	// An early EOI returns a short result without error; decompress reports it.
	short := mk([2]int{256, 9}, [2]int{65, 9}, [2]int{257, 9})
	if out, err := lzwDecode(short, 10); err != nil || len(out) != 1 {
		t.Fatalf("early EOI: %v %v", out, err)
	}
	if _, err := decompress(5, short, 10); err == nil {
		t.Fatal("decompress accepted short LZW output")
	}
}

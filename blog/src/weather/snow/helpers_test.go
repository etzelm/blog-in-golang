package snow

import "fmt"

func cutTest(b []byte, off, n int64) ([]byte, error) {
	if off < 0 || off >= int64(len(b)) {
		return nil, fmt.Errorf("range at %d past end %d", off, len(b))
	}
	return b[off:min(off+n, int64(len(b)))], nil
}

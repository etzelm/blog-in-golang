"""Makes the HDF5 fixtures of this package with h5py.

  python3 make_fixtures.py OUT_DIR              the synthetic files
  python3 make_fixtures.py OUT_DIR real.nc.gz FILE RANGES
                                                also an extract of a real file

An extract is the original NOAA file with every byte set to zero that the test
does not read. RANGES is a text file with one "offset length" line per read the
package made (with 512 byte blocks). Offsets in the file stay as they were.
All fixtures are gzipped.
"""
import gzip
import os
import sys

import h5py
import numpy as np

out = sys.argv[1]


def grid(rows, cols, dtype):
    r, c = np.mgrid[0:rows, 0:cols]
    return ((r * 1031 + c * 257) % 65536).astype("u2").astype(dtype)


def fill_file(f, many):
    """The layouts of an ABI L2 file, small."""
    d = f.create_dataset("CMI", data=grid(50, 70, "i2"), chunks=(20, 30), compression="gzip",
                         shuffle=True, fillvalue=np.int16(-1))
    d.attrs["_Unsigned"] = np.bytes_("true")
    d.attrs["_FillValue"] = np.array([-1], "i2")
    d.attrs["scale_factor"] = np.array([0.25], "f4")
    d.attrs["add_offset"] = np.float32(-3)
    d.attrs["valid_range"] = np.array([0, 100], "i2")
    d.attrs["big"] = np.array(-7, ">i4")
    d.attrs["long_name"] = np.bytes_("test")
    d.attrs["vlen"] = "variable length"
    d.attrs["count"] = np.uint64(12)
    d.attrs["wide"] = np.float64(1.5)

    d = f.create_dataset("DQF", (30, 40), "u1", chunks=(10, 10), compression="gzip", shuffle=True, fillvalue=255)
    d[0:10, 0:20] = grid(10, 20, "u1")  # the other chunks are never written
    f.create_dataset("COD", data=grid(12, 15, "u2"), chunks=(5, 6), fletcher32=True, compression="gzip")
    f.create_dataset("SUM", data=grid(9, 9, "u1"), chunks=(9, 9), fletcher32=True)
    f.create_dataset("wide", data=grid(24, 24, "u1"), chunks=(2, 3))  # 96 chunks: two index levels
    f.create_dataset("line", data=np.arange(100, dtype="<i4") - 50, chunks=(32,))
    f.create_dataset("plain", data=grid(20, 30, ">i2"))
    f.create_dataset("t", data=np.float64(830000000.25))
    f.create_dataset("time_bounds", data=np.array([1.5, 2.5], ">f8"))
    f.create_dataset("half", data=np.array([0.5], "<f4"))
    f.create_dataset("unset", (2,), "<f4", fillvalue=-999)
    f.create_dataset("cube", data=np.zeros((2, 2, 2), "u1"))
    f.create_dataset("text", data=np.bytes_("abc"))
    f.create_group("group")
    f["soft"] = h5py.SoftLink("/t")
    pl = h5py.h5p.create(h5py.h5p.DATASET_CREATE)
    pl.set_layout(h5py.h5d.COMPACT)
    c = h5py.h5d.create(f.id, b"compact", h5py.h5t.STD_I64LE, h5py.h5s.create_simple((2, 3)), pl)
    c.write(h5py.h5s.ALL, h5py.h5s.ALL, np.arange(6, dtype="i8").reshape(2, 3) - 3)
    for i in range(many):
        f["alias_of_the_time_%03d" % i] = f["t"]


with h5py.File(os.path.join(out, "v2.h5"), "w", libver=("v108", "v108"), track_order=True) as f:
    fill_file(f, 60)
with h5py.File(os.path.join(out, "v0.h5"), "w", libver=("earliest", "v108")) as f:
    fill_file(f, 0)
with h5py.File(os.path.join(out, "v3.h5"), "w", libver="latest") as f:  # few links, new chunk index
    f.create_dataset("t", data=np.float64(7))
    f.create_dataset("plain", data=grid(4, 5, "u2"))
    f.create_dataset("chunked", data=grid(4, 5, "u2"), chunks=(2, 2))
    f["soft"] = h5py.SoftLink("/t")


for name in ("v0", "v2", "v3"):
    path = os.path.join(out, name + ".h5")
    with open(path, "rb") as src, open(path + ".gz", "wb") as dst:
        dst.write(gzip.compress(src.read(), 9, mtime=0))
    os.remove(path)

if len(sys.argv) == 5:
    src = open(sys.argv[3], "rb").read()
    dst = bytearray(len(src))
    for line in open(sys.argv[4]):
        off, n = map(int, line.split())
        dst[off:off + n] = src[off:off + n]
    with open(os.path.join(out, sys.argv[2]), "wb") as g:
        g.write(gzip.compress(bytes(dst), 9, mtime=0))

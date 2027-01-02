# Article picture copies

AVIF and WebP copies of the PNGs in the text of the articles
(`https://files.mitchelletzel.com/posts/<DIR>/<name>[-<width>].png`). The PNGs stay
where they are, as the fallback. This folder has the same layout as the bucket:
a release uploads it to `s3://blog-in-golang/posts/` (studio-workflow.yml, "Publish
article picture copies"), next to the PNGs.

- `<name>-<width>.avif` and `.webp` for widths 500, 750, 1000, 1500 and 2000, up to
  the largest PNG (and that width itself: 600, 800, 940 for the SRE pictures).
- `../../data/pictures.json` lists each picture with its full size and its widths.
  `src/view/pictures.go` gives every listed picture its width and height, and puts
  it in a `<picture>` with the two sources once all of its copies answer on the
  files host. Before a release uploads them, pages keep the PNG.

How they were made: each width from the PNG of that width when there is one (what
the page showed), else resized with Lanczos from the next larger PNG. For each file
and format the smallest encoding was kept that still matches the PNG: mean SSIM on
luma at least 0.993, the worst 16x16 tile at least 0.97 and chroma at least 0.99,
pictures with transparency checked on white and on black. AVIF (libaom, effort 6)
tried 4:4:4 and 4:2:0 and lossless; WebP (effort 6) tried lossy with sharp YUV,
near lossless and lossless. Qualities came out between 32 and 90 (AVIF) and 32 and
100 (WebP). `TestArticlePictureCopies` checks the files, the list and the sizes.

A copy is cached for a year under its name: to change a picture, give it a new name.

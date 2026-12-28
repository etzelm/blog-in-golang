# Post pictures

WebP copies of the pictures at `https://files.mitchelletzel.com/posts/`, which stay
where they are. `src/view` swaps one in when every width of it is here, and leaves
the stored picture alone when not.

- `NAME-cover-800.webp`, `-1000`, `-1200`: from `NAME-cover-1200.png`
- `NAME-article-750.webp`, `-960`: from `NAME-article-1000.png`, which is what
  phones showed before; `-1200`, `-1600`, `-2000`: from `NAME-article-2000.png`

Resized with Lanczos, WebP quality 86. The sizes a page may use are checked by
`TestPostPicturesStayLight`.

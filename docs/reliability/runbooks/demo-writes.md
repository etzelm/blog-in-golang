# Refused writes on the home demo (BlogDemoWritesRefused)

## Symptom

More than 20 listing writes (`POST /listings/add`) or photo uploads
(`POST /upload/image`) were refused in 15 minutes. The server refuses a write
when the Google sign-in token is missing or wrong (401), the listing belongs to
someone else (403), the photo is too large (413) or is not an image (415), or
one person or address sent too many (429). Refused writes change nothing, so
this is a warning, not damage.

Conventions as in [panics.md](panics.md).

## First checks

1. Which answer and which route: `sum by (route, status) (increase(blog_http_requests_total{route=~"/listings/add|/upload/image",status=~"4.."}[1h]))`.
2. Who: the access log has the client address for each request.

       docker logs --since 1h blog-in-golang-master 2>&1 | grep -E '"route":"/(listings/add|upload/image)"' | grep -v '"status":200' | tail -20

   `sign-in refused:` lines give the reason (the token itself is never logged).
3. Many 503s instead: `GOOGLE_CLIENT_ID` is empty in the container (it comes
   from the `GAPI` build argument). Writes are then refused for everyone.

## Mitigation

- One address, many 401 or 429: nothing to do; the limits (60 listing writes
  and 30 uploads per hour, per person and per address) already hold it.
- Persistent: block the address at the edge, or lower the limits in
  `blog/src/handlers/rate_limit.go`.
- Legitimate visitors refused: check that the token's audience is the
  client ID in `GAPI`.

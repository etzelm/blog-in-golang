// The merged pull request count the test server shows (PR_COUNT in
// playwright.config.js), so no test asks GitHub.
export const PULL_COUNT = 1184;
const SHOWN = "1,184";

// The résumé text as the site prints it: the hand-written "over 170" gives way
// to the count (blog/src/pulls).
export const withPullCount = (text) =>
  text.replace(/\bover \d+ (merged pull requests since September 2026)/i, `${SHOWN} $1`);

// Prints each failing test's error the moment it ends. The list reporter only
// prints error details after the whole run, so a run that stalls and is cut off
// would otherwise show which tests failed but never why.
// A test that passes only on its retry gets a warning on the pull request.
export default class FailuresNow {
  onTestEnd(test, result) {
    const where = `${test.location.file.replace(/^.*\/e2e\//, "e2e/")}:${test.location.line}`;
    const name = `[${test.parent.project()?.name}] ${test.titlePath().slice(2).join(" > ")}`;
    if (result.status === "passed" && result.retry > 0) {
      console.log(`::warning title=Flaky e2e test::${name} (${where}) failed, then passed on retry ${result.retry}`);
      return;
    }
    if (result.status === "passed" || result.status === "skipped" || result.status === test.expectedStatus) return;
    const tries = test.retries > 0 ? `, try ${result.retry + 1} of ${test.retries + 1}` : "";
    const lines = [`\n--- ${result.status.toUpperCase()} ${name} (${where}, ${result.duration} ms${tries})`];
    for (const e of result.errors) lines.push((e.message || e.value || "").split("\n").slice(0, 12).join("\n"));
    console.log(lines.join("\n") + "\n");
  }

  printsToStdio() {
    return false;
  }
}

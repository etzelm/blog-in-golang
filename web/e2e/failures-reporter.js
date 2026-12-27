// Prints each failing test's error the moment it ends. The list reporter only
// prints error details after the whole run, so a run that stalls and is cut off
// would otherwise show which tests failed but never why.
export default class FailuresNow {
  onTestEnd(test, result) {
    if (result.status === "passed" || result.status === "skipped" || result.status === test.expectedStatus) return;
    const where = `${test.location.file.replace(/^.*\/e2e\//, "e2e/")}:${test.location.line}`;
    const lines = [`\n--- ${result.status.toUpperCase()} [${test.parent.project()?.name}] ${test.titlePath().slice(2).join(" > ")} (${where}, ${result.duration} ms)`];
    for (const e of result.errors) lines.push((e.message || e.value || "").split("\n").slice(0, 12).join("\n"));
    console.log(lines.join("\n") + "\n");
  }

  printsToStdio() {
    return false;
  }
}

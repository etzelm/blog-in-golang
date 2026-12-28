# Pass limits for the redesign on develop

Written before the validation runs. Candidate: develop at 3210826.
Limits are not changed after a result is seen. If one turns out to be wrong,
the change, its reason and its time go under "Amendments", and the result is
reported against both.

Known when this was written, from the work on Dec 28: with draw calls counted
instead of run, the page used about 0% processor at rest at 1440x900, and its
JavaScript heap was 17 to 19 MB after a clean-up. No Lighthouse score, paint
time, page weight, tablet or Safari result for the live scene was known.

M = must pass to ship. I = informative, reported but does not decide.

## Page types

| Name | Address | Why it is its own type |
| --- | --- | --- |
| home | / | résumé with the 3D scene |
| posts | /posts | list |
| category | /category/<first category> | list, filtered |
| article | /article/<newest> | long text with pictures and code |
| contact | /contact | form |
| not found | /no-such-page | error page (Lighthouse cannot score a 404: checked by browser tests only) |
| realtor | /realtor/ | separate React app, not part of the redesign: I |

## 1. Speed, lab (five Lighthouse runs, median)

| Id | Check | Limit | |
| --- | --- | --- | --- |
| L1 | Lighthouse Performance, each page type, mobile and desktop | 90 or more | M |
| L2 | Accessibility, same | 90 or more | M |
| L3 | Best Practices, same | 90 or more | M |
| L4 | SEO, same | 90 or more | M |
| L5 | Largest Contentful Paint | 2.5 s or less | M |
| L6 | Cumulative Layout Shift | 0.1 or less | M |
| L7 | Total Blocking Time (the lab's stand-in for input delay) | 200 ms or less | I |

Lighthouse's own mobile and desktop throttling. A median outside the limit is a
miss, even by a point. The cause of every miss is named from a trace.

## 2. Speed, in use

| Id | Check | Limit | |
| --- | --- | --- | --- |
| U1 | Interaction to Next Paint, worst of a scripted visit (menu, theme, search, scene buttons, a link), on each page type: slowest interaction, middle value of five visits | 200 ms or less | M |
| U2 | Layout shift over the whole scripted visit, scroll to the foot included | 0.1 or less | M |
| U3 | Live scene while scrolling and moving the pointer, on a real device: middle frame | 33 ms or less | M for every device class that gets the live scene |
| U4 | Same, slowest 5% of frames | 50 ms or less | I |
| U5 | Long main-thread tasks in the first 30 s, longest one, on a real device | 200 ms or less | I |

## 3. Weight (compressed bytes on the wire, empty cache, until 30 s after load)

| Id | Check | Limit | |
| --- | --- | --- | --- |
| W1 | home on a phone | 1,600 KiB or less (Lighthouse's own advice for a payload) | M |
| W2 | home on a tablet or desktop, at the highest quality | 2,667 KiB or less (where Lighthouse starts taking points off) | M |
| W3 | posts, category, article, contact | 1,000 KiB or less | M |
| W4 | JavaScript on any page of the redesign | 170 KiB or less | M |
| W5 | What is needed before the largest paint, home | 500 KiB or less | I |

## 4. Memory

| Id | Check | Limit | |
| --- | --- | --- | --- |
| R1 | JavaScript heap, home, 30 s after load and after a clean-up | 50 MB phone, 100 MB others | M |
| R2 | Growth of that heap after ten rounds of scrolling to the foot and back, and after ten visits home and away | 10% or less, or under 5 MB | M |
| R3 | Whole page in Safari's Memory timeline on the iPhone and the iPad (JavaScript, images, layers, page), highest value | 500 MB or less, and no reload by the system | M |
| R4 | Graphics memory of the tab in Chrome's task manager on the Mac | 1 GB or less | I |

## 5. Processor at rest (nothing touched, from 30 s to 60 s after load)

| Id | Check | Limit | |
| --- | --- | --- | --- |
| P1 | home, main thread | 2% of one core or less | M |
| P2 | home, all processes of the tab together, on the Mac | 10% of one core or less | M |
| P3 | other pages, main thread | 1% or less | M |
| P4 | home in a hidden tab | no frame drawn | M |
| P5 | home on the iPhone and the iPad, Safari's CPU timeline | 10% on average or less | M |

## 6. Screens and browsers

| Id | Check | Limit | |
| --- | --- | --- | --- |
| B1 | Every page type at phone, tablet portrait, tablet landscape and desktop size in Chromium, WebKit and Firefox: loads, no script error, no sideways scrolling, menu and actions can be used, nothing covered | no failure | M |
| B2 | Automatic accessibility scan (axe), same grid, both themes | no serious or critical finding | M |
| B3 | Live scene starts and stays live in Safari on a real iPhone, iPad and Mac, or the stills show where it should not run | as stated | M |

Which devices get still pictures. A device class gets the stills if any of these
holds on real hardware at the quality the page chooses by itself: U3 missed; R3
missed; P5 missed; or L5 or U1 missed with the live scene and met with the
stills. Otherwise it keeps the live scene. A class nobody measured keeps what it
has now and is reported as unmeasured.

## 7. Pipeline

| Id | Check | Limit | |
| --- | --- | --- | --- |
| G1 | Every check that master's pipeline runs also runs on develop's, or its absence is explained | none missing | M |
| G2 | A pull request is merged only at the exact commit whose checks passed | proven by a test | M |
| G3 | A merge is blocked when a limit above that can run without a device is missed | proven for each gate by a change that fails it | M |
| G4 | A red code scan or an unfinished one blocks the merge | proven by a test | M |
| G5 | Dependabot's pull requests still merge by themselves when everything is green | proven by a test, seen on the next one | M |
| G6 | Tablet sizes run in the browser tests | portrait and landscape | M |
| G7 | The newest develop run is green, deploy included | green | M |

## 8. Rollback, on dev only

| Id | Check | Limit | |
| --- | --- | --- | --- |
| K1 | `rollback.sh studio-dev <dev- tag>` brings the older image up healthy, checked by its version | works | M |
| K2 | Time from the command to healthy | 2 minutes or less (the script's own wait) | M |
| K3 | dev ends on the newest image again, healthy | yes | M |

## 9. The review

| Id | Check | Limit | |
| --- | --- | --- | --- |
| V1 | A separate reviewer gets this file, the code and the raw files, not my conclusions, and tries to disprove the results | no finding left open that would change a must from pass to miss | M |

## Verdict

Ship when every M passes. Hold when an M is missed at the deadline and no fix is
merged. An M that could not be measured is listed as unmeasured, never as a
pass, and the verdict says what it could hide. What is on master today is
measured the same way where it can be, for comparison only.

## Amendments

None.

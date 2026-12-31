# Faults a visitor could notice that are not fixed

Seen on Dec 30, 2026. Worst first. Hours are UTC, as in the file names of the replayed weather (Bend is 8 hours behind in winter, 7 in summer).
"Seen again" means seen on the new clouds and trees (branch fix/glance-fifth-look at 12fa63f5, which holds develop 9aef7015). "Old build" means seen before the last clouds and trees went in and not looked at since: check that it is still there before fixing it.
All pictures came from a software graphics card. Causes are ideas, not proven, unless it says so. The scene's code is in blog/public/js/terrain/.

## Clouds and weather
1. **White or grey blanks at two stops, no ground and no peak.** Seen again. 2026-11-30 21:15 at the gap before "AI & Open Source" (whole view white, a flat slit of blue in it) and beside the McKinsey job (white haze). 2026-01-23 14:15 (freezing fog before dawn) at the gap before "Relevant Work History" (even dark grey) and the one before "AI & Open Source" (cloud top only). Idea: `keepSight` in clouds.js accepts a camera spot because a ray or summit counts as seen, while the drawn haze and fog on top of the volumes hide it. Its `landIn` looks only at the cloud layers.
2. **Clouds shaped like a curtain or a shell.** Seen again. 2026-11-30 21:15, opening view: a white sheet falls from the top of the window to the ground. 2026-05-25 08:55 (night): one huge folded drape over the western sky. Idea: the satellite grid gives one top and one base per 2 km cell, so a steep change between cells is drawn as a wall.
3. **The panel says clear under a sky full of cloud.** Seen again. 2026-05-25 08:55 "clear" and 2026-11-30 21:15 "mostly clear", both with large clouds in the view. Cause, partly checked: `skyWord` and `deniedBy` in wx.js use the average of the area's cover and the cover right over Bend, not what the cloud volumes show in the direction of the camera.
4. **Names or dots over cloud where the summit can't be seen.** Seen again, much rarer than before. 2026-11-30 21:15, opening view (Mount Bachelor, Tumalo Mountain) and the gaps before "My Education" and "About". Idea: `hides` in cloudfeed.js calls a summit hidden only when less than a tenth of the sight is left. A limit of 0.3 is worth trying.
5. **Rain close by still shows as vertical stripes.** Seen again. 2026-06-08 23:35, low phone window held sideways, gap before "AI & Open Source". The ground below it was a dark smear there too, possibly because its pictures had not loaded yet.
6. **The panel gives a reading from an hour or more ago beside a running clock.** Old build. 2026-02-19 15:55. Happens when the airport's last report is old. A small "at 6:35 AM" is shown, but it is easy to miss.

## Ground, trees and lakes
7. **Trees look like dark cones in rows on snow.** Seen again. 2026-12-22 00:15, gap before "Relevant Work History"; 2026-05-25 08:55, beside the McKinsey job. Idea: one tree shape and even spacing close to the camera.
8. **Lakes are flat patches with jagged, straight edges.** Seen again. 2026-11-30 21:15, gap before "Skills"; 2026-05-25 08:55, McKinsey job (black). The black colour is probably my set-up (no lake temperature in the replayed data). The edges are the site's.
9. **Nearly black, empty ground at the gap before "Writing & projects".** Seen again. 2026-11-30 21:15, in the middle of the day. Idea: the camera looks straight down into cloud shadow with no sky in view.
10. **Bare plain with thick dark strips at "Writing & projects".** Old build. 2026-02-19 15:55, wide window, low cloud.
11. **Snow ends in blocky steps.** Old build. 2026-11-27 23:55 and 2026-01-08 01:15.
12. **Blurred slopes near the camera, and the live peaks are smoother than those in the opening picture.** Old build, 39 of 110 visits. Limit of the height and picture data at that distance.
13. **A beige veil with straight borders and a white strip under the sky in valley fog or haze.** Old build. 2026-08-04 13:55.

## Page and labels
14. **Upright phones: the intro card covers most of the mountains, and dots along the ridge have no names except South Sister.** Old build, 23 to 31 visits. Partly a choice: there is no room for more names.
15. **Night is so dark that ground and peaks can hardly be made out.** Seen again. 2026-05-25 08:55. True to life; a matter of taste.
16. **Buttons (Time machine, Pause) slide under the menu bar with their tops cut off while scrolling on a phone.** Seen again. 2026-06-08 23:35.
17. **Names crowd each other at the gap before "Skills".** Old build. The camera looks along the line of the peaks there.
18. **Place tags such as "Bend 3,625 ft" above a section whose picture shows something else.** Old build. They belong to the still picture, not to the live view.
19. **Wide empty space to the right of the jobs when motion is turned off.** Old build. 2026-10-22 17:55.
20. **Tiny text in the panel, and a button that says only "Auto" or "Low".** Old build. A visitor can't tell that it sets the picture quality.
21. **The moon is a lopsided egg.** Seen again. 2026-05-25 08:55. Probably the true phase (69% lit), drawn small.

## Not drawn at all, so nobody has looked
- Wildfires, northern lights, river flow, lake ice and temperature, valley inversions: no recorded data to replay.
- The photos from files.mitchelletzel.com (blocked from where this ran), Firefox with touch, real phones, a real graphics card.
- 71 of 1,071 pairs of conditions, because the past year has no such hour.
- From how much the two reviewers' lists overlap, 2 to 5 more kinds of faults are probably unseen. That is the least it can be.

## Checks to trust and not to trust
- Torn squares on mountains, ghost text in the menu bar and an empty Skills card in Safari's engine came from the test set-up, not from the site.
- The browser tests time out when the machine is busy. Run them one or two files at a time before believing a failure.

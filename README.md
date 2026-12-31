Public weather files and tools for a check of the home page's scene against real Bend weather. Not part of the site; never merge this branch.

- `remaining.md`: faults seen and not fixed, worst first, each with its weather hour.
- `replay/tools`: draws the page hour by hour (`README.md` there). The scripts expect to stand in /home/user/g; change that path for another machine.
- `replay/inputs`: the hours, the weather answers for each (`snaps-*.tgz`), the cloud grids, and `cases-*.json`, the visits to draw.
- `replay/lookers`: the two reviewers' lists and `score2.py`, which estimates how many faults are unseen.
- `raw`, `fetch.py`: the public files the inputs were made from.

# Overnight handoff

1. Public `main` has 36 verified first-parent merges through `81c68d0`. With an older cached HTML shell, the current runtime still completes the 885-sample starter ride and reports completion. The build has 287,269 bytes, 185 passing Node tests and two successful focused checks in each of the current-shell and mixed-release fixtures. [CI and deploy](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47722981965) · [Desktop telemetry](screenshots/force-sample-test.png) · [Mobile telemetry](screenshots/mobile-force-sample-test.png).
2. The spending candidate keeps first-day attendance at 75 guests and measures €835.97 revenue and €803.53 profit at the starter ticket price. Connected paths determine which snack stands and thrill rides contribute spending. The launch still pays €14.04 capacity within €14.21 energy. All 176 Node tests and 77 browser checks passed. [First day](screenshots/park.png) · [Mobile finances](screenshots/mobile-park-finances.png).
3. The airtime candidate awards a player-built ride with four moments, 2.962 s airtime and 0.076 kWh. Paid progress survives reload. The same preview shows measurements and preserves day, cash, the milestone and the existing save on Next day. [Goal](screenshots/airtime-goal-guide.png) · [Mobile preview](screenshots/mobile-airtime-preview.png).
4. The visitor-presence candidate advanced, processed, and projected 5,000 synthetic visitors in each of 720 production frames at 60.00 fps. Their positions changed across 44–45 density cells. P95 draw time was 0.50 ms with zero dropped frames or long tasks. Public trusted test clicks took a median of 423–434 ms in two seven-trial runs, with maxima of 964 and 1,109 ms.
5. The worktree-aware quality loop runs through 08:00 CET. Freeze large changes at 07:00 CET, verify public play and refresh the reference pack. At 00:16 CET the loop measured 5.03 GB including registered external worktrees, under the 50 GB limit.

All runtime work stays within this directory. Existing provider accounts only. No signup, no paid tokens/credits. DeepSeek excluded from new jobs. GitHub Pages workflow source is enabled.

## Working evidence

- The latest launch is live at the [public game](https://lucas-vdr-a11y.github.io/gravity-park/). Enter `?track=1snhbs` and run the test to reproduce 20.06 s, 21.0 m/s, −1.17/+2.55 G and 0.075 kWh.
- The four Command Code routes and both Devin standard routes passed real free-model probes. Three OpenCode Go routes passed, ten OpenCode routes hit quota and 31 failed eligibility. Flint 1.1 reached its 1,000-request cap and advertised a reset at 01:00 CET. Local evidence is in `.night/probe-opencode-current.jsonl` and `.night/probe-additional-models-live.json`.
- `.night/quality-loop.log`, `.night/state.json` and `.night/cycles.jsonl` record file fingerprints, test/build receipts and project bytes. At 23:31 CET the project tree used 2.67 GB by file size. The delegated worktrees used about 1.37 GB of allocated space separately.

## Previously verified (preserved)
- `main` clean at ~21:48 CET (other worktree `.night/publish`). First verified gameplay merge `c99701d` pushed; GitHub Actions CI+deploy succeeded: https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47699552047. Published site played via T3 browser: https://lucas-vdr-a11y.github.io/gravity-park/ — Run test complete 41.68 s; Park Open/Next day: 71 guests, EUR 791.65 rev, 0.17 energy, 30.63 maintenance, 760.85 profit; no console errors.
- Initial observed Pages visit (one load): FCP 628 ms, DOMContentLoaded 776 ms, load 780 ms (playability timing still to benchmark).
- Local verified evidence (earlier): 68 tests green (`node --test`), 17/17 browser regression checks on production dist (`localhost:5175`), 202023 uncompressed bytes, five exact reference PNGs reviewed by distinct vision-capable free model SWE-2.1.
- Provider probe (`.night/probe-opencode-current.jsonl`, gitignored): complete sweep 44 routes from CLI/catalog, 13 zero-price eligible, 3 Go passed, 10 baseline quota, 31 rejected (includes DeepSeek and missing Tidepool); no retries.
- Park balance deployed in `10a426e` (CI/deploy https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47700017850). 69 tests and 17 browser flows passed at that point. First operated day: 75 guests and €803.81 profit. Visual comparison passed on desktop and mobile.
- Four Command Code routes and both Devin standard routes passed the free-model probe. The OpenCode list exits with an error when catalog discovery fails.

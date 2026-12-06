# Overnight handoff

1. Public `main` is `0525f7d` in `.night/publish` at 22:40 CET. Ten verified merges of the target 50. The moving-visitor build is 223,442 bytes with 101 tests and 28 browser checks. [GitHub run](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47705172308).
2. Both curve directions, keyboard navigation, exact ticket prices and the adaptive G chart are deployed. The combined turn/launch test checked 4,300 tracks and 14,751,636 samples with zero invariant failures. Independent visual review approved the 320 px, 390 px and desktop charts. [Latest completed deployment at this checkpoint](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47704878833).
3. Keep shared-track settlement, safe park opening and physical circuit closure inside the existing editor. The separately tested station geometry now closes the 460 m circuit to within 4e-13 m and returns at 3 m/s. Editor integration and a paid test of the low-energy airtime challenge are pending.
4. The ordinary park-day flow now animates visitors after real browser clicks. The compact stress trial advanced and projected 5,000 visitors per frame and painted six occupied density cells at 60.00 fps, with draw p95 of 0.50 ms. Repeat with the wider connected layout before generalizing the result.
5. The quality loop runs until 08:00 CET. At 07:00 CET freeze work on large changes. Keep the green build public and capture current references. At 08:00 CET close the report with actual results and limits.

All runtime work stays within this directory. Existing provider accounts only. No signup, no paid tokens/credits. DeepSeek excluded from new jobs. GitHub Pages workflow source is enabled.

## Working evidence

- The latest launch is live at the [public game](https://lucas-vdr-a11y.github.io/gravity-park/). Enter `?track=1snhbs` and run the test to reproduce 20.06 s, 21.0 m/s, −1.17/+2.55 G and 0.075 kWh.
- The four Command Code routes and both Devin standard routes passed real free-model probes. Three OpenCode Go routes passed, ten OpenCode routes hit quota and 31 failed eligibility. Local evidence is in `.night/probe-opencode-current.jsonl` and `.night/probe-additional-models-live.json`.
- `.night/quality-loop.log`, `.night/state.json` and `.night/cycles.jsonl` record file fingerprints, test/build receipts and project bytes. At 22:38 CET the project tree used about 630 MB. Provider worktrees separately used about 625 MB of allocated disk, together comfortably within the 50 GB limit.

## Previously verified (preserved)
- `main` clean at ~21:48 CET (other worktree `.night/publish`). First verified gameplay merge `c99701d` pushed; GitHub Actions CI+deploy succeeded: https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47699552047. Published site played via T3 browser: https://lucas-vdr-a11y.github.io/gravity-park/ — Run test complete 41.68 s; Park Open/Next day: 71 guests, EUR 791.65 rev, 0.17 energy, 30.63 maintenance, 760.85 profit; no console errors.
- Initial observed Pages visit (one load): FCP 628 ms, DOMContentLoaded 776 ms, load 780 ms (playability timing still to benchmark).
- Local verified evidence (earlier): 68 tests green (`node --test`), 17/17 browser regression checks on production dist (`localhost:5175`), 202023 uncompressed bytes, five exact reference PNGs reviewed by distinct vision-capable free model SWE-2.1.
- Provider probe (`.night/probe-opencode-current.jsonl`, gitignored): complete sweep 44 routes from CLI/catalog, 13 zero-price eligible, 3 Go passed, 10 baseline quota, 31 rejected (includes DeepSeek and missing Tidepool); no retries.
- Park balance deployed in `10a426e` (CI/deploy https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47700017850). 69 tests and 17 browser flows passed at that point. First operated day: 75 guests and €803.81 profit. Visual comparison passed on desktop and mobile.
- Four Command Code routes and both Devin standard routes passed the free-model probe. The OpenCode list exits with an error when catalog discovery fails.

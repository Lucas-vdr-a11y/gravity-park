# Overnight handoff

1. Two gameplay merges are live on `main` (`10a426e`, 2/50) with green CI and deployment. Keep independent improvements queued up to 07:00 CET. Prioritize closure geometry, the three-airtime challenge, real guest throughput and load profiling.
2. Work on proven safe items from 07:00 until 08:00 CET, then finish the report. Count only actual merges that passed checks.
3. Next candidate is the left and right banked turns. Verify that the entire palette fits on desktop and remains reachable on mobile. Capture current images and obtain independent review.

All runtime work stays within this directory. Existing provider accounts only. No signup, no paid tokens/credits. DeepSeek excluded from new jobs. GitHub Pages workflow source is enabled.

## Live status · 21:55 CET

- `main` clean at ~21:48 CET (other worktree `.night/publish`). First verified gameplay merge `c99701d` already pushed. GitHub Actions CI+deploy succeeded: https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47699552047. Published site actually played via T3 browser: https://lucas-vdr-a11y.github.io/gravity-park/ — Run test complete 41.68 s; Park Open/Next day: 71 guests, EUR 791.65 rev, 0.17 energy, 30.63 maintenance, 760.85 profit; no console errors.
- Initial observed Pages visit (one load): FCP 628 ms, DOMContentLoaded 776 ms, load 780 ms (playability timing still to benchmark).
- Local verified evidence: 68 tests green (`node --test`), 17/17 browser regression checks on production dist (`localhost:5175`), 202023 uncompressed bytes, five exact reference PNGs reviewed by distinct vision-capable free model SWE-2.1.
- Provider probe (local log `.night/probe-opencode-current.jsonl`, gitignored): complete sweep 44 routes from CLI/catalog, 13 zero-price eligible, 3 Go passed, 10 baseline quota, 31 rejected (includes DeepSeek and missing Tidepool); no retries.
- Park balance deployed in `10a426e`. All 69 tests and 17 browser flows passed. The first operated day has 75 guests and €803.81 profit. The visual comparison passed on desktop and mobile.
- Four Command Code routes and both Devin standard routes passed the free-model probe. The OpenCode list exits with an error when catalog discovery fails.
- The quality loop runs until 08:00 CET. A permanent CLI test verifies the first changed path is logged intact. The in-game crowd prototype has passed at 71 moving guests. The 5,000-guest test needs a real-browser Park-mode measurement.

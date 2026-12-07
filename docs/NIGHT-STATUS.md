# Overnight handoff

1. Public `main` has 59 verified first-parent merges through `1e3c3de`. All 31 deployed files match the 851,168-byte artifact, including two prior runtimes. [CI and deploy](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47741325510).
2. The public phone restored an open day-3 park with 60 guests, €3,896.59 and the same save hash. The local release passed 48 focused checks for restoration, phone feedback, opening and preview safety. The latest combined local run before this confirmation passed 154 browser checks and 221 Node tests.
3. The deterministic physics run independently checked signed forces across 14,751,636 samples from 4,300 catalog routes, with 211 complete rides, 2,273 rollbacks, 1,816 stalls and no failed drafts. Two paid parks operated for 14 days each and their saves survived reload byte for byte. [Played parks](../README.md#compare-two-parks-over-14-days).
4. The finance build ran 5,000 synthetic visitors through all 720 production animation frames at 60.00 fps. Draw p95 was 0.90 ms, with zero dropped frames and long tasks. The seven-navigation startup measurements after module preloading still stand at worst trusted click times of 981.4 ms desktop and 917.7 ms at 390 px.
5. Finish the 31-group public browser run, then repeat the startup and visitor benchmarks on the current release. Freeze large changes at 07:00 CET and finish the live evidence by 08:00 CET. At 04:20 CET the worktree-aware loop measured 13.25 GB against the 50 GB limit.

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

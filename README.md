# Gravity Park

Gravity Park is a zero-dependency browser theme-park game: design a roller coaster, test its forces, then run a small park. It is plain HTML, CSS, and ES modules with Canvas 2D for the park view and telemetry. The interface is in English and uses SI units.

**Play (GitHub Pages):** <https://lucas-vdr-a11y.github.io/gravity-park/>

## Screenshots

![Build view: track editor, piece palette, and timeline](docs/screenshots/build.png)
![Test view: ride playback and G-force telemetry](docs/screenshots/test.png)
![Park view: isometric park with amenities and operations](docs/screenshots/park.png)

[Mobile building](docs/screenshots/mobile-pieces.png) · [Mobile force chart](docs/screenshots/mobile-test-plot.png) · [Help](docs/screenshots/mobile-help.png)

[Cleared draft](docs/screenshots/cleared-draft.png) · [Rollback](docs/screenshots/rollback-test.png) · [Shared design preview](docs/screenshots/shared-preview.png)

## How it plays

- **Build.** Assemble a draft from stations, lifts, drops, hills, banked turns, loops, launches, brakes and straights. Every route starts at a station. Add a terminal station to finish a one-way route, or bring the track back on a level, straight approach aligned with the starting station to join a circuit. The builder displays the measured route length and return-station length. Select a timeline step to replace or remove it, or use Undo and Redo to compare designs. [Joined circuit example](https://lucas-vdr-a11y.github.io/gravity-park/?track=1snLLttttLLs).
- **Test.** Run the ride on the current design. The test records speed, G forces and energy along the track and reports `complete`, `rollback`, or `stalled`. To open the park, complete a test within the game's force limits and finish at a terminal station at 3 m/s or less. If a completed test exceeds a force limit, the status gives the measured G force, distance, track piece, and limit. [Measured G on desktop](docs/screenshots/measured-g-opening-refusal.png) · [Measured G on mobile](docs/screenshots/mobile-measured-g-opening-refusal.png). [Test result on desktop](docs/screenshots/test-before-opening-refusal.png) · [Test result on mobile](docs/screenshots/mobile-test-before-opening-refusal.png). The test identifies nonadjacent rails closer than 2.5 m and marks their nearest encounter on the map. The game repeats these checks when restoring an open save and saves any resulting closure. [Rail conflict](docs/screenshots/rail-conflict-map.png) · [Mobile rail conflict](docs/screenshots/mobile-rail-conflict-map.png) · [Opening refusal](docs/screenshots/test-terminal-refusal.png) · [Restored park closure](docs/screenshots/rejected-saved-park.png) · [Mobile closure](docs/screenshots/mobile-rejected-saved-park.png).
- **Park.** Place connected amenities (`Path`, `Snack Stand`, `Thrill Ride`) on the grid. Non-path facilities must connect to a path that reaches the entrance. Use **Demolish** to recover half a facility’s build cost. The entrance path stays protected. [Keyboard targeting](docs/screenshots/demolition-target.png) · [Salvage](docs/screenshots/demolition-salvage.png) · [Mobile tool](docs/screenshots/mobile-demolition-tool.png) · [Protected entrance](docs/screenshots/mobile-demolition-entrance.png). Set ticket price, maintain wear, open/close the park, and advance the day. Open days simulate guests by preference cohort, revenue, real ride energy cost, maintenance, wear, reputation, and scenario progress. Riders remember comfort and nausea across days, which changes future attendance and income. Visitor preferences also affect spending at connected snack stands and thrill rides. [First park day on mobile](docs/screenshots/mobile-park-finances.png). Small colored marks show where visitors are walking. The examples zoom in on a longer entrance path with a second snack stand. Their groups match the most recent operating day, including after reopening a save. Some visitors briefly stop on a connected path beside a snack stand or thrill ride that suits their group. [Snack stand on desktop](docs/screenshots/visitor-amenity-stop.png) · [Snack stand on mobile](docs/screenshots/mobile-visitor-amenity-stop.png). [Desktop crowd](docs/screenshots/park-cohort-crowd.png) · [Mobile crowd](docs/screenshots/mobile-park-cohort-crowd.png). [After reload on desktop](docs/screenshots/park-visitor-presence.png) · [After reload on mobile](docs/screenshots/mobile-park-visitor-presence.png). [Day four park finances](docs/screenshots/returning-visitors-park.png) · [Mobile finances](docs/screenshots/mobile-returning-visitors.png).

## Physics and energy model

- Gravity budget: `g = 9.81 m/s²`. Speed comes from height, rolling resistance, drag, and powered segments; mechanical energy does not increase except through powered work.
- Defaults: mass `1000 kg`, rolling resistance `0.005`, drag `0.0005`, starting speed `0 m/s`, with tuned station/lift/launch/brake targets and `85%` propulsion efficiency (`ride()` accepts option overrides).
- Forces: `forces(sample, speed)` reports point-sample vertical/lateral G (`longitudinalG = 0` there); `ride()` computes longitudinal G from actual tangent acceleration. Track geometry is sampled in metres with cumulative pitch/heading/bank.
- Powered and controlled segments: the station targets 3 m/s and the lift targets 5 m/s. A launch accelerates toward 21 m/s at up to 0.8 G of propulsion before coasting. Brakes target 2.5 m/s with a default deceleration limit of 15 m/s².
- **Grid costs.** Dispatched rides use €0.35 per kWh. A day with dispatches includes 60 kW of modeled traction capacity, then charges €0.10 per additional kW once for the day. A completed test shows the modeled grid peak and forecasts the capacity charge before opening. The finance note keeps the last operating-day bill visible after changing the price, maintaining the ride, or reloading. In Finances, Other includes track and facility charges and refunds. Profit is cumulative. Existing saves carry forward their recorded totals. [Desktop day statement](docs/screenshots/last-operating-day.png) · [Mobile day statement](docs/screenshots/mobile-last-operating-day.png). [Desktop estimate](docs/screenshots/grid-estimate-test.png) · [Mobile estimate](docs/screenshots/mobile-grid-estimate-test.png) · [Mobile shared preview](docs/screenshots/mobile-grid-estimate-preview.png) · [Launch finances](docs/screenshots/electric-capacity-park.png) · [Mobile finances](docs/screenshots/mobile-electric-capacity.png).
- Ratings and telemetry: duration, max speed, min/max vertical G, max lateral G, airtime, energy use (kWh), excitement, intensity, and nausea. The chart plots vertical and lateral G with a 1 G baseline. Move the cursor to read the distance and both signed forces at that point. Focus the chart and use the arrow keys to inspect a sample, or hold Shift to move ten samples. The slider exposes the selected distance and G values to assistive technology. [Focused chart](docs/screenshots/force-chart-slider.png) · [Mobile chart](docs/screenshots/mobile-force-chart-slider.png). [Negative vertical G](docs/screenshots/force-sample-test.png) · [Lateral G on mobile](docs/screenshots/mobile-force-sample-test.png).

The simulation is a deterministic 2D/track-sample model for gameplay, not a full engineering or safety certification tool.

The Airtime Goal is visible before the first run. Test a design you built or adopted for at least three separate airtime moments totaling 2.5 s or more, using at most 0.08 kWh within G limits. Shared previews show measurements. Progress counts once the design belongs to your park. [Before testing](docs/screenshots/airtime-goal-guide.png) · [Completed ride](docs/screenshots/airtime-completed-test.png) · [Mobile completion](docs/screenshots/mobile-airtime-completed.png) · [Mobile preview](docs/screenshots/mobile-airtime-preview.png).

### Complete all four park goals

Start from a fresh park with €2,500.

1. Clear the starter track. Build Station → Chain lift → Drop → Air-time hill → Air-time hill → Banked turn → Air-time hill → Banked turn → Air-time hill → Station.
2. Extend the entrance path along tiles `(3,0)` through `(10,0)`. Add Snack Stands at `(3,1)`, `(5,1)`, `(7,1)`, and `(9,1)`, and Thrill Rides at `(4,1)` and `(6,1)`.
3. Leave tickets at €10. Run the test and open the park with €20 remaining. Advance five days.
4. Choose **Maintain** at 54% wear. Advance one more day. The sixth operating day draws 235 guests and leaves €11,429.06 cash, with all four goals complete.

[Completed park](docs/screenshots/all-park-milestones.png) · [Mobile goals and finances](docs/screenshots/mobile-all-park-milestones.png).

### Compare two parks over 14 days

Both rides opened at €10 per ticket. Each park performed maintenance whenever wear exceeded 55%. Admissions add up each day's gate count. Operating profit is the change in cash after opening. The screenshots show cumulative profit including track construction.

| Ride | Peak vertical G | Admissions | Maintenance | Operating profit |
| --- | ---: | ---: | ---: | ---: |
| Moderate | 2.90 G | 2,022 | €902.81 | €21,620.17 |
| Higher G | 5.73 G | 1,386 | €1,046.64 | €14,365.83 |

Run `node scripts/browser-regressions.mjs --group park-balance --static-dir dist --port 0` after `npm run build` to replay both parks in Chrome. [Moderate desktop](docs/screenshots/park-balance-moderate-desktop.png) · [Moderate phone](docs/screenshots/park-balance-moderate-mobile.png) · [Higher-G desktop](docs/screenshots/park-balance-high-g-desktop.png) · [Higher-G phone](docs/screenshots/park-balance-high-g-mobile.png).

## Controls

Close How to play with Escape or its close button before using track Undo or Redo. [Help with keyboard focus](docs/screenshots/help-keyboard-focus.png) · [On a phone](docs/screenshots/mobile-help-keyboard-focus.png).

When a path cut leaves a snack stand or thrill ride disconnected, Facilities names the first affected tile and counts any others. Connect it to the entrance with paths to restore service. [Desktop notice](docs/screenshots/disconnected-amenity.png) · [Mobile notice](docs/screenshots/mobile-disconnected-amenity.png).

- **Tabs:** Build / Test / Park.
- **Build.** Click a piece to add it or replace the selected timeline step. Use the Undo, Redo and Clear buttons, `Ctrl/Cmd+Z` to undo, or `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` to redo. Use Tab to reach a timeline step and Enter on its label to select it for replacement. `Delete` and `Backspace` remove the step under keyboard focus, including from its Remove button. Focus moves to the next available step after deletion. [Select a step](docs/screenshots/timeline-keyboard-focus.png) · [Desktop Remove button](docs/screenshots/timeline-focused-remove.png) · [Mobile Remove button](docs/screenshots/mobile-timeline-focused-remove.png).
- **Test:** Run test, then click or drag the G chart to pause and pick a point. Use `Left/Right`, `PageUp/PageDown` or `Home/End` to move between samples. `Space` toggles playback. [Desktop chart](docs/screenshots/telemetry-scrub.png) · [Mobile chart](docs/screenshots/mobile-telemetry-scrub.png).
- **Park:** choose a facility, then move the selected tile with the arrow keys or pointer. Press `Enter`/`Space` or click to place it. Press `Escape` to cancel placement. Drag the model with a mouse or pen to pan. On the focused map, use `+`/`−` to zoom, arrows to pan when no facility is selected and `0` to reset. [Zoomed map](docs/screenshots/map-camera-inspect.png) · [Mobile fit](docs/screenshots/mobile-map-fit.png). [Keyboard placement](docs/screenshots/keyboard-park-placement.png) · [Mobile placement](docs/screenshots/mobile-park-placement.png).
- **General:** all controls are keyboard reachable; the Help dialog explains the basics.

## Save and share

- Park state is autosaved locally in browser `localStorage` (versioned save). Corrupt or unsupported saves are ignored safely. A successfully restored open park reports that it is still open. [Desktop restore](docs/screenshots/restored-open-park.png) · [Mobile restore](docs/screenshots/mobile-restored-open-park.png). If browser storage rejects an autosave, the status says so alongside the action receipt. Keep the tab open, check browser storage, and make another change to retry. [Storage warning on desktop](docs/screenshots/save-quota-warning.png) · [Storage warning on mobile](docs/screenshots/mobile-save-quota-warning.png).
- Share creates a URL with the track design only. Test a preview for free. Choose **Return to my park** to reopen your saved park, or the starter park if you have no save. Editing the preview or opening the park adopts the design at the net construction cost. The first edit reports the settled park charge or refund. [Refund on clearing](docs/screenshots/shared-edit-refund.png) · [Charge on mobile](docs/screenshots/mobile-shared-edit-charge.png). [Desktop preview](docs/screenshots/shared-preview-return.png) · [Mobile preview](docs/screenshots/mobile-shared-preview-return.png). Adopt the preview to advance the day, maintain the ride, change the ticket price, or edit facilities. [Maintenance refusal](docs/screenshots/shared-preview-operations.png) · [Mobile controls](docs/screenshots/mobile-shared-preview-controls.png) · [Mobile demolition refusal](docs/screenshots/mobile-park-action-status.png). Park action feedback stays visible on phones as you scroll. [Wrapped opening refusal at 320 px](docs/screenshots/mobile-terminal-action-status.png).

When the browser denies clipboard access, sharing uses its fallback and returns keyboard focus to the control you were using. [Desktop focus](docs/screenshots/share-keyboard-focus.png) · [Phone focus](docs/screenshots/mobile-share-keyboard-focus.png).

An empty or malformed shared link displays a warning while the saved park loads. [Desktop warning](docs/screenshots/empty-shared-link-desktop.png) · [Phone warning](docs/screenshots/empty-shared-link-mobile.png).

## Development

Requires Node 22+ for the built-in test runner used by this project.

```sh
npm run dev    # local static dev server (default http://127.0.0.1:5173)
npm test       # node --test
npm run build  # builds a single versioned runtime under the 1 MB budget
```

There are no runtime dependencies. Useful references: [technical contracts](docs/CONTRACT.md), [nightly log](NIGHTLY.md), [status](docs/NIGHT-STATUS.md).

### Pages release

The built page loads its stylesheet and every JavaScript module from one content-versioned directory. The build generates preload links from the same module list so the browser can request JavaScript in parallel. Pages keeps up to two previous runtime graphs for cached pages, including the unversioned files during the first transition. The complete uploaded artifact must fit within 1,000,000 bytes. The retention walk starts at the previous main commit reported by GitHub for the push. Each retained graph uses the file list from its own revision. After building, run `node scripts/browser-regressions.mjs --release-cache --static-dir dist --port 0` to verify two releases on the same origin with a warm Chrome cache.

### Browser regressions

Run `npm run build`, then run `node scripts/browser-regressions.mjs --groups --static-dir dist --port 0`. Each group opens a fresh Chrome process with a separate profile. The final report identifies the served runtime and records every group, check, and browser error. A missing or failed group makes the command exit unsuccessfully. To rerun one group, use `--group camera` in place of `--groups`.

To check the deployed game, run `node scripts/browser-regressions.mjs --group shared-edit-receipt --url https://lucas-vdr-a11y.github.io/gravity-park/`. The runner uses the full HTTPS address and a separate Chrome profile. `GROUPS_JSON` records the CSS and JavaScript loaded on each group’s first and reset page loads. Add `--expected-runtime-digest <digest>` to require both loads in every group to match the complete canonical runtime for the 16-character digest printed by your release build.

### Reference captures

Run `npm run build`, then run `node scripts/browser-regressions.mjs --reference-pack --static-dir dist --port 0` with Chrome installed. The ten desktop and mobile screenshots and their manifest are written to `.night/reference-pack/`. The manifest verifies the built runtime against source, records the actual game state, and checks each screenshot's hash. The shared-preview capture also verifies that the displayed cash and every byte of the paid save match their values before opening the link.

### Startup timing

Run `npm run build`, then run `node scripts/startup-benchmark.mjs --samples 7 --out .night/startup-benchmark/latest.json` with Chrome installed. It measures both GitHub Pages and the local production build with caching disabled. The report separates first paint, readiness, the trusted Run test click, and the first observed ride result. The final benchmark ran seven Pages trials and seven loopback trials per layout and mode on one laptop. Every trial loaded runtime `f425a07919581a22` from release `2932d9d`. Pages missed the one-second target.

| Layout | Mode | Pages FCP median / worst | Pages ready median / worst | Pages click median / worst | Pages <=1 s | Local click median / worst |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1440 × 900 | fresh process | 952 / 1096 ms | 1044.4 / 1080.5 ms | 1075.7 / 1109.5 ms | 0/7 | 107.3 / 130.5 ms |
| 390 × 844 | fresh process | 820 / 1064 ms | 1036.6 / 1098.7 ms | 1068.7 / 1116.9 ms | 0/7 | 105.1 / 111.4 ms |
| 1440 × 900 | shared process | 280 / 1008 ms | 290.9 / 1043.9 ms | 316.1 / 1070.5 ms | 6/7 | 71.0 / 86.1 ms |
| 390 × 844 | shared process | 256 / 1032 ms | 286.3 / 1042.4 ms | 316.8 / 1090.3 ms | 6/7 | 73.8 / 77.6 ms |

All 28 local loopback clicks were at or under 130.5 ms.

Add `--fresh-process-per-sample` to give every trial its own Chrome process and temporary profile. The report includes connect, TLS, and HTML time to first byte when the browser exposes those timings. The run checks that each owned process exits and removes its profile. Chrome starts fresh for each trial while the operating system's DNS cache remains available.

### Visitor stress test

Run `npm run build`, then run `node scripts/guest-benchmark.mjs --build dist --fixture wide --duration 12000 --out .night/guest-benchmark/wide.json` with Chrome installed. The benchmark loads the built game and measures its normal Park animation loop with 5,000 synthetic visitors on a connected 158-tile path network. The report records movement, render counts, frame timings, and hashes of the served files.

On an Apple M3 Pro with headless Chrome 158, the 12-second run on release `2932d9d` processed and counted all 5,000 synthetic visitors in each of 720 frames at 60.01 fps. P95 draw time was 1.30 ms, with zero dropped frames, long tasks, or browser errors. Normal park days simulate up to 450 visitors. See the local report `.night/guest-benchmark-final.json`.

## Overnight AI build

Gravity Park was built overnight with small, verified tasks delegated to free AI model routes. The [night report](NIGHTLY.md) records release checks, measurements, and model quota limits.

## License

MIT — see [LICENSE](LICENSE).

# Overnight handoff

1. Integrate the pending foundation files and get all scoped tests/build green. Known issues at 21:05 CET: mechanical energy, UI layout selectors, editor accounting and parked/open ride state. Implementations and regression checks have separate workers.
2. Run local browser E2E and T3 desktop/mobile inspection for Build, Test, Park, help, sharing and invalid run states. Get an independent vision review. Capture reference screenshots.
3. Publish first integrated release on the existing GitHub public repo. Verify actual Pages asset loading and E2E in the published path. Report 4096+ actual track simulations, guest economics, load and build metrics.
4. Keep independent improvements queued up to the 07:00 CET freeze. Prioritize a real closed route with geometry validation, expressive track editing, a measured three-airtime challenge, full guest/queue simulation, readable detail and performance profiling. Keep later ideas within the same world.
5. Work on proven safe items from 07:00 until 08:00 CET, then finish the report. Count only actual merges that passed checks.

All runtime work stays within this directory. Existing provider accounts only. Probe current free catalogs: OpenCode, Command Code and standard Devin models. Use DeepSeek for no new jobs per user update. GitHub Pages workflow source is enabled on the existing remote.

## Live status · 21:40 CET

- Branch `night/foundation`, basiscommit `59fbf6f`. Geen spelmerge naar `main`, geen Pages-deploy; publieke `main` bevat alleen de voorbereidende nulmeting.
- Fysica groen lokaal: [`.night/foundation-physics-2134.tap`](../.night/foundation-physics-2134.tap) 68/68 na fail-first-reparatie (loop-eindpunt 6,0968G → 1,000G) plus gezonde analytische cirkelfixture. Track-fuzz genereerde duizenden banen; 4096+ gevalideerd en gesimuleerd met determinisme en zonder waargenomen invariantbreuken (geen exacte aantallen zonder rapport).
- Browser-E2E 17/17 op `http://127.0.0.1:5174` (`node scripts/browser-regressions.mjs`). Laatste referenties gecontroleerd: [build](screenshots/build.png), [test](screenshots/test.png), [park](screenshots/park.png), [mobile-build](screenshots/mobile-build.png), [mobile-help](screenshots/mobile-help.png); breder leesbaar bebost terrein, grafiek leeg, play-icoon/cursor aanwezig.
- Desktopwerkelijke testrit: 41,68 s, 20,7 m/s, -1,12/2,90G, 0,076 kWh. Dag 1: 71 gasten, 791,65 omzet, 0,17 energie, 30,63 onderhoud, 760,85 winst.
- Onafhankelijke SWE-2.1-beeldreview (eerder): G-cursor en telefoonweergave oké; definitieve exacte referentiereview staat nog open.
- Node-kwaliteitslus herstart met vaste schijfmeting, content-hashes en JSONL-code; gebruik actuele logs, oude JSONL gearchiveerd. `.night/state.json` bevat eerder groen buildbewijs (67/67 tests, build exit 0, 9 artifacts, 184571 bytes); dist-grootte alleen bestaand bewijs, laatste live build na screenshots wordt nog opgebouwd.
- Geen echte 5000 gasten in Chrome bewezen. Benchmark configureert `park.guests = 5000`, maar renderer/park-API tonen geen per-guest-render; scratch Node typed-array: 5000/stap, p95 0,122 ms (geen renderclaim).
- OpenCode-voortgang: exact 5 gerichte scriptopties gecontroleerd; gepland "alle route-opties", niet uitvoeren. Providers: `opencode models`/`auth list` werkten 21:23/21:27 CET (oude DB-foutnotitie achterhaald). Go-routes nul marginale tekstprijs per publiek endpoint; korte no-tool-probes 21:30 gaven `GRAVITY_OK`. DeepSeek uitgesloten; Muse Spark Contributor kost tokens.
- Actieve gates vóór merge: finale exacte referentiereview, laatste live build na screenshots, daarna groene releasepoort/publicatie. Dev-server: `http://127.0.0.1:5174`.

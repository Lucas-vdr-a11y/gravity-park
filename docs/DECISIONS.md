# Decisions

## 6 December 2026

- Keep the runtime dependency-free. ES modules, Canvas 2D and a static GitHub Pages deploy reduce transfer size and avoid a player account, server or build-service dependency. Node handles checks and packaging only.
- Keep engineering and operation inside one workspace. Build, Test and Park change focus on the same layout, map, finances and current design.
- Keep track geometry, vehicle integration and guest economics as separate pure modules with shared SI units. The UI consumes the same actual sample series for the train, force chart, seat forces, and energy/wear. Treat a rollback as a real outcome an editor should accept and explain.
- Use procedural artwork and original interface pictograms. The art direction is a warm paper cockpit around a miniature isometric woodland park with a vermilion railway. Green/teal and rust force traces have separate labels.
- Put manual visual checks and repeatable browser verification before merge. Candidate work lives on a separate branch until the phase gates pass. Keep raw probes and failed-test output in ignored .night/, with compact results in NIGHTLY.md.

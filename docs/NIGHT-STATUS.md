# Nachtstatus

Open Gravity Park en kies **Run test**. De starterbaan is meteen speelbaar. Wissel naar **Park** om het park te openen en een dag vooruit te gaan. [Speel Gravity Park](https://lucas-vdr-a11y.github.io/gravity-park/).

1. De laatste spelrelease is `2932d9d` met runtime `f425a07919581a22`. De 69 merges en één rechtstreekse documentatiecommit zijn met succes uitgerold. Alle 31 openbare bestanden komen overeen met het pakket van 856.415 bytes, inclusief twee oudere runtimes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47754806402).
2. Alle 194 browsercontroles in 32 groepen slagen lokaal en op Pages. Lokaal zijn ook 221 Node-tests, 15 cachecontroles en 10 referentieopnamen groen. Op 390 px herstelde het open park met dezelfde opslagbytes. [Opslagwaarschuwing](screenshots/mobile-save-quota-warning.png) · [Hersteld park](screenshots/mobile-restored-open-park.png).
3. De fysicaproef controleerde de G-krachten met teken op 14.751.636 meetpunten van 4.300 banen. Twee parken draaiden elk 14 dagen. De gematigde baan kreeg 2.022 bezoeken en verdiende €21.620,17 exploitatiewinst. De baan met hogere G-krachten kreeg 1.386 bezoeken en verdiende €14.365,83. [De twee parken](../README.md#compare-two-parks-over-14-days) · [De vier behaalde doelen](screenshots/all-park-milestones.png).
4. De stressproef draaide 5.000 gelijktijdige synthetische bezoekers bij 60,01 fps. De p95-tekentijd is 1,30 ms, zonder gemiste frames. De gewone parklimiet is 450 bezoekers. [Bezoekers op telefoon](screenshots/mobile-park-cohort-crowd.png).
5. De openbare opstartdoelstelling van één seconde is gemist. In nieuwe Chrome-processen duurde de mediane testklik 1.075,7 ms op desktop en 1.068,7 ms op 390 px. De delegatie bereikte maximaal 24 tegelijk openstaande opdrachtdraden. [Volledig nachtrapport](../NIGHTLY.md).

## Zelf controleren

```sh
npm test
npm run build
node scripts/browser-regressions.mjs --groups \
  --url https://lucas-vdr-a11y.github.io/gravity-park/ \
  --expected-runtime-digest f425a07919581a22
```

Lokale bewijzen staan in `.night/final-public-grouped.log`, `.night/release69-public-bytes.json`, `.night/final-startup-provenance.json` en `.night/guest-benchmark-final.json`.

De spelcode staat vast sinds de controle om 07:00 CET. Om 07:40 CET stonden 696 lokale cycli en 14 geslaagde periodieke Pages-controles in de logs. De gemeten bestandsgrootte piekte op 17,00 GB bij een limiet van 50 GB.

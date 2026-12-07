# Gravity Park — nachtrapport

## Eindstand · 7 december 2026

1. Gravity Park is openbaar, speelbaar en draait zonder runtime-server. De laatste spelrelease `2932d9d` bevat runtime `f425a07919581a22`. Alle 31 Pages-bestanden zijn byte voor byte gecontroleerd. Het hele pakket is 856.415 bytes, inclusief twee oudere runtimeversies. Tot deze spelrelease zijn 69 first-parent merges en één rechtstreekse documentatiecommit met succes uitgerold. Van de 69 merges raken er 50 de spelcode of interface, 16 de bouw of verificatie en 3 de documentatie of beelden. [Speel Gravity Park](https://lucas-vdr-a11y.github.io/gravity-park/) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47754806402).
2. De fysicaproef rekent de G-krachten met teken opnieuw uit voor 14.751.636 meetpunten op 4.300 reproduceerbare banen. De treinen voltooien 211 ritten, rollen 2.273 keer terug en vallen 1.816 keer stil. Er zijn nul mislukte doorrekeningen. Twee parken draaiden elk 14 dagen bij €10 per ticket. De gematigde baan trok 2.022 bezoeken en verdiende €21.620,17 aan exploitatiewinst. De baan met hogere G-krachten trok 1.386 bezoeken en verdiende €14.365,83. Eén gespeeld park haalde alle vier doelen. [Parkvergelijking](README.md#compare-two-parks-over-14-days) · [Vier doelen](docs/screenshots/all-park-milestones.png).
3. Lokaal slagen 221 Node-tests, 15 cachecontroles en 10 referentieopnamen die exact overeenkomen met de gepubliceerde bestanden. Alle 194 browsercontroles in 32 groepen slagen lokaal en op Pages. Op 390 px herstelde het open park met €3.896,59, 60 gasten en dezelfde opslagbytes. De openbare proef met een vol opslagquotum slaagt voor alle vijf controles. [Hersteld park op telefoon](docs/screenshots/mobile-restored-open-park.png) · [Opslagwaarschuwing op telefoon](docs/screenshots/mobile-save-quota-warning.png).
4. In de lokale stressproef verwerkt de normale kaartanimatie 5.000 gelijktijdige synthetische bezoekers in elk van 720 frames bij 60,01 fps. P95-tekentijd is 1,30 ms zonder gemiste frames of lange taken. Bij gewone parkdagen simuleert het spel maximaal 450 gasten. Het openbare doel van één seconde is gemist. Met een vers Chrome-proces duurt de mediane echte testklik 1.075,7 ms op desktop en 1.068,7 ms op 390 px. In een gedeeld proces halen 12 van 14 openbare pogingen één seconde.
5. De nachtelijke delegatie bereikte een piek van 24 tegelijk openstaande opdrachtdraden. Het doel van 100 tegelijk is niet gehaald. De tijden tellen taken vanaf aanmaak tot afhandeling. De gratis modelroutes en meetgrenzen staan verderop in het verslag.

## Nulmeting · 6 december 2026, 20:57 CET

De projectmap was leeg. Er waren geen branches, build, metingen of referentiebeelden. Er waren 0 gemergde verbeteringen en 0 geteste banen. De geplande laatste grote bouwronde sluit 7 december om 07:00 CET. Het eindpunt is 08:00 CET.

OpenCode Console bevestigt nul kosten voor de expliciet geselecteerde Free-model-ID's. Command Code documenteert nul kosten voor Glyph Cluster, Flint 1.1, Beam Contributor en Tinsel Alpha tijdens de actie. Devin meldde een Pro-account. Er is nog geen aantoonbaar kosteloze Devin-route vastgesteld. Er worden geen credits gekocht of accounts aangemaakt.

- [OpenCode-prijstabel](https://opencode.ai/docs/console/models/#pricing)
- [Command Code-prijstabel](https://commandcode.ai/docs/resources/pricing-limits)
- [OpenRouter-limieten](https://openrouter.ai/docs/api/reference/limits)

De volgende mijlpaal is één speelbare verticale doorsnede van bouwen, meten en exploiteren. Zie [de technische contracten](docs/CONTRACT.md).

## Eerste parallelle ronde · 21:03 CET

- OpenCode en Command Code draaien onafhankelijk op afgesproken modules. De eerste twee OpenCode-quotaresultaten betreffen SubQ Savant 1.4 en Nemotron 3.5 Lightning. Hy4 Flash leverde het HTML-skelet. De uitslag zegt voorlopig alleen iets over de afzonderlijke routes op dat moment.
- De lokale Devin-catalogus vermeldt SWE-2.1 en SWE-2 Flash als Free voor de standaardvarianten van het bestaande account. Beide worden lokaal ingezet. Ultrafast is geprijsd en uitgesloten.
- Het vroegste voorbereidingscommit bevat de technische verantwoordelijkheden. Er zijn nog 0 gemergde spelverbeteringen en er zijn geen visuele referentiebeelden voor de lege beginsituatie.
- De volgende integratiepoort is een complete runtime, gevolgde reviews, build en browsercontrole. Zie [BRIEF.md](BRIEF.md).

## Integratiecontrole · 21:05 CET

De [eerste HTML/CSS-combinatie](docs/screenshots/00-first-shell.png) is in T3 op 1280 × 800 vastgelegd. De kop nam 1007 px in doordat de los geschreven stylesheet de SVG- en lay-outklassen van het skelet miste. Dit is werkbewijs vóór de release. De eerste spelversie krijgt eigen referentiebeelden.

De eerste doorrekening van de meegeleverde baan stopte in de remzone. Onafhankelijke SWE-2 Flash-review reproduceerde stijgende mechanische energie zonder aandrijving, verkeerde vastloopclassificatie en een onjuiste energiefactuur. De permanente gedragstests worden vóór de reparatie vastgelegd.

De publieke GitHub-repo is aangemaakt. Publicatie volgt na de groene releasepoort.

## Reproduceerbare fouten vóór reparatie · 21:09 CET

- `node --test tests/ride-regressions.test.js` — 5 van 5 reproduceerbare fouten: starter stopt te vroeg, passieve energie stijgt, samples springen voorbij de stop, verbruik rekent met verkeerde energiegrootheid, en stilvallen op een helling krijgt verkeerde classificatie.
- `node --test tests/track.test.js tests/physics.test.js` — 18 van 20 checks groen. De fysicafuzz rapporteerde energie-inbreuken bij vijf getoonde voorbeeldbanen. De loopingtest vergeleek het verkeerde punt in de geleidelijk opgebouwde kromming; de hercontrole krijgt een afzonderlijke analytische cirkelfixture.
- De onafhankelijke Devin-economiereview reproduceerde onder meer een reset van slijtage naar 0 en exploitatie van een stilgevallen vervangende baan. De reparatieronde schrijft regressietests vóór het aanpassen van de bron.
- OpenCode Nemotron 3.5 Super VL beoordeelde het eerste 1280 × 800-beeld. De huidige Quota-proefstatus is modelgebonden: Hy4 en Super VL hebben bruikbare uitvoer geleverd. Tinsel is niet geadverteerd via de Command Code-adapter van T3 en gaf bij OpenCode een quotumfout.

## Providerproef · 21:13–21:14 CET

Elke CLI kreeg per model één tekstprompt zonder tools. De kosteloze modellen zijn vooraf met de actuele catalogus en prijstabel gecontroleerd. DeepSeek deed niet mee aan deze proef. Het resultaat is een momentopname, geen inschatting van een dagquotum.

| Provider | Antwoord | Limiet of fout |
| --- | --- | --- |
| OpenCode | Big Pickle, Hy4 Flash, MiMo V2.6 Flash, Nemotron 3.5 Super VL | Zes limietmeldingen: Flint 40B, Iceman, Nemotron 3.5 Lightning, Seaglass, SubQ Savant 1.4, Tinsel. Tidepool: model is niet beschikbaar. |
| Command Code | Flint 1.1, Beam Contributor, Glyph Cluster, Tinsel | Alle vier CLI-proeven beantwoord. T3 kon Tinsel bij deze provider niet selecteren. |
| Devin CLI | SWE-2.1, SWE-2 Flash | Beide standaardroutes geven Free in de accountcatalogus en hebben uitgevoerde reviews opgeleverd. |

De nachtelijke heartbeat rapporteerde om 21:12 ongeveer 9,5 MB projectgebruik. De [compacte tweede desktopweergave](docs/screenshots/01-styled-shell.png) is ook op 390 px bekeken. Het parkbeeld en de volledige runtime zijn op dit meetpunt nog in integratie. De gerichte economie- en opslagronde gaf 36 geslaagde tests.

## Eerste volledige lokale groen · 21:24 CET

- `.night/quality-loop.log` toont de eerste volledig groene lokale poort: 21:21:25 en 21:22:52 CET `status=ok build=pass` (fingerprint-wissel), daarna hergebruiktgroen tot 21:25:07 CET. `.night/state.json` bevat `npm test` (`node --test`: 67 tests, 67 pass, 0 fail, exit 0; herhaald gemeten 21:27 CET) en `npm run build` (exit 0, 9 runtime-artifacts geverifieerd, 184571 bytes onder de 1,0 MB-cap) als geslaagde buildresultaten.
- De browser is lokaal bevestigd werkend op `http://127.0.0.1:5174` (echte dev-server, `node scripts/dev.mjs --port 5174`; 5173 is een ongebruikelijke Python-listener). `.night/guest-benchmark/first-playable.json` (headless Chrome 158, Apple M3 Pro) rapporteert `ok=true`: app laadt, rail finishes complete test ride (41,16 s, 885 samples), park opent, renderer draw draait 600 frames op 59,89 fps met draw p50 0,2 ms.
- Lokale metingen alleen: FCP 76 ms, first paint 76 ms, eerste renderer-draw 332,4 ms. Er is nog geen gepubliceerde Pages-meting.
- Browserregressies staan nog actief: `.night/integration-browser.log` geeft 9/11 groen met 2 open bevindingen (edit invalideert stale test/open-state; share-import overschrijft bestaande parkstaat). Geen individuele review of visuele acceptatie is nog geclaimd.
- Git: branch `night/foundation`, 0 gemergde spelverbeteringen. GitHub Pages is niet geshipped; E2E en definitieve beelden lopen door tot de 07:00 CET-freeze.

### Gastwerklast en OpenCode-catalogus

- De benchmark configureert `park.guests = 5000`, maar de park-API exposeert alleen een scalar; `advanceDay` beperkt daily guests ver onder de 5000 en de renderer exposeert geen per-guest telling (`renderedGuests: unexposed`, 1 SVG-sprite in DOM, 1665 canvas-ops/frame). Onderscheid: 5000 geconfigureerd versus wat de renderer daadwerkelijk per frame samplet.
- Exacte OpenCode-model-ID's uit de models.dev-catalogus-cache (`opencode models` en `opencode auth list` werkten in main op 21:23/21:27 CET; oudere DB-foutnotitie is achterhaald): `iceman-free`, `subq-savant-1.4-free`, `tidepool-alpha-free`, `big-pickle`, `hy4-flash-free`, `mimo-v2.6-flash-free`, `nemotron-3.5-lightning-free`, `nemotron-3.5-super-vl-free`, `seaglass-alpha-free`, `tinsel-alpha-free`, `flint-40b-free`. De weergavenamen Iceman, SubQ en Tidepool komen overeen met deze ID's.
- OpenCode Go is een aparte catalogus (`opencode-go`). Het publieke endpoint `https://opencode.ai/inference/go/v1/models` bevestigt nul prijs voor input/outputtekst (ook cache) voor `beam-contributor`, `iceman-contributor-free` en `subq-savant-1.4-free` ([Console-prijzen](https://opencode.ai/docs/console/models/#pricing), [Go](https://opencode.ai/docs/console/go/)). Eerdere notities over een CLI-DB-fout of ontbrekende/ongebruikte Go-auth zijn achterhaald: `opencode models` en `opencode auth list` slaagden in main op 21:23 en 21:27 CET. Er was geen apart Go-profiel nodig en er is geen accountwijziging of extra kostenpost. Muse Spark Contributor kost tokens en blijft buiten beschouwing. DeepSeek is door de gebruiker uitgesloten van nieuw werk. Er is geen aanname over gratis limieten.

## Providerverificatie · 21:30 CET

- OpenCode-CLI (`models`/`auth list`) werkte in main op 21:23 en 21:27 CET; eerdere regels over CLI-falen of ontbrekende Go-auth zijn hiermee achterhaald.
- Twee exact geverifieerde OpenCode-routes: `opencode/subq-savant-1.4-free` bereikte eerder de quota-limiet in de baseline (21:13-proef, per route/tijdstip). `opencode-go`-routes zijn geverifieerd op nul marginale input-/outputtekstprijs (ook cache) via het publieke endpoint.
- Korte no-tool-probes om 21:30 CET via bestaande OpenCode-verbinding, zonder signup: `opencode-go/subq-savant-1.4-free`, `opencode-go/iceman-contributor-free` en `opencode-go/beam-contributor` gaven exact `GRAVITY_OK`. Geen aparte Go-profielwijziging, geen extra kosten; nieuwe workers gebruiken deze geverifieerde routes.
- MiMo V2.6 Flash bereikte in de laatste T3-review de gratis quota na de eerste succesvolle CLI-test (per route/tijdstip gemarkeerd). Muse Spark Contributor kost tokens; DeepSeek blijft uitgesloten.
- Brede geaccepteerde fysicareview vond een echte defect: loop-uitgang met nul-kromming rond 6,10G. Reparatie loopt met fail-first-test; eerste publieke merge staat nog open. Geen claim over billing of throughput buiten deze probe.

## Geïntegreerde lokale kandidaat · 21:40 CET

- Lokale kandidaat op branch `night/foundation`, basiscommit `59fbf6f` (`git log -1`). Geen spelmerge naar `main`, geen Pages-deploy.
- Fysica: lokale TAP-log `.night/foundation-physics-2134.tap` (gitignored) 68/68 na fail-first-reparatie (loop-eindpunt 6,0968G → 1,000G) plus gezonde analytische cirkelfixture. Track-fuzz genereerde duizenden banen; 4096+ gevalideerd en gesimuleerd met determinisme en zonder waargenomen invariantbreuken (geen exacte aantallen zonder rapport).
- Browser-E2E 17/17 op `http://127.0.0.1:5174` (`node scripts/browser-regressions.mjs`). Laatste referenties gecontroleerd: [build](docs/screenshots/build.png), [test](docs/screenshots/test.png), [park](docs/screenshots/park.png), [mobile-build](docs/screenshots/mobile-build.png), [mobile-help](docs/screenshots/mobile-help.png); breder leesbaar bebost terrein, grafiek leeg, play-icoon/cursor aanwezig.
- Desktopwerkelijke testrit: 41,68 s, 20,7 m/s, -1,12/2,90G, 0,076 kWh. Dag 1: 71 gasten, 791,65 omzet, 0,17 energie, 30,63 onderhoud, 760,85 winst.
- Onafhankelijke SWE-2.1-beeldreview (eerder) zag G-cursor en telefoonweergave oké; definitieve exacte referentiereview staat nog open.
- Node-kwaliteitslus herstart met vaste schijfmeting, content-hashes en JSONL-code; gebruik actuele logs, oude JSONL gearchiveerd.
- Geen echte 5000 gasten in Chrome bewezen. Alleen scratch Node typed-array: 5000/stap, p95 0,122 ms (geen renderclaim).
- OpenCode-voortgang: exact 5 gerichte scriptopties gecontroleerd; gepland "alle route-opties", niet uitvoeren.
- Dist-grootte: alleen bestaand bewijs; laatste live build na screenshots wordt nog opgebouwd.

## Eerste publieke gameplay-release · 21:48 CET

- `main` is schoon om ~21:48 CET (andere worktree `.night/publish`). Eerste geverifieerde gameplay-merge `c99701d` (1/50) is al gepusht. GitHub Actions CI+deploy geslaagd: https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47699552047.
- Gepubliceerde site daadwerkelijk gespeeld via T3-browser: https://lucas-vdr-a11y.github.io/gravity-park/ — Run test complete 41,68 s; Park Open/Next day: 71 gasten, EUR 791,65 omzet, 0,17 energie, 30,63 onderhoud, 760,85 winst; geen consolefouten.
- Eerste geobserveerde Pages-bezoek (één load): FCP 628 ms, DOMContentLoaded 776 ms, load 780 ms (playability-timing nog te benchmarken).
- Lokaal geverifieerd: 68 tests groen (`node --test`), 17/17 browserregressies op productie-dist (`localhost:5175`), 202023 ongecomprimeerde bytes, vijf exacte referentie-PNG's beoordeeld door een afzonderlijk vision-capabel gratis model (SWE-2.1).
- Providerprobe (lokaal logbestand `.night/probe-opencode-current.jsonl`, gitignored): volledige sweep 44 routes uit CLI/catalogus, 13 zero-price eligible, 3 Go geslaagd, 10 baseline-quota, 31 afgewezen (inclusief DeepSeek en ontbrekende Tidepool); geen retries.

## Parkbalans en gratis modellen · 21:55 CET

- Tweede spelmerge `10a426e` staat op `main`. Alle 69 tests en 17 browserchecks slaagden. De onafhankelijke beeldreview controleerde de [desktopweergave](docs/screenshots/park.png) en mobiele parkbediening. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47700017850).
- Bij de startprijs kwamen op dag 1 75 gasten. De meter registreerde €836,25 omzet, €0,19 energie, €32,25 onderhoud en €803,81 winst. Over 14 dagen verdiende een gematigde baan met onderhoud €19.051,03 bij €12 entree. Zonder onderhoud was dit €11.858,10. Een toegelaten baan met zware G-krachten verdiende €15.504,62.
- De vier gratis Command Code-routes Glyph Cluster, Flint 1.1, Beam Contributor en Tinsel Alpha antwoordden op de korte proef. Beide standaardmodellen van Devin antwoordden ook. De uitvoer vermeldde exact `swe-2-1-medium` en `swe-2-flash-medium`.
- De kwaliteitslus draait tot 08:00 CET. De padnaam van de eerste gewijzigde Git-file verloor een teken. De nieuwe CLI-regressietest toonde `lpha.txt` waar `alpha.txt` verwacht werd en slaagt na de correctie.

## Zes geverifieerde merges · 22:17 CET

- De eerste vier merges zijn `c99701d` (speelbare basis), `10a426e` (parkbalans), `c8a0424` (kwaliteitslus en gratis-modelchecks) en `3d4f6df` (onafhankelijke proef met een gewichtloze worpbaan). [CI en uitrol van de worpbaanproef](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47701852626).
- `72489b5` brengt de gecontroleerde lancering. De trein bereikte 21,0 m/s en rolde de resterende 12 m uit. De vijfdelige baan voltooide in 20,06 s met −1,17 tot +2,55 G en 0,075 kWh. Dezelfde rit is nagemeten op Pages. Lokaal slaagden 78 tests en 17 browsercontroles. [Desktopproef](docs/screenshots/test-launch.png), [mobiele proef](docs/screenshots/mobile-test-launch.png), [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47702459114).
- `129007e` laat de kaart en G-grafiek direct via hun vaste modules laden. De dubbele implementaties zijn weggehaald. De build is 196.934 bytes en doorstond 78 tests en 17 browsercontroles. De desktop- en mobiele bouwreferentie leverden byte voor byte dezelfde PNG op. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47702683647).
- Een proefcircuit van 460 m sloot aan met 0,000 m positieverschil, gelijke richting en helling en 3 m/s bij het station. Integratie in de editor staat open. De drukteproef registreerde 600 frames rond 60 fps en 5.000 bijgewerkte bezoekers per frame. De meting faalde op ontbrekende tellers voor projectie en bezette beeldcellen. De correcte telling en de normale dagbediening zijn in uitvoering.
- De kwaliteitslus loopt tot 08:00 CET. Het logboek mat om 22:16 CET ongeveer 373 MB binnen de projectmap, inclusief testprofielen en captures. De werkvoorraad staat in [de herstartnotities](docs/NIGHT-STATUS.md).

## Linker- en rechterbochten · 22:24 CET

- Merge `36f0d74` brengt twee herkenbare richtingsstukken in de bestaande editor. Deeldecodes voor bestaande ontwerpen blijven geldig. Bouwen, testen, delen en herladen behielden de bochtrichting en de juiste prijs. De kandidaat doorstond 88 tests en 20 browsercontroles. [CDP-gecontroleerde mobiele bouwstukken](docs/screenshots/mobile-pieces.png), [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47703550224).
- De gecombineerde natuurkundeproef simuleerde 4.300 geaccepteerde banen met 14.751.636 samples. 211 voltooiden, 2.273 rolden terug en 1.816 stonden stil. De proef telde nul ongeldige resultaten en nul schendingen van de geteste energie- en reproduceerbaarheidsregels.

## Tien geverifieerde merges · 22:40 CET

- `97b81f0` maakt de drie tabbladen bedienbaar met pijltjestoetsen, Home en End. De prijsschuif herstelde €80,50 uit een save en sloeg €100 op na End. 88 tests en 24 browsercontroles slaagden. [Mobiele prijscontrole](docs/screenshots/mobile-ticket-price.png) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47704383035).
- `59aa754` past de grafiekas aan de schermbreedte aan. Een onafhankelijke beeldreview bevestigde leesbare afstandslabels en een tweekoloms samenvatting op 320 en 390 pixels. 90 tests en 24 browsercontroles slaagden. [320 pixels](docs/screenshots/mobile-test-launch-320.png) · [390 pixels](docs/screenshots/mobile-test-launch.png) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47704878833).
- `0525f7d` laat bezoekers over verbonden paden lopen. De lokale productiebuild is 223.442 bytes. 101 tests en 28 browsercontroles slaagden. Bezoekers bewegen na een normale parkdag, verschijnen opnieuw bij herladen en verdwijnen wanneer een baanwijziging het park sluit. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47705172308).
- De compacte drukteproef simuleerde en projecteerde 5.000 bezoekers per frame. Alle bezoekers droegen bij aan zes zichtbare dichtheidscellen. De hoofdloop registreerde 720 frames in 12 s, ongeveer 60,00 fps, 0,50 ms tekentijd op p95 en nul lange taken. Het is een synthetische proef op een M3 Pro met Chrome. De parklimiet voor normale dagbezoeken is 450 en de weergave groepeert bezoekers op schermpositie.

## Twaalf geverifieerde merges · 23:03 CET

- `a9952e0` houdt gras, bomen en vijver op het terrein en controleert de oever tegen alle railsamples. De korte lanceerbaan kreeg ruimte langs het water op desktop en mobiel. De onafhankelijke review controleerde ook de camerastand van de startbaan. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47705867493).
- `e5a665e` laat een gedeeld ontwerp gratis testen. Een speler die het ontwerp wijzigt of de baan opent, betaalt het verschil met de huidige baan. In de browserproef ging het saldo bij het openen van een goedkoper ontwerp van €2.500 naar €4.900. De build is 231.581 bytes. Alle 107 tests en 31 browsercontroles slaagden. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47706692867).
- De bredere synthetische drukteproef gebruikte 158 padtegels en vier voorzieningen. In 720 frames verwerkten de bestaande animatie en renderer steeds 5.000 bewegende bezoekers, met bijdragen aan 44–45 zichtbare dichtheidscellen. Gemeten op een M3 Pro met Chrome was dit 60,00 fps, 0,60 ms tekentijd op p95 en nul lange taken tijdens het meetvenster.

## Dertiende geverifieerde merge · 23:06 CET

- `afa323f` voegt echte circuitverbindingen toe. De browserproef op Pages voltooide het gedeelde ontwerp van 460 m in 33,34 s met 0,074 kWh en 3 m/s aan het einde van het retourstation van 44 m. Het verschil tussen begin en einde is 3,6 × 10⁻¹³ m. [Speel het circuit](https://lucas-vdr-a11y.github.io/gravity-park/?track=1snLLttttLLs).
- De geïntegreerde productiebuild is 239.389 bytes. Alle 120 tests en 36 browsercontroles slaagden. De onafhankelijke beeldreview zag de aansluiting, de leesbare G-grafiek en alle 11 stukken boven de tijdlijn. [Desktop](docs/screenshots/joined-circuit-test.png) · [Mobiele bouwstukken](docs/screenshots/mobile-joined-circuit-palette.png) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47707733766).

## Stationsaankomst en stroommeting · 23:30 CET

- `262dcaf` begrenst een opgeslagen park met 5.001 daggasten tot 450. Een gesloten park houdt zijn status en maakt geen bezoekers aan. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47708377563).
- `6705790` vereist voor betalende gasten een eindstation en een gemeten aankomst van maximaal 3 m/s. Op Pages voltooide het gedeelde ontwerp `1sns` de test met 12,11 m/s op het einde. Openen werd geweigerd en het saldo bleef €3.896,59. Alle 120 tests en 47 browsercontroles slaagden. [Desktop](docs/screenshots/test-terminal-refusal.png) · [Mobiel](docs/screenshots/mobile-terminal-refusal.png) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47709057721).
- `8fd85c4` voegt een schatting van piekvermogen toe. De startbaan schat 40,94 kW bij 0,07598 kWh per rit. De gecontroleerde lanceerbaan schat 200,42 kW bij 0,07456 kWh per rit. Energiekosten komen uit gemeten kWh per dispatch. Alle 132 tests en 47 browsercontroles slaagden. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47709793201).
- `86c3822` maakt de drukteproef herhaalbaar en rapporteert hashes van het benchmarkscript en de geserveerde bestanden. De nieuwste 12 s op Chrome 158 en een M3 Pro omvatten 720 frames bij 60,01 fps. Per frame bewogen 5.000 synthetische bezoekers en droegen ze bij aan 44–45 zichtbare dichtheidscellen. Tekenen kostte 0,80 ms op p95. Er waren nul gemiste frames, lange taken of browserfouten. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47710370868).
- De opstartproef op Pages telde zeven geslaagde koude navigaties. De eerste vertrouwde klik op Run test kwam op mediaan 450 ms en maximaal 1,13 s. Lokaal uit `dist/` was de mediaan 66 ms en het maximum 77 ms. De grens van één seconde is voor alle lokale metingen gehaald. Een meting op Pages overschreed die grens.

## Twintig geverifieerde merges · 23:52 CET

- `9544f6d` publiceert tien beoordeelde referentiebeelden. Het script vergelijkt de productiebuild met de bron en verifieert de screenshots. Een ontbrekende of verouderde build levert een rood manifest op. Beide G-captures staan op sample 238 bij 119 m en +2,898 G. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47711543449).
- `b4832c4` laat opgeslagen rijcomfort doorwerken in bezoekers en kas. Op verder gelijke testdagen gaf een comfortabele voorgeschiedenis 99 gasten en €1.268,18 winst; een misselijke voorgeschiedenis gaf 48 gasten en €600,16. De eerste dag zonder voorgeschiedenis bleef gelijk. De build is 245.903 bytes met 141 tests en 47 browsercontroles groen. [Parkbeeld](docs/screenshots/returning-visitors-park.png) · [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47712218378).
- `5b5b693` telt ook geregistreerde Git-werkbomen buiten de projectmap mee voor het budget. Een mislukte inventarisatie geeft `disk-unverified` en slaat de build van die cyclus over. De herstartte loop mat 4,48 GB inclusief die werkbomen. Alle 143 tests en de uitrol slaagden. [CI](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47712490100).
- De twee herhaalbare opstartreeksen gebruikten elk zeven navigaties per doel met uitgeschakelde HTTP-cache. Op Pages kwam de eerste vertrouwde testklik mediaan na 423–434 ms. De maxima waren 964 en 1.109 ms. Lokaal uit productie was de mediaan 88–94 ms, met maxima 100–102 ms. Het eerste waargenomen resultaat op Pages kwam maximaal na 1.005 en 1.149 ms. Die tijd omvat de wachttijd van de browsermeting.

## Nachtelijke integratie · 7 december 2026, 00:11 CET

- `1e2a04b` (22) voegt toetsenbordbouw toe. `6c6b887` (23) laat aanwijzerbeweging tijdens afspelen met rust. Alleen klikken, slepen en toetsen veranderen het gekozen meetpunt. De exacte combinatie gaf 143 Node-tests, 55 browserchecks en 250.487 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47714164745) · [Grafiek op telefoon](docs/screenshots/mobile-telemetry-scrub.png).
- De railafstandskandidaat meet in drie dimensies. De proefbaan haalde een volledige testrit en een afstand van 0,000 m tussen delen #3, #4, #9 en #10. Openen weigerde en liet de rekening en save intact. De veilige vergelijkingsbaan opent. 157 Node-tests en 57 browserchecks, 266.664 bytes. [Waarschuwing](docs/screenshots/rail-clearance-test.png).
- De airtime- en capaciteitsproeven blijven afzonderlijk tot alle vrijgavecontroles slagen. De speler bouwde een baan met vier momenten, 2,962 s airtime en 0,076 kWh. Een gratis preview kon aanvankelijk via Next day een doel toekennen. De nieuwe browsertest reproduceerde dit en de fix staat klaar. De capaciteitsproef bevestigde bij lancering €14,04 toeslag, €14,21 totale energie en €578,89 winst.
- De werkdagmeting blijft gebaseerd op echte acties en productieframes. Rond 00:09 CET telde de kwaliteitslus 4,96 GB aan project- en werktreebestanden.

## Veilig openen en dagtoeslag · 7 december 2026, 00:19 CET

- Merge `aee371e` (24) maakt railafstand meetbaar. De publieke kruisingsbaan haalde 925 samples en een volledige testrit. Openen weigerde met afstand 0,000 m en noemde onderdelen #3, #4, #9 en #10. De preview bleef actief. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47714727850).
- Merge `8476b4b` (25) voegt een dagtoeslag toe vanaf 60 kW gemodelleerd piekvermogen. Bij de lanceerbaan bleef de ritenergie 0,075 kWh. De dag met 56 gasten betaalde €14,04 capaciteit binnen €14,21 energie en hield €578,89 winst over. 161 Node-tests, 58 browserchecks, 267.198 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47715271233) · [Financiën op telefoon](docs/screenshots/mobile-electric-capacity.png).
- De airtime-kandidaat heeft na aparte code- en beeldreview 171 Node-tests groen op de combinatie. De rode browserproef gaf dag 1→2, €7,50 kosten en een ten onrechte verdiend doel. De groene proef behoudt dag 1, €2.500 en een lege mijlpalenlijst. [Eerlijke preview](docs/screenshots/mobile-airtime-preview.png).
- De bouw met dagtoeslag leverde opnieuw tien referentiegevallen met gelijke bron- en buildhashes en nul browserfouten. De meetlus bewaakt dezelfde 50 GB-grens tot 08:00 CET.

## Zichtbare bezoekers · 7 december 2026, 00:30 CET

- De kaartbediening van merge 27 `c2478d3` staat live. 171 Node-tests, 77 browsercontroles, 276.991 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47716093424).
- De volgende kandidaat tekent een klein bezoekersmerkteken per bezette kaartcel. Een gewone parkdag met 75 gasten is vastgelegd op [desktop](docs/screenshots/park-visitor-presence.png) en [telefoon](docs/screenshots/mobile-park-visitor-presence.png). De kandidaat doorstond 172 Node-tests en 77 browsercontroles. Runtime 278.925 bytes.
- Dezelfde kandidaat verwerkte 5.000 synthetische bezoekers per frame in de normale Park-animatielus. Alle 720 frames bevatten 44–45 bezette dichtheidscellen. 60,00 fps, 0,50 ms p95 tekentijd, nul gemiste frames en nul lange taken. De positiecontrolesom veranderde.

## Bestedingen per bezoekersgroep · 7 december 2026, 00:35 CET

- Merge 28 `1bfdf7a` staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47716587362).
- De nieuwe kandidaat berekent kraam- en attractiebestedingen uit de gemeten groepsverdeling en de aangesloten voorzieningen. De eerste parkdag bij €10 blijft op 75 gasten. Omzet €835,97, winst €803,53 en kas €3.303,53. Het verschil met het oude vaste bestedingsbedrag is €0,28. De lanceerproef houdt €14,04 capaciteitstoeslag en €14,21 totale stroomkosten.
- 176 Node-tests, 77 browsercontroles, 279.898 bytes. Onafhankelijke code- en beeldreview akkoord. [Desktop](docs/screenshots/park.png) · [Telefoon](docs/screenshots/mobile-park-finances.png).

## Contrast van de testritbediening · 7 december 2026, 00:42 CET

- Merge 29 `bb77325` staat live met bestedingen per bezoekersgroep. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47717097002).
- De contrastproef meet 5,10:1 voor Run test, 4,71:1 bij hover en 4,75:1 voor de actieve Test-tab. De vorige waarden waren respectievelijk 3,18:1, 2,88:1 en 3,39:1. De onafhankelijke beeldcontrole mat dezelfde knopafmetingen en de nieuwe kleur in de exacte PNG. [Desktop](docs/screenshots/test-controls-desktop.png) · [Telefoon](docs/screenshots/test-controls-mobile.png).
- De geïntegreerde build is 279.925 bytes. 176 Node-tests en 78 browsercontroles slaagden.

## Stroomraming vóór opening · 7 december 2026, 00:58 CET

- Merge 30 `be5895b` staat live met de contrastverbetering. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47717779863).
- Het opnieuw gebouwde lanceertraject geeft vóór opening een piek van 200,4 kW en €14,04 capaciteit per dag met ritten. De eerste dag telt 56 gasten, €624,93 omzet, €14,21 totale stroomkosten en €579,42 winst. De kas gaat van €4.700 naar €5.279,42. [Raming](docs/screenshots/grid-estimate-test.png) · [Dagafrekening](docs/screenshots/electric-capacity-park.png).
- De raming verdwijnt na een baanwijziging en toont tijdens een gratis gedeelde test duidelijk de previewstatus. De regel past bij 320 en 390 px. [Telefoon](docs/screenshots/mobile-grid-estimate-test.png) · [Gedeelde preview](docs/screenshots/mobile-grid-estimate-preview.png).
- De build telt 281.745 bytes en 176 geslaagde Node-tests. Van 83 unieke browsercontroles slaagden er 67 vóór Chrome stopte. Een nieuwe Chrome-sessie voltooide de overige 16 controles, inclusief de foutcontrole, op dezelfde build.

## Voorzieningen slopen · 7 december 2026, 01:06 CET

- Merge 31 `bd610cc` staat live. Op de publieke site leverde de gedeelde lanceerbaan 315 meetpunten en de raming van €14,04 op. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47719418270).
- Het sloopgereedschap vergoedt 50% op de gekozen tegel. Een pad van €10 geeft €5 terug. De kas gaat van €2.500 naar €2.490 en terug naar €2.495. Het saldo onder Other wordt €5. Het toegangspad is beschermd. [Tegel kiezen](docs/screenshots/demolition-target.png) · [Teruggave](docs/screenshots/demolition-salvage.png) · [Telefoon](docs/screenshots/mobile-demolition-tool.png).
- De onafhankelijke reviewer keurde de bediening, boekhouding en beelden goed. De huidige combinatie heeft 185 geslaagde Node-tests en bouwt in 285.882 bytes.
- Zestien gerichte browsercontroles slaagden, inclusief toetsenbord, telefoon, herladen en nul browserfouten. Met Demolish actief verschoof een echte sleepbeweging de kaart 48 px horizontaal en 24 px verticaal zonder financiële of bouwkundige wijziging. Een volgende klik sloopte het bedoelde pad en werkte de bezoekersroutes bij.

## Veilige sluiting na herladen · 7 december 2026, 01:12 CET

- Merge 32 `b98d734` staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47720255173).
- Een geopend park gebruikt bij herladen en opnieuw testen dezelfde controles op aankomstsnelheid, railafstand en G-belasting als bij openen. Een oude save met een gemeten aankomst van 12,11 m/s bewaart de sluiting met de reden. Baan, dag en €2.500 kas blijven gelijk. [Desktop](docs/screenshots/rejected-saved-park.png) · [Telefoon](docs/screenshots/mobile-rejected-saved-park.png).
- Vóór de fix faalden drie van vijf browsercontroles. Op de huidige build slaagden alle zes gerichte controles, inclusief een geldig park dat open blijft en een airtimedoel dat de sluitingsmelding intact laat. 185 Node-tests, 285.970 bytes.

## Alleen het betaalde park wijzigen · 7 december 2026, 01:17 CET

- Merge 33 `16c6059` staat live met de controles bij herladen en hertesten. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47721170791).
- In een gratis gedeelde proefrit blijft de betaalde parkdag behouden. Onderhoud, ticketprijs, bouwen en slopen vragen eerst om overname. De rit zelf blijft vrij te testen. [Onderhoud geweigerd](docs/screenshots/shared-preview-operations.png) · [Sloopmelding op telefoon](docs/screenshots/mobile-shared-preview-operations.png).
- In dezelfde proef blijft de betaalde kas op €3.303,53 en slijtage op 16,95%. Na overname boekt de onderhoudsknop €62,29 en daalt de slijtage naar nul. Vijf controles faalden vóór de wijziging. Daarna slaagden zes van zes op de geïntegreerde build, inclusief nul browserfouten. 185 Node-tests, 286.539 bytes.

## G-krachten op de gekozen plek · 7 december 2026, 01:22 CET

- Merge 34 `ada2efb` staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47721885702).
- De grafiek toont de afstand en beide getekende krachten bij de huidige cursor. Op desktop staat bij 158,5 m −1,12 G verticaal. Op telefoon staat bij 346,5 m +1,68 G verticaal en +0,09 G lateraal. Beide meetpunten komen uit de echte standaardrit. [Desktop](docs/screenshots/force-sample-test.png) · [Telefoon](docs/screenshots/mobile-force-sample-test.png).
- Muis en pijltjestoetsen gebruiken hetzelfde meetpunt. Een nieuwe test gaat terug naar 0,0 m en een baanwijziging wist de uitlezing. De drie gerichte browsertests zijn groen op de geïntegreerde bouw van 287.245 bytes. 185 Node-tests en onafhankelijke code- en beeldreview groen.

## Testrit met een oudere HTML-pagina · 7 december 2026, 01:30 CET

- Merge 35 `7d12848` is uitgerold. In de eerder gebruikte browsertab kwam de HTML vers binnen terwijl Chrome JavaScript uit de cache gebruikte. De nieuwe uitlezing bleef leeg. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47722246445).
- De omgekeerde combinatie is lokaal getest met de vorige HTML en de nieuwere JavaScript-bestanden. Vóór de fix gaf die combinatie fouten bij laden en testen. Met de uitlezing optioneel voltooit dezelfde echte klik de standaardrit met 885 meetpunten en verschijnt de bevestiging zonder browserfouten. Ook de permanente gedragstest is rood en daarna groen gedraaid.
- De huidige pagina toont de uitlezing bij 320 px binnen het scherm. De compatibiliteitsfix laat die weergave intact. De releaseverpakking met één versiepad per bouw wordt apart geverifieerd.

## Railconflict op de kaart · 7 december 2026, 01:33 CET

- Merge 36 `81c68d0` staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47722981965).
- De ruit op de kaart markeert waar de twee gemeten railsegmenten het dichtst bij elkaar komen. De kruisingsbaan geeft 925 meetpunten, een voltooide testrit en een railafstand van 0,000 m bij onderdelen #3, #4, #9 en #10. De baan blijft gesloten. [Desktop](docs/screenshots/rail-conflict-map.png) · [Kaart en grafiek op telefoon](docs/screenshots/mobile-rail-conflict-map.png).
- De browserproef vond op de vorige versie geen ruit. Op de nieuwe bouw slaagden de vier gerichte controles. De veilige controlebaan opent zonder markering. 185 Node-tests, 288.682 bytes.

## Bezoekersgroepen op de kaart · 7 december 2026, 01:39 CET

- Merge 37 `0f9ff35` met de railmarkering staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47723536640).
- De 75 bezoekers op de eerste parkdag zijn verdeeld over 27 families, 22 sensatiezoekers, 15 rustige bezoekers en 11 studenten. De bewegende bezoekers gebruiken diezelfde verdeling, ook na herladen. Zeven browsercontroles en 185 Node-tests zijn groen op de geïntegreerde bouw van 290.202 bytes. [Desktop](docs/screenshots/park-cohort-crowd.png) · [Telefoon](docs/screenshots/mobile-park-cohort-crowd.png).
- De kandidaat vóór de railmarkering verwerkte 5.000 synthetische bezoekers in elk van 720 productieframes bij 60,01 fps. Alle bezoekers telden mee in de weergave. De posities veranderden, p95-tekentijd was 1,40 ms en er waren nul gemiste frames of lange taken. De beelden van de gewone parkdag tonen bezette cellen. De browsertest controleert de aantallen per groep.

## Terug naar het eigen park · 7 december 2026, 01:43 CET

- Merge 38 `32f488b` met de bezoekersgroepen staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47723790084).
- **Return to my park** staat naast **Run test** in een gedeelde preview. De knop herstelt het opgeslagen park, of opent het startpark als er geen opslag is. [Desktop](docs/screenshots/shared-preview-return.png) · [Telefoon](docs/screenshots/mobile-shared-preview-return.png).
- Een echte tik op 390 px herstelt dag 2, €3.303,53, 75 bezoekers en het geopende park. De bestaande opslagbytes blijven gelijk, de overige URL-parameters en het fragment blijven behouden. Ook 320 px toont de volledige knop. Twee gedragstests faalden vóór de wijziging. Beide slagen nu, inclusief nul browserfouten. 185 Node-tests, 290.814 bytes.

- Release 38 zelf haalde met 5.000 synthetische bezoekers 60,00 fps over 720 frames, 44–45 bezette cellen en 0,60 ms p95-tekentijd. Geen gemiste frames, lange taken of browserfouten. De zeven openbare startproeven hadden een mediaan van 452,3 ms tot de echte testklik. De eerste klik kwam na 1.047 ms. Alle zeven ritten eindigden met 885 meetpunten.

## Laatste dagafrekening behouden · 7 december 2026, 01:51 CET

- Merge 39 `6566576` staat live met **Return to my park**. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47724944022).
- De laatste gespeelde dag blijft in Finances staan bij een prijswijziging, onderhoud en herladen. De factuur van de lancering noemt nog steeds €14,04 capaciteit en €579,42 dagwinst. Het onderhoud van €60,68 gaat in het cumulatieve overzicht, met €518,74 totale winst. [Desktop](docs/screenshots/last-operating-day.png) · [Telefoon](docs/screenshots/mobile-last-operating-day.png).
- Twee gerichte controles faalden vóór de wijziging en slagen nu, ook voor een oudere opslag die de oorspronkelijke dagafrekening nog bevat. De geïntegreerde bouw bevat 291.250 bytes en alle 185 Node-tests zijn groen.

## Eén runtimeversie per uitrol · 7 december 2026, 02:02 CET

- Merge 40 `30cbb8b` met de dagafrekening staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47725218701).
- Een warme openbare browsertab kreeg de nieuwe HTML en hergebruikte de oude versies van `app.js` en `park.js`. Daardoor ontbrak de nieuwe dagafrekening. De nieuwe HTML wijst alle stijl- en moduleverzoeken naar één inhoudsversie.
- De Chrome-proef wisselt twee builds op hetzelfde adres zonder de cache te wissen. Alleen een wijziging in een afhankelijkheid volstaat om alle actieve URL’s te vernieuwen. De proef laadt ook de vorige versie en de oudere ongenummerde HTML uit het nieuwe pakket. 13 browsercontroles en 206 Node-tests geslaagd.
- De actieve build bevat 291.300 bytes. De eerste overgang bevat 556.043 bytes inclusief de vorige ongenummerde bestanden, gecontroleerd met een lokale Git-kloon op diepte 32. De hele uitrol past binnen 1.000.000 bytes en het pakket weigert ontbrekende historie, ongeldige koppelingen of beschadigde bestanden.
- Tien nieuwe referentiebeelden komen van build `f18345c4c22b905c`, met nul browserfouten. [Bouwen](docs/screenshots/build.png) · [Testrit](docs/screenshots/test.png) · [Parkdag](docs/screenshots/park.png) · [Telefoongrafiek](docs/screenshots/mobile-test-plot.png).

## Herstartbare browsertests · 7 december 2026, 02:21 CET

- Merge 41 `2e1c0b0` staat live. Een warme Chrome-tab laadde alle tien onderdelen van runtime `f18345c4c22b905c`. De vorige ongenummerde module bleef beschikbaar. Op 390 px slaagden een echte testrit en terugkeer naar het opgeslagen park. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47727653054).
- De huidige browserproef verdeelt 109 unieke controles over 22 afzonderlijke Chrome-sessies. Alle groepen zijn groen. De uitslag bevat de runtimeversie en HTML-hash. Een afgebroken sessie zet de eindstatus op rood. De nieuwe gedwongen debuggerfout laat zien dat het eigen Chrome-proces wordt opgeruimd. Alle 207 Node-tests zijn groen.
- De productieproef verwerkte 5.000 synthetische bezoekers over 720 normale animatieframes bij 60,01 fps en 0,70 ms p95 tekentijd. De zeven openbare startproeven hadden een echte testklik na mediaan 433,6 ms en maximaal 1.052,4 ms. Alle ritten leverden 885 meetpunten.

## Toetsenbordfocus in de tijdlijn · 7 december 2026, 02:25 CET

- Merge 42 `33d41b7` met 109 browsercontroles in 22 afzonderlijke sessies staat live. Ook de 13 cachecontroles en de set van tien referentiebeelden zijn groen. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47728742011).
- Enter houdt de focus op het geselecteerde baanonderdeel. Delete verwijdert het onderdeel en focust de rij die zijn plaats inneemt. Na het laatste verwijderbare onderdeel blijft het eerste station bereikbaar en beschermd. [Desktopfocus](docs/screenshots/timeline-keyboard-focus.png) · [Telefoon na verwijderen](docs/screenshots/mobile-timeline-keyboard-focus.png).
- Vóór de wijziging faalden de twee nieuwe focuscontroles. Nu slagen alle zes browsercontroles voor de tijdlijn, zonder browserfouten. De geïntegreerde bouw van 291.826 bytes slaagt voor alle 207 Node-tests.

## Historische Pages-bestanden uit de juiste uitrol · 7 december 2026, 02:29 CET

- Merge 43 `64ba6af` met toetsenbordfocus staat live. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47728989398).
- Pages bewaart bestanden vanaf de vorige GitHub-tip van main. In een lokale Git-proef miste een oudere ongenummerde pagina haar bestanden wanneer meerdere tussencommits tegelijk werden gepusht. Die vorige versie blijft nu beschikbaar.
- Een oude build levert alleen bestanden uit zijn eigen modulelijst, ook als daarin een submap staat. De twee nieuwe Git-proeven faalden vóór de reparatie. Nu slagen alle 209 Node-tests en 13 Chrome-cachecontroles. De actieve build blijft 291.826 bytes.

## Terugkoppeling op kleine telefoons · 7 december 2026, 02:34 CET

- Merge 44 `435bbc2` met de historische modulelijst staat live. Via de openbare site houdt Enter op 390 px de focus op het gekozen baanonderdeel in de gedeelde preview. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47729406667).
- De bestaande statusbalk blijft zichtbaar tijdens scrollen. Op 390 en 320 px behouden echte tikken op Demolish de opgeslagen parkgegevens. De snelheidsmelding op 320 px toont 12,11 m/s op twee regels.
- Een echte scroll naar het pagina-einde liet de Goal-kaart vóór de tweede correctie deels achter de balk. Nu ligt de hele kaart erboven, met 57 px ruimte. Vier gerichte browsercontroles en 209 Node-tests zijn groen. De actieve bouw bevat 292.186 bytes. [Demolish op telefoon](docs/screenshots/mobile-park-action-status.png) · [Openingsmelding en Goal op 320 px](docs/screenshots/mobile-terminal-action-status.png).

## Vier parkdoelen in één opgeslagen park · 7 december 2026, 02:45 CET

- Merge 45 `32ea412` met mobiele parkfeedback en merge 46 `e492839` met de walkthrough staan live. [Mobiele feedback](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47729963168) · [Walkthrough](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47730674301).
- De browser bouwt de baan en plaatst voorzieningen via de gewone bediening. Op dag 6, na €143,80 onderhoud, ontvangt het park 235 bezoekers. Na herladen zijn alle vier doelen voltooid en staat er €11.429,06 in kas. De opslagbytes blijven gelijk. Vijf browsercontroles en 209 Node-tests zijn groen. [Zo speel je de vier doelen](README.md#complete-all-four-park-goals) · [Desktop](docs/screenshots/all-park-milestones.png) · [Telefoon](docs/screenshots/mobile-all-park-milestones.png).
- De openbare site toont op 390 px de Demolish-melding in de vaste balk. De bestaande opslag bleef op dag 3 met €3.896,59.

## Gelijktijdig starten met JavaScript laden · 7 december 2026, 02:45 CET

- De gebouwde HTML start de negen JavaScript-verzoeken direct. De modulelijst volgt dezelfde versie als de stylesheet en het startscript. De actieve bouw telt 292.874 bytes. Alle 212 Node-tests en 13 warme-cachecontroles zijn groen.
- In zeven gepaarde lokale proeven met 80 ms nagebootste vertraging per verzoek daalde de mediane tijd tot de echte testklik van 422,9 naar 307,4 ms. Beide varianten gebruikten tien deelverzoeken. De openbare meting volgt nadat GitHub Pages deze build aanbiedt.

- Merge 47 `88d662d` staat live. Alle negen modules en de stylesheet startten in dezelfde milliseconde in de openbare browsertab. De zeven openbare testklikken kwamen na mediaan 330,0 ms en maximaal 981,4 ms, tegenover 433,6 en 1.052,4 ms in de vorige meting. Alle zeven ritten leverden 885 meetpunten. Het laatst waargenomen testresultaat verscheen na 1.025,4 ms. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47730979985).

## G-krachten via de toetsenbordschuif · 7 december 2026, 02:48 CET

- De rechter- en bovenpijl kiezen het volgende meetpunt. De linker- en onderpijl kiezen het vorige. De zichtbare afstand en beide getekende G-waarden staan ook in de waarde van de schuifregelaar. Bij afspelen past die waarde pas weer aan bij pauze of einde. [Desktop](docs/screenshots/force-chart-slider.png) · [Telefoon](docs/screenshots/mobile-force-chart-slider.png).
- Zeven echte browsercontroles slagen. Chromium rapporteert de rol, het bereik en de numerieke positie via de toegankelijkheidsboom. De test vergelijkt de geschreven waarde met de zichtbare tekst. Uitgesproken schermlezertekst is niet beluisterd. Alle 212 Node-tests zijn groen.

- Merge 48 `625c83a` staat live. Op de openbare site schoof de bovenpijl de meting op 390 px van index 141 naar 142. Zowel de zichtbare meting als de schuifwaarde tonen 71,0 m, +2,03 G verticaal en +0,00 G lateraal. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47731437139).

## Bezoekersanimatie pauzeert buiten beeld · 7 december 2026, 02:50 CET

- In de browser op 390 px blijven de posities stil zodra de kaart buiten beeld is. Na terugscrollen loopt dezelfde groep verder. Alle 75 bezoekers, dag 2, €3.303,53 en de geopende toestand blijven behouden. De oude versie bleef bij afwezig beeld stappen uitvoeren.
- De gebouwde kandidaat verwerkte 5.000 synthetische bezoekers in elk van 720 desktopframes, bij 60,00 fps en 0,70 ms p95-tekentijd. Geen gemiste frames of lange taken. Twee gerichte browsercontroles en 212 Node-tests zijn groen.
- De afzonderlijke openbare startproef op 390 × 844 px met runtime `61f8ec2d18ef589f` gaf een testklik na mediaan 313,1 ms en maximaal 917,7 ms. Alle zeven resultaten waren zichtbaar binnen 962,3 ms.

- Merge 49 `b0aac78` is uitgerold met runtime `205e88f7aefff71f`. De volledige uitrol beslaat 828.195 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47731757865).

## Afrekening na de eerste bewerking van een gedeelde baan · 7 december 2026, 02:54 CET

- De melding gebruikt dezelfde verrekening met de eigen betaalde baan als de opgeslagen kas. Wissen levert in de proef €6.200 terug, een station toevoegen kost €1.500, een station verwijderen kost €300 en een gelijkwaardige vervanging verandert de kas niet.
- Vier gedragscontroles faalden op de oude bedragen. Na de reparatie slagen de vier controles plus de foutcontrole van de browser. [Desktopteruggave](docs/screenshots/shared-edit-refund.png) · [Telefoon met afschrijving](docs/screenshots/mobile-shared-edit-charge.png).

- Merge 50 `bd38240` is uitgerold. Alle vijftig first-parent merges vanaf de uitgangssituatie hebben een geslaagde Pages-run. De volledige uitrol meet 830.539 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47732103249).
- De openbare bezoekersteller op 390 px bleef op 58.740 verwerkte stappen toen de kaart buiten beeld ging. Na terugscrollen ging de teller verder. In dat opgeslagen park bleven €3.896,59, 60 bezoekers en dag 3 behouden.

## Korte bezoekstops bij voorzieningen · 7 december 2026, 02:58 CET

- Sommige bezoekers houden kort stil op een verbonden pad naast een kraampje of attractie die bij hun groep past. Het verwijderen van het kraampje laat de huidige bezoekers verder gaan. Terugplaatsen herstelt de stops. [Desktop](docs/screenshots/visitor-amenity-stop.png) · [Telefoon](docs/screenshots/mobile-visitor-amenity-stop.png).
- De browserproef behield dezelfde 75 bezoekers en betaalde de normale €125 bij sloop en €250 bij nieuwbouw. De geïntegreerde bouw slaagt voor 217 Node-tests. In de brede test met echte animatieframes telden alle 5.000 synthetische bezoekers mee in elk van 720 frames bij 60,01 fps. De p95-tekentijd was 0,50 ms, met nul gemiste frames en lange taken.

- Merge 51 `cf012d7` staat live. Op 390 px stopten twee van de 60 bezoekers tegelijk bij het bereikbare kraampje. Het opgeslagen park bleef op dag 3 met €3.896,59. De volledige uitrol meet 835.435 bytes. Dertien cachecontroles en tien referentiebeelden zijn groen. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47732439049).

## Onderbroken route naar een voorziening · 7 december 2026, 03:08 CET

- Facilities noemt de eerste onbereikbare voorziening met haar tegel en telt eventuele andere. Na het terugleggen van een pad naar de ingang verdwijnt de melding. [Desktop](docs/screenshots/disconnected-amenity.png) · [Telefoon](docs/screenshots/mobile-disconnected-amenity.png).
- De browsertest verwijdert pad (2, 0), laat het snackkraampje op (2, 1) staan en vindt dezelfde melding na herladen. De volgende parkdag na herstel geeft hetzelfde bezoek en dezelfde dagkosten als de ononderbroken controle. Sloop en herstel kosten netto €5. Vijf controles faalden op de vorige bouw. Op de nieuwe bouw slagen alle acht, inclusief leesbaarheid bij 1440 en 390 px en nul browserfouten.

- Merge 52 `4d600a9` staat live met 217 geslaagde Node-tests. De acht browsertests slagen ook op de openbare HTTPS-site. Het volledige Pages-pakket meet 841.406 bytes. De openbare telefoonweergave op 390 px laadde het gespeelde park op dag 3 met €3.896,59 en 60 bezoekers. De verbonden voorzieningen leverden geen waarschuwing op. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47734742442).

## Focus bij delen met een geweigerd klembord · 7 december 2026, 03:21 CET

- Enter op Share track behoudt de focus nadat de browser de gewone klembordtoegang weigert. Wie vóór de vertraagde weigering naar Help tabt, houdt daar de focus. Vóór de fix verdwenen beide focusposities. Alle zes gerichte browsercontroles slagen nu. De link blijft hetzelfde en de opslagbytes blijven gelijk. [Desktop](docs/screenshots/share-keyboard-focus.png) · [Telefoon](docs/screenshots/mobile-share-keyboard-focus.png).

- Merge 53 `562fb46` staat live. Alle zes Share-controles slagen ook tegen de openbare HTTPS-site, met behoud van de exacte opslagbytes. Het volledige uitrolpakket meet 847.372 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47735083133).

## Browserproeven op de openbare site · 7 december 2026, 03:28 CET

- De bestaande Chrome-proeven kunnen nu de volledige HTTPS-URL van de gepubliceerde game controleren. Een onbereikbare externe URL levert een fout op zonder lokale ontwikkelserver te starten. De controletests voor een lokaal doel blijven groen.
- De openbare controles tellen vijf geslaagde stappen voor gedeelde bewerkingen, twee voor bezoekstops, acht voor de padmelding en zes voor Share. De brede lokale gecombineerde proef omvat 143 geslaagde controles in 30 groepen en alle 129 controles uit de vorige set.

- Merge 54 `ca31d3a` staat live. De app laadt dezelfde runtime `5e67c9ded33ab90d`. Het volledige pakket blijft 847.372 bytes en bevat twee eerdere runtimes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47736384567).

## Sneltoetsen wanneer Help openstaat · 7 december 2026, 03:35 CET

- Ctrl+Z en Ctrl+Y veranderen het park niet zolang How to play openstaat. De gewone Escape sluit Help. Daarna werken de sneltoetsen weer. De drie controles die op de oude bouw faalden, slagen nu. De zeven gerichte browsercontroles vergelijken onder meer de baan, kas, opslagbytes en focus. [Desktop](docs/screenshots/help-keyboard-focus.png) · [Telefoon](docs/screenshots/mobile-help-keyboard-focus.png).

- Merge 55 `1bcb3af` staat live. Alle zeven Help-controles slagen ook op de openbare site. Op 390 px herstelde die hetzelfde geopende park met 60 bezoekers, dag 3 en €3.896,59. Het volledige uitrolpakket telt 849.026 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47736715726).

## Baanbouw in de cumulatieve financiën · 7 december 2026, 03:47 CET

- Baanbouw, terugbetalingen en undo en redo boeken dezelfde bedragen in de kas en in Other. Openen of bewerken van een gedeelde baan gebruikt het prijsverschil met de eigen betaalde baan. Een geweigerde aankoop laat beide standen en de opslagbytes intact. Eerdere bedragen uit bestaande saves blijven bewaard.
- Na de bouw van de lanceerbaan blijft €2.200 bouwteruggave in Other staan. De dagbon vermeldt €14,04 capaciteit binnen €14,21 stroom en €579,42 dagwinst. De cumulatieve winst is €2.779,42 en daalt na €60,68 onderhoud naar €2.718,74. De originele dagbon blijft zichtbaar. [Desktop](docs/screenshots/last-operating-day.png) · [Telefoon](docs/screenshots/mobile-last-operating-day.png).
- De zeven nieuwe of aangescherpte controles voor betaalde bewerkingen, delen en de lanceerafrekening faalden op de oude bouw. De vernieuwde kandidaat slaagt voor 139 browsercontroles in 29 groepen. Alle 220 Node-tests zijn groen op de latere integratie met Help en de HTTPS-proeven.
- De exacte samengestelde runtime `09cbf3f62d878a50` slaagt voor 145 controles in 30 groepen. De bestaande undo-controle voor gedeelde banen vergelijkt nu ook het grootboek. De referentieproef heeft tien actuele beelden en nul browserfouten. Het geteste Pages-pakket meet 849.777 bytes inclusief twee oudere runtimes.

- Merge 56 `7046b35` staat live. Alle 31 bestanden van de uitrol komen byte voor byte overeen met de preflight. De openbare tijdlijnproef slaagt voor zeven controles en de terminalproef voor 21. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47739686010).

## Openingsvoorwaarde direct bij de testrit · 7 december 2026, 04:04 CET

- Een voltooide testrit meldt meteen waarom het park gesloten moet blijven. De gedeelde lanceerbaan finisht met 12,11 m/s bij een grens van 3 m/s. Een andere voltooide baan meldt dat de G-belasting te hoog is. De meting en de afspeelknop blijven beschikbaar. [Desktop](docs/screenshots/test-before-opening-refusal.png) · [Telefoon](docs/screenshots/mobile-test-before-opening-refusal.png).
- Beide nieuwe controles faalden op de vorige runtime. De vernieuwde terminalproef slaagt voor alle 22 controles, inclusief veilige opening, geweigerde overname zonder geld- of opslagwijziging, oude onveilige saves en de bestaande toets voor stoppen.

- Merge 57 `8bba768` staat live. De 23 openbare terminalcontroles slagen met runtime `38519662dd7e129c`. Op 390 px is de melding na Run test zichtbaar. Return to my park herstelt dag 3, 60 gasten en €3.896,59 met dezelfde opslagbytes. Alle 31 openbare spelbestanden komen overeen met het pakket van 850.403 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47740427780).

## Openbare runtime en G-krachten onafhankelijk narekenen · 7 december 2026, 04:14 CET

- De browsertest vergelijkt bij iedere groep zowel de eerste als de tweede paginalading met de volledige lijst spelbestanden. Een ontbrekende afhankelijkheid of een versiewissel tussen de twee ladingen levert een fout op. De cacheproef ging van 13 naar 15 geslaagde controles. Een Chrome-proces waarvan de debugger niet antwoordt wordt binnen de eigen tijdslimiet opgeruimd.
- De herhaalbare 4.300-banenproef rekent nu de getekende verticale en laterale G terug naar de ongebankte assen en bepaalt de langsbelasting onafhankelijk uit snelheids- en hoogteverschillen. Alle 14.751.636 regels slagen. De grootste gemeten afwijking in de onafhankelijke controle was 1,3 × 10⁻¹³ G.
- In de combinatie met de veertiendaagse speelproef slagen 154 browsercontroles in 31 groepen en 221 Node-tests. Alle 145 eerdere browsercontroles zijn behouden. De 31 groepen zagen bij beide navigeerstappen dezelfde volledige runtime.

- Merge 58 `71a05c3` staat live met dezelfde speelruntime en een pakket van 850.403 bytes. De onafhankelijke controles voor de browserlading en de G-krachten staan in main. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47741023729).

## Bevestiging na herstel van een open park · 7 december 2026, 04:16 CET

- Een veilig hersteld park meldt dat het open is. Dag, gasten, kas, grootboek, bewaarde baan, geteste meetpunten en de opslagbytes blijven gelijk. Een ongeldige gedeelde link houdt zijn waarschuwing. Een onveilig opgeslagen park krijgt de sluitingsreden. [Desktop](docs/screenshots/restored-open-park.png) · [Telefoon](docs/screenshots/mobile-restored-open-park.png).
- Op de oude runtime faalde alleen de nieuwe bevestiging. De test met de herstelde melding, gedeelde voorvertoning, terminal- en telefoonfeedback leverde samen 48 geslaagde controles met versiecontrole op.
- Merge 59 `1e3c3de` staat live. De openbare telefoonweergave op 390 px toont de herstelmelding voor het geopende park op dag 3 met 60 gasten en €3.896,59. Alle 315 meetpunten van die baan zijn terug en de opslaghash is gelijk. Alle 31 openbare spelbestanden komen overeen met het uitrolpakket van 851.168 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47741325510).

## Twee betaalde parken over veertien dagen · 7 december 2026

- De permanente browserproef bouwt twee afzonderlijke banen, test en opent beide met een prijs van €10 en kiest onderhoud zodra slijtage boven 55% komt. Beide parken herstellen hun exacte opslagbytes na herladen. De proef gebruikt de normale knoppen. De uitslagen tellen alle dagbezoeken bij elkaar op en meten de kasgroei vanaf opening.
- De gematigde baan met een piek van +2,90 G verwerkt 2.022 bezoeken, boekt €21.620,17 exploitatiewinst en geeft €902,81 uit aan onderhoud. Op de laatste dag komen 179 gasten. [Desktop](docs/screenshots/park-balance-moderate-desktop.png) · [Telefoon](docs/screenshots/park-balance-moderate-mobile.png).
- De baan met een piek van +5,73 G verwerkt 1.386 bezoeken, boekt €14.365,83 exploitatiewinst en geeft €1.046,64 uit aan onderhoud. Op de laatste dag komen 134 gasten. De kas groeit in dit park 33,6% minder tijdens de exploitatie. [Desktop](docs/screenshots/park-balance-high-g-desktop.png) · [Telefoon](docs/screenshots/park-balance-high-g-mobile.png).
- De regels in Finances bevatten ook de oorspronkelijke bouwkosten van €1.200 en €700. De getoonde cumulatieve winst is daardoor respectievelijk €20.420,17 en €13.665,83. De lokale run met versieverificatie slaagt voor alle negen controles. De vier beelden zijn rechtstreeks bekeken en komen byte voor byte overeen met de testopnamen.
- De volledige proef op GitHub Pages slaagt voor 186 controles in alle 31 groepen, met 155 gedrags- en foutcontroles en 31 versiecontroles. Beide ladingen per groep zagen de tien spelbestanden onder `b0235431c0af4534`. Er waren geen dubbele controles, ontbrekende bestanden of browserfouten.

## Opstartmeting van de openbare release · 7 december 2026, 04:33 CET

Per formaat zijn zeven gewone testritten vanaf een navigatie met uitgeschakelde browsercache uitgevoerd. Elke testrit geeft 885 meetpunten zonder browserfout. De eerste navigatie gebruikt een verse Chrome-profielmap. De latere navigaties in die reeks kunnen dezelfde netwerkverbinding hergebruiken.

| Openbare weergave | Eerste paint mediaan / max | Vertrouwde testklik mediaan / max | Testritresultaat mediaan / max |
| --- | ---: | ---: | ---: |
| 1440 × 900 | 280 / 480 ms | 314,7 / 646,8 ms | 361,5 / 690,8 ms |
| 390 × 844 | 268 / 728 ms | 314,6 / 880,1 ms | 357,7 / 924,3 ms |

De lokale bouw geeft maxima van 78,2 ms en 78,4 ms tot dezelfde klik. Beide doelen laadden runtime `b0235431c0af4534`. De lokale rapporten staan in `.night/startup-release59-desktop.json` en `.night/startup-release59-mobile.json`.

De afzonderlijke stressproef met diezelfde bouw liet alle 5.000 synthetische bezoekers bewegen en meetellen voor de kaart in elk van 720 normale animatieframes. Gemeten op een Apple M3 Pro met Chrome 158 is dat 60,00 fps met 1,10 ms p95-tekentijd, nul gemiste frames en nul lange taken. Het spelmodel beperkt normale parkdagen tot 450 gasten. Het lokale meetrapport staat in `.night/guest-benchmark-release59.json`.

- Merge 60 `a6ee7d0` staat live met 221 geslaagde Node-tests. De 60 first-parent merges hebben elk een geslaagde Pages-uitrol. De 31 openbare bestanden zijn byte voor byte gelijk aan het pakket van 851.168 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47743244630).

## Tien vaste referentiebeelden · 7 december 2026

- De tien browseropnamen tonen bouwen, een gemeten testrit, exploitatie, de vier telefoonweergaven, een gewiste baan, terugrollen en een gedeelde voorvertoning boven een betaald park. Alle bestanden komen overeen met de opnamehashes. In de proef waren geen browserfouten of ontbrekende beelden.
- In de telefoonbeelden is de vaste statusregel leesbaar bij bouwen, onderdelen en testrit. Het gedeelde ontwerp toont de betaalde kas van €3.100, Other −€600 en Profit €600. De nieuwe en bewaarde beelden zijn rechtstreeks vergeleken met de vorige publicatie. [Bouwen](docs/screenshots/mobile-build.png) · [Testrit](docs/screenshots/mobile-test-plot.png) · [Gedeeld ontwerp](docs/screenshots/shared-preview.png).
- Op de openbare site past Help ook binnen 320 × 568 px. De sluitknop was zichtbaar en had de focus. Escape sloot het venster en gaf de focus terug aan How to play. Het open park en zijn kas bleven gelijk.
- Merge 61 `2b2348d` staat live. Het Pages-pakket is byte voor byte gelijk aan dat van merge 60. De herhaalde cacheproef slaagt voor alle 15 controles, inclusief een oude pagina die na een uitrol haar volledige runtime laadt. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47743750776).

## Lege gedeelde link · 7 december 2026

Een URL met `?track=` meldt dezelfde ongeldige-linkwaarschuwing als een beschadigde code. Het eigen veilige park herstelt met de geteste baan en de oorspronkelijke opslagbytes. Op de vorige build slaagde de nieuwe controle niet, omdat die alleen de gewone herstelmelding liet zien. Alle elf controles slagen op de kandidaat, inclusief de gewone herlading en het behoud van de query en het fragment. [Desktop](docs/screenshots/empty-shared-link-desktop.png) · [Telefoon](docs/screenshots/empty-shared-link-mobile.png).

- Merge 62 `99e5e4b` staat live. Alle 221 Node-tests, 51 gerichte lokale browsercontroles en 15 cachecontroles slagen. Op de openbare site slagen de elf starter-day-controles met runtime `b0c25f2da365caad`. Het openbare pakket telt 851.500 bytes en alle 31 bestanden komen overeen.
- Op 390 px past de waarschuwing in beeld terwijl het opgeslagen park open blijft op dag 3, met 60 gasten, €3.896,59 en 315 meetpunten. Met de gewone URL verschijnt opnieuw de herstelmelding. De opslaghash is bij beide navigaties gelijk. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47745068887).

De opstartmeting op `99e5e4b` gaf zeven geslaagde ritten per formaat op Pages en zeven per lokale bouw. Tot de echte testklik was de mediaan 307,7 ms op desktop en 305,1 ms op telefoon. De maxima waren 1.087,1 ms en 844,0 ms. De eerste desktopnavigatie gaf pas na 1.048 ms de eerste paint. Bij de zes volgende pogingen lag de klik tussen 296,4 en 315,4 ms. Lokaal bleven de maxima op 91,7 en 88,1 ms. Het doel van één seconde werd op Pages bij 13 van 14 klikken gemeten. De rapporten staan in `.night/startup-release62-desktop.json` en `.night/startup-release62-mobile.json`.

Op dezelfde build verwerkte de normale kaartanimatie alle 5.000 synthetische bezoekers in elk van de 720 frames. De stressproef mat 60,01 fps, 0,90 ms p95-tekentijd, nul gemiste frames en nul lange taken. De normale parklimiet blijft 450 gasten. Het bewijs staat in `.night/guest-benchmark-release62.json`.

## Opslagbewijs bij de vaste gedeelde opname · 7 december 2026

De vaste gedeelde opname toont het betaalde kasbedrag van €3.100 en controleert alle 903 opslagbytes. In de proef met een tijdelijke bouw die één euro uit de opslag haalde, keurde de oude opnamescriptversie alle tien gevallen goed. De aangescherpte versie stopte bij dat geval, met negen eerdere geslaagde opnamen en de twee verschillende opslaghashes. Op de echte speelbouw slagen alle tien gevallen zonder browserfouten. De opname met de voorvertoning komt byte voor byte overeen met het gepubliceerde beeld. [Gedeeld ontwerp](docs/screenshots/shared-preview.png).

De drie opnamen van de voorvertoning boven een betaald park tonen weer de actuele bediening. Op desktop staan Return to my park, de gemeten G-grafiek en de behouden factuur van dag 1 samen in beeld. Op de telefoon blijven de onderhoudsmelding en de sloopmelding leesbaar tijdens scrollen. Beide geweigerde acties behouden de betaalde opslagbytes. [Desktop](docs/screenshots/shared-preview-operations.png) · [Telefoonbediening](docs/screenshots/mobile-shared-preview-controls.png) · [Sloopmelding met grafiek](docs/screenshots/mobile-shared-preview-operations.png).

Merge 63 `c77015b` staat live met het pakket van 851.500 bytes. De tien referentieopnamen en vijftien cachecontroles slagen op de merge. De volledige openbare browserproef op `99e5e4b` laadde dezelfde runtime in 31 groepen en slaagde voor alle 187 controles, inclusief de beide ladingen per groep. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47748322602).

## Actuele dagafrekening en railwaarschuwing · 7 december 2026

Na drie gespeelde dagen ontvangt het starterpark op dag 3 precies 100 gasten. De dagomzet is €1.114,30 en de dagwinst €1.075,44. Het park begint dag 4 met €5.468,33 en €2.968,33 cumulatieve winst. Beide vernieuwde opnamen tonen het huidige overzicht van vier doelen. De telefoonopname van het railconflict toont de markering en de volledige weigering onder aan het scherm. De baanstukken liggen 0,000 m uit elkaar bij een vereiste 2,5 m. [Desktopfinanciën](docs/screenshots/returning-visitors-park.png) · [Telefoonfinanciën](docs/screenshots/mobile-returning-visitors.png) · [Railconflict](docs/screenshots/mobile-rail-conflict-map.png).

De drie beelden zijn vergeleken met de vorige publicatie. Merge 64 `2d33d4f` staat live. Alle 31 openbare spelbestanden komen overeen met het pakket van 851.500 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47749047031).

## Delete en Backspace op de gefocuste tijdlijnstap · 7 december 2026

Met Drop geselecteerd en de focus op Remove bij Brake run verwijderde Delete voorheen Drop. Backspace op een Remove-knop zonder geselecteerde stap deed niets. Beide toetsen verwijderen nu de stap van de gefocuste knop. De Delete-proef houdt Drop en Air-time hill op de baan, bewaart een kas van €6.200 en Other van −€3.700, en zet de focus op de nieuwe vierde stap. De gerichte groep gaat van acht naar tien geslaagde controles. [Desktop](docs/screenshots/timeline-focused-remove.png) · [Telefoon](docs/screenshots/mobile-timeline-focused-remove.png).

## Gemeten G-kracht bij openingsweigering · 7 december 2026

De status van een voltooide maar te zware testrit noemt de gemeten kracht, afstand, het baanstuk en de grens. De Vertical loop kwam uit op +6,212 G na 187,5 m bij een grens van +6 G. De Air-time hill haalde −3,627 G na 378,5 m bij een grens van −2 G. Beide banen eindigden op 3 m/s en slaagden voor de railcontrole. Test en Open melden dezelfde oorzaak en behouden de betaalde parkopslag byte voor byte. Ook bij herstel van een onveilig opgeslagen open park krijgt de speler de meetwaarde. In een vergelijking over 720 waardencombinaties nam de veiligheidscontrole steeds dezelfde beslissing. [Desktop](docs/screenshots/measured-g-opening-refusal.png) · [Telefoon](docs/screenshots/mobile-measured-g-opening-refusal.png).

## Zichtbare bezoekers langs het ingangspad · 7 december 2026

Na één gewone parkdag heeft het starterpark 75 bezoekers in vier groepen. Voor de zes beelden is het ingangspad via de gewone bediening verlengd en is een tweede snackkraam geplaatst. De kaart is ingezoomd op de verbonden paden, waar de gekleurde bezoekerstekens op desktop en telefoon zichtbaar zijn. Het open park blijft op dag 2 staan met €2.673,53 en dezelfde groepsaantallen. Herladen behoudt alle 2.365 opslagbytes.

De live-simulatie kende op beide formaten een echte stop toe aan een rustige bezoeker bij de nieuwe snackkraam, terwijl de 74 overige bezoekers bewogen. Een stilstaand beeld toont de tekens langs het pad. De toestand voor en na de opname bewijst de stop en de beweging. De herlaadbeelden tonen de herstelde parkstatus en opnieuw zichtbare bezoekerstekens. Alle vijftien proefcontroles slagen met runtime `11682f779954b750`. [Pad op desktop](docs/screenshots/park-cohort-crowd.png) · [Pad op telefoon](docs/screenshots/mobile-park-cohort-crowd.png) · [Kraam op telefoon](docs/screenshots/mobile-visitor-amenity-stop.png) · [Hersteld park op telefoon](docs/screenshots/mobile-park-visitor-presence.png).

## Melding bij geweigerde opslag · 7 december 2026

Met een echt vol opslagquotum kost Launch €1.800 in het geopende tabblad. De kas gaat van €2.200 naar €400 en de oorspronkelijke opslag blijft byte voor byte gelijk. De status toont nu de aankoop én de waarschuwing om het tabblad open te houden. De gewone gedeelde testrit werkt zonder opslagwaarschuwing. Return to my park haalt het eerdere park terug. Na het vrijmaken van opslag slaat de volgende aankoop beide wijzigingen op en verdwijnt de waarschuwing. De volledige baan en het nieuwe kasbedrag van €0 blijven na herladen bewaard. [Desktop](docs/screenshots/save-quota-warning.png) · [Telefoon](docs/screenshots/mobile-save-quota-warning.png).

## Geverifieerde releases #65–69 · 7 december 2026

- Merge 65 `1b3fd23` staat live. Delete en Backspace werken op de gefocuste verwijderknop in de tijdlijn. De tien tijdlijncontroles slagen ook op Pages. Alle 31 bestanden komen overeen met het pakket van 851.752 bytes. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47751010058).
- Merge 66 `8956f22` staat live. De openingsweigering meldt gemeten G-kracht, afstand, baanstuk en grens. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47753062724).
- Merge 67 `6de56c8` staat live. De opstartbenchmark ondersteunt een nieuw Chrome-proces per poging met een tijdelijk profiel. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47753911820).
- Merge 68 `dfdc51b` staat live. De zes bezoekersbeelden zijn vernieuwd met zichtbare bezoekers langs het ingangspad. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47754391612).
- Merge 69 `2932d9d` staat live. De status meldt een geweigerde lokale opslag na een betaalde wijziging. [CI en uitrol](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47754806402).

De releasevolgnummers tellen uitsluitend first-parent mergecommits sinds `9ca7e40`. De rechtstreekse documentatiecommit `8b9ec35` is ook met succes uitgerold. De laatste spelrelease sluit daarmee een reeks van 69 geslaagde merges en 70 first-parent revisies met een geslaagde Pages-uitrol af. [Uitrol van de rechtstreekse documentatiecommit](https://github.com/Lucas-vdr-a11y/gravity-park/actions/runs/47708263198).

De openbare proef eindigde om 06:29:39 CET met 194 geslaagde controles in 32 groepen. De eerste en herhaalde ladingen van elke groep zagen de tien canonieke spelbestanden onder `f425a07919581a22`. Er waren geen browserfouten. Op 390 px herstelde het open park op dag 3 met €3.896,59, 60 gasten, 315 meetpunten en dezelfde opslagbytes. Het openbare pakket is byte voor byte gecontroleerd. De actieve bouw meet 304.758 bytes. De lokale bewijzen staan in `.night/final-public-grouped.log`, `.night/public-release69-final-attestation.json` en `.night/release69-public-bytes.json`.

## Opstartmeting op #65 · 7 december 2026

De opstartbenchmark kan per poging een apart Chrome-proces met een eigen tijdelijk profiel gebruiken. De proef op `1b3fd23` (runtime `bcf08d8877d8dc36`, 1366×900, 7 pogingen per modus) gaf voor Pages een mediane klik van 571,4 ms in het gedeelde proces (maximum 1.241,9 ms, 4/7 binnen 1 s). Met een nieuw proces was de mediaan 1.074,7 ms en het maximum 1.092,9 ms (0/7 binnen 1 s). Lokaal waren alle 14 klikken binnen 1 s (maximum 145,3 ms). De openbare verse verbinding met TLS kostte 189,9 tot 216,2 ms en de HTML-respons begon 92,5 tot 106,6 ms na het versturen van de aanvraag. Eén laptop, OS-DNS-cache niet gewist. Lokale rapporten `.night/startup-release65-shared-desktop.json` en `.night/startup-release65-fresh-desktop.json`.

## Opstartmeting en belastingproef op #69 · 7 december 2026

Vier lokale ontvangstbewijzen (`.night/startup-final-fresh-desktop.json`, `.night/startup-final-fresh-mobile.json`, `.night/startup-final-shared-desktop.json`, `.night/startup-final-shared-mobile.json`) meten elk 7 Pages- en 7 loopback-ritten op 1440×900 of 390×844 met uitgeschakelde cache en exacte runtime. Eén laptop, OS-DNS-cache niet gewist.

| Doel | Modus | Pages FCP mediaan / slechtst | Pages gereed mediaan / slechtst | Pages klik mediaan / slechtst | Pages <=1 s | Lokaal klik mediaan / slechtst |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1440×900 | nieuw proces | 952 / 1096 ms | 1044,4 / 1080,5 ms | 1075,7 / 1109,5 ms | 0/7 | 107,3 / 130,5 ms |
| 390×844 | nieuw proces | 820 / 1064 ms | 1036,6 / 1098,7 ms | 1068,7 / 1116,9 ms | 0/7 | 105,1 / 111,4 ms |
| 1440×900 | gedeeld proces | 280 / 1008 ms | 290,9 / 1043,9 ms | 316,1 / 1070,5 ms | 6/7 | 71,0 / 86,1 ms |
| 390×844 | gedeeld proces | 256 / 1032 ms | 286,3 / 1042,4 ms | 316,8 / 1090,3 ms | 6/7 | 73,8 / 77,6 ms |

Met een nieuw Chrome-proces bleef geen van de veertien openbare pogingen binnen één seconde. Twaalf van de veertien pogingen in een gedeeld proces haalden die grens. Op loopback duurde de langzaamste van alle 28 pogingen 130,5 ms. In een nieuw proces kostte de openbare verbinding, inclusief TLS, 187,4 tot 223,2 ms. De eerste HTML-byte volgde 92,8 tot 125,9 ms na het versturen van de aanvraag. Alle 56 pogingen laadden dezelfde tien spelbestanden. Alle 28 verse Chrome-processen zijn gestopt en hun tijdelijke profielen zijn verwijderd. Zie `.night/final-startup-provenance.json`.

In de lokale proef `.night/guest-benchmark-final.json` op release `2932d9d` verwerkte de normale kaartanimatie 5.000 gelijktijdige synthetische bezoekers in elk van 720 frames. De snelheid was 60,01 fps, de p95-tekentijd 1,30 ms. Er waren nul gemiste frames, lange taken en browserfouten. Bij gewone parkdagen simuleert het spel maximaal 450 gasten.

De acht nieuwste PNG’s op GitHub zijn byte voor byte gelijk aan de lokale opnamen. De opnameagent en hoofdagent bekeken de zes bezoekersbeelden rechtstreeks. Iceman controleerde onafhankelijk de beeldmaten, opnamehashes en gemeten beeldcellen. Nemotron opende de acht beelden vóór de provider de vergelijking afbrak. De afzonderlijke Devin-review raakte zijn gratis quotum. Een tweede volledige rechtstreekse vergelijking van de acht laatste bestanden bleef open. [Looproute](docs/screenshots/park-cohort-crowd.png) · [Herstel op telefoon](docs/screenshots/mobile-park-visitor-presence.png) · [Opslagwaarschuwing](docs/screenshots/mobile-save-quota-warning.png).

De bezoekersproef is herhaald op spelrelease `2932d9d`. Op beide schermformaten hield de proef een pauze bij de snackkraam bij, terwijl de andere bezoekers doorliepen. Na herladen tekende de kaart weer bezoekers langs het pad. Alle vijftien controles en de pixelcontrole slaagden. De 2.365 opslagbytes bleven gelijk. De lokale herhaling en de nieuwe opnamen staan in `.night/visitor-current-six/recheck-69/`.

## Gratis modelroutes en gelijktijdigheid · 7 december 2026

De inventaris van 06:55 CET telt 322 afgehandelde opdrachtdraden. De piek van 24 gelijktijdig openstaande draden viel op 6 december om 21:07:46 CET. De meting telt de tijd vanaf aanmaak tot afhandeling per draad, inclusief wachten op een model of gereedschap. Het doel van 100 tegelijk is niet gehaald.

| Provider | Afgerond | Mislukt | Onderbroken |
| --- | ---: | ---: | ---: |
| OpenCode | 101 | 10 | 2 |
| Devin | 123 | 4 | 1 |
| Command Code | 68 | 9 | 4 |

OpenCode Go leverde aanhoudend bruikbaar werk via Iceman, SubQ Savant 1.4 en Beam Contributor. OpenCode Console bereikte vaker modelgebonden quota. De korte proef over de bestaande OpenCode-catalogi telde 44 routes, waarvan 13 met bevestigde nulprijs. Drie Go-routes antwoordden. Tien bereikten hun quotum en 31 vielen buiten de prijs- of beschikbaarheidscriteria. Command Code gaf vier geslaagde CLI-proeven en leverde via Glyph Cluster, Flint 1.1 en Beam Contributor testwerk en reviews. Devin SWE-2.1 en SWE-2 Flash leverden via de standaardroute onder meer beeld- en integratiereviews. Tegen het einde meldden beide een nieuw vrij quotum na de deadline. De tabel telt opdrachtdraden. Publicatie vereiste daarna afzonderlijke acceptatie en een groene releasecontrole.

Eén eerdere gratis DeepSeek-taak startte om 20:58:58 CET. Sinds de uitsluiting door de gebruiker om 21:02:28 CET is er geen nieuwe DeepSeek-taak gestart. De bestaande taak eindigde om 21:12:39 CET. Er zijn geen accounts aangemaakt of modelcredits gekocht. De lokale routeproeven staan in `.night/probe-opencode-current.jsonl` en `.night/probe-additional-models-live.json`. De telling staat in `.night/delegated-lifecycle-final.json`.

## Afronding vanaf 07:00 CET · 7 december 2026

Om 07:00 CET zijn grote wijzigingen gesloten. De controle om 07:00:28 vond een schone `main` op `2932d9d` met de geverifieerde spelruntime `f425a07919581a22`. De resterende oplevering betreft dit nachtrapport, de statuspagina en de bijgewerkte metingen in de README. De spelbouw, bewaarde runtimes en beelden zijn bevroren. De lokale momentopname staat in `.night/freeze-state.json`.

Bij de rapportcontrole om 07:40 CET stonden 696 cycli in het lokale log. De hoogste gemeten bestandsgrootte van de projectmap en alle geregistreerde werkmappen samen was 17.002.182.646 bytes (17,00 GB). Geen meting ging boven 50 GB. Eén test in een lokale kandidaat faalde bij het detecteren van een onbereikbare OpenCode-CLI. De fout is die nacht gerepareerd.

De openbare controle van 07:18 CET vergeleek opnieuw alle 31 Pages-bestanden byte voor byte. Sinds 06:32 CET waren er bij de rapportcontrole 14 geslaagde periodieke vergelijkingen van HTML, CSS en de appmodule. De openbare en lokale bewaking lopen door tot 08:00 CET. De bewijzen staan in `.night/release69-public-recheck-0718.json`, `.night/monitoring-at-report-publication.json`, `.night/public-health-until-0800.jsonl` en `.night/cycles.jsonl`.

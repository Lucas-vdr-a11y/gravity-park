# Gravity Park — nachtrapport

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

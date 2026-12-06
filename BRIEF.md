# Gravity Park — nachtbrief

Bouw in één nacht een lichte, mooie pretpark-tycoon die volledig in de browser draait. Zwaartekracht is het budget: snelheid volgt uit hoogte, wrijving en luchtweerstand. Rijders reageren op gemeten G-krachten. Liften en lanceringen kosten energie en geld per rit. Deadline 7 december 2026 om 08:00 CET. Vanaf 07:00 alleen afronden en kleine veilige verbeteringen.

## Werkwijze

Gebruik een loop. De main agent orkestreert, knipt het werk in kleine controleerbare taken, draait er tientallen parallel en bewaakt de samenhang en kwaliteit. Schrijven, testen, reviewen en beeldbeoordeling worden door aantoonbaar kosteloze modellen uitgevoerd. OpenCode is de basis. Beproef op 6 december alle geverifieerde gratis routes van OpenCode en Command Code per model, met DeepSeek uitgesloten van nieuwe rondes. Gebruik ook de lokaal aantoonbaar gratis standaardvarianten van Devin SWE-2.1 en SWE-2 Flash. Verifieer veranderlijke prijzen en quota opnieuw, gebruik dezelfde bestaande accounts, respecteer limieten en wissel of wacht als dat nodig is.

## Invarianten

- Alleen aantoonbaar gratis uitvoeringsmodellen. Niets kopen. Geen accounts, extra sleutels of vervalste clients inzetten om quota te omzeilen.
- Maximaal 50 GB projectgebruik op de SSD. Blijf binnen deze map, met alleen de noodzakelijke tooltoegang daarbuiten.
- Main blijft bij elke merge groen en voldoet aan de actuele visuele referenties.
- Eén spel en één speelwereld. Verbeter of vervang bestaande onderdelen en ruim de oude uitvoeringen op.
- Geen geheimen, geen assets, teksten, namen of audio van beschermde bestaande games. Houd tools en runtime-gewicht laag.

## Speelbare v1

Bouw banen uit herkenbare stations, hellingen, bochten, heuvels, loopings, liften, lanceringen en remmen. Geef de speler bij de testrit direct inzicht in de G-krachten op de baan, inclusief plaats en intensiteit. Een herhaalde invoer moet steeds dezelfde fysica geven. Zorg voor terrein, paden, attracties, kraampjes, prijzen, onderhoud en energierekening in hetzelfde park. Gasten verschillen in voorkeuren, tolerantie en uitgaven. Ratings uit de fysica bepalen spanning, intensiteit, misselijkheid, terugkeer en economische uitkomst. Laat zien dat gematigd spel winstgevend kan zijn en dat extreme belasting wordt afgestraft. Voeg lokale saves, deelbare banen, scenario's en een korte uitleg toe. Scenario-voorbeeld: drie airtimemomenten onder een energiebudget. Geen multiplayer, accounts voor spelers of runtime-server.

## Nachtelijke doelen

1. Doel 100× parallel en 50 gemergde, geverifieerde verbeteringen.
2. Heel v1 uit de vorige sectie, verder verdiept binnen dezelfde kern zodra dat werkt.
3. Duizenden reproduceerbare willekeurige en extreme banen controleren. Alle door de editor geaccepteerde banen leveren eindige waarden, behoud of daling van mechanische energie zonder aandrijving en consistente G-krachten. Bekende gevallen omvatten vlak en stil 1 G, verliesloze energie, dal en omgekeerde top van een looping, gewichtloosheid op een worpbaan, een gebankte bocht met nauwelijks laterale belasting en terugrollen door wrijving en gebrek aan snelheid.
4. Elke gevonden bug wordt eerst een permanente gedragstest, vervolgens een fix.
5. Elke zichtbare toestand heeft een actuele screenshot op GitHub en elke verandering wordt in de browser op verschillende schermformaten bekeken. Vergelijk met de referenties en laat een ander model het beeld beoordelen.
6. Doel 5.000 gasten bij 60 fps op een gewone laptop, volledige build onder 1 MB en speelbaar binnen 1 seconde na laden.

Doelen zijn bewust hoog. Verlaag ze niet stilletjes. Registreer waar de grens ligt met echte metingen. Breek geen invariant om een doel te halen.

## Integratie en eindbewijs

Voer automatische tests en een build uit. Laat een ander model elke verandering reviewen. Controleer na elke zichtbare verandering het spel zelf met browser of computer, inclusief leesbaarheid, G-feedback, haperingen en samenhang. Doe meermaals een bredere review op integratie, complexiteit, duplicatie en testgaten. Evalueer de prestaties van de gratis modellen.

Publiceer op de GitHub van de gebruiker in een publieke repo met open licentie en speelbare site. README beschrijft spel, bediening, gratis nachtelijke AI-werkwijze en actuele beelden van bouwen, testrit en park. Werk NIGHTLY.md doorlopend bij met gemergde verbeteringen, aantallen banen en schendingen, gasten bij 60 fps, grootte, laadtijd, screenshots, bewijs per doel en gebruikte modellen. Bewaar status en volgende stappen in de repo. Begin vanaf 07:00 niets groots meer. Maak main groen en online speelbaar, ververs screenshots en voltooi het rapport. Stop alleen bij de deadline of een probleem dat zonder overtreding van de invarianten niet oplosbaar is.

Herstart: lees BRIEF.md en de statusbestanden, hervat vanuit de eerste open stap en stop niet uit jezelf.

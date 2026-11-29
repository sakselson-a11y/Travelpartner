# Travelpartner

Familjens reseplanerare. Här samlas tider, bokningskoder, packlistor (personliga och gemensamma), väskor, boenden längs vägen och väder.

## Kom igång

Appen är vanlig HTML/CSS/JS utan byggsteg.

```bash
python3 -m http.server 8000   # öppna sedan http://localhost:8000
```

Publicera gärna med **GitHub Pages** (Settings → Pages → Deploy from branch). Öppna sidan i mobilen och välj
"Lägg till på hemskärmen", så fungerar den som en app, även offline.

## Funktioner

- **Resor**: resmål, datum, reslängd (dagar och nätter), färdsätt (flyg, bil, tåg, blandat) och vilka som reser.
- **Väskor**: välj hur många av varje väsktyp som får följa med (t.ex. 1 stor gemensam väska och 2 polisväskor).
  Personliga väskor tilldelas en ägare. Packlistan fördelas på väskorna och kan visas per person eller per väska.
- **Packlista**: individuell och gemensam, med antal och bockar. ✨ *Föreslå saker* bygger en lista utifrån reslängd,
  väder (kallt, varmt, regn) och färdsätt, till exempel vätskepåse för flyg eller varningsvästar och vignett för bil.
- **Bokningar**: flyg, tåg, färja, hyrbil, transfer, parkering och aktiviteter med tider, platser och bokningskod.
  Tryck på koden för att kopiera den. Allt går att exportera till kalendern (.ics).
- **Rutt & hotell**: hotellen längs vägen med in- och utcheckning, adress, parkering och kod. Varje stopp visar väder,
  och appen visar avståndet mellan stoppen och länkar hela rutten till Google Maps.
- **Väder**: prognos när resan är mindre än 16 dagar bort, annars *normalväder* (snitt för samma datum de tre
  senaste åren). Data från Open-Meteo, som är gratis och inte kräver någon nyckel.
- **Att göra**: förberedelser inför resan, till exempel att kolla passen, sänka värmen eller köpa vignett.
- **Passvarning**: varnar om någons pass går ut inom 3 månader efter hemkomst.
- **Anteckningar** per resa, och **export/import** av all data för att dela mellan telefoner.

## Idéer framåt

- Riktig synk mellan familjens telefoner (t.ex. Supabase eller Firebase) i stället för export/import
- Budget och utgifter per resa, med valutaomräkning
- Läsa in bokningsbekräftelser automatiskt från mejl
- Info per land: valuta, eluttag, nödnummer, vignett- och miljözonsregler
- Packmallar att spara och återanvända ("Skidresa", "Sol & bad")
- Påminnelser, t.ex. för incheckning 24 h före avgång
- Dokument som foton, t.ex. pass, försäkringskort och biljetter

# Travelpartner

Familjens reseplanerare. Här samlas tider, bokningskoder, packlistor (personliga och gemensamma), väskor, boenden längs vägen och väder.

## Kom igång

Appen är vanlig HTML/CSS/JS utan byggsteg. Supabase-biblioteket ligger i `vendor/` så att appen fungerar offline.

```bash
python3 -m http.server 8000   # öppna sedan http://localhost:8000
```

Publicera gärna med **GitHub Pages** (Settings → Pages → Deploy from branch). Öppna sidan i mobilen och välj
"Lägg till på hemskärmen", så fungerar den som en app, även offline.

## Synk mellan telefonerna (Supabase)

Resorna synkas i realtid mellan familjens telefoner via [Supabase](https://supabase.com). Gratisnivån räcker gott.
Appen fungerar även offline. Ändringarna skickas när nätet är tillbaka.

1. **Skapa projekt:** logga in på supabase.com → *New project*. Välj region *Stockholm (eu-north-1)*.
2. **Skapa tabellerna:** *SQL Editor* → *New query* → klistra in hela [`supabase/schema.sql`](supabase/schema.sql) → *Run*.
3. **Inloggning:** *Authentication → Sign In / Providers → Email*. Stäng gärna av *Confirm email*, annars måste
   varje nytt konto bekräftas via mejl. Om du låter det vara på: sätt *Authentication → URL Configuration → Site URL*
   till adressen där appen ligger.
4. **Nycklar:** *Project Settings → API Keys / Data API*. Kopiera **Project URL** och **anon/publishable key** till
   [`config.js`](config.js). Nyckeln är publik av design, och datan skyddas av radnivåsäkerheten i schemat.
   Du kan också fylla i dem direkt i appen under ⚙️.
5. **I appen:** ⚙️ → *Skapa konto* → *Skapa familj*. Resorna på telefonen laddas upp.
6. Tryck på **📨 Kopiera inbjudningslänk** och skicka den till de andra. När de öppnar länken och loggar in
   (eget konto eller ett gemensamt) hamnar de i familjen. Lägg sedan appen på hemskärmen.

**Så fungerar synken:** varje resa, bokning, hotell, väska och packsak är en egen rad i databasen. Två personer kan
därför bocka av packlistan samtidigt utan att skriva över varandra. Ändrar två personer *samma* sak gäller den
senaste ändringen.

## Funktioner

- **Ny resa i tre steg**: 1) färdsätt (🚗 bil eller ✈️ flyg, även tåg och blandat), 2) vilka som reser och
  väskor per person och gemensamt, 3) resmål, datum och namn. Flyg föreslår en polisväska per person och en stor
  gemensam väska. Bil föreslår en stor väska och en kylväska. Allt går att ändra.
- **Väskor**: lägg valfritt antal av varje väsktyp på respektive person eller som gemensamt. Packlistan fördelas på
  väskorna och kan visas per person eller per väska.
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

- Budget och utgifter per resa, med valutaomräkning
- Läsa in bokningsbekräftelser automatiskt från mejl
- Info per land: valuta, eluttag, nödnummer, vignett- och miljözonsregler
- Packmallar att spara och återanvända ("Skidresa", "Sol & bad")
- Påminnelser, t.ex. för incheckning 24 h före avgång
- Dokument som foton, t.ex. pass, försäkringskort och biljetter

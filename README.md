# Travelpartner

Familjens reseplanerare. Här samlas tider, bokningskoder, packlistor (personliga och gemensamma), väskor, boenden längs vägen och väder.

## Kom igång

Appen är vanlig HTML/CSS/JS utan byggsteg. Supabase-biblioteket ligger i `vendor/` så att appen fungerar offline.

```bash
python3 -m http.server 8000   # öppna sedan http://localhost:8000
```

Publicera gärna med **GitHub Pages** (Settings → Pages → Deploy from branch). Öppna sidan i mobilen och välj
"Lägg till på hemskärmen", så fungerar den som en app, även offline.

## Synk mellan telefonerna (Supabase, samma projekt som Hundappen)

Resorna synkas i realtid via **samma Supabase-projekt som Hundappen**:

- **Samma konton:** man loggar in med en sexsiffrig kod via mejl, precis som i Hundappen.
- **Familjen är hushållet i Hundappen:** alla *fasta* medlemmar ser och ändrar resorna, så ingen behöver bjudas in
  igen. Hundvakter med slutdatum har ingen åtkomst.
- **Separata tabeller:** resdatan ligger i en egen tabell (`travel_items`). Hundappens tabeller påverkas inte.
- **Offline:** appen fungerar utan nät, och ändringarna skickas när nätet är tillbaka.

**Engångssteg:** öppna Hundappens Supabase-projekt → *SQL Editor* → *New query* → klistra in hela
[`supabase/schema.sql`](supabase/schema.sql) → *Run*. Projektets adress och publika nyckel finns redan i
[`config.js`](config.js).

Logga sedan in under ⚙️ i appen med samma e-post som i Hundappen. Mejlet med koden har Hundappens rubrik,
eftersom projektet delar mejlmall.

### Påminnelser (pushnotiser)

| Notis | När |
|---|---|
| ✈️ Dags att checka in | 24 h före flyget |
| 🚗 Dags att åka mot flygplatsen | 3 h före avgång (ändras per bokning) |
| ⛴️ Färjan går om 3 timmar | 3 h före färjan (tåg kan också få påminnelse) |
| 🏨 Utcheckning kl 11 | 2 h före utcheckningstiden på hotellet |
| 🧳 Dags att packa | kl 18 två dagar före avresa, med status per person |

Tiderna räknas i rätt tidszon. En bokning kan till exempel gälla Lissabon-tid, och hotellets tidszon hämtas från orten.
Notiserna använder samma nycklar och schemaläggning som Hundappen, men egna tabeller och en egen funktion.

**Engångssteg i Hundappens Supabase-projekt:**
1. **SQL Editor:** kör hela [`supabase/reminders.sql`](supabase/reminders.sql).
2. **Edge Functions:** välj *Deploy a new function* → *Via Editor*.
   - Döp funktionen till exakt `travel-reminders`.
   - Ersätt koden med [`supabase/functions/travel-reminders/index.ts`](supabase/functions/travel-reminders/index.ts).
   - Tryck på *Deploy*.
3. **Stäng av JWT-kontrollen:** öppna funktionen → *Details*. Stäng av *Verify JWT* / *Enforce JWT verification* och spara.
   Det fungerar som Hundappens påminnelser: funktionen lämnar bara ut varje påminnelse en gång och bara i rätt tid.

**I appen:** ⚙️ → *🔔 Slå på påminnelser* på varje telefon. På iPhone måste appen ligga på hemskärmen.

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

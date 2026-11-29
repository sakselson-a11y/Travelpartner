// Fyll i från Supabase: Project Settings → API (Project URL och "anon"/"publishable" key).
// Nyckeln är publik av design – det är radnivåsäkerheten (RLS) i supabase/schema.sql som skyddar datan.
// Går också att fylla i direkt i appen under ⚙️ Inställningar → Synk.
window.TRAVELPARTNER_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',
};

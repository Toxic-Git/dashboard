# Lars — træningsprogram (vægttab først, muskler som bonus)

Egen lille app, helt adskilt fra Olivers SBD/Løb/Krop. Ingen login, ingen sync, ingen hemmeligheder: alt ligger i Lars' egen telefon (`localStorage`, nøgle `lars_state`).

Adresse: `https://toxic-git.github.io/dashboard/lars/` — åbnes i Lars' browser og lægges på startskærmen ("Føj til startskærm").

## Programmet
Tre blokke i rækkefølge. Hver blok varer mindst 3 måneder; ved 3 og 6 måneder vælger Lars selv "skift" eller "bliv 3 måneder mere", og ved 9 måneder er skiftet tvunget. Efter Push/Pull/Ben starter det forfra på Fuldkrop (cyklus 2), og vægtene fra før bevares.

| Blok | Pas/uge | Pas |
|---|---|---|
| Fuldkrop | 3 | A, B skiftevis |
| Upper / Lower | 4 | Overkrop A, Underkrop A, Overkrop B, Underkrop B |
| Push / Pull / Ben | 5 (op til 6) | Push A, Pull A, Ben A, Push B, Pull B, Ben B |

Pas tages i rotation (næste pas er næste i rækken, uanset ugedag), så et sprunget pas ikke ødelægger planen.

## Regler i appen (lars-core.js)
- **Dobbelt progression:** alle sæt på øverste gentagelsestal → vægten op næste gang; to pas i træk under nederste tal → vægten lidt ned; ellers samme vægt og +1 rep.
- **Let uge** hver 4. uge (samme vægt, et sæt mindre). De første 2 uger er teknik-uger.
- **Efter pause:** >14 dage uden pas giver −10 %, >35 dage −20 % på vægtene.
- **Kost (estimat):** vedligehold (Mifflin-St Jeor × aktivitet) minus 500 kcal (maks. 20 %), aldrig under 1.500 kcal/BMR; protein 1,8 g/kg af målvægt. Appen **foreslår** (ændrer aldrig selv) ±150 kcal ud fra vægttendens (mål 0,5–1 % pr. uge).
- **Skridt:** start + 1.000, +500 hver 14. dag, loft 10.000. Cardio-mål 60 min/uge (45 i PPL).
- **Statusbesked til Oliver** ved hvert valg (3/6/9 mdr.) og når som helst fra Plan-fanen. Sendes via sms/mail (modtager sættes under Mere) eller telefonens delemenu. Intet sendes automatisk, og der er ingen server.

## Kilder bag valgene
Sundhedsstyrelsen 2023 (30 min/dag, styrketræning ≥2×/uge); ACSM position stand om vægttab (styrketræning bevarer fedtfri masse, øger ikke vægttabet i sig selv); Schoenfeld m.fl. 2016 (træn hver muskel ≥2×/uge); 3 helkropspas er standardstart for nybegyndere; 2–3 sæt og 1–3 gentagelser til gode er nok til begyndere; vægttab på 0,5–1 % af kropsvægten pr. uge og protein 1,6–2,2 g/kg bevarer muskler; ca. 8.500 skridt/dag hænger sammen med at holde vægttab.

## Test
`node tests/lars.test.js` (programlogik) og `ONLY="^Lars" node e2e/e2e.js` (browser).

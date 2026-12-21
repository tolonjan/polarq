# PolarQ

Turvallisuus, kalusto ja vieraspalvelu Lapin safari- ja lomayrityksille. Yksi Node-palvelin ilman riippuvuuksia, tiedot SQLite-tietokannassa.

## Käynnistys omalla koneella

Tarvitset Node.js 22.13 tai uudemman.

```
npm start
```

Avaa http://localhost:8080. Ensimmäisellä kerralla `/kirjaudu` pyytää luomaan johdon tunnuksen. Aloituskoodi tulostuu palvelimen lokiin (tai asetetaan muuttujalla `POLARQ_SETUP_CODE`).

## Kuka näkee mitä

| Kuka | Mitä |
|---|---|
| Vieras (ei kirjautumista) | Etusivu, mökin sivu `/m/M-01`, ravintolan pöytä `/p/T-01`, oman vikailmoituksen seuranta |
| Asiakas | Mökit ja pöydät asiakkaan silmin, vain luku |
| Opas | Lähtötarkastukset, viat, poikkeamat, kohteet |
| Huolto | Huollon tehtävälista, kohteet |
| Ravintola | Pöytien pyynnöt, keittiö, ruokalista |
| Vastuuhenkilö | Kaikki näkymät paitsi johdon tilannekuva |
| Johto | Kaikki, sekä käyttäjät ja roolit (`/kayttajat`) |

Tagien lyhyet osoitteet: `/m/<mökki>`, `/k/<kelkka>`, `/p/<pöytä>`, `/o/<kohde>`.

## Agentit (`/agentit`)

Johto ja vastuuhenkilö näkevät ylävalikossa **Agentit**-painikkeen. Agentit lukevat PolarQ:n tiedot puolen tunnin välein ja tekevät luonnoksia. Ihminen hyväksyy tai ohittaa jokaisen luonnoksen, ja vasta hyväksyntä muuttaa tietoja (aamuohje, tehtävät, lepopäivät, tilaukset).

| Agentti | Mitä tekee |
|---|---|
| Aamun valmistelu | Päivän ryhmät, kalusto, viat ja sää → kelkat, koirat, porot ja oppaat ryhmille. Hyväksytty suunnitelma menee oppaiden aamuohjeeseen. |
| Sää ja turvallisuus | Ilmatieteen laitoksen ennuste (tai käsin kirjattu). Pakkas- tai tuuliraja ylittyy → retket riskiin, varustelista ja viesti vieraille. |
| Huollon ennuste | Vikahistoria, käyttö ja huoltovälit → ennakkohuoltotehtävät. |
| Turvallisuusasiakirja | Kuukauden kirjaukset ja puutteet Tukesin tarkastusta varten, henkilövahinkojen arviointi. |
| Vahingot ja vakuutukset | Vahinkopaketti, vakuutusilmoituksen ja asiakaslaskun luonnokset. |
| Varaosat ja tarvikkeet | Varastosaldo alle rajan → tilausehdotus toimittajittain. |
| Eläinten hyvinvointi | Työpäivät ja lepo → ylikuormitusvaroitus; rokotus- ja madotusmuistutukset eläinlääkärille. |
| Perehdytys ja pätevyydet | Vanhenevat kortit ja uuden työntekijän perehdytyslista. |
| Vieraiden palvelu | Vastaamattomat pyynnöt ja palautepyynnöt (`/palaute/<linkki>`). |
| Viikkoraportti | Kelkkakohtainen kate, poikkeamat ja riskit. |

Tekoälyavaimella tulevat lisäksi viestien käännökset, viikkoraportin yhteenveto ja **Kysy PolarQ:lta** -kenttä.

## Mökkien valvonta (`/valvonta`)

Huolto, vastuuhenkilö ja johto näkevät ylävalikossa **🔔 Valvonta** -painikkeen, joka muuttuu punaiseksi hälytyksen aikana.

| Hälytys | Milloin |
|---|---|
| Mökki on liian kylmä | Lämpötila alle 8 °C tyhjässä mökissä (putket) tai alle 18 °C kun vieras on paikalla |
| Vesivuoto | Vuotoanturi havaitsee vettä, heti |
| Ovi jäi auki | Ovi on ollut auki yli 10 minuuttia |
| Anturi ei vastaa | Lämpöanturi ei ole lähettänyt lukemaa 12 tuntiin |

Rajat muutetaan sivulla. Vesivuoto ja kylmä mökki kirjataan myös mökin viaksi, jolloin Mökkien huolto -agentti ehdottaa tekijää ja valmiin WhatsApp-viestin. Hälytys tulee puhelimeen (Web Push), kun käyttäjä painaa sivulla "Ota hälytykset käyttöön tässä puhelimessa". iPhonessa PolarQ pitää ensin lisätä Koti-valikkoon. Kuittaamattomasta hälytyksestä muistutetaan puolen tunnin välein (enintään 3 kertaa).

Anturit: jokaisella anturilla on salainen osoite `/anturi/<koodi>`. Esimerkiksi Shelly H&T, Flood ja Door/Window lähettävät sinne lukeman (Actions tai Webhooks): `?temp=21.5`, `?leak=1` / `?leak=0`, `?door=open` / `?door=closed`. GET, lomake ja JSON (`{"temp": 21.5}`) käyvät. VAPID-avaimet luodaan tietokantaan automaattisesti; `VAPID_SUBJECT` (valinnainen) on yhteystieto push-palveluille.

## Asetukset (ympäristömuuttujat)

| Muuttuja | Merkitys |
|---|---|
| `PORT` | Portti, oletus 8080 |
| `DATA_DIR` | Kansio tietokannalle (pysyvä levy), oletus `./data` |
| `POLARQ_SETUP_CODE` | Koodi ensimmäisen johdon tunnuksen luontiin |
| `ANTHROPIC_API_KEY` | Valinnainen: mökin ohjeavustaja ja ruokalistan kysymykset |
| `AI_MODEL` | Valinnainen, oletus `claude-haiku-5-5` |
| `SEED=0` | Älä lataa esimerkkidataa tyhjään tietokantaan |
| `NODE_ENV=production` | Evästeet vain https-yhteydellä |

## Julkaisu

- **Render**: `render.yaml` luo palvelun Frankfurtiin ja 1 Gt levyn (`/var/data`).
- **Docker / Fly.io / Railway**: `Dockerfile`, tietokanta kansiossa `/data` (liitä levy siihen).

## Sovelluksen päivitys artifactista

Sovelluksen näkymät on rakennettu Claude-artifactina. Päivitä ne:

```
node tools/import-artifact.mjs <artifactin index.html>
```

`public/pq.js` tarjoaa artifactin odottamat palvelut (tietokanta, kuvat, lataukset, tekoäly, sanelu) tämän palvelimen kautta.

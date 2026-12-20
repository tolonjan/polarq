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

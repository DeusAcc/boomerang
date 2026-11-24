# Backtest predittivo (Apache KAFKA, HIVE, SOLR, CALCITE, HBASE, HADOOP, 18/11)

Script: `node scripts/backtest/apache.mjs <KEY>` (Jira Apache pubblico, REST anonima in sola lettura, cache in `scripts/backtest/.cache/`; ~30 s a progetto dopo il primo scaricamento).

## Metodo
- Issue create dal 2021-01-01, con changelog e commenti; chiusure e riaperture da `detectReopens` (codice dell'app).
- Ogni chiusura è valutata con il solo mondo di quel momento: altri item già chiusi, riaperture già avvenute. Prestiti dal futuro: campi correnti (titolo, componenti, etichette) e l'idf delle parole, calcolato una volta sull'intero progetto.
- Esito reale: la stessa chiusura riaperta entro 30 giorni.
- Le feature di somiglianza sono calcolate una volta per coppia; i pesi si applicano dopo. Livello da `riskLevel` (stats.js), lo stesso del prodotto.
- Split temporale: griglia di 972 configurazioni (pesi parole/componente/etichetta, `MIN_SCORE`, k vicini, smoothing del tasso locale verso la base, storia propria dell'item), scelta per AUC sulla **prima metà** delle chiusure, riportata solo sulla **seconda**.

## Numeri (seconda metà, mai vista dalla taratura)
| Progetto | Chiusure prova | Tornate | Base | AUC prod → tarata | Lift top 20% prod → tarata | high (tutte le chiusure) |
|---|---|---|---|---|---|---|
| KAFKA | 3.257 | 69 | 2,1% | 0,53 → 0,56 | 1,23 → 1,45 | 9-10 (0,15%), 0 tornate |
| HIVE | 1.906 | 20 | 1,0% | 0,56 → 0,60 | 1,25 → 2,00 | 0 |
| SOLR | 1.290 | 26 | 2,0% | 0,49 → 0,58 | 1,35 → 1,15 | 1 (prod) / 20 (tarata), 1 tornata |

- I pesi migliori cambiano da un progetto all'altro (parole 8 / 2 / 4, etichette 3 / 0 / 0, k 50 / 50 / 10): è rumore su 20-70 riaperture, non una taratura. **`WEIGHTS` e `MIN_SCORE` di produzione restano come sono.**
- HIVE 2,00 sono 8 riaperture su 20: non regge da solo.
- Storia propria (item già tornato prima): lift 1,48 su KAFKA (96 chiusure), 3,2 su SOLR (2 tornate su 31), 0 su HIVE. Troppo poco per entrare nella regola.
- Le fasce più alte del punteggio tarato non sono più pulite: su KAFKA il top 2% ha lift 0,73, il top 5% 1,16.

## Regola spedita: "high" = top 10% del progetto (18/11)
Punteggio = tasso locale smussato verso la base `(tornati + 5·base) / (simili + 5)`; high se ≥2 simili tornati, punteggio sopra la base e ≥ al 90° percentile dei punteggi delle ultime 300 chiusure del progetto (`riskCut`, ricalcolato a fine scansione, pool = 1.500 chiusure più recenti). Sotto 50 chiusure (sample) resta la regola fissa (≥2 tornati, locale ≥40%). Nel backtest il taglio si muove chiusura per chiusura sulle sole chiusure precedenti; riportato sulla seconda metà (`node scripts/backtest/summary.mjs`).

| Progetto | Chiusure | Tornate | Base | AUC | high | high tornate | Quota high | Tasso high | Lift |
|---|---|---|---|---|---|---|---|---|---|
| KAFKA | 3.257 | 69 | 2,1% | 0,55 | 296 | 10 | 9,1% | 3,4% | 1,59 |
| HIVE | 1.906 | 20 | 1,0% | 0,62 | 155 | 3 | 8,1% | 1,9% | 1,84 |
| SOLR | 1.290 | 26 | 2,0% | 0,59 | 73 | 2 | 5,7% | 2,7% | 1,36 |
| insieme | 6.453 | 115 | 1,8% | 0,59 | 524 | 15 | 8,1% | 2,9% | 1,61 |

Lift 1,6 su chiusure mai viste dalla regola: segnale reale ma modesto, il 97% degli high resta chiuso (per questo il cancello offre sempre Close anyway). **Superato dai sei progetti qui sotto (lift 1,16)**: la frase "1.6 times as often" non va più usata da sola.

## Progetti con più riaperture: CALCITE, HBASE, HADOOP (18/11, dopo il giudizio G9)
Scelta, misurata prima di scaricare (JQL `created >= 2021-01-01` contro `... AND status changed to Reopened`, tutti i candidati provati):
KAFKA 227/9.400 (2,4%), HIVE 57/5.516 (1,0%), SOLR 120/3.564 (3,4%); **CALCITE 330/3.490 (9,5%)**, **HBASE 324/5.081 (6,4%)**, **HADOOP 82/2.566 (3,2%)**,
HDFS 2,6%, YARN 2,5%, FLINK 3,0% (20.715 issue), SPARK 1,5%, ARROW 1,7%, IGNITE 1,1%, AMBARI 0,9%, ZEPPELIN 0,5%, CASSANDRA 0 (non usa lo stato Reopened).
Criterio: i tre con la quota di riaperture più alta sopra Kafka e volume gestibile (FLINK escluso per tempo). Nessun progetto provato è omesso.

Seconda metà, come sopra (prod = pesi di produzione, tarata = migliore della griglia sulla prima metà):
| Progetto | Chiusure prova | Tornate | Base | AUC prod → tarata | Lift top 20% prod → tarata |
|---|---|---|---|---|---|
| CALCITE | 1.420 | 75 | 5,3% | 0,46 → 0,39 | 0,40 → 0,67 |
| HBASE | 2.098 | 102 | 4,9% | 0,56 → 0,52 | 1,42 → 1,13 |
| HADOOP | 922 | 24 | 2,6% | 0,56 → 0,50 | 0,84 → 0,84 |

Regola spedita su tutti e sei (`node scripts/backtest/summary.mjs KAFKA HIVE SOLR CALCITE HBASE HADOOP`):
| Progetto | Chiusure | Tornate | Base | AUC | high | high tornate | Quota high | Tasso high | Lift |
|---|---|---|---|---|---|---|---|---|---|
| KAFKA | 3.257 | 69 | 2,1% | 0,55 | 296 | 10 | 9,1% | 3,4% | 1,59 |
| HIVE | 1.906 | 20 | 1,0% | 0,62 | 155 | 3 | 8,1% | 1,9% | 1,84 |
| SOLR | 1.290 | 26 | 2,0% | 0,59 | 73 | 2 | 5,7% | 2,7% | 1,36 |
| CALCITE | 1.420 | 75 | 5,3% | 0,45 | 171 | 2 | 12,0% | 1,2% | 0,22 |
| HBASE | 2.098 | 102 | 4,9% | 0,56 | 154 | 13 | 7,3% | 8,4% | 1,74 |
| HADOOP | 922 | 24 | 2,6% | 0,57 | 72 | 1 | 7,8% | 1,4% | 0,53 |
| insieme | 10.893 | 316 | 2,9% | 0,63 | 921 | 31 | 8,5% | 3,4% | 1,16 |

- Più riaperture non vuol dire segnale migliore: CALCITE (la base più alta) va sotto il caso, HBASE regge (1,74, 13 tornate su 154), HADOOP ha 1 tornata su 72 high.
- Il totale scende da 1,61 a **1,16**, sotto lo STOP di `summary.mjs` (1,3). Senza CALCITE sarebbe 1,52, ma toglierlo dopo averlo visto è selezione: il numero pubblico è 1,16 su sei progetti.
- AUC insieme 0,63 è più alta delle singole perché mescola basi diverse (i ranghi di progetti diversi confrontati così come sono): non è un miglioramento.
- Conseguenze applicate: devpost e cartello del video dicono sei progetti, 10.893 chiusure, 1,2x (3,4% contro 2,9%), più spesso su 4 di 6; l'auto-guard resta acceso solo sul sample (`settingsOf`), fuori il blocco nasce solo da un guard chiesto da una persona.
- Frase onesta (EN): "On six public Apache projects (10,893 closes), the 8.5% Boomerang rated high came back 1.2 times as often as the average close (3.4% against 2.9%); more often on four, less often on two. A weak signal, not a forecast."

## Cosa vuol dire
- Su Apache il vicinato di item simili predice le riaperture appena sopra il caso o per niente (AUC regola spedita 0,45-0,62 sui sei progetti). **Lift < 2: il video usa la misura descrittiva** ("N of M closed work items came back", "the causes they came back for"), non "predicts reopens".
- (regola fissa, prima del taglio per progetto) "high" era raro (0-0,15% delle chiusure) ed è giusto così: dove nessun segnale distingue le chiusure a rischio, un cancello che si arma più spesso bloccherebbe il Done sul rumore. Il cancello automatico (G6) serve dove i simili tornano davvero spesso (≥2 tornati, tasso locale ≥40% e sopra la base), cioè i team con riaperture frequenti e concentrate, come il sample; Apache, con l'1-5% di riaperture spesso amministrative (fix version, backport), non è quel terreno: anche CALCITE e HBASE, con il 5% delle chiusure tornate, non danno un segnale stabile.
- (frase su Kafka "6,500 closes ... a quarter of the reopens" ritirata: Kafka ne ha 3.257 in prova, e vale la regola spedita qui sopra.)

## Precisione delle cause su riaperture vere (CALCITE + HBASE, 18/11, giudizio G10 buco 1)
Script: `node scripts/backtest/causes-sample.mjs 50` (stesso `detectReopens` e `reasonFromComments` dell'app, cache Apache, campione 25+25 a seme fisso). Etichetta a mano su ciascuna riapertura: il commento usato dal classificatore e la causa assegnata.

- **Su 656 riaperture (330 CALCITE, 326 HBASE) la parte "perché" è per lo più cronaca di processo, non rifacimento.** CALCITE: 202/330 (61%) hanno come commento "Resolved in release X" (il rilascio riapre e richiude per mettere la versione). HBASE: 157/326 citano backport/cherry-pick/branch-N e 97/326 sono il commento del bot CI "Results for branch…". Altre 89 riaperture non hanno nessun commento.
- Nel campione di 50: 32 senza causa (unknown o nessun commento), **18 con una causa assegnata**. Di queste 18 la causa è giusta in **1** (CALCITE-7592 "didn't check", test), al massimo 2 contando HBASE-26833 (la correzione rompe un test): **precisione 6-11%**, molto sotto il 70% richiesto. Gli errori sono tutti dello stesso tipo: la parola della causa è l'argomento, non il motivo ("test" nei commenti del bot CI, "data/null" in un bug su NULL, "configuration" come nome di classe, "duplicate" per un fix incompleto).
- Conseguenze: (1) nessuna precisione ≥ 70% si può pubblicare e nessuna foto "su dati veri" è onesta finché la cause-box legge commenti di bot e di rilascio; (2) il tasso di "tornate" del backtest (CALCITE 9,5%) misura in buona parte il flusso di rilascio, non il lavoro rifatto: motivo in più per il "weak signal, not a forecast"; (3) la parte descrittiva funziona dove le persone scrivono il motivo nel commento di riapertura (come in Jira Cloud di un team), non su Apache.
- Mossa seguente (non fatta qui): `reasonFromComments` ignora commenti che iniziano con "Results for branch", "Resolved in release", "Fixed in release" e passa a "backport" come causa a sé; poi ripetere questo campione.

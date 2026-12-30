<div align="center">

<img src="public/favicon.svg" width="88" height="88" alt="">

# Inlayer

**Metti tag NFC, magneti e dadi dentro le tue stampe 3D.<br>Scegli il punto, ottieni l'incavo e la pausa.**

<a href="https://inlayer.punktomato.com/"><img src="https://img.shields.io/badge/Apri%20l'app-2f6f69?style=for-the-badge" alt="Apri l'app"></a>

<a href="https://github.com/R0adRunn3r/inlayer/actions/workflows/pages.yml"><img src="https://github.com/R0adRunn3r/inlayer/actions/workflows/pages.yml/badge.svg" alt="Stato della pubblicazione"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/licenza-AGPL--3.0-555" alt="Licenza: AGPL-3.0"></a>
<img src="https://img.shields.io/badge/lingue-EN%20%7C%20IT-555" alt="Inglese e italiano">
<a href="https://ko-fi.com/r0adrunn3r"><img src="https://img.shields.io/badge/Offrimi%20un%20caff%C3%A8-555?logo=kofi&logoColor=white" alt="Offrimi un caffè su Ko-fi"></a>

[Funzioni](#funzioni) | [Esempi](#esempi) | [Per iniziare](#per-iniziare) | [Consigli di stampa](#consigli-di-stampa) | [Come funziona](#come-funziona)

<sub>[English](README.md) | Italiano</sub>

</div>

<img src="docs/images/editor-it.webp" alt="L'editor di Inlayer: un portachiavi a forma di gatto con dentro un tag NFC, e il pannello con le impostazioni">

Per chiudere qualcosa dentro una stampa 3D servono un incavo della misura giusta, nel punto giusto, e una pausa al layer giusto. Inlayer si occupa di tutti e tre. Apri un modello, clicca dove va l'inserto e guarda quanta plastica resta intorno prima di stampare.

Funziona tutto nel browser. Non serve un account e non si carica nulla: i modelli restano sul tuo computer.

## Guardalo all'opera

<div align="center">
<img src="docs/images/place.gif" width="800" alt="Un tag NFC si posiziona con un clic, diventa rosso quando esce dal modello e torna nel punto adatto più vicino">
</div>

## Funzioni

| Apri | Ottieni |
|---|---|
| Un progetto di Bambu Studio (`.3mf`) | Lo stesso progetto con incavi e pause già inseriti. Colori dipinti, supporti e impostazioni restano. |
| Un `.stl` qualsiasi | Il modello con gli incavi e la quota a cui il tuo slicer deve mettere la pausa. |
| Un modello che ha già degli incavi chiusi | Solo la pausa al layer giusto, e cosa ci sta dentro. |

### Inserti

- **Misure pronte** per tag e tessere NFC, magneti tondi e rettangolari, dadi da M3 a M8 e monete in euro. Cerchi, rettangoli ed esagoni possono avere qualsiasi misura.
- **Gli incavi chiusi** sigillano l'inserto nella stampa, con una pausa per metterlo dentro. **Quelli aperti**, sotto o sopra, si riempiono a stampa finita e non richiedono pause.
- **Gli incavi già presenti nel modello** vengono trovati quando lo apri. Inlayer li misura, suggerisce l'inserto e aggiunge solo la pausa.
- **Progetti con più piatti.** Cambi piatto dalla sua miniatura, o aggiungi tutte le pause con un clic. Gli inserti restano dove li hai messi, e un solo file contiene tutto il progetto.
- **Più inserti nello stesso modello.** Quelli che finiscono alla stessa quota condividono una sola pausa.
- **Fori per le viti** nei dadi: verso il basso, verso l'alto o passanti.

### Posizionamento

- Clicca sul modello, poi trascina l'inserto, usa le frecce o spostalo con la tastiera. Le altezze si agganciano ai layer.
- **Trova un posto** posiziona l'inserto al posto tuo, il più vicino possibile alla base o alla cima.
- Inlayer rifiuta gli incavi che bucano la superficie e avvisa in caso di pareti sottili, ponti lunghi, tag troppo profondi e metallo vicino a un tag.

<div align="center">
<img src="docs/images/section-it.webp" width="420" alt="Sezione di un pomello con un dado M3 e il foro per la vite, la plastica che resta su ogni lato e la pausa">
</div>

## Esempi

Dieci piccoli oggetti pronti da stampare, con gli inserti già al loro posto. I cinque portachiavi hanno da 0,8 a 3,2 mm di plastica sopra il tag, per scoprire attraverso quanta riesce a leggere il tuo telefono.

<img src="docs/images/examples-it.webp" alt="La pagina iniziale con gli esempi: cinque portachiavi NFC, una targhetta Wi-Fi, due basette per miniature, una calamita da frigo e un pomello">

## Per iniziare

### Online

Apri **https://inlayer.punktomato.com/**. Serve Chrome o Edge 117, Firefox 121, Safari 17.4, o versioni successive.

1. **Prepara il modello.** In Bambu Studio imposta orientamento, altezza layer, colori e supporti, poi salva il progetto. Con un `.stl` scrivi l'altezza layer in Inlayer.
2. **Posiziona gli inserti** e scarica il risultato.
3. **Affettalo** e controlla l'anteprima: gli incavi devono essere vuoti e le pause al loro posto.
4. **Stampa.** Quando la stampante si ferma, metti l'inserto ben piatto e riprendi.

### Sul tuo computer

La versione locale può anche aprire il risultato in Bambu Studio e controllarne il G-code con un'affettatura di prova. Serve [Node.js](https://nodejs.org/) 20.11 o successivo. Non c'è nulla da installare.

```bash
npm start
```

Poi apri http://localhost:4177. I progetti aperti in Bambu Studio vengono salvati nella cartella `output`.

## Consigli di stampa

- **L'inserto non deve sporgere** dall'incavo durante la pausa, altrimenti l'ugello lo urta. Prima misuralo, adesivo compreso.
- **Fissalo.** Nelle stampanti con il piatto mobile un inserto libero può spostarsi: usa il suo adesivo o una goccia di colla.
- **I tag NFC** si leggono meglio attraverso 1 o 2 mm di plastica. Evita i filamenti con metallo o carbonio, e prova il tag con il telefono prima di riprendere.
- **I magneti** possono attaccarsi alle parti metalliche della testina, e il calore può indebolirli. Un incavo aperto evita entrambi i problemi. In uno chiuso tienili in basso, dove il piatto aiuta a trattenerli, incollali e resta lì finché due layer non li coprono. Quelli forti possono rovinare un piatto magnetico. Sono pericolosi se ingoiati: tienili lontano dai bambini.
- **Gioco.** I tag NFC sono stati provati su stampe reali. Per i magneti seguono la [guida di MakerWorld](https://forum.bambulab.com/t/perfect-flush-magnet-fit/205491), per i dadi sono un punto di partenza. Misura l'inserto, perché le dimensioni reali variano, e regola i valori in *Gioco e foro per la vite*.

<details>
<summary><b>Scorciatoie da tastiera</b></summary>

Con la vista 3D selezionata:

| Tasti | Azione |
|---|---|
| <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Sposta di 0,5 mm, con <kbd>Maiusc</kbd> di 5 mm |
| <kbd>Pag su</kbd> / <kbd>Pag giù</kbd> | Su / giù di un layer |
| <kbd>Canc</kbd> | Rimuove l'inserto |
| <kbd>Esc</kbd> | Annulla l'inserto che stai aggiungendo |

</details>

## Limiti

- Gli inserti stanno sdraiati, paralleli al piatto.
- Gli incavi chiusi richiedono una pausa, quindi non funzionano con la stampa "Per oggetto", l'altezza layer variabile o un raft. Quelli aperti sì.
- In un `.stl` un incavo non può stare dove si sovrappongono più corpi, e quello aperto sopra richiede una superficie piana. I supporti vanno tenuti fuori dagli incavi a mano.
- Il supporto ai `.3mf` riguarda i progetti di Bambu Studio. Per gli altri slicer si passa dall'`.stl`, provato finora solo importandolo in Bambu Studio.

## Come funziona

Per ogni punto di una griglia fitta, Inlayer memorizza i tratti di altezza in cui il modello è pieno. Misurare la plastica intorno a un inserto diventa così abbastanza veloce da seguire il puntatore.

```mermaid
flowchart LR
  F[".3mf o .stl"] --> M["Mappa del materiale<br>dove il modello è pieno"]
  M --> P["Incavo<br>agganciato ai layer"]
  P --> C["Controlli<br>pareti, fondo, soffitto"]
  P --> E3["Progetto<br>parte negativa, blocco supporti, pausa"]
  P --> ES["STL<br>guscio interno"]
```

In un progetto l'incavo è una parte negativa: le mesh originali non vengono mai riscritte e i colori dipinti si conservano. Un blocco supporti tiene fuori i supporti, e le pause si aggiungono agli eventuali cambi colore.

È JavaScript semplice, con [three.js](https://threejs.org/) per la vista 3D e senza fase di build: `public/` è il sito.

```
public/js/
  core/   progetti, file STL, forme, misure e posizionamento. Senza codice del browser
  ui/     vista 3D, pannello, sezione ed esempi
  i18n/   en.js, it.js
server/   versione locale: apre Bambu Studio e controlla il G-code
test/     test unitari e affettature fatte con Bambu Studio
```

```bash
npm test
```

Se Bambu Studio è installato, i test affettano anche più di trenta casi e controllano nel G-code che gli incavi siano vuoti e le pause al loro posto.

## Contribuire

Hai trovato un errore o hai un'idea? [Apri una segnalazione](https://github.com/R0adRunn3r/inlayer/issues/new/choose), in italiano o in inglese. Le pull request sono benvenute: prima leggi [CONTRIBUTING.md](CONTRIBUTING.md).

## Licenza

Copyright © 2026 R0adRunn3r. Inlayer è software libero con licenza [GNU Affero General Public License v3.0](LICENSE) o successiva: puoi usarlo, studiarlo, modificarlo e condividerlo. Se lo distribuisci, o pubblichi come sito una versione modificata, devi offrirne il codice sorgente con la stessa licenza. La licenza non riguarda i modelli che crei con Inlayer.

Inlayer include [three.js](https://github.com/mrdoob/three.js) e [fflate](https://github.com/101arrowz/fflate), con licenza MIT. Non è affiliato a Bambu Lab.
